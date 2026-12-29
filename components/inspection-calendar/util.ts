// ─────────────────────────────────────────────
// 점검 캘린더 공용 날짜 유틸 (로컬 시간대 기준)
// ─────────────────────────────────────────────

// ── 점검 탭 전용 색 (슬레이트 네이비 #2B4257) ──
//    .lf-insp 스코프의 --lf-* 토큰과 같은 값. 기능색(완료/공사/경고)은 유지한다.
// ※ 2026-12-29 12단계 다크모드: 하드코딩 hex → CSS 변수(--insp-*) 참조로 전환.
//    라이트 값은 기존 hex 와 동일(회귀 0), 다크 값은 globals.css :root[data-theme="dark"] 에서 지정.
export const NV = {
  accent: 'var(--insp-accent)',
  accentFill: 'var(--insp-accent-fill)',
  accentTint: 'var(--insp-accent-tint)',
  onAccent: 'var(--insp-on-accent)',
  deep: 'var(--insp-deep)',
  soft: 'var(--insp-soft)',
  line: 'var(--insp-line)',
  ink: 'var(--insp-ink)',
  inkSoft: 'var(--insp-ink-soft)',
  muted: 'var(--insp-muted)',
  tabInactive: 'var(--insp-tab-inactive)',
  faint: 'var(--insp-faint)',
  border: 'var(--insp-border)',
  bg: 'var(--insp-bg)',
  surface: 'var(--insp-surface)',
  surface2: 'var(--insp-surface-2)',
  card: 'var(--insp-card)',
  chipSoft: 'var(--insp-chip-soft)',
  offDay: 'var(--insp-off-day)',
  offDayText: 'var(--insp-off-day-text)',
  redDay: 'var(--insp-red-day)',
  warnBg: 'var(--insp-warn-bg)',
  warnBorder: 'var(--insp-warn-border)',
  warnText: 'var(--insp-warn-text)',
  warnBadge: 'var(--insp-warn-badge)',
  onWarn: 'var(--insp-on-warn)',
  holidayBg: 'var(--insp-holiday-bg)',
  ok: 'var(--insp-ok)',
  warn: 'var(--insp-warn)',
  danger: 'var(--insp-danger)',
} as const;

export const WEEK_KO = ['일', '월', '화', '수', '목', '금', '토'];

export const pad = (n: number) => String(n).padStart(2, '0');

export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** 'YYYY-MM-DD' → 로컬 자정 Date (문자열을 new Date()에 바로 넣으면 UTC로 밀리는 문제 방지) */
export function toDate(s: string): Date {
  const [y, m, d] = String(s || '').split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

export const fromDate = (d: Date) => ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());

export const todayStr = () => fromDate(new Date());

export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setDate(d.getDate() + n);
  return fromDate(d);
}

/** n개월 뒤 — 31일처럼 없는 날짜는 그 달 마지막 날로 맞춤 (매월 반복용) */
export function addMonths(s: string, n: number): string {
  const d = toDate(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return fromDate(d);
}

/**
 * 시작일 기준 n개월 뒤 — 매월 반복에서 날짜가 밀리지 않게(1/31 → 2/28 → 3/31)
 * 반드시 '원래 시작일'을 기준으로 계산해야 함
 */
export function addMonthsAnchored(start: string, n: number): string {
  const s = toDate(start);
  const y = s.getFullYear();
  const m0 = s.getMonth() + n;
  const last = new Date(y, m0 + 1, 0).getDate();
  return fromDate(new Date(y, m0, Math.min(s.getDate(), last)));
}

export const daysBetween = (a: string, b: string) =>
  Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);

export const minS = (a: string, b: string) => (a < b ? a : b);
export const maxS = (a: string, b: string) => (a > b ? a : b);

export const monthRange = (y: number, m: number) => ({
  start: ymd(y, m, 1),
  end: ymd(y, m, new Date(y, m, 0).getDate()),
});

/** 월간 그리드 6주 (앞/뒤 달 날짜 포함) — 각 주는 7일 문자열 배열 */
export function monthWeeks(y: number, m: number): string[][] {
  const first = new Date(y, m - 1, 1);
  const pad0 = first.getDay();
  const start = addDays(ymd(y, m, 1), -pad0);
  const weeks: string[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: string[] = [];
    for (let i = 0; i < 7; i++) row.push(addDays(start, w * 7 + i));
    weeks.push(row);
    // 다음 주가 전부 다음 달이면 6주를 다 그리지 않음
    if (w >= 3 && row[6].slice(0, 7) !== `${y}-${pad(m)}` && row[0].slice(0, 7) !== `${y}-${pad(m)}`) {
      weeks.pop();
      break;
    }
  }
  return weeks;
}

export const fmtDate = (s: string) => {
  if (!s) return '';
  const [y, m, d] = s.split('-');
  return `${Number(m)}월 ${Number(d)}일`;
};

export const fmtRange = (s: string, e: string) => {
  if (!e || e === s) return fmtDate(s);
  if (s.slice(0, 7) === e.slice(0, 7)) return `${fmtDate(s)} ~ ${Number(e.slice(8, 10))}일`;
  return `${fmtDate(s)} ~ ${fmtDate(e)}`;
};

export const dowOf = (s: string) => toDate(s).getDay();

// ── 시간(선택) — 'HH:MM' (input[type=time] 값) ──
export const fmtTime = (t?: string | null) => (t ? String(t).slice(0, 5) : '');

/** 종일이 아니고 시작/종료 시간이 있을 때만 표시 */
export const hasTime = (ev: any) => !!ev && ev.all_day === false && !!(ev.start_time || ev.end_time);

export const timeLabel = (ev: any): string => {
  if (!hasTime(ev)) return '';
  const a = fmtTime(ev.start_time);
  const b = fmtTime(ev.end_time);
  if (a && b) return a === b ? a : `${a} ~ ${b}`;
  return a || b;
};

/**
 * 자동 배분 — 몫 + 나머지 균등 배분.
 *  · 예전 Math.ceil 방식은 4대/3일 → 2·2·0, 9대/4일 → 3·3·3·0 처럼 마지막 날이 빈칸이 됐다.
 *  · 지금은 몫(floor)을 깔고 앞 날짜부터 나머지를 1대씩 더한다.
 *    4대/3일 → 2·1·1 · 9대/4일 → 3·2·2·2 · 9대/3일 → 3·3·3 · 2대/3일 → 1·1·0(대수<일수일 때만 비는 날이 생김)
 */
export function splitEvenly<T>(items: T[], days: number): T[][] {
  const n = Math.max(0, Math.floor(days));
  const out: T[][] = Array.from({ length: n }, () => []);
  if (n === 0 || items.length === 0) return out;
  const base = Math.floor(items.length / n);
  const rem = items.length % n;
  let k = 0;
  for (let d = 0; d < n; d++) {
    const take = base + (d < rem ? 1 : 0);
    out[d] = items.slice(k, k + take);
    k += take;
  }
  return out;
}

/**
 * 반복 전개된 occurrence 의 특정 날짜에 해당하는 날짜별 배정(plan) 찾기.
 *  · 반복이 없으면 plan.date === day
 *  · 매주/매월 반복이면 occurrence 시작일(occStart)에서 며칠째인지로 원래 배정을 찾는다.
 */
export function planForDay(ev: any, occStart: string, day: string): any | null {
  const plans = Array.isArray(ev?.plans) ? ev.plans : [];
  if (!plans.length) return null;
  const idx = daysBetween(occStart, day);
  if (idx >= 0) {
    const key = ev.start_date ? addDays(ev.start_date, idx) : day;
    const hit = plans.find((p: any) => p.date === key);
    if (hit) return hit;
  }
  return plans.find((p: any) => p.date === day) || null;
}

export const isWeekend = (s: string) => [0, 6].includes(dowOf(s));

/** 반복 일정을 [rangeStart, rangeEnd] 안의 실제 발생일들로 펼침 */
export type Occ = { ev: any; start: string; end: string; key: string };

export function expandOccurrences(ev: any, rangeStart: string, rangeEnd: string): Occ[] {
  const start = ev.start_date;
  if (!start) return [];
  const end = ev.end_date && ev.end_date >= start ? ev.end_date : start;
  const dur = Math.max(0, daysBetween(start, end));
  const rule = ev.repeat_rule || 'none';
  const until = ev.repeat_until || '';

  if (rule !== 'weekly' && rule !== 'monthly') {
    return end >= rangeStart && start <= rangeEnd
      ? [{ ev, start, end, key: `${ev.id}|${start}` }]
      : [];
  }

  let cur = start;
  let step = 0; // 몇 번째 반복인지 (매월: 시작일 기준으로 계산해 날짜 밀림 방지)
  // 조회 범위 근처까지 빠르게 건너뛰기
  if (rule === 'monthly') {
    const months =
      (toDate(rangeStart).getFullYear() - toDate(start).getFullYear()) * 12 +
      (toDate(rangeStart).getMonth() - toDate(start).getMonth()) - 1;
    if (months > 0) step = months;
    cur = addMonthsAnchored(start, step);
  } else {
    const weeksGap = Math.floor(daysBetween(cur, addDays(rangeStart, -dur)) / 7);
    if (weeksGap > 0) { cur = addDays(cur, weeksGap * 7); step = weeksGap; }
  }

  const out: Occ[] = [];
  for (let guard = 0; guard < 500; guard++) {
    if (until && cur > until) break;
    if (cur > rangeEnd) break;
    const e = addDays(cur, dur);
    if (e >= rangeStart) out.push({ ev, start: cur, end: e, key: `${ev.id}|${cur}` });
    step += 1;
    cur = rule === 'weekly' ? addDays(start, step * 7) : addMonthsAnchored(start, step);
  }
  return out;
}
