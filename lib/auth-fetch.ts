// lib/auth-fetch.ts
// ─────────────────────────────────────────────────────────────
// 브라우저 → 내부 API 라우트 호출용 인증 fetch (401 세션 만료 자동 복구 1회).
//  · 먼저 supabase.auth.getSession() 의 access_token 을 Bearer 로 실어 보낸다.
//  · 토큰이 없거나 서버가 401 을 돌려주면 supabase.auth.refreshSession() 을
//    딱 1회 호출해 새 access_token 으로 1회만 재시도한다(401 은 인증 단계에서
//    거절된 요청이라 재시도해도 부작용이 없다).
//  · 그래도 401 이면 status=401 을 그대로 돌려줘 화면이 '다시 로그인' 안내를 띄운다.
//  · 동시에 여러 카드가 갱신을 요청해도 refreshSession 은 한 번만 돈다(in-flight 공유).
// ─────────────────────────────────────────────────────────────
import { supabase } from "@/lib/supabase";

export type AuthFetchResult<T = unknown> = { ok: boolean; status: number; data: T };

export const AUTH_EXPIRED_MESSAGE = "로그인 세션이 만료되었습니다. 다시 로그인해 주세요.";

let inflightRefresh: Promise<string | null> | null = null;

async function getSessionToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
}

/** refreshSession() 1회 — 동시 호출은 같은 promise 를 공유한다 */
function refreshAccessToken(): Promise<string | null> {
  if (!inflightRefresh) {
    inflightRefresh = (async () => {
      try {
        const { data, error } = await supabase.auth.refreshSession();
        if (error) return null;
        return data?.session?.access_token || null;
      } catch {
        return null;
      } finally {
        // 다음 요청에서 다시 시도할 수 있도록 잠시 뒤 해제
        setTimeout(() => { inflightRefresh = null; }, 0);
      }
    })();
  }
  return inflightRefresh;
}

export async function authJsonFetch<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<AuthFetchResult<T>> {
  const method = opts.method || "GET";
  const send = async (token: string): Promise<AuthFetchResult<T>> => {
    const res = await fetch(path, {
      method,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data: j as T };
  };

  try {
    let token = await getSessionToken();
    if (!token) {
      token = await refreshAccessToken();
      if (!token) {
        return { ok: false, status: 401, data: { error: AUTH_EXPIRED_MESSAGE } as T };
      }
    }
    const first = await send(token);
    if (first.status !== 401) return first;

    // 401 → refreshSession() 딱 1회 → 새 토큰으로 1회 재시도
    const fresh = await refreshAccessToken();
    if (!fresh) return first;
    return await send(fresh);
  } catch {
    return { ok: false, status: 0, data: { error: "네트워크 오류로 요청하지 못했어요." } as T };
  }
}
