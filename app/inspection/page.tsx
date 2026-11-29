'use client';

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import InspectionSubtabs from '@/components/inspection-calendar/InspectionSubtabs';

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
}

const MONTHS = ['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];

export default function InspectionPage() {
  const router = useRouter();
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const [teams, setTeams] = useState<Team[]>([]);
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [elevators, setElevators] = useState<ElevatorRow[]>([]);
  const [filterTeam, setFilterTeam] = useState('전체');

  // ✅ "완료" KPI 박스를 눌렀을 때 전체완료 현장을 지도에서 숨기기 위한 플래그
  const [showOnlyIncomplete, setShowOnlyIncomplete] = useState(false);

  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);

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
        name: s.name || s.site_name || '',   // ← name을 우선 사용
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

  // ── 지도에 좌표가 없어 마커가 안 찍히는 현장 ──
  const noCoordSites = useMemo(
    () => filteredSites.filter(s => s.lat == null || s.lng == null),
    [filteredSites]
  );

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
      fetchAll(() => supabase.from('site_inspections').select('site_id, note')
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
    notesAll.rows.forEach((r: any) => { notes[r.site_id] = { note: r.note || '' }; });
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

  // ✅ "완료" 박스를 눌렀을 때는 이미 전체완료된 현장을 지도에서 숨김
  const mapSites = useMemo(() => {
    if (!showOnlyIncomplete) return filteredSites;
    return filteredSites.filter(site => {
      const units = inspectionUnitsMap[site.id] || [];
      const total = units.length;
      const done = units.filter(u => u.completed).length;
      return !(total > 0 && done === total); // 전체완료가 아닌 현장만 남김
    });
  }, [filteredSites, inspectionUnitsMap, showOnlyIncomplete]);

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
        bounds.extend(position);

        let total = 0, doneCount = 0;
        group.forEach(site => {
          const units = inspectionUnitsMap[site.id] || [];
          total += units.length;
          doneCount += units.filter(u => u.completed).length;
        });

        let color = '#94a3b8';
        let badge = '';
        if (total > 0 && doneCount === total) {
          color = '#22c55e';
          badge = '✅ ';
        } else if (doneCount > 0) {
          color = '#f59e0b';
          badge = `${doneCount}/${total} `;
        }

        const label = group.length > 1
          ? `${first.name} 외 ${group.length - 1}곳`
          : first.name;

        const el = document.createElement('div');
        el.style.cursor = 'pointer';
        el.style.display = 'flex';
        el.style.flexDirection = 'column';
        el.style.alignItems = 'center';
        el.innerHTML = `
          <div style="background:${color};color:#fff;font-size:11px;font-weight:700;padding:4px 9px;border-radius:9999px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.3);display:flex;align-items:center;gap:4px;">
            ${badge}${label}
            ${group.length > 1 ? `<span style="background:rgba(255,255,255,.35);border-radius:9999px;padding:0 6px;font-size:10px;">${group.length}</span>` : ''}
          </div>
          <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${color};margin-top:-1px;"></div>
        `;
        el.addEventListener('click', () => {
          if (group.length > 1) {
            setSiteGroupChoices(group);
          } else {
            const site = first;
            setSelectedSite(site);
            setPanelUnits((inspectionUnitsMap[site.id] || []).map(u => ({ ...u })));
            setPanelNote(noteMap[site.id]?.note || '');
            setPanelDate(new Date().toISOString().slice(0, 10));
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
        mapObjRef.current.setBounds(bounds);
        boundsFitSiteIdsRef.current = currentSiteIds;
      }
    };

    renderMarkersRef.current = renderMarkers;
    renderMarkers();

    // ✅ 줌 레벨이나 지도 위치가 바뀌면 화면 픽셀거리가 달라지므로 다시 계산
    const handleViewChange = () => renderMarkersRef.current();
    w.kakao.maps.event.addListener(mapObjRef.current, 'zoom_changed', handleViewChange);
    w.kakao.maps.event.addListener(mapObjRef.current, 'dragend', handleViewChange);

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
            // 원래도 완료였다면 기존 날짜 유지, 이번에 새로 완료됐다면 panelDate 적용
            dateToSave = wasCompleted ? (prev?.inspectionDate ?? panelDate ?? null) : (panelDate || null);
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
            inspection_date: u.completed ? (wasCompleted ? (prev?.inspectionDate ?? panelDate ?? null) : (panelDate || null)) : null,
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

      const { error: noteErr } = await supabase
        .from('site_inspections')
        .upsert({
          company_id: userInfo.companyId,
          site_id: selectedSite.id,
          year, month,
          note: panelNote.trim(),
          inspection_date: panelDate || null,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'site_id,year,month' });
      if (noteErr) console.warn('비고 저장 실패', noteErr);

      await loadInspections();
      const doneN = panelUnits.filter(u => u.completed).length;
      showToast(`저장했어요 · ${selectedSite.name} ${doneN}/${panelUnits.length}호기 완료`);
      setSelectedSite(null);
    } catch (e: any) {
      alert('저장 실패: ' + (e?.message || e));
    } finally {
      setPanelSaving(false);
    }
  };

  const toggleAllUnits = (value: boolean) => {
    setPanelUnits(prev => prev.map(u => ({ ...u, completed: value })));
  };

  // ── 이번 달 특이사항이 있는 현장만 모아 PDF 리포트 생성 ──
  const generateReport = async () => {
    const targets = filteredSites.filter(s => (noteMap[s.id]?.note || '').trim() !== '');
    if (targets.length === 0) {
      alert(`${year}년 ${month}월에는 특이사항이 등록된 현장이 없어요.`);
      return;
    }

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

      const rows = targets.map(site => {
        const units = inspectionUnitsMap[site.id] || [];
        const total = units.length;
        const done = units.filter(u => u.completed).length;
        const note = (noteMap[site.id]?.note || '')
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/\n/g, '<br/>');
        return `
          <div style="border:1px solid #e5e7eb;border-radius:12px;padding:16px 20px;margin-bottom:14px;">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;">
              <span style="font-size:16px;font-weight:800;color:#1f2937;">${site.name}</span>
              <span style="font-size:12px;color:#6b7280;">${month}월 점검 · ${done}/${total}호기 완료</span>
            </div>
            <div style="font-size:12px;color:#9ca3af;margin-bottom:8px;">${site.address || ''}</div>
            <div style="font-size:13px;color:#374151;line-height:1.6;">${note}</div>
          </div>
        `;
      }).join('');

      wrapper.innerHTML = `
        <div style="text-align:center;margin-bottom:24px;">
          <h1 style="font-size:20px;font-weight:900;color:#111827;margin:0 0 4px;">${year}년 ${month}월 특이사항 점검 리포트</h1>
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
      setReportPreviewMonthLabel({ year, month });
      setReportPreviewOpen(true);
    } catch (e: any) {
      alert('리포트 생성 실패: ' + e.message);
    } finally {
      setReportGenerating(false);
    }
  };

  // ── 미리보기에서 "저장" 눌렀을 때 실제 PDF 다운로드 ──
  const confirmSaveReport = async () => {
    if (!reportPreviewImg || reportPreviewCanvasSize.width === 0) return;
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
      alert('저장 실패: ' + e.message);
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
    setPanelDate(new Date().toISOString().slice(0, 10));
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

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: C.inkDim, fontSize: 16 }}>로딩 중...</div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.ink, paddingBottom: 130 }}>
      {/* 상단 헤더 (메인화면 스타일) */}
      <div style={{ padding: '24px 20px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            onClick={() => router.push('/work')}
            style={{
              width: 40, height: 40, borderRadius: 12, background: C.primary, color: '#fff',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: `0 4px 12px ${C.primary}44`, cursor: 'pointer', fontSize: 18,
            }}
          >
            🗺️
          </div>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, color: C.ink }}>점검 지도</div>
            {userInfo?.companyDisplayName && (
              <div style={{ fontSize: 11, color: C.inkDim, fontWeight: 600 }}>
                🏢 {userInfo.companyDisplayName}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            onClick={prevMonth}
            style={{ background: 'none', border: 'none', color: C.inkFaint, fontSize: 18, fontWeight: 800, padding: '0 4px', cursor: 'pointer' }}
          >
            ‹
          </button>
          <span style={{ fontSize: 13, fontWeight: 800, color: C.inkSoft }}>{year}년 {MONTHS[month - 1]}</span>
          <button
            onClick={nextMonth}
            style={{ background: 'none', border: 'none', color: C.inkFaint, fontSize: 18, fontWeight: 800, padding: '0 4px', cursor: 'pointer' }}
          >
            ›
          </button>
        </div>
      </div>

      <div style={{ maxWidth: 960, margin: '0 auto', padding: '0 16px' }} className="space-y-4">
        <InspectionSubtabs active="inspection" year={year} month={month} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <div
              onClick={() => setShowOnlyIncomplete(false)}
              style={{
                background: !showOnlyIncomplete ? `${C.primary}12` : C.surface,
                borderRadius: 12,
                border: !showOnlyIncomplete ? `1px solid ${C.primary}50` : `1px solid ${C.line}`,
                padding: '8px 14px',
                fontSize: 13,
                color: !showOnlyIncomplete ? C.primary : C.inkDim,
                cursor: 'pointer',
                fontWeight: !showOnlyIncomplete ? 700 : 400,
                transition: 'all .15s ease',
              }}
            >
              전체 <strong style={{ color: !showOnlyIncomplete ? C.primary : C.ink }}>{stats.total}</strong>호기
            </div>
            <div
              onClick={() => setShowOnlyIncomplete(true)}
              style={{
                background: showOnlyIncomplete ? `${C.green}20` : `${C.green}12`,
                borderRadius: 12,
                border: showOnlyIncomplete ? `1px solid ${C.green}` : `1px solid ${C.green}30`,
                padding: '8px 14px',
                fontSize: 13,
                color: C.green,
                cursor: 'pointer',
                fontWeight: showOnlyIncomplete ? 800 : 400,
                transition: 'all .15s ease',
              }}
            >
              완료 <strong>{stats.done}</strong>호기 ({rate}%)
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end">
            {isAdmin && (
              <div className="flex gap-2 overflow-x-auto">
                {['전체', ...teams.map(t => t.name)].map(t => {
                  const active = filterTeam === t;
                  return (
                    <button
                      key={t}
                      onClick={() => setFilterTeam(t)}
                      style={{
                        whiteSpace: 'nowrap', padding: '7px 12px', borderRadius: 10, fontSize: 12, fontWeight: 700,
                        background: active ? C.primary : C.surface,
                        color: active ? '#fff' : C.inkDim,
                        border: active ? `1px solid ${C.primary}` : `1px solid ${C.line}`,
                        cursor: 'pointer',
                      }}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              onClick={generateReport}
              disabled={reportGenerating}
              style={{
                whiteSpace: 'nowrap', padding: '7px 12px', borderRadius: 10, fontSize: 12, fontWeight: 800,
                background: C.ink, color: '#fff', border: 'none', cursor: 'pointer', opacity: reportGenerating ? 0.6 : 1,
              }}
            >
              {reportGenerating ? '생성 중...' : `📄 ${month}월 특이사항 리포트`}
            </button>
          </div>
        </div>

        <div style={{ position: 'relative', background: C.surface, borderRadius: 16, border: `1px solid ${C.line}`, overflow: 'hidden' }}>
          {/* 🔍 현장 검색 */}
          <div className="absolute top-3 left-3 right-3 z-20 sm:right-auto sm:w-80">
            <div className="relative">
              <input
                type="text"
                value={siteSearchQuery}
                onChange={e => { setSiteSearchQuery(e.target.value); setShowSearchResults(true); }}
                onFocus={() => setShowSearchResults(true)}
                placeholder="🔍 현장명 또는 주소로 검색"
                style={{
                  width: '100%', background: C.surface, border: `1px solid ${C.line}`,
                  boxShadow: '0 2px 10px rgba(0,0,0,.08)', borderRadius: 12, padding: '10px 16px',
                  fontSize: 13, outline: 'none', color: C.ink,
                }}
              />
              {siteSearchQuery && (
                <button
                  onClick={() => { setSiteSearchQuery(''); setShowSearchResults(false); }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-sm"
                  style={{ color: C.inkFaint, background: 'none', border: 'none', cursor: 'pointer' }}
                >
                  ✕
                </button>
              )}
            </div>

            {showSearchResults && siteSearchQuery.trim() && (
              <div style={{ marginTop: 4, background: C.surface, border: `1px solid ${C.line}`, borderRadius: 12, boxShadow: '0 8px 24px rgba(0,0,0,.12)', maxHeight: 256, overflowY: 'auto' }}>
                {searchResults.length === 0 ? (
                  <p style={{ fontSize: 12, color: C.inkFaint, padding: '12px 16px' }}>검색 결과가 없어요</p>
                ) : (
                  searchResults.map(site => {
                    const units = inspectionUnitsMap[site.id] || [];
                    const total = units.length;
                    const done = units.filter(u => u.completed).length;
                    const badgeColor =
                      total > 0 && done === total ? C.green : done > 0 ? C.amber : C.inkFaint;
                    return (
                      <button
                        key={site.id}
                        onClick={() => goToSite(site)}
                        style={{
                          width: '100%', textAlign: 'left', padding: '10px 16px', display: 'flex',
                          alignItems: 'center', justifyContent: 'space-between', gap: 8,
                          borderBottom: `1px solid ${C.bg}`, background: 'none', cursor: 'pointer',
                        }}
                      >
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: C.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.name}</span>
                          <span style={{ display: 'block', fontSize: 11, color: C.inkFaint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site.address}</span>
                        </span>
                        <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 800, padding: '4px 8px', borderRadius: 9999, background: `${badgeColor}15`, color: badgeColor }}>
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
        <p style={{ fontSize: 11, color: C.inkFaint, textAlign: 'center' }}>
          🟢 전체완료 · 🟠 일부완료 · ⚪ 미점검 &nbsp;|&nbsp; 현장 마커를 클릭하면 점검 처리를 할 수 있어요.
        </p>

        {/* 좌표가 없어 지도에 찍히지 않는 현장 — 여기서 바로 점검 처리 */}
        {noCoordSites.length > 0 && (
          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 14, padding: '14px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: '#92400e' }}>
                지도에 표시되지 않는 현장 {noCoordSites.length}곳
              </span>
              <span style={{ fontSize: 11.5, color: '#a16207' }}>
                주소는 있는데 위도·경도가 없어 마커가 안 찍혀요. 아래에서 바로 점검 처리할 수 있어요.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {noCoordSites.map(site => {
                const units = inspectionUnitsMap[site.id] || [];
                const done = units.filter(u => u.completed).length;
                const all = units.length > 0 && done === units.length;
                const color = all ? C.green : done > 0 ? C.amber : C.inkFaint;
                return (
                  <button
                    key={site.id}
                    onClick={() => goToSite(site)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 10px',
                      borderRadius: 8, border: `1px solid ${color}55`, background: '#fff', cursor: 'pointer',
                      fontSize: 12, fontWeight: 700, color: C.ink,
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
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[70vh] overflow-y-auto">
            <div className="p-4 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white">
              <h3 className="font-black text-gray-800 text-sm">같은 주소에 {siteGroupChoices.length}개 현장이 있어요</h3>
              <button onClick={() => setSiteGroupChoices(null)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div className="p-2">
              {siteGroupChoices.map(site => {
                const units = inspectionUnitsMap[site.id] || [];
                const total = units.length;
                const done = units.filter(u => u.completed).length;
                const badgeColor = total > 0 && done === total ? C.green : done > 0 ? C.amber : C.inkFaint;
                return (
                  <button
                    key={site.id}
                    onClick={() => {
                      setSelectedSite(site);
                      setPanelUnits((inspectionUnitsMap[site.id] || []).map(u => ({ ...u })));
                      setPanelNote(noteMap[site.id]?.note || '');
                      setPanelDate(new Date().toISOString().slice(0, 10));
                      setSiteGroupChoices(null);
                    }}
                    className="w-full text-left px-4 py-3 rounded-xl hover:bg-gray-50 flex items-center justify-between gap-2"
                  >
                    <span style={{ minWidth: 0 }}>
                      <span className="block text-sm font-bold text-gray-800 truncate">{site.name}</span>
                      <span className="block text-xs text-gray-400 truncate">{site.address}</span>
                    </span>
                    <span
                      style={{ flexShrink: 0, fontSize: 10, fontWeight: 800, padding: '4px 8px', borderRadius: 9999, background: `${badgeColor}15`, color: badgeColor }}
                    >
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
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[85vh] overflow-y-auto">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white">
              <div>
                <h2 className="text-lg font-black text-gray-800">{selectedSite.name}</h2>
                <p className="text-xs text-gray-400 mt-0.5">{selectedSite.address}</p>
              </div>
              <button onClick={() => setSelectedSite(null)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>

            <div className="p-5 space-y-4">
              <div className="flex flex-wrap gap-2 text-xs">
                {selectedSite.team && (
                  <span className="bg-indigo-50 text-indigo-600 px-2.5 py-1 rounded-full font-semibold">{selectedSite.team}</span>
                )}
                {selectedSite.elevatorCount > 0 && (
                  <span className="bg-gray-100 text-gray-600 px-2.5 py-1 rounded-full font-semibold">🛗 {selectedSite.elevatorCount}호기</span>
                )}
                {selectedSite.managerName && (
                  <span className="bg-gray-100 text-gray-600 px-2.5 py-1 rounded-full font-semibold">👤 {selectedSite.managerName}</span>
                )}
              </div>

              {/* ✅ 점검일 입력 */}
              <div>
                <label className="text-xs font-bold text-gray-500 uppercase mb-1 block">점검일</label>
                <input
                  type="date"
                  className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
                  value={panelDate}
                  onChange={e => setPanelDate(e.target.value)}
                />
                <p className="text-[11px] text-gray-400 mt-1">
                  오늘 체크한 호기에는 이 날짜가 저장돼요. 이미 완료된 호기의 점검일은 바뀌지 않아요.
                </p>
              </div>

              <div className="bg-gray-50 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between mb-1">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-500">{year}년 {MONTHS[month - 1]} 호기별 점검 상태</p>
                    {panelUnits.length > 0 && panelUnits.every(u => u.elevatorId.startsWith('virtual-')) && (
                      <p className="text-[11px] text-amber-600 mt-0.5 leading-snug">
                        승강기 정보가 등록되지 않은 현장이라 순번(1,2,3…)으로 저장돼요.
                      </p>
                    )}
                  </div>
                  {panelUnits.length > 1 && (
                    <div className="flex gap-1">
                      <button onClick={() => toggleAllUnits(true)} className="text-[11px] px-2 py-1 rounded-lg bg-green-100 text-green-700 font-semibold">전체완료</button>
                      <button onClick={() => toggleAllUnits(false)} className="text-[11px] px-2 py-1 rounded-lg bg-gray-200 text-gray-600 font-semibold">전체취소</button>
                    </div>
                  )}
                </div>

                {Object.entries(panelGroups).map(([dong, list]) => (
                  <div key={dong} className="space-y-1.5">
                    {dong !== '동 미지정' && (
                      <p className="text-[11px] font-bold text-indigo-500 px-1">📍 {dong}</p>
                    )}
                    {list.map(({ elevator, unit }) => {
                      const idx = panelUnits.findIndex(u => u.elevatorId === unit.elevatorId);
                      return (
                        <button
                          key={unit.elevatorId}
                          type="button"
                          onClick={() => setPanelUnits(prev => prev.map((p, i) => i === idx ? { ...p, completed: !p.completed } : p))}
                          className={`w-full flex items-center justify-between py-2.5 px-3 rounded-xl font-bold text-sm transition ${
                            unit.completed ? 'bg-green-500 text-white' : 'bg-white text-gray-500 border-2 border-dashed border-gray-300'
                          }`}
                        >
                          <span>{elevator.installationPlace ? `(${elevator.installationPlace})` : (elevator.hogiNo || '호기')}</span>
                          <span className="flex items-center gap-1.5">
                            {unit.completed && unit.inspectionDate && (
                              <span className="text-[10px] font-normal opacity-80">{unit.inspectionDate}</span>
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
                <label className="text-xs font-bold text-gray-500 uppercase mb-1 block">비고 / 특이사항</label>
                <textarea
                  className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 resize-none"
                  rows={3}
                  value={panelNote}
                  onChange={e => setPanelNote(e.target.value)}
                  placeholder="점검 중 발견된 특이사항을 기록해주세요"
                />
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => setSelectedSite(null)}
                  className="flex-1 py-3 rounded-xl border border-gray-200 text-gray-600 font-semibold hover:bg-gray-50 transition"
                >
                  취소
                </button>
                <button
                  onClick={savePanel}
                  disabled={panelSaving}
                  className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 transition disabled:opacity-60"
                >
                  {panelSaving ? '저장 중...' : '저장'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {reportPreviewOpen && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex items-center justify-between shrink-0">
              <h3 className="font-black text-gray-800">
                {reportPreviewMonthLabel.year}년 {reportPreviewMonthLabel.month}월 특이사항 리포트 미리보기
              </h3>
              <button onClick={() => setReportPreviewOpen(false)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div className="flex-1 overflow-y-auto bg-gray-50 p-4">
              {reportPreviewImg && (
                <img src={reportPreviewImg} alt="리포트 미리보기" className="w-full rounded-lg shadow border border-gray-200" />
              )}
            </div>
            <div className="p-4 border-t border-gray-100 flex gap-3 shrink-0">
              <button
                onClick={() => setReportPreviewOpen(false)}
                className="flex-1 py-3 rounded-xl border border-gray-200 text-gray-600 font-semibold hover:bg-gray-50 transition"
              >
                취소
              </button>
              <button
                onClick={confirmSaveReport}
                className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 transition"
              >
                PDF로 저장
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div style={{
          position: 'fixed', left: '50%', bottom: 92, transform: 'translateX(-50%)', zIndex: 400,
          background: '#16191f', color: '#fff', fontSize: 13, fontWeight: 700, padding: '11px 18px',
          borderRadius: 10, boxShadow: '0 10px 28px -8px rgba(0,0,0,.4)', maxWidth: '86vw', lineHeight: 1.5,
        }}>{toast}</div>
      )}

      <TabBar active="inspection" />

    </div>
  );
}
