// lib/dutyRoster.ts
// ─────────────────────────────────────────────────────────────
// 근무표 · 숙직표 — 「근무·휴가」 통합 메뉴 안의 기본 기능(초심플 고장 자동 배정판) — 공용 순수 헬퍼 (DB·네트워크 없음)
//   · 2027-01-02 「근무·휴가」 통합 메뉴: 기본 메뉴(members → 근무·휴가) 안의 기본 제공 기능 — 이 파일은 아무 것도 자동 실행하지 않는다
//     (예전 addons.dutyRoster 스위치 값은 읽지 않고 보존만 한다)
//   · 근무 구분 4종: duty(당직) · night(숙직) · day(주간) · off(휴무)
//   · 교대 유형 2종: swap(맞교대 1:1) · cover(대타 하루 넘기기)
//   · 요청 상태 5종: pending_peer(상대 수락 대기) · pending_admin(관리자 승인 대기)
//                  · approved(반영 완료) · rejected(거절/반려) · canceled(취소)
//   · 고장 자동 배정 규칙: 숙직표 사용 ON(기본 메뉴 「근무·휴가」 ON · 예전 addons.dutyRoster===true 호환) + fault_auto_assign ON 일 때
//       평일 work_start_time~work_end_time(기본 08:30~17:30) 외 · 주말 · 한국 공휴일 → 그날 당직·숙직자
//     2027-01-02 정정(보스): 근무 하루의 경계는 교대 시각(work_start_time, 기본 08:30)이다.
//       KST 00:00~08:29 는 전날의 근무(예: 토 08:30 ~ 일 08:29 = 토요일 근무자 24시간) → 근무 기준일로 판정·조회
//     앱(서버 /api/fault/notify)은 resolveFaultRecipientsPure/faultRuleVerdict 를 쓴다.
//     (DB 함수 lf_resolve_fault_recipients 는 예전 자정 기준 그대로 남아 있고 앱에서 더 부르지 않는다)
//     ※ 정리 필요(90단계 보고): DB 의 public.lf_duty_roster_enabled 도 아직 addons.dutyRoster 만 읽는다
//       → RLS(근무표 4개 테이블)가 새 회사(스위치 없는 회사)의 숙직표 조회·저장을 막는다. DB 함수 교체 필요(이번 범위 밖 · DB 변경 0).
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
  /** 78단계: null 허용 = 미가입(이름만) 배정 */
  user_id: string | null;
  user_name: string | null;
  team: string | null;
  shift: DutyShift;
  /** 78단계: 같은 날 같은 구분에서 몇 번째 칸인지(1·2) — 없으면 1 */
  slot?: number | null;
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
  /** 78단계: 요청한 칸 번호(1·2) — 없으면 1 */
  slot?: number | null;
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
  /** 78단계: 근무 인원(구분마다 칸 수) — 1명(기본) · 2명(하루 숙직 1번·2번 두 칸) */
  slots_per_shift: 1 | 2;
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
  slots_per_shift: 1,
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
    slots_per_shift: Number(o.slots_per_shift) === 2 ? 2 : 1,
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

// ─── 근무표 조회 도우미 (78단계: 하루 같은 구분에 1번·2번 두 칸) ───

/** 하루 한 칸 모음 — night(숙직) · duty(당직) 각각 slot 오름차순 */
export interface DutyDayCell { night: DutyEntry[]; duty: DutyEntry[]; }
export type DutyDayMap = Record<string, DutyDayCell>;

/** 칸 번호 — 저장값이 없거나 이상하면 1 (1인 회사 기본) */
export function entrySlot(e?: Pick<DutyEntry, 'slot'> | null): 1 | 2 {
  return e && Number(e.slot) === 2 ? 2 : 1;
}

/** 미가입(이름만) 배정 — user_id 가 없다 */
export function isGuestEntry(e?: Pick<DutyEntry, 'user_id'> | null): boolean {
  return !!e && !e.user_id;
}

export function slotsPerShiftOf(settings?: Pick<DutySettings, 'slots_per_shift'> | null): 1 | 2 {
  return settings && Number(settings.slots_per_shift) === 2 ? 2 : 1;
}

export interface DutyCellDef { shift: DutySlot; slot: 1 | 2; label: string; short: string }

/** 근무 인원에 따른 하루 기본 칸 — 1명: 숙직·당직 각 1칸 / 2명: 숙직 1번·2번 두 칸 */
export function dutyCellsFor(slotsPerShift: 1 | 2 = 1): DutyCellDef[] {
  if (slotsPerShift === 2) {
    return [
      { shift: 'night', slot: 1, label: '숙직 1번', short: '숙1' },
      { shift: 'night', slot: 2, label: '숙직 2번', short: '숙2' },
    ];
  }
  return [
    { shift: 'night', slot: 1, label: '숙직', short: '숙' },
    { shift: 'duty', slot: 1, label: '당직', short: '당' },
  ];
}

/** 칸 이름 — 2명 모드의 숙직은 '숙직 1번'·'숙직 2번', 그 외는 '숙직'·'당직' (번호 없이 넘어오면 번호 없이) */
export function cellLabelOf(cell: { shift: DutySlot; slot?: number | null }, slotsPerShift: 1 | 2 = 1): string {
  if (cell.slot === null || cell.slot === undefined) return slotLabel(cell.shift);
  const no: 1 | 2 = Number(cell.slot) === 2 ? 2 : 1;
  if (cell.shift === 'night' && (slotsPerShift === 2 || no === 2)) return `숙직 ${no}번`;
  if (no === 2) return `${slotLabel(cell.shift)} ${no}번`;
  return slotLabel(cell.shift);
}

export function buildDayMap(entries: DutyEntry[]): DutyDayMap {
  const map: DutyDayMap = {};
  for (const e of entries || []) {
    if (!e || !e.work_date) continue;
    if (e.shift !== 'night' && e.shift !== 'duty') continue;
    const cell = map[e.work_date] || (map[e.work_date] = { night: [], duty: [] });
    cell[e.shift].push(e);
  }
  for (const k of Object.keys(map)) {
    map[k].night.sort((a, b) => entrySlot(a) - entrySlot(b));
    map[k].duty.sort((a, b) => entrySlot(a) - entrySlot(b));
  }
  return map;
}

/** 그날 그 구분의 모든 칸 (slot 오름차순) */
export function shiftEntries(dayMap: DutyDayMap, ds: string, shift: DutySlot): DutyEntry[] {
  return (dayMap[ds] && dayMap[ds][shift]) || [];
}

/** 그날 그 구분의 특정 칸(1·2) 배정 */
export function entryAt(dayMap: DutyDayMap, ds: string, shift: DutySlot, slot: number = 1): DutyEntry | undefined {
  const no: 1 | 2 = Number(slot) === 2 ? 2 : 1;
  return shiftEntries(dayMap, ds, shift).find((e) => entrySlot(e) === no);
}

export function dayEntriesOf(dayMap: DutyDayMap, ds: string): DutyEntry[] {
  return [...shiftEntries(dayMap, ds, 'night'), ...shiftEntries(dayMap, ds, 'duty')];
}

export function allEntriesOf(dayMap: DutyDayMap): DutyEntry[] {
  const out: DutyEntry[] = [];
  for (const ds of Object.keys(dayMap)) out.push(...dayEntriesOf(dayMap, ds));
  return out;
}

/** 그날 그 사람의 배정(하루 한 사람 1근무) */
export function entryOfOn(dayMap: DutyDayMap, userId: string, ds: string): DutyEntry | undefined {
  return dayEntriesOf(dayMap, ds).find((e) => !!e.user_id && e.user_id === userId);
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
    if (!e.user_id) continue; // 미가입(이름만) 배정은 연차가 없다
    if (set && !set.has(e.work_date)) continue;
    const lv = leaveOn(leaves, e.user_id, e.work_date);
    if (lv) out.push({ date: e.work_date, userId: e.user_id, name: e.user_name || '', shift: e.shift, leaveType: lv.type || '연차' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.shift.localeCompare(b.shift));
}

export function unfilledOf(dayMap: DutyDayMap, dates: string[], slotsPerShift: 1 | 2 = 1): { slots: number; days: number; list: string[] } {
  const cells = dutyCellsFor(slotsPerShift);
  let slots = 0;
  const list: string[] = [];
  for (const ds of dates) {
    let miss = 0;
    for (const c of cells) if (!entryAt(dayMap, ds, c.shift, c.slot)) miss++;
    if (miss) { slots += miss; list.push(ds); }
  }
  return { slots, days: list.length, list };
}

export function slotOfOn(dayMap: DutyDayMap, userId: string, ds: string): DutySlot | null {
  const e = entryOfOn(dayMap, userId, ds);
  return e ? (e.shift as DutySlot) : null;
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
  /** 78단계: 내 배정 칸 번호(1·2) */
  slotNo: 1 | 2;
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
    fromId: st.fromId, date: st.date, slot: st.slot, slotNo: st.slotNo === 2 ? 2 : 1,
    kind: st.kind === 'cover' ? 'cover' : 'swap',
    toId: st.toId || null, swapDate: st.swapDate || null, reason: st.reason || '',
  };
  let others = (members || []).filter((m) => m.id !== o.fromId);
  if (o.kind === 'swap') {
    others = others.filter((m) => myDuties(allEntriesOf(dayMap), m.id, dates).length > 0);
  }
  if (!o.toId || !others.some((m) => m.id === o.toId)) o.toId = others.length ? others[0].id : null;
  if (o.kind === 'swap' && o.toId) {
    const toDuties = myDuties(allEntriesOf(dayMap), o.toId, dates);
    if (o.swapDate === o.date || !toDuties.some((x) => x.work_date === o.swapDate)) {
      const def = defaultSwapDate(toDuties, o.slot, o.date);
      o.swapDate = def ? def.work_date : null;
    }
  }
  if (o.kind !== 'swap') o.swapDate = null;
  return o;
}

export function swapEntryOf(dayMap: DutyDayMap, toId: string | null, swapDate: string | null): DutyEntry | null {
  if (!toId || !swapDate) return null;
  return entryOfOn(dayMap, toId, swapDate) || null;
}

export function swapSlotOf(dayMap: DutyDayMap, toId: string | null, swapDate: string | null): DutySlot | null {
  const e = swapEntryOf(dayMap, toId, swapDate);
  return e ? (e.shift as DutySlot) : null;
}

export function swapWarnings(
  st: Pick<DutyComposer, 'fromId' | 'toId' | 'date' | 'slot' | 'slotNo' | 'kind' | 'swapDate'>,
  members: DutyMember[],
  dayMap: DutyDayMap,
  leaves: DutyLeaveLite[],
  slotsPerShift: 1 | 2 = 1,
): DutyWarning[] {
  const out: DutyWarning[] = [];
  const byId = new Map((members || []).map((m) => [m.id, m]));
  const from = byId.get(st.fromId);
  const to = st.toId ? byId.get(st.toId) : null;
  if (!from) return out;
  const fromLeave = leaveOn(leaves, st.fromId, st.date);
  if (!to) return out;
  const fromLbl = cellLabelOf({ shift: st.slot, slot: st.slotNo }, slotsPerShift);
  if (st.kind === 'swap' && st.swapDate) {
    const tl = leaveOn(leaves, st.toId!, st.swapDate);
    const fl = leaveOn(leaves, st.fromId, st.swapDate);
    const toLeaveOnMine = leaveOn(leaves, st.toId!, st.date);
    const toSwap = swapEntryOf(dayMap, st.toId, st.swapDate);
    const ss = (toSwap?.shift as DutySlot) || swapSlotOf(dayMap, st.toId, st.swapDate) || 'duty';
    const ssLbl = cellLabelOf({ shift: ss, slot: toSwap ? entrySlot(toSwap) : 1 }, slotsPerShift);
    if (tl) out.push({ level: 'warn', text: `${to.name} 님은 ${dLabel(st.swapDate)}에 ${tl.type || '연차'}예요. 지금 ${ssLbl} 배정과 겹쳐 있고, 교대하면 내가 그 근무를 맡아요.` });
    if (fl) out.push({ level: 'warn', text: `내가 ${dLabel(st.swapDate)}에 ${fl.type || '연차'}예요. ${fl.type || '연차'} 날에 ${ssLbl} 근무를 맡게 돼요.` });
    if (toLeaveOnMine) out.push({ level: 'warn', text: `${to.name} 님이 ${dLabel(st.date)}에 ${toLeaveOnMine.type || '연차'}예요. ${toLeaveOnMine.type || '연차'} 날에 ${fromLbl} 근무가 배정돼요.` });
  } else if (st.kind === 'cover') {
    const tl2 = leaveOn(leaves, st.toId!, st.date);
    const toSlot = slotOfOn(dayMap, st.toId!, st.date);
    const toEnt = entryOfOn(dayMap, st.toId!, st.date);
    if (tl2) out.push({ level: 'block', text: `${to.name} 님은 ${dLabel(st.date)}에 ${tl2.type || '연차'}예요. 대타를 받을 수 없어요 — 다른 팀원을 골라 주세요.` });
    else if (toSlot) out.push({ level: 'block', text: `${to.name} 님은 ${dLabel(st.date)}에 이미 ${cellLabelOf({ shift: toSlot, slot: toEnt ? entrySlot(toEnt) : 1 }, slotsPerShift)} 근무가 있어요.` });
    if (fromLeave) out.push({ level: 'warn', text: `내가 ${dLabel(st.date)}에 ${fromLeave.type || '연차'}예요. ${fromLeave.type || '연차'} 날의 ${fromLbl}을 넘기게 돼요.` });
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
 *   · 순번 = 회사 팀원(팀·이름순) — 숙직 순번 그대로, 당직·2번 순번은 한 칸 옮긴 순서
 *   · 78단계: 근무 인원 2명이면 하루 숙직 1번·2번 두 칸을 각자의 순번으로 채운다
 *   · 이어 받기: 그 칸의 이번 달 마지막 배정자 다음 사람부터
 *   · 연차(승인 휴가)인 날 건너뜀 · 같은 날 다른 칸(다른 근무) 중복 건너뜀
 *   · 이미 배정된 칸은 건드리지 않는다 (미가입 이름만 배정도 채워진 칸으로 본다)
 */
export function autoFillEntries(o: {
  companyId: string;
  dates: string[];
  entries: DutyEntry[];
  members: DutyMember[];
  leaves: DutyLeaveLite[];
  /** 78단계: 근무 인원 — 2명이면 숙직 1번·2번 두 칸을 순번으로 채운다 */
  slotsPerShift?: 1 | 2;
}): AutoFillResult {
  const { companyId, dates, entries, members, leaves } = o;
  const sp: 1 | 2 = o.slotsPerShift === 2 ? 2 : 1;
  const stats: AutoFillStats = { filled: 0, night: 0, duty: 0, skippedLeave: 0, skippedDup: 0, days: [] };
  const roster = [...members].filter((m) => m && m.id).sort((a, b) => (a.team || '').localeCompare(b.team || '', 'ko') || a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id));
  if (roster.length === 0) return { inserts: [], stats };
  const cells = dutyCellsFor(sp);
  const cellKey = (c: DutyCellDef) => `${c.shift}:${c.slot}`;
  const rotate = (n: number) => (roster.length > 1 ? [...roster.slice(n % roster.length), ...roster.slice(0, n % roster.length)] : roster);
  const orders: Record<string, DutyMember[]> = {};
  for (const c of cells) orders[cellKey(c)] = c.shift === 'duty' || c.slot === 2 ? rotate(1) : roster;
  const dayMap = buildDayMap(entries);
  // 이어 받기 포인터 — 그 칸의 이번 달 마지막 배정자 다음부터
  const ptr: Record<string, number> = {};
  for (const c of cells) {
    const key = cellKey(c);
    const order = orders[key];
    ptr[key] = 0;
    const filled = (entries || []).filter((e) => e && e.company_id === companyId && e.shift === c.shift && entrySlot(e) === c.slot
      && e.work_date >= dates[0] && e.work_date <= dates[dates.length - 1])
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
    for (let i = filled.length - 1; i >= 0; i--) {
      const idx = order.findIndex((m) => m.id === filled[i].user_id);
      if (idx >= 0) { ptr[key] = (idx + 1) % order.length; break; }
    }
  }
  const inserts: Omit<DutyEntry, 'id'>[] = [];
  const seenDay = new Set<string>();
  const nowIso = new Date().toISOString();
  for (const ds of dates) {
    for (const c of cells) {
      if (entryAt(dayMap, ds, c.shift, c.slot)) continue;
      const key = cellKey(c);
      const order = orders[key];
      // 같은 날 이미 배정된 사람(다른 칸 포함, 미가입 제외) — 하루 한 사람 1근무
      const taken = new Set(dayEntriesOf(dayMap, ds).map((e) => e.user_id).filter(Boolean) as string[]);
      for (let guard = 0; guard < order.length * 4; guard++) {
        const cand = order[ptr[key] % order.length];
        ptr[key] = (ptr[key] + 1) % order.length;
        if (leaveOn(leaves, cand.id, ds)) { stats.skippedLeave++; continue; }
        if (taken.has(cand.id)) { stats.skippedDup++; continue; }
        const row: Omit<DutyEntry, 'id'> = {
          company_id: companyId, work_date: ds, user_id: cand.id, user_name: cand.name,
          team: cand.team || '', shift: c.shift, slot: c.slot, note: null, created_at: nowIso, updated_at: nowIso,
        };
        inserts.push(row);
        const cell = dayMap[ds] || (dayMap[ds] = { night: [], duty: [] });
        cell[c.shift].push({ ...row, id: `auto-${ds}-${c.shift}-${c.slot}` });
        cell[c.shift].sort((a, b) => entrySlot(a) - entrySlot(b));
        taken.add(cand.id);
        stats.filled++;
        if (c.shift === 'night') stats.night++; else stats.duty++;
        if (!seenDay.has(ds)) { seenDay.add(ds); stats.days.push(ds); }
        break;
      }
    }
  }
  return { inserts, stats };
}

// ─── 고장 자동 배정 규칙 (순수 · 교대 시각 기준 근무 기준일) ───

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
  /** 근무 기준일이 한국 법정공휴일이면 이름 */
  holidayName: string;
  /** 근무 기준일 YYYY-MM-DD — 교대 시각(work_start_time, 기본 08:30) 기준, 그 시각 전(00:00~08:29)은 전날 */
  workDate: string;
  /** 접수 시각의 KST 달력 날짜 YYYY-MM-DD */
  calendarDate: string;
  /** 근무 기준일의 요일 (0=일 … 6=토) */
  workDow: number;
}

/**
 * 교대 시각 기준 근무 기준일 — KST 달력 날짜(dateStr) + 분(0~1439) 이 교대 시각 전이면 전날이 그 근무일이다.
 *   · start 08:30 → 2027-01-03(일) 07:00 은 2027-01-02(토) 근무 (토 08:30 ~ 일 08:29)
 *   · 월초·연초도 안전 (2027-01-01 07:00 → 2026-12-31 · 2027-02-01 07:00 → 2027-01-31)
 */
export function dutyDateOf(dateStr: string, minutes: number, start?: string | null): string {
  const s = hhmmToMin(start) ?? hhmmToMin(DUTY_DEFAULT_START)!;
  return minutes < s ? isoAddDays(dateStr, -1) : dateStr;
}

/** ISO 시각(또는 Date) → 교대 시각 기준 근무 기준일 (KST YYYY-MM-DD) */
export function dutyDateAt(at: Date | string | number, start?: string | null): string {
  const p = kstParts(at);
  return dutyDateOf(`${p.y}-${pad2(p.m)}-${pad2(p.d)}`, p.hh * 60 + p.mm, start);
}

/**
 * KST 날짜 + 분(0~1439) 기준 판정 — 근무 기준일(교대 시각 전이면 전날)로 주말·공휴일·업무시간을 가른다.
 *   · 근무 기준일이 공휴일 → holiday · 주말 → weekend
 *   · 평일 근무시간(시작 이상 ~ 종료 미만)이면 applies=false(work_hours), 그 외는 true(off_hours)
 */
export function faultRuleVerdict(dateStr: string, minutes: number, start: string, end: string): FaultTimeVerdict {
  const s = hhmmToMin(start) ?? hhmmToMin(DUTY_DEFAULT_START)!;
  const e = hhmmToMin(end) ?? hhmmToMin(DUTY_DEFAULT_END)!;
  const workDate = dutyDateOf(dateStr, minutes, start);
  const h = holidayOf(workDate);
  const dow = dowOf(workDate);
  const base = { workDate, calendarDate: dateStr, workDow: dow };
  if (h) return { ...base, applies: true, mode: 'holiday', holidayName: h.name };
  if (dow === 0 || dow === 6) return { ...base, applies: true, mode: 'weekend', holidayName: '' };
  const inWork = s <= e ? (minutes >= s && minutes < e) : (minutes >= s || minutes < e);
  return { ...base, applies: !inWork, mode: inWork ? 'work_hours' : 'off_hours', holidayName: '' };
}

/** ISO 시각(또는 Date) → KST·교대 시각 기준 판정 */
export function faultVerdictAt(at: Date | string | number, settings: Pick<DutySettings, 'work_start_time' | 'work_end_time'>): FaultTimeVerdict {
  const p = kstParts(at);
  const ds = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  return faultRuleVerdict(ds, p.hh * 60 + p.mm, settings.work_start_time, settings.work_end_time);
}

export interface FaultRecipient { userId: string; name: string; team: string; shift: DutySlot; workDate: string; slot: 1 | 2 }

/**
 * 고장 자동 배정 수신자 (순수) — 교대 시각 기준 근무 기준일의 근무표에서 고른다.
 *   · addonEnabled=false(애드온 OFF) 또는 fault_auto_assign=false → []
 *   · 평일 근무시간 안 → []
 *   · 그 외(평일 야간·주말·공휴일) → 근무 기준일(00:00~08:29 는 전날) 근무표의 숙직·당직자 (숙직 → 당직, 각 칸은 1번 → 2번)
 *   · 78단계: user_id 가 있는 실제 가입자만 — 미가입(이름만) 배정은 제외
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
  const ds = verdict.workDate; // 교대 시각 기준 근무 기준일(00:00~08:29 는 전날)
  const map = buildDayMap(o.entries);
  const recipients: FaultRecipient[] = [];
  for (const e of dayEntriesOf(map, ds)) {
    if (!e.user_id) continue; // 미가입은 고장 알림을 받지 않는다 (DB 함수와 동일)
    recipients.push({ userId: e.user_id, name: e.user_name || '', team: e.team || '', shift: e.shift as DutySlot, workDate: ds, slot: entrySlot(e) });
  }
  return { recipients, verdict };
}

// ─── DB 오류 → 문구 ───

export function dutyDbError(error: any): string {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === '42501' || /row-level security/i.test(msg)) {
    return '이 회사는 근무·휴가 메뉴가 꺼져 있거나 권한이 없어 처리할 수 없어요. 관리자에게 문의해 주세요.';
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
    `교대가 필요하면 LiftField > 근무·휴가 > 숙직표에서 ‘근무 바꾸기 요청’을 보내 주세요.`;
}

function escHtml(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

export interface DutyPrintRow { date: string; night: string; duty: string; note: string }

/** 밴드 공지·인쇄용 A4 가로 표 HTML — 1일~말일 숙직·당직 이름 (78단계: 2명 모드는 숙직 1번·2번) */
export function buildDutyPrintHtml(o: { companyName: string; ym: string; rows: DutyPrintRow[]; printedAt: string; slotsPerShift?: 1 | 2 }): string {
  const sp: 1 | 2 = o.slotsPerShift === 2 ? 2 : 1;
  const h1 = sp === 2 ? '숙직 1번' : '숙직';
  const h2 = sp === 2 ? '숙직 2번' : '당직';
  const titleTail = sp === 2 ? '숙직 1번·2번' : '숙직·당직';
  const half = Math.ceil(o.rows.length / 2);
  const left = o.rows.slice(0, half);
  const right = o.rows.slice(half);
  const cell = (r: DutyPrintRow | undefined, i: number) => {
    if (!r) return `<td colspan="3" class="ps-none">—</td>`;
    return `<td class="ps-d">${escHtml(dLabel(r.date))}</td><td>${r.night ? escHtml(r.night) : '<span class="ps-no">미배정</span>'}</td><td>${r.duty ? escHtml(r.duty) : '<span class="ps-no">미배정</span>'}</td>`;
  };
  const body = left.map((r, i) => `<tr>${cell(r, i)}${cell(right[i], i)}</tr>`).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escHtml(o.companyName)} ${escHtml(ymLabel(o.ym))} ${titleTail}표</title><style>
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
  <div class="head"><div><b>${escHtml(o.companyName)}</b> <span>${escHtml(ymLabel(o.ym))} ${titleTail}표</span></div><i>인쇄일 ${escHtml(o.printedAt)} · LiftField 근무·휴가</i></div>
  <table><thead><tr><th>날짜</th><th>${h1}</th><th>${h2}</th><th>날짜</th><th>${h1}</th><th>${h2}</th></tr></thead><tbody>${body}</tbody></table>
  <div class="foot"><span>LiftField 근무·휴가 · 근무표·숙직표</span><span>교대 요청: LiftField &gt; 근무·휴가 &gt; 숙직표 &gt; 근무 바꾸기 요청</span></div>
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
