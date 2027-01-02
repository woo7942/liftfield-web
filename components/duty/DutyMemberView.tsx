'use client';

// components/duty/DutyMemberView.tsx
// ─────────────────────────────────────────────────────────────
// 근무표 · 숙직표(초심플 고장 자동 배정판) — 팀원 화면
//   · 2027-01-02 「근무·휴가」 통합 메뉴 — 애드온 스위치(addons.dutyRoster)에서 빠져 기본 메뉴로 이동
//     (스위치 값은 읽지 않는다). `/my-leave?tab=duty` 탭 안(embedded)과 `/duty` 단독 화면 양쪽에서 쓴다
//   · 숙직표 데이터가 없는 회사(설정 행도 근무표도 없음)는 빠 화면 안내만 보여 준다
//   · 오늘·내일 당직/숙직자 카드(전화 · 고장접수 + 규칙 ON 일 때만 ‘야간·주말 고장 수신’ 배지)
//   · 3탭: 내 근무 / 전체 근무표 / 교대 요청 N
//   · 내 근무 날짜를 누르면 ‘근무 바꾸기 요청’ 시트 — 맞교대(1:1) / 대타(하루 넘기기) · 연차 충돌 경고/차단
//   · 요청 INSERT(duty_swap_requests) · 수락/거절/취소 → RPC lf_resolve_duty_swap (자동 반영 or 관리자 승인 대기)
//   · 78단계: 하루 숙직 1번·2번(2명 모드) 표시 · 미가입(user_id null) 이름 옆 ‘미가입’ 배지 · 교대 요청에 칸 번호(slot)
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useToast } from '@/components/ui/UiFeedbackProvider';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { DutyIcon } from '@/components/duty/parts';
import { MgCalClock } from '@/components/duty/mergeIcons';
import DutyTodayCard, { ShBadge } from '@/components/duty/DutyTodayCard';
import {
  DUTY_REASON_MAX, activeRequestCount, allEntriesOf, buildDayMap, cellLabelOf, conflictList, dLabel, dShort, datesOfMonth,
  dutyCellsFor, dutyDbError, entryAt, entryOfOn, entrySlot, isBlocked, isGuestEntry, isoAddDays, kstDateStr, leaveOn, logTime, myDuties, normalizeComposer,
  requestStatusMeta, requestsReceived, requestsSent, settingsOf, slotLabel, slotsPerShiftOf, swapEntryOf, swapSlotOf, swapWarnings,
  unfilledOf, ymLabel, ymOf, type DutyComposer, type DutyDayMap, type DutyEntry, type DutyLeaveLite,
  type DutyMember, type DutyRequestKind, type DutySettings, type DutySlot, type DutySwapRequest,
} from '@/lib/dutyRoster';
import { holidayOf, holidayShortName } from '@/lib/korean-holidays';

interface Me { uid: string; name: string; team: string; role: string; companyId: string; companyName: string }
type TabKey = 'mine' | 'all' | 'req';

function roleLabel(role: string): string {
  if (role === 'admin') return '관리자';
  if (role === 'super_admin') return '개발자';
  return '팀원';
}

export default function DutyMemberView({ embedded = false, onHasData }: { embedded?: boolean; onHasData?: (has: boolean) => void }) {
  const router = useRouter();
  const toast = useToast();

  const [phase, setPhase] = useState<'loading' | 'ready'>('loading');
  const [hasSettings, setHasSettings] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<DutyMember[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [entries, setEntries] = useState<DutyEntry[]>([]);
  const [leaves, setLeaves] = useState<DutyLeaveLite[]>([]);
  const [requests, setRequests] = useState<DutySwapRequest[]>([]);
  const [settings, setSettings] = useState<DutySettings | null>(null);
  const [tab, setTab] = useState<TabKey>('mine');
  const [composer, setComposer] = useState<DutyComposer | null>(null);
  const [busy, setBusy] = useState(false);
  const handledRef = useRef(false);

  const today = kstDateStr(new Date());
  const ym = ymOf(today);
  const dates = useMemo(() => datesOfMonth(ym), [ym]);
  const tomorrow = isoAddDays(today, 1);

  const loadRoster = useCallback(async (info: Me) => {
    const from = dates[0];
    const to = dates[dates.length - 1] >= tomorrow ? dates[dates.length - 1] : tomorrow;
    const [eRes, lRes, rRes, sRes] = await Promise.all([
      supabase.from('duty_roster_entries').select('*').eq('company_id', info.companyId).gte('work_date', from).lte('work_date', to),
      supabase.from('leave_requests').select('*').eq('company_id', info.companyId).eq('status', 'approved').lte('start_date', to).gte('end_date', from),
      supabase.from('duty_swap_requests').select('*').eq('company_id', info.companyId).order('created_at', { ascending: false }).limit(100),
      supabase.from('duty_roster_settings').select('*').eq('company_id', info.companyId).maybeSingle(),
    ]);
    if (eRes.error) console.warn('[duty] 근무표 조회 실패', eRes.error);
    if (lRes.error) console.warn('[duty] 연차 조회 실패', lRes.error);
    if (rRes.error) console.warn('[duty] 교대 요청 조회 실패', rRes.error);
    setEntries(((eRes.data || []) as DutyEntry[]));
    setLeaves(((lRes.data || []) as DutyLeaveLite[]));
    setRequests(((rRes.data || []) as DutySwapRequest[]));
    setHasSettings(!!sRes.data);
    setSettings(settingsOf(sRes.data, info.companyId));
  }, [dates, tomorrow]);

  // 인증 + 기초 데이터 (2027-01-02: 애드온 스위치 게이트 제거 — 기본 메뉴 「근무·휴가 > 숙직표」)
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
      let cname = '';
      try {
        const { data: co } = await supabase.from('companies').select('company_name, name').eq('id', u.company_id).maybeSingle();
        cname = String((co as any)?.company_name || (co as any)?.name || '');
      } catch { cname = ''; }
      const info: Me = {
        uid, name: u.name || '', team: u.team || '', role: u.role || 'member',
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
      setPhase('ready');
      await loadRoster(info);
    });
    return () => { subscription.unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // iOS/Android 뒤로가기로 시트 닫기 + 배경 스크롤 잠금
  const closeSheet = useCallback(() => setComposer(null), []);
  useBackClose(!!composer, closeSheet);
  useBodyScrollLock(!!composer);

  // Esc 로 시트 닫기
  useEffect(() => {
    if (!composer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setComposer(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [composer]);

  const dayMap: DutyDayMap = useMemo(() => buildDayMap(entries), [entries]);
  const allEntries = useMemo(() => allEntriesOf(dayMap), [dayMap]);
  const sp = slotsPerShiftOf(settings);
  const cells = useMemo(() => dutyCellsFor(sp), [sp]);
  const conflicts = useMemo(() => conflictList(entries, leaves, dates), [entries, leaves, dates]);
  const conflictDates = useMemo(() => new Set(conflicts.map((c) => c.date)), [conflicts]);
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  const ruleOn = !!settings && settings.fault_auto_assign === true;
  const activeN = me ? activeRequestCount(requests, me.uid) : 0;
  // 숙직표 데이터 유무 — 설정 행도 근무표도 없으면 빈 화면(숙직표를 안 쓰는 회사)
  const hasRosterData = entries.length > 0 || hasSettings;
  useEffect(() => {
    if (phase === 'ready') onHasData?.(hasRosterData);
  }, [phase, hasRosterData, onHasData]);

  // ─── 내 근무 ───
  const mine = useMemo(() => {
    if (!me) return [] as { dk: string; kind: 'duty' | 'leave'; type: string; shift?: DutySlot; slotNo?: 1 | 2; conflict: boolean }[];
    const items: { dk: string; kind: 'duty' | 'leave'; type: string; shift?: DutySlot; slotNo?: 1 | 2; conflict: boolean }[] = [];
    for (const e of myDuties(entries, me.uid, dates)) {
      items.push({
        dk: e.work_date, kind: 'duty', type: cellLabelOf({ shift: e.shift as DutySlot, slot: e.slot }, sp),
        shift: e.shift as DutySlot, slotNo: entrySlot(e), conflict: leaveOn(leaves, me.uid, e.work_date) != null,
      });
    }
    for (const dk of dates) {
      const lv = leaveOn(leaves, me.uid, dk);
      if (lv) items.push({ dk, kind: 'leave', type: lv.type || '연차', conflict: false });
    }
    items.sort((a, b) => a.dk.localeCompare(b.dk) || (a.kind === 'duty' ? -1 : 1));
    return items;
  }, [me, entries, leaves, dates, sp]);

  const unfilled = useMemo(() => unfilledOf(dayMap, dates, sp), [dayMap, dates, sp]);

  // ─── 바꾸기 요청 시트 ───
  const openSwap = (dk: string) => {
    if (!me) return;
    const ent = entryOfOn(dayMap, me.uid, dk);
    if (!ent) { toast.info('본인 근무 날짜만 바꾸기 요청할 수 있어요'); return; }
    const slot = ent.shift as DutySlot;
    setComposer(normalizeComposer({ fromId: me.uid, date: dk, slot, slotNo: entrySlot(ent), kind: 'swap', toId: null, swapDate: null, reason: '' }, members, dayMap, dates));
  };

  const compDayMap: DutyDayMap = dayMap;
  const partnerDuties = useMemo(() => {
    if (!composer?.toId) return [] as DutyEntry[];
    return myDuties(allEntries, composer.toId, dates);
  }, [composer?.toId, allEntries, dates]);
  const swapCandidates = useMemo(
    () => members.filter((m) => m.id !== me?.uid && myDuties(allEntries, m.id, dates).length > 0),
    [members, me?.uid, allEntries, dates],
  );
  const warnings = useMemo(
    () => (composer ? swapWarnings(composer, members, compDayMap, leaves, sp) : []),
    [composer, members, compDayMap, leaves, sp],
  );
  const blocked = isBlocked(warnings);

  const setKind = (kind: DutyRequestKind) => {
    if (!composer) return;
    setComposer(normalizeComposer({ ...composer, kind, swapDate: null, toId: null }, members, dayMap, dates));
  };
  const setTo = (toId: string) => {
    if (!composer) return;
    setComposer(normalizeComposer({ ...composer, toId, swapDate: null }, members, dayMap, dates));
  };
  const setSwapDate = (swapDate: string) => {
    if (!composer) return;
    setComposer(normalizeComposer({ ...composer, swapDate }, members, dayMap, dates));
  };

  const submitSwap = async () => {
    if (!composer || !me || busy) return;
    if (blocked) { toast.error('연차와 겹쳐 요청할 수 없어요 — 상대 팀원을 바꿔 주세요'); return; }
    if (!composer.toId) { toast.info('상대 팀원을 골라 주세요'); return; }
    const to = memberById.get(composer.toId);
    if (!to) return;
    if (composer.kind === 'swap' && (!composer.swapDate || !swapSlotOf(dayMap, composer.toId, composer.swapDate))) {
      toast.error('상대의 바꿀 날짜를 골라 주세요'); return;
    }
    setBusy(true);
    try {
      const swapSlot = composer.kind === 'swap' ? swapSlotOf(dayMap, composer.toId, composer.swapDate) : null;
      const row = {
        company_id: me.companyId,
        kind: composer.kind,
        requester_id: me.uid,
        requester_name: me.name,
        target_id: composer.toId,
        target_name: to.name,
        work_date: composer.date,
        shift: composer.slot,
        slot: composer.slotNo,
        swap_date: composer.kind === 'swap' ? composer.swapDate : null,
        swap_shift: swapSlot,
        reason: (composer.reason || '').trim().slice(0, DUTY_REASON_MAX),
        status: 'pending_peer',
      };
      const { data, error } = await supabase.from('duty_swap_requests').insert(row).select('*').single();
      if (error) throw error;
      const created = (data || { ...row, id: `req-${Date.now()}`, created_at: new Date().toISOString() }) as DutySwapRequest;
      // 이력 로그 (best-effort)
      try {
        await supabase.from('duty_roster_logs').insert({
          company_id: me.companyId, actor_id: me.uid, actor_name: me.name, kind: 'request',
          text: `교대 요청 · ${me.name} → ${to.name} · ${composer.kind === 'swap' ? '맞교대' : '대타'} ${dLabel(composer.date)} ${cellLabelOf({ shift: composer.slot, slot: composer.slotNo }, sp)}${composer.reason ? ' · 사유: ' + composer.reason.trim().slice(0, DUTY_REASON_MAX) : ''}`,
        });
      } catch { /* 로그 실패는 요청을 막지 않는다 */ }
      setRequests((prev) => [created, ...prev]);
      setComposer(null);
      setTab('req');
      toast.success(`${to.name} 님에게 ${composer.kind === 'swap' ? '맞교대' : '대타'} 요청을 보냈어요 — 상대 수락을 기다려요`);
    } catch (e: any) {
      toast.error(dutyDbError(e));
    } finally {
      setBusy(false);
    }
  };

  // ─── 수락 · 거절 · 취소 (RPC lf_resolve_duty_swap) ───
  const resolveRequest = async (r: DutySwapRequest, action: 'accept' | 'reject' | 'cancel') => {
    if (!me || busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('lf_resolve_duty_swap', { p_request_id: r.id, p_action: action });
      if (error) throw error;
      const res: any = Array.isArray(data) ? data[0] : data;
      const status = String(res?.status || '');
      await loadRoster(me);
      if (action === 'accept') {
        if (status === 'approved' || res?.auto === true) {
          toast.success('수락 완료 — 바로 반영됐어요. 양쪽 근무표와 오늘의 당직·숙직자가 바뀌었어요');
        } else {
          toast.success(`수락했어요 — ${r.requester_name || '요청자'} 님 요청이 관리자 승인을 기다려요`);
        }
      } else if (action === 'reject') {
        toast.info('요청을 거절했어요');
      } else {
        toast.info('요청을 취소했어요');
      }
    } catch (e: any) {
      toast.error(dutyDbError(e));
    } finally {
      setBusy(false);
    }
  };

  // ─── 렌더: 로딩 ───
  if (phase === 'loading' || !me) {
    return (
      <div className="lf-duty" data-duty="employee" data-embedded={embedded ? '1' : undefined}>
        <div className="duty-loading" role="status">불러오는 중…</div>
        {!embedded && <TabBar active="myleave" />}
      </div>
    );
  }

  const myTeamEarly = me.team || teamNames[0] || '';
  const topbarNode = !embedded ? (
    <header className="topbar">
      <div className="topbar-in">
        <span className="brand">
          <PageTitleLogo size={30} className="brand-logo" />
          <span className="brand-name">LiftField</span>
        </span>
        <span className="brand-sep" aria-hidden="true" />
        <span className="brand-page">근무표</span>
        <div className="topbar-space" />
        <div className="user-chip">
          <span className="avatar av-sm" aria-hidden="true">{me.name.slice(0, 1) || '팀'}</span>
          <span className="user-txt">
            <b>{me.name || '팀원'}</b>
            <i>{[myTeamEarly, roleLabel(me.role)].filter(Boolean).join(' · ')}</i>
          </span>
        </div>
      </div>
    </header>
  ) : null;

  // ─── 렌더: 숙직표 데이터가 없는 회사 (휴가·연차는 그대로 — 숙직표 탭만 빈 화면) ───
  if (!hasRosterData) {
    return (
      <div className="lf-duty" data-duty="employee" data-embedded={embedded ? '1' : undefined}>
        {topbarNode}
        <main className="emp-wrap">
          <h1 className="sr">숙직표</h1>
          <div className="mg-empty" data-testid="duty-empty">
            <span className="ic" aria-hidden="true"><MgCalClock size={26} /></span>
            <h3>아직 등록된 근무표가 없어요</h3>
            <p>관리자가 근무표를 등록하면 오늘·내일 숙직자가 여기에 표시돼요. 휴가는 <b>내 연차·휴가</b> 탭에서 그대로 신청할 수 있어요.</p>
            <span className="mg-ehint">숙직표를 따로 쓰지 않는 회사도 이 메뉴를 그대로 씁니다</span>
          </div>
        </main>
        {!embedded && <TabBar active="myleave" />}
      </div>
    );
  }

  const compTo = composer?.toId ? memberById.get(composer.toId) || null : null;
  const compSwapEntry = composer && composer.kind === 'swap' ? swapEntryOf(dayMap, composer.toId, composer.swapDate) : null;
  const compSwapSlot = compSwapEntry ? (compSwapEntry.shift as DutySlot) : (composer && composer.kind === 'swap' ? swapSlotOf(dayMap, composer.toId, composer.swapDate) : null);
  const compSwapSlotNo: 1 | 2 = compSwapEntry ? entrySlot(compSwapEntry) : 1;
  const compSwapLabel = cellLabelOf({ shift: compSwapSlot || 'duty', slot: compSwapSlotNo }, sp);
  const compTargetEntry = composer && compTo ? entryOfOn(dayMap, compTo.id, composer.date) : undefined;
  const compTargetLabel = composer
    ? cellLabelOf({
        shift: composer.kind === 'swap' ? (compSwapSlot || 'duty') : ((compTargetEntry?.shift as DutySlot) || 'duty'),
        slot: composer.kind === 'swap' ? compSwapSlotNo : (compTargetEntry ? entrySlot(compTargetEntry) : 1),
      }, sp)
    : '';
  const myCellLabel = composer ? cellLabelOf({ shift: composer.slot, slot: composer.slotNo }, sp) : '';
  const recv = requestsReceived(requests, me.uid);
  const sent = requestsSent(requests, me.uid);
  const myTeam = me.team || teamNames[0] || '';

  return (
    <div className="lf-duty" data-duty="employee" data-embedded={embedded ? '1' : undefined}>
      {topbarNode}

      <main className="emp-wrap">
        <h1 className="sr">근무표 — 오늘·내일 당직·숙직자와 내 근무</h1>

        <section className="card td-card" aria-label="오늘·내일 당직·숙직자">
          <DutyTodayCard
            companyName={me.companyName}
            today={today}
            tomorrow={tomorrow}
            dayMap={dayMap}
            members={members}
            teamNames={teamNames}
            leaves={leaves}
            ruleOn={ruleOn}
            settings={settings || settingsOf(null, me.companyId)}
            testId="today-card"
          />
        </section>

        <div className="emp-tabs" role="tablist" aria-label="근무표 보기">
          <button type="button" role="tab" id="tabBtnMine" data-tab="mine" data-testid="duty-tab-mine"
            aria-selected={tab === 'mine'} aria-controls="tabMine" onClick={() => setTab('mine')}>내 근무</button>
          <button type="button" role="tab" id="tabBtnAll" data-tab="all" data-testid="duty-tab-all"
            aria-selected={tab === 'all'} aria-controls="tabAll" onClick={() => setTab('all')}>전체 근무표</button>
          <button type="button" role="tab" id="tabBtnReq" data-tab="req" data-testid="duty-tab-req"
            aria-selected={tab === 'req'} aria-controls="tabReq" onClick={() => setTab('req')}>
            교대 요청 <span className="tab-cnt" data-testid="req-count">({activeN})</span>
          </button>
        </div>

        {/* ── 내 근무 ── */}
        <section className="tab-panel" id="tabMine" role="tabpanel" aria-labelledby="tabBtnMine" hidden={tab !== 'mine'} data-testid="panel-mine">
          <div className="sec-h">
            <h3>{me.name} 님의 {Number(ym.slice(5, 7))}월 근무</h3>
            <span className="cnt">{myDuties(entries, me.uid, dates).length}건 · 연차 {mine.filter((x) => x.kind === 'leave').length}일</span>
          </div>
          <p className="tab-lead" style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 700, margin: '0 2px 8px' }}>
            내 근무 날짜를 한 번 누르면 바로 <b>바꾸기 요청</b> 시트가 열려요.
          </p>
          <div className="my-list">
            {mine.length === 0 && (
              <div className="empty">
                <DutyIcon name="calendar" size={24} />
                <span className="empty-t">이번 달 배정된 근무가 없어요</span>
                <span className="empty-d">관리자가 근무표를 배정하면 내 근무 날짜가 여기에 보여요.</span>
              </div>
            )}
            {mine.map((it) => (
              it.kind === 'duty' ? (
                <button key={`d-${it.dk}`} type="button" className="my-shift" data-act="open-swap" data-dk={it.dk} data-testid={`my-shift-${it.dk}`}
                  aria-label={`${dLabel(it.dk)} ${it.type} — 근무 바꾸기 요청 열기`} onClick={() => openSwap(it.dk)}>
                  <span className="ms-date"><b>{dShort(it.dk)}</b><span>{['일', '월', '화', '수', '목', '금', '토'][new Date(`${it.dk}T00:00:00Z`).getUTCDay()]}</span></span>
                  <span className="ms-main">
                    <span className="ms-top">
                      <ShBadge shift={it.shift || 'duty'} slot={sp === 2 ? it.slotNo : undefined} />
                      <span className="ms-type">{it.type}</span>
                      {it.conflict && <span className="wchip"><DutyIcon name="alert" size={11} />연차 충돌</span>}
                    </span>
                    <span className="ms-sub">{myTeam} · {roleLabel(me.role)} · 교대·대타 요청 가능</span>
                  </span>
                  <span className="ms-hint">바꾸기<DutyIcon name="chevR" size={14} /></span>
                </button>
              ) : (
                <div key={`l-${it.dk}`} className="my-shift is-leave" data-testid={`my-leave-${it.dk}`}>
                  <span className="ms-date"><b>{dShort(it.dk)}</b><span>{['일', '월', '화', '수', '목', '금', '토'][new Date(`${it.dk}T00:00:00Z`).getUTCDay()]}</span></span>
                  <span className="ms-main">
                    <span className="ms-top"><span className="sh sh-leave">연</span><span className="ms-type">{it.type}</span></span>
                    <span className="ms-sub">연차/휴가 연동 — 순번 자동 제외</span>
                  </span>
                  <span className="ms-hint">연차</span>
                </div>
              )
            ))}
          </div>
        </section>

        {/* ── 전체 근무표 ── */}
        <section className="tab-panel" id="tabAll" role="tabpanel" aria-labelledby="tabBtnAll" hidden={tab !== 'all'} data-testid="panel-all">
          <div className="sec-h">
            <h3>{ymLabel(ym)} 전체 근무표</h3>
            <span className="cnt" data-testid="all-unfilled">{unfilled.slots ? `미배정 ${unfilled.slots}칸` : '모두 배정됨'}</span>
          </div>
          <div className="all-list">
            {dates.map((ds) => {
              const isToday = ds === today;
              const isUnfilled = cells.some((c) => !entryAt(dayMap, ds, c.shift, c.slot));
              const dw = new Date(`${ds}T00:00:00Z`).getUTCDay();
              // 주말·법정공휴일 색 구분(보스 #39866): 토요일 파랑 · 일요일·공휴일 빨강(+공휴일명)
              const holShort = holidayShortName(ds);
              const holFull = holidayOf(ds)?.name || '';
              return (
                <div key={ds} className={`allday${isToday ? ' is-today' : ''}${isUnfilled ? ' is-unfilled' : ''}${dw === 6 ? ' is-sat' : ''}${dw === 0 ? ' is-sun' : ''}${holFull ? ' is-hol' : ''}`} data-dk={ds} data-dow={dw} data-holiday={holFull || undefined} data-testid={`all-day-${ds}`}>
                  <div className="ad-d"><b>{Number(ds.slice(8, 10))}</b><span>{['일', '월', '화', '수', '목', '금', '토'][dw]}</span></div>
                  <div className="ad-body">
                    {cells.map((c) => {
                      const e = entryAt(dayMap, ds, c.shift, c.slot);
                      const key = `${c.shift}-${c.slot}`;
                      if (!e) return <div className="ad-row" key={key}><span className="sh sh-empty">–</span><span className="ad-none">{c.label} 미배정</span></div>;
                      const guest = isGuestEntry(e);
                      const lv = e.user_id ? leaveOn(leaves, e.user_id, ds) : null;
                      const isMe = !!e.user_id && e.user_id === me.uid;
                      return (
                        <div className={`ad-row${isMe ? ' is-me' : ''}`} key={key} data-testid={`all-row-${ds}-${c.shift}-${c.slot}`}>
                          <ShBadge shift={c.shift} slot={sp === 2 ? c.slot : undefined} />
                          <span className="ad-nm">{e.user_name || (e.user_id ? memberById.get(e.user_id)?.name : '') || '이름 없음'}{isMe ? ' (나)' : ''}</span>
                          {guest && <span className="gchip" data-testid={`all-guest-${ds}-${c.shift}-${c.slot}`}>미가입</span>}
                          {!guest && <span className="ad-team">{e.team || memberById.get(e.user_id || '')?.team || ''}</span>}
                          {lv && <span className="wchip"><DutyIcon name="alert" size={11} />{lv.type || '연차'}</span>}
                        </div>
                      );
                    })}
                  </div>
                  <div className="ad-tags">
                    {holShort && <span className="hchip" title={holFull} data-testid={`all-hol-${ds}`}>{holShort}</span>}
                    {isToday && <span className="tchip">오늘</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* ── 교대 요청 ── */}
        <section className="tab-panel" id="tabReq" role="tabpanel" aria-labelledby="tabBtnReq" hidden={tab !== 'req'} data-testid="panel-req">
          <div className="req-sec">
            <div className="sec-h"><h3>받은 교대 요청</h3><span className="cnt">{recv.length}건</span></div>
            {recv.length ? (
              <div className="req-list">
                {recv.map((r) => (
                  <RequestCard key={r.id} r={r} ctx="received" settings={settings} memberName={(id) => memberById.get(id)?.name || ''} teamName={(id) => memberById.get(id)?.team || ''} busy={busy}
                    onAccept={() => resolveRequest(r, 'accept')} onReject={() => resolveRequest(r, 'reject')} />
                ))}
              </div>
            ) : (
              <div className="empty">
                <DutyIcon name="swap" size={24} />
                <span className="empty-t">받은 교대 요청이 없어요</span>
                <span className="empty-d">{me.name} 님에게 온 맞교대·대타 요청이 여기에 모여요. 상대가 수락하면 여기서 수락·거절을 누르면 돼요.</span>
              </div>
            )}
          </div>
          <div className="req-sec" style={{ marginTop: 18 }}>
            <div className="sec-h"><h3>보낸 교대 요청</h3><span className="cnt">{sent.length}건</span></div>
            {sent.length ? (
              <div className="req-list">
                {sent.map((r) => (
                  <RequestCard key={r.id} r={r} ctx="sent" settings={settings} memberName={(id) => memberById.get(id)?.name || ''} teamName={(id) => memberById.get(id)?.team || ''} busy={busy}
                    onCancel={() => resolveRequest(r, 'cancel')} />
                ))}
              </div>
            ) : (
              <div className="empty">
                <DutyIcon name="send" size={24} />
                <span className="empty-t">보낸 교대 요청이 없어요</span>
                <span className="empty-d">‘내 근무’에서 날짜를 누르면 상대 팀원에게 맞교대·대타를 요청할 수 있어요.</span>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* ── 근무 바꾸기 요청 시트 ── */}
      {composer && (
        <div className="sheet-ov" data-testid="swap-sheet" onClick={(e) => { if (e.target === e.currentTarget) setComposer(null); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="swapTitle">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="sheet-head">
              <div>
                <div className="sheet-kicker">근무 바꾸기 요청</div>
                <h2 className="sheet-title" id="swapTitle" data-testid="swap-title">{dLabel(composer.date)} {myCellLabel}</h2>
                <p className="sheet-sub">{me.name} · {myTeam} — 상대와 바꿀 근무를 골라 주세요</p>
              </div>
              <button type="button" className="mm-x" data-act="close-swap" data-testid="swap-close" aria-label="닫기" onClick={() => setComposer(null)}>
                <DutyIcon name="close" size={17} />
              </button>
            </div>
            <div className="flow-composer">
              <div className="seg kseg" role="group" aria-label="교대 유형">
                <button type="button" data-f="kind" data-v="swap" data-testid="swap-kind-swap" aria-pressed={composer.kind === 'swap'} onClick={() => setKind('swap')}>
                  <DutyIcon name="swap" size={16} /><span>맞교대 <small>1:1 서로 바꾸기</small></span>
                </button>
                <button type="button" data-f="kind" data-v="cover" data-testid="swap-kind-cover" aria-pressed={composer.kind === 'cover'} onClick={() => setKind('cover')}>
                  <DutyIcon name="send" size={16} /><span>대타 <small>하루 넘기기</small></span>
                </button>
              </div>
              <label className="fld">
                <span className="fld-k">상대 팀원</span>
                <select className="sel" data-f="toId" data-testid="swap-to" value={composer.toId || ''} onChange={(e) => setTo(e.target.value)}>
                  {(composer.kind === 'swap' ? swapCandidates : members.filter((m) => m.id !== me.uid)).length === 0 && (
                    <option value="">상대 팀원이 없어요</option>
                  )}
                  {(composer.kind === 'swap' ? swapCandidates : members.filter((m) => m.id !== me.uid)).map((m) => (
                    <option key={m.id} value={m.id}>{m.name} · {m.team}</option>
                  ))}
                </select>
              </label>
              {composer.kind === 'swap' && (
                <label className="fld">
                  <span className="fld-k">상대의 바꿀 날짜</span>
                  <select className="sel" data-f="swapDate" data-testid="swap-date" value={composer.swapDate || ''} onChange={(e) => setSwapDate(e.target.value)}>
                    {partnerDuties.map((x) => (
                      <option key={x.id || x.work_date} value={x.work_date}>
                        {dLabel(x.work_date)} {cellLabelOf({ shift: x.shift as DutySlot, slot: x.slot }, sp)}{x.user_id && leaveOn(leaves, x.user_id, x.work_date) ? ' · 연차 충돌' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="fld">
                <span className="fld-k">사유 한 줄 <i>선택</i></span>
                <input className="inp" type="text" data-f="reason" data-testid="swap-reason" maxLength={DUTY_REASON_MAX} placeholder="예: 가족 행사"
                  value={composer.reason} onChange={(e) => setComposer({ ...composer, reason: e.target.value })} />
              </label>
              <div className="cprev" aria-live="polite" data-testid="swap-preview">
                {compTo ? (
                  composer.kind === 'swap' && composer.swapDate ? (
                    <>
                      <b>{me.name}</b> <span className="cp-sh">{dLabel(composer.date)} {myCellLabel}</span>
                      <span className="cp-sw"><DutyIcon name="swap" size={14} /></span>
                      <b>{compTo.name}</b> <span className="cp-sh">{dLabel(composer.swapDate)} {compSwapLabel}</span>
                    </>
                  ) : (
                    <>
                      <b>{me.name}</b> <span className="cp-sh">{dLabel(composer.date)} {myCellLabel}</span>
                      <span className="cp-arrow"><DutyIcon name="chevR" size={14} /></span>
                      <b>{compTo.name}</b> <span className="cp-sh">대신 근무</span>
                    </>
                  )
                ) : '상대 팀원을 골라 주세요'}
              </div>
              <div className="cwarn" aria-live="polite" data-testid="swap-warnings">
                {warnings.map((w, i) => (
                  <div key={i} className={`cw-item ${w.level === 'block' ? 'is-block' : 'is-warn'}`} data-level={w.level}>
                    <DutyIcon name="alert" size={15} /><span>{w.text}</span>
                  </div>
                ))}
                {warnings.length === 0 && compTo && (
                  <div className="cw-item is-ok">
                    <DutyIcon name="check" size={15} />
                    <span>연차 충돌 없음 — {compTo.name} 님은 {dLabel(composer.kind === 'swap' ? composer.swapDate || composer.date : composer.date)}에 {compTargetLabel}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="sheet-foot">
              <button type="button" className="btn btn-ghost" data-act="close-swap" onClick={() => setComposer(null)}>취소</button>
              <button type="button" className="btn btn-primary" id="swSubmit" data-act="submit-swap" data-testid="swap-submit"
                aria-disabled={blocked || !composer.toId} disabled={blocked || !composer.toId || busy} onClick={submitSwap}>
                {blocked ? '요청할 수 없어요' : '요청 보내기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!embedded && <TabBar active="myleave" />}
    </div>
  );
}

// ─── 교대 요청 카드 ───
function RequestCard({ r, ctx, settings, memberName, teamName, busy, onAccept, onReject, onCancel }: {
  r: DutySwapRequest;
  ctx: 'received' | 'sent' | 'admin';
  settings: DutySettings | null;
  memberName: (id: string) => string;
  teamName: (id: string) => string;
  busy?: boolean;
  onAccept?: () => void;
  onReject?: () => void;
  onCancel?: () => void;
}) {
  const meta = requestStatusMeta(r);
  const fromName = r.requester_name || memberName(r.requester_id) || '요청자';
  const toName = r.target_name || memberName(r.target_id) || '상대';
  const sp = slotsPerShiftOf(settings);
  const auto = settings?.swap_mode === 'auto';
  const viaAdmin = r.status === 'approved' && r.reject_side !== 'admin' && r.resolved_name !== '자동' && !auto;
  let s2 = 'wait', s3 = 'wait', l3 = '관리자 승인';
  if (r.status === 'pending_peer') { s2 = 'now'; l3 = auto ? '수락 즉시 반영' : '관리자 승인'; }
  if (r.status === 'pending_admin') { s2 = 'done'; s3 = 'now'; l3 = '관리자 승인 대기'; }
  if (r.status === 'approved') { s2 = 'done'; s3 = 'done'; l3 = auto ? '즉시 반영' : '관리자 승인·반영'; }
  if (r.status === 'rejected') {
    if (r.reject_side === 'admin') { s2 = 'done'; s3 = 'bad'; l3 = '관리자 반려'; }
    else { s2 = 'bad'; s3 = 'skip'; l3 = '중단'; }
  }
  if (r.status === 'canceled') { s2 = 'skip'; s3 = 'skip'; l3 = '취소'; }
  void viaAdmin;

  const mv = (date: string, slot: DutySlot, name: string, slotNo?: number | null) => (
    <div className="mv">
      <ShBadge shift={slot} slot={sp === 2 ? (Number(slotNo) === 2 ? 2 : 1) : undefined} />
      <span className="mv-t"><b>{dLabel(date)}</b><span>{cellLabelOf({ shift: slot, slot: slotNo }, sp)}</span></span>
      <i className="mv-nm">{name}</i>
    </div>
  );

  return (
    <article className={`rc-card st-${r.status}`} data-req={r.id} data-testid={`req-card-${r.id}`} data-status={r.status}>
      <div className="rc-top">
        <span className={`rc-kind ${r.kind === 'swap' ? 'k-swap' : 'k-cover'}`}>{r.kind === 'swap' ? '맞교대' : '대타'}</span>
        <span className={`rc-st ${meta.cls}`} data-testid={`req-status-${r.id}`}><i className="sdot" aria-hidden="true" />{meta.label}</span>
        <span className="rc-at">{logTime(r.created_at)} 요청</span>
      </div>
      <div className="rc-route">
        <span className="rc-who">
          <span className="avatar av-sm tm1" aria-hidden="true">{fromName.slice(0, 1)}</span>
          <span><b>{fromName}</b><i>{teamName(r.requester_id)}</i></span>
        </span>
        <span className="rc-arrow" aria-hidden="true"><DutyIcon name={r.kind === 'swap' ? 'swap' : 'chevR'} size={16} /></span>
        <span className="rc-who">
          <span className="avatar av-sm tm2" aria-hidden="true">{toName.slice(0, 1)}</span>
          <span><b>{toName}</b><i>{teamName(r.target_id)}</i></span>
        </span>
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
      {ctx === 'received' && r.status === 'pending_peer' && (
        <div className="rc-actions">
          <button type="button" className="btn btn-ghost" data-act="reject" data-id={r.id} data-testid={`req-reject-${r.id}`} disabled={busy} onClick={onReject}>거절</button>
          <button type="button" className="btn btn-primary" data-act="accept" data-id={r.id} data-testid={`req-accept-${r.id}`} disabled={busy} onClick={onAccept}>수락</button>
        </div>
      )}
      {ctx === 'sent' && r.status === 'pending_peer' && (
        <div className="rc-actions">
          <button type="button" className="btn btn-ghost" data-act="cancel" data-id={r.id} data-testid={`req-cancel-${r.id}`} disabled={busy} onClick={onCancel}>요청 취소</button>
        </div>
      )}
    </article>
  );
}
