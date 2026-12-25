'use client';

import React from 'react';
import { useEffect, useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import SearchBar from '@/components/ui/SearchBar';
import UiButton from '@/components/ui/UiButton';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';

// ─── 타입 정의 ───
interface UserInfo {
  uid: string;
  name: string;
  email: string;
  companyId: string;
  companyDisplayName: string;
  team: string;
  role: string;
  superAdmin?: boolean;
}

interface SiteItem {
  id: string;
  name: string;
  address?: string;
  elevatorCount?: number;
  phones?: string[];
  emergencyPhones?: string[];
  contractType?: string;
  contractStart?: string;
  contractEnd?: string;
  teamName?: string;
  source?: 'admin' | 'member' | 'team';
  createdAt?: string;
  managerName?: string;
  memo?: string;
  password?: string;
  maintenanceFee?: number;
  lat?: number;
  lng?: number;
}

interface ElevatorItem {
  id: string;
  dong?: string;
  hogiNo?: string;
  type?: string;
  status?: string;
  installDate?: string;
  inspectionDate?: string;
  model?: string;
  manufacturer?: string;
  mntCompany?: string;
  subCompany?: string;
  liveLoad?: string;
  ratedSpeed?: string;
  shuttleSection?: string;
  lastResult?: string;
  installationPlace?: string;
}

interface CacheRow {
  elevator_no: string;
  dong?: string;
  hogi_no?: string;
  building?: string;
  installation_place?: string;
  type?: string;
  elvtr_model?: string;
  manufacturer_name?: string;
  mnt_cpny_nm?: string;
  subcntr_cpny?: string;
  live_load?: string;
  rated_speed?: string;
  shuttle_section?: string;
  status?: string;
  last_result_nm?: string;
  exam_date?: string;
  install_date?: string;
  main_no?: string;
  road_name?: string;
  address1?: string;
  address2?: string;
}

type SortKey = 'name' | 'teamName' | 'elevatorCount' | 'contractType';

const CONTRACT_TYPES = ['종합계약', '일반계약', '분담종합계약', '분담일반계약', '종합SMART계약'];

const SORT_CHIPS: [SortKey, string][] = [
  ['name', '현장명'],
  ['teamName', '팀'],
  ['elevatorCount', '호기수'],
  ['contractType', '계약종류'],
];

const SIDO_PREFIXES = [
  '서울특별시', '서울',
  '부산광역시', '부산',
  '대구광역시', '대구',
  '인천광역시', '인천',
  '광주광역시', '광주',
  '대전광역시', '대전',
  '울산광역시', '울산',
  '세종특별자치시', '세종',
  '경기도', '경기',
  '강원특별자치도', '강원도', '강원',
  '충청북도', '충북',
  '충청남도', '충남',
  '전북특별자치도', '전라북도', '전북',
  '전라남도', '전남',
  '경상북도', '경북',
  '경상남도', '경남',
  '제주특별자치도', '제주도', '제주',
];

function cleanAddressInput(raw: string): string {
  return raw.replace(/\([^)]*\)/g, '').trim();
}

function stripSidoPrefix(raw: string): string {
  const q = raw.trim();
  for (const prefix of SIDO_PREFIXES) {
    if (q.startsWith(prefix)) {
      return q.slice(prefix.length).trim();
    }
  }
  return q;
}

function extractRoadAndNumber(q: string): { road: string; number: string } | null {
  const match = q.match(/([가-힣0-9]+(?:로|길)(?:\d*번길)?)\s*(\d+(?:-\d+)?)/);
  if (!match) return null;
  return { road: match[1], number: match[2] };
}

function normalizeElevatorNo(raw: string): { plain: string; formatted: string } | null {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length !== 7) return null;
  return {
    plain: digits,
    formatted: `${digits.slice(0, 4)}-${digits.slice(4)}`,
  };
}

function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    const w = window as any;
    if (!address?.trim() || !w.kakao?.maps?.services) { resolve(null); return; }
    const geocoder = new w.kakao.maps.services.Geocoder();
    const cleaned = stripSidoPrefix(cleanAddressInput(address));
    geocoder.addressSearch(cleaned, (result: any[], status: string) => {
      if (status === w.kakao.maps.services.Status.OK && result[0]) {
        resolve({ lat: parseFloat(result[0].y), lng: parseFloat(result[0].x) });
      } else {
        if (cleaned !== address.trim()) {
          geocoder.addressSearch(address.trim(), (result2: any[], status2: string) => {
            if (status2 === w.kakao.maps.services.Status.OK && result2[0]) {
              resolve({ lat: parseFloat(result2[0].y), lng: parseFloat(result2[0].x) });
            } else {
              resolve(null);
            }
          });
        } else {
          resolve(null);
        }
      }
    });
  });
}

function cacheRowKey(row: CacheRow, idx: number): string {
  return `${row.elevator_no || 'no'}_${row.hogi_no || ''}_${idx}`;
}

// ─── 동 이름 / 동별 호기 번호 정리 ───
// '102동동' → '102동' (끝에 반복된 '동'만 하나로). 그 외 값은 그대로 둠
function normalizeDong(v?: string | null): string {
  return String(v ?? '').trim().replace(/(동){2,}$/, '동');
}
// 화면 표시용: 동 이름 끝에 '동'이 없을 때만 붙임
function dongLabel(v?: string | null): string {
  const d = normalizeDong(v);
  if (!d) return '';
  return d.endsWith('동') ? d : `${d}동`;
}
const numOf = (v?: string | null) => parseInt(String(v ?? '').replace(/[^0-9]/g, '') || '0', 10);
// 설치위치 끝의 '-숫자' (예: 'A동-1', '1-6') → 호기 번호
const placeNo = (v?: string | null) => {
  const m = String(v ?? '').match(/-\s*([0-9]+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
};
/**
 * 등록할 호기들의 호기 번호를 동별로 다시 매김
 *  1) 설치위치에 '-숫자'가 있으면 그 숫자
 *  2) 없으면 같은 동 안에서 (기존 호기 다음부터) 1, 2, 3…
 *  3) 동이 없으면 원래 번호 그대로
 */
function assignDongHogi(
  rows: CacheRow[],
  existing: { dong?: string | null; hogi_no?: string | null }[] = [],
): (CacheRow & { dong: string; hogi_no: string })[] {
  const used: Record<string, Set<number>> = {};
  existing.forEach((e) => {
    const d = normalizeDong(e.dong);
    if (!d) return;
    (used[d] = used[d] || new Set()).add(numOf(e.hogi_no));
  });
  const out = rows.map((r) => ({ ...r, dong: normalizeDong(r.dong), hogi_no: String(r.hogi_no ?? '') }));
  // 1) 설치위치 번호 우선
  const pending: typeof out = [];
  out.forEach((r) => {
    if (!r.dong) return;
    const p = placeNo(r.installation_place);
    const set = (used[r.dong] = used[r.dong] || new Set());
    if (p > 0 && !set.has(p)) { r.hogi_no = String(p); set.add(p); }
    else pending.push(r);
  });
  // 2) 나머지는 동 안에서 원래 번호 순서대로 빈 번호에
  pending.sort((a, b) => (a.dong === b.dong ? numOf(a.hogi_no) - numOf(b.hogi_no) : a.dong.localeCompare(b.dong, 'ko', { numeric: true })));
  pending.forEach((r) => {
    const set = used[r.dong];
    let n = 1;
    while (set.has(n)) n++;
    r.hogi_no = String(n);
    set.add(n);
  });
  return out;
}

function openNavigation(site: { name?: string; address?: string; lat?: number; lng?: number }) {
  if (!site.address && !(site.lat && site.lng)) {
    alert('주소 정보가 없습니다.');
    return;
  }
  const label = encodeURIComponent(site.name || '목적지');
  if (site.lat && site.lng) {
    window.open(`https://map.kakao.com/link/to/${label},${site.lat},${site.lng}`, '_blank');
  } else if (site.address) {
    window.open(`https://map.kakao.com/link/search/${encodeURIComponent(site.address)}`, '_blank');
  }
}

const getHogiNum = (h?: string) => parseInt((h || '').replace(/[^0-9]/g, '') || '0');

export default function TeamSitesPage() {
  const router = useRouter();

  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [sites, setSites] = useState<SiteItem[]>([]);
  const [teams, setTeams] = useState<string[]>([]);

  const [siteElevators, setSiteElevators] = useState<ElevatorItem[]>([]);
  const [elevatorsLoading, setElevatorsLoading] = useState(false);
  const [totalElevatorCount, setTotalElevatorCount] = useState(0);

  const [selectedTeam, setSelectedTeam] = useState('전체');
  const [selectedContractType, setSelectedContractType] = useState('전체');
  const [groupByContract, setGroupByContract] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);

  const [showAddModal, setShowAddModal] = useState(false);
  const [addForm, setAddForm] = useState<Partial<SiteItem>>({});
  const [addLoading, setAddLoading] = useState(false);
  // 수정도 추가 모달로: 수정 중인 현장 id + 이미 등록된 호기
  const [editingSiteId, setEditingSiteId] = useState<string | null>(null);
  const [editOrigAddress, setEditOrigAddress] = useState('');
  const [existingElevs, setExistingElevs] = useState<{ elevator_no?: string; dong?: string; hogi_no?: string }[]>([]);
  const existingNos = useMemo(() => new Set(existingElevs.map((e) => String(e.elevator_no || '').replace(/[^0-9]/g, '')).filter(Boolean)), [existingElevs]);
  const isRegistered = (r: CacheRow) => !!r.elevator_no && existingNos.has(String(r.elevator_no).replace(/[^0-9]/g, ''));
  const [selectedSite, setSelectedSite] = useState<SiteItem | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [editForm, setEditForm] = useState<Partial<SiteItem>>({});
  const [expandedElevatorId, setExpandedElevatorId] = useState<string | null>(null);
  const [showSitePassword, setShowSitePassword] = useState(false);

  const [cacheSearching, setCacheSearching] = useState(false);
  const [cacheResults, setCacheResults] = useState<CacheRow[]>([]);
  const [cacheGrouped, setCacheGrouped] = useState<{ dong: string; count: number }[]>([]);
  const [selectedCacheKeys, setSelectedCacheKeys] = useState<Set<string>>(new Set());

  const [elevatorNoSearch, setElevatorNoSearch] = useState('');
  const [elevatorNoSearching, setElevatorNoSearching] = useState(false);
  const [elevatorNoResults, setElevatorNoResults] = useState<CacheRow[]>([]);

  // 번호 조회로 확보한 "원본" 도로명/번지. 주소 입력칸 글자와 무관하게 DB 원본 값 자체를 저장해두어,
  // 사용자가 주소를 직접 고치지 않는 한 수동 "건물 전체 조회" 버튼도 자동조회와 100% 동일한 조건으로 검색되게 함
  const [addressExactMatch, setAddressExactMatch] = useState<{ road: string; number: string } | null>(null);

  const isAdmin = userInfo?.role === 'admin';
  const isSuperAdmin = userInfo?.superAdmin === true;
  const canEdit = isAdmin || isSuperAdmin;
  const hasTeam = !!(userInfo?.team && userInfo.team.trim());
  const canAddSite = canEdit || hasTeam;

  // ─── 인증 ───
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }

      const { data: userData, error } = await supabase
        .from('users')
        .select('name, email, company_id, company_display_name, team, role, super_admin')
        .eq('id', session.user.id)
        .single();

      if (error || !userData) { router.push('/login'); return; }
      if (!userData.company_id) { router.push('/'); return; }

      setUserInfo({
        uid: session.user.id,
        name: userData.name || '',
        email: userData.email || session.user.email || '',
        companyId: userData.company_id,
        companyDisplayName: userData.company_display_name || '',
        team: userData.team || '',
        role: userData.role || 'member',
        superAdmin: userData.super_admin || false,
      });
      setLoading(false);
    };

    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) router.push('/login');
    });

    return () => subscription.unsubscribe();
  }, [router]);

  // ─── 카카오 지오코더 SDK 로드 ───
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as any;
    if (w.kakao?.maps?.services) return;
    const existing = document.getElementById('kakao-geocoder-sdk');
    if (existing) return;
    const script = document.createElement('script');
    script.id = 'kakao-geocoder-sdk';
    script.src = `//dapi.kakao.com/v2/maps/sdk.js?appkey=${process.env.NEXT_PUBLIC_KAKAO_MAP_KEY}&autoload=false&libraries=services`;
    script.onload = () => { w.kakao.maps.load(() => {}); };
    document.head.appendChild(script);
  }, []);

  // ─── 현장 목록 로드 ───
  const reloadSites = async (companyId?: string) => {
    const cid = companyId ?? userInfo?.companyId;
    if (!cid) return;

    const isAdminUser = userInfo?.role === 'admin' || userInfo?.superAdmin === true;
    const myTeam = (userInfo?.team || '').trim();

    if (!isAdminUser && !myTeam) {
      setSites([]);
      setTeams([]);
      setTotalElevatorCount(0);
      return;
    }

    const { data: sitesData, error } = await supabase
      .from('sites')
      .select('id, name, address, lat, lng, elevator_count, phones, emergency_phones, contract_type, contract_start, contract_end, team, source, created_at, manager_name, memo, access_code, maintenance_fee')
      .eq('company_id', cid)
      .order('created_at', { ascending: false });

    if (error) { console.error(error); return; }

    // 실제 등록된 승강기 수 (elevators 테이블) — 1,000행 제한 때문에 나눠서 끝까지 조회
    const realCount: Record<string, number> = {};
    for (let fromRow = 0; ; fromRow += 1000) {
      const { data: ev, error: evErr } = await supabase
        .from('elevators').select('site_id').eq('company_id', cid)
        .order('id').range(fromRow, fromRow + 999);
      if (evErr) { console.error(evErr); break; }
      (ev || []).forEach((e: any) => { if (e.site_id) realCount[e.site_id] = (realCount[e.site_id] || 0) + 1; });
      if (!ev || ev.length < 1000) break;
    }

    const list: SiteItem[] = (sitesData || []).map(d => ({
      id: d.id,
      name: d.name || '',
      address: d.address || '',
      lat: d.lat ?? undefined,
      lng: d.lng ?? undefined,
      // 등록된 호기가 있으면 실제 대수, 없으면 직접 입력한 대수(elevator_count)
      elevatorCount: realCount[d.id] ?? (d.elevator_count || 0),
      phones: Array.isArray(d.phones) ? d.phones : [],
      emergencyPhones: Array.isArray(d.emergency_phones) ? d.emergency_phones : [],
      contractType: d.contract_type || '',
      contractStart: d.contract_start || '',
      contractEnd: d.contract_end || '',
      teamName: d.team || '',
      source: d.source as 'admin' | 'member' | 'team',
      createdAt: d.created_at,
      managerName: d.manager_name || '',
      memo: d.memo || '',
      password: d.access_code || '',
      maintenanceFee: d.maintenance_fee || 0,
    }));

    setSites(list);

    const { data: teamRows } = await supabase
      .from('users')
      .select('team')
      .eq('company_id', cid)
      .or('super_admin.is.null,super_admin.eq.false')
      .not('team', 'is', null);

    const teamSet = new Set<string>();
    (teamRows || []).forEach(r => { const t = (r.team || '').trim(); if (t) teamSet.add(t); });
    list.forEach(s => { const t = (s.teamName || '').trim(); if (t) teamSet.add(t); });
    setTeams(Array.from(teamSet).sort());

    const siteIds = list.map(s => s.id);
    if (siteIds.length > 0) {
      const { count, error: elevError } = await supabase
        .from('elevators')
        .select('id', { count: 'exact', head: true })
        .in('site_id', siteIds);

      if (!elevError) setTotalElevatorCount(count || 0);
    } else {
      setTotalElevatorCount(0);
    }
  };

  useEffect(() => {
    if (!userInfo?.companyId) return;
    reloadSites(userInfo.companyId).catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userInfo?.companyId]);

  // ─── 현장 클릭 시 호기 로드 ───
  async function handleSiteClick(site: SiteItem) {
    setSelectedSite(site);
    setEditForm(site);
    setEditMode(false);
    setShowSitePassword(false);
    setSiteElevators([]);
    setElevatorsLoading(true);

    try {
      const { data, error } = await supabase
        .from('elevators')
        .select(`
          id, dong, hogi_no, type, status, install_date, inspection_date,
          elvtr_model, manufacturer_name, mnt_cpny_nm, subcntr_cpny,
          live_load, rated_speed, shuttle_section, last_result_nm, installation_place
        `)
        .eq('site_id', site.id)
        .order('dong', { ascending: true });

      if (error) throw error;

      const sorted = (data || []).sort((a: any, b: any) => {
        if ((a.dong || '') !== (b.dong || '')) return (a.dong || '').localeCompare(b.dong || '', 'ko', { numeric: true });
        return getHogiNum(a.hogi_no) - getHogiNum(b.hogi_no);
      });

      setSiteElevators(sorted.map((d: any) => ({
        id: d.id,
        dong: d.dong || '',
        hogiNo: d.hogi_no || '',
        type: d.type || '',
        status: d.status || '',
        installDate: d.install_date || '',
        inspectionDate: d.inspection_date || '',
        model: d.elvtr_model || '',
        manufacturer: d.manufacturer_name || '',
        mntCompany: d.mnt_cpny_nm || '',
        subCompany: d.subcntr_cpny || '',
        liveLoad: d.live_load || '',
        ratedSpeed: d.rated_speed || '',
        shuttleSection: d.shuttle_section || '',
        lastResult: d.last_result_nm || '',
        installationPlace: d.installation_place || '',
      })));
    } catch (e) {
      console.error(e);
    } finally {
      setElevatorsLoading(false);
    }
  }

  const groupedSiteElevators = useMemo(() => {
    const map: Record<string, ElevatorItem[]> = {};
    siteElevators.forEach(e => {
      const key = e.dong && e.dong.trim() ? dongLabel(e.dong) : '동 미지정';
      if (!map[key]) map[key] = [];
      map[key].push(e);
    });
    Object.values(map).forEach(arr =>
      arr.sort((a, b) => getHogiNum(a.hogiNo) - getHogiNum(b.hogiNo))
    );
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b, 'ko', { numeric: true }));
  }, [siteElevators]);

  // ── 주소/건물명 기반 승강기 캐시 조회 (버튼을 눌렀을 때만 실행 — 아파트 등 여러 대 한꺼번에 등록용) ──
  // exactRoad가 주어지면 무조건 그 값으로만 정확 매칭(eq)을 시도한다. (파싱하지 않음 — 자동/수동 결과 100% 일치 보장)
  async function searchElevatorCache(overrideQuery?: string, exactRoad?: { road: string; number: string } | null) {
    const rawQ = (overrideQuery ?? addForm.address ?? '').trim();
    if (!rawQ && !exactRoad) {
      alert('먼저 주소나 건물명을 입력해주세요.');
      return;
    }

    setCacheSearching(true);
    setCacheResults([]);
    setCacheGrouped([]);
    setSelectedCacheKeys(new Set());

    try {
      const runTextSearch = async (q: string) => {
        const { data, error } = await supabase
          .from('elevator_national_cache')
          .select('*')
          .or(`address1.ilike.%${q}%,address2.ilike.%${q}%,building.ilike.%${q}%`)
          .limit(500);
        if (error) throw error;
        return data || [];
      };

      let rows: CacheRow[] = [];

      // 1) exactRoad(원본 값)가 있으면 이것만 사용 — 텍스트 재파싱 절대 하지 않음
      if (exactRoad) {
        const { data, error } = await supabase
          .from('elevator_national_cache')
          .select('*')
          .eq('road_name', exactRoad.road)
          .eq('main_no', exactRoad.number)
          .limit(500);
        if (error) throw error;
        rows = data || [];
      } else {
        // 2) exactRoad가 없을 때만 텍스트 기반 추정 검색 (건물명 직접 입력 등)
        const cleaned = cleanAddressInput(rawQ);
        const normalizedQ = stripSidoPrefix(cleaned);

        const roadInfo = extractRoadAndNumber(normalizedQ);
        if (roadInfo) {
          const { data, error } = await supabase
            .from('elevator_national_cache')
            .select('*')
            .ilike('road_name', `%${roadInfo.road}%`)
            .ilike('main_no', `%${roadInfo.number}%`)
            .limit(500);
          if (!error && data) rows = data;
        }

        if (rows.length === 0) {
          rows = await runTextSearch(normalizedQ);
        }

        if (rows.length === 0 && normalizedQ !== rawQ) {
          rows = await runTextSearch(rawQ);
        }
      }

      setCacheResults(rows);

      const groupMap = new Map<string, number>();
      rows.forEach((r) => {
        const key = r.dong && String(r.dong).trim() ? dongLabel(r.dong) : '동 정보 없음';
        groupMap.set(key, (groupMap.get(key) || 0) + 1);
      });
      setCacheGrouped(Array.from(groupMap.entries()).map(([dong, count]) => ({ dong, count })));

      const myCompanyName = (userInfo?.companyDisplayName || '').trim();
      const autoSelected = new Set<string>();
      rows.forEach((r, idx) => {
        if (myCompanyName && r.mnt_cpny_nm && r.mnt_cpny_nm.includes(myCompanyName)) {
          autoSelected.add(cacheRowKey(r, idx));
        }
      });
      setSelectedCacheKeys(autoSelected);
      setAddForm(prev => ({ ...prev, elevatorCount: autoSelected.size || 0 }));

      if (rows.length === 0) {
        alert('일치하는 승강기 정보를 찾지 못했어요. 주소나 건물명을 다시 확인해주세요.');
      } else if (autoSelected.size === 0) {
        alert(`${rows.length}대가 조회됐어요. 이 중 우리 회사가 관리하는 호기만 체크한 뒤 저장해주세요. (같은 주소에 다른 관리업체 승강기가 섞여 있을 수 있어요)`);
      }
    } catch (e: any) {
      console.error(e);
      alert(`조회 중 오류가 발생했어요\n\n[디버그] ${e?.message || e?.details || e?.hint || JSON.stringify(e)}`);
    } finally {
      setCacheSearching(false);
    }
  }

  // ── 승강기 번호(7자리)로 검색 ──
  async function searchByElevatorNo() {
    const norm = normalizeElevatorNo(elevatorNoSearch);
    if (!norm) {
      alert('승강기 번호 7자리를 정확히 입력해주세요. (예: 1234567 또는 1234-567)');
      return;
    }

    setElevatorNoSearching(true);
    setElevatorNoResults([]);

    try {
      const { data, error } = await supabase
        .from('elevator_national_cache')
        .select('*')
        .or(`elevator_no.eq.${norm.plain},elevator_no.eq.${norm.formatted}`)
        .limit(20);

      if (error) throw error;

      if (!data || data.length === 0) {
        alert('해당 번호의 승강기를 찾지 못했어요. 번호를 다시 확인해주세요.');
        return;
      }

      if (data.length === 1) {
        await selectElevatorNoResult(data[0]);
      } else {
        setElevatorNoResults(data);
      }
    } catch (e) {
      console.error(e);
      alert('조회 중 오류가 발생했어요.');
    } finally {
      setElevatorNoSearching(false);
    }
  }

  // ── 번호 조회 결과 선택 → 현장명·주소를 채우고, 원본 road_name/main_no를 저장해둔 뒤
  //     그 원본 값 그대로 건물 전체 조회를 자동 실행 (수동 버튼도 이 원본 값을 그대로 재사용함) ──
  async function selectElevatorNoResult(row: CacheRow) {
    const buildingName = row.building || '';
    const addressText = row.road_name
      ? `${row.road_name}${row.main_no ? ` ${row.main_no}` : ''}`
      : (row.address1 || row.address2 || '');

    // 수정 중에는 이미 입력된 현장명·주소를 덮어쓰지 않음 (비어 있을 때만 채움)
    setAddForm(prev => ({
      ...prev,
      name: editingSiteId ? (prev.name || buildingName) : (buildingName || prev.name),
      address: editingSiteId ? (prev.address || addressText) : (addressText || prev.address),
    }));
    setElevatorNoResults([]);
    setElevatorNoSearch('');

    const exact = (row.road_name && row.main_no) ? { road: row.road_name, number: row.main_no } : null;
    setAddressExactMatch(exact);

    if (exact) {
      await searchElevatorCache(addressText, exact);
    } else {
       const queryText = addressText || buildingName; 
      if (queryText) await searchElevatorCache(queryText, null);
    }
  }

  function toggleCacheRow(key: string) {
    setSelectedCacheKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      setAddForm(f => ({ ...f, elevatorCount: next.size }));
      return next;
    });
  }

  function selectAllCache() {
    const all = new Set(cacheResults.map((r, idx) => cacheRowKey(r, idx)));
    setSelectedCacheKeys(all);
    setAddForm(prev => ({ ...prev, elevatorCount: all.size }));
  }

  function clearAllCache() {
    setSelectedCacheKeys(new Set());
    setAddForm(prev => ({ ...prev, elevatorCount: 0 }));
  }

  const contractTypeOptions = Array.from(
    new Set(sites.map(s => s.contractType).filter((v): v is string => !!v))
  ).sort();

  const filteredSites = sites
    .filter(s => {
      if (selectedTeam !== '전체' && s.teamName !== selectedTeam) return false;
      if (canEdit && selectedContractType !== '전체' && s.contractType !== selectedContractType) return false;
      if (searchText) {
        const q = searchText.toLowerCase();
        return (
          s.name?.toLowerCase().includes(q) ||
          s.teamName?.toLowerCase().includes(q) ||
          s.managerName?.toLowerCase().includes(q) ||
          (s.phones || []).some(p => p.toLowerCase().includes(q)) ||
          (s.emergencyPhones || []).some(p => p.toLowerCase().includes(q))
        );
      }
      return true;
    })
    .sort((a, b) => {
      let valA: string | number = '';
      let valB: string | number = '';
      if (sortKey === 'name') { valA = a.name || ''; valB = b.name || ''; }
      else if (sortKey === 'teamName') { valA = a.teamName || ''; valB = b.teamName || ''; }
      else if (sortKey === 'elevatorCount') { valA = a.elevatorCount || 0; valB = b.elevatorCount || 0; }
      else if (sortKey === 'contractType') { valA = a.contractType || ''; valB = b.contractType || ''; }
      if (valA < valB) return sortAsc ? -1 : 1;
      if (valA > valB) return sortAsc ? 1 : -1;
      return 0;
    });

  const filteredElevatorCount = filteredSites.reduce((sum, s) => sum + (s.elevatorCount || 0), 0);
  const filteredFeeSum = filteredSites.reduce((sum, s) => sum + (s.maintenanceFee || 0), 0);

  const groupedByContract = filteredSites.reduce((acc, s) => {
    const key = s.contractType || '미분류';
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {} as Record<string, SiteItem[]>);

  const groupKeys = Object.keys(groupedByContract).sort(
    (a, b) => groupedByContract[b].length - groupedByContract[a].length
  );

  function handleSort(key: SortKey) {
    if (sortKey === key) setSortAsc(!sortAsc);
    else { setSortKey(key); setSortAsc(true); }
  }

  // ─── 캐시 행 → elevators insert 행 (추가·수정 공용) ───
  function buildElevatorRows(rows: (CacheRow & { dong: string; hogi_no: string })[], siteId: string) {
    if (!userInfo) return [];
    return rows.map((r) => ({
          site_id: siteId,
          company_id: userInfo.companyId,
          elevator_no: r.elevator_no,
          dong: r.dong,
          hogi_no: r.hogi_no,
          unit_number: r.hogi_no,
          building: r.building,
          installation_place: r.installation_place,
          type: r.type,
          model: r.elvtr_model,
          elvtr_model: r.elvtr_model,
          manufacturer: r.manufacturer_name,
          manufacturer_name: r.manufacturer_name,
          mnt_company: r.mnt_cpny_nm,
          mnt_cpny_nm: r.mnt_cpny_nm,
          sub_company: r.subcntr_cpny,
          subcntr_cpny: r.subcntr_cpny,
          live_load: r.live_load,
          rated_speed: r.rated_speed,
          shuttle_section: r.shuttle_section,
          status: r.status,
          last_result: r.last_result_nm,
          last_result_nm: r.last_result_nm,
          inspection_date: r.exam_date,
          exam_date: r.exam_date,
          install_date: r.install_date,
          main_no: r.main_no,
          road_name: r.road_name,
          created_at: new Date().toISOString(),
        }));
  }

  // ─── 현장 추가 ───
  async function handleAddSite() {
    if (editingSiteId) return handleEditViaModal();
    if (!addForm.name?.trim() || !userInfo?.companyId) return;
    if (!canEdit && !userInfo?.team) {
      alert('배정된 팀이 없어 현장을 추가할 수 없어요. 관리자에게 팀 배정을 요청해주세요.');
      return;
    }
    setAddLoading(true);
    try {
      const coords = addForm.address ? await geocodeAddress(addForm.address) : null;

      const selectedRows = cacheResults.filter((r, idx) => selectedCacheKeys.has(cacheRowKey(r, idx)));

      // 승강기를 조회해서 1대 이상 체크해야 등록 가능 (호기 없는 현장 방지)
      if (selectedRows.length === 0) {
        alert('승강기를 조회해서 우리 회사가 관리하는 호기를 1대 이상 체크해야 등록할 수 있어요.\n\n승강기 번호 또는 주소로 먼저 조회해 주세요.');
        setAddLoading(false);
        return;
      }

      const teamToSave = canEdit ? (addForm.teamName || '') : (userInfo.team || '');

      const cleanedPhones = (addForm.phones || []).map(p => p.trim()).filter(p => p !== '');
      const cleanedEmergencyPhones = (addForm.emergencyPhones || []).map(p => p.trim()).filter(p => p !== '');

      const { data: newSite, error } = await supabase
        .from('sites')
        .insert({
          name: addForm.name,
          site_name: addForm.name,
          address: addForm.address || '',
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          phones: cleanedPhones,
          emergency_phones: cleanedEmergencyPhones,
          contract_type: addForm.contractType || '',
          contract_start: addForm.contractStart || null,
          contract_end: addForm.contractEnd || null,
          elevator_count: selectedRows.length,
          team: teamToSave,
          manager_name: addForm.managerName || '',
          memo: addForm.memo || '',
          access_code: addForm.password || '',
          maintenance_fee: addForm.maintenanceFee || 0,
          source: 'team',
          company_id: userInfo.companyId,
          created_by: userInfo.uid,
          created_at: new Date().toISOString(),
        })
        .select('id')
        .single();

      if (error) throw error;

      if (!coords && addForm.address) {
        console.warn('좌표를 찾지 못했습니다. 지도에 표시되지 않을 수 있어요:', addForm.address);
      }

      if (newSite?.id && selectedRows.length > 0) {
        // 동 이름 정리('102동동'→'102동') + 동별 호기 번호 (새 현장이라 기존 호기 없음)
        const fixedRows = assignDongHogi(selectedRows);
        const elevatorRows = buildElevatorRows(fixedRows, newSite.id);

        const { error: elevError } = await supabase.from('elevators').insert(elevatorRows);
        if (elevError) {
          console.error('호기 자동 저장 오류:', elevError);
          alert('현장은 저장됐지만 호기 정보 자동 저장 중 오류가 있었어요.');
        }
      }

      setShowAddModal(false);
      setAddForm({});
      setCacheResults([]);
      setCacheGrouped([]);
      setSelectedCacheKeys(new Set());
      setElevatorNoSearch('');
      setElevatorNoResults([]);
      setAddressExactMatch(null);
      await reloadSites();
    } catch (e) {
      console.error(e);
    } finally {
      setAddLoading(false);
    }
  }

  // ─── 수정: 추가 모달을 수정 모드로 열기 ───
  async function openEditInAddModal(site: SiteItem) {
    setAddForm({ ...site });
    setEditingSiteId(site.id);
    setEditOrigAddress(site.address || '');
    setCacheResults([]);
    setCacheGrouped([]);
    setSelectedCacheKeys(new Set());
    setElevatorNoSearch('');
    setElevatorNoResults([]);
    setAddressExactMatch(null);
    setSelectedSite(null);
    setExpandedElevatorId(null);
    setShowAddModal(true);
    const { data } = await supabase.from('elevators').select('elevator_no, dong, hogi_no').eq('site_id', site.id);
    setExistingElevs(data || []);
  }

  function closeAddModal() {
    setShowAddModal(false);
    setAddForm({});
    setCacheResults([]);
    setCacheGrouped([]);
    setSelectedCacheKeys(new Set());
    setElevatorNoSearch('');
    setElevatorNoResults([]);
    setAddressExactMatch(null);
    setEditingSiteId(null);
    setExistingElevs([]);
  }

  // ─── 수정 저장 (현장 정보 + 새로 체크한 호기만 추가) ───
  async function handleEditViaModal() {
    if (!editingSiteId || !userInfo?.companyId || !addForm.name?.trim()) return;
    setAddLoading(true);
    try {
      const addressChanged = (addForm.address || '') !== editOrigAddress;
      const coords = addressChanged && addForm.address ? await geocodeAddress(addForm.address) : null;
      const cleanedPhones = (addForm.phones || []).map(p => p.trim()).filter(p => p !== '');
      const cleanedEmergencyPhones = (addForm.emergencyPhones || []).map(p => p.trim()).filter(p => p !== '');

      const newRows = cacheResults.filter((r, idx) => selectedCacheKeys.has(cacheRowKey(r, idx)) && !isRegistered(r));
      const totalElev = existingElevs.length + newRows.length;

      const { error } = await supabase.from('sites').update({
        name: addForm.name,
        site_name: addForm.name,
        address: addForm.address || '',
        ...(addressChanged ? { lat: coords?.lat ?? null, lng: coords?.lng ?? null } : {}),
        phones: cleanedPhones,
        emergency_phones: cleanedEmergencyPhones,
        contract_type: addForm.contractType || '',
        contract_start: addForm.contractStart || null,
        contract_end: addForm.contractEnd || null,
        elevator_count: totalElev || addForm.elevatorCount || 0,
        ...(canEdit ? { team: addForm.teamName || '' } : {}),
        manager_name: addForm.managerName || '',
        memo: addForm.memo || '',
        access_code: addForm.password || '',
        maintenance_fee: addForm.maintenanceFee || 0,
        updated_at: new Date().toISOString(),
      }).eq('id', editingSiteId);
      if (error) throw error;

      if (newRows.length > 0) {
        // 기존 호기 번호를 피해서 동별 번호 부여
        const fixed = assignDongHogi(newRows, existingElevs);
        const { error: elevError } = await supabase.from('elevators').insert(buildElevatorRows(fixed, editingSiteId));
        if (elevError) {
          console.error('호기 추가 오류:', elevError);
          alert('현장 정보는 저장됐지만 호기 추가 중 오류가 있었어요.');
        }
      }

      closeAddModal();
      await reloadSites();
    } catch (e: any) {
      console.error(e);
      alert('저장 실패: ' + (e?.message || e));
    } finally {
      setAddLoading(false);
    }
  }

  // ─── 현장 수정 (기존 상세 모달 안 수정 — 현재는 사용하지 않음) ───
  async function handleEditSave() {
    if (!selectedSite || !userInfo?.companyId) return;
    try {
      const addressChanged = (editForm.address || '') !== (selectedSite.address || '');
      const coords = addressChanged && editForm.address
        ? await geocodeAddress(editForm.address)
        : null;

      if (addressChanged && editForm.address && !coords) {
        console.warn('좌표를 찾지 못했습니다. 지도에 표시되지 않을 수 있어요:', editForm.address);
      }

      const cleanedPhones = (editForm.phones || []).map(p => p.trim()).filter(p => p !== '');
      const cleanedEmergencyPhones = (editForm.emergencyPhones || []).map(p => p.trim()).filter(p => p !== '');

      const { error } = await supabase
        .from('sites')
        .update({
          name: editForm.name,
          site_name: editForm.name,
          address: editForm.address || '',
          ...(addressChanged ? { lat: coords?.lat ?? null, lng: coords?.lng ?? null } : {}),
          phones: cleanedPhones,
          emergency_phones: cleanedEmergencyPhones,
          contract_type: editForm.contractType || '',
          contract_start: editForm.contractStart || null,
          contract_end: editForm.contractEnd || null,
          elevator_count: editForm.elevatorCount || 0,
          team: editForm.teamName || '',
          manager_name: editForm.managerName || '',
          memo: editForm.memo || '',
          access_code: editForm.password || '',
          maintenance_fee: editForm.maintenanceFee || 0,
          updated_at: new Date().toISOString(),
        })
        .eq('id', selectedSite.id);

      if (error) throw error;

      const updated = {
        ...selectedSite,
        ...editForm,
        phones: cleanedPhones,
        emergencyPhones: cleanedEmergencyPhones,
        ...(addressChanged ? { lat: coords?.lat, lng: coords?.lng } : {}),
      };
      setEditMode(false);
      setSelectedSite(updated);
      setSites(prev => prev.map(s => s.id === selectedSite.id ? updated : s));
    } catch (e) {
      console.error(e);
    }
  }

  // ─── 현장 삭제 ───
  async function handleDeleteSite(siteId: string) {
    if (!userInfo?.companyId) return;
    if (!confirm('현장을 삭제할까요?')) return;
    try {
      const { error } = await supabase
        .from('sites')
        .delete()
        .eq('id', siteId);

      if (error) throw error;

      setSelectedSite(null);
      setSites(prev => prev.filter(s => s.id !== siteId));
    } catch (e) {
      console.error(e);
      alert('❌ 삭제 중 오류가 발생했어요.');
    }
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: C.inkDim, fontSize: 16 }}>로딩 중...</div>
    </div>
  );

  return (
    <div className="lf-ts" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 상단 헤더 */}
      <PageHeader
        maxWidth={1180}
        eyebrow={`총 ${filteredSites.length}개 현장`}
        title="팀별 현장"
        right={
          canAddSite ? (
            <UiButton
              variant="primary"
              height={34}
              onClick={() => {
                setAddForm(canEdit ? {} : { teamName: userInfo?.team || '' });
                setCacheResults([]);
                setCacheGrouped([]);
                setSelectedCacheKeys(new Set());
                setElevatorNoSearch('');
                setElevatorNoResults([]);
                setAddressExactMatch(null);
                setEditingSiteId(null);
                setExistingElevs([]);
                setShowAddModal(true);
              }}
            >
              + 추가
            </UiButton>
          ) : undefined
        }
      />

      <div className="lf-ts-main" style={{ maxWidth: 1180, margin: '0 auto', padding: '14px 16px 0' }}>

        {/* 검색 + 필터 */}
        <div className="lf-ts-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' }}>
          <SearchBar
            value={searchText}
            onChange={setSearchText}
            placeholder="현장명 · 팀명 · 담당자 · 전화번호 · 비통번호 검색"
            style={{ flex: '1 1 260px' }}
          />

          <select
            className="lf-select lf-ts-select"
            value={selectedTeam}
            onChange={e => setSelectedTeam(e.target.value)}
            aria-label="팀 필터"
            style={{ ...lfSelectStyle, height: 48, borderRadius: 14 }}
          >
            <option value="전체">전체 팀</option>
            {teams.map(t => <option key={t} value={t}>{t}</option>)}
          </select>

          {canEdit && (
            <>
              <select
                className="lf-select lf-ts-select"
                value={selectedContractType}
                onChange={e => setSelectedContractType(e.target.value)}
                aria-label="계약종류 필터"
                style={{ ...lfSelectStyle, height: 48, borderRadius: 14 }}
              >
                <option value="전체">전체 계약종류</option>
                {contractTypeOptions.map(c => <option key={c} value={c}>{c}</option>)}
              </select>

              <UiButton
                className="lf-ts-groupbtn"
                size="md"
                height={48}
                variant={groupByContract ? 'primary' : 'secondary'}
                onClick={() => setGroupByContract(!groupByContract)}
                style={{ borderRadius: 14 }}
              >
                계약종류별 모아보기
              </UiButton>
            </>
          )}
        </div>

        {/* 요약 + 정렬 칩 */}
        <div className="lf-ts-sumrow">
          <div className="lf-ts-sumline">
            총 <b>{filteredSites.length}</b>개 현장<span className="lf-ts-sep">·</span>승강기 <b>{filteredElevatorCount}</b>대<span className="lf-ts-sep">·</span>월 보수료 <b>{filteredFeeSum.toLocaleString()}</b>원
          </div>
          <div className="lf-ts-sorts" role="group" aria-label="정렬">
            <span className="lf-ts-slabel">정렬</span>
            {SORT_CHIPS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`lf-ts-chip${sortKey === key ? ' on' : ''}`}
                aria-pressed={sortKey === key}
                onClick={() => handleSort(key)}
              >
                {label}
                {sortKey === key && <span className="lf-ts-chip-ar" aria-hidden>{sortAsc ? '↑' : '↓'}</span>}
              </button>
            ))}
          </div>
        </div>

        {/* 카드 그리드 */}
        {filteredSites.length === 0 ? (
          <div className="lf-ts-empty">
            <p className="lf-ts-empty-ic">🏢</p>
            {selectedTeam !== '전체' ? (
              <>
                <p className="lf-ts-empty-t">{selectedTeam}에 배정된 현장이 없어요</p>
                {canEdit && (
                  <p className="lf-ts-empty-sub">+ 추가 버튼으로 배정하거나, 기존 현장을 수정해 팀을 바꿀 수 있어요</p>
                )}
              </>
            ) : (
              <p className="lf-ts-empty-t">팀별 현장이 없어요</p>
            )}
          </div>
        ) : groupByContract ? (
          <div className="lf-ts-groups">
            {groupKeys.map(key => (
              <section key={key} className="lf-ts-group">
                <div className="lf-ts-grouphead">
                  <span className="lf-ts-groupname">📂 {key}</span>
                  <span className="lf-ts-groupmeta">
                    {groupedByContract[key].length}개 현장 · {groupedByContract[key].reduce((sum, s) => sum + (s.elevatorCount || 0), 0)}대 · 보수료 {groupedByContract[key].reduce((sum, s) => sum + (s.maintenanceFee || 0), 0).toLocaleString()}원
                  </span>
                </div>
                <div className="lf-ts-grid">
                  {groupedByContract[key].map(site => (
                    <SiteCard key={site.id} site={site} canEdit={canEdit}
                      onClick={() => handleSiteClick(site)}
                      onDelete={() => handleDeleteSite(site.id)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="lf-ts-grid">
            {filteredSites.map(site => (
              <SiteCard key={site.id} site={site} canEdit={canEdit}
                onClick={() => handleSiteClick(site)}
                onDelete={() => handleDeleteSite(site.id)} />
            ))}
          </div>
        )}
      </div>

      {/* ─── 현장 추가 모달 ─── */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5">
            <h2 className="font-bold text-lg mb-1">{editingSiteId ? '현장 수정' : '+ 팀별 현장 추가'}</h2>
            {editingSiteId ? (
              <p className="text-xs text-gray-500 mb-4">
                등록된 호기 {existingElevs.length}대 · 승강기 번호나 주소로 조회해서 빠진 호기를 체크하면 추가돼요
              </p>
            ) : <div className="mb-3" />}
            <div className="space-y-3">

              {/* 승강기 번호로 빠른 검색 */}
              <div className="bg-indigo-50 rounded-xl p-3">
                <label className="text-sm font-medium text-indigo-700 mb-1 block">
                  🔢 승강기 번호로 현장명·주소 채우기
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={elevatorNoSearch}
                    onChange={e => setElevatorNoSearch(e.target.value)}
                    placeholder="예: 1234567 또는 1234-567"
                    className="flex-1 border rounded-xl px-3 py-2 text-sm bg-white"
                  />
                  <button
                    type="button"
                    onClick={searchByElevatorNo}
                    disabled={elevatorNoSearching}
                    className="px-3 py-2 bg-indigo-500 hover:bg-indigo-600 text-white rounded-xl text-sm font-medium whitespace-nowrap disabled:opacity-50"
                  >
                    {elevatorNoSearching ? '조회 중...' : '🔍 번호 조회'}
                  </button>
                </div>
                <p className="text-xs text-indigo-400 mt-1">
                  현장명·주소가 자동으로 채워지고, 이어서 같은 건물의 승강기 대수까지 함께 조회돼요. 아래 결과에서 우리 회사가 관리하는 호기만 체크해 저장하세요.
                </p>

                {elevatorNoResults.length > 1 && (
                  <div className="mt-2 space-y-1 bg-white rounded-lg border border-indigo-100 p-1.5 max-h-40 overflow-y-auto">
                    <p className="text-xs text-gray-500 px-1 pb-1">일치하는 결과가 여러 건이에요. 하나를 선택해주세요.</p>
                    {elevatorNoResults.map((r, idx) => (
                      <button
                        type="button"
                        key={`${r.elevator_no}_${idx}`}
                        onClick={() => selectElevatorNoResult(r)}
                        className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-indigo-50 text-xs"
                      >
                        <span className="font-medium text-gray-700">{r.building || '건물명 없음'}</span>
                        <span className="text-gray-400 ml-1">{r.road_name}{r.main_no ? ` ${r.main_no}` : ''}</span>
                        <span className="text-gray-400 ml-1 font-mono">· {r.elevator_no}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 현장명 */}
              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">현장명 *</label>
                <input
                  type="text"
                  value={addForm.name || ''}
                  onChange={e => setAddForm(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full border rounded-xl px-3 py-2 text-sm"
                />
              </div>

              {/* 주소 + 건물 전체 조회 */}
              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">주소</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={addForm.address || ''}
                    onChange={e => {
                      setAddForm(prev => ({ ...prev, address: e.target.value }));
                      // 사용자가 주소를 직접 고치면 원본 일치 보장이 깨지므로 기억해둔 값 초기화
                      setAddressExactMatch(null);
                    }}
                    className="flex-1 border rounded-xl px-3 py-2 text-sm"
                    placeholder="도로명주소 또는 건물(아파트)명"
                  />
                  <button
                    type="button"
                    onClick={() => searchElevatorCache(addForm.address, addressExactMatch)}
                    disabled={cacheSearching}
                    className="px-3 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-sm font-medium whitespace-nowrap disabled:opacity-50"
                  >
                    {cacheSearching ? '조회 중...' : '🏢 건물 전체 조회'}
                  </button>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  아파트처럼 승강기가 여러 대인 현장은 이 버튼을 눌러 같은 건물의 승강기를 한꺼번에 불러올 수 있어요. 승강기 번호로 조회한 경우엔 자동으로 이미 실행되며, 주소를 고치지 않는 한 이 버튼을 다시 눌러도 항상 같은 결과가 나와요.
                </p>

                {cacheResults.length > 0 && (
                  <div className="mt-2 bg-blue-50 rounded-xl p-3 text-sm">
                    <div className="flex items-center justify-between mb-2">
                      <p className="font-medium text-blue-700">
                        ✅ 총 {cacheResults.length}대 조회됨 · <span className="text-green-700">{selectedCacheKeys.size}대 선택됨</span>
                      </p>
                      <div className="flex gap-1">
                        <button type="button" onClick={selectAllCache}
                          className="text-xs bg-white border border-blue-300 text-blue-600 px-2 py-0.5 rounded-full">
                          전체 선택
                        </button>
                        <button type="button" onClick={clearAllCache}
                          className="text-xs bg-white border border-gray-300 text-gray-500 px-2 py-0.5 rounded-full">
                          전체 해제
                        </button>
                      </div>
                    </div>

                    <p className="text-xs text-orange-600 mb-2">
                      ⚠️ 같은 주소에 다른 관리업체 승강기가 섞여 나올 수 있어요. 관리업체명을 확인해서 우리 회사가 관리하는 호기만 체크해주세요.
                    </p>

                    <div className="max-h-60 overflow-y-auto space-y-1 bg-white rounded-lg border border-blue-100 p-1.5">
                      {cacheResults.map((r, idx) => {
                        const key = cacheRowKey(r, idx);
                        const registered = isRegistered(r);
                        const checked = registered || selectedCacheKeys.has(key);
                        return (
                          <label key={key}
                            className={`flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer text-xs ${
                              registered ? 'bg-gray-50 opacity-60 cursor-default' : checked ? 'bg-green-50' : 'hover:bg-gray-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => { if (!registered) toggleCacheRow(key); }}
                              disabled={registered}
                              className="shrink-0"
                            />
                            <span className="w-14 shrink-0 font-medium text-gray-700">
                              {r.dong ? dongLabel(r.dong) : '동 없음'}
                            </span>
                            <span className="w-14 shrink-0 text-gray-600">{r.hogi_no || '-'}호기</span>
                            <span className="w-20 shrink-0 text-gray-400 font-mono">{r.elevator_no || '-'}</span>
                            <span className="flex-1 truncate text-gray-500">{r.mnt_cpny_nm || '관리업체 정보 없음'}</span>
                            {registered && <span className="shrink-0 text-[10px] font-bold text-gray-500 bg-white border px-1.5 py-0.5 rounded">등록됨</span>}
                          </label>
                        );
                      })}
                    </div>

                    {cacheGrouped.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {cacheGrouped.map(g => (
                          <span key={g.dong} className="text-xs bg-white border border-blue-200 px-2 py-0.5 rounded-full text-blue-600">
                            {g.dong} {g.count}대
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {[
                { label: '담당자', field: 'managerName', type: 'text' },
                { label: '비밀번호', field: 'password', type: 'text' },
                { label: '보수료(원)', field: 'maintenanceFee', type: 'number' },
                { label: '메모', field: 'memo', type: 'text' },
              ].map(({ label, field, type }) => (
                <div key={field}>
                  <label className="text-sm text-gray-600 mb-0.5 block">{label}</label>
                  <input
                    type={type === 'number' ? 'text' : type} inputMode={type === 'number' ? 'numeric' : undefined}
                    value={field === 'maintenanceFee' ? (addForm.maintenanceFee ? Number(addForm.maintenanceFee).toLocaleString() : '') : (addForm as Record<string, unknown>)[field] as string || ''}
                    onChange={e => setAddForm(prev => ({
                      ...prev,
                      [field]: type === 'number' ? Number(e.target.value.replace(/[^0-9]/g, '')) : e.target.value,
                    }))}
                    className="w-full border rounded-xl px-3 py-2 text-sm"
                  />
                </div>
              ))}

              {/* 전화번호 */}
              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">전화번호</label>
                <PhoneListEditor
                  phones={addForm.phones || []}
                  onChange={(phones) => setAddForm(prev => ({ ...prev, phones }))}
                />
              </div>

              {/* 비통번호 */}
              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">비통번호</label>
                <PhoneListEditor
                  phones={addForm.emergencyPhones || []}
                  onChange={(phones) => setAddForm(prev => ({ ...prev, emergencyPhones: phones }))}
                />
              </div>

              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">계약종류</label>
                <select
                  value={addForm.contractType || ''}
                  onChange={e => setAddForm(prev => ({ ...prev, contractType: e.target.value }))}
                  className="w-full border rounded-xl px-3 py-2 text-sm"
                >
                  <option value="">선택 안 함</option>
                  {CONTRACT_TYPES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>

              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">계약 기간</label>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={addForm.contractStart || ''}
                    onChange={e => setAddForm(prev => ({ ...prev, contractStart: e.target.value }))}
                    className="flex-1 border rounded-xl px-3 py-2 text-sm"
                  />
                  <span className="text-gray-400 text-sm">~</span>
                  <input
                    type="date"
                    value={addForm.contractEnd || ''}
                    onChange={e => setAddForm(prev => ({ ...prev, contractEnd: e.target.value }))}
                    className="flex-1 border rounded-xl px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="text-sm text-gray-600 mb-0.5 block">팀 배정</label>
                {canEdit ? (
                  <select
                    value={addForm.teamName || ''}
                    onChange={e => setAddForm(prev => ({ ...prev, teamName: e.target.value }))}
                    className="w-full border rounded-xl px-3 py-2 text-sm"
                  >
                    <option value="">팀 미배정</option>
                    {teams.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={userInfo?.team || ''}
                    disabled
                    className="w-full border rounded-xl px-3 py-2 text-sm bg-gray-100 text-gray-500"
                  />
                )}
              </div>
            </div>
            <div className={`mt-4 rounded-xl px-3 py-2 text-xs font-medium ${
              editingSiteId ? 'bg-gray-50 text-gray-500'
              : selectedCacheKeys.size > 0 ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'
            }`}>
              {editingSiteId
                ? `등록된 호기 ${existingElevs.length}대${selectedCacheKeys.size ? ` + 추가 ${cacheResults.filter((r, i) => selectedCacheKeys.has(cacheRowKey(r, i)) && !isRegistered(r)).length}대` : ''}`
                : selectedCacheKeys.size > 0
                  ? `승강기 ${selectedCacheKeys.size}대가 함께 등록돼요`
                  : '승강기를 조회해서 1대 이상 체크해야 저장할 수 있어요'}
            </div>
            <div className="flex gap-2 mt-2">
              <button
                onClick={closeAddModal}
                className="flex-1 py-2 border rounded-xl text-sm text-gray-600"
              >
                취소
              </button>
              <button onClick={handleAddSite} disabled={addLoading || (!editingSiteId && selectedCacheKeys.size === 0)}
                title={!editingSiteId && selectedCacheKeys.size === 0 ? '승강기를 조회해서 1대 이상 체크해 주세요' : undefined}
                className="flex-1 py-2 bg-blue-500 text-white rounded-xl text-sm font-medium disabled:opacity-50">
                {addLoading ? '저장 중...' : editingSiteId ? '수정 저장' : '저장'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 현장 상세 모달 ─── */}
      {selectedSite && (() => {
        const isOwnTeamSite = hasTeam && selectedSite.teamName === userInfo?.team;
        const canManageThisSite = canEdit || isOwnTeamSite;
        return (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-bold text-lg">{selectedSite.name}</h2>
              <button onClick={() => { setSelectedSite(null); setExpandedElevatorId(null); }} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>

            {!editMode ? (
              <>
                <div className="space-y-1.5 text-sm">
                  {[
                    { label: '배정 팀', value: selectedSite.teamName },
                    { label: '담당자', value: selectedSite.managerName },
                    { label: '계약종류', value: selectedSite.contractType },
                    {
                      label: '계약 기간',
                      value: (selectedSite.contractStart || selectedSite.contractEnd)
                        ? `${selectedSite.contractStart || '?'} ~ ${selectedSite.contractEnd || '?'}`
                        : undefined,
                    },
                    { label: '승강기 대수', value: selectedSite.elevatorCount ? `${selectedSite.elevatorCount}대` : undefined },
                    { label: '메모', value: selectedSite.memo },
                    { label: '보수료', value: selectedSite.maintenanceFee ? `${selectedSite.maintenanceFee.toLocaleString()}원` : undefined },
                  ].filter(i => i.value).map(({ label, value }) => (
                    <div key={label} className="flex justify-between py-1.5 border-b last:border-0">
                      <span className="text-gray-500">{label}</span>
                      <span className="font-medium text-gray-800">{value}</span>
                    </div>
                  ))}

                  {selectedSite.address && (
                    <div
                      onClick={() => openNavigation(selectedSite)}
                      className="flex justify-between items-start py-1.5 border-b last:border-0 cursor-pointer"
                    >
                      <span className="text-gray-500 shrink-0">주소</span>
                      <span className="font-medium text-blue-600 text-right ml-2">
                        📍 {selectedSite.address}
                      </span>
                    </div>
                  )}

                  {selectedSite.phones && selectedSite.phones.length > 0 && (
                    <div className="py-1.5 border-b last:border-0">
                      <span className="text-gray-500 block mb-1">전화번호</span>
                      <div className="flex flex-col gap-1">
                        {selectedSite.phones.map((phone, i) => (
                          <a
                            key={i}
                            href={`tel:${phone}`}
                            className="flex items-center justify-between text-blue-600 font-medium py-0.5"
                          >
                            <span>{phone}</span>
                            <PhoneIcon color="#2563eb" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {selectedSite.emergencyPhones && selectedSite.emergencyPhones.length > 0 && (
                    <div className="py-1.5 border-b last:border-0">
                      <span className="text-gray-500 block mb-1">비통번호</span>
                      <div className="flex flex-col gap-1">
                        {selectedSite.emergencyPhones.map((phone, i) => (
                          <a
                            key={i}
                            href={`tel:${phone}`}
                            className="flex items-center justify-between text-red-600 font-medium py-0.5"
                          >
                            <span>{phone}</span>
                            <PhoneIcon color="#dc2626" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {selectedSite.password && (
                    <div className="flex justify-between items-center py-1.5 border-b last:border-0">
                      <span className="text-gray-500">비밀번호</span>
                      <span className="flex items-center gap-2">
                        <span className="font-medium text-gray-800">
                          {showSitePassword ? selectedSite.password : '•'.repeat(selectedSite.password.length)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowSitePassword(prev => !prev)}
                          className="text-xs text-blue-500 hover:underline"
                        >
                          {showSitePassword ? '숨기기' : '표시'}
                        </button>
                      </span>
                    </div>
                  )}

                  {!selectedSite.lat && selectedSite.address && (
                    <p className="text-xs text-orange-500 pt-1">⚠️ 좌표가 없어 지도에 표시되지 않아요. 수정 후 저장하면 다시 시도돼요.</p>
                  )}
                </div>

                <div className="mt-4">
                  <h3 className="font-semibold text-sm text-gray-700 mb-2">
                    🔧 호기 목록 ({siteElevators.length}대)
                  </h3>
                  {elevatorsLoading ? (
                    <p className="text-sm text-gray-400 text-center py-3">로딩 중...</p>
                  ) : siteElevators.length === 0 ? (
                    <p className="text-sm text-gray-400 text-center py-3">등록된 호기가 없어요</p>
                  ) : (
                    <div className="space-y-3">
                      {groupedSiteElevators.map(([dong, list]) => (
                        <div key={dong} className="space-y-1.5">
                          {dong !== '동 미지정' && (
                            <p className="text-[11px] font-bold text-indigo-500 px-1">📍 {dong}</p>
                          )}
                          {list.map(elev => {
                            const isOpen = expandedElevatorId === elev.id;
                            const hogiDisplay = elev.installationPlace
                              ? `(${elev.installationPlace})`
                              : (elev.hogiNo || elev.id);
                            return (
                              <div key={elev.id} className="bg-gray-50 rounded-xl overflow-hidden">
                                <button
                                  type="button"
                                  onClick={() => setExpandedElevatorId(isOpen ? null : elev.id)}
                                  className="w-full px-3 py-2 text-sm flex justify-between items-center"
                                >
                                  <span className="font-medium text-left">
                                    {hogiDisplay}
                                  </span>
                                  <span className="flex items-center gap-2">
                                    <span className="text-gray-500 text-xs">{elev.type || '-'}</span>
                                    <span className={`text-xs px-2 py-0.5 rounded-full ${
                                      elev.status === '정상' ? 'bg-green-100 text-green-600' : 'bg-red-100 text-red-600'
                                    }`}>
                                      {elev.status || '-'}
                                    </span>
                                    <span className="text-gray-400">{isOpen ? '▲' : '▼'}</span>
                                  </span>
                                </button>

                                {isOpen && (
                                  <div className="px-3 pb-3 pt-1 text-xs text-gray-600 space-y-1 border-t border-gray-200">
                                    {[
                                      { label: '호기', value: elev.hogiNo },
                                      { label: '모델', value: elev.model },
                                      { label: '제조사', value: elev.manufacturer },
                                      { label: '관리업체', value: elev.mntCompany },
                                      { label: '하도급업체', value: elev.subCompany },
                                      { label: '정원/적재하중', value: elev.liveLoad },
                                      { label: '정격속도', value: elev.ratedSpeed },
                                      { label: '운행구간', value: elev.shuttleSection },
                                      { label: '설치장소', value: elev.installationPlace },
                                      { label: '설치일', value: elev.installDate },
                                      { label: '최근 검사일', value: elev.inspectionDate },
                                      { label: '최근 검사결과', value: elev.lastResult },
                                    ].filter(i => i.value).map(({ label, value }) => (
                                      <div key={label} className="flex justify-between py-0.5">
                                        <span className="text-gray-400">{label}</span>
                                        <span className="font-medium text-gray-700">{value}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {canManageThisSite && (
                  <div className="flex gap-2 mt-4">
                    {canEdit && (
                      <button onClick={() => handleDeleteSite(selectedSite.id)}
                        className="flex-1 py-2 border border-red-300 text-red-500 rounded-xl text-sm">삭제</button>
                    )}
                    <button onClick={() => openEditInAddModal(selectedSite)}
                      className="flex-1 py-2 bg-blue-500 text-white rounded-xl text-sm font-medium">수정</button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="space-y-3">
                  {[
                    { label: '현장명', field: 'name', type: 'text' },
                    { label: '주소', field: 'address', type: 'text' },
                    { label: '담당자', field: 'managerName', type: 'text' },
                    { label: '승강기 대수', field: 'elevatorCount', type: 'number' },
                    { label: '비밀번호', field: 'password', type: 'text' },
                    { label: '보수료(원)', field: 'maintenanceFee', type: 'number' },
                    { label: '메모', field: 'memo', type: 'text' },
                  ].map(({ label, field, type }) => (
                    <div key={field}>
                      <label className="text-sm text-gray-600 mb-0.5 block">{label}</label>
                      <input
                        type={type === 'number' ? 'text' : type} inputMode={type === 'number' ? 'numeric' : undefined}
                        value={field === 'maintenanceFee' ? (editForm.maintenanceFee ? Number(editForm.maintenanceFee).toLocaleString() : '') : (editForm as Record<string, unknown>)[field] as string || ''}
                        onChange={e => setEditForm(prev => ({
                          ...prev,
                          [field]: type === 'number' ? Number(e.target.value.replace(/[^0-9]/g, '')) : e.target.value,
                        }))}
                        className="w-full border rounded-xl px-3 py-2 text-sm"
                      />
                    </div>
                  ))}

                  <div>
                    <label className="text-sm text-gray-600 mb-0.5 block">전화번호</label>
                    <PhoneListEditor
                      phones={editForm.phones || []}
                      onChange={(phones) => setEditForm(prev => ({ ...prev, phones }))}
                    />
                  </div>

                  <div>
                    <label className="text-sm text-gray-600 mb-0.5 block">비통번호</label>
                    <PhoneListEditor
                      phones={editForm.emergencyPhones || []}
                      onChange={(phones) => setEditForm(prev => ({ ...prev, emergencyPhones: phones }))}
                    />
                  </div>

                  <div>
                    <label className="text-sm text-gray-600 mb-0.5 block">계약종류</label>
                    <select
                      value={editForm.contractType || ''}
                      onChange={e => setEditForm(prev => ({ ...prev, contractType: e.target.value }))}
                      className="w-full border rounded-xl px-3 py-2 text-sm"
                    >
                      <option value="">선택 안 함</option>
                      {CONTRACT_TYPES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>

                  <div>
                    <label className="text-sm text-gray-600 mb-0.5 block">계약 기간</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        value={editForm.contractStart || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, contractStart: e.target.value }))}
                        className="flex-1 border rounded-xl px-3 py-2 text-sm"
                      />
                      <span className="text-gray-400 text-sm">~</span>
                      <input
                        type="date"
                        value={editForm.contractEnd || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, contractEnd: e.target.value }))}
                        className="flex-1 border rounded-xl px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-sm text-gray-600 mb-0.5 block">팀 배정</label>
                    {canEdit ? (
                      <select
                        value={editForm.teamName || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, teamName: e.target.value }))}
                        className="w-full border rounded-xl px-3 py-2 text-sm"
                      >
                        <option value="">팀 미배정</option>
                        {teams.map(t => <option key={t} value={t}>{t}</option>)}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={editForm.teamName || ''}
                        disabled
                        className="w-full border rounded-xl px-3 py-2 text-sm bg-gray-100 text-gray-500"
                      />
                    )}
                  </div>
                </div>
                <div className="flex gap-2 mt-4">
                  <button onClick={() => setEditMode(false)} className="flex-1 py-2 border rounded-xl text-sm text-gray-600">취소</button>
                  <button onClick={handleEditSave} className="flex-1 py-2 bg-blue-500 text-white rounded-xl text-sm font-medium">저장</button>
                </div>
              </>
            )}
          </div>
        </div>
        );
      })()}

      <TabBar active="sites" />
    </div>
  );
}

// ─── 색상 지정 가능한 전화 아이콘 ───
function PhoneIcon({ color }: { color: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill={color} xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
      <path d="M6.62 10.79a15.053 15.053 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.46.57 3.58a1 1 0 01-.25 1.01l-2.2 2.2z"/>
    </svg>
  );
}

// ─── 전화번호 여러 개 입력 컴포넌트 ───
function PhoneListEditor({
  phones, onChange,
}: {
  phones: string[];
  onChange: (phones: string[]) => void;
}) {
  const list = phones.length > 0 ? phones : [''];

  const update = (idx: number, value: string) => {
    const next = [...list];
    next[idx] = value;
    onChange(next);
  };
  const add = () => onChange([...list, '']);
  const remove = (idx: number) => onChange(list.filter((_, i) => i !== idx));

  return (
    <div>
      {list.map((phone, idx) => (
        <div key={idx} className="flex gap-2 mb-1.5">
          <input
            type="text"
            value={phone}
            onChange={e => update(idx, e.target.value)}
            placeholder="010-0000-0000"
            className="flex-1 border rounded-xl px-3 py-2 text-sm"
          />
          {list.length > 1 && (
            <button
              type="button"
              onClick={() => remove(idx)}
              className="px-2 text-red-400 hover:text-red-600 text-sm"
            >
              삭제
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        onClick={add}
        className="text-xs text-blue-500 hover:underline"
      >
        + 전화번호 추가
      </button>
    </div>
  );
}

// ─── 카드 아이콘 (시안 after.html과 동일, 13~14px) ───
const TsIcon = {
  pin: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s7-5.6 7-11a7 7 0 10-14 0c0 5.4 7 11 7 11z" /><circle cx="12" cy="10" r="2.4" /></svg>
  ),
  phone: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6.62 10.79a15.053 15.053 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.46.57 3.58a1 1 0 01-.25 1.01l-2.2 2.2z" /></svg>
  ),
  siren: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 18v-5a5 5 0 0110 0v5" /><path d="M4 18h16v2.5H4z" /><path d="M12 3v2M4.9 5.9l1.4 1.4M19.1 5.9l-1.4 1.4" /></svg>
  ),
  elev: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M12 3v18" /><path d="M8.5 9.5l1.5-1.8 1.5 1.8M8.5 14.5l1.5 1.8 1.5-1.8M15.4 8.2v7.6M13.9 10l1.5-1.8L16.9 10M13.9 14l1.5 1.8L16.9 14" /></svg>
  ),
  user: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20c.9-3.7 3.9-5.8 7.5-5.8s6.6 2.1 7.5 5.8" /></svg>
  ),
  route: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l18-7-7 18-2.5-7.5L3 11z" /></svg>
  ),
  arrow: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
  ),
};

// ─── 계약만료 D-day: 이미 로딩된 contract_end 값만으로 계산 (추가 DB 조회 0) ───
type DdayTone = 'expired' | 'urgent' | 'soon' | 'normal';
function contractDday(end?: string): { label: string; tone: DdayTone } | null {
  const m = String(end || '').trim().slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const endDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((endDate.getTime() - today.getTime()) / 86400000);
  if (days <= 0) return { label: '계약만료', tone: 'expired' };
  if (days <= 30) return { label: `D-${days}`, tone: 'urgent' };
  if (days <= 60) return { label: `D-${days}`, tone: 'soon' };
  return { label: `D-${days}`, tone: 'normal' };
}

// ─── 현장 카드 (PC 3열 · 태블릿 2열 · 모바일 1열) ───
function SiteCard({
  site, canEdit, onClick, onDelete,
}: {
  site: SiteItem;
  canEdit: boolean;
  onClick: () => void;
  onDelete: () => void;
}) {
  const dd = contractDday(site.contractEnd);
  const phones = (site.phones || []).filter(p => p && p.trim());
  const emergencyPhones = (site.emergencyPhones || []).filter(p => p && p.trim());
  const callHref = phones.length > 0 ? `tel:${phones[0]}` : null;
  const hasMeta = !!(site.elevatorCount || site.managerName || site.maintenanceFee);

  return (
    <article
      className="lf-ts-card"
      role="button"
      tabIndex={0}
      aria-label={`${site.name || '현장'} 상세 보기`}
      onClick={onClick}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
      }}
    >
      <div className="lf-ts-top">
        {site.teamName && <span className="lf-ts-team">{site.teamName}</span>}
        {site.contractType && <span className="lf-ts-ctype">{site.contractType}</span>}
        {dd && <span className={`lf-ts-dd ${dd.tone}`}>{dd.label}</span>}
      </div>

      <div className="lf-ts-name" title={site.name}>{site.name}</div>

      <div className="lf-ts-addr">
        <span className="lf-ts-addr-ic" aria-hidden>{TsIcon.pin}</span>
        <span className="lf-ts-addr-t" title={site.address || ''}>{site.address || '주소 정보 없음'}</span>
      </div>

      {hasMeta && (
        <div className="lf-ts-meta">
          {!!site.elevatorCount && (
            <span className="lf-ts-m"><span className="lf-ts-mic" aria-hidden>{TsIcon.elev}</span><span className="lf-ts-ml">승강기</span> <b>{site.elevatorCount}대</b></span>
          )}
          {site.managerName && (
            <span className="lf-ts-m"><span className="lf-ts-mic" aria-hidden>{TsIcon.user}</span><span className="lf-ts-ml">담당</span> <b>{site.managerName}</b></span>
          )}
          {!!site.maintenanceFee && (
            <span className="lf-ts-m"><span className="lf-ts-ml">월 보수료</span> <b>{site.maintenanceFee.toLocaleString()}원</b></span>
          )}
        </div>
      )}

      <div className="lf-ts-contact">
        {phones.length === 0 && emergencyPhones.length === 0 ? (
          <span className="lf-ts-nophone">등록된 전화번호 없음</span>
        ) : (
          <>
            {phones.map((p, i) => (
              <React.Fragment key={`p${i}`}>
                {i > 0 && <span className="lf-ts-phsep">·</span>}
                <a className="lf-ts-ph" href={`tel:${p}`} onClick={e => e.stopPropagation()}><span className="lf-ts-pico" aria-hidden>{TsIcon.phone}</span>{p}</a>
              </React.Fragment>
            ))}
            {emergencyPhones.map((p, i) => (
              <React.Fragment key={`e${i}`}>
                {i > 0 && <span className="lf-ts-phsep">·</span>}
                <a className="lf-ts-ph em" href={`tel:${p}`} onClick={e => e.stopPropagation()}><span className="lf-ts-pico" aria-hidden>{TsIcon.siren}</span>{p}</a>
              </React.Fragment>
            ))}
          </>
        )}
      </div>

      <div className="lf-ts-actions">
        {callHref ? (
          <a className="lf-ts-act tonal" href={callHref} onClick={e => e.stopPropagation()}>{TsIcon.phone}전화</a>
        ) : (
          <button type="button" className="lf-ts-act tonal off" aria-disabled="true" onClick={e => e.stopPropagation()}>{TsIcon.phone}전화</button>
        )}
        <button type="button" className="lf-ts-act sec" onClick={e => { e.stopPropagation(); openNavigation(site); }}>{TsIcon.route}지도</button>
        <button type="button" className="lf-ts-act pri" onClick={e => { e.stopPropagation(); onClick(); }}>상세 {TsIcon.arrow}</button>
        {canEdit && (
          <button type="button" className="lf-ts-act del" onClick={e => { e.stopPropagation(); onDelete(); }}>삭제</button>
        )}
      </div>
    </article>
  );
}
