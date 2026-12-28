// lib/apiClient.ts
// ─────────────────────────────────────────────────────────────
// 브라우저 → 내부 API 라우트 호출용 fetch 래퍼.
//  · 현재 Supabase 로그인 세션의 access_token 을 `Authorization: Bearer ...` 로 실어 보낸다.
//  · 만료가 30초 이내면 먼저 refreshSession() 으로 갱신한다.
//  · 세션이 없으면 헤더 없이 호출한다(서버가 401 을 돌려줌).
// ─────────────────────────────────────────────────────────────
import { supabase } from '@/lib/supabase';

export async function getAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    let session = data?.session || null;
    if (!session) return null;
    const expiresAtMs = typeof session.expires_at === 'number' ? session.expires_at * 1000 : 0;
    if (expiresAtMs && expiresAtMs - Date.now() < 30_000) {
      try {
        const { data: refreshed } = await supabase.auth.refreshSession();
        if (refreshed?.session) session = refreshed.session;
      } catch {
        // 갱신 실패 시 기존 토큰으로 시도 (서버가 401 판단)
      }
    }
    return session?.access_token || null;
  } catch {
    return null;
  }
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || undefined);
  const token = await getAccessToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}
