// P3-2(2026-12-31): 새 서비스워커가 모든 탭을 닫기 전에도 즉시 교체·제어하도록 보강.
//  · install → skipWaiting() (대기 중인 새 SW 를 바로 활성화)
//  · activate → clients.claim() (열린 탭을 새 SW 가 즉시 제어 — 푸시 핸들러 수정이 바로 반영)
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  const data = event.data ? event.data.json() : {};
  const title = data.title || '알림';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    silent: false,
    vibrate: [250, 120, 250, 120, 400],
    requireInteraction: true,
    renotify: true,
    data: { url: data.url || '/', tag: data.tag || '' },
  };
  // 같은 날 요약 알림(tag)이 알림창에 여러 개 쌓이지 않고 한 자리에서 갱신되게 한다.
  if (data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  } else {
    // renotify: true 는 tag 가 비어 있으면 showNotification 이 거부(TypeError)하므로 tag 없는 알림만 끈다.
    delete options.renotify;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window' }).then(function (clientList) {
      for (const client of clientList) {
        if (client.url.includes(url) && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(url);
      }
    })
  );
});

// ── 서비스워커 재구독 인증 — P1 보안 수정(2026-12-31) ─────────────────────
//  · /api/push/resubscribe 는 로그인 세션(Authorization: Bearer)을 요구한다.
//  · 서비스워커는 localStorage 를 못 읽으므로, 앱(lib/pushClient.ts)이 로그인 세션을
//    IndexedDB('lf-push-auth' / 'kv' 키 'session')에 캐시해 둔 값을 읽는다.
//  · 토큰이 만료됐으면 refresh_token 으로 Supabase Auth 에서 갱신을 1회 시도한다.
//  · 캐시가 없거나 갱신이 실패하면 조용히 넘어간다 — 앱을 열 때 lib/pushClient.ts 가
//    현재 구독을 push_subscriptions 에 다시 upsert 하므로 푸시 수신은 유지된다.
function readSwAuth() {
  return new Promise(function (resolve) {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      var req = indexedDB.open('lf-push-auth', 1);
      req.onupgradeneeded = function () {
        try { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); } catch (e) {}
      };
      req.onerror = function () { resolve(null); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          var tx = db.transaction('kv', 'readonly');
          var g = tx.objectStore('kv').get('session');
          g.onsuccess = function () { try { db.close(); } catch (e) {} resolve(g.result || null); };
          g.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      };
    } catch (e) { resolve(null); }
  });
}

function saveSwAuth(rec) {
  return new Promise(function (resolve) {
    try {
      var req = indexedDB.open('lf-push-auth', 1);
      req.onerror = function () { resolve(); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          var tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(rec, 'session');
          tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
          tx.onerror = function () { resolve(); };
        } catch (e) { resolve(); }
      };
    } catch (e) { resolve(); }
  });
}

async function swAccessToken() {
  var rec = await readSwAuth();
  if (!rec || !rec.access_token) return null;
  var now = Date.now();
  if (!rec.expires_at || rec.expires_at * 1000 > now + 60000) return rec.access_token;
  if (rec.refresh_token && rec.supabase_url && rec.anon_key) {
    try {
      var r = await fetch(String(rec.supabase_url).replace(/\/+$/, '') + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': rec.anon_key },
        body: JSON.stringify({ refresh_token: rec.refresh_token }),
      });
      if (r.ok) {
        var j = await r.json();
        if (j && j.access_token) {
          rec.access_token = j.access_token;
          rec.refresh_token = j.refresh_token || rec.refresh_token;
          rec.expires_at = j.expires_at || 0;
          await saveSwAuth(rec);
          return rec.access_token;
        }
      }
    } catch (e) {}
  }
  return null;
}

// 브라우저가 푸시 구독을 갈아끼울 때(pushsubscriptionchange) 새 구독을 서버에 다시 등록한다.
//  · oldSubscription 의 endpoint 행을 찾아 새 endpoint/keys 로 교체 (/api/push/resubscribe)
//  · 새 구독 객체가 이벤트에 없으면 기존 applicationServerKey 로 다시 subscribe 한다
self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(
    (async function () {
      try {
        const oldSub = event.oldSubscription;
        const oldEndpoint = oldSub ? oldSub.endpoint : null;
        let sub = event.newSubscription;
        if (!sub) {
          const appKey =
            (oldSub && oldSub.options && oldSub.options.applicationServerKey) ||
            (self.registration.pushManager && self.registration.pushManager.applicationServerKey) ||
            null;
          if (!appKey) return;
          sub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appKey,
          });
        }
        if (!sub) return;
        const j = sub.toJSON ? sub.toJSON() : {};
        const endpoint = j.endpoint || sub.endpoint;
        const p256dh = (j.keys && j.keys.p256dh) || '';
        const auth = (j.keys && j.keys.auth) || '';
        if (!endpoint || !p256dh || !auth || !oldEndpoint) return;
        var token = await swAccessToken();
        if (!token) return; // 로그인 세션 캐시 없음 → 앱 열 때 pushClient 가 재등록
        await fetch('/api/push/resubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
          body: JSON.stringify({ oldEndpoint: oldEndpoint, endpoint: endpoint, p256dh: p256dh, auth: auth }),
        });
      } catch (e) {
        // 실패해도 앱을 열 때 lib/pushClient.ts 가 다시 구독을 보증한다.
      }
    })()
  );
});
