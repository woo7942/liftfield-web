'use client';

/**
 * app/inspection/schedule/page.tsx — 점검 탭 안의 '일정(캘린더)'
 *
 * · 점검 화면(app/inspection/page.tsx) 상단의 서브탭(점검 | 일정)에서 '일정'을 누르면 옵니다.
 * · 데이터: schedule_events  (supabase/schedule_events.sql + work/ui-audit/inspection/migration_inspection_schedule.sql)
 * · 공휴일/국경일/기념일: components/inspection-calendar/holidays.ts
 * · 보고 있던 달(?y=&m=)은 뒤로가기 · 서브탭(점검)으로 돌아갈 때도 그대로 유지됩니다.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import ScheduleTab from '@/components/inspection-calendar/ScheduleTab';
import InspectionSubtabs from '@/components/inspection-calendar/InspectionSubtabs';
import PageHeader from '@/components/ui/PageHeader';
import { LF } from '@/lib/ui-tokens';
import { displaySiteName, rawSiteName } from '@/lib/site-name';

export default function InspectionSchedulePage() {
  const router = useRouter();
  // 점검 화면에서 보던 연/월(?y=2026&m=11)을 그대로 이어받음
  // ※ useSearchParams 는 빌드 시 Suspense 요구가 있어 window.location 으로 읽습니다.
  const [initYM] = useState(() => {
    if (typeof window === 'undefined') return { y: undefined as number | undefined, m: undefined as number | undefined };
    const q = new URLSearchParams(window.location.search);
    const y = Number(q.get('y') || 0), m = Number(q.get('m') || 0);
    return {
      y: y >= 2000 && y <= 2100 ? y : undefined,
      m: m >= 1 && m <= 12 ? m : undefined,
    };
  });
  const initYear = initYM.y;
  const initMonth = initYM.m;

  // 캘린더가 보고 있는 달 — 뒤로가기(점검) · 서브탭 링크에 그대로 넘긴다
  const [calYM] = useState(() => {
    const n = new Date();
    return { y: initYear || n.getFullYear(), m: initMonth || n.getMonth() + 1 };
  });
  const [curYM, setCurYM] = useState(calYM);

  const [userInfo, setUserInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [sites, setSites] = useState<any[]>([]);
  const [elevators, setElevators] = useState<any[]>([]);
  const [companyTeams, setCompanyTeams] = useState<string[]>([]);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); setLoading(false); return; }

      const { data: u, error } = await supabase
        .from('users')
        .select('name, company_id, company_display_name, role, super_admin, team')
        .eq('id', session.user.id)
        .single();
      if (error || !u) { router.push('/login'); setLoading(false); return; }

      const info = {
        uid: session.user.id,
        name: u.name || '',
        companyId: u.company_id || '',
        companyDisplayName: u.company_display_name || '',
        role: u.role || 'member',
        superAdmin: u.super_admin === true,
        team: u.team || '',
      };
      setUserInfo(info);

      // 현장 목록 (일정 등록 시 선택) — 팀원도 회사 전체 현장에서 고를 수 있다.
      //  (화면에 보이는 일정은 ScheduleTab 의 팀별 필터가 팀원=내 팀 기본으로 걸러 준다)
      const siteRows: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error: sErr } = await supabase
          .from('sites')
          .select('id, site_name, name, address, team')
          .eq('company_id', info.companyId)
          .order('id')
          .range(from, from + 999);
        if (sErr) break;
        siteRows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }

      // siteName = 표시명(site_name → name → 방어 문구) · name = 저장용 원본명(방어 문구 없음)
      const mappedSites = siteRows
        .map((s) => ({ id: s.id, siteName: displaySiteName(s), name: rawSiteName(s), address: s.address || '', teamName: s.team }));

      setSites(mappedSites);

      // 회사 팀 목록 (팀별 필터 칩) — 실패해도 현장·일정의 team 값으로 채운다
      try {
        const { data: teamData } = await supabase
          .from('teams')
          .select('name')
          .eq('company_id', info.companyId)
          .order('name');
        setCompanyTeams((teamData || []).map((t: any) => String(t.name || '')).filter(Boolean));
      } catch { setCompanyTeams([]); }

      // 호기 목록 (현장 선택 후 호기까지 지정할 때)
      const ids = mappedSites.map((s) => s.id);
      if (ids.length) {
        // ・150현장 chunk + .order('id') + .range(0~999) 1,000행 페이징 — Supabase Data API Max rows=1000 대응
        //   (1,000대 이후 호기가 일정 등록 호기 선택 목록에서 빠지지 않게 — 2027-01-01)
        const elevRows: any[] = [];
        const PAGE = 1000;
        for (let i = 0; i < ids.length; i += 150) {
          const chunk = ids.slice(i, i + 150);
          for (let from = 0; ; from += PAGE) {
            const { data, error } = await supabase
              .from('elevators')
              .select('id, hogi_no, elevator_no, dong, site_id')
              .in('site_id', chunk)
              .order('hogi_no')
              .order('id')
              .range(from, from + PAGE - 1);
            if (error) break;
            elevRows.push(...(data || []));
            if (!data || data.length < PAGE) break;
          }
        }
        setElevators(elevRows);
      }

      setLoading(false);
    })();
  }, [router]);

  return (
    <div className="lf-insp" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 상단 헤더 (통일 PageHeader) — 뒤로가기는 보고 있던 달의 점검 지도로 */}
      <PageHeader
        maxWidth={960}
        backHref={`/inspection?y=${curYM.y}&m=${curYM.m}`}
        backLabel="점검·일정"
        eyebrow={userInfo?.companyDisplayName || '점검 일정'}
        title="점검 일정"
      />

      {/* 점검 | 일정 서브탭 (보고 있던 달 유지) */}
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '14px 16px 0' }}>
        <InspectionSubtabs active="schedule" year={curYM.y} month={curYM.m} />
      </div>

      <div style={{ maxWidth: 960, margin: '0 auto', padding: '0 16px' }}>
        {loading ? (
          <div style={{ padding: 60, textAlign: 'center', color: LF.faint, fontSize: 13 }}>로딩 중...</div>
        ) : (
          <>
            {/* A안 바로가기 배너 — 검사 일정은 「검사·일정」 탭(/inspect?tab=schedule)으로 이동 (배너 어디를 눌러도 이동) */}
            <button
              type="button"
              className="lf-xbanner"
              data-exam-link="/inspect?tab=schedule"
              aria-label="검사 일정은 검사·일정 탭에서 보세요 — 검사 일정 보기"
              onClick={() => router.push('/inspect?tab=schedule')}
            >
              <span className="bic" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 9.8h17M8 3.2v3.6M16 3.2v3.6" /></svg>
              </span>
              <span className="btx">
                검사 일정은 「검사·일정」 탭에서 보세요
                <small>점검 일정에는 자체점검·공사·기타만 표시됩니다. 검사 일정은 「검사·일정 › 검사 일정」에서 봅니다.</small>
              </span>
              <span className="blink">검사 일정 보기 →</span>
            </button>
            <ScheduleTab
              userInfo={userInfo}
              elevators={elevators}
              sites={sites}
              companyTeams={companyTeams}
              initYear={initYear}
              initMonth={initMonth}
              showKindFilter
              onCalChange={(y, m) => {
                setCurYM((p) => (p.y === y && p.m === m ? p : { y, m }));
              }}
            />
          </>
        )}
      </div>

      <TabBar active="inspection" />
    </div>
  );
}
