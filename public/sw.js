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
        await fetch('/api/push/resubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldEndpoint: oldEndpoint, endpoint: endpoint, p256dh: p256dh, auth: auth }),
        });
      } catch (e) {
        // 실패해도 앱을 열 때 lib/pushClient.ts 가 다시 구독을 보증한다.
      }
    })()
  );
});
