'use client';

/**
 * app/my-leave/page.tsx — 「근무·휴가」 팀원 화면 (2027-01-02 통합 메뉴)
 *
 * - 보스 승인 시안: work/ui-audit/duty-menu-mockup/ (추천안 — 메뉴 수 변화 0)
 * - 기존 `휴가신청` 자리 그대로 → 메뉴 이름 `근무·휴가`
 * - 화면 안 탭 2개: `내 휴가` | `숙직표`
 *     · 내 휴가 = 기존 /my-leave 화면 그대로 (components/leave/MyLeaveView)
 *     · 숙직표  = 기존 /duty(근무표) 화면 그대로 (components/duty/DutyMemberView)
 *       └ 안에 기존 내 근무 / 전체 근무표 / 교대 요청 sub-tab 유지
 * - 숙직표 데이터가 없는 회사: 숙직표 탭에 빈 화면 안내만 (휴가·연차는 그대로)
 * - `?tab=duty` 로 숙직표 탭 딥링크 · 탭 전환 시 URL 만 replaceState (뒤로가기 스택 안 쌓음)
 */

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import MyLeaveView from '@/components/leave/MyLeaveView';
import DutyMemberView from '@/components/duty/DutyMemberView';
import { MgCalendar, MgMoon } from '@/components/duty/mergeIcons';

type MainTab = 'leave' | 'duty';

export default function MyLeavePage() {
  return (
    <Suspense fallback={<div className="lm" />}>
      <MyLeaveInner />
    </Suspense>
  );
}

function MyLeaveInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam: MainTab = searchParams.get('tab') === 'duty' ? 'duty' : 'leave';
  const [tab, setTab] = useState<MainTab>(tabParam);
  const [who, setWho] = useState<{ name: string; team: string } | null>(null);
  const [dutyHasData, setDutyHasData] = useState(false);
  const [todayLabel, setTodayLabel] = useState('');
  const [cid, setCid] = useState<string | null>(null);

  // 주소의 ?tab=duty 와 탭 상태 동기화
  useEffect(() => {
    setTab(tabParam);
  }, [tabParam]);

  // 오늘 날짜(탭 배지 '오늘 M/D') · 헤더 이름/팀
  useEffect(() => {
    const d = new Date();
    setTodayLabel(`${d.getMonth() + 1}/${d.getDate()}`);
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user) return;
        const { data: u } = await supabase.from('users').select('name, team, company_id').eq('id', session.user.id).single();
        if (u) {
          setWho({ name: (u as any).name || '', team: (u as any).team || '' });
          if ((u as any).company_id) setCid(String((u as any).company_id));
        }
      } catch { /* 표시용 — 실패해도 화면은 그대로 */ }
    })();
  }, []);

  // 탭 배지('오늘 M/D')용 — 숙직표 데이터가 있는 회사인지 (숙직표 탭을 열기 전에도 보이도록 가벼운 확인)
  //  · 규칙은 DutyMemberView 와 같다: 이번 달 근무표 칸이 있거나 설정 행이 있으면 데이터 있음
  useEffect(() => {
    if (!cid) return;
    let alive = true;
    (async () => {
      const d = new Date();
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      try {
        const [eRes, sRes] = await Promise.all([
          supabase.from('duty_roster_entries').select('id').eq('company_id', cid)
            .gte('work_date', `${ym}-01`).lte('work_date', `${ym}-${String(last).padStart(2, '0')}`).limit(1),
          supabase.from('duty_roster_settings').select('company_id').eq('company_id', cid).maybeSingle(),
        ]);
        if (!alive) return;
        if (!eRes.error || !sRes.error) setDutyHasData((prev) => prev || (eRes.data || []).length > 0 || !!sRes.data);
      } catch { /* 배지용 — 실패해도 화면은 그대로 */ }
    })();
    return () => { alive = false; };
  }, [cid]);

  const switchTab = useCallback((t: MainTab) => {
    setTab(t);
    try {
      const url = new URL(window.location.href);
      if (t === 'leave') url.searchParams.delete('tab');
      else url.searchParams.set('tab', t);
      const qs = url.searchParams.toString();
      window.history.replaceState(null, '', url.pathname + (qs ? `?${qs}` : ''));
    } catch { /* noop */ }
  }, []);

  return (
    <div className="lm">
      <header className="lm-head">
        <div className="lm-headin">
          <div style={{ minWidth: 0 }}>
            <div className="lm-eyebrow">{who?.name || ''}{who?.team ? ` · ${who.team}` : ''}</div>
            <div className="lm-h1row">
              <PageTitleLogo size={26} />
              <div className="lm-h1">근무·휴가</div>
            </div>
          </div>
        </div>
      </header>

      <main className="lm-main">
        <div className="mg-tabs" role="tablist" aria-label="근무·휴가 보기">
          <button
            type="button" role="tab" className="mg-tab" data-tab="leave" data-testid="mg-tab-leave"
            aria-selected={tab === 'leave'}
            onClick={() => switchTab('leave')}
          >
            <MgCalendar size={16} />내 휴가
          </button>
          <button
            type="button" role="tab" className="mg-tab" data-tab="duty" data-testid="mg-tab-duty"
            aria-selected={tab === 'duty'}
            onClick={() => switchTab('duty')}
          >
            <MgMoon size={16} />숙직표
            {dutyHasData && todayLabel && <span className="mg-cnt">오늘 {todayLabel}</span>}
          </button>
        </div>

        {tab === 'leave'
          ? <MyLeaveView />
          : <DutyMemberView embedded onHasData={setDutyHasData} />}
      </main>

      <TabBar active="myleave" />
    </div>
  );
}
