'use client';

/**
 * app/leave/page.tsx — 「근무·휴가」 관리자 화면 (2027-01-02 통합 메뉴 · 보스 승인 시안)
 *
 * - 보스 승인 시안: work/ui-audit/duty-menu-mockup/ (추천안 — 메뉴 수 변화 0)
 * - 기존 관리자 `연차/휴가` 자리(사이드바 팀 관리 · 모바일 전체메뉴) 그대로 → 메뉴 이름 `근무·휴가`
 * - 화면 안 탭 2개: `연차·휴가` | `근무표·숙직표`
 *     · 연차·휴가    = 기존 /leave 화면 그대로 (components/leave/LeaveAdminView) — KPI 히어로·신청/달력/연차 현황
 *     · 근무표·숙직표 = 기존 /duty/admin 화면 그대로 (components/duty/DutyAdminView) — KPI 5 · 월간 달력
 * - 헤더(팀 관리 / 근무·휴가 · 팀 칩 · [신청|달력|연차 현황])와 탭 스트립(mg-dbar)은 이 셸이 그리고,
 *   탭 안 내용만 각 뷰 컴포넌트가 그린다 (보기·팀 필터 상태는 셸이 들고 props 로 전달)
 * - 숙직표 데이터가 없는 회사: 근무표·숙직표 탭에 빈 화면 안내 + [근무표 만들기] 버튼 (연차·휴가는 그대로)
 * - `?tab=duty` 로 근무표·숙직표 탭 딥링크 · `?tab=duty&sub=requests` 로 교대 요청 딥링크
 * - 관리자 전용 — 팀원은 /my-leave, 개인 계정은 /work 로 (기존과 동일)
 */

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { accountTypeOf } from '@/lib/account';
import LeaveAdminView, { leaveTeamColor, type LeaveView } from '@/components/leave/LeaveAdminView';
import DutyAdminView from '@/components/duty/DutyAdminView';
import { MgCalendar, MgMoon } from '@/components/duty/mergeIcons';

type MainTab = 'leave' | 'duty';
type DutyInfo = { filled: number; ym: string; todayNames: string; todayLabel: string };

const pad2 = (n: number) => String(n).padStart(2, '0');

export default function LeavePage() {
  return (
    <Suspense fallback={<div className="lv" />}>
      <LeaveInner />
    </Suspense>
  );
}

function LeaveInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam: MainTab = searchParams.get('tab') === 'duty' ? 'duty' : 'leave';
  const [tab, setTab] = useState<MainTab>(tabParam);
  const [view, setView] = useState<LeaveView>('requests');
  const [team, setTeam] = useState('전체');
  const [teams, setTeams] = useState<string[]>([]);
  const [pending, setPending] = useState(0);
  const [dutyInfo, setDutyInfo] = useState<DutyInfo | null>(null);
  const [cid, setCid] = useState<string | null>(null);

  // PC(≥768px)는 달력 보기를 기본으로 — 기존 /leave 와 동일 (모바일은 신청 목록 먼저)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches) setView('calendar');
  }, []);

  // 주소의 ?tab=duty 와 탭 상태 동기화 (첫 진입 딥링크 + 같은 화면 안에서 router.push 로 쿼리가 바뀌는 경우)
  useEffect(() => {
    setTab(tabParam);
  }, [tabParam]);

  // 인증 + 관리자 가드 (기존 /leave 와 동일한 규칙)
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
      setCid(String(userData.company_id));
    });
    return () => subscription.unsubscribe();
  }, [router]);

  // 탭 배지 초기값 — 이번 달 근무표 칸 수 · 승인 대기 건수 (뷰가 로드되면 뷰가 보내 주는 값으로 대체)
  useEffect(() => {
    if (!cid) return;
    let alive = true;
    (async () => {
      const d = new Date();
      const ym = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      try {
        const [lRes, dRes] = await Promise.all([
          supabase.from('leave_requests').select('id').eq('company_id', cid).eq('status', 'pending'),
          supabase.from('duty_roster_entries').select('id').eq('company_id', cid)
            .gte('work_date', `${ym}-01`).lte('work_date', `${ym}-${pad2(last)}`),
        ]);
        if (!alive) return;
        if (!lRes.error) setPending((prev) => (prev === 0 ? (lRes.data || []).length : prev));
        if (!dRes.error) {
          const filled = (dRes.data || []).length;
          setDutyInfo((prev) => prev ?? { filled, ym, todayNames: '', todayLabel: '' });
        }
      } catch { /* 배지 초기값 — 실패해도 화면은 그대로 */ }
    })();
    return () => { alive = false; };
  }, [cid]);

  const switchTab = useCallback((t: MainTab) => {
    setTab(t);
    try {
      const url = new URL(window.location.href);
      if (t === 'leave') { url.searchParams.delete('tab'); url.searchParams.delete('sub'); }
      else { url.searchParams.set('tab', t); url.searchParams.delete('sub'); }
      const qs = url.searchParams.toString();
      window.history.replaceState(null, '', url.pathname + (qs ? `?${qs}` : ''));
    } catch { /* noop */ }
  }, []);

  const onLeaveInfo = useCallback((info: { pending: number; teams: string[] }) => {
    setPending(info.pending);
    setTeams(info.teams);
  }, []);
  const onDutyInfo = useCallback((info: DutyInfo) => {
    setDutyInfo(info);
  }, []);

  const changeView = (v: LeaveView) => setView(v);

  const dutyBadge = dutyInfo && dutyInfo.filled > 0
    ? `${Number(dutyInfo.ym.slice(5, 7))}월 ${dutyInfo.filled}칸`
    : null;
  const dutyHint = dutyInfo && dutyInfo.todayNames && dutyInfo.todayLabel
    ? <>오늘 숙직 <b>{dutyInfo.todayNames}</b> ({dutyInfo.todayLabel})</>
    : <>오늘·내일 숙직자와 내 근무를 한 화면에서</>;

  return (
    <div className="lv" data-view={view} data-tab={tab}>
      {/* 헤더 — 팀 관리 / 근무·휴가 (+ 연차·휴가 탭일 때만 팀 칩 · 보기 전환) */}
      <header className="lv-head">
        <div className="lv-headin">
          <div className="lv-htitle">
            <div className="eb">팀 관리</div>
            <h1 className="lv-h1row"><PageTitleLogo size={26} /><span>근무·휴가</span></h1>
          </div>
          {tab === 'leave' && (
            <>
              <div className="lv-teams" role="tablist" aria-label="팀 필터">
                {['전체', ...teams].map((t) => {
                  const on = t === team;
                  return (
                    <button key={t} type="button" role="tab" aria-selected={on} className={`lv-tchip${on ? ' on' : ''}`} onClick={() => setTeam(t)}>
                      {t !== '전체' && <i style={{ background: leaveTeamColor(t, teams) }} />}{t}
                    </button>
                  );
                })}
              </div>
              <div className="lv-seg" role="tablist" aria-label="보기 전환">
                <button type="button" role="tab" aria-selected={view === 'requests'} className={view === 'requests' ? 'on' : ''} onClick={() => changeView('requests')}>
                  신청{pending > 0 && <span className="cnt">{pending}</span>}
                </button>
                <button type="button" role="tab" aria-selected={view === 'calendar'} className={view === 'calendar' ? 'on' : ''} onClick={() => changeView('calendar')}>달력</button>
                <button type="button" role="tab" aria-selected={view === 'balance'} className={view === 'balance' ? 'on' : ''} onClick={() => changeView('balance')}>연차 현황</button>
              </div>
            </>
          )}
        </div>
      </header>

      {/* 탭 스트립 — 연차·휴가 | 근무표·숙직표 */}
      <div className="mg-dbar">
        <div className="mg-dbarin">
          <div className="mg-tabs" role="tablist" aria-label="근무·휴가 보기">
            <button
              type="button" role="tab" className="mg-tab" data-tab="leave" data-testid="mg-tab-leave"
              aria-selected={tab === 'leave'} onClick={() => switchTab('leave')}
            >
              <MgCalendar size={16} />연차·휴가
              {pending > 0 && <span className="mg-cnt">승인 대기 {pending}</span>}
            </button>
            <button
              type="button" role="tab" className="mg-tab" data-tab="duty" data-testid="mg-tab-duty"
              aria-selected={tab === 'duty'} onClick={() => switchTab('duty')}
            >
              <MgMoon size={16} />근무표·숙직표
              {dutyBadge && <span className="mg-cnt">{dutyBadge}</span>}
            </button>
          </div>
          <span className="mg-dhint" data-testid="mg-dhint">{tab === 'duty' ? dutyHint : <>휴가 신청·연차 현황은 <b>연차·휴가</b> 탭 그대로</>}</span>
        </div>
      </div>

      {tab === 'leave' ? (
        <main className="lv-main">
          <LeaveAdminView view={view} onView={changeView} team={team} onTeam={setTeam} onInfo={onLeaveInfo} />
        </main>
      ) : (
        <main className="lv-main lv-main-duty">
          <DutyAdminView embedded onInfo={onDutyInfo} />
        </main>
      )}

      <TabBar active="leave" />
    </div>
  );
}
