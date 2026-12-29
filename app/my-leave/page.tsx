'use client';

/**
 * app/my-leave/page.tsx — 팀원 휴가 신청 (슬레이트 네이비 리뉴얼 · 달력 클릭 신청)
 *
 * - 저장: leave_requests (관리자 /leave 화면과 같은 테이블)
 *   컬럼: company_id, user_id, user_name, type, start_date, end_date, reason, status
 *   (days 컬럼 없음 — 일수는 항상 start_date / end_date / type 으로 계산)
 * - 잔여 연차: users.annual_leave − 올해 승인된 연차·반차 (calcLeaveDays 기준)
 * - 법정공휴일(2025~2028)·주말 자동 제외: lib/korean-holidays.ts 공용 헬퍼
 * - 대기 중인 신청만 본인이 취소(삭제) 가능
 * - /leave · components/admin/AdminPendingWidget 과 같은 calcLeaveDays() 하나만 써서
 *   화면마다 숫자가 어긋나지 않게 한다.
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import {
  calcLeaveDays,
  excludedLabel,
  holidayOf,
  holidayShortName,
  isLeaveDeductType,
  weekdayName,
  type KoreanHoliday,
} from '@/lib/korean-holidays';

interface LeaveRequest {
  id: string; user_id: string; user_name: string; type: string;
  start_date: string; end_date: string; reason: string;
  status: 'pending' | 'approved' | 'rejected'; created_at?: string;
}

const TYPES: { key: string; sub?: string }[] = [
  { key: '연차' },
  { key: '반차', sub: '0.5' },
  { key: '휴가' },
  { key: '병가' },
  { key: '경조사' },
  { key: '기타' },
];
const STATUS_LABEL: Record<string, string> = { pending: '승인 대기', approved: '승인', rejected: '거절' };
/** 달력 셀 안에 넣는 짧은 라벨 (좁은 셀에서도 넘치지 않게) */
const LEAVE_SHORT: Record<string, string> = { 연차: '연차', 반차: '반차', 휴가: '휴가', 병가: '병가', 경조사: '경조', 기타: '기타' };
/** 같은 날 여러 건이면 승인 → 대기 → 거절 순으로 하나만 표시 */
const STATUS_ORDER: Record<string, number> = { approved: 0, pending: 1, rejected: 2 };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const todayStr = () => { const d = new Date(); return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
const endOf = (l: { start_date: string; end_date: string }) => l.end_date || l.start_date;
/** 9.5 → '9.5', 3 → '3' */
const num = (x: number) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10));
const md = (ds: string) => `${Number(ds.slice(5, 7))}.${Number(ds.slice(8, 10))}`;
const fmtDate = (ds: string) => `${md(ds)} (${weekdayName(ds)})`;
const fmtRange = (s: string, e: string) => (s === e ? fmtDate(s) : `${fmtDate(s)} ~ ${fmtDate(e)}`);

type CalCell = { ds: string; d: number; dow: number; out: boolean; holiday: KoreanHoliday | null; isToday: boolean };

export default function MyLeavePage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [me, setMe] = useState<{ uid: string; name: string; companyId: string; team: string; annual: number } | null>(null);
  const [list, setList] = useState<LeaveRequest[]>([]);            // 내 신청 내역
  const [companyLeaves, setCompanyLeaves] = useState<LeaveRequest[]>([]); // 회사 전체 휴가(공유용)
  const [teamOf, setTeamOf] = useState<Record<string, string>>({});      // user_id → 팀
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');

  // ─── 달력 클릭 신청 폼 ───
  const [type, setType] = useState<string>('연차');
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');

  const now = new Date();
  const [cal, setCal] = useState({ y: now.getFullYear(), m: now.getMonth() + 1 });
  // 오른쪽 내역(예정·대기 / 지난 내역) 범위 — 기본 'month'(달력 월 연동), 'all' 은 전체 기간
  const [scope, setScope] = useState<'month' | 'all'>('month');

  // ─── 인증 ───
  // 다른 페이지(members 등)와 같은 방식: onAuthStateChange 로 세션 복원을 기다린 뒤 판단
  useEffect(() => {
    let done = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (done) return;
      if (!session) {
        if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') router.push('/login');
        return;
      }
      done = true;
      // select('*') — 특정 컬럼이 없어도 에러 나지 않게
      const { data: u, error } = await supabase.from('users').select('*').eq('id', session.user.id).single();
      if (error || !u) {
        console.error('[my-leave] users 조회 실패', error);
        setLoadErr('내 정보를 불러오지 못했어요: ' + (error?.message || '사용자 없음'));
        setLoading(false);
        return;
      }
      if (!u.company_id) { router.push('/'); return; }
      const info = { uid: session.user.id, name: u.name || '', companyId: u.company_id, team: u.team || '', annual: u.annual_leave ?? 15 };
      setMe(info);
      await load(info.uid, info.companyId);
    });
    return () => subscription.unsubscribe();
  }, [router]);

  const load = async (uid: string, cid: string) => {
    // 회사 전체 휴가를 한 번에 조회한다 (RLS leave_requests_auth: 같은 company_id 행은 팀원 모두 SELECT 가능 —
    // 2026-12-28 실DB pg_policies 확인). 내 신청 내역은 그중 user_id 가 내 것만 따로 골라 쓴다.
    const [lRes, uRes] = await Promise.all([
      supabase.from('leave_requests').select('*')
        .eq('company_id', cid)
        .order('start_date', { ascending: true }),
      supabase.from('users').select('id, name, team').eq('company_id', cid),
    ]);
    if (lRes.error) { console.error('[my-leave] leave_requests 조회 실패', lRes.error); setLoadErr('휴가 내역을 불러오지 못했어요: ' + lRes.error.message); }
    if (uRes.error) { console.warn('[my-leave] 직원 목록 조회 실패(팀 표시 생략):', uRes.error); }
    const all = ((lRes.data || []) as LeaveRequest[]).slice().sort((a, b) => a.start_date.localeCompare(b.start_date));
    setCompanyLeaves(all);
    setList(all.filter(l => l.user_id === uid).reverse());
    const roster: Record<string, string> = {};
    for (const u of (uRes.data || []) as any[]) roster[u.id] = u.team || '';
    setTeamOf(roster);
    setLoading(false);
  };

  // ─── 계산 (모두 calcLeaveDays 기준) ───
  const year = new Date().getFullYear();
  const today = todayStr();
  const usedYear = useMemo(() => Math.round(list
    .filter(l => l.status === 'approved' && isLeaveDeductType(l.type) && (l.start_date || '').startsWith(String(year)))
    .reduce((a, l) => a + calcLeaveDays(l.type, l.start_date, endOf(l)).deductedDays, 0) * 10) / 10, [list, year]);
  const pendingDays = useMemo(() => Math.round(list
    .filter(l => l.status === 'pending' && isLeaveDeductType(l.type))
    .reduce((a, l) => a + calcLeaveDays(l.type, l.start_date, endOf(l)).deductedDays, 0) * 10) / 10, [list]);
  const annual = me?.annual ?? 15;
  const left = Math.round((annual - usedYear) * 10) / 10;
  const usedP = annual ? Math.min(100, (usedYear / annual) * 100) : 0;
  const pendP = annual ? Math.min(100 - usedP, (pendingDays / annual) * 100) : 0;

  const isHalf = type === '반차';
  const hasStart = !!start;
  const effEnd = end || start || '';
  const calc = hasStart && start ? calcLeaveDays(type, start, effEnd) : null;
  const wcodes = calc ? calc.warnings.map(w => w.code) : [];
  const halfBad = isHalf && (wcodes.includes('HALF_DAY_ON_HOLIDAY') || wcodes.includes('HALF_DAY_ON_WEEKEND'));
  const allExcluded = !!calc && wcodes.includes('ALL_EXCLUDED');
  const needEnd = hasStart && !isHalf && !end;
  const countsLeave = isLeaveDeductType(type);
  const reqDays = calc ? calc.deductedDays : 0;
  const afterLeft = Math.round((left - pendingDays - reqDays) * 10) / 10;
  const blocked = !hasStart || needEnd || halfBad || allExcluded;

  // ─── 달력 월 ↔ 오른쪽 내역 연동 ───
  const monthKey = `${cal.y}-${pad(cal.m)}`;
  const monthName = `${cal.y}년 ${cal.m}월`;
  const monthStart = `${monthKey}-01`;
  const monthEnd = ymd(cal.y, cal.m, new Date(cal.y, cal.m, 0).getDate());
  /** 휴가 기간(start~end)이 달력에 보이는 월과 하루라도 겹치면 해당 월 내역 */
  const overlapsCalMonth = (l: LeaveRequest) => l.start_date <= monthEnd && endOf(l) >= monthStart;
  const scoped = scope === 'month' ? list.filter(overlapsCalMonth) : list;
  const upcoming = scoped
    .filter(l => l.status !== 'rejected' && endOf(l) >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  const past = scoped
    .filter(l => !(l.status !== 'rejected' && endOf(l) >= today))
    .sort((a, b) => b.start_date.localeCompare(a.start_date));
  const scopeCountText = (n: number) => (scope === 'month' ? `${cal.m}월 내역 · ${n}건` : `전체 기간 · ${n}건`);

  // ─── 달력 셀 ───
  const calCells = useMemo<CalCell[]>(() => {
    const first = new Date(cal.y, cal.m - 1, 1);
    const lead = first.getDay();
    const lastDate = new Date(cal.y, cal.m, 0).getDate();
    const total = lead + lastDate <= 35 ? 35 : 42;
    const cells: CalCell[] = [];
    for (let i = 0; i < total; i++) {
      const dt = new Date(cal.y, cal.m - 1, 1 - lead + i);
      const ds = ymd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
      cells.push({
        ds, d: dt.getDate(), dow: dt.getDay(),
        out: dt.getFullYear() !== cal.y || dt.getMonth() !== cal.m - 1,
        holiday: holidayOf(ds), isToday: ds === today,
      });
    }
    return cells;
  }, [cal, today]);

  /** 달력 셀 날짜별 본인 휴가 (승인 → 대기 → 거절 우선) */
  const leaveByDay = useMemo(() => {
    const m = new Map<string, LeaveRequest>();
    for (const c of calCells) {
      const hits = list.filter(l => l.start_date <= c.ds && endOf(l) >= c.ds);
      if (!hits.length) continue;
      hits.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9));
      m.set(c.ds, hits[0]);
    }
    return m;
  }, [list, calCells]);

  /** 달력 셀 날짜별 동료 휴가 (거절 제외 · 승인 → 대기 순) */
  const colByDay = useMemo(() => {
    const m = new Map<string, LeaveRequest[]>();
    const myId = me?.uid;
    for (const c of calCells) {
      if (c.out) continue;
      const hits = companyLeaves.filter(l => l.user_id !== myId && l.status !== 'rejected' && l.start_date <= c.ds && endOf(l) >= c.ds);
      if (!hits.length) continue;
      hits.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.start_date.localeCompare(b.start_date) || a.user_name.localeCompare(b.user_name));
      m.set(c.ds, hits);
    }
    return m;
  }, [companyLeaves, calCells, me?.uid]);

  /** 오른쪽 직원 휴가 카드 — 달력에 보이는 달과 겹치는 회사 전체 휴가(거절 제외) */
  const monthTeamLeaves = useMemo(() => companyLeaves
    .filter(l => l.status !== 'rejected' && l.start_date <= monthEnd && endOf(l) >= monthStart)
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.user_name.localeCompare(b.user_name)),
    [companyLeaves, monthStart, monthEnd]);

  const moveCal = (n: number) => setCal(c => { const d = new Date(c.y, c.m - 1 + n, 1); return { y: d.getFullYear(), m: d.getMonth() + 1 }; });
  /** 오늘 클릭: 달력을 오늘 월로 되돌리고 오른쪽 내역도 '이달' 연동으로 복귀 */
  const goToday = () => { const d = new Date(); setCal({ y: d.getFullYear(), m: d.getMonth() + 1 }); setScope('month'); };

  /** 셀 탭: 시작일 → 종료일 순으로 기간 선택. 반차는 하루만. */
  function onDayClick(ds: string) {
    setErr(''); setNotice('');
    if (isHalf) { setStart(ds); setEnd(ds); return; }
    if (!start || (start && end)) { setStart(ds); setEnd(null); return; }
    if (ds < start) { setStart(ds); setEnd(null); return; }
    setEnd(ds);
  }
  function changeType(t: string) {
    setErr(''); setNotice('');
    setType(t);
    if (t === '반차' && start) setEnd(start);
  }

  // ─── 신청 ───
  async function submit() {
    if (!me || !start) return;
    setErr(''); setNotice('');
    const s = start;
    const e = end || start;
    if (e < s) { setErr('종료일이 시작일보다 빨라요'); return; }
    if (halfBad) { setErr('반차는 평일(월~금)에만 신청할 수 있어요'); return; }
    if (allExcluded) { setErr('선택한 기간에 차감되는 평일이 없어요'); return; }
    const overlap = list.find(l => l.status !== 'rejected' && l.start_date <= e && endOf(l) >= s);
    if (overlap) { setErr(`이미 ${fmtDate(overlap.start_date)} 신청 건과 기간이 겹쳐요`); return; }
    if (countsLeave && afterLeft < 0 && !(await confirm({
      title: '잔여 연차보다 많아요',
      body: `신청 후 잔여 연차가 ${afterLeft}일이 돼요. 그래도 신청할까요?`,
      confirmLabel: '신청',
    }))) return;

    setSaving(true);
    try {
      const fullReason = reason.trim();
      const { data, error } = await supabase.from('leave_requests').insert({
        company_id: me.companyId,
        user_id: me.uid,
        user_name: me.name,
        type,
        start_date: s,
        end_date: e,
        reason: fullReason,
        status: 'pending',
      }).select().single();
      if (error) throw error;
      setList(prev => [data as LeaveRequest, ...prev]);
      setNotice(`${fmtRange(s, e)} ${type} 신청을 보냈어요 — 관리자 승인을 기다려요`);
      setStart(null); setEnd(null); setReason('');
      setTimeout(() => {
        try { document.getElementById('lm-sum')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
      }, 50);
    } catch (e: any) {
      setErr('신청 실패: ' + (e?.message || e));
    } finally {
      setSaving(false);
    }
  }

  // ─── 취소 (대기 중만) ───
  async function cancel(l: LeaveRequest) {
    if (l.status !== 'pending') return;
    if (!(await confirm({
      title: '신청을 취소할까요?',
      body: `${fmtDate(l.start_date)} ${l.type} 신청을 취소할까요?`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const { error } = await supabase.from('leave_requests').delete().eq('id', l.id).eq('user_id', me!.uid);
    if (error) { toast.error('취소 실패: ' + error.message); return; }
    setList(prev => prev.filter(x => x.id !== l.id));
  }

  if (loading) return (
    <div className="lm" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748B' }}>
      로딩 중...<TabBar active="myleave" />
    </div>
  );

  // ─── 목록 행 ───
  const row = (l: LeaveRequest) => {
    const s = l.start_date; const e = endOf(l);
    const r = calcLeaveDays(l.type, s, e);
    const ex = excludedLabel(r);
    const nodes: React.ReactNode[] = [];
    if (l.status === 'rejected') {
      nodes.push(<Fragment key="d">{num(r.countsLeave ? r.deductedDays : r.totalDays)}일 · 거절됨</Fragment>);
    } else if (!r.countsLeave) {
      nodes.push(<Fragment key="d">기간 {r.totalDays}일 · 연차 미차감</Fragment>);
    } else if (l.type === '반차' && r.deductedDays === 0.5) {
      nodes.push(<Fragment key="d">반차 <b>0.5일</b></Fragment>);
    } else {
      nodes.push(<Fragment key="d">실제 차감 <b>{num(r.deductedDays)}일</b></Fragment>);
    }
    if (ex) nodes.push(<span key="ex" className="ex">{ex} 제외</span>);
    if (l.reason) nodes.push(<Fragment key="rs">{l.reason}</Fragment>);
    return (
      <div key={l.id} className="lm-row">
        <div className="lm-date"><em>{Number(s.slice(5, 7))}월</em><b>{Number(s.slice(8, 10))}</b></div>
        <div className="lm-rowmain">
          <div className="lm-rowtop">
            <span className={`lm-chip lt-${l.type}`}>{l.type}</span>
            <span className="lm-range">{fmtRange(s, e)}</span>
          </div>
          <div className="lm-sub">
            {nodes.map((n, i) => <Fragment key={i}>{i > 0 && ' · '}{n}</Fragment>)}
          </div>
        </div>
        <div className="lm-rowright">
          <span className={`lm-chip ${l.status}`}>{STATUS_LABEL[l.status] || l.status}</span>
          {l.status === 'pending' && (
            <button type="button" className="lm-cancel" onClick={() => cancel(l)}>취소</button>
          )}
        </div>
      </div>
    );
  };

  // ─── 요약 카드 ───
  const withBold = (text: string, part: string) => {
    const i = text.indexOf(part);
    if (i < 0) return <>{text}</>;
    return <>{text.slice(0, i)}<b>{part}</b>{text.slice(i + part.length)}</>;
  };

  const sumState = !calc ? 'empty' : needEnd ? 'start' : halfBad ? 'half-bad' : allExcluded ? 'all-excluded' : 'ready';

  const renderSummary = () => {
    // 0) 날짜 선택 전
    if (!calc || !start) {
      return (
        <>
          <div className="lm-sumtop">
            <span className="lm-sumrange">날짜를 선택해 주세요</span>
            <span className="lm-sumcount">{type}{isHalf ? ' 0.5일' : ''}</span>
          </div>
          <div className="lm-breaks"><span className="lm-brk wk">달력에서 날짜를 눌러 시작일을 골라 주세요</span></div>
          <div className="lm-sumsent">주말·법정공휴일은 자동으로 제외돼요. <b>연차</b>는 평일만 차감되고, <b>반차</b>는 평일 하루 0.5일이에요.</div>
          <div className="lm-sumrow">
            <div><div className="lm-sumlab">실제 차감</div><div className="lm-sumbig"><b>0</b><span>일</span></div></div>
            <div className="lm-sumleft"><span>승인 후 남은 연차</span><b>{num(left - pendingDays)}일</b></div>
          </div>
          {notice && <div className="lm-notice" role="status">✓ {notice}</div>}
          {err && <div className="lm-err" role="alert">{err}</div>}
          <button type="button" className="lm-btn off" disabled>날짜를 선택하세요</button>
        </>
      );
    }

    // 1) 시작일만 선택 (종료일 대기)
    if (needEnd) {
      const startIsExcluded = isWeekendOrHoliday(start);
      return (
        <>
          <div className="lm-sumtop">
            <span className="lm-sumrange">{fmtDate(start)} ~ …</span>
            <span className="lm-sumcount">시작일 선택됨</span>
          </div>
          <div className="lm-breaks">
            <span className="lm-brk wk">종료일을 누르면 기간이 완성돼요</span>
            {startIsExcluded && <span className={`lm-brk ${holidayOf(start) ? 'hol' : 'wk'}`}>{holidayOf(start)?.name || `${weekdayName(start)}요일`} · 차감 제외</span>}
          </div>
          <div className="lm-sumsent">시작일 <b>{fmtDate(start)}</b>을 골랐어요. 달력에서 <b>종료일</b>을 눌러 주세요.</div>
          <div className="lm-sumrow">
            <div><div className="lm-sumlab">실제 차감</div><div className="lm-sumbig"><b>{num(calc.deductedDays)}</b><span>일</span></div></div>
            <div className="lm-sumleft"><span>승인 후 남은 연차</span><b>{num(afterLeft)}일</b></div>
          </div>
          <button type="button" className="lm-btn off" disabled>종료일을 선택하세요</button>
        </>
      );
    }

    // 2) 반차 — 주말·공휴일 선택 불가
    if (halfBad) {
      const isHol = wcodes.includes('HALF_DAY_ON_HOLIDAY');
      const h = holidayOf(start);
      return (
        <>
          <div className="lm-sumtop">
            <span className="lm-sumrange">{isHol && h ? `${fmtDate(start)} · ${h.name}` : fmtDate(start)}</span>
            <span className="lm-sumcount">반차 0.5일</span>
          </div>
          <div className="lm-breaks">
            {isHol && h
              ? <span className="lm-brk hol">{h.name} · 공휴일 {md(start)}</span>
              : <span className="lm-brk wk">주말 · {weekdayName(start)} {md(start)}</span>}
          </div>
          <div className="lm-warnbox">
            <span className="ic">⚠</span>
            <div>
              {isHol && h
                ? <><b>{h.name}</b>은(는) 공휴일이라 반차를 쓸 수 없어요</>
                : <><b>{weekdayName(start)}요일</b>은 주말이라 반차를 쓸 수 없어요</>}
              <small>{isHol ? '다른 평일을 선택하세요. 공휴일은 연차 차감에서도 자동 제외됩니다.' : '반차는 평일(월~금)에만 신청할 수 있어요. 평일을 선택하세요.'}</small>
            </div>
          </div>
          <div className="lm-sumrow">
            <div><div className="lm-sumlab">실제 차감</div><div className="lm-sumbig" style={{ color: '#92400E' }}><b>0</b><span>일</span></div></div>
            <div className="lm-sumleft"><span>승인 후 남은 연차 (변동 없음)</span><b>{num(left - pendingDays)}일</b></div>
          </div>
          <button type="button" className="lm-btn off" disabled>평일을 선택해 주세요</button>
        </>
      );
    }

    // 3) 기간 선택 완료 (차감 0일 ALL_EXCLUDED 포함)
    const exW = calc.excludedWeekends;
    const exH = calc.excludedHolidays;
    const brks: React.ReactNode[] = [];
    if (isHalf) {
      brks.push(<span key="half" className="lm-brk wk">반차 0.5일 · 평일</span>);
    } else {
      exH.forEach((h) => brks.push(
        <span key={`h-${h.date}`} className="lm-brk hol">{holidayShortName(h.date)} {md(h.date)} 제외</span>
      ));
      if (exW.length) {
        const wds = exW.map(x => `${weekdayName(x)} ${md(x)}`).join(' · ');
        brks.push(<span key="wk" className="lm-brk wk">주말 {exW.length}일 제외 · {wds}</span>);
      }
      if (!brks.length) brks.push(<span key="none" className="lm-brk wk">주말·공휴일 없음 — 평일만</span>);
    }
    const sent: React.ReactNode = isHalf
      ? <>반차 <b>0.5일</b> — 선택한 <b>{fmtDate(start)}</b> 평일 1일</>
      : withBold(calc.summary, `실제 차감 ${num(calc.deductedDays)}일`);
    const noData = wcodes.includes('NO_HOLIDAY_DATA');
    return (
      <>
        <div className="lm-sumtop">
          <span className="lm-sumrange">{fmtRange(start, effEnd)}</span>
          <span className="lm-sumcount">선택 {calc.totalDays}일</span>
        </div>
        <div className="lm-breaks">{brks}</div>
        {allExcluded && (
          <div className="lm-warnbox">
            <span className="ic">⚠</span>
            <div>선택한 기간에 <b>차감되는 평일이 없어요</b><small>주말·공휴일만 골랐습니다. 날짜를 다시 선택해 주세요.</small></div>
          </div>
        )}
        {!allExcluded && noData && (
          <div className="lm-warnbox">
            <span className="ic">⚠</span>
            <div>{calc.warnings.find(w => w.code === 'NO_HOLIDAY_DATA')?.message}</div>
          </div>
        )}
        <div className="lm-sumsent">{sent}</div>
        <div className="lm-sumrow">
          <div><div className="lm-sumlab">실제 차감</div><div className="lm-sumbig"><b>{num(calc.deductedDays)}</b><span>일</span></div></div>
          <div className="lm-sumleft">
            <span>승인 후 남은 연차</span>
            <b style={{ color: countsLeave && afterLeft < 0 ? '#DC2626' : undefined }}>{num(afterLeft)}일</b>
          </div>
        </div>
        {notice && <div className="lm-notice" role="status">✓ {notice}</div>}
        {err && <div className="lm-err" role="alert">{err}</div>}
        <button type="button" className={`lm-btn${allExcluded ? ' off' : ''}`} disabled={blocked || saving} onClick={submit}>
          {saving ? '신청 중...' : allExcluded ? '날짜를 다시 선택하세요' : '휴가 신청하기'}
        </button>
      </>
    );
  };

  return (
    <div className="lm">
      <header className="lm-head">
        <div className="lm-headin">
          <div style={{ minWidth: 0 }}>
            <div className="lm-eyebrow">{me?.name || ''}{me?.team ? ` · ${me.team}` : ''}</div>
            <div className="lm-h1row">
              <PageTitleLogo size={26} />
              <div className="lm-h1">휴가 신청</div>
            </div>
          </div>
        </div>
      </header>

      {loadErr && (
        <div style={{ maxWidth: 712, margin: '12px auto 0', padding: '0 16px' }}>
          <div style={{ padding: '12px 14px', borderRadius: 12, background: '#FDECEC', color: '#DC2626', fontSize: 13, fontWeight: 600 }}>{loadErr}</div>
        </div>
      )}

      <main className="lm-main">
        {/* 히어로 — 슬레이트 네이비 */}
        <section className="lm-hero sn-hero">
          <div className="lm-hmain">
            <div className="lm-hk">{year}년 남은 연차 <span className="sn-hchip" style={{ marginLeft: 'auto' }}>주말·공휴일 자동 제외</span></div>
            <div className="lm-hbig"><b>{num(left)}</b><span>/ {num(annual)}일</span></div>
            <div className="lm-hbar"><i className="u" style={{ width: `${usedP.toFixed(1)}%` }} /><i className="p" style={{ width: `${pendP.toFixed(1)}%` }} /></div>
            <div className="lm-hleg">
              <span><i className="du" />사용 {num(usedYear)}일</span>
              <span><i className="dp" />승인 대기 {num(pendingDays)}일</span>
              <span><i className="dt" />총 {num(annual)}일</span>
            </div>
          </div>
          <div className="lm-htiles">
            <div className="sn-htile"><span>사용</span><b>{num(usedYear)}<small>일</small></b></div>
            <div className="sn-htile"><span>대기</span><b>{num(pendingDays)}<small>일</small></b></div>
            <div className="sn-htile"><span>총 연차</span><b>{num(annual)}<small>일</small></b></div>
          </div>
        </section>

        {/* 달력 클릭 신청 */}
        <section className="lm-card lm-cal" aria-label="휴가 달력">
          <div className="lm-calhead">
            <button type="button" className="lm-nav" aria-label="이전 달" onClick={() => moveCal(-1)}>‹</button>
            <div className="lm-month">{cal.y}년 {cal.m}월</div>
            <button type="button" className="lm-nav" aria-label="다음 달" onClick={() => moveCal(1)}>›</button>
            <button type="button" className="lm-todaybtn" onClick={goToday}>오늘</button>
            <span className="lm-calnote"><i />법정공휴일</span>
          </div>

          <div className="lm-types" role="tablist" aria-label="휴가 종류">
            {TYPES.map(t => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={type === t.key}
                className={`lm-type lt-${t.key}${type === t.key ? ' on' : ''}`}
                onClick={() => changeType(t.key)}
              >
                <i />{t.key}{t.sub && <small>{t.sub}</small>}
              </button>
            ))}
          </div>

          <div className="lm-hint">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" />
            </svg>
            날짜를 두 번 누르면 기간이 선택돼요 — <b>시작일 → 종료일</b>
          </div>

          <div className="lm-grid" role="grid" aria-label={`${cal.y}년 ${cal.m}월`}>
            {WEEK.map((w, i) => (
              <div key={w} className={`lm-wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}`}>{w}</div>
            ))}
            {calCells.map((c) => {
              const cls = ['lm-cell'];
              const isWk = c.dow === 0 || c.dow === 6;
              if (c.dow === 0) cls.push('sun');
              if (c.dow === 6) cls.push('sat');
              if (isWk) cls.push('wk');
              if (c.holiday) cls.push('hol');
              if (c.out) cls.push('out');
              if (c.isToday) cls.push('today');

              const rangeEnd = end || start;
              const inRange = hasStart && !!start && !!rangeEnd && start <= c.ds && c.ds <= rangeEnd;
              const nonWork = !!c.holiday || isWk;
              let excluded = false;
              let bad = false;
              if (inRange) {
                if (isHalf) {
                  if (nonWork) bad = true;
                  else cls.push('sel', 'start', 'end');
                } else if (nonWork) {
                  excluded = true;
                  cls.push('excl');
                } else {
                  cls.push('sel');
                  if (c.ds === start) cls.push('start');
                  if (c.ds === end) cls.push('end');
                }
              }
              if (bad) cls.push('bad');

              const inner: React.ReactNode[] = [<div key="dn" className="lm-dn">{c.d}</div>];
              const hlName = c.holiday ? holidayShortName(c.ds) : '';
              if (inRange && !excluded && !bad && !isHalf && end && end !== start) {
                inner.push(<div key="ol" className="lm-ol">차감</div>);
              } else if (inRange && needEnd && c.ds === start) {
                inner.push(<div key="ol" className="lm-ol">시작</div>);
              } else if (inRange && bad) {
                if (hlName) inner.push(<div key="hl" className="lm-hl">{hlName}</div>);
                inner.push(<div key="badc" className="lm-badc">불가</div>);
              } else if (inRange && excluded) {
                if (hlName) inner.push(<div key="hl" className="lm-hl">{hlName}</div>);
                inner.push(<div key="exb" className="lm-exb">제외</div>);
              } else if (c.isToday && !c.out) {
                inner.push(<div key="ol" className="lm-ol">오늘</div>);
              } else if (hlName) {
                inner.push(<div key="hl" className="lm-hl">{hlName}</div>);
              }

              // 본인 기존 휴가 표시 — 기간 선택 라벨과 함께 셀 하단에 작은 칩(종류 색 + 승인/대기/거절)
              const lv = c.out ? null : leaveByDay.get(c.ds) || null;
              if (lv) {
                cls.push('has-lv');
                inner.push(
                  <span key="lv" className={`lm-lv lt-${lv.type} ${lv.status}`} aria-hidden="true">
                    {lv.status === 'rejected' && <i className="lm-lvd" />}
                    {LEAVE_SHORT[lv.type] || lv.type}
                  </span>
                );
              }
              // 동료 휴가 — 이름 칩 하나(+여러 명이면 +N). 거절 건은 띄지 않는다.
              const cols = c.out ? [] : (colByDay.get(c.ds) || []);
              if (cols.length) {
                cls.push('has-co');
                inner.push(
                  <span key={`co-${cols[0].id}`} className={`lm-lv co lt-${cols[0].type} ${cols[0].status}`} title={`${cols[0].user_name} ${cols[0].type} · ${STATUS_LABEL[cols[0].status] || cols[0].status}`} aria-hidden="true">
                    {cols[0].user_name}
                  </span>
                );
                if (cols.length > 1) inner.push(<span key="cm" className="lm-cmore" aria-hidden="true">+{cols.length - 1}</span>);
              }

              const colText = cols.length
                ? `, 동료 ${cols.map(o => `${o.user_name} ${o.type} ${STATUS_LABEL[o.status] || o.status}`).join(', ')}`
                : '';
              const aria = `${c.d}일${c.holiday ? ` ${c.holiday.name}` : ''}${lv ? `, ${STATUS_LABEL[lv.status] || lv.status} ${lv.type}` : ''}${colText}${inRange ? ' 선택됨' : ''}`;
              return (
                <button
                  key={c.ds}
                  type="button"
                  className={cls.join(' ')}
                  data-d={c.ds}
                  data-lv={lv ? lv.status : undefined}
                  data-col={cols.length ? cols.map(o => `${o.user_name}:${o.status}`).join(',') : undefined}
                  aria-label={aria}
                  aria-pressed={inRange}
                  onClick={() => onDayClick(c.ds)}
                >
                  {inner}
                </button>
              );
            })}
          </div>

          <div className="lm-legend lm-legend-type" aria-label="휴가 종류 색상">
            <span className="lm-lgt">종류</span>
            {TYPES.map(t => (
              <span key={t.key}><i className={`lg-dot lt-${t.key}`} />{t.key}</span>
            ))}
          </div>
          <div className="lm-legend lm-legend-state">
            <span><i className="lg-mine" />내 휴가</span>
            <span><i className="lg-co" />동료</span>
            <span><i className="lg-ap" />승인 실선</span>
            <span><i className="lg-pd" />대기 점선</span>
            <span><i className="lg-rj" />거절</span>
            <span><i className="lg-pick" />차감일</span>
            <span><i className="lg-ex" />주말·공휴일 제외</span>
            <span><i className="lg-hol" />빨간 날 = 법정공휴일(대체·선거 포함)</span>
          </div>

          <div className="lm-reason">
            <label className="lm-lbl" htmlFor="lm-reason-input">사유 <span style={{ fontWeight: 500, color: '#94A3B8' }}>(선택)</span></label>
            <input id="lm-reason-input" className="lm-input" placeholder="예: 개인 사정, 병원 진료"
              value={reason} onChange={e => setReason(e.target.value)} />
          </div>
        </section>

        <div className="lm-side">
          <section className="lm-sum" id="lm-sum" aria-label="실시간 차감 요약" data-state={sumState} data-deducted={calc ? calc.deductedDays : 0} data-total={calc ? calc.totalDays : 0}>
            {hasStart && !saving && (
              <button type="button" className="lm-clear" aria-label="선택한 날짜 지우기" onClick={() => { setStart(null); setEnd(null); setErr(''); setNotice(''); }}>지우기</button>
            )}
            {renderSummary()}
          </section>

          {/* 직원 전체 휴가 — 달력 월과 연동. 사유(reason)는 내 것만 표시하고 동료 것은 이름·팀·종류·기간·상태만 공유 */}
          <section className="lm-card lm-listcard lm-teamcard" data-list="team" data-month={monthKey} data-count={monthTeamLeaves.length} aria-label="직원 휴가">
            <div className="lm-chead">
              <b>직원 휴가</b>
              <span className="lm-ccount">{monthName} · {monthTeamLeaves.length}건</span>
            </div>
            {monthTeamLeaves.length ? monthTeamLeaves.slice(0, 40).map((l) => {
              const mine = l.user_id === me?.uid;
              const tm = teamOf[l.user_id] || '';
              return (
                <div key={l.id} className={`lm-row lm-trow${mine ? ' me' : ''}`} data-user={l.user_name} data-status={l.status} data-type={l.type}>
                  <div className="lm-av">{l.user_name?.[0] || '?'}</div>
                  <div className="lm-rowmain">
                    <div className="lm-rowtop">
                      <span className="lm-tname">{l.user_name}</span>
                      {mine && <span className="lm-menow">나</span>}
                      <span className={`lm-chip lt-${l.type}`}>{l.type}</span>
                      <span className={`lm-chip ${l.status}`}>{STATUS_LABEL[l.status] || l.status}</span>
                    </div>
                    <div className="lm-sub">
                      {tm && <>{tm} · </>}{fmtRange(l.start_date, endOf(l))}
                    </div>
                  </div>
                </div>
              );
            }) : (
              <div className="lm-empty">{monthName}에는 직원 휴가가 없어요</div>
            )}
          </section>

          <section className="lm-card lm-listcard" data-list="upcoming" data-scope={scope} data-month={monthKey} data-count={upcoming.length}>
            <div className="lm-chead">
              <b>예정·대기</b>
              <span className="lm-ccount">{scopeCountText(upcoming.length)}</span>
              <div className="lm-scope" role="group" aria-label="예정·대기 기간 범위">
                <button type="button" className={scope === 'month' ? 'on' : ''} aria-pressed={scope === 'month'} onClick={() => setScope('month')}>이달</button>
                <button type="button" className={scope === 'all' ? 'on' : ''} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>전체</button>
              </div>
            </div>
            {upcoming.length ? upcoming.map(row) : (
              <div className="lm-empty">{scope === 'month' ? `${monthName}에 예정·대기 휴가가 없어요` : '예정된 휴가가 없어요'}</div>
            )}
          </section>

          {(past.length > 0 || scope === 'month') && (
            <section className="lm-card lm-listcard" data-list="past" data-scope={scope} data-month={monthKey} data-count={past.length}>
              <div className="lm-chead">
                <b>지난 내역</b>
                <span className="lm-ccount">{scopeCountText(past.length)}</span>
                <div className="lm-scope" role="group" aria-label="지난 내역 기간 범위">
                  <button type="button" className={scope === 'month' ? 'on' : ''} aria-pressed={scope === 'month'} onClick={() => setScope('month')}>이달</button>
                  <button type="button" className={scope === 'all' ? 'on' : ''} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>전체</button>
                </div>
              </div>
              {past.length ? past.slice(0, 30).map(row) : (
                <div className="lm-empty">{`${monthName}에 지난 휴가 내역이 없어요`}</div>
              )}
            </section>
          )}
        </div>
      </main>

      <TabBar active="myleave" />
    </div>
  );
}

function isWeekendOrHoliday(ds: string): boolean {
  const d = new Date(`${ds}T00:00:00Z`).getUTCDay();
  return d === 0 || d === 6 || !!holidayOf(ds);
}
