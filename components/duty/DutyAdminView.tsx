'use client';

// components/duty/DutyAdminView.tsx
// ─────────────────────────────────────────────────────────────
// 근무표 · 숙직표(초심플 고장 자동 배정판) — 관리자 화면
//   · 2027-01-02 「근무·휴가」 통합 메뉴 — 애드온 스위치(addons.dutyRoster)에서 빠져 기본 메뉴로 이동
//     (스위치 값은 읽지 않는다). `/leave?tab=duty` 탭 안(embedded)과 `/duty/admin` 단독 화면 양쪽에서 쓴다
//   · 숙직표 데이터가 없는 회사(설정 행도 근무표도 없음)는 빈 화면 + [근무표 만들기] 버튼
//   · role 가드: 팀원은 /duty 로 · 개인 계정은 /work 로
//   · KPI 5칸(이번 달 숙직 · 당직 · 미배정 · 연차 충돌 · 승인 대기)
//   · 월간 달력 ↔ 매트릭스 · 자동 순번 채우기(연차 회피) · 표 인쇄·PDF 안내 + 밴드 공지 문구 복사
//   · 초심플 ‘고장 자동 배정’ 한 줄 카드(ON/OFF 스위치 1개 + 평일 [08:30]~[17:30] 외·주말/공휴일 → 당직·숙직자 자동)
//   · 교대 요청 승인/반려 + 반영 방식 전환(상대 수락 즉시 자동 ↔ 관리자 승인 후) · 변경 이력
//   · 78단계: 근무 인원 1명/2명(숙직 1번·2번 두 칸) · 달력 칸 눌러 배정/수정(직접 이름 입력 = 미가입) · 미가입 배지 · 미가입은 고장 자동 배정 제외
// ─────────────────────────────────────────────────────────────
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { DutyIcon } from '@/components/duty/parts';
import { MgCalClock, MgPlus } from '@/components/duty/mergeIcons';
import DutyTodayCard, { ShBadge, TeamAvatar } from '@/components/duty/DutyTodayCard';
import {
  DUTY_DEFAULT_END, DUTY_DEFAULT_START, DUTY_TIME_RE, DUTY_WEEKDAYS, autoFillEntries, buildDayMap, buildDutyPrintHtml,
  cellLabelOf, conflictList, dFull, dLabel, dLong, datesOfMonth, dayEntriesOf, dowOf, dutyCellsFor, dutyDbError, dutyNoticeText, entryAt, entryOfOn, entrySlot, hhmmToMin, holidayLabel,
  isGuestEntry, isoAddDays, kstDateStr, leaveOn, logTime, myDuties, nowKstLabel, printDutyHtml, requestStatusMeta, settingsOf,
  slotLabel, slotsPerShiftOf, unfilledOf, ymAdd, ymLabel, ymOf,
  type DutyCellDef, type DutyDayMap, type DutyEntry, type DutyLeaveLite, type DutyLog, type DutyMember, type DutySettings,
  type DutySlot, type DutySwapRequest,
} from '@/lib/dutyRoster';
import { holidayOf } from '@/lib/korean-holidays';

interface Me { uid: string; name: string; role: string; companyId: string; companyName: string }

function roleLabel(role: string): string {
  if (role === 'admin') return '관리자';
  if (role === 'super_admin') return '개발자';
  return '팀원';
}

const WEEK_HEAD = ['일', '월', '화', '수', '목', '금', '토'];
const wdOf = (ds: string) => DUTY_WEEKDAYS[dowOf(ds)];

// 73단계: 딥링크(/duty/admin?tab=requests) — useSearchParams 는 Suspense 경계 안에서 읽는다.
type DutyAdminInfo = { filled: number; ym: string; todayNames: string; todayLabel: string };
export default function DutyAdminView({ embedded = false, onInfo }: { embedded?: boolean; onInfo?: (info: DutyAdminInfo) => void }) {
  return (
    <Suspense fallback={<div className="lf-duty" data-duty="admin" data-embedded={embedded ? '1' : undefined}><div className="duty-loading" role="status">불러오는 중…</div></div>}>
      <DutyAdminInner embedded={embedded} onInfo={onInfo} />
    </Suspense>
  );
}

function DutyAdminInner({ embedded, onInfo }: { embedded: boolean; onInfo?: (info: DutyAdminInfo) => void }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 2027-01-02: 통합 메뉴에서는 /leave?tab=duty&sub=requests · 단독 /duty/admin?tab=requests 둘 다 받는다
  const focusRequests = searchParams.get('tab') === 'requests' || searchParams.get('sub') === 'requests';
  const reqRef = useRef<HTMLElement | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const [phase, setPhase] = useState<'loading' | 'ready'>('loading');
  const [hasSettings, setHasSettings] = useState(false);
  const [creating, setCreating] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<DutyMember[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [entries, setEntries] = useState<DutyEntry[]>([]);
  const [leaves, setLeaves] = useState<DutyLeaveLite[]>([]);
  const [requests, setRequests] = useState<DutySwapRequest[]>([]);
  const [settings, setSettings] = useState<DutySettings | null>(null);
  const [logs, setLogs] = useState<DutyLog[]>([]);
  const [loadingMonth, setLoadingMonth] = useState(false);
  const [busy, setBusy] = useState(false);
  // 78단계: 배정 입력·수정 시트 (1명 모드 = 숙직·당직 / 2명 모드 = 숙직 1번·2번 · 직접 이름 입력 = 미가입)
  const [assign, setAssign] = useState<{ date: string; shift: DutySlot; slot: 1 | 2; entryId: string | null } | null>(null);
  const [assignChoice, setAssignChoice] = useState('');
  const [guestName, setGuestName] = useState('');

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);
  const [ym, setYm] = useState(thisYm);
  const [view, setView] = useState<'cal' | 'matrix'>('cal');
  const [printOpen, setPrintOpen] = useState(false);
  const [startVal, setStartVal] = useState(DUTY_DEFAULT_START);
  const [endVal, setEndVal] = useState(DUTY_DEFAULT_END);
  const handledRef = useRef(false);

  const dates = useMemo(() => datesOfMonth(ym), [ym]);
  const tomorrow = isoAddDays(today, 1);

  const loadMonth = useCallback(async (cid: string, ymStr: string) => {
    const ds = datesOfMonth(ymStr);
    const from = ds[0];
    const to = ds[ds.length - 1] >= tomorrow && ymStr === thisYm ? (ds[ds.length - 1] >= tomorrow ? ds[ds.length - 1] : tomorrow) : ds[ds.length - 1];
    setLoadingMonth(true);
    try {
      const [eRes, lRes] = await Promise.all([
        supabase.from('duty_roster_entries').select('*').eq('company_id', cid).gte('work_date', from).lte('work_date', to),
        supabase.from('leave_requests').select('*').eq('company_id', cid).eq('status', 'approved').lte('start_date', to).gte('end_date', from),
      ]);
      if (eRes.error) toast.error('근무표를 불러오지 못했어요: ' + eRes.error.message);
      setEntries(((eRes.data || []) as DutyEntry[]));
      setLeaves(((lRes.data || []) as DutyLeaveLite[]));
    } finally {
      setLoadingMonth(false);
    }
  }, [toast, tomorrow, thisYm]);

  const loadSide = useCallback(async (cid: string) => {
    const [rRes, sRes, lRes] = await Promise.all([
      supabase.from('duty_swap_requests').select('*').eq('company_id', cid).order('created_at', { ascending: false }).limit(100),
      supabase.from('duty_roster_settings').select('*').eq('company_id', cid).maybeSingle(),
      supabase.from('duty_roster_logs').select('*').eq('company_id', cid).order('created_at', { ascending: false }).limit(30),
    ]);
    setRequests(((rRes.data || []) as DutySwapRequest[]));
    setHasSettings(!!sRes.data);
    const st = settingsOf(sRes.data, cid);
    setSettings(st);
    setStartVal(st.work_start_time);
    setEndVal(st.work_end_time);
    setLogs(((lRes.data || []) as DutyLog[]));
  }, []);

  // ─── 인증 + 관리자 가드 + 기초 데이터 (2027-01-02: 애드온 스위치 게이트 제거 — 기본 메뉴 「근무·휴가 > 근무표·숙직표」) ───
  useEffect(() => {
    if (handledRef.current) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (handledRef.current) return;
      if (!session) {
        if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') router.push('/login');
        return;
      }
      handledRef.current = true;
      const uid = session.user.id;
      const { data: u, error } = await supabase.from('users').select('*').eq('id', uid).single();
      if (error || !u) { router.push('/login'); return; }
      if (!u.company_id) { router.push('/'); return; }
      if (u.account_type === 'personal') { router.replace('/work'); return; }
      const isAdmin = u.role === 'admin' || u.super_admin === true;
      if (!isAdmin) { router.replace('/duty'); return; }
      let cname = '';
      try {
        const { data: co } = await supabase.from('companies').select('company_name, name').eq('id', u.company_id).maybeSingle();
        cname = String((co as any)?.company_name || (co as any)?.name || '');
      } catch { cname = ''; }
      const info: Me = {
        uid, name: u.name || '', role: u.role || 'member',
        companyId: String(u.company_id), companyName: cname || '우리 회사',
      };
      setMe(info);

      const uRes = await supabase.from('users').select('id, name, team, role, phone, super_admin, account_type').eq('company_id', info.companyId);
      const all: any[] = ((uRes.data || []) as any[]).filter((x) => x && x.super_admin !== true && x.account_type !== 'personal');
      const field = all.filter((x) => x.role !== 'admin');
      const rosterSrc = field.length ? field : all;
      const mem: DutyMember[] = rosterSrc.map((x) => ({
        id: String(x.id), name: String(x.name || ''), team: String(x.team || ''), role: String(x.role || 'member'), phone: String(x.phone || ''),
      }));
      const teams: string[] = [];
      for (const m of mem) if (m.team && !teams.includes(m.team)) teams.push(m.team);
      setMembers(mem);
      setTeamNames(teams);
      await Promise.all([loadMonth(info.companyId, thisYm), loadSide(info.companyId)]);
      setPhase('ready');
    });
    return () => { subscription.unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 73단계: ?tab=requests 딥링크 — 데이터 로드 뒤 교대 요청 처리 카드로 스크롤 + 강조
  useEffect(() => {
    if (!focusRequests || phase !== 'ready') return;
    const t = window.setTimeout(() => {
      try { reqRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* noop */ }
    }, 350);
    return () => window.clearTimeout(t);
  }, [focusRequests, phase]);

  // 월 이동
  const goMonth = async (delta: number) => {
    if (!me) return;
    const next = ymAdd(ym, delta);
    setYm(next);
    await loadMonth(me.companyId, next);
  };
  const goThisMonth = async () => {
    if (!me || ym === thisYm) return;
    setYm(thisYm);
    await loadMonth(me.companyId, thisYm);
  };

  const closePrint = useCallback(() => setPrintOpen(false), []);
  useBackClose(printOpen, closePrint);
  useBodyScrollLock(printOpen);
  const closeAssign = useCallback(() => setAssign(null), []);
  useBackClose(!!assign, closeAssign);
  useBodyScrollLock(!!assign);
  useEffect(() => {
    if (!printOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPrintOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [printOpen]);
  useEffect(() => {
    if (!assign) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAssign(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assign]);

  const dayMap: DutyDayMap = useMemo(() => buildDayMap(entries), [entries]);
  const conflicts = useMemo(() => conflictList(entries, leaves, dates), [entries, leaves, dates]);
  const conflictByDate = useMemo(() => {
    const m: Record<string, typeof conflicts> = {};
    for (const c of conflicts) (m[c.date] || (m[c.date] = [])).push(c);
    return m;
  }, [conflicts]);
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const st = settings || settingsOf(null, me?.companyId || '');
  const sp = slotsPerShiftOf(st);
  const cells = useMemo(() => dutyCellsFor(sp), [sp]);
  const ruleOn = st.fault_auto_assign === true;
  const unfilled = useMemo(() => unfilledOf(dayMap, dates, sp), [dayMap, dates, sp]);

  const counts = useMemo(() => {
    let night = 0, night2 = 0, duty = 0;
    for (const ds of dates) {
      if (entryAt(dayMap, ds, 'night', 1)) night++;
      if (entryAt(dayMap, ds, 'night', 2)) night2++;
      if (entryAt(dayMap, ds, 'duty', 1)) duty++;
    }
    const pendingPeer = requests.filter((r) => r.status === 'pending_peer').length;
    const waitingAdmin = requests.filter((r) => r.status === 'pending_admin').length;
    return { night, night2, duty, unfilledSlots: unfilled.slots, unfilledDays: unfilled.days, conflicts: conflicts.length, pendingPeer, waitingAdmin };
  }, [dates, dayMap, requests, unfilled, conflicts]);

  // 2027-01-02: 「근무·휴가」 셸의 탭 배지(‘1월 62칸’)·힌트(‘오늘 숙직 …’)에 현재 달 정보를 전달
  useEffect(() => {
    if (phase !== 'ready') return;
    const names: string[] = [];
    if (ym === thisYm) {
      for (const c of cells) {
        const e = entryAt(dayMap, today, c.shift, c.slot);
        const nm = e ? (e.user_name || (e.user_id ? memberById.get(e.user_id)?.name : '') || '') : '';
        if (nm && !names.includes(nm)) names.push(nm);
      }
    }
    onInfo?.({ filled: entries.length, ym, todayNames: names.join(' · '), todayLabel: dLabel(today) });
  }, [phase, entries, ym, today, thisYm, dayMap, cells, memberById, onInfo]);

  // ─── 이력 로그 ───
  const addLog = useCallback(async (kind: string, text: string) => {
    if (!me) return;
    const row = { company_id: me.companyId, actor_id: me.uid, actor_name: me.name || '관리자', kind, text };
    setLogs((prev) => [{ ...row, id: `local-${Date.now()}`, created_at: new Date().toISOString() }, ...prev].slice(0, 30));
    try {
      await supabase.from('duty_roster_logs').insert(row);
    } catch { /* 로그 실패는 본 작업을 막지 않는다 */ }
  }, [me]);

  // ─── 설정 저장 (duty_roster_settings upsert) ───
  const saveSettings = useCallback(async (patch: Partial<DutySettings>, logText?: string): Promise<boolean> => {
    if (!me) return false;
    const base = settings || settingsOf(null, me.companyId);
    const next: DutySettings = { ...base, ...patch, company_id: me.companyId };
    const row = {
      company_id: me.companyId, swap_mode: next.swap_mode, fault_auto_assign: next.fault_auto_assign,
      work_start_time: next.work_start_time, work_end_time: next.work_end_time, slots_per_shift: next.slots_per_shift,
      updated_at: new Date().toISOString(),
    };
    try {
      const { error } = await supabase.from('duty_roster_settings').upsert(row, { onConflict: 'company_id' });
      if (error) throw error;
      setSettings(next);
      if (logText) await addLog('setting', logText);
      return true;
    } catch (e: any) {
      toast.error(dutyDbError(e));
      return false;
    }
  }, [me, settings, addLog, toast]);

  // 2027-01-02: 숙직표 데이터가 없는 회사 — [근무표 만들기] → 설정 행을 만들고 편집 화면(달력)을 연다
  const createRoster = async () => {
    if (!me || busy) return;
    setBusy(true);
    const ok = await saveSettings({}, '근무표 만들기 · 첫 근무표 설정');
    setBusy(false);
    setCreating(true);
    if (ok) toast.success('근무표를 만들었어요 — 빈 칸을 눌러 숙직자를 배정하거나 자동 순번 채우기를 눌러 보세요');
  };

  const toggleFault = async () => {
    if (busy) return;
    const on = !ruleOn;
    setBusy(true);
    const ok = await saveSettings(
      { fault_auto_assign: on },
      on ? `고장 자동 배정 ON · 평일 ${st.work_start_time}~${st.work_end_time} 외·주말/공휴일 → 당직·숙직자 자동` : '고장 자동 배정 OFF',
    );
    setBusy(false);
    if (ok) toast.success(on ? `고장 자동 배정을 켰어요 — 평일 ${st.work_start_time}~${st.work_end_time} 외·주말/공휴일은 당직·숙직자에게 가요` : '고장 자동 배정을 껐어요');
  };

  const commitTime = async (key: 'work_start_time' | 'work_end_time', raw: string) => {
    const v = String(raw || '').trim();
    const cur = st[key];
    if (!DUTY_TIME_RE.test(v)) {
      toast.error('시각은 08:30처럼 HH:MM 으로 넣어 주세요.');
      if (key === 'work_start_time') setStartVal(st.work_start_time); else setEndVal(st.work_end_time);
      return;
    }
    if (v === cur) {
      if (key === 'work_start_time') setStartVal(cur); else setEndVal(cur);
      return;
    }
    const patch = key === 'work_start_time' ? { work_start_time: v } : { work_end_time: v };
    const nextStart = key === 'work_start_time' ? v : st.work_start_time;
    const nextEnd = key === 'work_end_time' ? v : st.work_end_time;
    const ok = await saveSettings(patch, `평일 근무시간 변경 → ${nextStart}~${nextEnd}${ruleOn ? '' : ' (고장 자동 배정 OFF)'}`);
    if (ok) toast.success(`평일 근무시간을 ${nextStart}~${nextEnd}(으)로 바꿨어요`);
    else { if (key === 'work_start_time') setStartVal(st.work_start_time); else setEndVal(st.work_end_time); }
  };

  const setMode = async (mode: 'auto' | 'admin') => {
    if (busy || st.swap_mode === mode) return;
    setBusy(true);
    const ok = await saveSettings({ swap_mode: mode }, `교대 반영 방식 변경 → ${mode === 'auto' ? '상대 수락 즉시 자동 반영' : '관리자 승인 후 반영'}`);
    setBusy(false);
    if (ok) toast.success(mode === 'auto' ? '상대 수락 즉시 자동 반영으로 바꿨어요' : '관리자 승인 후 반영으로 바꿨어요');
  };

  // ─── 78단계: 근무 인원(1명 / 2명) 전환 ───
  const setSlots = async (n: 1 | 2) => {
    if (busy || sp === n) return;
    setBusy(true);
    const ok = await saveSettings({ slots_per_shift: n }, `근무 인원 변경 → ${n}명 (${n === 2 ? '하루 숙직 1번·2번 두 칸' : '숙직·당직 각 1칸'})`);
    setBusy(false);
    if (ok) {
      setAssign(null);
      toast.success(n === 2 ? '근무 인원을 2명으로 바꿨어요 — 하루 숙직 1번·2번 두 칸으로 배정해요' : '근무 인원을 1명으로 바꿨어요 — 숙직·당직 한 칸씩 배정해요');
    }
  };

  // ─── 78단계: 배정 입력·수정 시트 (명단에서 고르기 또는 직접 이름 입력 = 미가입) ───
  const openAssign = (ds: string, shift: DutySlot, slot: 1 | 2) => {
    if (busy) return;
    const e = entryAt(dayMap, ds, shift, slot);
    setAssign({ date: ds, shift, slot, entryId: e?.id || null });
    if (e && e.user_id && memberById.has(e.user_id)) {
      setAssignChoice(e.user_id);
      setGuestName('');
    } else if (e && !e.user_id) {
      setAssignChoice('__guest__');
      setGuestName(e.user_name || '');
    } else {
      setAssignChoice('');
      setGuestName('');
    }
  };
  const assignExisting = assign?.entryId ? entries.find((x) => x.id === assign.entryId) : undefined;
  const assignIsGuest = assignChoice === '__guest__';
  const assignLabel = assign ? cellLabelOf({ shift: assign.shift, slot: assign.slot }, sp) : '';

  const saveAssign = async () => {
    if (!me || !assign || busy) return;
    const isGuest = assignChoice === '__guest__';
    const m = !isGuest ? memberById.get(assignChoice) : null;
    const gname = guestName.trim().slice(0, 60);
    if (!isGuest && !m) { toast.info('배정할 사람을 골라 주세요'); return; }
    if (isGuest && !gname) { toast.error('이름을 입력해 주세요'); return; }
    const cellLbl = cellLabelOf({ shift: assign.shift, slot: assign.slot }, sp);
    const who = isGuest ? gname : (m?.name || '');
    setBusy(true);
    try {
      const payload = {
        company_id: me.companyId, work_date: assign.date, shift: assign.shift, slot: assign.slot,
        user_id: isGuest ? null : m!.id,
        user_name: isGuest ? gname : m!.name,
        team: isGuest ? '' : (m!.team || ''),
        updated_at: new Date().toISOString(),
      };
      if (assignExisting) {
        const { data, error } = await supabase.from('duty_roster_entries').update(payload)
          .eq('id', assignExisting.id).eq('company_id', me.companyId).select('*');
        if (error) throw error;
        if (!Array.isArray(data) || data.length === 0) {
          toast.error('배정을 바꾸지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
          return;
        }
        const saved = data[0] as DutyEntry;
        setEntries((prev) => prev.map((x) => (x.id === assignExisting.id ? saved : x)));
        await addLog('setting', `${cellLbl} 배정 변경 · ${dLabel(assign.date)} · ${who}${isGuest ? ' (미가입)' : ''}`);
        toast.success(`${dLabel(assign.date)} ${cellLbl} 배정을 ${who}(으)로 바꿨어요`);
      } else {
        const { data, error } = await supabase.from('duty_roster_entries').insert(payload).select('*');
        if (error) throw error;
        const added = Array.isArray(data) && data.length ? (data[0] as DutyEntry) : ({ ...payload, id: `local-${Date.now()}`, note: null } as DutyEntry);
        setEntries((prev) => [...prev, added]);
        await addLog('setting', `${cellLbl} 배정 · ${dLabel(assign.date)} · ${who}${isGuest ? ' (미가입)' : ''}`);
        toast.success(`${dLabel(assign.date)} ${cellLbl}에 ${who} 님을 배정했어요${isGuest ? ' (미가입 · 이름만)' : ''}`);
      }
      setAssign(null);
    } catch (e: any) {
      toast.error(dutyDbError(e));
    } finally {
      setBusy(false);
    }
  };

  // ─── 자동 순번 채우기 ───
  const doAutoFill = async () => {
    if (!me || busy) return;
    const res = autoFillEntries({ companyId: me.companyId, dates, entries, members, leaves, slotsPerShift: sp });
    if (!res.inserts.length) {
      toast.info('이미 이번 달 근무표가 모두 채워져 있어요');
      return;
    }
    setBusy(true);
    try {
      const { data, error } = await supabase.from('duty_roster_entries').insert(res.inserts).select('*');
      if (error) throw error;
      const added = ((data || []) as DutyEntry[]).length
        ? ((data || []) as DutyEntry[])
        : res.inserts.map((r, i) => ({ ...r, id: `local-${i}` } as DutyEntry));
      setEntries((prev) => [...prev, ...added]);
      await addLog('auto', `자동 순번 채우기 · 빈 날 ${res.stats.days.length}일 (${sp === 2 ? `숙직 ${res.stats.night}` : `숙직 ${res.stats.night} · 당직 ${res.stats.duty}`}) 자동 배치 · 연차 ${res.stats.skippedLeave}회 건너뜀`);
      toast.success(`자동 순번으로 빈 날 ${res.stats.days.length}일을 채웠어요 (${sp === 2 ? `숙직 ${res.stats.night}` : `숙직 ${res.stats.night} · 당직 ${res.stats.duty}`} · 연차 ${res.stats.skippedLeave}회 건너뜀)`);
    } catch (e: any) {
      toast.error(dutyDbError(e));
    } finally {
      setBusy(false);
    }
  };

  // ─── 교대 승인 · 반려 (RPC lf_resolve_duty_swap) ───
  const resolveRequest = async (r: DutySwapRequest, action: 'approve' | 'deny') => {
    if (!me || busy) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('lf_resolve_duty_swap', { p_request_id: r.id, p_action: action });
      if (error) throw error;
      await Promise.all([loadMonth(me.companyId, ym), loadSide(me.companyId)]);
      toast.success(action === 'approve'
        ? '승인 완료 — 근무표에 반영했어요. 양쪽 달력과 오늘의 당직·숙직자가 바뀌었어요'
        : '요청을 반려했어요');
    } catch (e: any) {
      toast.error(dutyDbError(e));
    } finally {
      setBusy(false);
    }
  };

  // ─── 관리자 전용 삭제(65단계) — 근무 배정(배정 칸) · 교대·대타 요청 ───
  const askDeleteEntry = async (ds: string, slot: DutySlot, e: DutyEntry) => {
    if (!me || busy) return;
    const cellLbl = cellLabelOf({ shift: slot, slot: e.slot }, sp);
    const guest = isGuestEntry(e);
    const nm = e.user_name || (e.user_id ? memberById.get(e.user_id)?.name : '') || '이름 없음';
    const team = e.team || (e.user_id ? memberById.get(e.user_id)?.team : '') || '';
    const ok = await confirm({
      title: `${cellLbl} 배정을 삭제할까요?`,
      body: '삭제하면 되돌릴 수 없어요. 그 날짜 칸은 ‘미배정’이 되어 자동 순번 채우기 대상이 돼요.',
      confirmLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
      details: [
        { label: '날짜', value: `${dLabel(ds)} (${dLong(ds)})` },
        { label: '구분', value: cellLbl },
        { label: '담당자', value: `${nm}${guest ? ' (미가입)' : (team ? ` · ${team}` : '')}` },
      ],
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from('duty_roster_entries').delete()
        .eq('id', e.id).eq('company_id', me.companyId).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        toast.error('삭제하지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
        return;
      }
      setEntries((prev) => prev.filter((x) => x.id !== e.id));
      await addLog('info', `${cellLbl} 배정 삭제 · ${dLabel(ds)} · ${nm}${guest ? ' (미가입)' : ''}`);
      toast.success(`${dLabel(ds)} ${cellLbl} 배정을 삭제했어요`);
    } catch (err: any) {
      toast.error(dutyDbError(err));
    } finally {
      setBusy(false);
    }
  };

  const askDeleteRequest = async (r: DutySwapRequest) => {
    if (!me || busy) return;
    const fromName = r.requester_name || memberById.get(r.requester_id)?.name || '요청자';
    const toName = r.target_name || memberById.get(r.target_id)?.name || '상대';
    const kindTxt = r.kind === 'swap' ? '맞교대' : '대타';
    const ok = await confirm({
      title: `${kindTxt} 요청을 삭제할까요?`,
      body: r.status === 'approved'
        ? '삭제하면 되돌릴 수 없어요. 이미 근무표에 반영된 배정은 그대로 남으니, 바꾸려면 근무표 배정을 따로 삭제해 주세요.'
        : '삭제하면 되돌릴 수 없어요. 요청 기록이 목록과 변경 이력에서 빠집니다.',
      confirmLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
      details: [
        { label: '구분', value: kindTxt },
        { label: '요청', value: `${fromName} → ${toName}` },
        { label: '근무', value: `${dLabel(r.work_date)} · ${cellLabelOf({ shift: r.shift, slot: r.slot }, sp)}${r.kind === 'swap' && r.swap_date ? ` ↔ ${dLabel(r.swap_date)} · ${slotLabel(r.swap_shift || 'duty')}` : ''}` },
        { label: '상태', value: requestStatusMeta(r).label },
      ],
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from('duty_swap_requests').delete()
        .eq('id', r.id).eq('company_id', me.companyId).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        toast.error('삭제하지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
        return;
      }
      setRequests((prev) => prev.filter((x) => x.id !== r.id));
      await addLog('delete', `${kindTxt} 요청 삭제 · ${fromName} → ${toName} · ${dLabel(r.work_date)}`);
      toast.success(`${kindTxt} 요청을 삭제했어요`);
    } catch (err: any) {
      toast.error(dutyDbError(err));
    } finally {
      setBusy(false);
    }
  };

  // ─── 인쇄 · PDF 안내 ───
  const entryName = useCallback((e?: DutyEntry) => (e ? (e.user_name || memberById.get(e.user_id || '')?.name || '') : ''), [memberById]);
  const printRows = useMemo(() => dates.map((ds) => ({
    date: ds,
    night: entryName(entryAt(dayMap, ds, cells[0].shift, cells[0].slot)),
    duty: entryName(entryAt(dayMap, ds, cells[1].shift, cells[1].slot)),
    note: '',
  })), [dates, dayMap, cells, entryName]);

  const printPairs = useMemo(() => {
    const half = Math.ceil(printRows.length / 2);
    const left = printRows.slice(0, half);
    const right = printRows.slice(half);
    return left.map((r, i) => [r, right[i] || null] as const);
  }, [printRows]);

  const copyNotice = async () => {
    const text = dutyNoticeText(me?.companyName || '우리 회사', ym);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast.success('공지 문구를 복사했어요 — 밴드 공지에 붙여 넣으세요');
        return;
      }
      throw new Error('no clipboard');
    } catch {
      try {
        const ta = document.getElementById('dutyNoticeText') as HTMLTextAreaElement | null;
        if (ta) { ta.focus(); ta.select(); document.execCommand('copy'); toast.info('공지 문구를 선택했어요 — 길게 눌러 복사해 주세요'); }
      } catch { toast.info('공지 문구를 선택해 주세요'); }
    }
  };

  const onPrintPdf = async () => {
    if (!me) return;
    const html = buildDutyPrintHtml({ companyName: me.companyName, ym, rows: printRows, printedAt: nowKstLabel(), slotsPerShift: sp });
    const ok = await printDutyHtml(html);
    if (!ok) toast.error('인쇄 창을 열지 못했어요. 브라우저 인쇄(Ctrl+P)를 이용해 주세요.');
  };

  // ─── 렌더: 로딩 ───
  if (phase === 'loading' || !me) {
    return (
      <div className="lf-duty" data-duty="admin" data-embedded={embedded ? '1' : undefined}>
        <div className="duty-loading" role="status">불러오는 중…</div>
        {!embedded && <TabBar active="leave" />}
      </div>
    );
  }

  // ─── 렌더: 숙직표 데이터가 없는 회사 (빈 화면 + 근무표 만들기) ───
  if (!hasSettings && entries.length === 0 && !creating) {
    return (
      <div className="lf-duty" data-duty="admin" data-embedded={embedded ? '1' : undefined}>
        <div className="adm-main">
          <main className="adm-body">
            <div className="mg-empty" data-testid="duty-admin-empty">
              <span className="ic" aria-hidden="true"><MgCalClock size={26} /></span>
              <h3>아직 근무표가 없어요</h3>
              <p>근무표를 쓰지 않는 회사는 그대로 두어도 됩니다 — <b>연차·휴가</b> 탭은 지금처럼 동작해요. 근무표를 쓰기 시작하면 여기서 이번 달 표를 만들고 숙직자를 채우면 돼요.</p>
              <button type="button" className="mg-ebtn" data-testid="duty-create" disabled={busy} onClick={createRoster}>
                <MgPlus size={15} />근무표 만들기
              </button>
              <span className="mg-ehint">만들기 전에는 팀원 화면에도 위 빈 화면만 보여요</span>
            </div>
          </main>
        </div>
        {!embedded && <TabBar active="leave" />}
      </div>
    );
  }

  const kpis = [
    sp === 2
      ? { k: 'k1', ic: 'moon', lbl: '이번 달 숙직 1번', val: counts.night, unit: `/ ${dates.length}일`, sub: counts.night >= dates.length ? '모두 배정됨' : `남은 날 ${dates.length - counts.night}일` }
      : { k: 'k1', ic: 'moon', lbl: '이번 달 숙직', val: counts.night, unit: `/ ${dates.length}일`, sub: counts.night >= dates.length ? '모두 배정됨' : `남은 날 ${dates.length - counts.night}일` },
    sp === 2
      ? { k: 'k2', ic: 'moon', lbl: '이번 달 숙직 2번', val: counts.night2, unit: `/ ${dates.length}일`, sub: counts.night2 >= dates.length ? '모두 배정됨' : `남은 날 ${dates.length - counts.night2}일` }
      : { k: 'k2', ic: 'calendar', lbl: '이번 달 당직', val: counts.duty, unit: `/ ${dates.length}일`, sub: counts.duty >= dates.length ? '모두 배정됨' : `남은 날 ${dates.length - counts.duty}일` },
    { k: 'k3', ic: 'table', lbl: '미배정', val: counts.unfilledSlots, unit: '칸', sub: counts.unfilledDays ? `${counts.unfilledDays}일이 비어 있어요` : '빈 칸 없음' },
    { k: 'k4', ic: 'alert', lbl: '연차 충돌', val: counts.conflicts, unit: '건', sub: counts.conflicts ? '주황 테두리 칸 확인' : '충돌 없음' },
    { k: 'k5', ic: 'check', lbl: '승인 대기', val: counts.waitingAdmin, unit: '건', sub: counts.pendingPeer ? `상대 수락 대기 ${counts.pendingPeer}건` : '상대 수락 대기 없음' },
  ];

  const guestList = dates.flatMap((ds) => dayEntriesOf(dayMap, ds).filter((e) => isGuestEntry(e)).map((e) => ({ ds, e })));
  const guestNote = guestList.map((g) => `${dLabel(g.ds)} ${cellLabelOf({ shift: g.e.shift as DutySlot, slot: g.e.slot }, sp)} ${g.e.user_name || ''}`.trim()).join(' · ');

  const pendingAdmin = requests.filter((r) => r.status === 'pending_admin');
  const pendingPeer = requests.filter((r) => r.status === 'pending_peer');
  const doneReqs = requests.filter((r) => r.status === 'approved' || r.status === 'rejected' || r.status === 'canceled').slice(0, 4);
  const notice = dutyNoticeText(me.companyName, ym);
  const todayCardShow = ym === thisYm;
  const tomorrowInMonth = ymOf(tomorrow) === ym;

  return (
    <div className="lf-duty" data-duty="admin" data-embedded={embedded ? '1' : undefined} data-dutytab={focusRequests ? 'requests' : undefined}>
      <div className="adm-main">
        <header className="adm-top">
          {!embedded ? (
            <div>
              <h1 className="adm-h1">근무표·숙직표 관리</h1>
              <div className="adm-sub">
                <span className="adm-sub" data-testid="adm-sub">{me.companyName} · {ymLabel(ym)}</span>
              </div>
            </div>
          ) : (
            <div>
              <div className="adm-sub">
                <span className="adm-sub" data-testid="adm-sub">{me.companyName} · {ymLabel(ym)}</span>
              </div>
            </div>
          )}
          <div className="adm-top-r">
            <div className="mn-nav" role="group" aria-label="월 이동">
              <button type="button" data-testid="duty-prev-month" aria-label="이전 달" onClick={() => goMonth(-1)}><DutyIcon name="chevL" size={16} /></button>
              <b data-testid="duty-ym">{ymLabel(ym)}</b>
              <button type="button" data-testid="duty-next-month" aria-label="다음 달" onClick={() => goMonth(1)}><DutyIcon name="chevR" size={16} /></button>
            </div>
            {ym !== thisYm && (
              <button type="button" className="mn-cur" data-testid="duty-this-month" onClick={goThisMonth}>이번 달</button>
            )}
            <button type="button" className="btn-icon" data-testid="duty-go-member" onClick={() => router.push(embedded ? '/my-leave?tab=duty' : '/duty')}>
              <DutyIcon name="calendar" size={16} /><span>팀원 화면</span>
            </button>
          </div>
        </header>

        <main className="adm-body">
          {/* KPI 5 */}
          <section className="kpi-grid" aria-label="이번 달 근무표 요약" data-testid="adm-kpis">
            {kpis.map((it) => (
              <div className={`kpi card ${it.k}`} key={it.k} data-testid={`kpi-${it.k}`}>
                <div className="kpi-top">
                  <span className="kpi-ico"><DutyIcon name={it.ic} size={16} /></span>
                  <span className="kpi-lbl">{it.lbl}</span>
                </div>
                <div className="kpi-val" data-testid={`kpi-${it.k}-val`}>{it.val}<span className="unit">{it.unit}</span></div>
                <div className="kpi-sub">{it.sub}</div>
              </div>
            ))}
          </section>

          {/* 도구 */}
          <section className="card adm-tools" aria-label="근무표 도구">
            <div className="tools-row">
              <div className="seg" role="tablist" aria-label="보기 전환">
                <button type="button" role="tab" data-act="view" data-v="cal" id="viewCalBtn" data-testid="view-cal" aria-selected={view === 'cal'} onClick={() => setView('cal')}>월간 달력</button>
                <button type="button" role="tab" data-act="view" data-v="matrix" id="viewMxBtn" data-testid="view-matrix" aria-selected={view === 'matrix'} onClick={() => setView('matrix')}>매트릭스</button>
              </div>
              <div className="tools-sp" />
              <button type="button" className="btn-act" id="btnAutofill" data-act="autofill" data-testid="duty-autofill" disabled={busy || unfilled.slots === 0} onClick={doAutoFill}>
                <DutyIcon name="wand" size={16} /><span>자동 순번 채우기</span>
              </button>
              <button type="button" className="btn btn-ghost" id="btnPrint" data-act="open-print" data-testid="duty-print-open" onClick={() => setPrintOpen(true)}>
                <DutyIcon name="print" size={16} /><span>표 인쇄·PDF 안내</span>
              </button>
            </div>
            <p className="tools-tip" data-testid="tools-tip">
              {unfilled.slots
                ? (sp === 2
                    ? `빈 날 ${unfilled.days}일(${unfilled.slots}칸)이 비어 있어요. ‘자동 순번 채우기’는 연차인 날을 건너뛰고 숙직 1번·2번 순번을 자동으로 채워요.`
                    : `빈 날 ${unfilled.days}일(${unfilled.slots}칸)이 비어 있어요. ‘자동 순번 채우기’는 연차인 날을 건너뛰고 숙직·당직 순번을 자동으로 채워요.`)
                : (sp === 2
                    ? '이번 달 숙직 1번·2번이 모두 배정됐어요. ‘표 인쇄·PDF 안내’로 밴드에 올릴 표를 만들 수 있어요.'
                    : '이번 달 숙직·당직이 모두 배정됐어요. ‘표 인쇄·PDF 안내’로 밴드에 올릴 표를 만들 수 있어요.')}
            </p>
          </section>

          {/* 보기 카드 */}
          <section className="card view-card" id="admView" aria-live="polite" data-testid="adm-view" data-view={view}>
            {view === 'cal' ? (
              <>
                <div className="vhead">
                  <div>
                    <h2>{ymLabel(ym)} 근무표</h2>
                    <div className="vsub">오늘 {dLong(today)} · 숙직은 슬레이트, 당직은 파랑</div>
                  </div>
                  <div className="vhead-r">
                    <div className="cal-legend">
                      <span><i className="sh sh-night">숙</i>숙직</span>
                      <span><i className="sh sh-day">당</i>당직</span>
                      <span><i className="sh sh-work">주</i>주간</span>
                      <span><i className="sh sh-off">휴</i>휴무</span>
                      <span><i className="sh sh-leave">연</i>연차</span>
                      <span className="lg-day lg-sat" data-testid="legend-sat"><i className="lg-dot" aria-hidden="true" />토요일</span>
                      <span className="lg-day lg-sun" data-testid="legend-sun"><i className="lg-dot" aria-hidden="true" />일요일·공휴일</span>
                      <span className="lg-warn"><DutyIcon name="alert" size={13} />연차 충돌</span>
                    </div>
                  </div>
                </div>
                <div className="cal-wrap">
                  <div className="cal-wd-row" aria-hidden="true">
                    {WEEK_HEAD.map((w, i) => <span key={w} className={i === 0 ? 'we-sun' : i === 6 ? 'we-sat' : ''}>{w}</span>)}
                  </div>
                  <div className="cal-grid" data-testid="cal-grid">
                    {Array.from({ length: dowOf(dates[0]) }).map((_, i) => <div key={`out-${i}`} className="cal-cell is-out" aria-hidden="true" />)}
                    {dates.map((ds) => {
                      const dnum = Number(ds.slice(8, 10));
                      const dw = dowOf(ds);
                      const sat = dw === 6;
                      const sun = dw === 0;
                      const we = sun || sat;
                      const isToday = ds === today;
                      const conf = conflictByDate[ds] || [];
                      const isUnfilled = cells.some((c) => !entryAt(dayMap, ds, c.shift, c.slot));
                      const stdKeys = new Set(cells.map((c) => `${c.shift}:${c.slot}`));
                      const extras = dayEntriesOf(dayMap, ds).filter((x) => !stdKeys.has(`${x.shift}:${entrySlot(x)}`));
                      const hol = holidayLabel(ds);
                      const holFull = holidayOf(ds)?.name || hol;
                      const dayLeaves = leaves.filter((l) => l.start_date && l.start_date <= ds && (l.end_date || l.start_date) >= ds && l.user_id && memberById.has(l.user_id));
                      // 주말·법정공휴일 색 구분(보스 #39866): 토요일 파랑 · 일요일·공휴일 빨강(+공휴일명)
                      const cls = `cal-cell${isToday ? ' is-today' : ''}${we ? ' is-we' : ''}${sat ? ' is-sat' : ''}${sun ? ' is-sun' : ''}${hol ? ' is-hol' : ''}${conf.length ? ' has-warn' : ''}${isUnfilled ? ' is-unfilled' : ''}${dnum === 1 ? ' is-m1' : ''}`;
                      const ctitle = `${dLabel(ds)} ${conf.map((c) => `${c.name} ${slotLabel(c.shift)}`).join(', ')} — 연차와 겹침`;
                      return (
                        <div className={cls} data-dk={ds} data-dow={dw} data-holiday={holFull || undefined} data-testid={`cal-cell-${ds}`} key={ds}>
                          <div className="cal-dtop">
                            <span className="cal-dnum">{dnum}</span>
                            <span className="cal-wd1">{wdOf(ds)}</span>
                            {hol && <span className="cal-hol" title={holFull} data-testid={`cal-hol-${ds}`}>{hol}</span>}
                            {isToday && <span className="cal-today">오늘</span>}
                          </div>
                          {cells.map((c) => {
                            const e = entryAt(dayMap, ds, c.shift, c.slot);
                            const guest = isGuestEntry(e);
                            const nm = e ? (e.user_name || (e.user_id ? memberById.get(e.user_id)?.name : '') || '이름 없음') : '';
                            const cellTest = sp === 2 ? `${c.shift}${c.slot}` : c.shift;
                            return (
                              <div className={`cal-duty${e ? '' : ' is-empty'}`} key={`${c.shift}-${c.slot}`} data-slot={c.shift} data-slotno={c.slot} data-user={e?.user_id || ''} data-guest={guest ? 'true' : undefined}>
                                <ShBadge shift={c.shift} slot={sp === 2 ? c.slot : undefined} />
                                {e ? <>
                                  <button
                                    type="button" className="cal-nm-btn" data-testid={`duty-edit-${ds}-${cellTest}`}
                                    aria-label={`${dLabel(ds)} ${c.label} ${nm} 배정 수정`} title="눌러서 배정 수정" disabled={busy}
                                    onClick={() => openAssign(ds, c.shift, c.slot)}
                                  >
                                    <span className="cal-nm">{nm}</span>
                                    {guest && <span className="gchip" data-testid={`guest-${ds}-${cellTest}`}>미가입</span>}
                                  </button>
                                  <button
                                    type="button" className="cal-del" data-testid={`duty-del-entry-${e.id}`}
                                    aria-label={`${dLabel(ds)} ${c.label} ${nm} 배정 삭제`}
                                    title="배정 삭제" disabled={busy}
                                    onClick={() => askDeleteEntry(ds, c.shift, e)}
                                  >
                                    <DutyIcon name="close" size={12} />
                                  </button>
                                </> : (
                                  <button
                                    type="button" className="cal-add" data-testid={`duty-add-${ds}-${cellTest}`}
                                    aria-label={`${dLabel(ds)} ${c.label} 배정하기`} title="배정할 사람 고르기" disabled={busy}
                                    onClick={() => openAssign(ds, c.shift, c.slot)}
                                  >
                                    <DutyIcon name="plus" size={11} /><span>미배정</span>
                                  </button>
                                )}
                              </div>
                            );
                          })}
                          {extras.map((x) => {
                            const xno = entrySlot(x);
                            const xlbl = cellLabelOf({ shift: x.shift as DutySlot, slot: x.slot }, sp);
                            const xnm = x.user_name || (x.user_id ? memberById.get(x.user_id)?.name : '') || '이름 없음';
                            return (
                              <div className="cal-duty is-extra" key={`x-${x.id}`} data-slot={x.shift} data-slotno={xno} data-user={x.user_id || ''}>
                                <ShBadge shift={x.shift as DutySlot} slot={xno === 2 ? 2 : undefined} />
                                <button type="button" className="cal-nm-btn" data-testid={`duty-edit-extra-${ds}-${x.shift}-${xno}`} aria-label={`${dLabel(ds)} ${xlbl} ${xnm} 배정 수정`} title="눌러서 배정 수정" disabled={busy} onClick={() => openAssign(ds, x.shift as DutySlot, xno)}>
                                  <span className="cal-nm">{xnm}</span>
                                  {isGuestEntry(x) && <span className="gchip">미가입</span>}
                                </button>
                                <button type="button" className="cal-del" data-testid={`duty-del-entry-${x.id}`} aria-label={`${dLabel(ds)} ${xlbl} ${xnm} 배정 삭제`} title="배정 삭제" disabled={busy} onClick={() => askDeleteEntry(ds, x.shift as DutySlot, x)}>
                                  <DutyIcon name="close" size={12} />
                                </button>
                              </div>
                            );
                          })}
                          {dayLeaves.length > 0 && (
                            <div className="cal-leave">연차 {dayLeaves.map((l) => l.user_name || memberById.get(l.user_id)?.name || '').filter(Boolean).join('·')}</div>
                          )}
                          {conf.length > 0 && (
                            <div className="cal-warn" title={ctitle}>
                              <DutyIcon name="alert" size={12} /><span>연차 충돌</span><em className="cw-nm">{conf.map((c) => c.name).join('·')}</em>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="vhead">
                  <div>
                    <h2>{ymLabel(ym)} 매트릭스</h2>
                    <div className="vsub">팀원 {members.length}명 × 날짜 {dates.length}일 — {sp === 2 ? '숙(숙직 1·2번)' : '당(당직) 숙(숙직)'} 주(주간) 휴(휴무) 연(연차)</div>
                  </div>
                  <div className="vhead-r">
                    <div className="cal-legend">
                      <span><i className="sh sh-night">숙</i>숙직</span>
                      <span><i className="sh sh-day">당</i>당직</span>
                      <span><i className="sh sh-work">주</i>주간</span>
                      <span><i className="sh sh-off">휴</i>휴무</span>
                      <span><i className="sh sh-leave">연</i>연차</span>
                      <span className="lg-day lg-sat"><i className="lg-dot" aria-hidden="true" />토요일</span>
                      <span className="lg-day lg-sun"><i className="lg-dot" aria-hidden="true" />일요일·공휴일</span>
                    </div>
                  </div>
                </div>
                <p className="mx-hint"><DutyIcon name="swap" size={13} /> 표가 넓어요 — 좌우로 옆으로 넘겨서 날짜를 볼 수 있어요.</p>
                {guestNote && (
                  <p className="mx-hint" data-testid="matrix-guest-note"><DutyIcon name="info" size={13} /> 미가입(이름만) 배정: {guestNote}</p>
                )}
                <div className="mx-scroll" tabIndex={0} aria-label="팀원별 날짜 근무 매트릭스 — 옆으로 넘겨 보세요" data-testid="matrix-scroll">
                  <table className="mx-tbl">
                    <thead>
                      <tr>
                        <th className="mx-nameh" scope="col">팀원</th>
                        {dates.map((ds) => {
                          const dw = dowOf(ds);
                          const hol = holidayLabel(ds);
                          const holFull = holidayOf(ds)?.name || hol;
                          return (
                            <th key={ds} scope="col" data-holiday={holFull || undefined}
                              className={`mx-dh${dw === 0 || dw === 6 ? ' is-we' : ''}${dw === 6 ? ' is-sat' : ''}${dw === 0 ? ' is-sun' : ''}${hol ? ' is-hol' : ''}${ds === today ? ' is-today' : ''}`}>
                              <span className="mx-dn">{Number(ds.slice(8, 10))}</span>
                              <span className="mx-wd" title={holFull || undefined}>{hol || wdOf(ds)}</span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {members.map((m) => (
                        <tr key={m.id} data-user={m.id}>
                          <th scope="row" className="mx-wh">
                            <TeamAvatar name={m.name} team={m.team} teamNames={teamNames} size="sm" />
                            <span className="mx-wn"><b>{m.name}</b><i>{m.team} · {roleLabel(m.role)}</i></span>
                          </th>
                          {dates.map((ds) => {
                            const ent = entryOfOn(dayMap, m.id, ds);
                            const slot = ent ? (ent.shift as DutySlot) : null;
                            const lv = leaveOn(leaves, m.id, ds);
                            const dw = dowOf(ds);
                            const we = dw === 0 || dw === 6;
                            const hol = holidayLabel(ds);
                            let code = '주', cls = 'work', type = '주간', conf = false;
                            if (slot === 'night') { code = '숙'; cls = 'night'; type = cellLabelOf({ shift: 'night', slot: ent?.slot }, sp); conf = !!lv; }
                            else if (slot === 'duty') { code = '당'; cls = 'day'; type = cellLabelOf({ shift: 'duty', slot: ent?.slot }, sp); conf = !!lv; }
                            else if (lv) { code = '연'; cls = 'leave'; type = lv.type || '연차'; }
                            else if (we) { code = '휴'; cls = 'off'; type = '휴무'; }
                            const title = `${dLabel(ds)} · ${m.name} · ${type}${conf ? ' (연차 충돌)' : ''}`;
                            return (
                              <td key={ds} className={`mx-td${we ? ' is-we' : ''}${dw === 6 ? ' is-sat' : ''}${dw === 0 ? ' is-sun' : ''}${hol ? ' is-hol' : ''}`}>
                                <span className={`mx-cell sh-${cls}${conf ? ' is-conf' : ''}`} title={title} aria-label={title}>{code}</span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          <div className="adm-cols">
            {/* 왼쪽: 교대 요청 처리 */}
            <div className="adm-col">
              <section ref={reqRef} className={`card acard${focusRequests ? ' is-dlfocus' : ''}`} aria-label="교대 요청 처리" data-testid="adm-req">
                <div className="sec-h">
                  <h2>교대 요청 처리</h2>
                  <span className="cnt">승인 대기 {pendingAdmin.length}건 · 상대 수락 대기 {pendingPeer.length}건</span>
                </div>
                {requests.length === 0 ? (
                  <div className="empty">
                    <DutyIcon name="swap" size={24} />
                    <span className="empty-t">아직 교대 요청이 없어요</span>
                    <span className="empty-d">팀원 화면에서 ‘근무 바꾸기 요청’(맞교대·대타)을 보내고 상대가 수락하면 여기에 승인 대기로 모여요.</span>
                  </div>
                ) : (
                  <>
                    {pendingAdmin.length > 0 ? (
                      <div className="req-list">
                        {pendingAdmin.map((r) => (
                          <AdminRequestCard key={r.id} r={r} ctx="admin" st={st} memberName={(id) => memberById.get(id)?.name || ''} teamName={(id) => memberById.get(id)?.team || ''}
                            busy={busy} onApprove={() => resolveRequest(r, 'approve')} onDeny={() => resolveRequest(r, 'deny')} onDelete={() => askDeleteRequest(r)} />
                        ))}
                      </div>
                    ) : (
                      <p className="rc-note" style={{ marginBottom: 4 }}>
                        <DutyIcon name="info" size={13} /> 지금은 승인을 기다리는 요청이 없어요{pendingPeer.length ? ` — 상대 팀원(${pendingPeer[0].target_name || memberById.get(pendingPeer[0].target_id)?.name || ''})의 수락을 기다리는 요청이 ${pendingPeer.length}건 있어요.` : '.'}
                      </p>
                    )}
                    {pendingPeer.length > 0 && (
                      <>
                        <div className="sec-h" style={{ marginTop: 14 }}><h3>상대 수락 대기</h3><span className="cnt">{pendingPeer.length}건</span></div>
                        <div className="req-list">
                          {pendingPeer.map((r) => (
                            <AdminRequestCard key={r.id} r={r} ctx="admin" st={st} memberName={(id) => memberById.get(id)?.name || ''} teamName={(id) => memberById.get(id)?.team || ''}
                              busy={busy} onDelete={() => askDeleteRequest(r)} />
                          ))}
                        </div>
                      </>
                    )}
                    {doneReqs.length > 0 && (
                      <>
                        <div className="sec-h" style={{ marginTop: 14 }}><h3>최근 처리</h3><span className="cnt">{doneReqs.length}건</span></div>
                        <div className="req-list">
                          {doneReqs.map((r) => (
                            <AdminRequestCard key={r.id} r={r} ctx="admin" st={st} memberName={(id) => memberById.get(id)?.name || ''} teamName={(id) => memberById.get(id)?.team || ''}
                              busy={busy} onDelete={() => askDeleteRequest(r)} />
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
              </section>
            </div>

            {/* 오른쪽: 오늘·내일 · 고장 자동 배정 · 반영 방식 · 이력 */}
            <div className="adm-col">
              <section className="card acard admin-today" aria-label="오늘·내일 당직·숙직자" data-testid="adm-today">
                <div className="sec-h"><h2>오늘·내일 당직/숙직자</h2></div>
                <div className="td-card">
                  <DutyTodayCard
                    companyName={me.companyName}
                    today={today}
                    tomorrow={tomorrow}
                    dayMap={dayMap}
                    members={members}
                    teamNames={teamNames}
                    leaves={leaves}
                    ruleOn={ruleOn}
                    settings={st}
                    hideHead
                    showTomorrow={true}
                    testId="adm-today-card"
                  />
                </div>
              </section>

              <section className={`card acard fault-card${ruleOn ? '' : ' is-off'}`} aria-label="고장 자동 배정" data-testid="adm-fault" data-on={ruleOn ? 'true' : 'false'}>
                <div className="fault-head">
                  <span className="fault-ttl">
                    <span className="fault-ic"><DutyIcon name="moon" size={15} /></span>
                    <h2>고장 자동 배정</h2>
                  </span>
                  <button
                    type="button" className="switch fault-sw" id="faultSw" role="switch" data-act="fault-toggle"
                    data-testid="duty-fault-switch" aria-checked={ruleOn} aria-label="근무시간 외 당직·숙직자 자동 배정"
                    onClick={toggleFault}
                  >
                    <span className="knob" aria-hidden="true" />
                  </button>
                </div>
                <p className="fault-desc">
                  평일{' '}
                  <input className="ftime" id="faultStart" type="text" inputMode="numeric" maxLength={5} spellCheck={false} autoComplete="off"
                    value={startVal} aria-label="평일 근무 시작 시각" data-fault="start" data-testid="duty-fault-start"
                    onChange={(e) => setStartVal(e.target.value.replace(/[^0-9:]/g, '').slice(0, 5))}
                    onBlur={(e) => commitTime('work_start_time', e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                  ~
                  <input className="ftime" id="faultEnd" type="text" inputMode="numeric" maxLength={5} spellCheck={false} autoComplete="off"
                    value={endVal} aria-label="평일 근무 종료 시각" data-fault="end" data-testid="duty-fault-end"
                    onChange={(e) => setEndVal(e.target.value.replace(/[^0-9:]/g, '').slice(0, 5))}
                    onBlur={(e) => commitTime('work_end_time', e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />{' '}
                  외·주말/공휴일 → 당직·숙직자 자동
                </p>
              </section>

              <section className="card acard" aria-label="근무 인원" data-testid="adm-headcount">
                <div className="sec-h"><h2>근무 인원</h2><span className="sub">회사 설정</span></div>
                <div className="mode-seg hc-seg" role="group" aria-label="근무 인원">
                  <button type="button" data-act="slots" data-n="1" data-testid="duty-headcount-1" aria-pressed={sp === 1} onClick={() => setSlots(1)}>1명 <small>숙직·당직 각 1칸</small></button>
                  <button type="button" data-act="slots" data-n="2" data-testid="duty-headcount-2" aria-pressed={sp === 2} onClick={() => setSlots(2)}>2명 <small>숙직 1번·2번 두 칸</small></button>
                </div>
                <p className="mode-note" data-testid="headcount-note">
                  {sp === 2
                    ? '지금은 하루 숙직 1번·2번 두 칸 — 달력 칸을 눌러 배정하거나 이름만 입력(미가입)할 수 있고, 고장 자동 배정은 두 칸 모두 받아요(미가입 제외).'
                    : '지금은 숙직·당직 한 칸씩 — 하루에 숙직 1명, 당직 1명을 배정해요. 2명 근무 회사는 2명으로 바꾸면 하루 숙직 1번·2번 두 칸이 돼요.'}
                </p>
              </section>

              <section className="card acard" aria-label="교대 반영 방식" data-testid="adm-setting">
                <div className="sec-h"><h2>교대 반영 방식</h2><span className="sub">회사 설정</span></div>
                <div className="mode-seg" role="group" aria-label="교대 반영 방식">
                  <button type="button" data-act="mode" data-m="auto" data-testid="duty-mode-auto" aria-pressed={st.swap_mode === 'auto'} onClick={() => setMode('auto')}>상대 수락 즉시 자동 반영</button>
                  <button type="button" data-act="mode" data-m="admin" data-testid="duty-mode-admin" aria-pressed={st.swap_mode === 'admin'} onClick={() => setMode('admin')}>관리자 승인 후 반영</button>
                </div>
                {st.swap_mode === 'auto' ? (
                  <p className="mode-note">지금은 <b>상대 수락 즉시 자동 반영</b> — 상대 팀원이 수락하면 관리자 승인 없이 양쪽 근무표와 오늘의 당직·숙직자가 바로 바뀌고 이력에 남아요.</p>
                ) : (
                  <p className="mode-note">지금은 <b>관리자 승인 후 반영</b> — 상대가 수락하면 이 화면의 ‘승인 대기’에 모이고, [승인 → 반영]을 눌러야 양쪽 근무표가 바뀌어요.</p>
                )}
              </section>

              <section className="card acard" aria-label="변경 이력" data-testid="adm-log">
                <div className="sec-h"><h2>변경 이력</h2><span className="sub">최신순 · 최근 12건</span></div>
                {logs.length === 0 ? (
                  <p className="log-empty">아직 변경 이력이 없어요.</p>
                ) : (
                  <ul className="log-list">
                    {logs.slice(0, 12).map((l, i) => (
                      <li className={`log-item lg-${l.kind || 'info'}`} key={l.id ?? i} data-testid={`log-item-${i}`}>
                        <span className="log-at">{logTime(l.created_at)}</span>
                        <span className="log-who">{l.actor_name || '관리자'}</span>
                        <p className="log-txt">{l.text}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>

          <p className="mock-note adm-note">
            근무표·숙직표는 기본 메뉴 「근무·휴가」 안에 있어요. 고장 자동 배정은 평일 근무시간 외·주말/공휴일에만 당직·숙직자에게 가고,
            평일 근무시간에는 지금처럼 현장 담당 팀이 받아요.
          </p>
        </main>
      </div>

      {/* ── 표 인쇄 · PDF 안내 시트 ── */}
      {printOpen && (
        <div className="sheet-ov" data-testid="print-sheet" onClick={(e) => { if (e.target === e.currentTarget) setPrintOpen(false); }}>
          <div className="sheet is-lg" role="dialog" aria-modal="true" aria-labelledby="printTitle">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="sheet-head">
              <div>
                <div className="sheet-kicker">표 이미지 · PDF 인쇄 안내</div>
                <h2 className="sheet-title" id="printTitle">밴드에 사진으로 올리던 숙직표를 그대로 대체해요</h2>
                <p className="sheet-sub">A4 가로 한 장에 1일~{dates[dates.length - 1] ? Number(dates[dates.length - 1].slice(8, 10)) : dates.length}일 · {cells[0].label}·{cells[1].label} 이름</p>
              </div>
              <button type="button" className="mm-x" data-act="close-print" data-testid="print-close" aria-label="닫기" onClick={() => setPrintOpen(false)}>
                <DutyIcon name="close" size={17} />
              </button>
            </div>
            <div id="printBody" data-testid="print-body">
              <div className="psheet">
                <div className="ps-head"><b>{me.companyName}</b><span>{ymLabel(ym)} 숙직·당직표</span></div>
                <table className="ps-tbl">
                  <thead><tr><th>날짜</th><th>{cells[0].label}</th><th>{cells[1].label}</th><th>날짜</th><th>{cells[0].label}</th><th>{cells[1].label}</th></tr></thead>
                  <tbody>
                    {printPairs.map(([l, r]) => (
                      <tr key={l.date}>
                        <td className="ps-d">{dLabel(l.date)}</td>
                        <td>{l.night || <span className="ps-no">미배정</span>}</td>
                        <td>{l.duty || <span className="ps-no">미배정</span>}</td>
                        {r ? (
                          <>
                            <td className="ps-d">{dLabel(r.date)}</td>
                            <td>{r.night || <span className="ps-no">미배정</span>}</td>
                            <td>{r.duty || <span className="ps-no">미배정</span>}</td>
                          </>
                        ) : (
                          <td colSpan={3} className="ps-none">—</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ol className="ps-steps" style={{ marginTop: 10 }}>
                <li><span className="ps-num">1</span><span><b>인쇄 / PDF 저장</b> — 아래 [인쇄 · PDF 저장]을 누르면 인쇄 창이 열려요. 대상 ‘PDF로 저장’ · 용지 ‘A4 가로’ · 여백 ‘기본’을 고르면 한 장에 1~{dates.length}일이 들어가요.</span></li>
                <li><span className="ps-num">2</span><span><b>이미지로 저장</b> — 화면을 캡처하거나 PDF를 이미지로 바꿔 밴드 공지에 그대로 올리면 돼요. 사진 찍어 올리던 숙직표를 이 표로 대체합니다.</span></li>
                <li><span className="ps-num">3</span><span><b>공지 문구</b> — 아래 문구를 복사해 밴드 공지에 표와 함께 올려 주세요.</span></li>
              </ol>
              <label className="fld" style={{ marginTop: 10 }}>
                <span className="fld-k">밴드 공지 문구</span>
                <textarea className="copy-box" id="dutyNoticeText" data-testid="notice-text" readOnly value={notice} />
              </label>
            </div>
            <div className="sheet-foot" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-ghost" data-act="close-print" onClick={() => setPrintOpen(false)}>닫기</button>
              <button type="button" className="btn" data-act="print-pdf" data-testid="print-pdf" onClick={onPrintPdf}>
                <DutyIcon name="print" size={16} />인쇄 · PDF 저장
              </button>
              <button type="button" className="btn btn-primary" data-act="copy-notice" id="btnCopyNotice" data-testid="copy-notice" onClick={copyNotice}>
                <DutyIcon name="copy" size={16} />밴드 공지 문구 복사
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 78단계: 배정 입력·수정 시트 (명단에서 고르기 또는 직접 이름 입력 = 미가입) ── */}
      {assign && (
        <div className="sheet-ov" data-testid="assign-sheet" onClick={(e) => { if (e.target === e.currentTarget) setAssign(null); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="assignTitle">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="sheet-head">
              <div>
                <div className="sheet-kicker">근무표 배정 · 수정</div>
                <h2 className="sheet-title" id="assignTitle" data-testid="assign-title">{dLabel(assign.date)} {assignLabel}</h2>
                <p className="sheet-sub">{assignExisting ? '지금 배정된 사람을 바꾸거나 다른 이름으로 다시 넣을 수 있어요.' : '빈 칸에 사람을 배정해요. 명단에 없으면 이름만 입력할 수 있어요.'}</p>
              </div>
              <button type="button" className="mm-x" data-act="close-assign" data-testid="assign-close" aria-label="닫기" onClick={() => setAssign(null)}>
                <DutyIcon name="close" size={17} />
              </button>
            </div>
            <div className="flow-composer">
              <label className="fld">
                <span className="fld-k">배정할 사람</span>
                <select className="sel" data-f="assign" data-testid="assign-select" value={assignChoice} onChange={(e) => setAssignChoice(e.target.value)}>
                  <option value="">— 사람을 골라 주세요 —</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}{m.team ? ` · ${m.team}` : ''}</option>
                  ))}
                  <option value="__guest__">직접 이름 입력 (미가입)</option>
                </select>
              </label>
              {assignIsGuest && (
                <label className="fld">
                  <span className="fld-k">이름 <i>앱에 가입하지 않은 사람도 이름만으로 배정</i></span>
                  <input className="inp" type="text" data-f="guestName" data-testid="assign-guest-name" maxLength={60} placeholder="예: 김태연" value={guestName} onChange={(e) => setGuestName(e.target.value)} />
                </label>
              )}
              <div className="cprev" aria-live="polite" data-testid="assign-preview">
                {assignIsGuest ? (
                  <><b>{guestName.trim() || '이름 입력'}</b> <span className="cp-sh">{dLabel(assign.date)} {assignLabel}</span> <span className="gchip">미가입</span></>
                ) : (memberById.get(assignChoice) ? (
                  <><b>{memberById.get(assignChoice)!.name}</b> <span className="cp-sh">{dLabel(assign.date)} {assignLabel}</span> <span className="cp-sh">{memberById.get(assignChoice)!.team || '팀 없음'}</span></>
                ) : '배정할 사람을 골라 주세요')}
              </div>
              {assignIsGuest && (
                <div className="cw-item is-warn" data-testid="assign-guest-note">
                  <DutyIcon name="alert" size={15} />
                  <span>미가입은 이름만 저장돼요 — 전화·고장 자동 배정·교대 요청 대상에서 빠지고, 나중에 그 사람이 가입하면 이름만 있는 배정을 다시 골라 연결할 수 있어요.</span>
                </div>
              )}
            </div>
            <div className="sheet-foot">
              <button type="button" className="btn btn-ghost" data-act="close-assign" onClick={() => setAssign(null)}>취소</button>
              <button type="button" className="btn btn-primary" data-testid="assign-save" disabled={busy || (!assignIsGuest && !memberById.get(assignChoice)) || (assignIsGuest && !guestName.trim())} onClick={saveAssign}>
                {assignExisting ? '배정 바꾸기' : '배정하기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!embedded && <TabBar active="leave" />}
    </div>
  );
}

// ─── 관리자용 교대 요청 카드 ───
function AdminRequestCard({ r, ctx, st, memberName, teamName, busy, onApprove, onDeny, onDelete }: {
  r: DutySwapRequest;
  ctx: 'admin';
  st: DutySettings;
  memberName: (id: string) => string;
  teamName: (id: string) => string;
  busy?: boolean;
  onApprove?: () => void;
  onDeny?: () => void;
  onDelete?: () => void;
}) {
  const meta = requestStatusMeta(r);
  const fromName = r.requester_name || memberName(r.requester_id) || '요청자';
  const toName = r.target_name || memberName(r.target_id) || '상대';
  const sp = slotsPerShiftOf(st);
  const auto = st.swap_mode === 'auto';
  let s2 = 'wait', s3 = 'wait', l3 = '관리자 승인';
  if (r.status === 'pending_peer') { s2 = 'now'; l3 = auto ? '수락 즉시 반영' : '관리자 승인'; }
  if (r.status === 'pending_admin') { s2 = 'done'; s3 = 'now'; l3 = '관리자 승인 대기'; }
  if (r.status === 'approved') { s2 = 'done'; s3 = 'done'; l3 = auto ? '즉시 반영' : '관리자 승인·반영'; }
  if (r.status === 'rejected') {
    if (r.reject_side === 'admin') { s2 = 'done'; s3 = 'bad'; l3 = '관리자 반려'; }
    else { s2 = 'bad'; s3 = 'skip'; l3 = '중단'; }
  }
  if (r.status === 'canceled') { s2 = 'skip'; s3 = 'skip'; l3 = '취소'; }
  const mv = (date: string, slot: DutySlot, name: string, slotNo?: number | null) => (
    <div className="mv">
      <ShBadge shift={slot} slot={sp === 2 ? (Number(slotNo) === 2 ? 2 : 1) : undefined} />
      <span className="mv-t"><b>{dLabel(date)}</b><span>{cellLabelOf({ shift: slot, slot: slotNo }, sp)}</span></span>
      <i className="mv-nm">{name}</i>
    </div>
  );
  return (
    <article className={`rc-card st-${r.status}`} data-req={r.id} data-testid={`adm-req-card-${r.id}`} data-status={r.status} data-ctx={ctx}>
      <div className="rc-top">
        <span className={`rc-kind ${r.kind === 'swap' ? 'k-swap' : 'k-cover'}`}>{r.kind === 'swap' ? '맞교대' : '대타'}</span>
        <span className={`rc-st ${meta.cls}`} data-testid={`adm-req-status-${r.id}`}><i className="sdot" aria-hidden="true" />{meta.label}</span>
        <span className="rc-at">{logTime(r.created_at)} 요청</span>
      </div>
      <div className="rc-route">
        <span className="rc-who"><span className="avatar av-sm tm1" aria-hidden="true">{fromName.slice(0, 1)}</span><span><b>{fromName}</b><i>{teamName(r.requester_id)}</i></span></span>
        <span className="rc-arrow" aria-hidden="true"><DutyIcon name={r.kind === 'swap' ? 'swap' : 'chevR'} size={16} /></span>
        <span className="rc-who"><span className="avatar av-sm tm2" aria-hidden="true">{toName.slice(0, 1)}</span><span><b>{toName}</b><i>{teamName(r.target_id)}</i></span></span>
      </div>
      <div className="rc-moves">
        {r.kind === 'swap' ? (
          <>
            {mv(r.work_date, r.shift, fromName, r.slot)}
            <span className="mv-sw" aria-hidden="true"><DutyIcon name="swap" size={16} /></span>
            {mv(r.swap_date || r.work_date, r.swap_shift || 'duty', toName)}
          </>
        ) : (
          <>
            {mv(r.work_date, r.shift, `${fromName} → ${toName}`)}
            <span className="mv-side">{toName} 님이 대신 근무</span>
          </>
        )}
      </div>
      {r.reason ? <p className="rc-reason">“{r.reason}”</p> : null}
      <ol className="rc-steps" aria-label="교대 진행 단계">
        <li className="st done"><i aria-hidden="true" /><span>요청</span></li>
        <li className={`st ${s2}`}><i aria-hidden="true" /><span>상대 수락</span></li>
        <li className={`st ${s3}`}><i aria-hidden="true" /><span>{l3}</span></li>
      </ol>
      {r.status === 'pending_admin' && (
        <div className="rc-actions">
          <button type="button" className="btn btn-ghost" data-act="deny" data-id={r.id} data-testid={`adm-req-deny-${r.id}`} disabled={busy} onClick={onDeny}>반려</button>
          <button type="button" className="btn btn-primary" data-act="approve" data-id={r.id} data-testid={`adm-req-approve-${r.id}`} disabled={busy} onClick={onApprove}>승인 → 반영</button>
        </div>
      )}
      {r.status === 'pending_peer' && (
        <div className="rc-actions">
          <span className="rc-note"><DutyIcon name="clock" size={13} /> 상대 팀원({toName})의 수락을 기다리는 중이에요</span>
        </div>
      )}
      {onDelete && (
        <div className="rc-del-row">
          <button
            type="button" className="lf-delbtn" data-testid={`adm-req-del-${r.id}`} disabled={busy} onClick={onDelete}
            aria-label={`${fromName} → ${toName} ${r.kind === 'swap' ? '맞교대' : '대타'} 요청 삭제`}
          >
            <DutyIcon name="trash" size={14} />요청 삭제
          </button>
        </div>
      )}
    </article>
  );
}
