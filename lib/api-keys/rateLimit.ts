// lib/api-keys/rateLimit.ts
// 키별 레이트리밋 — 최근 60초(분 한도) · KST 오늘 00:00 이후(일 한도)
//  · api_audit_logs 인덱스(key_id, created_at) 카운트로 계산한다(별도 저장소 없음).
//  · 초과 시 429 + Retry-After(초).

export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** KST 자정(오늘 00:00:00)의 UTC ISO 문자열 */
export function kstDayStartIso(nowMs: number): string {
  const kst = nowMs + KST_OFFSET_MS;
  const dayStartKst = Math.floor(kst / 86400000) * 86400000;
  return new Date(dayStartKst - KST_OFFSET_MS).toISOString();
}

/** 다음 KST 자정까지 남은 초 */
export function secondsToKstMidnight(nowMs: number): number {
  const kst = nowMs + KST_OFFSET_MS;
  const next = (Math.floor(kst / 86400000) + 1) * 86400000;
  return Math.max(1, Math.ceil((next - kst) / 1000));
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSec: number; reason: 'minute' | 'day' };

/** 순수 계산 — 최소한(가장 오래된 호출 시각)이 창을 벗어나기까지 남은 초 */
export function decideRateLimit(args: {
  perMin: number;
  perDay: number;
  lastMinuteCount: number;
  todayCount: number;
  oldestInMinuteMs?: number | null;
  nowMs: number;
}): RateDecision {
  const { perMin, perDay, lastMinuteCount, todayCount, oldestInMinuteMs, nowMs } = args;
  if (lastMinuteCount >= perMin) {
    const wait = oldestInMinuteMs ? Math.ceil((oldestInMinuteMs + 60000 - nowMs) / 1000) : 60;
    return { allowed: false, retryAfterSec: Math.max(1, wait), reason: 'minute' };
  }
  if (todayCount >= perDay) {
    return { allowed: false, retryAfterSec: secondsToKstMidnight(nowMs), reason: 'day' };
  }
  return { allowed: true };
}
