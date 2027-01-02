// lib/pushRateLimit.ts
// ─────────────────────────────────────────────────────────────
// 102단계 P2-3 — 푸시 발송 레이트리밋(사용자당 분/일)
//  · 원자적 DB 카운터 public.lf_push_rate_hit(p_user_id uuid, p_per_min int, p_per_day int) 를 먼저 시도한다.
//    (같은 사람의 동시 버스트도 행 잠금으로 직렬화 · 서버리스 인스턴스가 달라도 같은 카운터)
//  · DB 함수가 없거나 RPC 가 실패하면(마이그레이션 전·일시 장애) 기존 인메모리 checkSimpleRateLimit 로 넘어간다.
//  · 한도 초과 시 { allowed:false, reason:'minute'|'day', retryAfterSec } 을 돌려준다.
// ─────────────────────────────────────────────────────────────
import { checkSimpleRateLimit, resetSimpleRateLimitsForTest } from '@/lib/simpleRateLimit';
import { pushRateLimitsFor, type PushCaller } from '@/lib/pushGuard';

export type PushRateResult = {
  allowed: boolean;
  reason: 'minute' | 'day' | null;
  retryAfterSec: number;
  source: 'db' | 'memory';
  limit: { perMin: number; perDay: number };
};

type RpcCapableClient = {
  // supabase-js 의 PostgrestFilterBuilder 는 PromiseLike(await 가능) — 구체 타입 대신 구조적으로 받는다
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<any> | any;
};

function normalizeRpcRow(data: any): any {
  if (Array.isArray(data)) return data[0] ?? null;
  if (data && typeof data === 'object') return data;
  return null;
}

/**
 * 푸시 발송 1회를 카운트하고 허용 여부를 돌려준다.
 *  · /api/push/send · /api/fault/notify 두 라우트가 같은 사용자 키를 공유한다(합쳐서 한도).
 */
export async function hitPushRateLimit(
  sb: RpcCapableClient,
  userId: string,
  caller: PushCaller
): Promise<PushRateResult> {
  const limit = pushRateLimitsFor(caller);
  const uid = String(userId || '').trim();

  // 1) 원자적 DB 카운터 (정식 경로)
  if (sb && typeof sb.rpc === 'function' && uid) {
    try {
      const { data, error } = await sb.rpc('lf_push_rate_hit', {
        p_user_id: uid,
        p_per_min: limit.perMin,
        p_per_day: limit.perDay,
      });
      const row = !error ? normalizeRpcRow(data) : null;
      if (!error && row && typeof row.allowed === 'boolean') {
        if (row.allowed) {
          return { allowed: true, reason: null, retryAfterSec: 0, source: 'db', limit };
        }
        const reason: 'minute' | 'day' = row.reason === 'day' ? 'day' : 'minute';
        const retry = Math.max(1, Math.floor(Number(row.retry_after) || 0) || (reason === 'day' ? 3600 : 60));
        return { allowed: false, reason, retryAfterSec: retry, source: 'db', limit };
      }
      if (error) {
        console.warn('[pushRateLimit] lf_push_rate_hit 오류 — 메모리 제한으로 대체:', error?.message || error);
      }
    } catch (e: any) {
      console.warn('[pushRateLimit] lf_push_rate_hit 예외 — 메모리 제한으로 대체:', e?.message || e);
    }
  }

  // 2) 인메모리 폴백 (인스턴스별 느슨한 제한 — 마이그레이션 전·RPC 장애 시에도 도배는 막는다)
  const key = uid || 'anonymous';
  const min = checkSimpleRateLimit(`push:min:${key}`, limit.perMin, 60_000);
  if (!min.allowed) {
    return { allowed: false, reason: 'minute', retryAfterSec: min.retryAfterSec, source: 'memory', limit };
  }
  const day = checkSimpleRateLimit(`push:day:${key}`, limit.perDay, 24 * 60 * 60 * 1000);
  if (!day.allowed) {
    return { allowed: false, reason: 'day', retryAfterSec: day.retryAfterSec, source: 'memory', limit };
  }
  return { allowed: true, reason: null, retryAfterSec: 0, source: 'memory', limit };
}

/** 테스트 전용 — 인메모리 폴백 바구니 비우기 */
export function resetPushRateLimitMemoryForTest(): void {
  resetSimpleRateLimitsForTest();
}
