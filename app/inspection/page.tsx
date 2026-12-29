'use client';

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import InspectionSubtabs from '@/components/inspection-calendar/InspectionSubtabs';
import PageHeader from '@/components/ui/PageHeader';
import FilterChips from '@/components/ui/FilterChips';
import SearchBar from '@/components/ui/SearchBar';
import UiButton from '@/components/ui/UiButton';
import PdfmIcon from '@/components/ui/PdfmIcon';
import { displaySiteName } from '@/lib/site-name';
import { LF, LFH } from '@/lib/ui-tokens';
import { NV, todayStr } from '@/components/inspection-calendar/util';
import { useBackClose } from '@/lib/useBackClose';
import { useToast } from '@/components/ui/UiFeedbackProvider';

interface UserInfo {
  uid: string;
  name: string;
  companyId: string;
  companyDisplayName: string;
  role: string;
  superAdmin: boolean;
  team: string;
}

interface Team {
  id: string;
  name: string;
}

interface SiteRow {
  id: string;
  name: string;
  address: string;
  team: string;
  lat: number | null;
  lng: number | null;
  elevatorCount: number;
  managerName: string;
  phone: string;
}

interface ElevatorRow {
  id: string;
  siteId: string;
  dong: string;      // 없으면 '동 미지정'
  hogiNo: string;     // 예: '1호기'
  installationPlace: string;
}

interface UnitInspection {
  elevatorId: string;
  completed: boolean;
  completedBy?: string;
  completedAt?: string;
  inspectionDate?: string;
}

interface NoteRow {
  note: string;
  inspectionDate?: string;
}

/** 리포트 미리보기 모달에 보여줄 현장별 행 */
interface ReportTarget {
  id: string;
  name: string;
  address: string;
  done: number;
  total: number;
  note: string;
}

// 헤더 월 이동 버튼 — 터치 타깃 44px
const monthNavBtn: React.CSSProperties = {
  width: 44, height: 44, borderRadius: 10, border: 'none', background: 'transparent',
  color: NV.inkSoft, fontSize: 22, fontWeight: 800, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
};

const MONTHS = ['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];

export default function InspectionPage() {
  const router = useRouter();
  const lfToast = useToast();
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const [teams, setTeams] = useState<Team[]>([]);
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [elevators, setElevators] = useState<ElevatorRow[]>([]);
  const [filterTeam, setFilterTeam] = useState('전체');

  // ✅ 현장 상태 필터 — 'all' 전체 · 'done' 전체완료 현장만 · 'todo' 미완료 현장만
  const [statusFilter, setStatusFilter] = useState<'all' | 'done' | 'todo'>('all');

  // 점검 ↔ 일정 화면을 오갈 때 ?y=&m= 으로 보던 달을 유지한다
  const [initYM] = useState(() => {
    const d = new Date();
    if (typeof window === 'undefined') return { y: d.getFullYear(), m: d.getMonth() + 1 };
    const q = new URLSearchParams(window.location.search);
    const y = Number(q.get('y') || 0), m = Number(q.get('m') || 0);
    return {
      y: y >= 2000 && y <= 2100 ? y : d.getFullYear(),
      m: m >= 1 && m <= 12 ? m : d.getMonth() + 1,
    };
  });
  const [year, setYear] = useState(initYM.y);
  const [month, setMonth] = useState(initYM.m);

  // 바뀐 달을 주소창 ?y=&m= 에도 반영 (새로고침·서브탭 링크가 같은 달을 보도록)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    if (q.get('y') === String(year) && q.get('m') === String(month)) return;
    q.set('y', String(year));
    q.set('m', String(month));
    window.history.replaceState(null, '', `${window.location.pathname}?${q.toString()}`);
  }, [year, month]);

  // elevator_id -> UnitInspection
  const [rawUnits, setRawUnits] = useState<Record<string, UnitInspection>>({});
  // 승강기 정보가 없는 현장은 site_id + unit_no 로 저장된다 → { site_id: { 순번: 기록 } }
  const [legacyUnits, setLegacyUnits] = useState<Record<string, Record<number, UnitInspection>>>({});
  const [noteMap, setNoteMap] = useState<Record<string, NoteRow>>({});

  const [mapReady, setMapReady] = useState(false);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapObjRef = useRef<any>(null);
  const overlaysRef = useRef<any[]>([]);
  const boundsFitSiteIdsRef = useRef<string>(''); // ✅ 지도 확대 유지용: 이전에 범위를 맞춘 현장 목록 저장
  const renderMarkersRef = useRef<() => void>(() => {});

  const [selectedSite, setSelectedSite] = useState<SiteRow | null>(null);
  const [panelUnits, setPanelUnits] = useState<UnitInspection[]>([]);
  const [panelNote, setPanelNote] = useState('');
  const [panelDate, setPanelDate] = useState('');
  const [panelSaving, setPanelSaving] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<any>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2600);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const [reportGenerating, setReportGenerating] = useState(false);
  const [reportPreviewOpen, setReportPreviewOpen] = useState(false);
  const [reportPreviewImg, setReportPreviewImg] = useState('');
  const [reportPreviewCanvasSize, setReportPreviewCanvasSize] = useState({ width: 0, height: 0 });
  const [reportPreviewMonthLabel, setReportPreviewMonthLabel] = useState({ year: 0, month: 0 });
  const [reportTargets, setReportTargets] = useState<ReportTarget[]>([]);
  const [reportSaving, setReportSaving] = useState(false);
  const [reportSwitching, setReportSwitching] = useState(false);

  // ✅ 같은 위치(좌표/근접 픽셀)에 여러 현장이 묶여 있을 때 선택 목록으로 띄울 state
  const [siteGroupChoices, setSiteGroupChoices] = useState<SiteRow[] | null>(null);

  // 🔍 현장 검색
  const [siteSearchQuery, setSiteSearchQuery] = useState('');
  const [showSearchResults, setShowSearchResults] = useState(false);

  // ── 인증 ──────────────────────────────────────
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }
      const { data: userData, error } = await supabase
        .from('users')
        .select('name, company_id, company_display_name, role, super_admin, team')
        .eq('id', session.user.id)
        .single();
      if (error || !userData) { router.push('/login'); return; }
      const admin = userData.role === 'admin' || userData.super_admin === true;
      setUserInfo({
        uid: session.user.id,
        name: userData.name || '',
        companyId: userData.company_id || '',
        companyDisplayName: userData.company_display_name || '',
        role: userData.role || 'member',
        superAdmin: userData.super_admin === true,
        team: userData.team || '',
      });
      setIsAdmin(admin);
      setLoading(false);
    };
    init();
  }, [router]);

  // ── 팀 목록 ──────────────────────
  useEffect(() => {
    if (!userInfo || !isAdmin) return;
    const loadTeams = async () => {
      const { data } = await supabase.from('teams')
        .select('id, name').eq('company_id', userInfo.companyId).order('name');
      setTeams((data || []).map((t: any) => ({ id: t.id, name: t.name || '' })));
    };
    loadTeams();
  }, [userInfo, isAdmin]);

  // ── 현장 목록 ──────────────────────
  useEffect(() => {
    if (!userInfo) return;
    const loadSites = async () => {
      const build = () => {
        let q = supabase.from('sites')
          .select('id, site_name, name, address, team, lat, lng, elevator_count, manager_name, phone')
          .eq('company_id', userInfo.companyId)
          .order('name').order('id');
        if (!isAdmin) q = q.eq('team', userInfo.team);
        return q;
      };
      // 1회 1,000행 제한 → 끝까지 나눠 받기
      const rows: any[] = [];
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await build().range(from, from + PAGE - 1);
        if (error) { console.error(error); break; }
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      setSites(rows.map((s: any) => ({
        id: s.id,
        name: displaySiteName(s),   // 표시명 공통 규칙 — site_name → name → (현장명 없음 · ID …)
        address: s.address || '',
        team: s.team || '',
        lat: s.lat,
        lng: s.lng,
        elevatorCount: s.elevator_count || 0,
        managerName: s.manager_name || '',
        phone: s.phone || '',
      })));
    };
    loadSites();
  }, [userInfo, isAdmin]);

  // ── 승강기(호기) 목록 로드: elevators 테이블에서 실제 동/호기 정보 ──
  //  · 현장 id 를 한 번에 .in() 에 넣으면 주소가 길어져 조회가 통째로 실패한다 → 150곳씩 나눠 조회
  //  · Supabase 는 1회 1,000행까지만 응답 → 1,000대 단위로 끝까지 받아온다
  //    (이 처리가 없으면 1,000대 이후 현장은 "승강기 미등록 현장"이 되어 점검완료가 저장되지 않았다)
  useEffect(() => {
    if (!userInfo || sites.length === 0) return;   // ✅ sites가 로드된 뒤에 실행
    const loadElevators = async () => {
      const siteIds = sites.map(s => s.id);
      const rows: any[] = [];
      const PAGE = 1000;
      for (let i = 0; i < siteIds.length; i += 150) {
        const chunk = siteIds.slice(i, i + 150);
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase
            .from('elevators')
            .select('id, site_id, dong, hogi_no, installation_place')
            .in('site_id', chunk)   // ✅ company_id 대신 site_id 기준으로 조회 (누락 방지)
            .order('id')
            .range(from, from + PAGE - 1);
          if (error) { console.error(error); break; }
          rows.push(...(data || []));
          if (!data || data.length < PAGE) break;
        }
      }
      setElevators(rows.map((e: any) => ({
        id: e.id,
        siteId: e.site_id,
        dong: e.dong || '동 미지정',
        hogiNo: e.hogi_no || '',
        installationPlace: e.installation_place || '',
      })));
    };
    loadElevators();
  }, [userInfo, sites]);   // ✅ sites가 바뀔 때도 다시 불러오도록 의존성 추가


  const filteredSites = isAdmin && filterTeam !== '전체'
    ? sites.filter(s => s.team === filterTeam)
    : sites;

  // ── 현장별 승강기 그룹 (동 -> 호기 배열), 정렬 포함 ──
  const elevatorsBySite = useMemo(() => {
    const map: Record<string, ElevatorRow[]> = {};
    elevators.forEach(e => {
      if (!map[e.siteId]) map[e.siteId] = [];
      map[e.siteId].push(e);
    });
    const getHogiNum = (h: string) => parseInt((h || '').replace(/[^0-9]/g, '') || '0');
    Object.values(map).forEach(arr => {
      arr.sort((a, b) => {
        if (a.dong !== b.dong) return a.dong.localeCompare(b.dong, 'ko', { numeric: true });
        return getHogiNum(a.hogiNo) - getHogiNum(b.hogiNo);
      });
    });
    return map;
  }, [elevators]);

  // 승강기 정보가 아예 없는 현장(=엘리베이터 정보 미등록)은 elevator_count만큼
  // 가짜 호기로 대체해서 지도 마커/통계가 깨지지 않게 함
  const siteUnitsBase = useMemo(() => {
    const map: Record<string, ElevatorRow[]> = {};
    sites.forEach(site => {
      const real = elevatorsBySite[site.id];
      if (real && real.length > 0) {
        map[site.id] = real;
      } else {
        const count = Math.max(site.elevatorCount || 1, 1);
        map[site.id] = Array.from({ length: count }, (_, i) => ({
          id: `virtual-${site.id}-${i + 1}`,
          siteId: site.id,
          dong: '동 미지정',
          hogiNo: `${i + 1}호기`,
          installationPlace: '',
        }));
      }
    });
    return map;
  }, [sites, elevatorsBySite]);

  // ── 선택된 월의 호기별 점검 기록 + 비고 로드 ──
  //  ① Supabase 는 한 번에 1,000행까지만 돌려준다 → 1,000행 단위로 끝까지 나눠 받기
  //     (이 처리가 없어서, 호기가 많은 회사는 뒤쪽 현장 기록이 아예 안 읽혔다)
  //  ② 승강기 정보가 없는 현장은 unit_no(순번) 방식으로 저장된다 → 그 행도 같이 읽는다
  const loadInspections = useCallback(async () => {
    if (!userInfo) return;
    const PAGE = 1000;
    const fetchAll = async (build: () => any) => {
      const rows: any[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await build().range(from, from + PAGE - 1);
        if (error) return { rows, error };
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      return { rows, error: null as any };
    };

    const [unitsAll, notesAll] = await Promise.all([
      fetchAll(() => supabase.from('site_inspection_units').select('*')
        .eq('company_id', userInfo.companyId).eq('year', year).eq('month', month)
        .order('site_id').order('unit_no', { ascending: true, nullsFirst: true })),
      // ✅ inspection_date 도 같이 읽어 둔다 — 비고만 저장할 때 기존 점검일을 덮어쓰지 않기 위해
      fetchAll(() => supabase.from('site_inspections').select('site_id, note, inspection_date')
        .eq('company_id', userInfo.companyId).eq('year', year).eq('month', month)
        .order('site_id')),
    ]);
    if (unitsAll.error) console.error(unitsAll.error);

    const raw: Record<string, UnitInspection> = {};
    const legacy: Record<string, Record<number, UnitInspection>> = {};
    unitsAll.rows.forEach((r: any) => {
      const info: UnitInspection = {
        elevatorId: r.elevator_id,
        completed: r.completed === true,
        completedBy: r.completed_by,
        completedAt: r.completed_at,
        inspectionDate: r.inspection_date,
      };
      if (r.elevator_id) {
        raw[r.elevator_id] = info;
      } else if (r.site_id && r.unit_no) {
        // 승강기 미등록 현장의 unit_no 행 → 현장 안 순번으로 보관
        (legacy[r.site_id] = legacy[r.site_id] || {})[Number(r.unit_no)] = { ...info, elevatorId: `unit-${r.site_id}-${r.unit_no}` };
      }
    });
    setRawUnits(raw);
    setLegacyUnits(legacy);

    const notes: Record<string, NoteRow> = {};
    notesAll.rows.forEach((r: any) => { notes[r.site_id] = { note: r.note || '', inspectionDate: r.inspection_date || '' }; });
    setNoteMap(notes);
  }, [userInfo, year, month]);

  useEffect(() => { loadInspections(); }, [loadInspections]);

  // ── 현장별 호기 배열 (완료 상태 병합) ──
  //   승강기가 등록된 현장 : elevator_id 로 매칭
  //   승강기가 없는 현장   : unit_no(순번) 로 매칭 — 이걸 안 하면 저장해도 "미완료"로 다시 보였다
  const inspectionUnitsMap = useMemo(() => {
    const map: Record<string, UnitInspection[]> = {};
    sites.forEach(site => {
      const base = siteUnitsBase[site.id] || [];
      const leg = legacyUnits[site.id] || {};
      map[site.id] = base.map((e, i) => {
        const hit = rawUnits[e.id] || (e.id.startsWith('virtual-') ? leg[i + 1] : undefined);
        return hit ? { ...hit, elevatorId: e.id } : { elevatorId: e.id, completed: false };
      });
    });
    return map;
  }, [sites, siteUnitsBase, rawUnits, legacyUnits]);

  // 현장 상태별 통계 — 칩 라벨·카운트와 실제 표시가 일치하도록 '현장 수' 기준으로 센다
  const siteStats = useMemo(() => {
    let doneSites = 0, todoSites = 0;
    filteredSites.forEach(site => {
      const units = inspectionUnitsMap[site.id] || [];
      const total = units.length;
      const done = units.filter(u => u.completed).length;
      if (total > 0 && done === total) doneSites += 1; else todoSites += 1;
    });
    return { doneSites, todoSites };
  }, [filteredSites, inspectionUnitsMap]);

  // ✅ '완료' 칩 = 전체완료된 현장만 · '미완료' 칩 = 아직 덜 끝난 현장만
  const mapSites = useMemo(() => {
    if (statusFilter === 'all') return filteredSites;
    return filteredSites.filter(site => {
      const units = inspectionUnitsMap[site.id] || [];
      const total = units.length;
      const done = units.filter(u => u.completed).length;
      const complete = total > 0 && done === total;
      return statusFilter === 'done' ? complete : !complete;
    });
  }, [filteredSites, inspectionUnitsMap, statusFilter]);

  // ── 지도에 좌표가 없어 마커가 안 찍히는 현장 (상태 필터 반영) ──
  const noCoordSites = useMemo(
    () => mapSites.filter(s => s.lat == null || s.lng == null),
    [mapSites]
  );

  // ── 현장 검색 결과 (이름/주소 매칭, 최대 8개) ──
  const searchResults = useMemo(() => {
    const q = siteSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return filteredSites
      .filter(s =>
        s.name?.toLowerCase().includes(q) ||
        s.address?.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [siteSearchQuery, filteredSites]);

  // ── 카카오맵 SDK 스크립트 로드 ──
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as any;
    if (w.kakao && w.kakao.maps) { setMapReady(true); return; }
    const script = document.createElement('script');
    script.src = `//dapi.kakao.com/v2/maps/sdk.js?appkey=${process.env.NEXT_PUBLIC_KAKAO_MAP_KEY}&autoload=false`;
    script.onload = () => { w.kakao.maps.load(() => setMapReady(true)); };
    document.head.appendChild(script);
  }, []);

  // ── 지도 최초 1회 생성 (줌 컨트롤 추가) ──
  useEffect(() => {
    if (!mapReady || !mapContainerRef.current || mapObjRef.current) return;
    const w = window as any;
    mapObjRef.current = new w.kakao.maps.Map(mapContainerRef.current, {
      center: new w.kakao.maps.LatLng(36.5, 127.8),
      level: 12,
    });
    const zoomControl = new w.kakao.maps.ZoomControl();
    mapObjRef.current.addControl(zoomControl, w.kakao.maps.ControlPosition.RIGHT);

    // ✅ 지도 클릭 시 검색 드롭다운 닫기
    w.kakao.maps.event.addListener(mapObjRef.current, 'click', () => {
      setShowSearchResults(false);
    });
  }, [mapReady, loading]);

  // ── 현장/점검현황·줌/이동이 바뀔 때마다 마커 갱신 (화면 픽셀거리 기준 클러스터링) ──
  useEffect(() => {
    if (!mapReady || !mapObjRef.current) return;
    const w = window as any;

    // 라벨(말풍선)이 겹치지 않도록 할 기준 픽셀 거리. 값이 클수록 더 많이 뭉쳐짐.
    const CLUSTER_PIXEL_THRESHOLD = 55;

    const renderMarkers = () => {
      overlaysRef.current.forEach(o => o.setMap(null));
      overlaysRef.current = [];

      const valid = mapSites.filter(s => s.lat != null && s.lng != null);
      if (valid.length === 0) return;

      const projection = mapObjRef.current.getProjection();
      const bounds = new w.kakao.maps.LatLngBounds();

      // 각 현장의 위경도를 "현재 화면 기준 픽셀 좌표"로 변환
      const points = valid.map(site => {
        const latlng = new w.kakao.maps.LatLng(site.lat, site.lng);
        const point = projection.containerPointFromCoords(latlng);
        // ✅ 지도 범위는 클러스터 대표점이 아니라 '모든 현장 좌표'로 잡는다
        //    (대표점만 넣으면 클러스터에 묶인 나머지 현장이 화면 밖으로 밀려났다)
        bounds.extend(latlng);
        return { site, point, latlng };
      });

      // 픽셀 거리가 가까운 것들을 그룹으로 묶는 단순 클러스터링
      const clusters: { site: SiteRow; point: any; latlng: any }[][] = [];
      points.forEach(p => {
        let placed = false;
        for (const cluster of clusters) {
          const anchor = cluster[0];
          const dx = anchor.point.x - p.point.x;
          const dy = anchor.point.y - p.point.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < CLUSTER_PIXEL_THRESHOLD) {
            cluster.push(p);
            placed = true;
            break;
          }
        }
        if (!placed) clusters.push([p]);
      });

      clusters.forEach(cluster => {
        const group = cluster.map(c => c.site);
        const first = group[0];
        const position = cluster[0].latlng;

        let total = 0, doneCount = 0;
        group.forEach(site => {
          const units = inspectionUnitsMap[site.id] || [];
          total += units.length;
          doneCount += units.filter(u => u.completed).length;
        });

        let color: string = NV.line; // 미점검
        let fg = 'var(--insp-pill-fg-line)';
        let badge = '';
        if (total > 0 && doneCount === total) {
          color = NV.ok;           // 전체완료
          fg = 'var(--insp-pill-fg-ok)';
          badge = '✅ ';
        } else if (doneCount > 0) {
          color = NV.warn;         // 일부완료
          fg = 'var(--insp-pill-fg-warn)';
          badge = `${doneCount}/${total} `;
        }

        const label = group.length > 1
          ? `${first.name} 외 ${group.length - 1}곳`
          : first.name;

        // ✅ innerHTML 대신 DOM API + textContent — 현장명에 <, >, & 가 있어도
        //    그대로 글자로만 표시된다 (사이트명 XSS 방지)
        const el = document.createElement('div');
        el.style.cursor = 'pointer';
        el.style.display = 'flex';
        el.style.flexDirection = 'column';
        el.style.alignItems = 'center';
        const pill = document.createElement('div');
        pill.style.cssText = `background:${color};color:${fg};font-size:11px;font-weight:700;padding:4px 9px;border-radius:9999px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.3);display:flex;align-items:center;gap:4px;`;
        pill.appendChild(document.createTextNode(`${badge}${label}`));
        if (group.length > 1) {
          pill.appendChild(document.createTextNode(' '));
          const cnt = document.createElement('span');
          cnt.style.cssText = 'background:rgba(255,255,255,.35);border-radius:9999px;padding:0 6px;font-size:10px;';
          cnt.textContent = String(group.length);
          pill.appendChild(cnt);
        }
        const tail = document.createElement('div');
        tail.style.cssText = `width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${color};margin-top:-1px;`;
        el.appendChild(pill);
        el.appendChild(tail);

        el.addEventListener('click', () => {
          if (group.length > 1) {
            setSiteGroupChoices(group);
          } else {
            const site = first;
            setSelectedSite(site);
            setPanelUnits((inspectionUnitsMap[site.id] || []).map(u => ({ ...u })));
            setPanelNote(noteMap[site.id]?.note || '');
            setPanelDate(todayStr());   // ✅ 로컬(KST) 오늘 — toISOString 은 새벽에 어제 날짜가 됐다
          }
        });

        const overlay = new w.kakao.maps.CustomOverlay({
          position,
          content: el,
          yAnchor: 1.3,
        });
        overlay.setMap(mapObjRef.current);
        overlaysRef.current.push(overlay);
      });

      mapObjRef.current.relayout();

      // ✅ 실제로 "표시되는 현장 목록"이 바뀌었을 때만 지도 범위를 재조정한다.
      //    점검 완료 상태만 바뀐 경우(체크 후 저장)에는 사용자가 맞춰둔 줌/위치를 그대로 유지.
      const currentSiteIds = valid.map(s => s.id).sort().join(',');
      if (currentSiteIds !== boundsFitSiteIdsRef.current) {
        // 먼저 기록해 둔다 — setBounds 가 zoom_changed 를 동기로 쏘는 환경에서도 재귀하지 않게
        boundsFitSiteIdsRef.current = currentSiteIds;
        mapObjRef.current.setBounds(bounds);
        // ✅ setBounds 직후 새 레벨 기준으로 클러스터·마커를 다시 계산
        renderMarkersRef.current();
      }
    };

    renderMarkersRef.current = renderMarkers;

    // ✅ zoom_changed 리스너는 setBounds 보다 먼저 등록한다
    //    (초기 setBounds 가 쏘는 zoom_changed 를 놓치면 마커가 이전 레벨 좌표에 그대로 남는다)
    const handleViewChange = () => renderMarkersRef.current();
    w.kakao.maps.event.addListener(mapObjRef.current, 'zoom_changed', handleViewChange);
    w.kakao.maps.event.addListener(mapObjRef.current, 'dragend', handleViewChange);

    renderMarkers();

    return () => {
      w.kakao.maps.event.removeListener(mapObjRef.current, 'zoom_changed', handleViewChange);
      w.kakao.maps.event.removeListener(mapObjRef.current, 'dragend', handleViewChange);
    };
  }, [mapReady, mapSites, inspectionUnitsMap, noteMap]);

  // ── 호기별 완료 + 비고 + 점검일 저장 ──
  const savePanel = async () => {
    if (!selectedSite || !userInfo) return;
    setPanelSaving(true);
    try {
      const realUnits = panelUnits.filter(u => !u.elevatorId.startsWith('virtual-'));
      if (realUnits.length > 0) {
        const unitPayloads = realUnits.map(u => {
          const prev = rawUnits[u.elevatorId]; // 기존 저장값
          const wasCompleted = prev?.completed === true;
          let dateToSave: string | null = null;

          if (u.completed) {
            // 원래도 완료였다면 기존 날짜 유지(없으면 비움), 이번에 새로 완료됐다면 panelDate 적용
            dateToSave = wasCompleted ? (prev?.inspectionDate ?? null) : (panelDate || null);
          }

          return {
            company_id: userInfo.companyId,
            site_id: selectedSite.id,
            elevator_id: u.elevatorId,
            year, month,
            completed: u.completed,
            completed_by: u.completed ? (wasCompleted ? prev?.completedBy : userInfo.name) : null,
            completed_at: u.completed ? (wasCompleted ? prev?.completedAt : new Date().toISOString()) : null,
            inspection_date: dateToSave,
            updated_at: new Date().toISOString(),
          };
        });
        const { error: unitErr } = await supabase
          .from('site_inspection_units')
          .upsert(unitPayloads, { onConflict: 'elevator_id,year,month' });
        if (unitErr) {
          // (elevator_id, year, month) 유니크 인덱스가 없는 DB → 지우고 다시 넣기
          console.warn('upsert 실패, 삭제 후 재입력으로 재시도', unitErr);
          const del = await supabase.from('site_inspection_units').delete()
            .eq('company_id', userInfo.companyId).eq('site_id', selectedSite.id)
            .eq('year', year).eq('month', month)
            .in('elevator_id', realUnits.map(u => u.elevatorId));
          if (del.error) throw unitErr;
          const { error: insErr } = await supabase.from('site_inspection_units').insert(unitPayloads);
          if (insErr) throw insErr;
        }
      } else {
        // 승강기 정보가 없는 현장: unit_no(순번) 방식으로 저장
        //  · (site_id, year, month, unit_no) 유니크 인덱스가 없는 DB도 있어서
        //    upsert 가 실패하면 "이번 달 이 현장 행을 지우고 새로 넣기"로 한 번 더 시도한다.
        const unitPayloads = panelUnits.map((u, idx) => {
          const prev = legacyUnits[selectedSite.id]?.[idx + 1];
          const wasCompleted = prev?.completed === true;
          return {
            company_id: userInfo.companyId,
            site_id: selectedSite.id,
            elevator_id: null,
            year, month,
            unit_no: idx + 1,
            completed: u.completed,
            completed_by: u.completed ? (wasCompleted ? prev?.completedBy : userInfo.name) : null,
            completed_at: u.completed ? (wasCompleted ? prev?.completedAt : new Date().toISOString()) : null,
            inspection_date: u.completed ? (wasCompleted ? (prev?.inspectionDate ?? null) : (panelDate || null)) : null,
            updated_at: new Date().toISOString(),
          };
        });
        const { error: upErr } = await supabase
          .from('site_inspection_units')
          .upsert(unitPayloads, { onConflict: 'site_id,year,month,unit_no' });
        if (upErr) {
          const del = await supabase.from('site_inspection_units').delete()
            .eq('company_id', userInfo.companyId).eq('site_id', selectedSite.id)
            .eq('year', year).eq('month', month).is('elevator_id', null);
          if (del.error) throw upErr;
          const { error: insErr } = await supabase.from('site_inspection_units').insert(unitPayloads);
          if (insErr) throw insErr;
        }
      }

      // ✅ 점검일 덮어쓰기 방지: 이번 저장에서 '새로 완료'된 호기가 있을 때만 현장 점검일을 바꾼다.
      //    비고만 고쳐 저장할 때는 기존 점검일(site_inspections.inspection_date)을 그대로 둔다.
      const prevSiteDate = noteMap[selectedSite.id]?.inspectionDate || '';
      const newlyCompleted = panelUnits.some((u, idx) => {
        if (!u.completed) return false;
        const prev = u.elevatorId.startsWith('virtual-')
          ? legacyUnits[selectedSite.id]?.[idx + 1]
          : rawUnits[u.elevatorId];
        return prev?.completed !== true;
      });
      const siteInspectDate = newlyCompleted ? (panelDate || null) : (prevSiteDate || null);

      const { error: noteErr } = await supabase
        .from('site_inspections')
        .upsert({
          company_id: userInfo.companyId,
          site_id: selectedSite.id,
          year, month,
          note: panelNote.trim(),
          inspection_date: siteInspectDate,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'site_id,year,month' });
      if (noteErr) console.warn('비고 저장 실패', noteErr);

      await loadInspections();
      const doneN = panelUnits.filter(u => u.completed).length;
      showToast(`저장했어요 · ${selectedSite.name} ${doneN}/${panelUnits.length}호기 완료`);
      setSelectedSite(null);
    } catch (e: any) {
      lfToast.error('저장 실패: ' + (e?.message || e));
    } finally {
      setPanelSaving(false);
    }
  };

  const toggleAllUnits = (value: boolean) => {
    setPanelUnits(prev => prev.map(u => ({ ...u, completed: value })));
  };

  // 현장 표시명 — 로드 시점에 displaySiteName 으로 통일해 둔 s.name (방어 문구 포함)
  const siteLabel = (s: SiteRow) => displaySiteName({ site_name: s.name, id: s.id });

  // ── 리포트 미리보기 생성(공통) — html2canvas → 미리보기 이미지 준비(기존 방식 유지) ──
  const buildReportPreview = async (ty: number, tm: number, targets: ReportTarget[]) => {
    setReportGenerating(true);
    try {
      const { default: html2canvas } = await import('html2canvas');

      const wrapper = document.createElement('div');
      wrapper.style.position = 'fixed';
      wrapper.style.top = '0';
      wrapper.style.left = '-99999px';
      wrapper.style.width = '800px';
      wrapper.style.background = '#ffffff';
      wrapper.style.padding = '32px';
      wrapper.style.fontFamily = "'Pretendard','Malgun Gothic',sans-serif";

      const rows = targets.map(t => {
        const note = t.note
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/\n/g, '<br/>');
        return `
          <div style="border:1px solid #e5e7eb;border-radius:12px;padding:16px 20px;margin-bottom:14px;">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;">
              <span style="font-size:16px;font-weight:800;color:#1f2937;">${t.name}</span>
              <span style="font-size:12px;color:#6b7280;">${tm}월 점검 · ${t.done}/${t.total}호기 완료</span>
            </div>
            <div style="font-size:12px;color:#9ca3af;margin-bottom:8px;">${t.address || ''}</div>
            <div style="font-size:13px;color:#374151;line-height:1.6;">${note}</div>
          </div>
        `;
      }).join('');

      wrapper.innerHTML = `
        <div style="text-align:center;margin-bottom:24px;">
          <h1 style="font-size:20px;font-weight:900;color:#111827;margin:0 0 4px;">${ty}년 ${tm}월 특이사항 점검 리포트</h1>
          <p style="font-size:12px;color:#9ca3af;margin:0;">총 ${targets.length}개 현장</p>
        </div>
        ${rows}
      `;

      document.body.appendChild(wrapper);
      const canvas = await html2canvas(wrapper, { scale: 2, backgroundColor: '#ffffff' });
      document.body.removeChild(wrapper);

      // ✅ 바로 저장하지 않고, 미리보기만 준비해서 모달로 띄운다
      setReportPreviewImg(canvas.toDataURL('image/png'));
      setReportPreviewCanvasSize({ width: canvas.width, height: canvas.height });
      setReportPreviewMonthLabel({ year: ty, month: tm });
      setReportTargets(targets);
      setReportPreviewOpen(true);
    } catch (e: any) {
      lfToast.error('리포트 생성 실패: ' + e.message);
    } finally {
      setReportGenerating(false);
    }
  };

  // ── 이번 달 특이사항이 있는 현장만 모아 PDF 리포트 생성 ──
  const generateReport = async () => {
    const targets: ReportTarget[] = filteredSites
      .filter(s => (noteMap[s.id]?.note || '').trim() !== '')
      .map(s => {
        const units = inspectionUnitsMap[s.id] || [];
        return {
          id: s.id,
          name: siteLabel(s),
          address: s.address || '',
          done: units.filter(u => u.completed).length,
          total: units.length,
          note: (noteMap[s.id]?.note || '').trim(),
        };
      });
    if (targets.length === 0) {
      lfToast.info(`${year}년 ${month}월에는 특이사항이 등록된 현장이 없어요.`);
      return;
    }
    await buildReportPreview(year, month, targets);
  };

  // ── 리포트 미리보기 모달의 기간 프리셋 — 이번 달 / 지난 달 (그 달 데이터로 다시 생성) ──
  const switchReportMonth = async (kind: 'month' | 'prev') => {
    if (reportSwitching || reportGenerating || reportSaving) return;
    const now = new Date();
    const ty = kind === 'month' ? now.getFullYear() : (now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear());
    const tm = kind === 'month' ? now.getMonth() + 1 : (now.getMonth() === 0 ? 12 : now.getMonth());
    if (ty === year && tm === month) { await generateReport(); return; }
    if (!userInfo) return;
    setReportSwitching(true);
    try {
      const PAGE = 1000;
      const fetchAll = async (build: () => any) => {
        const rows: any[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await build().range(from, from + PAGE - 1);
          if (error) { console.error(error); break; }
          rows.push(...(data || []));
          if (!data || data.length < PAGE) break;
        }
        return rows;
      };
      const [noteRows, unitRows] = await Promise.all([
        fetchAll(() => supabase.from('site_inspections').select('site_id, note')
          .eq('company_id', userInfo.companyId).eq('year', ty).eq('month', tm).order('site_id')),
        fetchAll(() => supabase.from('site_inspection_units').select('site_id, completed')
          .eq('company_id', userInfo.companyId).eq('year', ty).eq('month', tm)),
      ]);
      const noteBySite: Record<string, string> = {};
      noteRows.forEach((r: any) => { const n = String(r.note || '').trim(); if (r.site_id && n) noteBySite[r.site_id] = n; });
      const doneBySite: Record<string, number> = {};
      unitRows.forEach((r: any) => { if (r.completed === true && r.site_id) doneBySite[r.site_id] = (doneBySite[r.site_id] || 0) + 1; });
      const targets: ReportTarget[] = filteredSites
        .filter(s => !!noteBySite[s.id])
        .map(s => {
          const total = (siteUnitsBase[s.id] || []).length;
          const done = Math.min(doneBySite[s.id] || 0, total);
          return { id: s.id, name: siteLabel(s), address: s.address || '', done, total, note: noteBySite[s.id] };
        });
      if (targets.length === 0) {
        showToast(`${ty}년 ${tm}월에는 특이사항이 등록된 현장이 없어요.`);
        return;
      }
      await buildReportPreview(ty, tm, targets);
    } catch (e: any) {
      lfToast.error('리포트 생성 실패: ' + (e?.message || e));
    } finally {
      setReportSwitching(false);
    }
  };

  // ── 미리보기에서 "저장" 눌렀을 때 실제 PDF 다운로드 ──
  const confirmSaveReport = async () => {
    if (reportSaving) return;
    if (!reportPreviewImg || reportPreviewCanvasSize.width === 0) return;
    setReportSaving(true);
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pageWidth = 210;
      const pageHeight = 297;
      const imgWidth = pageWidth;
      const imgHeight = (reportPreviewCanvasSize.height * imgWidth) / reportPreviewCanvasSize.width;

      let heightLeft = imgHeight;
      let position = 0;
      pdf.addImage(reportPreviewImg, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
      while (heightLeft > 0) {
        position = heightLeft - imgHeight;
        pdf.addPage();
        pdf.addImage(reportPreviewImg, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }

      // ✅ 파일명은 리포트를 생성했을 당시의 연/월(=화면에 보이던 달)로 자동 지정
      pdf.save(`${reportPreviewMonthLabel.year}년_${reportPreviewMonthLabel.month}월_특이사항_리포트.pdf`);

      setReportPreviewOpen(false);
    } catch (e: any) {
      lfToast.error('저장 실패: ' + e.message);
    } finally {
      setReportSaving(false);
    }
  };

  // ── 검색 결과 클릭 시 해당 현장으로 지도 이동 + 패널 오픈 ──
  const goToSite = (site: SiteRow) => {
    const w = window as any;
    if (mapObjRef.current && site.lat != null && site.lng != null) {
      const position = new w.kakao.maps.LatLng(site.lat, site.lng);
      mapObjRef.current.setLevel(3);
      mapObjRef.current.panTo(position);
    }
    setSelectedSite(site);
    setPanelUnits((inspectionUnitsMap[site.id] || []).map(u => ({ ...u })));
    setPanelNote(noteMap[site.id]?.note || '');
    setPanelDate(todayStr());   // ✅ 로컬(KST) 오늘
    setSiteSearchQuery('');
    setShowSearchResults(false);
  };

  const prevMonth = () => { if (month === 1) { setYear(y => y - 1); setMonth(12); } else setMonth(m => m - 1); };
  const nextMonth = () => { if (month === 12) { setYear(y => y + 1); setMonth(1); } else setMonth(m => m + 1); };

  const stats = useMemo(() => {
    let total = 0, done = 0;
    filteredSites.forEach(site => {
      const units = inspectionUnitsMap[site.id] || [];
      total += units.length;
      done += units.filter(u => u.completed).length;
    });
    return { total, done };
  }, [filteredSites, inspectionUnitsMap]);
  const rate = stats.total > 0 ? Math.round(stats.done / stats.total * 100) : 0;

  // 선택된 현장의 승강기를 동별로 그룹 (패널 표시용)
  const selectedElevators = selectedSite ? (siteUnitsBase[selectedSite.id] || []) : [];
  const panelGroups = useMemo(() => {
    const groups: Record<string, { elevator: ElevatorRow; unit: UnitInspection }[]> = {};
    selectedElevators.forEach((e, idx) => {
      const unit = panelUnits[idx];
      if (!unit) return;
      const key = e.dong || '동 미지정';
      if (!groups[key]) groups[key] = [];
      groups[key].push({ elevator: e, unit });
    });
    return groups;
  }, [selectedElevators, panelUnits]);

  // ✅ 모달(점검 패널 · 같은 주소 선택 · 리포트 미리보기)이 열려 있으면 Esc 로 닫고 body 스크롤을 잠근다
  useEffect(() => {
    if (!selectedSite && !siteGroupChoices && !reportPreviewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (reportPreviewOpen) { setReportPreviewOpen(false); return; }
      if (siteGroupChoices) { setSiteGroupChoices(null); return; }
      setSelectedSite(null);
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [selectedSite, siteGroupChoices, reportPreviewOpen]);

  // 모바일 뒤로가기: 리포트 미리보기(중첩) → 같은 주소 선택 → 점검 패널 순으로 맨 위 1개씩 닫기
  useBackClose(!!selectedSite, () => setSelectedSite(null));
  useBackClose(!!siteGroupChoices, () => setSiteGroupChoices(null));
  useBackClose(reportPreviewOpen, () => setReportPreviewOpen(false));

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: C.inkDim, fontSize: 16 }}>로딩 중...</div>
      </div>
    );
  }

  const statusDot = (complete: boolean, some: boolean) => (complete ? NV.ok : some ? NV.warn : NV.line);

  // 리포트 모달 — 기간 프리셋 표시용(이번 달 / 지난 달)
  const repNow = new Date();
  const repThis = { y: repNow.getFullYear(), m: repNow.getMonth() + 1 };
  const repPrevD = new Date(repNow.getFullYear(), repNow.getMonth() - 1, 1);
  const repPrev = { y: repPrevD.getFullYear(), m: repPrevD.getMonth() + 1 };
  const repIsThis = reportPreviewMonthLabel.year === repThis.y && reportPreviewMonthLabel.month === repThis.m;
  const repIsPrev = reportPreviewMonthLabel.year === repPrev.y && reportPreviewMonthLabel.month === repPrev.m;
  const repNoteTotal = reportTargets.length;
  const repBusy = reportSaving || reportSwitching;

  return (
    <div className="lf-insp" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 상단 헤더 (통일 PageHeader) */}
      <PageHeader
        maxWidth={960}
        eyebrow={userInfo?.companyDisplayName || '점검 현황'}
        title="점검 지도"
        right={
          <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
            <button type="button" aria-label="이전 달" onClick={prevMonth} style={monthNavBtn}>‹</button>
            <span style={{ fontSize: 13, fontWeight: 800, color: LF.textSoft, whiteSpace: 'nowrap', padding: '0 4px' }}>
              {year}년 {MONTHS[month - 1]}
            </span>
            <button type="button" aria-label="다음 달" onClick={nextMonth} style={monthNavBtn}>›</button>
          </div>
        }
      />

      <div style={{ maxWidth: 960, margin: '0 auto', padding: '14px 16px 0' }} className="space-y-4">
        <InspectionSubtabs active="inspection" year={year} month={month} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>
            <FilterChips
              ariaLabel="현장 상태 필터"
              value={statusFilter}
              onChange={(k) => setStatusFilter(k as 'all' | 'done' | 'todo')}
              options={[
                { key: 'all', label: '전체', count: `${filteredSites.length}곳` },
                { key: 'done', label: '완료', count: `${siteStats.doneSites}곳`, dot: NV.ok },
                { key: 'todo', label: '미완료', count: `${siteStats.todoSites}곳`, dot: NV.warn },
              ]}
            />
            <span style={{ fontSize: 12, fontWeight: 600, color: LF.muted, whiteSpace: 'nowrap' }}>
              호기 {stats.done}/{stats.total} ({rate}%)
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end">
            {isAdmin && (
              <FilterChips
                ariaLabel="팀 필터"
                value={filterTeam}
                onChange={(k) => setFilterTeam(k)}
                options={['전체', ...teams.map(t => t.name)].map(t => ({ key: t, label: t }))}
              />
            )}

            <UiButton size="sm" variant="primary" onClick={generateReport} disabled={reportGenerating}>
              {reportGenerating ? '생성 중...' : `${month}월 특이사항 리포트`}
            </UiButton>
          </div>
        </div>

        <div style={{ position: 'relative', background: LF.surface, borderRadius: 14, border: `1px solid ${LF.border}`, overflow: 'hidden' }}>
          {/* 🔍 현장 검색 — 바깥을 누르거나 포커스가 빠지면(blur) 드롭다운을 닫는다 */}
          <div
            className="absolute top-3 left-3 right-3 z-20 sm:right-auto sm:w-80"
            onFocus={() => setShowSearchResults(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setShowSearchResults(false);
            }}
          >
            <SearchBar
              value={siteSearchQuery}
              onChange={v => { setSiteSearchQuery(v); setShowSearchResults(true); }}
              onClear={() => setShowSearchResults(false)}
              placeholder="현장명 또는 주소로 검색"
              inputStyle={{ boxShadow: '0 2px 10px rgba(0,0,0,.08)' }}
            />

            {showSearchResults && siteSearchQuery.trim() && (
              <div style={{ marginTop: 4, background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 12, boxShadow: '0 8px 24px rgba(0,0,0,.12)', maxHeight: 280, overflowY: 'auto' }}>
                {searchResults.length === 0 ? (
                  <p style={{ fontSize: 12, color: NV.faint, padding: '12px 16px' }}>검색 결과가 없어요</p>
                ) : (
                  searchResults.map(site => {
                    const units = inspectionUnitsMap[site.id] || [];
                    const total = units.length;
                    const done = units.filter(u => u.completed).length;
                    const badgeColor = statusDot(total > 0 && done === total, done > 0);
                    return (
                      <button
                        key={site.id}
                        type="button"
                        onClick={() => goToSite(site)}
                        style={{
                          width: '100%', minHeight: 44, textAlign: 'left', padding: '10px 16px', display: 'flex',
                          alignItems: 'center', justifyContent: 'space-between', gap: 8,
                          borderBottom: `1px solid ${NV.bg}`, background: 'none', cursor: 'pointer',
                        }}
                      >
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: NV.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.name}</span>
                          <span style={{ display: 'block', fontSize: 11, color: NV.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.address}</span>
                        </span>
                        <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 800, padding: '4px 8px', borderRadius: 9999, background: `color-mix(in srgb, ${badgeColor} 8%, transparent)`, color: badgeColor }}>
                          {done}/{total}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div ref={mapContainerRef} style={{ width: '100%', height: '65vh' }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11.5, color: NV.muted }}>
          {([[NV.ok, '전체완료'], [NV.warn, '일부완료'], [NV.line, '미점검']] as [string, string][]).map(([c, l]) => (
            <span key={l} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: c }} />{l}
            </span>
          ))}
          <span style={{ color: NV.faint }}>| 현장 마커를 클릭하면 점검 처리를 할 수 있어요.</span>
        </div>

        {/* 좌표가 없어 지도에 찍히지 않는 현장 — 여기서 바로 점검 처리 */}
        {noCoordSites.length > 0 && (
          <div style={{ background: NV.warnBg, border: `1px solid ${NV.warnBorder}`, borderRadius: 14, padding: '14px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: NV.warnText }}>
                지도에 표시되지 않는 현장 {noCoordSites.length}곳
              </span>
              <span style={{ fontSize: 11.5, color: NV.warnText }}>
                주소는 있는데 위도·경도가 없어 마커가 안 찍혀요. 아래에서 바로 점검 처리할 수 있어요.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {noCoordSites.map(site => {
                const units = inspectionUnitsMap[site.id] || [];
                const done = units.filter(u => u.completed).length;
                const all = units.length > 0 && done === units.length;
                const color = statusDot(all, done > 0);
                return (
                  <button
                    key={site.id}
                    type="button"
                    onClick={() => goToSite(site)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 12px',
                      borderRadius: 10, border: `1px solid ${NV.border}`, background: NV.surface, cursor: 'pointer',
                      fontSize: 12.5, fontWeight: 700, color: NV.ink,
                    }}
                  >
                    {site.name}
                    <span style={{ fontSize: 10.5, fontWeight: 800, color }}>{done}/{units.length}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ✅ 같은 주소/근접 좌표에 여러 현장이 묶여 있을 때 선택 목록 모달 */}
      {siteGroupChoices && (
        <div className="lf-insp-ov" style={{ zIndex: 50 }} onClick={() => setSiteGroupChoices(null)}>
          <div className="lf-insp-sheet" style={{ maxWidth: 384 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="같은 주소의 현장 선택">
            <div className="lf-insp-head">
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: NV.ink }}>같은 주소에 {siteGroupChoices.length}개 현장이 있어요</h3>
              <button type="button" onClick={() => setSiteGroupChoices(null)} className="lf-insp-x" aria-label="닫기">✕</button>
            </div>
            <div className="lf-insp-body" style={{ gap: 4, padding: '8px 10px 12px' }}>
              {siteGroupChoices.map(site => {
                const units = inspectionUnitsMap[site.id] || [];
                const total = units.length;
                const done = units.filter(u => u.completed).length;
                const badgeColor = statusDot(total > 0 && done === total, done > 0);
                return (
                  <button
                    key={site.id}
                    type="button"
                    onClick={() => {
                      setSelectedSite(site);
                      setPanelUnits((inspectionUnitsMap[site.id] || []).map(u => ({ ...u })));
                      setPanelNote(noteMap[site.id]?.note || '');
                      setPanelDate(todayStr());   // ✅ 로컬(KST) 오늘
                      setSiteGroupChoices(null);
                    }}
                    className="lf-insp-row"
                  >
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: NV.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.name}</span>
                      <span style={{ display: 'block', fontSize: 12, color: NV.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.address}</span>
                    </span>
                    <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 800, padding: '4px 8px', borderRadius: 9999, background: `color-mix(in srgb, ${badgeColor} 8%, transparent)`, color: badgeColor }}>
                      {done}/{total}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {selectedSite && (
        <div className="lf-insp-ov" style={{ zIndex: 50 }} onClick={() => setSelectedSite(null)}>
          <div className="lf-insp-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`${selectedSite.name} 점검 처리`}>
            <div className="lf-insp-head" style={{ alignItems: 'center' }}>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NV.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedSite.name}</h2>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: NV.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedSite.address}</p>
              </div>
              <button type="button" onClick={() => setSelectedSite(null)} className="lf-insp-x" aria-label="닫기">✕</button>
            </div>

            <div className="lf-insp-body">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 12 }}>
                {selectedSite.team && (
                  <span style={{ background: NV.soft, color: NV.deep, padding: '3px 10px', borderRadius: 999, fontWeight: 700 }}>{selectedSite.team}</span>
                )}
                {selectedSite.elevatorCount > 0 && (
                  <span style={{ background: NV.chipSoft, color: NV.inkSoft, padding: '3px 10px', borderRadius: 999, fontWeight: 700 }}>🛗 {selectedSite.elevatorCount}호기</span>
                )}
                {selectedSite.managerName && (
                  <span style={{ background: NV.chipSoft, color: NV.inkSoft, padding: '3px 10px', borderRadius: 999, fontWeight: 700 }}>👤 {selectedSite.managerName}</span>
                )}
              </div>

              {/* ✅ 점검일 입력 */}
              <div>
                <label htmlFor="lf-insp-date" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: NV.muted, marginBottom: 4 }}>점검일</label>
                <input
                  id="lf-insp-date"
                  type="date"
                  className="lf-insp-inp"
                  value={panelDate}
                  onChange={e => setPanelDate(e.target.value)}
                />
                <p style={{ fontSize: 11, color: NV.faint, margin: '5px 0 0', lineHeight: 1.5 }}>
                  오늘 체크한 호기에는 이 날짜가 저장돼요. 이미 완료된 호기의 점검일은 바뀌지 않아요.
                </p>
              </div>

              <div style={{ background: NV.surface2, border: `1px solid ${NV.border}`, borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: NV.muted }}>{year}년 {MONTHS[month - 1]} 호기별 점검 상태</p>
                    {panelUnits.length > 0 && panelUnits.every(u => u.elevatorId.startsWith('virtual-')) && (
                      <p style={{ margin: '3px 0 0', fontSize: 11, color: NV.warn, lineHeight: 1.4 }}>
                        승강기 정보가 등록되지 않은 현장이라 순번(1,2,3…)으로 저장돼요.
                      </p>
                    )}
                  </div>
                  {panelUnits.length > 1 && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" onClick={() => toggleAllUnits(true)} className="lf-insp-mini ok">전체완료</button>
                      <button type="button" onClick={() => toggleAllUnits(false)} className="lf-insp-mini">전체취소</button>
                    </div>
                  )}
                </div>

                {Object.entries(panelGroups).map(([dong, list]) => (
                  <div key={dong} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                    {dong !== '동 미지정' && (
                      <p style={{ margin: '2px 2px 0', fontSize: 11.5, fontWeight: 800, color: NV.accent }}>📍 {dong}</p>
                    )}
                    {list.map(({ elevator, unit }) => {
                      const idx = panelUnits.findIndex(u => u.elevatorId === unit.elevatorId);
                      // ✅ 호기명을 항상 보여주고, 설치장소는 괄호로 병기 — "1호기 (1층 로비)"
                      const unitName = `${elevator.hogiNo || '호기'}${elevator.installationPlace ? ` (${elevator.installationPlace})` : ''}`;
                      return (
                        <button
                          key={unit.elevatorId}
                          type="button"
                          onClick={() => setPanelUnits(prev => prev.map((p, i) => i === idx ? { ...p, completed: !p.completed } : p))}
                          className={`lf-insp-unit${unit.completed ? ' on' : ''}`}
                        >
                          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{unitName}</span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {unit.completed && unit.inspectionDate && (
                              <span style={{ fontSize: 10.5, fontWeight: 500, opacity: 0.85 }}>{unit.inspectionDate}</span>
                            )}
                            {unit.completed ? '✅ 완료' : '미완료'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>

              <div>
                <label htmlFor="lf-insp-note" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: NV.muted, marginBottom: 4 }}>비고 / 특이사항</label>
                <textarea
                  id="lf-insp-note"
                  className="lf-insp-inp lf-insp-ta"
                  rows={3}
                  value={panelNote}
                  onChange={e => setPanelNote(e.target.value)}
                  placeholder="점검 중 발견된 특이사항을 기록해주세요"
                />
              </div>
            </div>

            {/* ✅ 모바일·PC 모두 화면 하단에 고정되는 저장바 (44px) */}
            <div className="lf-insp-foot">
              <button type="button" onClick={() => setSelectedSite(null)} className="lf-insp-btn ghost">취소</button>
              <button type="button" onClick={savePanel} disabled={panelSaving} className="lf-insp-btn primary">
                {panelSaving ? '저장 중...' : '저장'}
              </button>
            </div>
          </div>
        </div>
      )}

      {reportPreviewOpen && (
        <div className="lf-pdfm lf-pdfm-ov" onClick={() => setReportPreviewOpen(false)}>
          <section
            className="lf-pdfm-sheet lf-pdfm-sheet-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lf-insp-report-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lf-pdfm-head">
              <div className="lf-pdfm-ic" aria-hidden="true"><PdfmIcon name="fileText" size={20} /></div>
              <div className="lf-pdfm-tt">
                <div className="lf-pdfm-title" id="lf-insp-report-title">특이사항 점검 리포트</div>
                <div className="lf-pdfm-sub">
                  특이사항 있는 현장 {reportTargets.length}곳 · {reportPreviewMonthLabel.year}년 {reportPreviewMonthLabel.month}월
                </div>
              </div>
              <button type="button" className="lf-pdfm-x" aria-label="닫기" onClick={() => setReportPreviewOpen(false)}>
                <PdfmIcon name="close" size={20} />
              </button>
            </div>

            <div className="lf-pdfm-body">
              <div className="lf-pdfm-chips" role="group" aria-label="기간 빠른 선택" style={{ marginTop: 0 }}>
                <button
                  type="button"
                  className="lf-pdfm-chip"
                  data-preset="month"
                  aria-pressed={repIsThis}
                  disabled={repBusy}
                  onClick={() => switchReportMonth('month')}
                >이번 달</button>
                <button
                  type="button"
                  className="lf-pdfm-chip"
                  data-preset="prev"
                  aria-pressed={repIsPrev}
                  disabled={repBusy}
                  onClick={() => switchReportMonth('prev')}
                >지난 달</button>
              </div>

              <button
                type="button"
                id="lf-insp-report-cta"
                className="lf-pdfm-cta"
                onClick={confirmSaveReport}
                disabled={repBusy || !reportPreviewImg || reportPreviewCanvasSize.width === 0}
                aria-busy={repBusy ? 'true' : undefined}
              >
                <span className="lf-pdfm-cta-ic" aria-hidden="true">
                  {repBusy ? <span className="lf-pdfm-spin" /> : <PdfmIcon name="fileDown" size={21} />}
                </span>
                <span className="lf-pdfm-cta-tx">
                  <span className="lf-pdfm-cta-t">
                    {reportSaving ? '리포트 만드는 중…' : reportSwitching ? '리포트 다시 만드는 중…' : '리포트 PDF로 저장'}
                  </span>
                  <span className="lf-pdfm-cta-s">
                    {repBusy
                      ? '잠시만 기다려 주세요'
                      : `${reportTargets.length}곳 · 특이사항 ${repNoteTotal}건 · ${reportPreviewMonthLabel.year}년 ${reportPreviewMonthLabel.month}월`}
                  </span>
                </span>
                {!repBusy && reportTargets.length > 0 && <span className="lf-pdfm-cta-badge">{reportTargets.length}곳</span>}
                <span className="lf-pdfm-cta-chev" aria-hidden="true"><PdfmIcon name="chevron" size={19} /></span>
              </button>

              <div className="lf-pdfm-sec">
                <div className="lf-pdfm-sec-t"><span className="dot" aria-hidden="true" />현장별 특이사항</div>
                <span className="lf-pdfm-count">{reportTargets.length}곳 · {repNoteTotal}건</span>
              </div>

              <div className="lf-pdfm-list short" id="lf-insp-report-list">
                {reportTargets.map(t => (
                  <div key={t.id} className="lf-pdfm-row static">
                    <span className="lf-pdfm-row-main">
                      <span className="lf-pdfm-row-name">{t.name}</span>
                      <span className="lf-pdfm-row-sub">{t.note}</span>
                    </span>
                    <span className="lf-pdfm-row-right">
                      <span className="lf-pdfm-badge">{t.total > 0 ? `${t.done}/${t.total}호기` : '호기 미등록'}</span>
                    </span>
                  </div>
                ))}
              </div>

              <div className="lf-pdfm-sec">
                <div className="lf-pdfm-sec-t"><span className="dot" aria-hidden="true" />미리보기</div>
                <span className="lf-pdfm-count">{reportPreviewMonthLabel.year}년 {reportPreviewMonthLabel.month}월</span>
              </div>
              <div className="lf-pdfm-preview">
                {reportPreviewImg && <img src={reportPreviewImg} alt="리포트 미리보기" />}
              </div>

              <p className="lf-pdfm-note">
                <PdfmIcon name="info" size={15} />
                <span>리포트는 A4 세로 · 특이사항이 있는 현장만 묶어서 저장합니다. 저장을 누르면 PDF 파일로 바로 내려받아요.</span>
              </p>
            </div>
          </section>
        </div>
      )}

      {toast && (
        <div style={{
          position: 'fixed', left: '50%', bottom: 92, transform: 'translateX(-50%)', zIndex: 400,
          background: NV.accentFill, color: NV.onAccent, fontSize: 13, fontWeight: 700, padding: '11px 18px',
          borderRadius: 10, boxShadow: '0 10px 28px -8px rgba(0,0,0,.4)', maxWidth: '86vw', lineHeight: 1.5,
        }}>{toast}</div>
      )}

      <TabBar active="inspection" />

    </div>
  );
}
