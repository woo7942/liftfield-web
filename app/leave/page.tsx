'use client';

/**
 * app/leave/page.tsx — 연차/휴가 관리 (관리자 · 슬레이트 네이비 리뉴얼)
 *
 * - 데이터: leave_requests, users.annual_leave, teams (기존과 동일)
 * - 승인/거절/삭제 로직은 기존 코드 그대로
 * - 일수 계산은 모두 lib/korean-holidays.ts 의 calcLeaveDays() 하나로 통일
 *   (주말·법정공휴일 자동 제외 · 반차 0.5일 · 주말/공휴일 반차는 0일 + 경고)
 *   → /my-leave · components/admin/AdminPendingWidget 과 100% 같은 숫자
 * - PC(≥768)는 TabBar 가 다크 AdminSidebar(lf-as-)를, 모바일은 하단 알약 바를 그린다.
 */

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { accountTypeOf } from '@/lib/account';
import { notifyStatusChange } from '@/lib/statusPush';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import {
  calcLeaveDays,
  excludedLabel,
  holidayOf,
  holidayShortName,
  holidaysInYear,
  isLeaveDeductType,
  weekdayName,
  type CalcLeaveDaysResult,
  type KoreanHoliday,
} from '@/lib/korean-holidays';

interface Member { id: string; name: string; team: string; annual_leave: number; }
interface LeaveRequest {
  id: string; user_id: string; user_name: string; type: string;
  start_date: string; end_date: string; reason: string;
  status: 'pending' | 'approved' | 'rejected'; created_at?: string;
}
type View = 'requests' | 'calendar' | 'balance';
type Hist = 'all' | 'approved' | 'rejected';

const RED = '#DC2626';
const HIDDEN_TEAMS = ['운영팀'];
const TEAM_COLORS = ['#2B4257', '#5B86A8', '#8CA3B8', '#0ca678', '#ae3ec9', '#1098ad', '#e8590c', '#2b8a3e'];
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const todayStr = () => { const d = new Date(); return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
const endOf = (l: LeaveRequest) => l.end_date || l.start_date;
const covers = (l: LeaveRequest, ds: string) => l.start_date <= ds && endOf(l) >= ds;
const round1 = (x: number) => Math.round(x * 10) / 10;
const num = (x: number) => (Number.isInteger(x) ? String(x) : String(round1(x)));
const md = (ds: string) => `${Number(ds.slice(5, 7))}.${Number(ds.slice(8, 10))}`;
const calcOf = (l: LeaveRequest): CalcLeaveDaysResult => calcLeaveDays(l.type, l.start_date, endOf(l));
const fmtRange = (l: LeaveRequest) => {
  const s = l.start_date.slice(5).replace('-', '.'), e = endOf(l).slice(5).replace('-', '.');
  return s === e ? s : `${s} ~ ${e}`;
};
/** 달력 셀 종류 칩 — 대체·선거·임시 */
const kindShort = (h: KoreanHoliday): string => (h.kind === '대체공휴일' ? '대체' : h.kind === '선거일' ? '선거' : h.kind === '임시공휴일' ? '임시' : '');
/** 처리 내역 월별 보기 — 휴가 시작일(start_date) 기준 'YYYY-MM' */
const monthOf = (l: LeaveRequest) => (l.start_date || '').slice(0, 7);
const ymLabel = (key: string) => `${key.slice(0, 4)}년 ${Number(key.slice(5, 7))}월`;
const shiftYm = (key: string, delta: number) => {
  const d = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
const HIST_LIMIT = 40;

export default function LeavePage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [userInfo, setUserInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<Member[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [view, setView] = useState<View>('requests');
  // PC(≥768px)는 달력 탭을 기본으로 보여 준다 — 관리자가 PC로 열어도 달력이 바로 보이게
  // (모바일은 기존대로 신청 목록이 먼저 — 하단 탭·상단 탭 모두 그대로 전환 가능)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches) setView('calendar');
  }, []);
  const [hist, setHist] = useState<Hist>('all');
  const [hq, setHq] = useState('');            // 처리 내역 검색어 (이름·사유·종류·팀)
  const [hmonth, setHmonth] = useState<string | null>(null); // null = 전체 기간(월별 그룹), 'YYYY-MM' = 그 달만
  const [team, setTeam] = useState('전체');
  const [busy, setBusy] = useState<string | null>(null);
  const now = new Date();
  const [cal, setCal] = useState({ y: now.getFullYear(), m: now.getMonth() + 1 });

  const canEdit = userInfo?.role === 'admin' || userInfo?.super_admin === true;

  // ─── 인증 ───
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session) { router.push('/login'); return; }
      const { data: userData, error } = await supabase.from('users').select('*').eq('id', session.user.id).single();
      if (error || !userData) { router.push('/login'); return; }
      if (!userData.company_id) { router.push('/'); return; }
      // 개인 계정은 연차/휴가 관리가 없다 → 작업 홈으로
      if (accountTypeOf(userData) === 'personal') { router.replace('/work'); return; }
      // 관리자 전용 화면 — 팀원은 본인 휴가 신청 화면으로
      if (!(userData.role === 'admin' || userData.super_admin === true)) { router.replace('/my-leave'); return; }
      setUserInfo({ uid: session.user.id, ...userData });
      await loadData(userData.company_id);
    });
    return () => subscription.unsubscribe();
  }, []);

  const loadData = async (companyId: string) => {
    try {
      // [42703 방지] users 테이블에 annual_leave 컬럼이 실제로 없어 이름으로 select 하면 조회가 통째로 실패한다(0명 기준)
      // → select('*') 로 받고 화면에서 annual_leave ?? 15 로 기본값 처리 (/members 와 동일).
      const [mRes, tRes, lRes] = await Promise.all([
        supabase.from('users').select('*').eq('company_id', companyId).or('super_admin.is.null,super_admin.eq.false'),
        supabase.from('teams').select('name').eq('company_id', companyId).order('name'),
        supabase.from('leave_requests').select('*').eq('company_id', companyId).order('created_at', { ascending: false }),
      ]);
      if (mRes.error) console.error('[leave] 직원 목록 조회 실패', mRes.error);
      const list: Member[] = (mRes.data || []).map((d: any) => ({
        id: d.id, name: d.name || '', team: d.team || '', annual_leave: d.annual_leave ?? 15,
      }));
      setMembers(list);
      const tn = (tRes.data || []).map((t: any) => t.name).filter(Boolean);
      setTeams((tn.length ? tn : Array.from(new Set(list.map(m => m.team).filter(Boolean)))).filter((t: string) => !HIDDEN_TEAMS.includes(t)));
      setLeaves((lRes.data || []) as LeaveRequest[]);
    } catch (e) { console.error(e); } finally { setLoading(false); }
  };

  // ─── 승인/거절 (기존 로직 + 신청자 푸시 알림) ─
  async function handleLeaveStatus(leave: LeaveRequest, status: 'approved' | 'rejected') {
    const leaveId = leave.id;
    setBusy(leaveId);
    try {
      const { error } = await supabase.from('leave_requests').update({ status }).eq('id', leaveId);
      if (error) throw error;
      setLeaves(prev => prev.map(l => l.id === leaveId ? { ...l, status } : l));
      // 승인/거절 알림 — 신청자 본인(관리자 본인이면 제외). 실패해도 상태 저장은 그대로 완료.
      void notifyStatusChange({
        recipientIds: [leave.user_id],
        title: status === 'approved' ? '[휴가] 승인됨' : '[휴가] 거절됨',
        body: `${leave.type} ${fmtRange(leave)}`,
        url: '/my-leave',
        tag: `leave-${leave.id}`,
        currentUserId: userInfo?.uid,
      });
    } catch (e) { console.error(e); toast.error('처리 실패: ' + e); } finally { setBusy(null); }
  }
  // ─── 삭제 (기존 로직) ───
  async function handleDeleteLeave(leaveId: string) {
    if (!(await confirm({
      title: '휴가 신청을 삭제할까요?',
      body: '삭제한 휴가 신청은 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    try {
      const { error } = await supabase.from('leave_requests').delete().eq('id', leaveId);
      if (error) throw error;
      setLeaves(prev => prev.filter(l => l.id !== leaveId));
    } catch (e) { console.error(e); }
  }

  // ─── 파생 데이터 ───
  const memberById = useMemo(() => Object.fromEntries(members.map(m => [m.id, m])), [members]);
  const teamOf = (l: LeaveRequest) => memberById[l.user_id]?.team || '';
  const teamColor = (t: string) => (t ? TEAM_COLORS[Math.max(0, teams.indexOf(t)) % TEAM_COLORS.length] : '#94A3B8');
  const inTeam = (t: string) => team === '전체' || t === team;
  const year = now.getFullYear();
  const today = todayStr();
  const todayLabel = `${now.getMonth() + 1}월 ${now.getDate()}일(${WEEK[now.getDay()]})`;

  const tl = leaves.filter(l => inTeam(teamOf(l)));
  const pending = tl.filter(l => l.status === 'pending').sort((a, b) => a.start_date.localeCompare(b.start_date));
  const approved = tl.filter(l => l.status === 'approved');
  const onToday = approved.filter(l => covers(l, today));
  const upcoming = approved.filter(l => l.start_date > today).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const in7 = (() => { const d = new Date(); d.setDate(d.getDate() + 7); return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()); })();
  const weekCount = upcoming.filter(l => l.start_date <= in7).length;
  // ─── 처리 내역: 상태 필터 → 검색(이름·사유·종류·팀) → 월별(전체 기간 / 특정 달) ───
  const historyAll = tl.filter(l => l.status !== 'pending');
  const histByStatus = historyAll.filter(l => hist === 'all' || l.status === hist);
  const hqTrim = hq.trim();
  const hqLow = hqTrim.toLowerCase();
  const histMatched = histByStatus.filter(l => !hqLow || [l.user_name, l.reason, l.type, teamOf(l)].some(v => (v || '').toLowerCase().includes(hqLow)));
  // 월 이동 범위: 현재 팀 필터에 처리 내역이 있는 달(최신 → 과거)
  const monthKeys = Array.from(new Set(historyAll.map(monthOf).filter(k => /^\d{4}-\d{2}$/.test(k)))).sort().reverse();
  const latestYm = monthKeys[0] || `${year}-${pad(now.getMonth() + 1)}`;
  const histInMonth = hmonth ? histMatched.filter(l => monthOf(l) === hmonth) : histMatched;
  const histSorted = [...histInMonth].sort((a, b) => monthOf(b).localeCompare(monthOf(a)) || (b.start_date || '').localeCompare(a.start_date || '') || (b.created_at || '').localeCompare(a.created_at || ''));
  const histShown = histSorted.slice(0, HIST_LIMIT);
  const histGroups: { key: string; rows: LeaveRequest[] }[] = [];
  for (const l of histShown) {
    const k = monthOf(l);
    const g = histGroups[histGroups.length - 1];
    if (g && g.key === k) g.rows.push(l); else histGroups.push({ key: k, rows: [l] });
  }
  const monthCount = (k: string) => histMatched.filter(l => monthOf(l) === k).length;
  const scopeText = [
    hqLow ? `‘${hqTrim}’ 검색` : null,
    hmonth ? ymLabel(hmonth) : (monthKeys.length > 1 ? `전체 기간 ${monthKeys.length}개월` : '전체 기간'),
    hist === 'approved' ? '승인' : hist === 'rejected' ? '거절' : null,
  ].filter(Boolean).join(' · ');
  const stepHMonth = (delta: number) => {
    if (!hmonth) return;
    const k = shiftYm(hmonth, delta);
    if (monthKeys.length && (k > monthKeys[0] || k < monthKeys[monthKeys.length - 1])) return;
    setHmonth(k);
  };

  const balances = useMemo(() => members.filter(m => inTeam(m.team) && !HIDDEN_TEAMS.includes(m.team)).map(m => {
    const mine = leaves.filter(l => l.user_id === m.id && l.status === 'approved' && (l.start_date || '').startsWith(String(year)));
    const used = round1(mine.filter(l => isLeaveDeductType(l.type)).reduce((a, l) => a + calcOf(l).deductedDays, 0));
    const other = mine.filter(l => !isLeaveDeductType(l.type)).reduce((a, l) => a + calcOf(l).totalDays, 0);
    const pend = leaves.filter(l => l.user_id === m.id && l.status === 'pending').length;
    return { ...m, used, other, left: round1(m.annual_leave - used), pend };
  }).sort((a, b) => a.left - b.left), [members, leaves, team, year, teams]); // eslint-disable-line react-hooks/exhaustive-deps
  const avgUse = balances.length ? Math.round(balances.reduce((a, b) => a + (b.annual_leave ? Math.min(1, b.used / b.annual_leave) : 0), 0) / balances.length * 100) : 0;
  const lowCnt = balances.filter(b => b.left <= 3).length;

  // 달력
  const calDays = useMemo(() => {
    const first = new Date(cal.y, cal.m - 1, 1);
    const lead = first.getDay();
    const last = new Date(cal.y, cal.m, 0).getDate();
    const total = lead + last <= 35 ? 35 : 42;
    const cells: { d: number; ds: string; dow: number; out: boolean; hol: KoreanHoliday | null; isToday: boolean; list: LeaveRequest[] }[] = [];
    for (let i = 0; i < total; i++) {
      const dt = new Date(cal.y, cal.m - 1, 1 - lead + i);
      const ds = ymd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
      const out = dt.getFullYear() !== cal.y || dt.getMonth() !== cal.m - 1;
      cells.push({
        d: dt.getDate(), ds, dow: dt.getDay(), out, hol: holidayOf(ds), isToday: ds === today,
        list: out ? [] : tl.filter(l => l.status !== 'rejected' && covers(l, ds)),
      });
    }
    return cells;
  }, [cal, tl, today]);
  const moveCal = (n: number) => setCal(c => { const d = new Date(c.y, c.m - 1 + n, 1); return { y: d.getFullYear(), m: d.getMonth() + 1 }; });

  if (loading) return (
    <div className="lv" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748B' }}>
      로딩 중...<TabBar active="leave" />
    </div>
  );

  // ─── 승인 대기 카드 ───
  const pendingCard = (l: LeaveRequest) => {
    const t = teamOf(l);
    const m = memberById[l.user_id];
    const bal = balances.find(b => b.id === l.user_id);
    const r = calcOf(l);
    const wcodes = r.warnings.map(w => w.code);
    const halfWk = wcodes.includes('HALF_DAY_ON_WEEKEND');
    const halfHol = wcodes.includes('HALF_DAY_ON_HOLIDAY');
    const warnCard = halfWk || halfHol;
    const overlap = approved.filter(o => o.user_id !== l.user_id && teamOf(o) === t && o.start_date <= endOf(l) && endOf(o) >= l.start_date);

    const afterBal = bal ? round1(bal.left - r.deductedDays) : 0;

    // 제외 배지
    const pills: React.ReactNode[] = [];
    if (!r.countsLeave) {
      pills.push(<span key="calc" className="lv-pill calc">연차 미차감</span>);
      pills.push(<span key="sel" className="lv-pill wk">기간 {r.totalDays}일</span>);
      for (const h of r.excludedHolidays) {
        pills.push(<span key={`h-${h.date}`} className="lv-pill hol">{holidayShortName(h.date)}({Number(h.date.slice(5, 7))}/{Number(h.date.slice(8, 10))}) 제외</span>);
      }
      for (const ds of r.excludedWeekends) {
        pills.push(<span key={`w-${ds}`} className="lv-pill wk">{weekdayName(ds)}({Number(ds.slice(5, 7))}/{Number(ds.slice(8, 10))}) 제외</span>);
      }
    } else if (l.type === '반차' && !warnCard) {
      pills.push(<span key="calc" className="lv-pill calc">반차 0.5일</span>);
      pills.push(<span key="ok" className="lv-pill ok">평일</span>);
    } else {
      pills.push(<span key="calc" className="lv-pill calc">실제 차감 {num(r.deductedDays)}일</span>);
      if (l.type === '연차') pills.push(<span key="sel" className="lv-pill wk">선택 {r.totalDays}일</span>);
      for (const h of r.excludedHolidays) {
        pills.push(<span key={`h-${h.date}`} className="lv-pill hol">{holidayShortName(h.date)}({Number(h.date.slice(5, 7))}/{Number(h.date.slice(8, 10))}) 제외</span>);
      }
      for (const ds of r.excludedWeekends) {
        pills.push(<span key={`w-${ds}`} className="lv-pill wk">{weekdayName(ds)}({Number(ds.slice(5, 7))}/{Number(ds.slice(8, 10))}) 제외</span>);
      }
      if (!r.excludedHolidays.length && !r.excludedWeekends.length && l.type !== '반차') {
        pills.push(<span key="ok" className="lv-pill ok">주말·공휴일 없음 — {r.workingDays}일 모두 차감</span>);
      }
    }

    return (
      <div key={l.id} className={`lv-pc${warnCard ? ' warnc' : ''}`} data-leave-id={l.id}>
        <div className="lv-pctop">
          <div className="lv-av">{l.user_name?.[0] || '?'}</div>
          <div className="lv-pcmain">
            <div className="lv-nm"><b>{l.user_name}</b><span className={`lv-chip lt-${l.type}`}>{l.type}</span></div>
            <div className="lv-team">{t ? <><i style={{ background: teamColor(t) }} />{t}</> : <span>팀 미지정</span>}</div>
          </div>
          <div className="lv-pcright">
            <div className="lv-range">{fmtRange(l)}</div>
            <div className="lv-days">{r.countsLeave ? <>실제 차감 <b>{num(r.deductedDays)}일</b></> : <b>연차 미차감</b>}</div>
          </div>
        </div>
        <div className="lv-pillline">{pills}</div>
        {halfWk && (
          <div className="lv-warn">
            <span>⚠</span>
            <div>주말({weekdayName(l.start_date)})에 반차 — 차감 0일<small>기존 계산은 0.5일 차감 · 주말·공휴일에는 반차를 쓸 수 없어요. 평일 날짜로 조정을 요청하세요.</small></div>
          </div>
        )}
        {halfHol && (
          <div className="lv-warn">
            <span>⚠</span>
            <div>{holidayOf(l.start_date)?.name}은(는) 공휴일 — 반차 불가 (차감 0일)<small>기존 계산은 0.5일 차감 · 평일 날짜로 조정을 요청하세요.</small></div>
          </div>
        )}
        {l.reason && <div className="lv-reason">{l.reason}</div>}
        {overlap.length > 0 && (
          <div className="lv-msg amber">같은 팀 {overlap.map(o => o.user_name).join(', ')} 님과 기간이 겹쳐요</div>
        )}
        {bal && (r.countsLeave ? (
          <div className="lv-sub">승인 후 잔여 {num(bal.left)}일 → <b style={{ color: '#1F3245' }}>{num(afterBal)}일</b>{afterBal < 0 && <> · <span style={{ color: RED, fontWeight: 800 }}>잔여 부족</span></>}</div>
        ) : (
          <div className="lv-sub">연차 미차감 · 잔여 {num(bal.left)}일</div>
        ))}
        {canEdit && (
          <div className="lv-acts">
            <button type="button" className="lv-act-no" disabled={busy === l.id} onClick={() => handleLeaveStatus(l, 'rejected')}>거절</button>
            <button type="button" className="lv-act-yes" disabled={busy === l.id} onClick={() => handleLeaveStatus(l, 'approved')}>
              {busy === l.id ? '처리 중...' : '승인'}
            </button>
          </div>
        )}
        {!m && <div className="lv-sub">※ 직원 목록에 없는 신청자</div>}
      </div>
    );
  };

  // ─── 처리 내역 행 ───
  const histRow = (l: LeaveRequest) => {
    const r = calcOf(l);
    const ex = excludedLabel(r);
    const st = l.status === 'approved' ? 'approved' : 'rejected';
    const daysNode = l.type === '반차'
      ? <>반차 <b>{num(r.deductedDays)}일</b></>
      : r.countsLeave
        ? <>실제 차감 <b>{num(r.deductedDays)}일</b></>
        : <>기간 <b>{r.totalDays}일</b> · 연차 미차감</>;
    return (
      <div key={l.id} className="lv-hist">
        <div className="lv-av sm">{l.user_name?.[0] || '?'}</div>
        <div className="lv-hmain">
          <div className="lv-htop"><b>{l.user_name}</b><span className={`lv-chip lt-${l.type}`}>{l.type}</span></div>
          <div className="lv-hsub2">
            {fmtRange(l)} · {daysNode}{ex && <> · <span className="ex">{ex} 제외</span></>}{l.reason && <> · {l.reason}</>}
          </div>
        </div>
        <span className={`lv-st ${st}`}>{st === 'approved' ? '승인' : '거절'}</span>
        {canEdit && (
          <button type="button" className="lv-del" onClick={() => handleDeleteLeave(l.id)} title="삭제">삭제</button>
        )}
      </div>
    );
  };

  const segBtn = (k: Hist, label: string) => (
    <button type="button" className={hist === k ? 'on' : ''} onClick={() => setHist(k)}>{label}</button>
  );

  const viewBtn = (k: View, label: string, cnt?: number) => (
    <button type="button" role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>
      {label}{cnt != null && cnt > 0 && <span className="cnt">{cnt}</span>}
    </button>
  );

  // 달력 옆: 이번 달 공휴일 + 다음 달 공휴일
  const monthHols = holidaysInYear(cal.y).filter(h => Number(h.date.slice(5, 7)) === cal.m);
  const nextCal = cal.m === 12 ? { y: cal.y + 1, m: 1 } : { y: cal.y, m: cal.m + 1 };
  const nextHols = holidaysInYear(nextCal.y).filter(h => Number(h.date.slice(5, 7)) === nextCal.m);

  return (
    <div className="lv" data-view={view}>
      {/* 헤더 */}
      <header className="lv-head">
        {/* 헤더 안쪽도 본문(.lv-main)과 같은 max-width: 1400px 정렬 컨테이너 — 넓은 PC에서 [신청|달력|연차 현황] 탭이 히어로 오른쪽 위에 붙는다 */}
        <div className="lv-headin">
          <div className="lv-htitle"><div className="eb">팀 관리</div><h1 className="lv-h1row"><PageTitleLogo size={26} /><span>연차/휴가</span></h1></div>
          <div className="lv-teams" role="tablist" aria-label="팀 필터">
            {['전체', ...teams].map(t => {
              const on = t === team;
              return (
                <button key={t} type="button" role="tab" aria-selected={on} className={`lv-tchip${on ? ' on' : ''}`} onClick={() => setTeam(t)}>
                  {t !== '전체' && <i style={{ background: teamColor(t) }} />}{t}
                </button>
              );
            })}
          </div>
          <div className="lv-seg" role="tablist" aria-label="보기 전환">
            {viewBtn('requests', '신청', pending.length)}
            {viewBtn('calendar', '달력')}
            {viewBtn('balance', '연차 현황')}
          </div>
        </div>
      </header>

      <main className="lv-main">
        {/* 히어로 — 슬레이트 네이비 */}
        <section className="lv-hero sn-hero">
          <div className="lv-hl">
            <div className="lv-hk">{year}년 연차 운영 현황 · {todayLabel} 기준</div>
            <div className="lv-hrow"><span className="lv-hbig">{avgUse}%</span><span className="lv-hlab">평균 연차 사용률</span></div>
            <div className="lv-hbar"><i style={{ width: `${avgUse}%` }} /></div>
            <div className="lv-hsub">
              <span className="lbl">{balances.length}명 기준 · 잔여 3일 이하 {lowCnt}명</span>
              <span className="sn-hchip">✓ 주말·법정공휴일 자동 제외</span>
              <span className="sn-hchip">반차 0.5일</span>
            </div>
          </div>
          <div className="lv-htiles">
            <div className={`sn-htile${pending.length ? ' warn' : ''}`}>
              <span>승인 대기</span><b>{pending.length}<small>건</small></b>
              <em>{pending.length ? `가장 빠른 휴가 ${pending[0].start_date.slice(5).replace('-', '.')}` : '처리할 신청 없음'}</em>
            </div>
            <div className="sn-htile">
              <span>오늘 휴가 중</span><b>{onToday.length}<small>명</small></b>
              <em>{onToday.length ? onToday.map(l => l.user_name).join(', ') : '전원 근무'}</em>
            </div>
            <div className="sn-htile">
              <span>7일 내 휴가</span><b>{weekCount}<small>건</small></b>
              <em>{upcoming[0] ? `다음: ${upcoming[0].user_name} ${upcoming[0].start_date.slice(5).replace('-', '.')}` : '예정 없음'}</em>
            </div>
          </div>
        </section>

        {/* ─── 신청 ─── */}
        {view === 'requests' && (
          <div className="lv-grid">
            <section className="lv-card">
              <div className="lv-chead"><h3>승인 대기</h3><span className="sub">{pending.length}건 · 휴가 시작일 순</span></div>
              {pending.length ? (
                <div className="lv-plist">{pending.map(pendingCard)}</div>
              ) : (
                <div className="lv-empty">승인을 기다리는 신청이 없어요</div>
              )}
            </section>

            <section className="lv-card" aria-label="처리 내역">
              <div className="lv-chead">
                <h3>처리 내역</h3>
                <div className="right">
                  <div className="lv-seg" role="tablist" aria-label="처리 내역 필터">
                    {segBtn('all', '전체')}{segBtn('approved', '승인')}{segBtn('rejected', '거절')}
                  </div>
                </div>
              </div>

              {/* 검색 + 월별 보기 — 슬레이트 네이비 톤 */}
              <div className="lv-hfilter">
                <div className="lv-search">
                  <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="5.6" stroke="currentColor" strokeWidth="1.8" /><path d="M13.4 13.4L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                  <input
                    type="text" inputMode="search" enterKeyHint="search" autoComplete="off"
                    value={hq} onChange={e => setHq(e.target.value)}
                    placeholder="이름 · 사유 · 종류 검색" aria-label="처리 내역 검색"
                  />
                  {hq && <button type="button" className="lv-sclear" aria-label="검색어 지우기" onClick={() => setHq('')}>×</button>}
                </div>
                <div className="lv-mctl">
                  <div className="lv-mseg" role="group" aria-label="월별 보기 전환">
                    <button type="button" className={hmonth === null ? 'on' : ''} aria-pressed={hmonth === null} onClick={() => setHmonth(null)}>전체</button>
                    <button type="button" className={hmonth !== null ? 'on' : ''} aria-pressed={hmonth !== null} onClick={() => { if (!hmonth) setHmonth(latestYm); }}>월별</button>
                  </div>
                  {hmonth !== null && (
                    <div className="lv-mstep" role="group" aria-label="월 이동">
                      <button type="button" className="lv-marrow" aria-label="이전 달" disabled={hmonth <= (monthKeys[monthKeys.length - 1] || hmonth)} onClick={() => stepHMonth(-1)}>‹</button>
                      <span className="lv-mlab" aria-live="polite">{ymLabel(hmonth)}<span className="cnt">{monthCount(hmonth)}건</span></span>
                      <button type="button" className="lv-marrow" aria-label="다음 달" disabled={hmonth >= (monthKeys[0] || hmonth)} onClick={() => stepHMonth(1)}>›</button>
                    </div>
                  )}
                </div>
              </div>
              <div className="lv-hscope" aria-live="polite">
                <span className="txt">{scopeText} · <b>{histInMonth.length}건</b></span>
                {(hq || hmonth) && (
                  <button type="button" className="lv-hreset" onClick={() => { setHq(''); setHmonth(null); }}>초기화</button>
                )}
              </div>

              {histByStatus.length === 0 ? (
                <div className="lv-empty">처리된 신청이 없어요</div>
              ) : histShown.length === 0 ? (
                <div className="lv-empty">
                  <div>
                    {hqTrim
                      ? <>{hmonth ? `${ymLabel(hmonth)}에서 ` : ''}‘{hqTrim}’ 검색 결과가 없어요</>
                      : <>{hmonth ? `${ymLabel(hmonth)}에 처리된 내역이 없어요` : '처리된 내역이 없어요'}</>}
                  </div>
                  <div className="lv-emptyhint">
                    {hqTrim && hmonth ? '다른 달로 이동하거나 검색어를 바꿔 보세요' : hqTrim ? '이름·사유·종류·팀으로 다시 검색해 보세요' : '이전 달·다음 달로 이동하거나 전체로 돌려 보세요'}
                  </div>
                </div>
              ) : histGroups.map((g) => (
                <div key={g.key} className="lv-hgroup" data-month={g.key}>
                  <div className="lv-hmhead"><span className="m">{ymLabel(g.key)}</span><span className="c">{monthCount(g.key)}건</span></div>
                  {g.rows.map(histRow)}
                </div>
              ))}
              {histSorted.length > HIST_LIMIT && (
                <div className="lv-hmore">최근 {HIST_LIMIT}건만 표시 중 · 전체 {histSorted.length}건 — 월별 보기에서 달마다 모아 볼 수 있어요</div>
              )}
            </section>
          </div>
        )}

        {/* ─── 달력 ─── */}
        {view === 'calendar' && (
          <div className="lv-calwrap">
            <section className="lv-card">
              <div className="lv-calhead">
                <button type="button" className="lv-navbtn" aria-label="이전 달" onClick={() => moveCal(-1)}>‹</button>
                <div className="lv-month">{cal.y}년 {cal.m}월</div>
                <button type="button" className="lv-navbtn" aria-label="다음 달" onClick={() => moveCal(1)}>›</button>
                <button type="button" className="lv-todaytxt" onClick={() => setCal({ y: now.getFullYear(), m: now.getMonth() + 1 })}>오늘</button>
                <span className="lv-legend">
                  <span><i style={{ background: '#FEE2E2' }} />공휴일</span>
                  <span><i style={{ background: '#F1F5F9', border: '1px solid #E2E8F0' }} />주말</span>
                </span>
              </div>
              {/* 종류별 색 범례 — /my-leave 와 같은 6색 매핑 + 승인(실선)/대기(점선) */}
              <div className="lv-tlegend" aria-label="휴가 종류 색상">
                <span className="ttl">종류</span>
                {['연차', '반차', '휴가', '병가', '경조사', '기타'].map(t => (
                  <span key={t} className="it"><i className={`dot lt-${t}`} />{t}</span>
                ))}
                <span className="sep" />
                <span className="it"><i className="st-ap" />승인</span>
                <span className="it"><i className="st-pd" />대기</span>
              </div>
              <div className="lv-cal">
                {WEEK.map((w, i) => (
                  <div key={w} className={`lv-wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}`}>{w}</div>
                ))}
                {calDays.map((c) => {
                  const cls = ['lv-cell'];
                  if (c.dow === 0) cls.push('sun');
                  if (c.dow === 6) cls.push('sat');
                  if (c.dow === 0 || c.dow === 6) cls.push('wk');
                  if (c.hol) cls.push('hol');
                  if (c.isToday) cls.push('today');
                  if (c.out) cls.push('out');
                  const k = c.hol ? kindShort(c.hol) : '';
                  return (
                    <div key={c.ds} className={cls.join(' ')} data-d={c.ds}>
                      <div className="lv-cdtop">
                        <div className="lv-cd">{c.d}</div>
                        {c.hol && !c.out && (
                          <>
                            <span className="lv-holname">{holidayShortName(c.ds)}</span>
                            {k && <span className="lv-holkind">{k}</span>}
                          </>
                        )}
                      </div>
                      {c.list.slice(0, 3).map(l => (
                        <div key={l.id} className={`lv-ev lt-${l.type} ${l.status === 'pending' ? 'pd' : 'ap'}`} title={`${l.user_name} · ${l.type}${l.status === 'pending' ? ' (대기)' : ''}`}>
                          {l.user_name}{l.type === '반차' ? ' ½' : ''}
                        </div>
                      ))}
                      {c.list.length > 3 && <div style={{ fontSize: 10, color: '#94A3B8', paddingLeft: 3 }}>+{c.list.length - 3}명</div>}
                    </div>
                  );
                })}
              </div>
              <div className="lv-calnote"><b>주말·법정공휴일은 연차 차감에서 자동 제외</b> — 공휴일 셀에는 이름(성탄절 등)과 종류(대체·선거)를 표시합니다.</div>
            </section>

            <div className="lv-sidecards">
              {(monthHols.length > 0 || nextHols.length > 0) && (
                <section className="lv-card">
                  <div className="lv-holbox">
                    <div className="t">{cal.m}월 공휴일</div>
                    {monthHols.length === 0 ? (
                      <div className="lv-holrow" style={{ color: '#94A3B8' }}>이 달에는 공휴일이 없어요</div>
                    ) : monthHols.map(h => (
                      <div key={h.date} className="lv-holrow">
                        <span className="d">{Number(h.date.slice(8, 10))}일 ({weekdayName(h.date)})</span>{holidayShortName(h.date)}
                        <span className="k">{h.kind}</span>
                      </div>
                    ))}
                    {nextHols.length > 0 && (
                      <div className="lv-next">
                        <div className="t" style={{ marginBottom: 6 }}>{nextCal.y}년 {nextCal.m}월 공휴일</div>
                        {nextHols.map(h => (
                          <div key={h.date} className="lv-holrow">
                            <span className="d">{Number(h.date.slice(8, 10))}일 ({weekdayName(h.date)})</span>{holidayShortName(h.date)}
                            <span className="k">{h.kind}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}

              <section className="lv-card">
                <div className="lv-chead"><h3>다가오는 휴가</h3><span className="sub">{upcoming.length}건</span></div>
                {upcoming.length === 0 ? (
                  <div className="lv-empty">예정된 휴가가 없어요</div>
                ) : upcoming.slice(0, 12).map(l => {
                  const r = calcOf(l);
                  return (
                    <div key={l.id} className="lv-uprow">
                      <div className="lv-update"><em>{Number(l.start_date.slice(5, 7))}월</em><b>{Number(l.start_date.slice(8, 10))}</b></div>
                      <div className="lv-upmain">
                        <div className="nm">{l.user_name}<span className={`lv-chip lt-${l.type}`}>{l.type}</span></div>
                        <div className="lv-upsub">
                          {teamOf(l) || '팀 미지정'} · {l.type === '반차' ? <>반차 <b>0.5일</b></> : r.countsLeave ? <>실제 차감 <b>{num(r.deductedDays)}일</b></> : <>연차 미차감</>} · {fmtRange(l)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </section>
            </div>
          </div>
        )}

        {/* ─── 연차 현황 ─── */}
        {view === 'balance' && (
          <>
            <div className="lv-note">
              {year}년 승인된 연차·반차 기준 · 주말·법정공휴일 제외 · 반차 0.5일 · 잔여 적은 순 · 총 연차는 팀원 관리에서 수정
              <span className="lv-delta">재계산 반영 · 평균 사용률 {avgUse}%</span>
            </div>
            {balances.length === 0 ? <div className="lv-card"><div className="lv-empty">직원이 없어요</div></div> : (
              <div className="lv-bgrid">
                {balances.map(b => {
                  const usedP = b.annual_leave ? Math.min(100, (b.used / b.annual_leave) * 100) : 0;
                  const lc = b.left <= 0 ? 'zero' : b.left <= 3 ? 'low' : '';
                  return (
                    <div key={b.id} className="lv-bal">
                      <div className="lv-baltop">
                        <div className="lv-av">{b.name?.[0] || '?'}</div>
                        <div className="lv-balname">
                          <b>{b.name}</b>
                          <span className="lv-team"><i style={{ background: teamColor(b.team) }} />{b.team || '팀 미지정'}</span>
                        </div>
                        {b.pend > 0 && <span className="lv-pendchip">대기 {b.pend}</span>}
                      </div>
                      <div className="lv-bigrow">
                        <span className={`lv-leftn ${lc}`}>{num(b.left)}</span>
                        <span className="lv-of">/ {num(b.annual_leave)}일 남음</span>
                      </div>
                      <div className="lv-bbar"><i className={lc} style={{ width: `${usedP.toFixed(0)}%` }} /></div>
                      <div className="lv-bstats">
                        <span>사용 <b>{num(b.used)}일</b></span>
                        <span>기타 휴가 <b>{num(b.other)}일</b></span>
                        <span className="pc">{Math.round(usedP)}%</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      <TabBar active="leave" />
    </div>
  );
}
