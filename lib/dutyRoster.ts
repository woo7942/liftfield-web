// lib/dutyRoster.ts
// ─────────────────────────────────────────────────────────────
// 근무표 · 숙직표 애드온(초심플 고장 자동 배정판) — 공용 순수 헬퍼 (DB·네트워크 없음)
//   · 기본 OFF 애드온(companies.feature_flags.addons.dutyRoster) — 이 파일은 아무 것도 자동 실행하지 않는다
//   · 근무 구분 4종: duty(당직) · night(숙직) · day(주간) · off(휴무)
//   · 교대 유형 2종: swap(맞교대 1:1) · cover(대타 하루 넘기기)
//   · 요청 상태 5종: pending_peer(상대 수락 대기) · pending_admin(관리자 승인 대기)
//                  · approved(반영 완료) · rejected(거절/반려) · canceled(취소)
//   · 고장 자동 배정 규칙: dutyRoster ON + fault_auto_assign ON 일 때
//       평일 work_start_time~work_end_time(기본 08:30~17:30) 외 · 주말 · 한국 공휴일 → 그날 당직·숙직자
//     판정 로직은 DB 함수 lf_resolve_fault_recipients 와 같은 규칙(resolveFaultRecipientsPure)
//   · 날짜·시간 유틸은 출퇴근 애드온 공용 헬퍼(lib/attendance.ts) · 공휴일(lib/korean-holidays.ts) 재사용
// ─────────────────────────────────────────────────────────────
import { kstDateStr, kstParts, pad2, ymAdd, ymLabel, ymOf, datesOfMonth, dowOf, isoAddDays, leaveCovers } from './attendance';
import { holidayOf, holidayShortName, isWeekend } from './korean-holidays';

export { kstDateStr, pad2, ymAdd, ymLabel, ymOf, datesOfMonth, dowOf, isoAddDays, leaveCovers };

export const DUTY_WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

export const DUTY_REASON_MAX = 60;
export const DUTY_NOTE_MAX = 200;
export const DUTY_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DUTY_DEFAULT_START = '08:30';
export const DUTY_DEFAULT_END = '17:30';
export const DUTY_RX_BADGE_TEXT = '야간·주말 고장 수신';

// ─── 근무 구분 ───

export type DutyShift = 'duty' | 'night' | 'day' | 'off';
/** 근무표에 배정되는 두 자리 — 당직·숙직 */
export type DutySlot = 'duty' | 'night';

export interface DutyShiftMeta {
  key: DutyShift;
  label: string;
  code: string;
  /** CSS 클래스 접미사 — .sh-{cls} / .mx-cell.sh-{cls} */
  cls: 'night' | 'day' | 'work' | 'off';
}

export const DUTY_SHIFT_META: Record<DutyShift, DutyShiftMeta> = {
  night: { key: 'night', label: '숙직', code: '숙', cls: 'night' },
  duty: { key: 'duty', label: '당직', code: '당', cls: 'day' },
  day: { key: 'day', label: '주간', code: '주', cls: 'work' },
  off: { key: 'off', label: '휴무', code: '휴', cls: 'off' },
};

export const DUTY_SLOTS: DutySlot[] = ['night', 'duty'];

export function slotMeta(slot: DutySlot | string): DutyShiftMeta {
  return DUTY_SHIFT_META[(slot === 'duty' || slot === 'night' ? slot : 'duty') as DutyShift];
}

export function slotLabel(slot: DutySlot | string): string {
  return slot === 'night' ? '숙직' : '당직';
}

// ─── DB 행 타입 ───

export interface DutyEntry {
  id: string;
  company_id: string;
  work_date: string;
  user_id: string;
  user_name: string | null;
  team: string | null;
  shift: DutyShift;
  note: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export type DutyRequestKind = 'swap' | 'cover';
export type DutyRequestStatus = 'pending_peer' | 'pending_admin' | 'approved' | 'rejected' | 'canceled';

export interface DutySwapRequest {
  id: string;
  company_id: string;
  kind: DutyRequestKind;
  requester_id: string;
  requester_name: string | null;
  target_id: string;
  target_name: string | null;
  work_date: string;
  shift: DutySlot;
  swap_date: string | null;
  swap_shift: DutySlot | null;
  reason: string | null;
  status: DutyRequestStatus;
  reject_side?: 'peer' | 'admin' | null;
  resolved_by?: string | null;
  resolved_name?: string | null;
  resolved_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface DutySettings {
  company_id: string;
  swap_mode: 'auto' | 'admin';
  fault_auto_assign: boolean;
  work_start_time: string;
  work_end_time: string;
  updated_at?: string | null;
}

export interface DutyLog {
  id?: string | number;
  company_id: string;
  actor_id?: string | null;
  actor_name: string | null;
  kind: string;
  text: string;
  created_at?: string | null;
}

export interface DutyMember {
  id: string;
  name: string;
  team: string;
  role: string;
  phone?: string;
}

export interface DutyLeaveLite {
  id: number | string;
  user_id: string;
  user_name?: string | null;
  type: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
}

export const DEFAULT_DUTY_SETTINGS: Omit<DutySettings, 'company_id'> = {
  swap_mode: 'admin',
  fault_auto_assign: true,
  work_start_time: DUTY_DEFAULT_START,
  work_end_time: DUTY_DEFAULT_END,
};

/** DB 행 → 안전한 설정값 (행이 없으면 기본값 · 값이 이상하면 기본값) */
export function settingsOf(raw: any, companyId = ''): DutySettings {
  const o = raw && typeof raw === 'object' ? raw : {};
  const mode = o.swap_mode === 'auto' ? 'auto' : 'admin';
  const start = DUTY_TIME_RE.test(String(o.work_start_time || '')) ? String(o.work_start_time) : DUTY_DEFAULT_START;
  const end = DUTY_TIME_RE.test(String(o.work_end_time || '')) ? String(o.work_end_time) : DUTY_DEFAULT_END;
  return {
    company_id: String(o.company_id || companyId),
    swap_mode: mode,
    fault_auto_assign: o.fault_auto_assign !== false,
    work_start_time: start,
    work_end_time: end,
    updated_at: o.updated_at || null,
  };
}

// ─── 날짜 표기 (시안 형식) ───

export function dShort(ds: string): string {
  return `${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`;
}

export function dLabel(ds: string): string {
  return `${dShort(ds)}(${DUTY_WEEKDAYS[dowOf(ds)]})`;
}

export function dLong(ds: string): string {
  return `${Number(ds.slice(5, 7))}월 ${Number(ds.slice(8, 10))}일 (${DUTY_WEEKDAYS[dowOf(ds)]})`;
}

export function dFull(ds: string): string {
  return `${ds.replace(/-/g, '.')} (${DUTY_WEEKDAYS[dowOf(ds)]})`;
}

/** ISO 시각 → KST 'M/D HH:mm' (이력 로그용) */
export function logTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const p = kstParts(t);
  return `${p.m}/${p.d} ${pad2(p.hh)}:${pad2(p.mm)}`;
}

// ─── 근무표 조회 도우미 ───

export type DutyDayMap = Record<string, { night?: DutyEntry; duty?: DutyEntry }>;

export function buildDayMap(entries: DutyEntry[]): DutyDayMap {
  const map: DutyDayMap = {};
  for (const e of entries || []) {
    if (!e || !e.work_date) continue;
    if (e.shift !== 'night' && e.shift !== 'duty') continue;
    const cell = map[e.work_date] || (map[e.work_date] = {});
    cell[e.shift] = e;
  }
  return map;
}

/** 승인 휴가가 이 날짜를 덮으면 그 휴가(연차 등) 반환 */
export function leaveOn(leaves: DutyLeaveLite[], userId: string, ds: string): DutyLeaveLite | null {
  const hits = (leaves || []).filter((l) => l && l.user_id === userId && leaveCovers(l as any, ds));
  if (!hits.length) return null;
  hits.sort((a, b) => ((a.type === '반차' ? 1 : 0) - (b.type === '반차' ? 1 : 0)));
  return hits[0];
}

export function leavesOnDate(leaves: DutyLeaveLite[], ds: string): DutyLeaveLite[] {
  return (leaves || []).filter((l) => l && leaveCovers(l as any, ds));
}

/** 내 근무 날짜(숙직·당직) 오름차순 */
export function myDuties(entries: DutyEntry[], userId: string, dates?: string[]): DutyEntry[] {
  const out = (entries || []).filter((e) => e && e.user_id === userId && (e.shift === 'night' || e.shift === 'duty'));
  if (dates) {
    const set = new Set(dates);
    return out.filter((e) => set.has(e.work_date)).sort((a, b) => a.work_date.localeCompare(b.work_date));
  }
  return out.sort((a, b) => a.work_date.localeCompare(b.work_date));
}

export interface DutyConflict { date: string; userId: string; name: string; shift: DutySlot; leaveType: string }

/** 연차 충돌 — 그날 당직·숙직자에게 승인 휴가가 겹친 경우 */
export function conflictList(entries: DutyEntry[], leaves: DutyLeaveLite[], dates?: string[]): DutyConflict[] {
  const out: DutyConflict[] = [];
  const set = dates ? new Set(dates) : null;
  for (const e of entries || []) {
    if (!e || (e.shift !== 'night' && e.shift !== 'duty')) continue;
    if (set && !set.has(e.work_date)) continue;
    const lv = leaveOn(leaves, e.user_id, e.work_date);
    if (lv) out.push({ date: e.work_date, userId: e.user_id, name: e.user_name || '', shift: e.shift, leaveType: lv.type || '연차' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.shift.localeCompare(b.shift));
}

export function unfilledOf(dayMap: DutyDayMap, dates: string[]): { slots: number; days: number; list: string[] } {
  let slots = 0;
  const list: string[] = [];
  for (const ds of dates) {
    const a = dayMap[ds] || {};
    if (!a.night) slots++;
    if (!a.duty) slots++;
    if (!a.night || !a.duty) list.push(ds);
  }
  return { slots, days: list.length, list };
}

export function slotOfOn(dayMap: DutyDayMap, userId: string, ds: string): DutySlot | null {
  const a = dayMap[ds];
  if (!a) return null;
  if (a.night && a.night.user_id === userId) return 'night';
  if (a.duty && a.duty.user_id === userId) return 'duty';
  return null;
}

// ─── 요청 상태 ───

export interface RequestStatusMeta { cls: string; label: string }

export function requestStatusMeta(r: Pick<DutySwapRequest, 'status' | 'reject_side'>): RequestStatusMeta {
  switch (r.status) {
    case 'pending_peer': return { cls: 'sp-pending', label: '상대 수락 대기' };
    case 'pending_admin': return { cls: 'sp-accepted', label: '관리자 승인 대기' };
    case 'approved': return { cls: 'sp-applied', label: '반영 완료' };
    case 'rejected': return r.reject_side === 'admin'
      ? { cls: 'sp-denied', label: '관리자 반려' }
      : { cls: 'sp-rejected', label: '상대 거절' };
    case 'canceled': return { cls: 'sp-canceled', label: '요청 취소' };
    default: return { cls: 'sp-pending', label: '대기' };
  }
}

export function kindLabel(kind: string): string {
  return kind === 'swap' ? '맞교대' : '대타';
}

export function requestSummary(r: DutySwapRequest): string {
  const from = r.requester_name || '요청자';
  const to = r.target_name || '상대';
  if (r.kind === 'swap') {
    return `${from} ↔ ${to} · 맞교대 ${dLabel(r.work_date)} ${slotLabel(r.shift)} ↔ ${r.swap_date ? dLabel(r.swap_date) : '?'} ${slotLabel(r.swap_shift || 'duty')}`;
  }
  return `${from} → ${to} · 대타 ${dLabel(r.work_date)} ${slotLabel(r.shift)} 넘기기`;
}

/** 이 사람이 처리할 몫이 남아 있는 요청 수 (상대 수락 대기 + 내가 보낸 진행 중) */
export function activeRequestCount(requests: DutySwapRequest[], userId: string): number {
  let n = 0;
  for (const r of requests || []) {
    if (r.status === 'pending_peer' && r.target_id === userId) n++;
    if ((r.status === 'pending_peer' || r.status === 'pending_admin') && r.requester_id === userId) n++;
  }
  return n;
}

export function requestsReceived(requests: DutySwapRequest[], userId: string): DutySwapRequest[] {
  return (requests || []).filter((r) => r.target_id === userId).slice().reverse();
}

export function requestsSent(requests: DutySwapRequest[], userId: string): DutySwapRequest[] {
  return (requests || []).filter((r) => r.requester_id === userId).slice().reverse();
}

// ─── 교대 작성 폼 (순수) ───

export interface DutyComposer {
  fromId: string;
  date: string;
  slot: DutySlot;
  kind: DutyRequestKind;
  toId: string | null;
  swapDate: string | null;
  reason: string;
}

export interface DutyWarning { level: 'warn' | 'block'; text: string }

/** 상대의 바꿀 날짜 기본값 — 같은 구분 중 내 날짜 다음 것 우선 */
export function defaultSwapDate(toDuties: DutyEntry[], slot: DutySlot, date: string): DutyEntry | null {
  const sameAfter = toDuties.filter((x) => x.shift === slot && x.work_date > date);
  if (sameAfter.length) return sameAfter[0];
  const same = toDuties.filter((x) => x.shift === slot);
  if (same.length) return same[0];
  const after = toDuties.filter((x) => x.work_date > date);
  if (after.length) return after[0];
  return toDuties.length ? toDuties[0] : null;
}

export function normalizeComposer(
  st: DutyComposer,
  members: DutyMember[],
  dayMap: DutyDayMap,
  dates: string[],
): DutyComposer {
  const o: DutyComposer = {
    fromId: st.fromId, date: st.date, slot: st.slot,
    kind: st.kind === 'cover' ? 'cover' : 'swap',
    toId: st.toId || null, swapDate: st.swapDate || null, reason: st.reason || '',
  };
  let others = (members || []).filter((m) => m.id !== o.fromId);
  if (o.kind === 'swap') {
    others = others.filter((m) => myDuties(Object.values(dayMap).flatMap((c) => [c.night, c.duty].filter(Boolean) as DutyEntry[]), m.id, dates).length > 0);
  }
  if (!o.toId || !others.some((m) => m.id === o.toId)) o.toId = others.length ? others[0].id : null;
  if (o.kind === 'swap' && o.toId) {
    const toDuties = myDuties(Object.values(dayMap).flatMap((c) => [c.night, c.duty].filter(Boolean) as DutyEntry[]), o.toId, dates);
    if (o.swapDate === o.date || !toDuties.some((x) => x.work_date === o.swapDate)) {
      const def = defaultSwapDate(toDuties, o.slot, o.date);
      o.swapDate = def ? def.work_date : null;
    }
  }
  if (o.kind !== 'swap') o.swapDate = null;
  return o;
}

export function swapSlotOf(dayMap: DutyDayMap, toId: string | null, swapDate: string | null): DutySlot | null {
  if (!toId || !swapDate) return null;
  return slotOfOn(dayMap, toId, swapDate);
}

export function swapWarnings(
  st: Pick<DutyComposer, 'fromId' | 'toId' | 'date' | 'slot' | 'kind' | 'swapDate'>,
  members: DutyMember[],
  dayMap: DutyDayMap,
  leaves: DutyLeaveLite[],
): DutyWarning[] {
  const out: DutyWarning[] = [];
  const byId = new Map((members || []).map((m) => [m.id, m]));
  const from = byId.get(st.fromId);
  const to = st.toId ? byId.get(st.toId) : null;
  if (!from) return out;
  const fromLeave = leaveOn(leaves, st.fromId, st.date);
  if (!to) return out;
  if (st.kind === 'swap' && st.swapDate) {
    const tl = leaveOn(leaves, st.toId!, st.swapDate);
    const fl = leaveOn(leaves, st.fromId, st.swapDate);
    const toLeaveOnMine = leaveOn(leaves, st.toId!, st.date);
    const ss = swapSlotOf(dayMap, st.toId, st.swapDate) || 'duty';
    if (tl) out.push({ level: 'warn', text: `${to.name} 님은 ${dLabel(st.swapDate)}에 ${tl.type || '연차'}예요. 지금 ${slotLabel(ss)} 배정과 겹쳐 있고, 교대하면 내가 그 근무를 맡아요.` });
    if (fl) out.push({ level: 'warn', text: `내가 ${dLabel(st.swapDate)}에 ${fl.type || '연차'}예요. ${fl.type || '연차'} 날에 ${slotLabel(ss)} 근무를 맡게 돼요.` });
    if (toLeaveOnMine) out.push({ level: 'warn', text: `${to.name} 님이 ${dLabel(st.date)}에 ${toLeaveOnMine.type || '연차'}예요. ${toLeaveOnMine.type || '연차'} 날에 ${slotLabel(st.slot)} 근무가 배정돼요.` });
  } else if (st.kind === 'cover') {
    const tl2 = leaveOn(leaves, st.toId!, st.date);
    const toSlot = slotOfOn(dayMap, st.toId!, st.date);
    if (tl2) out.push({ level: 'block', text: `${to.name} 님은 ${dLabel(st.date)}에 ${tl2.type || '연차'}예요. 대타를 받을 수 없어요 — 다른 팀원을 골라 주세요.` });
    else if (toSlot) out.push({ level: 'block', text: `${to.name} 님은 ${dLabel(st.date)}에 이미 ${slotLabel(toSlot)} 근무가 있어요.` });
    if (fromLeave) out.push({ level: 'warn', text: `내가 ${dLabel(st.date)}에 ${fromLeave.type || '연차'}예요. ${fromLeave.type || '연차'} 날의 ${slotLabel(st.slot)}을 넘기게 돼요.` });
  }
  return out;
}

export function isBlocked(warns: DutyWarning[]): boolean {
  return warns.some((w) => w.level === 'block');
}

// ─── 자동 순번 채우기 (순수 · 연차·같은 날 중복 회피) ───

export interface AutoFillStats { filled: number; night: number; duty: number; skippedLeave: number; skippedDup: number; days: string[] }
export interface AutoFillResult { inserts: Omit<DutyEntry, 'id'>[]; stats: AutoFillStats }

/**
 * 빈 날에 당직·숙직 순번 자동 배치.
 *   · 순번 = 회사 팀원(팀·이름순) — 숙직 순번 그대로, 당직 순번은 한 칸 옮긴 순서
 *   · 이어 받기: 그 구분의 이번 달 마지막 배정자 다음 사람부터
 *   · 연차(승인 휴가)인 날 건너뜀 · 같은 날 다른 근무(당직↔숙직) 중복 건너뜀
 *   · 이미 배정된 칸은 건드리지 않는다
 */
export function autoFillEntries(o: {
  companyId: string;
  dates: string[];
  entries: DutyEntry[];
  members: DutyMember[];
  leaves: DutyLeaveLite[];
}): AutoFillResult {
  const { companyId, dates, entries, members, leaves } = o;
  const stats: AutoFillStats = { filled: 0, night: 0, duty: 0, skippedLeave: 0, skippedDup: 0, days: [] };
  const roster = [...members].filter((m) => m && m.id).sort((a, b) => (a.team || '').localeCompare(b.team || '', 'ko') || a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id));
  if (roster.length === 0) return { inserts: [], stats };
  const orders: Record<DutySlot, DutyMember[]> = {
    night: roster,
    duty: roster.length > 1 ? [...roster.slice(1), roster[0]] : roster,
  };
  const dayMap = buildDayMap(entries);
  // 이어 받기 포인터 — 이번 달 마지막 배정자 다음부터
  const ptr: Record<DutySlot, number> = { night: 0, duty: 0 };
  for (const slot of ['night', 'duty'] as DutySlot[]) {
    const order = orders[slot];
    const filled = (entries || []).filter((e) => e && e.shift === slot && e.company_id === companyId && e.work_date >= dates[0] && e.work_date <= dates[dates.length - 1])
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
    for (let i = filled.length - 1; i >= 0; i--) {
      const idx = order.findIndex((m) => m.id === filled[i].user_id);
      if (idx >= 0) { ptr[slot] = (idx + 1) % order.length; break; }
    }
  }
  const inserts: Omit<DutyEntry, 'id'>[] = [];
  const seenDay = new Set<string>();
  const nowIso = new Date().toISOString();
  for (const ds of dates) {
    const cell = dayMap[ds] || {};
    for (const slot of ['night', 'duty'] as DutySlot[]) {
      if (cell[slot]) continue;
      const order = orders[slot];
      const other: DutySlot = slot === 'night' ? 'duty' : 'night';
      const otherUser = cell[other]?.user_id || null;
      for (let guard = 0; guard < order.length * 4; guard++) {
        const cand = order[ptr[slot] % order.length];
        ptr[slot] = (ptr[slot] + 1) % order.length;
        if (leaveOn(leaves, cand.id, ds)) { stats.skippedLeave++; continue; }
        if (otherUser && cand.id === otherUser) { stats.skippedDup++; continue; }
        const row: Omit<DutyEntry, 'id'> = {
          company_id: companyId, work_date: ds, user_id: cand.id, user_name: cand.name,
          team: cand.team || '', shift: slot, note: null, created_at: nowIso, updated_at: nowIso,
        };
        inserts.push(row);
        cell[slot] = { ...row, id: `auto-${ds}-${slot}` };
        dayMap[ds] = cell;
        stats.filled++;
        stats[slot]++;
        if (!seenDay.has(ds)) { seenDay.add(ds); stats.days.push(ds); }
        break;
      }
    }
  }
  return { inserts, stats };
}

// ─── 고장 자동 배정 규칙 (순수 · DB lf_resolve_fault_recipients 와 같은 규칙) ───

export function hhmmToMin(v: string | null | undefined): number | null {
  const s = String(v || '').trim();
  if (!DUTY_TIME_RE.test(s)) return null;
  return Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
}

export type FaultMode = 'work_hours' | 'off_hours' | 'weekend' | 'holiday';

export interface FaultTimeVerdict {
  /** 근무시간 외 → 당직·숙직자 자동 수신 대상인가 */
  applies: boolean;
  mode: FaultMode;
  /** 그날이 한국 법정공휴일이면 이름 */
  holidayName: string;
}

/** KST 날짜 + 분(0~1439) 기준 — 평일 근무시간(시작 이상 ~ 종료 미만)이면 false, 그 외·주말·공휴일이면 true */
export function faultRuleVerdict(dateStr: string, minutes: number, start: string, end: string): FaultTimeVerdict {
  const h = holidayOf(dateStr);
  const dow = dowOf(dateStr);
  if (h) return { applies: true, mode: 'holiday', holidayName: h.name };
  if (dow === 0 || dow === 6) return { applies: true, mode: 'weekend', holidayName: '' };
  const s = hhmmToMin(start) ?? hhmmToMin(DUTY_DEFAULT_START)!;
  const e = hhmmToMin(end) ?? hhmmToMin(DUTY_DEFAULT_END)!;
  const inWork = s <= e ? (minutes >= s && minutes < e) : (minutes >= s || minutes < e);
  return { applies: !inWork, mode: inWork ? 'work_hours' : 'off_hours', holidayName: '' };
}

/** ISO 시각(또는 Date) → KST 기준 판정 */
export function faultVerdictAt(at: Date | string | number, settings: Pick<DutySettings, 'work_start_time' | 'work_end_time'>): FaultTimeVerdict {
  const p = kstParts(at);
  const ds = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  return faultRuleVerdict(ds, p.hh * 60 + p.mm, settings.work_start_time, settings.work_end_time);
}

export interface FaultRecipient { userId: string; name: string; team: string; shift: DutySlot; workDate: string }

/**
 * 고장 자동 배정 수신자 (순수) — DB lf_resolve_fault_recipients 와 같은 규칙.
 *   · addonEnabled=false(애드온 OFF) 또는 fault_auto_assign=false → []
 *   · 평일 근무시간 안 → []
 *   · 그 외(평일 야간·주말·공휴일) → 그날 근무표의 당직·숙직자 (숙직 → 당직 순)
 */
export function resolveFaultRecipientsPure(o: {
  addonEnabled: boolean;
  settings: Pick<DutySettings, 'fault_auto_assign' | 'work_start_time' | 'work_end_time'>;
  at: Date | string | number;
  entries: DutyEntry[];
}): { recipients: FaultRecipient[]; verdict: FaultTimeVerdict } {
  const verdict = faultVerdictAt(o.at, o.settings);
  if (!o.addonEnabled) return { recipients: [], verdict };
  if (!o.settings || o.settings.fault_auto_assign !== true) return { recipients: [], verdict };
  if (!verdict.applies) return { recipients: [], verdict };
  const p = kstParts(o.at);
  const ds = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  const map = buildDayMap(o.entries);
  const cell = map[ds] || {};
  const recipients: FaultRecipient[] = [];
  for (const slot of ['night', 'duty'] as DutySlot[]) {
    const e = cell[slot];
    if (e) recipients.push({ userId: e.user_id, name: e.user_name || '', team: e.team || '', shift: slot, workDate: ds });
  }
  return { recipients, verdict };
}

// ─── DB 오류 → 문구 ───

export function dutyDbError(error: any): string {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === '42501' || /row-level security/i.test(msg)) {
    return '이 회사는 근무표 애드온이 꺼져 있거나 권한이 없어 처리할 수 없어요. 관리자에게 문의해 주세요.';
  }
  if (code === '23505' || /duplicate key/i.test(msg)) {
    return '같은 날짜·구분에 이미 배정된 근무가 있어요. 화면을 새로 확인해 주세요.';
  }
  if (code === '23514' || /violates check constraint/i.test(msg)) {
    return '입력 값이 올바르지 않아요. 날짜·시각을 다시 확인해 주세요.';
  }
  return msg || '처리하지 못했어요. 잠시 후 다시 시도해 주세요.';
}

// ─── 밴드 공지 문구 · 인쇄(PDF) 문서 ───

export function dutyNoticeText(companyName: string, ym: string): string {
  return `[${companyName} ${ymLabel(ym)} 숙직·당직표]\n` +
    `이번 달 숙직·당직 배정표입니다. 아래 표 이미지를 참고해 주세요.\n` +
    `교대가 필요하면 LiftField > 근무표에서 ‘근무 바꾸기 요청’을 보내 주세요.`;
}

function escHtml(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

export interface DutyPrintRow { date: string; night: string; duty: string; note: string }

/** 밴드 공지·인쇄용 A4 가로 표 HTML — 1일~말일 숙직·당직 이름 */
export function buildDutyPrintHtml(o: { companyName: string; ym: string; rows: DutyPrintRow[]; printedAt: string }): string {
  const half = Math.ceil(o.rows.length / 2);
  const left = o.rows.slice(0, half);
  const right = o.rows.slice(half);
  const cell = (r: DutyPrintRow | undefined, i: number) => {
    if (!r) return `<td colspan="3" class="ps-none">—</td>`;
    return `<td class="ps-d">${escHtml(dLabel(r.date))}</td><td>${r.night ? escHtml(r.night) : '<span class="ps-no">미배정</span>'}</td><td>${r.duty ? escHtml(r.duty) : '<span class="ps-no">미배정</span>'}</td>`;
  };
  const body = left.map((r, i) => `<tr>${cell(r, i)}${cell(right[i], i)}</tr>`).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escHtml(o.companyName)} ${escHtml(ymLabel(o.ym))} 숙직·당직표</title><style>
  @page { size: A4 landscape; margin: 10mm 9mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: 'Pretendard','Noto Sans KR','Noto Sans CJK KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif; color: #0F172A; font-size: 11px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding-bottom: 6px; border-bottom: 2px solid #0F172A; margin-bottom: 8px; }
  .head b { font-size: 16px; font-weight: 800; }
  .head span { font-size: 13px; font-weight: 800; }
  .head i { font-style: normal; font-size: 9.5px; font-weight: 700; color: #334155; }
  table { width: 100%; border-collapse: collapse; }
  th { font-size: 10px; font-weight: 800; color: #334155; text-align: left; padding: 4px 5px; border-bottom: 1px solid #94A3B8; background: #EEF2F6; }
  td { font-size: 11px; font-weight: 700; padding: 4px 5px; border-bottom: 1px solid #E2E8F0; white-space: nowrap; }
  td.ps-d { font-weight: 800; }
  .ps-no { color: #64748B; font-weight: 700; }
  .ps-none { color: #475569; text-align: center; }
  .foot { margin-top: 8px; padding-top: 5px; border-top: 1px solid #CBD5E1; font-size: 8.5px; color: #526075; display: flex; justify-content: space-between; }
  </style></head><body>
  <div class="head"><div><b>${escHtml(o.companyName)}</b> <span>${escHtml(ymLabel(o.ym))} 숙직·당직표</span></div><i>인쇄일 ${escHtml(o.printedAt)} · LiftField 근무표·숙직표 애드온</i></div>
  <table><thead><tr><th>날짜</th><th>숙직</th><th>당직</th><th>날짜</th><th>숙직</th><th>당직</th></tr></thead><tbody>${body}</tbody></table>
  <div class="foot"><span>LiftField 근무표·숙직표 (애드온)</span><span>교대 요청: LiftField &gt; 근무표 &gt; 근무 바꾸기 요청</span></div>
  </body></html>`;
}

/** 전용 iframe 에 인쇄 문서를 담아 인쇄 대화상자(‘PDF로 저장’)를 연다 */
export function printDutyHtml(html: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.tabIndex = -1;
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      const win = iframe.contentWindow;
      if (!doc || !win) { iframe.remove(); resolve(false); return; }
      doc.open();
      doc.write(html);
      doc.close();
      let done = false;
      const cleanup = () => {
        try { iframe.remove(); } catch { /* noop */ }
        try { window.focus(); } catch { /* noop */ }
      };
      const fire = () => {
        if (done) return;
        done = true;
        try {
          win.focus();
          try { win.addEventListener('afterprint', cleanup); } catch { /* noop */ }
          win.print();
        } catch { /* noop */ }
        try { window.focus(); } catch { /* noop */ }
        window.setTimeout(cleanup, 60000);
        resolve(true);
      };
      window.setTimeout(fire, 120);
      window.setTimeout(() => { if (!done) fire(); }, 4000);
    } catch {
      resolve(false);
    }
  });
}

/** 브라우저 현재 시각(KST) 표기 — 인쇄일 */
export function nowKstLabel(d: Date = new Date()): string {
  const p = kstParts(d);
  return `${p.y}.${pad2(p.m)}.${pad2(p.d)} ${pad2(p.hh)}:${pad2(p.mm)}`;
}

/** 공휴일이면 짧은 이름 (달력 셀 표시용) */
export function holidayLabel(ds: string): string {
  return holidayShortName(ds);
}

export function isHolidayOrWeekend(ds: string): boolean {
  return isWeekend(ds) || !!holidayOf(ds);
}
