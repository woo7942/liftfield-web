// lib/attendance.ts
// ─────────────────────────────────────────────────────────────
// 출퇴근 관리 애드온 — 공용 순수 헬퍼 (DB·네트워크 없음)
//   · 시각은 전부 한국시간(KST, UTC+9) 기준으로 계산한다
//   · 지각 기준: 08:30 까지 출근은 정상 · 08:31 부터 지각 (시:분 비교 — 시안·확정 기준)
//   · 현장 반경 기준: 200m 이내 인정 · 초과 시 '현장 반경 밖 · 확인 필요'
//   · 기본 OFF 애드온(companies.feature_flags.addons.attendance) — 이 파일은 아무 것도 자동 실행하지 않는다
// ─────────────────────────────────────────────────────────────

export const ATT_RADIUS_M = 200;
/** 지각 기준(분) — 08:30. 이 값보다 크면 지각 (08:31 부터) */
export const ATT_LATE_MIN = 8 * 60 + 30;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const WD_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

export const pad2 = (n: number) => (n < 10 ? '0' : '') + n;

function toDate(d: Date | string | number): Date {
  return d instanceof Date ? d : new Date(d);
}

export interface KstParts { y: number; m: number; d: number; hh: number; mm: number; ss: number; dow: number }

/** 어떤 시각이든 KST 달력 값으로 분해 */
export function kstParts(d: Date | string | number): KstParts {
  const t = new Date(toDate(d).getTime() + KST_OFFSET_MS);
  return {
    y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(),
    hh: t.getUTCHours(), mm: t.getUTCMinutes(), ss: t.getUTCSeconds(), dow: t.getUTCDay(),
  };
}

/** KST 기준 'YYYY-MM-DD' */
export function kstDateStr(d: Date | string | number = new Date()): string {
  const p = kstParts(d);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

/** KST 기준 'HH:mm' */
export function kstHM(d: Date | string | number): string {
  const p = kstParts(d);
  return `${pad2(p.hh)}:${pad2(p.mm)}`;
}

/** KST 기준 'HH:mm:ss' */
export function kstHMS(d: Date | string | number): string {
  const p = kstParts(d);
  return `${pad2(p.hh)}:${pad2(p.mm)}:${pad2(p.ss)}`;
}

/** KST 기준 하루 중 분 (0~1439) */
export function kstMinutesOfDay(d: Date | string | number): number {
  const p = kstParts(d);
  return p.hh * 60 + p.mm;
}

/** 출근 시각이 지각인가 (08:30 까지 정상 · 08:31 부터 지각) */
export function isLateClockIn(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return false;
  return kstMinutesOfDay(dt) > ATT_LATE_MIN;
}

// ─── 달력 날짜 문자열('YYYY-MM-DD') 유틸 — 시간대 영향 없이 날짜만 다룬다 ───

export function parseYmd(ds: string): { y: number; m: number; d: number } {
  const p = ds.split('-').map(Number);
  return { y: p[0], m: p[1], d: p[2] };
}

/** 'YYYY-MM-DD' 의 요일 (0=일 … 6=토) — UTC 달력 연산 */
export function dowOf(ds: string): number {
  const { y, m, d } = parseYmd(ds);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function isoAddDays(ds: string, n: number): string {
  const { y, m, d } = parseYmd(ds);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

export function labelFull(ds: string): string {
  return `${ds.replace(/-/g, '.')} (${WD_KO[dowOf(ds)]})`;
}

export function labelShort(ds: string): string {
  return `${ds.slice(5, 7)}/${ds.slice(8, 10)}`;
}

export function ymOf(ds: string): string {
  return ds.slice(0, 7);
}

export function ymLabel(ym: string): string {
  return `${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월`;
}

export function ymAdd(ym: string, n: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}`;
}

/** 그 달의 모든 날짜('YYYY-MM-DD') */
export function datesOfMonth(ym: string): string[] {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= last; d++) out.push(`${y}-${pad2(m)}-${pad2(d)}`);
  return out;
}

// ─── 거리 · 반경 판정 ───

/** 두 좌표 사이 거리(m) — 하버사인 */
export function havDistanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** 현장 반경 200m 이내인가 (거리 미상 → false) */
export function insideRadius(distanceM: number | null | undefined): boolean {
  return typeof distanceM === 'number' && Number.isFinite(distanceM) && distanceM >= 0 && distanceM <= ATT_RADIUS_M;
}

// ─── 근무시간 ───

/** 두 시각 사이 분 (음수·무효 → 0) */
export function durMinutes(inIso: string | null | undefined, outIso: string | null | undefined): number {
  if (!inIso || !outIso) return 0;
  const a = new Date(inIso).getTime();
  const b = new Date(outIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.floor((b - a) / 60000);
}

/** 분 → '8시간 05분' (0 이하면 '—') */
export function durTxt(min: number): string {
  if (!min || min <= 0) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}시간 ${pad2(m)}분`;
}

// ─── 배지 ───

export const BADGE_CLS: Record<string, string> = {
  정상: 'b-normal', 지각: 'b-late', 직출: 'b-direct', 직퇴: 'b-out',
  연차: 'b-leave', 반차: 'b-half', 미체크: 'b-miss', 휴무: 'b-off',
};

export function badgeCls(label: string): string {
  return BADGE_CLS[label] || 'b-off';
}

/**
 * 하루 기록의 배지 목록
 *   · 직출 → '직출' (정상 대신) · 지각이면 '지각' 추가 · 직퇴면 '직퇴' 추가
 *   · 일반 출근(직출 아님, 지각 아님) → '정상'
 */
export function computeDayBadges(o: {
  clockInAt?: string | null;
  clockOutAt?: string | null;
  inIsDirect?: boolean | null;
  outIsDirect?: boolean | null;
}): string[] {
  const out: string[] = [];
  if (!o.clockInAt) return out;
  const late = isLateClockIn(o.clockInAt);
  if (o.inIsDirect) out.push('직출');
  else if (!late) out.push('정상');
  if (late) out.push('지각');
  if (o.clockOutAt && o.outIsDirect) out.push('직퇴');
  return out;
}

// ─── CSV ───

export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** 엑셀에서 한글이 깨지지 않게 UTF-8 BOM + CRLF */
export function toCsv(rows: unknown[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** 브라우저에서 CSV 파일 저장 (다운로드) */
export function downloadCsv(filename: string, csvText: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ─── 공통 타입 ───

export interface AttendanceRecord {
  id: string;
  company_id: string;
  user_id: string;
  work_date: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  in_lat: number | null;
  in_lng: number | null;
  in_accuracy: number | null;
  in_address: string | null;
  in_site_id: string | null;
  in_site_name: string | null;
  in_distance_m: number | null;
  in_is_direct: boolean | null;
  out_lat: number | null;
  out_lng: number | null;
  out_accuracy: number | null;
  out_address: string | null;
  out_site_id: string | null;
  out_site_name: string | null;
  out_distance_m: number | null;
  out_is_direct: boolean | null;
  memo: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LeaveLite {
  id: number | string;
  user_id: string;
  user_name?: string | null;
  type: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
}

/** 승인된 휴가가 이 날짜를 덮는가 */
export function leaveCovers(l: LeaveLite, ds: string): boolean {
  if (!l || l.status !== 'approved' || !l.start_date) return false;
  const end = l.end_date || l.start_date;
  return l.start_date <= ds && ds <= end;
}

/** 이 날짜에 적용되는 승인 휴가 하나 (연차 등 > 반차 우선) */
export function leaveOfDay(leaves: LeaveLite[], userId: string, ds: string): LeaveLite | null {
  const hits = leaves.filter((l) => l.user_id === userId && leaveCovers(l, ds));
  if (!hits.length) return null;
  hits.sort((a, b) => ((a.type === '반차' ? 1 : 0) - (b.type === '반차' ? 1 : 0)));
  return hits[0];
}

/** 두 시각 사이 근무시간 표기 — 한쪽이라도 없으면 '—' (0분도 '0시간 00분'으로 표시) */
export function durDisplay(inIso: string | null | undefined, outIso: string | null | undefined): string {
  if (!inIso || !outIso) return '—';
  const m = durMinutes(inIso, outIso);
  const h = Math.floor(m / 60);
  return `${h}시간 ${pad2(m % 60)}분`;
}
