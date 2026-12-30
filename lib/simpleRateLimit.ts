// lib/simpleRateLimit.ts
// ─────────────────────────────────────────────────────────────
// 단순 인메모리 레이트리밋 (P3-6 · P3-1) — 사용자 키 기준 고정 창(fixed window)
//  · 외부 저장소(Redis·DB) 없이 서버 프로세스 메모리에서만 센다.
//    서버리스(Vercel)에서는 인스턴스마다 따로 동작하는 느슨한 제한이며,
//    같은 인스턴스로 몰리는 과다 호출(루프·대량 대입)을 막는 목적이다.
//  · 초과 시 allowed:false + retryAfterSec(창이 끝나기까지 남은 초)를 돌려준다.
//  · Map 이 무한히 커지지 않도록 상한(MAX_KEYS)을 두고 오래된 키부터 밀어낸다.
// ─────────────────────────────────────────────────────────────

export type SimpleRateLimitResult = {
  allowed: boolean;
  retryAfterSec: number;
  remaining: number;
  limit: number;
};

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_KEYS = 5000;

export function checkSimpleRateLimit(
  key: string,
  limit: number,
  windowMs: number = 60_000,
  nowMs: number = Date.now()
): SimpleRateLimitResult {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1000, Math.floor(windowMs));
  let b = buckets.get(key);
  if (!b || b.resetAt <= nowMs) {
    // 만료된 바구니 정리 후 상한을 넘으면 가장 오래된 키부터 제거
    if (buckets.size >= MAX_KEYS) {
      for (const [k, v] of buckets) {
        if (v.resetAt <= nowMs) buckets.delete(k);
      }
      while (buckets.size >= MAX_KEYS) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    b = { count: 0, resetAt: nowMs + safeWindow };
    buckets.set(key, b);
  }
  if (b.count >= safeLimit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((b.resetAt - nowMs) / 1000)),
      remaining: 0,
      limit: safeLimit,
    };
  }
  b.count += 1;
  return { allowed: true, retryAfterSec: 0, remaining: Math.max(0, safeLimit - b.count), limit: safeLimit };
}

/** 테스트 전용 — 모든 바구니 비우기 */
export function resetSimpleRateLimitsForTest(): void {
  buckets.clear();
}
