'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { apiFetch } from '@/lib/apiClient';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import HeaderButton, { HeaderIcon } from '@/components/ui/HeaderButton';
import SearchBar from '@/components/ui/SearchBar';
import { LF } from '@/lib/ui-tokens';
import { loadPendingDefects } from '@/lib/pendingDefects';
import { displaySiteName, rawSiteName } from '@/lib/site-name';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import { useBackClose } from '@/lib/useBackClose';
import ScheduleTab from '@/components/inspection-calendar/ScheduleTab';

// 사이트 현장 새로고침 — 최근 1시간 이내 갱신된 호기는 건너뛴다(정보센터 일일 API 한도 보호)
const FORCE_SKIP_RECENT_MS = 60 * 60 * 1000;
const INSPECT_QUOTA_NOTICE = '정보센터 일일 조회 한도 또는 분당 제한에 도달했습니다.';
// HTTP 429 · 분당 제한 문구 · 공공데이터 일일 한도 초과 에러 감지
const isQuotaOrRateError = (status: number, text: string) =>
  status === 429 || /요청이 너무 많아요|LIMITED_NUMBER_OF_SERVICE|SERVICE_REQUEST_LIMIT|한도\s*초과|일일\s*(조회\s*)?한도/i.test(String(text || ''));

const getTag = (xml: string, tag: string) =>
  xml.match(new RegExp(`<${tag}>(.*?)<\/${tag}>`))?.[1] || '';
const getItems = (xml: string) =>
  xml.match(/<item>[\s\S]*?<\/item>/g) || [];
const fmtYmd = (d: string) =>
  d ? (d.includes('-') ? d : `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`) : '';

// 'YYYYMMDD' / 'YYYY-MM-DD' / ISO 모두 Date로 (new Date('20250301')은 Invalid Date라 직접 파싱)
const parseYmd = (v: any): Date | null => {
  if (!v) return null;
  const s = String(v).trim();
  const m = s.replace(/[^0-9]/g, '').match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};
const ymdKey = (v: any) => String(v || '').replace(/[^0-9]/g, '').slice(0, 8);
// ISO/날짜값 → 'YYYY-MM-DD' (로컬 기준)
const ymdDash = (v: any): string => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// KST(Asia/Seoul = UTC+9) 기준 'YYYY-MM-DD' — UTC 자정 오차로 같은 날 두 번 조회되지 않게
const kstYmd = (v: any): string => {
  const t = typeof v === 'number' ? v : Date.parse(String(v ?? ''));
  if (!Number.isFinite(t)) return '';
  return new Date(t + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

// /api/inspect 응답 검증 — HTTP 오류(JSON error), 200 JSON 오류, 공공데이터 XML 오류코드를 걸러냄
const readApiError = (res: Response, text: string): string => {
  const trimmed = String(text || '').trim();
  if (!res.ok) {
    let msg = `서버 오류 (${res.status})`;
    try {
      const j = JSON.parse(trimmed);
      if (j?.error) msg = `서버 오류 (${res.status}): ${j.error}`;
    } catch {
      if (trimmed) msg = `서버 오류 (${res.status}): ${trimmed.slice(0, 120)}`;
    }
    return msg;
  }
  if (trimmed.startsWith('{')) {
    let msg = '서버 오류: 알 수 없는 JSON 응답';
    try {
      const j = JSON.parse(trimmed);
      if (j?.error) msg = `서버 오류: ${j.error}`;
    } catch (parseErr) {
      console.warn('JSON 오류 응답 파싱 실패', parseErr);
    }
    return msg;
  }
  const resultCode = getTag(trimmed, 'resultCode').trim();
  const portalMsg = getTag(trimmed, 'returnAuthMsg').trim() || getTag(trimmed, 'errMsg').trim();
  if ((resultCode && resultCode !== '00') || portalMsg) {
    return `공단 API 오류${resultCode ? ` (${resultCode})` : ''}${portalMsg ? `: ${portalMsg}` : ''}`;
  }
  return '';
};

// 다음 검사기한 계산: 국가 캐시(exam_date)는 갱신이 늦으므로
// 우리가 저장한 최신 검사이력(safety_inspections)과 비교해 더 최근 것을 기준으로 함.
// 최신 이력에 유효기간 종료일(applc_en_dt)이 있으면 그 날짜가 실제 기한.
const calcDueDate = (cacheExam: any, installDate: any, latest?: { de: string; en: string } | null): Date | null => {
  const cacheBase = parseYmd(cacheExam);
  const histBase = latest ? parseYmd(latest.de) : null;
  if (histBase && (!cacheBase || histBase.getTime() >= cacheBase.getTime())) {
    const en = parseYmd(latest!.en);
    if (en && en.getTime() > histBase.getTime()) return en;
    const n = new Date(histBase); n.setFullYear(n.getFullYear() + 1); return n;
  }
  const base = cacheBase || parseYmd(installDate);
  if (!base) return null;
  const n = new Date(base); n.setFullYear(n.getFullYear() + 1); return n;
};

type ItemCheck = { done: boolean; note: string; at?: string };

export default function InspectPage() {
  // useSearchParams(?filter=pending 딥링크) 는 Suspense 경계 안에서 읽는다.
  return (
    <Suspense fallback={<div style={{ background: C.bg, color: C.inkDim, minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>로딩 중...</div>}>
      <InspectPageInner />
    </Suspense>
  );
}

function InspectPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();
  // ?filter=pending(위젯 「검사 지적사항」 항목 링크) 또는 open → 「미처리」 필터 · done → 처리완료 · all → 전체
  const filterParam = searchParams.get('filter');
  const pendingDeepLink = filterParam === 'pending' || filterParam === 'open';
  const autoPendingRef = useRef(false);
  // 상단 2탭 알약 [현황·조건부 | 검사 일정] — 기본 현황·조건부 · ?tab=schedule 딥링크(점검 일정 배너에서 이동)
  const tabParam = searchParams.get('tab');
  const [mainTab, setMainTab] = useState<'status' | 'schedule'>(tabParam === 'schedule' ? 'schedule' : 'status');
  const initY = Number(searchParams.get('y') || 0);
  const initM = Number(searchParams.get('m') || 0);
  const schedInitYear = initY >= 2000 && initY <= 2100 ? initY : undefined;
  const schedInitMonth = initM >= 1 && initM <= 12 ? initM : undefined;
  // 검사 일정 탭용 지연 로드 데이터(팀 칩·호기 라벨) — 한 번만
  const schedLoadedRef = useRef(false);
  const [schedTeams, setSchedTeams] = useState<string[]>([]);
  const [schedElevators, setSchedElevators] = useState<any[]>([]);
  const [userInfo, setUserInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const [sites, setSites] = useState<any[]>([]);
  const [siteSearch, setSiteSearch] = useState('');
  const [selectedSite, setSelectedSite] = useState<any>(null);

  const [elevators, setElevators] = useState<any[]>([]);
  const [elevsLoading, setElevsLoading] = useState(false);

    const [selectedElev, setSelectedElev] = useState<any>(null);
  const [elevPickerOpen, setElevPickerOpen] = useState(false);
  const [apiLoading, setApiLoading] = useState(false);

  const [history, setHistory] = useState<any[]>([]);
  const [failList, setFailList] = useState<any[]>([]);
  const [apiError, setApiError] = useState('');
  const [memos, setMemos] = useState<{
    [key: string]: { memo: string; status: string; docId?: string };
  }>({});
  const [savingKey, setSavingKey] = useState('');

  const [dataSource, setDataSource] = useState<'cache' | 'api' | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const [siteReportLoading, setSiteReportLoading] = useState(false);
  const [siteRefreshing, setSiteRefreshing] = useState(false);
  const [siteReportRows, setSiteReportRows] = useState<{ elev: any; latest: any | null }[]>([]);
  const [reportProgress, setReportProgress] = useState('');
  // 현장 전환·이탈 시 진행 중인 현장 조회 결과가 화면을 덮어쓰지 않도록 하는 요청 번호
  const reportReqIdRef = useRef(0);
  // 공단 API 429·한도 초과 감지 → 루프 즉시 중단용
  const reportRateLimitedRef = useRef(false);

  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewList, setOverviewList] = useState<any[]>([]);
  const [overviewFilter, setOverviewFilter] = useState<'all' | 'overdue' | 'd30' | 'd90'>('all');

  // ── 화면 닫기 공용 동작 (헤더 뒤로가기·현장 변경·브라우저 뒤로가기·탭 재클릭) ──
  const resetElevView = () => {
    setSelectedElev(null);
    setApiError('');
  };
  const resetSiteView = () => {
    reportReqIdRef.current += 1;   // 진행 중인 현장 조회 결과가 화면을 덮어쓰지 않도록 무효화
    setSelectedSite(null);
    setSelectedElev(null);
    setElevators([]);
    setSiteReportRows([]);
    setApiError('');
    setElevPickerOpen(false);
    setElevsLoading(false);
    setSiteReportLoading(false);
    setSiteRefreshing(false);
    setReportProgress('');
  };
  // 모바일/브라우저 뒤로가기: 호기 상세 → 현장 화면 → 검사 목록 순으로 1단계씩 닫힘
  useBackClose(!!selectedSite, resetSiteView);
  useBackClose(!!selectedElev, resetElevView);
  // 상단 2탭 전환 — ?tab=schedule 쿼리를 함께 맞춤(딥링크·뒤로가기 모두 같은 화면)
  const switchMainTab = (t: 'status' | 'schedule') => {
    if (t === mainTab) return;
    if (t === 'schedule') resetSiteView();
    setMainTab(t);
    // 주소창만 맞춘다(?tab=schedule) — Next 라우터 재진입 없이 바로 전환
    try { window.history.replaceState(null, '', t === 'schedule' ? '/inspect?tab=schedule' : '/inspect'); } catch { /* noop */ }
  };
  // 같은 '검사·일정' 탭 재클릭(TabBar 의 lf-tab-reset) → 현장 화면이면 검사 목록으로 복귀 + 상단 탭은 기본(현황·조건부)으로
  useEffect(() => {
    const onTabReset = (e: Event) => {
      const p = (e as CustomEvent)?.detail?.path;
      if (p && p !== '/inspect') return;
      resetSiteView();
      setMainTab((cur) => {
        if (cur === 'schedule') {
          try { window.history.replaceState(null, '', '/inspect'); } catch { /* noop */ }
        }
        return 'status';
      });
    };
    window.addEventListener('lf-tab-reset', onTabReset);
    return () => window.removeEventListener('lf-tab-reset', onTabReset);
  }, []);

  // ── 지적항목 체크/비고 ──
  const [checks, setChecks] = useState<Record<string, Record<string, ItemCheck>>>({});
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [savingRow, setSavingRow] = useState('');
  const [needsMigration, setNeedsMigration] = useState(false);
  const [printMode, setPrintMode] = useState<'site' | 'elev'>('site');
  const [condFilter, setCondFilter] = useState<'all' | 'open' | 'done'>(() =>
    filterParam === 'done' ? 'done' : filterParam === 'all' ? 'all' : 'open'
  );
  const keepOpenRef = useRef<Set<string>>(new Set());
  const [showAllUnits, setShowAllUnits] = useState(false);
  // 검사 첫 화면 — 현장별 아코디언(기본 모두 접힘) / 현장 지적사항 — 호기 카드 아코디언(첫 호기만 기본 펼침)
  const [openSites, setOpenSites] = useState<Record<string, boolean>>({});
  const [unitOpen, setUnitOpen] = useState<Record<string, boolean>>({});
  // 동별 호기 번호 (현장 전체 일련번호 hogi_no → 동 안에서 1,2,3…)
  const [dongNo, setDongNo] = useState<Record<string, number>>({});
  const applyDongNo = (list: any[]) => {
    const groups: Record<string, any[]> = {};
    list.forEach((e: any) => {
      if (!e?.dong) return;
      const k = `${e.site_id || e.siteId || ''}|${e.dong}`;
      (groups[k] = groups[k] || []).push(e);
    });
    const map: Record<string, number> = {};
    Object.values(groups).forEach((g) => {
      g.sort((a, b) => (parseInt(String(a.hogi_no ?? a.hogiNo ?? '').replace(/[^0-9]/g, '') || '0') - parseInt(String(b.hogi_no ?? b.hogiNo ?? '').replace(/[^0-9]/g, '') || '0')))
        .forEach((e, i) => { map[e.id] = i + 1; });
    });
    setDongNo((prev) => ({ ...prev, ...map }));
  };

  // ── D-day 정보: 급한 정도에 따라 색상을 구분 (팔레트 C 기준) ──
  function getDdayInfo(elev: any) {
    const { examDate, installDate, ncStatus, dueDate } = elev;
    if (ncStatus && !ncStatus.includes('운행중')) {
      return {
        label: ncStatus,
        style: { color: 'var(--lf-chip-fg)', background: 'var(--lf-chip-bg)' },
        urgent: false,
      };
    }
    const next: Date | null = dueDate ? new Date(dueDate) : calcDueDate(examDate, installDate, null);
    if (!next || isNaN(next.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.ceil((next.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays < 0)
      return {
        label: '검사기한초과',
        style: { color: 'var(--lf-danger-text)', background: 'var(--lf-danger-soft)' },
        urgent: true,
        diffDays,
      };
    if (diffDays <= 30)
      return {
        label: `D-${diffDays}`,
        style: { color: 'var(--lf-warn-text)', background: 'var(--lf-warn-soft)' },
        urgent: true,
        diffDays,
      };
    if (diffDays <= 90)
      return {
        label: `D-${diffDays}`,
        style: { color: 'var(--lf-chip-fg)', background: 'var(--lf-chip-bg)' },
        urgent: true,
        diffDays,
      };
    return null;
  }

  // 스마트 캐시 — 기한이 지난 호기인지 (기존 getDdayInfo 기준 diffDays < 0)
  //   기한 미도래(diffDays >= 0) · 운행중 아님 · 기한 정보 없음은 false → 자동 조회 대상 아님
  const isOverdueElev = (elev: any): boolean => {
    const d: any = getDdayInfo(elev);
    return typeof d?.diffDays === 'number' && d.diffDays < 0;
  };

  const GENERIC_FAIL_DESC = '안전검사기준에 적합하지 않음';
  const formatFailText = (f: any) => {
    const desc = f.failDesc && f.failDesc !== GENERIC_FAIL_DESC ? f.failDesc : '';
    const inspector = f.failDescInspector || '';
    return [desc, inspector].filter(Boolean).join(' - ') || f.failDesc || inspector || '내용 없음';
  };

  useEffect(() => {
    const loadUser = async (uid: string) => {
      try {
        const { data: userData, error: userError } = await supabase
          .from('users')
          .select('name, company_id, role, super_admin, team')
          .eq('id', uid)
          .single();

        if (userError || !userData) {
          router.push('/login');
          return;
        }

        const info = {
          uid,
          name: userData.name || '',
          companyId: userData.company_id || '',
          role: userData.role || 'member',
          superAdmin: userData.super_admin || false,
          team: userData.team || '',
        };
        setUserInfo(info);

        // ⚠ 기존: .eq('source','team') 로 팀별현장에서 등록한 현장만 가져와서
        //   관리자/다른 경로로 등록된 같은 주소 현장(예: 에코빌 101·103동)이 검색에서 빠졌음.
        //   + Supabase 기본 1,000행 제한 → 끝까지 나눠서 조회
        const allSites: any[] = [];
        for (let fromRow = 0; ; fromRow += 1000) {
          const { data: page, error: sitesError } = await supabase
            .from('sites')
            .select('id, site_name, name, address, source, team')
            .eq('company_id', userData.company_id)
            .order('id')
            .range(fromRow, fromRow + 999);
          if (sitesError) throw sitesError;
          allSites.push(...(page || []));
          if (!page || page.length < 1000) break;
        }

        const mapped = allSites.map((s: any) => ({
          id: s.id,
          siteName: displaySiteName(s),   // 표시명 — site_name → name → (현장명 없음 · ID …)
          name: s.name,
          altName: s.site_name,
          address: s.address || '',
          source: s.source,
          teamName: s.team,
        }));

        const isAdmin = userData.role === 'admin' || userData.super_admin === true;

        if (isAdmin) {
          setSites(mapped);
        } else {
          setSites(mapped.filter((s: any) => s.teamName === userData.team));
        }
      } catch (e) {
        console.error(e);
      } finally {
        setLoading(false);
      }
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) {
        router.push('/login');
        setLoading(false);
        return;
      }
      loadUser(session.user.id);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        router.push('/login');
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  // 현장 화면에서 돌아올 때마다 다시 계산 (방금 조회/새로고침한 검사이력 반영)
  // 검사 일정 탭에 있을 때는 현장 목록(호기·캐시·이력) 조회를 건너뛴다 — ScheduleTab 이 schedule_events 만 조회
  useEffect(() => {
    if (!userInfo || sites.length === 0 || selectedSite || mainTab === 'schedule') return;
    loadOverview();
  }, [userInfo, sites, selectedSite, mainTab]);

  // 검사 일정 탭 데이터(팀 목록·호기 라벨) — 탭을 처음 열 때 한 번만 조회
  //  · userInfo 가 sites 보다 먼저 설정돼(sites 가 아직 빈 배열일 때) 이 effect 가 먼저 돌면
  //    호기 목록을 빈 현장으로 조회하고 끝나버린다 → sites 가 채워진 뒤에 한 번만 실행되도록 대기
  useEffect(() => {
    if (mainTab !== 'schedule' || !userInfo || sites.length === 0 || schedLoadedRef.current) return;
    schedLoadedRef.current = true;
    (async () => {
      try {
        const { data: teamData } = await supabase.from('teams').select('name').eq('company_id', userInfo.companyId).order('name');
        setSchedTeams((teamData || []).map((t: any) => String(t.name || '')).filter(Boolean));
      } catch { setSchedTeams([]); }
      try {
        // ・현장 id 를 한 번에 .in() 에 넣지 않고 150곳씩 나눠 조회
        // ・Supabase(Data API)는 1회 최대 1,000행만 돌려준다(Max rows=1000) → .order('id') + .range() 로 끝까지 받는다
        //   (이 처리가 없으면 1,000대 이후 호기가 검사·일정 탭 호기 라벨에서 사라진다 — 2027-01-01)
        const ids = sites.map((s: any) => s.id);
        const rows: any[] = [];
        const PAGE = 1000;
        for (let i = 0; i < ids.length; i += 150) {
          const chunk = ids.slice(i, i + 150);
          for (let from = 0; ; from += PAGE) {
            const { data, error } = await supabase
              .from('elevators')
              .select('id, hogi_no, dong, site_id')
              .in('site_id', chunk)
              .order('hogi_no')
              .order('id')
              .range(from, from + PAGE - 1);
            if (error) { console.error('[inspect] schedElevators 조회 실패', error); break; }
            rows.push(...(data || []));
            if (!data || data.length < PAGE) break;
          }
        }
        setSchedElevators(rows);
      } catch { setSchedElevators([]); }
    })();
  }, [mainTab, userInfo, sites]);

  // 호기별 최신 검사이력 (safety_inspections) — URL 길이/1000행 제한 때문에 나눠서 조회
  const fetchLatestInspections = async (elevIds: string[]) => {
    const map: Record<string, { de: string; en: string }> = {};
    for (let i = 0; i < elevIds.length; i += 150) {
      const { data: insRows } = await supabase
        .from('safety_inspections')
        .select('elevator_id, inspct_de, applc_en_dt')
        .eq('company_id', userInfo!.companyId)
        .in('elevator_id', elevIds.slice(i, i + 150))
        .order('inspct_de', { ascending: false })
        .limit(1000);
      (insRows || []).forEach((r: any) => {
        const de = ymdKey(r.inspct_de);
        if (!de) return;
        const cur = map[r.elevator_id];
        if (!cur || de > cur.de) map[r.elevator_id] = { de, en: ymdKey(r.applc_en_dt) };
      });
    }
    return map;
  };

  const loadOverview = async () => {
    if (!userInfo) return;
    setOverviewLoading(true);
    try {
      // ・150현장 chunk + .order('id') + .range(0~999) 1,000행 페이징 — Supabase Data API Max rows=1000 대응
      //   (1,000대 이후 호기가 임박 검사 알림 계산에서 빠지지 않게)
      const siteIds = sites.map((s: any) => s.id);
      const allElevs: any[] = [];
      const PAGE = 1000;
      for (let i = 0; i < siteIds.length; i += 150) {
        const chunk = siteIds.slice(i, i + 150);
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase
            .from('elevators')
            .select('id, hogi_no, elevator_no, dong, installation_place, site_id')
            .in('site_id', chunk)
            .eq('company_id', userInfo.companyId)
            .order('id')
            .range(from, from + PAGE - 1);
          if (error) throw error;
          allElevs.push(...(data || []));
          if (!data || data.length < PAGE) break;
        }
      }

      const elevNos = (allElevs || []).map((e: any) => e.elevator_no).filter(Boolean) as string[];

      let cacheMap: Record<string, any> = {};
      if (elevNos.length > 0) {
        // ・호기번호를 한 번에 .in() 에 넣지 않고 200개씩 나눠 조회(URL 길이·1,000행 상한 대응)
        // ・Supabase(Data API)는 1회 최대 1,000행만 돌려준다(Max rows=1000) → .order('elevator_no') + .range() 로 끝까지 받는다
        //   (이 처리가 없으면 캐시 행이 1,000개를 넘을 때 뒤쪽 호기의 검사기한이 임박 알림 계산에서 빠진다 — 2027-01-01)
        const CACHE_CHUNK = 200;
        const PAGE = 1000;
        for (let i = 0; i < elevNos.length; i += CACHE_CHUNK) {
          const chunk = elevNos.slice(i, i + CACHE_CHUNK);
          for (let from = 0; ; from += PAGE) {
            const { data: cacheRows, error: cacheError } = await supabase
              .from('elevator_national_cache')
              .select('elevator_no, exam_date, install_date, status')
              .in('elevator_no', chunk)
              .order('elevator_no')
              .range(from, from + PAGE - 1);
            if (cacheError) { console.error('[inspect] elevator_national_cache 조회 실패', cacheError); break; }
            (cacheRows || []).forEach((c: any) => {
              cacheMap[c.elevator_no] = c;
            });
            if (!cacheRows || cacheRows.length < PAGE) break;
          }
        }
      }

      const siteMap: Record<string, any> = {};
      sites.forEach((s: any) => {
        siteMap[s.id] = s;
      });

      applyDongNo(allElevs || []);

      const build = (latestMap: Record<string, { de: string; en: string }>) => {
        const rows = (allElevs || [])
          .map((e: any) => {
            const c = e.elevator_no ? cacheMap[e.elevator_no] : null;
            const latest = latestMap[e.id] || null;
            const due = calcDueDate(c?.exam_date, c?.install_date, latest);
            const elev = {
              id: e.id,
              hogiNo: e.hogi_no,
              elevatorNo: e.elevator_no,
              dong: e.dong,
              installationPlace: e.installation_place,
              examDate: latest?.de || c?.exam_date || null,
              installDate: c?.install_date || null,
              ncStatus: c?.status || null,
              dueDate: due ? due.toISOString() : null,
            };
            const dday = getDdayInfo(elev);
            const site = siteMap[e.site_id];
            return dday && dday.urgent && site ? { elev, site, dday } : null;
          })
          .filter(Boolean) as any[];
        rows.sort((a, b) => (a.dday.diffDays ?? 9999) - (b.dday.diffDays ?? 9999));
        return rows;
      };

      // 목록은 DB 저장본으로만 계산한다(공단 API 자동 호출 없음 — 정보센터 일일 한도 보호).
      // 최신 이력이 필요하면 현장에 들어가 수동 '새로고침'을 누른다.
      const elevIds = (allElevs || []).map((e: any) => e.id);
      const latestMap = await fetchLatestInspections(elevIds);
      const rows = build(latestMap);
      setOverviewList(rows);
    } catch (e) {
      console.error('임박 검사 알림 로드 실패', e);
    } finally {
      setOverviewLoading(false);
    }
  };

  const handleSiteClick = async (site: any) => {
    const reqId = ++reportReqIdRef.current;
    setSelectedSite(site);
    setSiteSearch('');
    setSelectedElev(null);
    setUnitOpen({});
    setShowAllUnits(false);
    setElevators([]);
    setSiteReportRows([]);
    setElevsLoading(true);
    try {
      const { data, error } = await supabase
        .from('elevators')
        .select('id, hogi_no, elevator_no, dong, installation_place')
        .eq('site_id', site.id)
        .eq('company_id', userInfo!.companyId);

      if (error) throw error;
      if (reqId !== reportReqIdRef.current) return;   // 그새 다른 현장·목록으로 이동함

      const elevList = (data || []).map((e: any) => ({
        id: e.id,
        hogiNo: e.hogi_no,
        elevatorNo: e.elevator_no,
        dong: e.dong,
        installationPlace: e.installation_place,
      }));

      const elevNos = elevList.map((e: any) => e.elevatorNo).filter(Boolean) as string[];
      let cacheMap: Record<string, any> = {};
      if (elevNos.length > 0) {
        const { data: cacheRows } = await supabase
          .from('elevator_national_cache')
          .select('elevator_no, exam_date, install_date, status')
          .in('elevator_no', elevNos);
        (cacheRows || []).forEach((c: any) => {
          cacheMap[c.elevator_no] = c;
        });
      }
      if (reqId !== reportReqIdRef.current) return;

      const merged = elevList.map((e: any) => {
        const c = e.elevatorNo ? cacheMap[e.elevatorNo] : null;
        return {
          ...e,
          examDate: c?.exam_date || null,
          installDate: c?.install_date || null,
          ncStatus: c?.status || null,
        };
      });

      applyDongNo(merged.map((e: any) => ({ ...e, site_id: site.id })));
      setElevators(merged);
      loadSiteReport(site, merged);
    } catch (e) {
      console.error(e);
    } finally {
      setElevsLoading(false);
    }
  };

  // ── ?filter=pending 딥링크: 미대응 지적사항이 있는 현장을 한 번만 자동으로 열어 「미처리」 필터를 바로 보여준다.
  //    (쿼리 없이 /inspect 로 들어오면 자동 열기 없음 — 기존 동작 그대로)
  useEffect(() => {
    if (!pendingDeepLink || autoPendingRef.current) return;
    if (!userInfo || sites.length === 0 || selectedSite) return;
    autoPendingRef.current = true;
    (async () => {
      try {
        const { data: pending, error } = await loadPendingDefects(supabase, userInfo.companyId);
        if (error) throw error;
        if (!pending.length) return;
        const site = sites.find((s: any) => String(s.id) === String(pending[0].site_id));
        if (!site) return;
        keepOpenRef.current = new Set();
        setUnitOpen({});
        setCondFilter('open');
        await handleSiteClick(site);
      } catch (e) {
        console.warn('미대응 지적사항 현장 자동 열기 실패', e);
      }
    })();
  }, [pendingDeepLink, userInfo, sites, selectedSite]);

  const saveInspectionData = async (elev: any, histData: any[], allFails: any[], site: any) => {
    if (!userInfo) return;
    try {
      const { data: existingRows } = await supabase
        .from('safety_inspections')
        .select('id, inspct_de')
        .eq('company_id', userInfo.companyId)
        .eq('elevator_id', elev.id);

      const existingMap: Record<string, string> = {};
      (existingRows || []).forEach((r: any) => {
        existingMap[r.inspct_de] = r.id;
      });

      for (const h of histData) {
        const fails = allFails
          .filter((f) => f.examYmd === h.inspctDe)
          .map(({ examYmd, ...rest }) => rest);

        const payload = {
          company_id: userInfo.companyId,
          site_id: site?.id || '',
          site_name: site ? rawSiteName({ site_name: site.altName, name: site.name }) : '',   // 저장 스냅샷 — 방어 문구 제외
          elevator_id: elev.id,
          hogi_no: String(elev.hogiNo || ''),
          elevator_no: elev.elevatorNo || '',
          inspct_de: h.inspctDe,
          inspct_kind_nm: h.inspctKindNm || '',
          disp_words: h.dispWords || '',
          fail_cd: h.failCd || '',
          fail_detail: fails,
          inspct_instt_nm: h.inspctInsttNm || '',
          applc_be_dt: h.applcBeDt || '',
          applc_en_dt: h.applcEnDt || '',
          updated_at: new Date().toISOString(),
        };

        const existingId = existingMap[h.inspctDe];
        if (existingId) {
          await supabase.from('safety_inspections').update(payload).eq('id', existingId);
        } else {
          await supabase.from('safety_inspections').insert({
            ...payload,
            user_memo: '',
            status: '미대응',
            created_at: new Date().toISOString(),
          });
        }
      }
    } catch (e) {
      console.error('검사 데이터 자동 저장 실패', e);
    }
  };

  const handleElevClick = async (elev: any, forceRefresh = false, siteOverride?: any) => {
    const site = siteOverride ?? selectedSite;
    if (!elev.elevatorNo) {
      toast.info('승강기번호가 없어 검사이력을 조회할 수 없습니다.');
      return;
    }

    // 같은 호기를 새로고침할 때는 조회가 성공하기 전까지 기존 데이터를 지우지 않음
    const keepCached = forceRefresh && selectedElev?.id === elev.id;
    setSelectedElev(elev);
    setApiLoading(true);
    setApiError('');
    if (!keepCached) {
      setHistory([]);
      setFailList([]);
      setMemos({});
      setDataSource(null);
      setLastSyncedAt(null);
    }

    try {
      if (!forceRefresh) {
        const { data: cachedRows, error: cacheError } = await supabase
          .from('safety_inspections')
          .select('*')
          .eq('company_id', userInfo!.companyId)
          .eq('elevator_id', elev.id)
          .order('inspct_de', { ascending: false })
          .limit(5);

        if (cacheError) throw cacheError;

        if (cachedRows && cachedRows.length > 0) {
          const histData = cachedRows.map((row: any) => ({
            inspctDe: row.inspct_de,
            inspctKindNm: row.inspct_kind_nm,
            dispWords: row.disp_words,
            inspctInsttNm: row.inspct_instt_nm || '',
            applcBeDt: row.applc_be_dt || '',
            applcEnDt: row.applc_en_dt || '',
            failCd: row.fail_cd,
          }));

          const allFails: any[] = [];
          const memoMap: typeof memos = {};
          cachedRows.forEach((row: any) => {
            memoMap[`${elev.id}_${row.inspct_de}`] = {
              memo: row.user_memo || '',
              status: row.status || '미대응',
              docId: row.id,
            };
            if (row.fail_detail && Array.isArray(row.fail_detail)) {
              row.fail_detail.forEach((f: any) => allFails.push({ ...f, examYmd: row.inspct_de }));
            }
          });

          setHistory(histData);
          setFailList(allFails);
          setMemos(memoMap);
          setChecks((prev) => {
            const n = { ...prev };
            cachedRows.forEach((r: any) => { if (r.item_checks && typeof r.item_checks === 'object') n[r.id] = r.item_checks; });
            return n;
          });
          setDataSource('cache');
          setLastSyncedAt(cachedRows[0].updated_at || null);
          setApiLoading(false);
          return;
        }
      }

      // ── 서버 API 라우트 경유 호출 (기존 직접 fetch → /api/inspect) ──
      // apiFetch 가 로그인 세션의 access_token 을 Authorization: Bearer 로 실어 보낸다.
      const histRes = await apiFetch(`/api/inspect?type=history&elevator_no=${elev.elevatorNo}`);
      const histText = await histRes.text();
      const histErr = readApiError(histRes, histText);
      if (histErr) throw new Error(histErr);
      const histData = getItems(histText)
        .map((xml) => ({
          inspctDe: getTag(xml, 'inspctDe'),
          inspctKindNm: getTag(xml, 'inspctKindNm'),
          dispWords: getTag(xml, 'dispWords'),
          inspctInsttNm: getTag(xml, 'inspctInsttNm'),
          applcBeDt: getTag(xml, 'applcBeDt'),
          applcEnDt: getTag(xml, 'applcEnDt'),
          failCd: getTag(xml, 'failCd'),
        }))
        .filter((h) => h.inspctDe)
        .sort((a, b) => b.inspctDe.localeCompare(a.inspctDe))
        .slice(0, 5);

      const allFails: any[] = [];
      for (const h of histData.filter((h) => h.failCd)) {
        const failRes = await apiFetch(`/api/inspect?type=fail&fail_cd=${h.failCd}`);
        const failText = await failRes.text();
        // 지적사항 조회가 HTTP/XML 오류면 빈 목록으로 덮어쓰지 않고 오류로 처리
        const failErr = readApiError(failRes, failText);
        if (failErr) throw new Error(`${failErr} (지적사항 ${h.failCd})`);
        getItems(failText).forEach((xml) =>
          allFails.push({
            examYmd: h.inspctDe,
            standardArticle: getTag(xml, 'standardArticle'),
            standardTitle1: getTag(xml, 'standardTitle1'),
            failDesc: getTag(xml, 'failDesc'),
            failDescInspector: getTag(xml, 'failDescInspector'),
          })
        );
      }
      // 이력·지적사항 조회가 모두 성공한 뒤에만 화면 상태를 교체 (실패 시 직전 내용 유지)
      setHistory(histData);
      setFailList(allFails);
      setDataSource('api');
      setLastSyncedAt(new Date().toISOString());

      await saveInspectionData(elev, histData, allFails, site);

      const { data: savedRows } = await supabase
        .from('safety_inspections')
        .select('id, inspct_de, user_memo, status')
        .eq('company_id', userInfo!.companyId)
        .eq('elevator_id', elev.id);

      const memoMap: typeof memos = {};
      (savedRows || []).forEach((row: any) => {
        memoMap[`${elev.id}_${row.inspct_de}`] = {
          memo: row.user_memo || '',
          status: row.status || '미대응',
          docId: row.id,
        };
      });
      setMemos(memoMap);
      const ids = (savedRows || []).map((r: any) => r.id);
      if (ids.length) {
        const { data: ckRows, error: ckErr } = await supabase.from('safety_inspections').select('id, item_checks').in('id', ids);
        if (ckErr && String(ckErr.message).includes('item_checks')) setNeedsMigration(true);
        setChecks((prev) => {
          const n = { ...prev };
          (ckRows || []).forEach((r: any) => { if (r.item_checks && typeof r.item_checks === 'object') n[r.id] = r.item_checks; });
          return n;
        });
      }
    } catch (e: any) {
      const raw = String(e?.message || e || '알 수 없는 오류');
      const hasPrev = keepCached && history.length > 0;
      if (raw.includes('ELEVATOR_API_KEY')) {
        setApiError(
          `공단 API 키(ELEVATOR_API_KEY)가 Vercel에 설정되지 않아 최신 조회를 못 했어요.${hasPrev ? ' 아래는 직전 저장 내용입니다.' : ''}`
        );
      } else {
        setApiError(`조회 실패: ${raw}${hasPrev ? ' · 아래는 직전 저장 내용입니다.' : ''}`);
      }
    } finally {
      setApiLoading(false);
    }
  };

  const goToElevator = async (site: any, elev: any) => {
    await handleSiteClick(site);
    await handleElevClick(elev, false, site);
  };

  const saveMemo = async (h: any) => {
    if (!selectedElev || !userInfo) return;
    const key = `${selectedElev.id}_${h.inspctDe}`;
    const current = memos[key] || { memo: '', status: '미대응' };
    setSavingKey(key);

    try {
      const payload = {
        company_id: userInfo.companyId,
        site_id: selectedSite?.id || '',
        site_name: selectedSite ? rawSiteName({ site_name: selectedSite.altName, name: selectedSite.name }) : '',   // 저장 스냅샷 — 방어 문구 제외
        elevator_id: selectedElev.id,
        hogi_no: String(selectedElev.hogiNo || ''),
        elevator_no: selectedElev.elevatorNo || '',
        inspct_de: h.inspctDe,
        inspct_kind_nm: h.inspctKindNm || '',
        disp_words: h.dispWords || '',
        fail_cd: h.failCd || '',
        user_memo: current.memo,
        status: current.status,
        updated_at: new Date().toISOString(),
      };

      if (current.docId) {
        const { error } = await supabase.from('safety_inspections').update(payload).eq('id', current.docId);
        if (error) throw error;
      } else {
        const { data: newRow, error } = await supabase
          .from('safety_inspections')
          .insert({ ...payload, created_at: new Date().toISOString() })
          .select('id')
          .single();
        if (error) throw error;
        setMemos((prev) => ({
          ...prev,
          [key]: { ...current, docId: newRow.id },
        }));
      }
      toast.success('✅ 저장 완료');
    } catch (e: any) {
      toast.error(`❌ 저장 실패: ${e.message}`);
    } finally {
      setSavingKey('');
    }
  };

  const updateMemo = (key: string, field: 'memo' | 'status', value: string) => {
    setMemos((prev) => ({
      ...prev,
      [key]: { ...(prev[key] || { memo: '', status: '미대응' }), [field]: value },
    }));
  };

  const fetchAndSaveForReport = async (elev: any, site: any) => {
    if (!elev.elevatorNo) return null;
    try {
      // ── 서버 API 라우트 경유 호출 ──
      const histRes = await apiFetch(`/api/inspect?type=history&elevator_no=${elev.elevatorNo}`);
      const histText = await histRes.text();
      // HTTP/JSON/XML 오류 응답을 XML로 파싱해 '이력 없음'으로 오인하지 않도록 먼저 확인
      const histErr = readApiError(histRes, histText);
      if (histErr) {
        if (isQuotaOrRateError(histRes.status, `${histErr} ${histText.slice(0, 600)}`)) reportRateLimitedRef.current = true;
        console.warn(`${elev.elevatorNo} 검사이력 조회 실패: ${histErr}`);
        return null;
      }
      const histData = getItems(histText)
        .map((xml) => ({
          inspctDe: getTag(xml, 'inspctDe'),
          inspctKindNm: getTag(xml, 'inspctKindNm'),
          dispWords: getTag(xml, 'dispWords'),
          inspctInsttNm: getTag(xml, 'inspctInsttNm'),
          applcBeDt: getTag(xml, 'applcBeDt'),
          applcEnDt: getTag(xml, 'applcEnDt'),
          failCd: getTag(xml, 'failCd'),
        }))
        .filter((h) => h.inspctDe)
        .sort((a, b) => b.inspctDe.localeCompare(a.inspctDe))
        .slice(0, 5);

      if (histData.length === 0) return null;

      const allFails: any[] = [];
      for (const h of histData.filter((h) => h.failCd)) {
        const failRes = await apiFetch(`/api/inspect?type=fail&fail_cd=${h.failCd}`);
        const failText = await failRes.text();
        const failErr = readApiError(failRes, failText);
        if (failErr) {
          if (isQuotaOrRateError(failRes.status, `${failErr} ${failText.slice(0, 600)}`)) reportRateLimitedRef.current = true;
          console.warn(`${elev.elevatorNo} 지적사항(${h.failCd}) 조회 실패: ${failErr}`);
          throw new Error(failErr);
        }
        getItems(failText).forEach((xml) =>
          allFails.push({
            examYmd: h.inspctDe,
            standardArticle: getTag(xml, 'standardArticle'),
            standardTitle1: getTag(xml, 'standardTitle1'),
            failDesc: getTag(xml, 'failDesc'),
            failDescInspector: getTag(xml, 'failDescInspector'),
          })
        );
      }

      await saveInspectionData(elev, histData, allFails, site);

      const latest = histData[0];
      const latestFails = allFails
        .filter((f) => f.examYmd === latest.inspctDe)
        .map(({ examYmd, ...rest }) => rest);

      let finalFails = latestFails;
      let failSourceDe = latest.inspctDe;
      if (finalFails.length === 0) {
        const failRecord = histData.find((h) => allFails.some((f) => f.examYmd === h.inspctDe));
        if (failRecord) {
          finalFails = allFails
            .filter((f) => f.examYmd === failRecord.inspctDe)
            .map(({ examYmd, ...rest }) => rest);
          failSourceDe = failRecord.inspctDe;
        }
      }

      return {
        elevator_id: elev.id,
        inspct_de: latest.inspctDe,
        inspct_kind_nm: latest.inspctKindNm,
        disp_words: latest.dispWords,
        fail_cd: latest.failCd,
        fail_detail: latestFails,
        status: '미대응',
        user_memo: '',
        _failSource: { inspct_de: failSourceDe, fail_detail: finalFails },
      };
    } catch (e) {
      console.error(`${elev.elevatorNo} 조회 실패`, e);
      return null;
    }
  };

  const loadSiteReportAndPrint = async () => {
    if (!selectedSite || !userInfo || elevators.length === 0) return;

    setSelectedElev(null);
    setHistory([]);
    setFailList([]);

    setSiteReportLoading(true);
    setReportProgress('');
    try {
      const elevIds = elevators.map((e: any) => e.id);
      const { data, error } = await supabase
        .from('safety_inspections')
        .select('elevator_id, inspct_de, inspct_kind_nm, disp_words, fail_cd, fail_detail, status, user_memo')
        .eq('company_id', userInfo.companyId)
        .in('elevator_id', elevIds)
        .order('inspct_de', { ascending: false });

      if (error) throw error;

      const rowsByElev: Record<string, any[]> = {};
      (data || []).forEach((row: any) => {
        if (!rowsByElev[row.elevator_id]) rowsByElev[row.elevator_id] = [];
        rowsByElev[row.elevator_id].push(row);
      });

      const latestMap: Record<string, any> = {};
      Object.keys(rowsByElev).forEach((elevId) => {
        const rows = rowsByElev[elevId];
        const latestRow = rows[0];
        const failRow = rows.find((r) => Array.isArray(r.fail_detail) && r.fail_detail.length > 0);
        latestMap[elevId] = { ...latestRow, _failSource: failRow || null };
      });

      const missing = elevators.filter((e: any) => !latestMap[e.id] && e.elevatorNo);

      if (missing.length > 0) {
        for (let i = 0; i < missing.length; i++) {
          setReportProgress(`검사이력 미조회 승강기 확인 중 (${i + 1}/${missing.length})`);
          const result = await fetchAndSaveForReport(missing[i], selectedSite);
          if (result) latestMap[missing[i].id] = result;
        }
      }

      const rows = elevators.map((e: any) => ({
        elev: e,
        latest: latestMap[e.id] || null,
      }));

      setSiteReportRows(rows);
      setReportProgress('');
      setTimeout(() => window.print(), 300);
    } catch (e) {
      console.error(e);
      toast.error('보고서 데이터를 불러오지 못했습니다.');
    } finally {
      setSiteReportLoading(false);
    }
  };

  // ─────────────────────────────────────────────
  // 지적사항 항목별 체크/비고 (safety_inspections.item_checks jsonb)
  // ─────────────────────────────────────────────
  const itemKey = (f: any, i: number) => `${i}|${f.standardArticle || ''}|${String(f.failDesc || '').slice(0, 30)}`;
  const getCheck = (rowId: string | undefined, key: string): ItemCheck =>
    (rowId && checks[rowId]?.[key]) || { done: false, note: '' };
  const setCheck = (rowId: string | undefined, key: string, patch: Partial<ItemCheck>) => {
    if (!rowId) return;
    setChecks((prev) => {
      const row = { ...(prev[rowId] || {}) };
      const cur = row[key] || { done: false, note: '' };
      const next: ItemCheck = { ...cur, ...patch };
      if (patch.done === true && !cur.done) next.at = new Date().toISOString();
      if (patch.done === false) delete next.at;
      row[key] = next;
      return { ...prev, [rowId]: row };
    });
    setDirty((d) => ({ ...d, [rowId]: true }));
  };

  const saveRowChecks = async (rowId: string, totalItems: number) => {
    if (!rowId) return;
    setSavingRow(rowId);
    try {
      const row: Record<string, ItemCheck> = checks[rowId] || {};
      const doneCnt = Object.values(row).filter((c) => c.done).length;
      const payload: any = { item_checks: row, updated_at: new Date().toISOString() };
      if (totalItems > 0 && doneCnt === totalItems) payload.status = '완료';
      else if (doneCnt > 0) payload.status = '대응중';
      const { error } = await supabase.from('safety_inspections').update(payload).eq('id', rowId);
      if (error) throw error;
      setDirty((d) => { const n = { ...d }; delete n[rowId]; return n; });
    } catch (e: any) {
      if (String(e?.message || '').includes('item_checks')) setNeedsMigration(true);
      toast.error(`저장 실패: ${e.message}`);
    } finally {
      setSavingRow('');
    }
  };

  // ── 현장 전체 지적사항 불러오기 (화면 표시용, 인쇄는 별도) ──
  //   forceRefresh=false (현장 진입) — 3줄 스마트 캐시 (정보센터 일일 API 한도 보호):
  //     ① 기록이 없는 새 호기(missing) → 최초 1회 자동 조회
  //     ② 검사기한이 남은 호기(getDdayInfo diffDays >= 0 · 운행중 아님 · 기한 정보 없음) → 자동 조회 0회 (DB 저장본 그대로)
  //     ③ 검사기한이 지난 호기(diffDays < 0) → updated_at 이 오늘(KST YYYY-MM-DD) 이전일 때만 하루 1회 자동 조회
  //   forceRefresh=true (현장 화면 수동 '새로고침'): 승강기 번호가 있는 호기를 공단 API로 재조회해 갱신.
  //     단, updated_at 이 최근 1시간 이내인 호기는 건너뛰고, 429·한도 초과면 즉시 중단한다.
  const loadSiteReport = async (site: any = selectedSite, elevs: any[] = elevators, forceRefresh = false) => {
    if (!site || !userInfo || elevs.length === 0) return;
    const reqId = ++reportReqIdRef.current;
    reportRateLimitedRef.current = false;
    if (forceRefresh) setSiteRefreshing(true);
    else setSiteReportLoading(true);
    setReportProgress('');
    try {
      const elevIds = elevs.map((e: any) => e.id);
      const query = async () => {
        const base = 'id, elevator_id, inspct_de, inspct_kind_nm, disp_words, fail_cd, fail_detail, status, user_memo, updated_at';
        let res: { data: any[] | null; error: any } = await supabase.from('safety_inspections').select(`${base}, item_checks`)
          .eq('company_id', userInfo.companyId).in('elevator_id', elevIds).order('inspct_de', { ascending: false });
        if (res.error && String(res.error.message).includes('item_checks')) {
          setNeedsMigration(true);
          res = await supabase.from('safety_inspections').select(`${base}`)
            .eq('company_id', userInfo.companyId).in('elevator_id', elevIds).order('inspct_de', { ascending: false });
        }
        if (res.error) throw res.error;
        return (res.data || []) as any[];
      };
      const applyRows = (data: any[], clearDirty: boolean) => {
        const rowsByElev: Record<string, any[]> = {};
        data.forEach((row: any) => {
          (rowsByElev[row.elevator_id] = rowsByElev[row.elevator_id] || []).push(row);
        });
        const latestMap: Record<string, any> = {};
        Object.keys(rowsByElev).forEach((id) => {
          const rows = rowsByElev[id];
          const failRow = rows.find((r) => Array.isArray(r.fail_detail) && r.fail_detail.length > 0);
          latestMap[id] = { ...rows[0], _failSource: failRow || null };
        });
        setSiteReportRows(elevs.map((e: any) => ({ elev: e, latest: latestMap[e.id] || null })));
        setChecks((prev) => {
          const n = { ...prev };
          data.forEach((r: any) => {
            // 저장하지 않은 로컬 체크(dirty)는 새로고침이 덮어쓰지 않는다
            if (r.item_checks && typeof r.item_checks === 'object' && (clearDirty || !dirty[r.id])) n[r.id] = r.item_checks;
          });
          return n;
        });
        if (clearDirty) setDirty({});
      };

      let data = await query();
      if (reqId !== reportReqIdRef.current) return;

      if (forceRefresh) {
        // 최근 1시간 이내 갱신된 호기는 스킵, 나머지를 공단 API로 재조회
        const lastUpdated: Record<string, number> = {};
        data.forEach((r: any) => {
          const t = r.updated_at ? Date.parse(r.updated_at) : NaN;
          if (!isNaN(t) && t > (lastUpdated[r.elevator_id] || 0)) lastUpdated[r.elevator_id] = t;
        });
        const now = Date.now();
        const eligible = elevs.filter((e: any) => e.elevatorNo);
        let skippedRecent = 0;
        const targets: any[] = [];
        eligible.forEach((e: any) => {
          if (lastUpdated[e.id] && now - lastUpdated[e.id] < FORCE_SKIP_RECENT_MS) skippedRecent += 1;
          else targets.push(e);
        });
        let refreshed = 0;
        for (let i = 0; i < targets.length; i++) {
          if (reqId !== reportReqIdRef.current) return;
          setReportProgress(`검사이력 새로고침 중 (${i + 1}/${targets.length})`);
          const result = await fetchAndSaveForReport(targets[i], site);
          if (reqId !== reportReqIdRef.current) return;
          if (reportRateLimitedRef.current) break;   // 429·한도 초과 → 즉시 중단
          if (result) refreshed += 1;
        }
        if (reqId !== reportReqIdRef.current) return;
        data = await query();
        if (reqId !== reportReqIdRef.current) return;
        applyRows(data, false);
        if (reportRateLimitedRef.current) {
          toast.error(INSPECT_QUOTA_NOTICE);
        } else if (refreshed > 0) {
          toast.success(skippedRecent > 0
            ? `${refreshed}대 갱신 (최근 1시간 내 ${skippedRecent}대 건너뜀)`
            : `${refreshed}대 갱신`);
        } else if (targets.length === 0 && skippedRecent > 0) {
          toast.info(`최근 1시간 내 갱신된 호기라 새로 조회하지 않았어요 (${skippedRecent}대 건너뜀)`);
        } else if (eligible.length === 0) {
          toast.info('승강기 번호가 있는 호기가 없어 새로고침할 수 없습니다.');
        } else {
          toast.info('최신 검사이력을 확인했지만 갱신된 호기가 없어요.');
        }
      } else {
        // 현장 진입 — 3줄 스마트 캐시:
        //   ① 기록이 없는 새 호기(missing) → 최초 1회 자동 조회
        //   ② 검사기한이 남은 호기 → 자동 조회 0회 (DB 저장본 그대로)
        //   ③ 검사기한이 지난 호기 → updated_at 이 오늘(KST) 이전일 때만 하루 1회 자동 조회
        const have = new Set(data.map((r: any) => r.elevator_id));
        const missing = elevs.filter((e: any) => !have.has(e.id) && e.elevatorNo);
        const lastUpdated: Record<string, number> = {};
        data.forEach((r: any) => {
          const t = r.updated_at ? Date.parse(r.updated_at) : NaN;
          if (!isNaN(t) && t > (lastUpdated[r.elevator_id] || 0)) lastUpdated[r.elevator_id] = t;
        });
        const todayKst = kstYmd(Date.now());
        const overdueTargets = elevs.filter(
          (e: any) => have.has(e.id) && e.elevatorNo && isOverdueElev(e) && kstYmd(lastUpdated[e.id]) !== todayKst
        );
        let refreshed = 0;
        if (missing.length > 0) {
          for (let i = 0; i < missing.length; i++) {
            if (reqId !== reportReqIdRef.current) return;
            setReportProgress(`검사이력 확인 중 (${i + 1}/${missing.length})`);
            const result = await fetchAndSaveForReport(missing[i], site);
            if (reqId !== reportReqIdRef.current) return;
            if (result) refreshed += 1;
            if (reportRateLimitedRef.current) break;   // 429·한도 초과 → 즉시 중단
          }
        }
        if (!reportRateLimitedRef.current) {
          for (let i = 0; i < overdueTargets.length; i++) {
            if (reqId !== reportReqIdRef.current) return;
            setReportProgress(`기한 초과 호기 확인 중 (${i + 1}/${overdueTargets.length})`);
            const result = await fetchAndSaveForReport(overdueTargets[i], site);
            if (reqId !== reportReqIdRef.current) return;
            if (result) refreshed += 1;
            if (reportRateLimitedRef.current) break;   // 429·한도 초과 → 즉시 중단
          }
        }
        if (missing.length > 0 || overdueTargets.length > 0) {
          data = await query();
          if (reqId !== reportReqIdRef.current) return;
        }
        applyRows(data, true);
        if (reportRateLimitedRef.current) toast.error(INSPECT_QUOTA_NOTICE);
        else if (refreshed > 0) toast.info(`검사이력 ${refreshed}대를 새로 갱신했어요`);
      }
    } catch (e) {
      console.error(e);
      if (reqId === reportReqIdRef.current) toast.error('지적사항을 불러오지 못했습니다.');
    } finally {
      if (reqId === reportReqIdRef.current) {
        setSiteReportLoading(false);
        setSiteRefreshing(false);
        setReportProgress('');
      }
    }
  };

  const doPrint = async (mode: 'site' | 'elev') => {
    if (Object.keys(dirty).length > 0 && !(await confirm({
      title: '저장하지 않은 체크가 있어요',
      body: '저장하지 않은 체크/비고가 있어요. 화면에 보이는 그대로 인쇄할까요?',
      confirmLabel: '인쇄',
    }))) return;
    setPrintMode(mode);
    setTimeout(() => window.print(), 250);
  };

  // 공백 무시 + 현장명(name/site_name)·주소 모두에서 검색 ('에코빌103동' = '에코빌 103동')
  const norm = (v: any) => String(v || '').toLowerCase().replace(/\s+/g, '');
  const filteredSites =
    siteSearch.trim().length >= 1
      ? sites
          .filter((s: any) => {
            const q = norm(siteSearch);
            return [s.siteName, s.name, s.altName, s.address].some((v) => norm(v).includes(q));
          })
          .sort((a: any, b: any) => String(a.siteName || '').localeCompare(String(b.siteName || ''), 'ko', { numeric: true }))
          .slice(0, 30)
      : sites.slice(0, 20);

  // 검사 첫화면 요약 타일 3구간 — 서로 겹치지 않게 분리 (합계 = 90일 이내 전체)
  //   기한초과(diffDays < 0) / 30일 이내(D-0~30) / 90일 이내(D-31~90)
  const isOverdueRow = (r: any) => (r.dday.diffDays ?? 0) < 0;
  const isD30Row = (r: any) => { const d = r.dday.diffDays ?? 0; return d >= 0 && d <= 30; };
  const isD90Row = (r: any) => { const d = r.dday.diffDays ?? 0; return d > 30 && d <= 90; };
  const overdueCount = overviewList.filter(isOverdueRow).length;
  const d30Count = overviewList.filter(isD30Row).length;
  const d90Count = overviewList.filter(isD90Row).length;
  const overviewFiltered = overviewList.filter((r: any) =>
    overviewFilter === 'overdue' ? isOverdueRow(r)
    : overviewFilter === 'd30' ? isD30Row(r)
    : overviewFilter === 'd90' ? isD90Row(r)
    : true
  );
  const overviewFilterLabel =
    overviewFilter === 'overdue' ? '기한초과' : overviewFilter === 'd30' ? '30일 이내' : overviewFilter === 'd90' ? '90일 이내' : '';

  // 현장별 묶음 — 가장 급한 현장(기한초과 → 빠른 D-day) 순으로 정렬
  type SiteGroup = {
    site: any; siteId: string; siteName: string; units: any[];
    minDiff: number; overdueCount: number; badge: string; badgeCls: 'over' | 'd30' | 'd90';
  };
  const siteGroupMap = new Map<string, SiteGroup>();
  const siteGroups: SiteGroup[] = [];
  overviewFiltered.forEach((r: any) => {
    const sid = String(r.site.id);
    let g = siteGroupMap.get(sid);
    if (!g) {
      g = { site: r.site, siteId: sid, siteName: r.site.siteName || r.site.name || '', units: [], minDiff: 9999, overdueCount: 0, badge: '', badgeCls: 'd90' };
      siteGroupMap.set(sid, g);
      siteGroups.push(g);
    }
    g.units.push(r);
    const d = r.dday.diffDays ?? 9999;
    if (d < g.minDiff) g.minDiff = d;
    if (d < 0) g.overdueCount += 1;
  });
  siteGroups.forEach((g) => {
    g.units.sort((a: any, b: any) => {
      const da = a.dday.diffDays ?? 9999, db = b.dday.diffDays ?? 9999;
      if (da !== db) return da - db;
      const dongA = String(a.elev.dong || ''), dongB = String(b.elev.dong || '');
      if (dongA !== dongB) return dongA.localeCompare(dongB, 'ko', { numeric: true });
      return String(a.elev.hogiNo || '').localeCompare(String(b.elev.hogiNo || ''), 'ko', { numeric: true });
    });
    if (g.overdueCount > 0) {
      g.badgeCls = 'over';
      g.badge = g.overdueCount > 1 ? `기한초과 ${g.overdueCount}` : '기한초과';
    } else if (g.minDiff <= 30) {
      g.badgeCls = 'd30';
      g.badge = `D-${g.minDiff}`;
    } else {
      g.badgeCls = 'd90';
      g.badge = `D-${g.minDiff}`;
    }
  });
  siteGroups.sort((a, b) => (a.minDiff - b.minDiff) || a.siteName.localeCompare(b.siteName, 'ko', { numeric: true }));
  const siteGroupIds = siteGroups.map((g) => g.siteId);
  const allSitesOpen = siteGroupIds.length > 0 && siteGroupIds.every((id) => !!openSites[id]);
  const toggleAllSites = () => {
    if (allSitesOpen) { setOpenSites({}); return; }
    const next: Record<string, boolean> = {};
    siteGroupIds.forEach((id) => { next[id] = true; });
    setOpenSites(next);
  };

  const sortedElevators = [...elevators].sort(
    (a: any, b: any) =>
      parseInt(String(a.hogiNo || '0').replace(/[^0-9]/g, '') || '0') -
      parseInt(String(b.hogiNo || '0').replace(/[^0-9]/g, '') || '0')
  );

  const groupedByDong = siteReportRows.reduce((acc: Record<string, typeof siteReportRows>, r) => {
    const key = r.elev.dong || '동 정보 없음';
    if (!acc[key]) acc[key] = [];
    acc[key].push(r);
    return acc;
  }, {});

  const conditionalSummaryRows = siteReportRows
    .filter((r) => r.latest?.disp_words && r.latest.disp_words !== '합격')
    .map((r) => {
      const failSourceRow = r.latest?._failSource || r.latest;
      const fails: any[] = Array.isArray(failSourceRow?.fail_detail) ? failSourceRow.fail_detail : [];
      return { ...r, failSourceRow, fails };
    })
    .filter((r) => r.fails.length > 0)
    .sort((a, b) => {
      const dongA = a.elev.dong || '';
      const dongB = b.elev.dong || '';
      if (dongA !== dongB) return dongA.localeCompare(dongB, 'ko');
      return (
        parseInt(String(a.elev.hogiNo || '0').replace(/[^0-9]/g, '') || '0') -
        parseInt(String(b.elev.hogiNo || '0').replace(/[^0-9]/g, '') || '0')
      );
    });

  // ───── 표시 헬퍼 ─────
  const hogiNum = (h: any) => String(h || '').replace(/[^0-9]/g, '');
  const unitLabel = (e: any) => `${e?.dong ? e.dong + ' ' : ''}${(e?.dong && dongNo[e.id]) || hogiNum(e?.hogiNo)}호기`;
  const unitSort = (a: any, b: any) => {
    const da = a.dong || '', db = b.dong || '';
    if (da !== db) return da.localeCompare(db, 'ko', { numeric: true });
    return ((dongNo[a.id] || parseInt(hogiNum(a.hogiNo) || '0')) - (dongNo[b.id] || parseInt(hogiNum(b.hogiNo) || '0')));
  };
  const resultColor = (w?: string) => (w === '합격' ? C.green : w === '조건부합격' ? C.amber : w ? C.red : C.inkFaint);
  const DONE = '#2B4257'; // 슬레이트 네이비 — 완료/진행 색 통일
  const pillCls = (w?: string) => (w === '불합격' ? 'over' : w === '조건부합격' ? 'd30' : w ? 'd90' : 'none');
  const ddayCls = (diff: number) => (diff < 0 ? 'over' : diff <= 30 ? 'd30' : 'd90');
  const fmtInspDate = (v: any) => { const d = parseYmd(v); return d ? d.toLocaleDateString('ko-KR') : ''; };
  const siteName = selectedSite?.siteName || selectedSite?.name || '';
  const today = new Date().toLocaleDateString('ko-KR');

  const unitRows = [...siteReportRows].sort((a, b) => unitSort(a.elev, b.elev));
  const condRows = unitRows
    .filter((r) => r.latest?.disp_words && r.latest.disp_words !== '합격')
    .map((r) => {
      const src = r.latest?._failSource || r.latest;
      const fails: any[] = Array.isArray(src?.fail_detail) ? src.fail_detail : [];
      const done = fails.filter((f, i) => getCheck(src?.id, itemKey(f, i)).done).length;
      return { ...r, src, fails, done };
    })
    .filter((r) => r.fails.length > 0);
  const totalItems = condRows.reduce((a, r) => a + r.fails.length, 0);
  const doneItems = condRows.reduce((a, r) => a + r.done, 0);
  // 미처리 탭: 한 번 보인 호기는 다 체크해도 사라지지 않고 유지 (탭을 다시 누르면 정리)
  if (condFilter === 'open') condRows.forEach((r) => { if (r.done < r.fails.length) keepOpenRef.current.add(String(r.elev.id)); });
  const shownCond = condRows.filter((r) =>
    condFilter === 'all' ? true : condFilter === 'done' ? r.done === r.fails.length
    : r.done < r.fails.length || keepOpenRef.current.has(String(r.elev.id)));
  const dirtyCount = Object.keys(dirty).length;
  const saveAllDirty = async () => {
    const handled = new Set<string>();
    for (const r of condRows) {
      if (r.src?.id && dirty[r.src.id]) {
        handled.add(r.src.id);
        await saveRowChecks(r.src.id, r.fails.length);
      }
    }
    // 호기 상세 화면에서 체크한 행 등 condRows 밖의 dirty 행도 함께 저장
    for (const id of Object.keys(dirty)) {
      if (!handled.has(id)) await saveRowChecks(id, 0);
    }
  };

  // ───── UI 조각 ─────
  const card: CSSProperties = { background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 14 };
  const sub: CSSProperties = { fontSize: 12, color: LF.faint };
  const chip = (w?: string) => (
    <span className={`pill ${pillCls(w)}`}>{w || '이력 없음'}</span>
  );

  // 지적항목 1줄 (체크 + 내용 + 비고) — .lf-inspt .uitem · ≥720px 2열(.ubody)
  const renderItem = (rowId: string | undefined, f: any, i: number) => {
    const k = itemKey(f, i);
    const c = getCheck(rowId, k);
    return (
      <div key={i} className={`uitem${c.done ? ' done' : ''}`}>
        <button
          type="button"
          onClick={() => setCheck(rowId, k, { done: !c.done })}
          disabled={!rowId}
          aria-label="처리 완료"
          aria-pressed={c.done}
          className={`ck${c.done ? ' done' : ''}`}
        >
          {c.done && (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
          )}
        </button>
        <div className="uit">
          {(f.standardArticle || f.standardTitle1) && (
            <div className="uia">{f.standardArticle} {f.standardTitle1}</div>
          )}
          <div className="uid">{formatFailText(f)}</div>
          <input
            className="uinput"
            value={c.note}
            onChange={(e) => setCheck(rowId, k, { note: e.target.value })}
            disabled={!rowId}
            placeholder="비고 · 처리 내용"
          />
          {c.done && c.at && <div className="uidone">처리 {new Date(c.at).toLocaleDateString('ko-KR')}</div>}
        </div>
      </div>
    );
  };

  // 호기 카드 아코디언 — 첫 호기 카드만 기본 펼침, 나머지는 한 줄(호기 · 등급 · 처리수/전체 + 진행 막대)로 접힘
  const toggleUnit = (id: string, defaultOpen: boolean) => {
    setUnitOpen((prev) => ({ ...prev, [id]: !(prev[id] ?? defaultOpen) }));
  };
  const renderUnit = (r: (typeof condRows)[number], idx: number) => {
    const allDone = r.done === r.fails.length;
    const id = r.src?.id;
    const uid = String(r.elev.id);
    const open = unitOpen[uid] ?? (idx === 0);
    const pct = r.fails.length ? Math.round((r.done / r.fails.length) * 100) : 0;
    const toggle = () => toggleUnit(uid, idx === 0);
    return (
      <article key={uid} className={`ucard${open ? ' open' : ''}${allDone ? ' all-done' : ''}`}>
        <div
          className="uhead"
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
          }}
        >
          <span className="uhl">
            <span className="uhr1">
              <button
                type="button"
                className="un"
                title="호기 상세 이력 보기"
                onClick={(e) => { e.stopPropagation(); handleElevClick(r.elev); }}
              >{unitLabel(r.elev)}</button>
              {chip(r.latest?.disp_words)}
            </span>
            <span className="udt">{fmtInspDate(r.src?.inspct_de)} {r.src?.inspct_kind_nm || ''}</span>
          </span>
          <span className="uhr2">
            {id && dirty[id] && (
              <button
                type="button"
                className="usave"
                onClick={(e) => { e.stopPropagation(); saveRowChecks(id, r.fails.length); }}
                disabled={savingRow === id}
              >{savingRow === id ? '저장 중' : '저장'}</button>
            )}
            <span className={`pr${allDone ? ' all' : ''}`}>{r.done}/{r.fails.length}</span>
            <span className="mini" aria-hidden><i style={{ width: `${pct}%` }} /></span>
            <svg className="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
          </span>
        </div>
        {open && (
          <div className="ubody">
            {r.fails.map((f: any, i: number) => renderItem(id, f, i))}
          </div>
        )}
      </article>
    );
  };

  if (loading)
    return (
      <div style={{ background: C.bg, color: C.inkDim, minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        로딩 중...
      </div>
    );

  // ───── 인쇄 문서 ─────
  const pTh: CSSProperties = { border: '1px solid #cbd5e1', background: '#f1f5f9', padding: '6px 8px', fontSize: '9.5pt', fontWeight: 700, textAlign: 'left' };
  const pTd: CSSProperties = { border: '1px solid #cbd5e1', padding: '6px 8px', fontSize: '9.5pt', verticalAlign: 'top' };
  const printItems = (rowId: string | undefined, fails: any[]) => (
    <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 6 }}>
      <thead>
        <tr>
          <th style={{ ...pTh, width: 28, textAlign: 'center' }}>No</th>
          <th style={pTh}>지적 내용</th>
          <th style={{ ...pTh, width: 52, textAlign: 'center' }}>처리</th>
          <th style={{ ...pTh, width: '32%' }}>비고</th>
        </tr>
      </thead>
      <tbody>
        {fails.map((f, i) => {
          const c = getCheck(rowId, itemKey(f, i));
          return (
            <tr key={i} style={{ breakInside: 'avoid' }}>
              <td style={{ ...pTd, textAlign: 'center' }}>{i + 1}</td>
              <td style={pTd}>
                {(f.standardArticle || f.standardTitle1) && <div style={{ fontSize: '8.5pt', color: '#475569', fontWeight: 700 }}>{f.standardArticle} {f.standardTitle1}</div>}
                <div style={{ color: c.done ? DONE : '#0f172a' }}>{formatFailText(f)}</div>
              </td>
              <td style={{ ...pTd, textAlign: 'center', fontWeight: 800, color: c.done ? DONE : '#94a3b8' }}>
                {c.done ? '완료' : '미처리'}
                {c.done && c.at && <div style={{ fontSize: '7.5pt', fontWeight: 500 }}>{new Date(c.at).toLocaleDateString('ko-KR')}</div>}
              </td>
              <td style={{ ...pTd, color: c.done ? DONE : '#0f172a' }}>{c.note || ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  const printSite = (
    <div className="ins-print">
      <div style={{ borderBottom: '2px solid #0f172a', paddingBottom: 8, marginBottom: 10, display: 'flex', alignItems: 'flex-end' }}>
        <div>
          <div style={{ fontSize: '9pt', color: '#64748b' }}>승강기 안전검사 지적사항 처리현황</div>
          <div style={{ fontSize: '17pt', fontWeight: 800 }}>{siteName}</div>
        </div>
        <div style={{ marginLeft: 'auto', textAlign: 'right', fontSize: '9pt', color: '#475569' }}>
          출력일 {today}<br />조건부·불합격 {condRows.length}대 · 지적 {totalItems}건 · 처리 {doneItems}건 ({totalItems ? Math.round((doneItems / totalItems) * 100) : 0}%)
        </div>
      </div>
      {condRows.length > 0 && (
        <div style={{ fontSize: '9pt', color: '#334155', marginBottom: 12, lineHeight: 1.6 }}>
          <b>대상 호기</b> : {condRows.map((r) => unitLabel(r.elev)).join(' · ')}
        </div>
      )}
      {condRows.map((r) => (
        <div key={r.elev.id} style={{ marginBottom: 14, breakInside: 'avoid' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: '11.5pt', fontWeight: 800 }}>{unitLabel(r.elev)}</span>
            <span style={{ fontSize: '9pt', fontWeight: 700, color: resultColor(r.latest?.disp_words) }}>{r.latest?.disp_words}</span>
            <span style={{ fontSize: '8.5pt', color: '#64748b' }}>
              {fmtYmd(r.src?.inspct_de)} {r.src?.inspct_kind_nm || ''}{r.elev.elevatorNo ? ` · 승강기번호 ${r.elev.elevatorNo}` : ''}
            </span>
            <span style={{ marginLeft: 'auto', fontSize: '9pt', fontWeight: 700, color: r.done === r.fails.length ? DONE : '#475569' }}>처리 {r.done}/{r.fails.length}</span>
          </div>
          {printItems(r.src?.id, r.fails)}
        </div>
      ))}
      {condRows.length === 0 && <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>조건부·불합격 지적사항이 없습니다.</div>}

      <div style={{ breakBefore: condRows.length > 4 ? 'page' : 'auto', marginTop: 18 }}>
        <div style={{ fontSize: '11pt', fontWeight: 800, borderBottom: '1px solid #0f172a', paddingBottom: 4, marginBottom: 6 }}>전체 승강기 검사현황 ({unitRows.length}대)</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['호기', '최근검사일', '검사종류', '결과', '지적 처리'].map((h) => <th key={h} style={pTh}>{h}</th>)}</tr></thead>
          <tbody>
            {unitRows.map((r) => {
              const cr = condRows.find((x) => x.elev.id === r.elev.id);
              return (
                <tr key={r.elev.id}>
                  <td style={pTd}>{unitLabel(r.elev)}</td>
                  <td style={pTd}>{r.latest ? fmtYmd(r.latest.inspct_de) : '-'}</td>
                  <td style={pTd}>{r.latest?.inspct_kind_nm || '-'}</td>
                  <td style={{ ...pTd, fontWeight: 700, color: resultColor(r.latest?.disp_words) }}>{r.latest?.disp_words || '-'}</td>
                  <td style={{ ...pTd, color: cr && cr.done === cr.fails.length ? DONE : '#0f172a' }}>{cr ? `${cr.done}/${cr.fails.length}` : '-'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  const printElev = selectedElev && (
    <div className="ins-print">
      <div style={{ borderBottom: '2px solid #0f172a', paddingBottom: 8, marginBottom: 12 }}>
        <div style={{ fontSize: '9pt', color: '#64748b' }}>승강기 안전검사 이력</div>
        <div style={{ fontSize: '16pt', fontWeight: 800 }}>{siteName} · {unitLabel(selectedElev)}</div>
        <div style={{ fontSize: '9pt', color: '#475569' }}>승강기번호 {selectedElev.elevatorNo || '-'} · 출력일 {today}</div>
      </div>
      {history.map((h, i) => {
        const fails = failList.filter((f) => f.examYmd === h.inspctDe);
        const md = memos[`${selectedElev.id}_${h.inspctDe}`];
        return (
          <div key={i} style={{ marginBottom: 12, breakInside: 'avoid' }}>
            <div style={{ fontSize: '10.5pt', fontWeight: 800 }}>
              {fmtYmd(h.inspctDe)} {h.inspctKindNm} <span style={{ color: resultColor(h.dispWords) }}>{h.dispWords}</span>
            </div>
            <div style={{ fontSize: '8.5pt', color: '#64748b' }}>{h.inspctInsttNm} · 유효기간 {fmtYmd(h.applcBeDt)} ~ {fmtYmd(h.applcEnDt)}</div>
            {fails.length > 0 && printItems(md?.docId, fails)}
          </div>
        );
      })}
    </div>
  );

  // ───── 상단 액션 바 상태 ─────
  const refreshBusy = selectedElev ? apiLoading : (siteReportLoading || siteRefreshing);
  const refreshDisabled = selectedElev
    ? (apiLoading || !selectedElev.elevatorNo)
    : (elevsLoading || siteReportLoading || siteRefreshing || elevators.length === 0);
  const printDisabled = selectedElev
    ? (apiLoading || history.length === 0)
    : (siteReportLoading || unitRows.length === 0);
  const lastReportSync = siteReportRows.reduce((m: string | null, r: any) => {
    const t = r.latest?.updated_at || null;
    return t && (!m || t > m) ? t : m;
  }, null as string | null);

  return (
    <>
      <style>{`
        @keyframes insSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .ins-print { display: none; }
        @media print {
          @page { size: A4; margin: 12mm; }
          body { padding-left: 0 !important; background: #fff !important; }
          .ins-screen { display: none !important; }
          .ins-print { display: block !important; color: #0f172a; font-family: 'Pretendard', 'Malgun Gothic', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>

      {printMode === 'elev' && selectedElev ? printElev : selectedSite ? printSite : null}

      <div className="ins-screen lf-inspt" style={{ background: LF.bg, minHeight: '100vh', paddingBottom: 120, color: LF.text }}>
        {/* 헤더 — PageHeader 와 같은 .lfh 구조 (전 메뉴 헤더 버튼 통일 After) */}
        <header className="lfh">
          <div className="lfh-in" style={{ '--lfh-max': '920px' } as CSSProperties}>
            {selectedElev ? (
              <button
                type="button"
                className="lfh-back"
                aria-label="뒤로 — 지적사항"
                onClick={resetElevView}
              >
                <HeaderIcon name="chevl" size={16} />
                <span className="lbl">지적사항</span>
              </button>
            ) : null}
            <div className="lfh-t">
              <div className="lfh-eb">{selectedSite ? '검사 지적사항' : '안전검사 · 지적사항'}</div>
              <div className="lfh-h1row">
                <PageTitleLogo size={26} />
                <div className="lfh-h1">
                  {selectedSite ? siteName : '검사 관리'}{selectedElev ? ` · ${unitLabel(selectedElev)}` : ''}
                </div>
              </div>
            </div>
            {!selectedSite && (
              <div className="lfh-acts">
                <HeaderButton
                  variant="secondary"
                  onClick={() => loadOverview()}
                  disabled={overviewLoading}
                  aria-label="검사 예정 목록 새로고침"
                  icon={
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transformOrigin: 'center', animation: overviewLoading ? 'insSpin 0.8s linear infinite' : 'none' }}>
                      <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
                    </svg>
                  }
                >
                  새로고침
                </HeaderButton>
              </div>
            )}
            {selectedSite && !selectedElev && (
              <div className="lfh-acts">
                <HeaderButton
                  variant="secondary"
                  onClick={resetSiteView}
                >현장 변경</HeaderButton>
              </div>
            )}
          </div>
        </header>

        {/* 상단 액션 바 (현장 전체 · 호기 상세 공통) */}
        {selectedSite && (
          <div style={{ background: LF.surface, borderBottom: `1px solid ${LF.border}` }}>
            <div style={{ maxWidth: 920, margin: '0 auto', padding: '10px 16px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: C.inkDim, marginBottom: 8 }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: apiError ? '#B42318' : (apiLoading || siteReportLoading || siteRefreshing) ? '#B45309' : '#2B4257' }} />
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {selectedElev
                    ? (apiLoading ? '조회 중...'
                      : apiError ? '조회 실패 · 새로고침으로 다시 시도'
                      : dataSource === 'api' ? '방금 최신 정보를 가져왔어요'
                      : dataSource === 'cache' ? `저장된 데이터${lastSyncedAt ? ` · ${new Date(lastSyncedAt).toLocaleDateString('ko-KR')} 기준` : ''}`
                      : `승강기번호 ${selectedElev.elevatorNo || '없음'}`)
                    : ((elevsLoading || siteReportLoading) ? (reportProgress || '검사 이력을 불러오는 중...')
                      : siteRefreshing ? (reportProgress || '최신 검사이력 확인 중...')
                      : lastReportSync ? `저장된 데이터 · ${new Date(lastReportSync).toLocaleDateString('ko-KR')} 기준`
                      : unitRows.length > 0 ? '검사 이력 준비됨'
                      : elevators.length === 0 ? '등록된 호기 없음'
                      : '검사 이력 없음')}
                </span>
                <span style={{ marginLeft: 'auto', color: C.inkFaint, flexShrink: 0 }}>
                  {selectedElev ? (selectedElev.elevatorNo ? `No. ${selectedElev.elevatorNo}` : '') : `승강기 ${unitRows.length}대`}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: 8 }}>
                <button
                  onClick={() => (selectedElev ? handleElevClick(selectedElev, true) : loadSiteReport(selectedSite, elevators, true))}
                  disabled={refreshDisabled}
                  style={{
                    height: 44, borderRadius: 12, border: `1px solid ${LF.accentLine}`, background: LF.accentSoft, color: 'var(--lf-insp-accent-fg)',
                    fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, whiteSpace: 'nowrap',
                    cursor: refreshDisabled ? 'default' : 'pointer', opacity: refreshDisabled ? 0.55 : 1,
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transformOrigin: 'center', animation: refreshBusy ? 'insSpin 0.8s linear infinite' : 'none' }}>
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
                  </svg>
                  새로고침
                </button>
                <button
                  onClick={() => doPrint(selectedElev ? 'elev' : 'site')}
                  disabled={printDisabled}
                  style={{
                    height: 44, borderRadius: 12, border: 'none', background: 'var(--lf-insp-accent-fill)', color: '#fff',
                    fontSize: 14, fontWeight: 800, boxShadow: '0 4px 12px rgba(43,66,87,0.22)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, whiteSpace: 'nowrap',
                    cursor: printDisabled ? 'default' : 'pointer', opacity: printDisabled ? 0.5 : 1,
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <path d="M6 9V2h12v7" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" />
                  </svg>
                  인쇄 · PDF 저장
                </button>
              </div>
            </div>
          </div>
        )}

        <main className="lf-inspt-main">
          {selectedSite && dirtyCount > 0 && (
            <div style={{ ...card, background: 'var(--lf-warn-soft)', borderColor: 'var(--lf-warn-line)', padding: '10px 12px 10px 14px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--lf-warn-text)', minWidth: 0 }}>저장하지 않은 체크/비고 {dirtyCount}건</span>
              <button
                onClick={saveAllDirty}
                disabled={!!savingRow}
                style={{ marginLeft: 'auto', height: 34, padding: '0 12px', borderRadius: 9, border: 'none', background: 'var(--lf-insp-accent-fill)', color: '#fff', fontSize: 13, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0, boxShadow: '0 3px 8px rgba(43,66,87,0.22)', opacity: savingRow ? 0.6 : 1 }}
              >모두 저장 ({dirtyCount})</button>
            </div>
          )}
          {needsMigration && (
            <div style={{ ...card, background: 'var(--lf-warn-soft)', borderColor: 'var(--lf-warn-line)', padding: '12px 14px', marginBottom: 14, fontSize: 12.5, color: 'var(--lf-warn-text)' }}>
              체크/비고 저장용 컬럼이 아직 없어요. Supabase SQL Editor에서 한 번 실행해 주세요:
              <code style={{ display: 'block', marginTop: 6, background: 'var(--lf-surface)', padding: '6px 8px', borderRadius: 6, color: 'var(--lf-text)' }}>
                alter table safety_inspections add column if not exists item_checks jsonb default &apos;{'{}'}&apos;::jsonb;
              </code>
            </div>
          )}

          {/* ── 현장 선택 전 ── */}
          {!selectedSite && (
            <div className="home-wrap">
              {/* 상단 2탭 알약 [현황·조건부 | 검사 일정] — 점검 탭의 [점검 | 일정] 과 같은 .lf-subtabs 세그먼트 */}
              <div className="lf-subtabs" role="tablist" aria-label="현황·조건부 · 검사 일정">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mainTab === 'status'}
                  className={`lf-subtab${mainTab === 'status' ? ' on' : ''}`}
                  onClick={() => switchMainTab('status')}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 4.5H7.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2H15" />
                    <rect x="9" y="2.8" width="6" height="3.6" rx="1.2" />
                    <path d="m8.8 13.2 2 2 4.2-4.2" />
                  </svg>
                  <span>현황·조건부</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mainTab === 'schedule'}
                  className={`lf-subtab${mainTab === 'schedule' ? ' on' : ''}`}
                  onClick={() => switchMainTab('schedule')}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
                    <path d="M3.5 9.8h17M8 3.2v3.6M16 3.2v3.6" />
                    <circle cx="8.6" cy="14" r="1.05" fill="currentColor" stroke="none" />
                    <circle cx="12.4" cy="14" r="1.05" fill="currentColor" stroke="none" />
                  </svg>
                  <span>검사 일정</span>
                </button>
              </div>

              {mainTab === 'schedule' ? (
                <div data-inspect-tab="schedule">
                  {userInfo ? (
                    <ScheduleTab
                      userInfo={userInfo}
                      elevators={schedElevators}
                      sites={sites}
                      companyTeams={schedTeams}
                      initYear={schedInitYear}
                      initMonth={schedInitMonth}
                      kindScope="exam"
                    />
                  ) : (
                    <div style={{ ...card, padding: 48, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>검사 일정을 불러오는 중...</div>
                  )}
                </div>
              ) : (
              <div data-inspect-tab="status">
              <SearchBar
                value={siteSearch}
                onChange={setSiteSearch}
                placeholder="현장명 · 주소로 검색해 지적사항 보기"
              />
              {siteSearch && (
                <div style={{ ...card, marginTop: 8, overflow: 'hidden' }}>
                  {filteredSites.length === 0 && <div style={{ padding: 28, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>검색 결과가 없습니다</div>}
                  {filteredSites.map((s: any, i: number) => (
                    <button key={s.id} onClick={() => handleSiteClick(s)} style={{
                      width: '100%', textAlign: 'left', padding: '13px 16px', background: 'none', border: 'none', borderTop: i ? `1px solid ${C.bg}` : 'none',
                      fontSize: 14, fontWeight: 600, color: C.ink, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8,
                    }}>
                      <span style={{ color: C.inkFaint }}>{Icon.building(15)}</span>
                      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <span>{s.siteName || s.name}</span>
                        {s.address && <span style={{ ...sub, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.address}</span>}
                      </span>
                      {s.teamName && <span style={{ ...sub, marginLeft: 'auto', flexShrink: 0 }}>{s.teamName}</span>}
                    </button>
                  ))}
                </div>
              )}

              {/* 요약 타일 3종 — 기한초과 / 30일 이내 / 90일 이내 (서로 겹치지 않는 3구간, 합 = 전체). 누르면 해당 조건만, 다시 누르면 전체 */}
              <div className="tiles">
                {([
                  ['overdue', '기한초과', overdueCount, '기한이 지났어요'],
                  ['d30', '30일 이내', d30Count, 'D-1 ~ 30'],
                  ['d90', '90일 이내', d90Count, 'D-31 ~ 90'],
                ] as const).map(([key, label, count, subText]) => {
                  const active = overviewFilter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOverviewFilter(active ? 'all' : key)}
                      aria-pressed={active}
                      className={`tile ${key}${active ? ' on' : ''}`}
                    >
                      <span className="tl">{label}</span>
                      <span className="tn">{count}<span className="tu">대</span></span>
                      <span className="td">{subText}</span>
                    </button>
                  );
                })}
              </div>

              <div className="sumline">
                <b>{overviewFilter === 'all' ? '검사 예정' : overviewFilterLabel} {overviewFiltered.length}대</b>
                <span>· {siteGroups.length}개 현장</span>
                {overviewFilter !== 'all' && (
                  <button type="button" className="sumline-clear" onClick={() => setOverviewFilter('all')}>전체 보기</button>
                )}
                <span className="hint">현장을 누르면 호기가 펼쳐져요</span>
              </div>

              <div className="sechead">
                <b>현장별 검사 예정</b>
                <span className="cnt">{siteGroups.length}곳</span>
                {siteGroups.length > 0 && (
                  <button type="button" className="link" onClick={toggleAllSites} aria-pressed={allSitesOpen}>
                    {allSitesOpen ? '모두 접기' : '모두 펼치기'}
                  </button>
                )}
              </div>

              {overviewLoading && <div className="empty-card">불러오는 중...</div>}
              {!overviewLoading && overviewList.length === 0 && (
                <div className="empty-card">90일 이내 예정된 검사가 없습니다</div>
              )}
              {!overviewLoading && overviewList.length > 0 && siteGroups.length === 0 && (
                <div className="empty-card">해당하는 검사가 없습니다</div>
              )}
              {!overviewLoading && siteGroups.length > 0 && (
                <div className="sites">
                  {siteGroups.map((g) => {
                    const open = !!openSites[g.siteId];
                    const rep = g.units[0];
                    const subText = g.units.length > 1
                      ? `${g.units.length}대 · ${unitLabel(rep.elev)} 외 ${g.units.length - 1}대`
                      : `1대 · ${unitLabel(rep.elev)}`;
                    return (
                      <article key={g.siteId} className={`scard${open ? ' open' : ''}`}>
                        <button
                          type="button"
                          className="shead"
                          aria-expanded={open}
                          onClick={() => setOpenSites((prev) => ({ ...prev, [g.siteId]: !prev[g.siteId] }))}
                        >
                          <span className={`sbar ${g.badgeCls}`} />
                          <span className="smain">
                            <span className="sname">{g.siteName}</span>
                            <span className="ssub">{subText}</span>
                          </span>
                          <span className={`pill ${g.badgeCls}`}>{g.badge}</span>
                          <svg className="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
                        </button>
                        {open && (
                          <div className="sbody">
                            {g.units.map((r: any) => {
                              const diff = r.dday.diffDays ?? 0;
                              const dueDateStr = ymdDash(r.elev.dueDate);
                              return (
                                <button key={r.elev.id} type="button" className="urow" onClick={() => goToElevator(r.site, r.elev)}>
                                  <span className="ul">{unitLabel(r.elev)}</span>
                                  <span className="ud">{dueDateStr ? `${dueDateStr} ${diff < 0 ? '만료' : '예정'}` : ''}</span>
                                  <span className={`pill ${ddayCls(diff)}`}>{diff < 0 ? '기한초과' : `D-${diff}`}</span>
                                  <span className="uarr" aria-hidden>›</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
              </div>
              )}
            </div>
          )}

          {/* ── 현장 지적사항 ── */}
          {selectedSite && !selectedElev && (
            <>
              {(elevsLoading || siteReportLoading) && (
                <div style={{ ...card, padding: 40, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>{reportProgress || '검사 이력을 불러오는 중...'}</div>
              )}
              {!elevsLoading && !siteReportLoading && elevators.length === 0 && (
                <div style={{ ...card, padding: 40, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>등록된 호기가 없습니다</div>
              )}

              {!elevsLoading && !siteReportLoading && unitRows.length > 0 && (
                <>
                  {/* 요약 */}
                  <div className="summary">
                    <div className="stats">
                      <div><div className="st-k">전체 호기</div><div className="st-v">{unitRows.length}<small>대</small></div></div>
                      <div><div className="st-k">조건부·불합격</div><div className={`st-v${condRows.length ? ' warn' : ''}`}>{condRows.length}<small>대</small></div></div>
                      <div><div className="st-k">지적 처리</div><div className="st-v navy">{doneItems}<small>/{totalItems}</small></div></div>
                      <div><div className="st-k">남은 항목</div><div className={`st-v${totalItems - doneItems ? ' danger' : ''}`}>{totalItems - doneItems}<small>건</small></div></div>
                    </div>
                    {totalItems > 0 && (
                      <div className="prog"><i style={{ width: `${(doneItems / totalItems) * 100}%` }} /></div>
                    )}
                  </div>

                  {/* 필터 */}
                  <div className="filters">
                    {([['open', '미처리', condRows.filter((r) => r.done < r.fails.length).length], ['done', '처리완료', condRows.filter((r) => r.done === r.fails.length).length], ['all', '전체', condRows.length]] as const).map(([k, label, n]) => (
                      <button key={k} type="button" className={`fchip${condFilter === k ? ' on' : ''}`} onClick={() => { keepOpenRef.current = new Set(); setUnitOpen({}); setCondFilter(k); }}>
                        <b>{label}</b> <span className="n">{n}</span>
                      </button>
                    ))}
                    <button type="button" className="allunits" onClick={() => setShowAllUnits((v) => !v)}>
                      전체 호기 보기 {showAllUnits ? '▴' : '▾'}
                    </button>
                  </div>

                  {/* 전체 호기 (펼침) */}
                  {showAllUnits && (
                    <div className="allunits-card">
                      {unitRows.map((r) => (
                        <button key={r.elev.id} type="button" className="unit-chip" onClick={() => handleElevClick(r.elev)}>
                          <span className={`udot ${pillCls(r.latest?.disp_words)}`} />
                          {unitLabel(r.elev)}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* 지적사항 — 첫 호기 카드만 펼침, 나머지는 한 줄 아코디언 */}
                  <div className="units">
                    {shownCond.map((r, idx) => renderUnit(r, idx))}
                    {shownCond.length === 0 && (
                      <div className="empty-card">
                        {condRows.length === 0 ? '조건부·불합격 지적사항이 없습니다' : condFilter === 'open' ? '모든 지적사항을 처리했어요' : '해당 항목이 없습니다'}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {/* ── 호기 상세 ── */}
          {selectedSite && selectedElev && (
            <div style={{ display: 'grid', gap: 12 }}>
              {selectedElev.installationPlace && (
                <div style={{ ...sub, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <span>설치장소 · {selectedElev.installationPlace}</span>
                </div>
              )}
              {apiLoading && <div style={{ ...card, padding: 40, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>검사이력 조회 중...</div>}
              {apiError && <div style={{ ...card, padding: 14, background: 'var(--lf-danger-soft)', borderColor: 'var(--lf-danger-line)', color: 'var(--lf-danger-text)', fontSize: 13 }}>{apiError}</div>}
              {!apiLoading && !apiError && history.length === 0 && <div style={{ ...card, padding: 40, textAlign: 'center', color: C.inkFaint, fontSize: 13 }}>검사이력이 없습니다</div>}

              {!apiLoading && history.map((h, i) => {
                const key = `${selectedElev.id}_${h.inspctDe}`;
                const md = memos[key] || { memo: '', status: '미대응' };
                const fails = failList.filter((f) => f.examYmd === h.inspctDe);
                const rowId = md.docId;
                const done = fails.filter((f, fi) => getCheck(rowId, itemKey(f, fi)).done).length;
                return (
                  <article key={i} className="ucard open">
                    <div className="uhead hhead">
                      <span className="uhl">
                        <span className="uhr1">
                          <span className="un">{fmtYmd(h.inspctDe)}</span>
                          {chip(h.dispWords)}
                        </span>
                        <span className="udt">{h.inspctKindNm}</span>
                      </span>
                      <span className="uhr2">
                        {rowId && dirty[rowId] && (
                          <button type="button" className="usave" onClick={() => saveRowChecks(rowId, fails.length)} disabled={savingRow === rowId}>
                            {savingRow === rowId ? '저장 중' : '저장'}
                          </button>
                        )}
                        {fails.length > 0 && <span className={`pr${done === fails.length ? ' all' : ''}`}>{done}/{fails.length}</span>}
                      </span>
                    </div>
                    <div className="hinfo">{h.inspctInsttNm} · 유효기간 {fmtYmd(h.applcBeDt)} ~ {fmtYmd(h.applcEnDt)}</div>
                    {fails.length > 0 && (
                      <div className="ubody">
                        {fails.map((f, fi) => renderItem(rowId, f, fi))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </main>
      </div>

      <div className="ins-screen">
        <TabBar active="inspect" />
      </div>
    </>
  );
}
