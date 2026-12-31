// lib/subscription.ts
// ─────────────────────────────────────────────────────────────
// 운영자 콘솔(/admin · /admin/companies) 구독·만료·가입경로 공용 헬퍼 (순수 함수 · 클라이언트 전용)
//  · 만료 기준: **만료일 당일 23:59:59 KST 까지 유효**
//    - 저장이 `new Date('YYYY-MM-DD').toISOString()`(UTC 자정 = 09:00 KST)인 기존 행도
//      "그 날은 만료 아님" 으로 흡수하고, 새 저장은 `YYYY-MM-DDT23:59:59+09:00` 로 정규화한다.
//  · 가입경로: `web` · `web_signup` → 'web' / 그 외(app·null·레거시) → 'app'
//    (가입은 전부 created_from:'web_signup' 로 저장되는데 예전 통계는 'web'만 세서 50% 버그가 났다)
//  · max_members 선택지·저장 규칙
// ─────────────────────────────────────────────────────────────

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }); // 'YYYY-MM-DD'

/** KST 날짜 문자열(YYYY-MM-DD) */
export function kstDateStr(d: Date): string {
  return KST_DAY.format(d);
}

/** 만료일은 '그 날의 끝(KST 23:59:59)'까지 유효 — date-only 저장(UTC 자정)도 그날은 만료 아님 */
export function isSubscriptionExpired(end?: string | null, now: Date = new Date()): boolean {
  if (!end) return false;
  const d = new Date(end);
  if (isNaN(d.getTime())) return false;
  return kstDateStr(d) < kstDateStr(now);
}

/** 만료일(KST 그날 끝)까지 남은 일수 — 지났으면 0 이하 */
export function daysUntil(end?: string | null, now: Date = new Date()): number | null {
  if (!end) return null;
  const d = new Date(end);
  if (isNaN(d.getTime())) return null;
  const ms = new Date(`${kstDateStr(d)}T23:59:59+09:00`).getTime() - now.getTime();
  return Math.ceil(ms / 86400000);
}

/** 가입경로: web·web_signup → 'web', 그 외(app·null·레거시) → 'app' */
export function createdFromKind(v?: string | null): 'web' | 'app' {
  return v === 'web' || v === 'web_signup' ? 'web' : 'app';
}

/** `<input type="date">` 값(YYYY-MM-DD) → KST 그날 끝 ISO(23:59:59+09:00). 빈 값이면 null */
export function endOfKstDayIso(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T23:59:59+09:00`);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** 최대 인원 선택지 — 기본 7종 + 현재 값(1~100, 예: 1명)이 있으면 함께 보여준다 */
export function maxMemberOptions(current?: number | null): number[] {
  const set = new Set<number>([5, 10, 15, 20, 30, 50, 100]);
  if (current != null && current >= 1 && current <= 100) set.add(current);
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * 저장할 max_members — 관리자 플랜(company)일 때만 새 선택값, 아니면 기존 값 유지.
 * (예전에는 company 가 아니면 1 로 덮어써서 '최대 1명' 이 됐다)
 */
export function nextMaxMembers(plan: string, selected: number, prev?: number | null): number {
  if (plan === 'company') return selected && selected >= 1 ? selected : 5;
  return prev && prev >= 1 ? prev : (selected && selected >= 1 ? selected : 5);
}
