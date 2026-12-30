'use client';

import React from 'react';
import { useEffect, useState, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import SearchBar from '@/components/ui/SearchBar';
import UiButton from '@/components/ui/UiButton';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';
import { fetchUserProfile } from '@/lib/account';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import {
  cleanAddressInput,
  stripSidoPrefix,
  extractRoadAndNumber,
  normalizeElevatorNo,
  splitRoadAddress,
  companyNamesMatch,
} from '@/lib/teamSitesRegister';
import QrScanner from './QrScanner';
import HometaxToolsBar from './HometaxToolsBar';
import ClientImportModal, { ImportAppliedResult } from './ClientImportModal';
import MonthlyFeeExportModal from './MonthlyFeeExportModal';
import { isMissingColumnError } from '@/lib/hometax-excel';
import { splitPhoneList, phoneTel } from '@/lib/phone';
import { getDefaultTeamScope } from '@/lib/userPrefs';
import SiteTimeline from '@/components/SiteTimeline';
import { displaySiteName, rawSiteName } from '@/lib/site-name';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';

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
  accountType?: 'personal' | 'company';
}

interface SiteItem {
  id: string;
  name: string;
  address?: string;
  elevatorCount?: number;
  /** elevators 테이블의 승강기번호(대표 번호 우선) — 현장명 옆에 표시 */
  elevatorNos?: string[];
  phones?: string[];
  emergencyPhones?: string[];
  contractType?: string;
  contractStart?: string;
  contractEnd?: string;
  teamName?: string;
  source?: 'admin' | 'member' | 'team' | 'excel_import';
  createdAt?: string;
  managerName?: string;
  memo?: string;
  password?: string;
  maintenanceFee?: number;
  lat?: number;
  lng?: number;
  // 세금계산서 공급받는자 정보 (biz_* 6컬럼 — 없는 DB는 빈 문자열로 안전 fallback)
  bizNo?: string;
  bizCeo?: string;
  bizBranchNo?: string;
  bizUptae?: string;
  bizJongmok?: string;
  bizEmail?: string;
}

const SITE_BASE_COLS = 'id, name, site_name, address, lat, lng, elevator_count, phones, emergency_phones, contract_type, contract_start, contract_end, team, source, created_at, manager_name, memo, access_code, maintenance_fee';
const SITE_BIZ_COLS = 'biz_no, biz_ceo, biz_branch_no, biz_uptae, biz_jongmok, biz_email';

/** sites DB 행 → SiteItem (목록 재조회 · 일괄등록 신규 INSERT 응답 공용) */
function mapSiteRow(d: any, realCount?: Record<string, number>, realNos?: Record<string, string[]>): SiteItem {
  return {
    id: d.id,
    name: rawSiteName(d),   // 원본명 — 공통 규칙 site_name → name (방어 문구는 저장·편집에 넣지 않고 표시에서만 siteLabel 로)
    address: d.address || '',
    lat: d.lat ?? undefined,
    lng: d.lng ?? undefined,
    elevatorCount: realCount?.[d.id] ?? (d.elevator_count || 0),
    elevatorNos: (realNos?.[d.id] || []).slice().sort((a, b) => a.localeCompare(b, 'ko', { numeric: true })),
    phones: Array.isArray(d.phones) ? d.phones : [],
    emergencyPhones: Array.isArray(d.emergency_phones) ? d.emergency_phones : [],
    contractType: d.contract_type || '',
    contractStart: d.contract_start || '',
    contractEnd: d.contract_end || '',
    teamName: d.team || '',
    source: d.source as SiteItem['source'],
    createdAt: d.created_at,
    managerName: d.manager_name || '',
    memo: d.memo || '',
    password: d.access_code || '',
    maintenanceFee: d.maintenance_fee || 0,
    bizNo: d.biz_no || '',
    bizCeo: d.biz_ceo || '',
    bizBranchNo: d.biz_branch_no || '',
    bizUptae: d.biz_uptae || '',
    bizJongmok: d.biz_jongmok || '',
    bizEmail: d.biz_email || '',
  };
}

/** 표시용 현장명 — SiteItem.name(원본)이 비면 (현장명 없음 · ID XXXXXX) 방어 문구 (lib/site-name.ts 규칙) */
function siteLabel(site: { id?: string; name?: string } | null | undefined): string {
  return displaySiteName({ site_name: site?.name, id: site?.id });
}

/** 일괄등록 UPDATE 패치(db 컬럼) → SiteItem 필드 즉시 반영 (리로드 없이 목록·상세 최신화) */
function applySitePatch(site: SiteItem, patch: Record<string, string>): SiteItem {
  const next: SiteItem = { ...site };
  if ('address' in patch) next.address = patch.address;
  if ('biz_no' in patch) next.bizNo = patch.biz_no;
  if ('biz_ceo' in patch) next.bizCeo = patch.biz_ceo;
  if ('biz_branch_no' in patch) next.bizBranchNo = patch.biz_branch_no;
  if ('biz_uptae' in patch) next.bizUptae = patch.biz_uptae;
  if ('biz_jongmok' in patch) next.bizJongmok = patch.biz_jongmok;
  if ('biz_email' in patch) next.bizEmail = patch.biz_email;
  return next;
}

interface ElevatorItem {
  id: string;
  dong?: string;
  hogiNo?: string;
  /** 승강기 고유번호(elevators.elevator_no) — 호기 정보 펼침에 표시 */
  elevatorNo?: string;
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

interface KakaoPlace {
  id?: string;
  place_name: string;
  road_address_name: string;
  address_name: string;
  phone?: string;
  x: string;
  y: string;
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
  address1?: string;
  address2?: string;
}

// 승강기 전국 캐시(elevator_national_cache) 조회 컬럼 — 화면이 실제로 쓰는 CacheRow 19컬럼만 명시한다.
// select('*') 는 26컬럼(623MB 테이블) 전부를 전송하므로 쓰지 않는 id·sido·sigungu·build_mgt_no·synced_at 까지 실려온다.
// main_no·road_name 은 캐시 전 행 NULL 이라 조회하지 않는다(주소 검색은 address1/address2/building trgm 경로만 사용).
const CACHE_SELECT_COLS = 'elevator_no, dong, hogi_no, building, installation_place, type, elvtr_model, manufacturer_name, mnt_cpny_nm, subcntr_cpny, live_load, rated_speed, shuttle_section, status, last_result_nm, exam_date, install_date, address1, address2';

type SortKey = 'name' | 'teamName' | 'elevatorCount' | 'contractType';

const CONTRACT_TYPES = ['종합계약', '일반계약', '분담종합계약', '분담일반계약', '종합SMART계약', '일반SMART계약'];

/** 계약종류 → 배지 색 토큰 클래스(globals.css .ct-*) — 미입력은 점선 회색 ct-none */
function contractTypeClass(contractType?: string): string {
  switch ((contractType || '').trim()) {
    case '종합계약': return 'ct-comprehensive';
    case '분담종합계약': return 'ct-shared-comprehensive';
    case '일반계약': return 'ct-general';
    case '분담일반계약': return 'ct-shared-general';
    case '종합SMART계약': return 'ct-smart';
    case '일반SMART계약': return 'ct-general-smart';
    default: return 'ct-none';
  }
}

/** 계약 미입력 배지 문구 (목록 카드 · 상세 헤더 · 모아보기 헤더 공통) */
const CONTRACT_NONE_LABEL = '계약 미입력';

/** 좁은 화면(<728px → 바텀시트 브레이크포인트 ≤719px) 여부 — 정보 카드 기본 접힘/펼침 판단용 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatches(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return matches;
}

const SORT_CHIPS: [SortKey, string][] = [
  ['name', '현장명'],
  ['teamName', '팀'],
  ['elevatorCount', '호기수'],
  ['contractType', '계약종류'],
];

// cleanAddressInput · stripSidoPrefix · extractRoadAndNumber · normalizeElevatorNo · splitRoadAddress · companyNamesMatch
// → lib/teamSitesRegister.ts (화면과 검수 스크립트가 같은 함수 사용)

const digitsOf = (v?: string | null) => String(v ?? '').replace(/[^0-9]/g, '');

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

function openNavigation(site: { name?: string; address?: string; lat?: number; lng?: number }, notify?: (message: string) => void) {
  if (!site.address && !(site.lat && site.lng)) {
    notify?.('주소 정보가 없습니다.');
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

// 전화번호·비통번호 나누기는 lib/phone.ts 공용 헬퍼(splitPhoneList · phoneTel)를 쓴다.
// - 단일 하이픈은 나누지 않고, '----------' 연속 대시·쉼표·공백으로 나뉜 번호만 번호별 칩으로
// - DB에 저장된 원본 값은 바꾸지 않는다(표시 전용)

export default function TeamSitesPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();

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
  // 회사 내 다른 현장에 이미 등록된 승강기번호면 그 현장 정보를 돌려준다 (수정 중인 현장은 제외)
  const dupSiteOf = (r: CacheRow): { siteId: string; siteName: string } | null => {
    const dg = digitsOf(r.elevator_no);
    if (!dg) return null;
    const hit = companyNoIndex[dg];
    if (!hit) return null;
    if (editingSiteId && hit.siteId === editingSiteId) return null;
    return hit;
  };
  // 저장 전 중복 승강기번호 confirm — 하나라도 있으면 사용자 확인을 받는다
  async function confirmDuplicates(rows: CacheRow[]): Promise<boolean> {
    const dups: { no: string; siteName: string }[] = [];
    const seen = new Set<string>();
    rows.forEach(r => {
      const hit = dupSiteOf(r);
      if (!hit) return;
      const dg = digitsOf(r.elevator_no);
      if (seen.has(dg)) return;
      seen.add(dg);
      dups.push({ no: r.elevator_no, siteName: hit.siteName || '다른 현장' });
    });
    if (dups.length === 0) return true;
    const lines = dups.slice(0, 8).map(d => `· ${d.no} → ${d.siteName}`);
    const more = dups.length > 8 ? `\n… 외 ${dups.length - 8}대` : '';
    const ok = await confirm({
      title: `중복 등록된 승강기가 ${dups.length}대 있어요`,
      body: `이미 다른 현장에 등록된 승강기번호예요.\n같은 승강기가 두 현장에 중복 등록될 수 있어요.\n\n${lines.join('\n')}${more}\n\n그래도 저장할까요?`,
      confirmLabel: '저장',
    });
    return ok;
  }
  const [selectedSite, setSelectedSite] = useState<SiteItem | null>(null);
  // 현장 상세 모달 탭 — info(기존 정보·연락처·호기·계약) / timeline(이력 — 누를 때만 lazy 조회)
  const [detailTab, setDetailTab] = useState<'info' | 'timeline'>('info');
  const [editMode, setEditMode] = useState(false);
  const [editForm, setEditForm] = useState<Partial<SiteItem>>({});
  const [expandedElevatorId, setExpandedElevatorId] = useState<string | null>(null);
  // 계약·현장 정보 카드 펼침 상태 — auto: 화면 폭·호기 펼침에 따라 자동 · open/closed: 사용자가 직접 토글
  const [infoUserState, setInfoUserState] = useState<'auto' | 'open' | 'closed'>('auto');
  const isNarrowSheet = useMediaQuery('(max-width: 719px)');
  const [showSitePassword, setShowSitePassword] = useState(false);

  const [cacheSearching, setCacheSearching] = useState(false);
  const [cacheResults, setCacheResults] = useState<CacheRow[]>([]);
  const [cacheGrouped, setCacheGrouped] = useState<{ dong: string; count: number }[]>([]);
  const [selectedCacheKeys, setSelectedCacheKeys] = useState<Set<string>>(new Set());
  // 검색 결과가 limit(500)에 걸렸는지 — 상위 500건만 보여줬다는 안내용
  const [cacheTruncated, setCacheTruncated] = useState(false);
  // 회사 elevators 전체에서 승강기번호(숫자만) → 이미 등록된 현장 (중복 등록 경고용)
  const [companyNoIndex, setCompanyNoIndex] = useState<Record<string, { siteId: string; siteName: string }>>({});

  const [elevatorNoSearch, setElevatorNoSearch] = useState('');
  const [elevatorNoSearching, setElevatorNoSearching] = useState(false);
  const [elevatorNoResults, setElevatorNoResults] = useState<CacheRow[]>([]);
  // QR 스캔으로 조회한 경우: 여러 결과 중 고를 때도 그 번호는 무조건 자동 체크
  const [qrForceNo, setQrForceNo] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  // 관리자 전용 세금계산서 도구 (거래처 엑셀 일괄등록 · 월보수료 홈택스 일괄 작성)
  const [showImportModal, setShowImportModal] = useState(false);
  const [showMonthlyModal, setShowMonthlyModal] = useState(false);
  // sites.biz_* 6컬럼 적용 여부 (42703 fallback 이면 false)
  const [bizColumnsReady, setBizColumnsReady] = useState(true);
  const [company, setCompany] = useState<any | null>(null);

  // 주소·건물명 자동완성 (카카오맵 Places.keywordSearch — 이미 로드된 SDK 재사용)
  const [addrTyped, setAddrTyped] = useState('');
  const [placeSugs, setPlaceSugs] = useState<KakaoPlace[]>([]);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [placeIdx, setPlaceIdx] = useState(-1);
  const [placeLoading, setPlaceLoading] = useState(false);
  // 자동완성 항목 선택 시 받은 좌표(지오코딩 없이 그대로 저장)
  const [selectedCoords, setSelectedCoords] = useState<{ lat: number; lng: number } | null>(null);
  const placeBoxRef = useRef<HTMLDivElement | null>(null);

  // 번호 조회로 확보한 "원본" 도로명/번지. 주소 입력칸 글자와 무관하게 DB 원본 값 자체를 저장해두어,
  // 사용자가 주소를 직접 고치지 않는 한 수동 "건물 전체 조회" 버튼도 자동조회와 100% 동일한 조건으로 검색되게 함
  const [addressExactMatch, setAddressExactMatch] = useState<{ road: string; number: string } | null>(null);

  const isAdmin = userInfo?.role === 'admin';
  const isSuperAdmin = userInfo?.superAdmin === true;
  // 기존 /team-sites 관리자 판별 그대로 — 관리자 전용 도구 게이트
  const isAdminUser = isAdmin || isSuperAdmin;
  const isPersonal = userInfo?.accountType === 'personal';
  const canEdit = isAdmin || isSuperAdmin;
  const hasTeam = !!(userInfo?.team && userInfo.team.trim());
  const canAddSite = canEdit || hasTeam;
  // 수정은 로그인한 팀원·관리자 누구나 어느 팀 현장이든 가능 (삭제는 기존대로 관리자만)

  // ─── 모달 Esc 닫기 (현장 상세 · 등록/수정 · QR 스캔 공통) ───
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 관리자 도구 모달이 열려 있으면 각 모달이 직접 Esc를 처리한다
      if (showImportModal || showMonthlyModal) return;
      if (qrOpen) {
        setQrOpen(false);
      } else if (showAddModal) {
        if (addLoading) return;
        closeAddModal();
      } else if (selectedSite) {
        setSelectedSite(null);
        setExpandedElevatorId(null);
        setInfoUserState('auto');
        setDetailTab('info');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddModal, selectedSite, addLoading, qrOpen, showImportModal, showMonthlyModal]);

  // ─── 모바일 뒤로가기: 맨 위 모달 1개씩 닫기 (QR·거래처·월보수료 모달은 각 컴포넌트가 직접 등록) ───
  useBackClose(!!selectedSite, () => { setSelectedSite(null); setExpandedElevatorId(null); setInfoUserState('auto'); setDetailTab('info'); });
  useBackClose(showAddModal, () => { if (!addLoading) closeAddModal(); });

  // ─── 모달·오버레이가 떠 있는 동안 뒤 배경(현장 카드 목록) 스크롤 잠금 ───
  //  상세 · 등록/수정 · QR · 관리자 도구 모달 중 하나라도 열려 있으면 body 고정, 닫으면 원래 scrollY 복원.
  useBodyScrollLock(!!selectedSite || showAddModal || qrOpen || showImportModal || showMonthlyModal);

  // ─── 인증 ───
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }

      const { data: userData, error, accountType } = await fetchUserProfile(
        session.user.id,
        'name, email, company_id, company_display_name, team, role, super_admin'
      );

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
        accountType,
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
      setCompanyNoIndex({});
      return;
    }

    // sites + 세금계산서 컬럼 6개 — DB에 아직 없으면(42703) 기존 20컴럼으로 안전 fallback
    let sitesData: any[] | null = null;
    let error: any = null;
    const first = await supabase
      .from('sites')
      .select(`${SITE_BASE_COLS}, ${SITE_BIZ_COLS}`)
      .eq('company_id', cid)
      .order('created_at', { ascending: false });
    if (first.error && isMissingColumnError(first.error)) {
      setBizColumnsReady(false);
      const retry = await supabase
        .from('sites')
        .select(SITE_BASE_COLS)
        .eq('company_id', cid)
        .order('created_at', { ascending: false });
      sitesData = retry.data;
      error = retry.error;
    } else {
      setBizColumnsReady(true);
      sitesData = first.data;
      error = first.error;
    }

    if (error) { console.error(error); return; }

    // 관리자 전용 세금계산서 도구용 — 공급자(회사) 정보 (42703이면 기존 컴럼만으로 안전 조회)
    if (isAdminUser) {
      const c1 = await supabase
        .from('companies')
        .select('id, company_name, ceo_name, biz_no, branch_no, address, uptae, jongmok, email')
        .eq('id', cid)
        .maybeSingle();
      if (c1.error && isMissingColumnError(c1.error)) {
        const c2 = await supabase
          .from('companies')
          .select('id, company_name, ceo_name, biz_no, address')
          .eq('id', cid)
          .maybeSingle();
        setCompany(c2.data || null);
      } else {
        setCompany(c1.data || null);
      }
    }

    // 실제 등록된 승강기 수 (elevators 테이블) — 1,000행 제한 때문에 나눠서 끝까지 조회
    const realCount: Record<string, number> = {};
    const realNos: Record<string, string[]> = {};
    // 승강기번호(숫자만) → 어느 현장에 이미 등록돼 있는지 (중복 등록 경고용)
    const siteNameById: Record<string, string> = {};
    (sitesData || []).forEach((d: any) => { if (d?.id) siteNameById[d.id] = displaySiteName(d); });
    const noIndex: Record<string, { siteId: string; siteName: string }> = {};
    for (let fromRow = 0; ; fromRow += 1000) {
      const { data: ev, error: evErr } = await supabase
        .from('elevators').select('site_id, elevator_no').eq('company_id', cid)
        .order('id').range(fromRow, fromRow + 999);
      if (evErr) { console.error(evErr); break; }
      (ev || []).forEach((e: any) => {
        if (!e.site_id) return;
        realCount[e.site_id] = (realCount[e.site_id] || 0) + 1;
        const no = String(e.elevator_no ?? '').trim();
        if (no) {
          (realNos[e.site_id] = realNos[e.site_id] || []).push(no);
          const dg = digitsOf(no);
          if (dg) noIndex[dg] = { siteId: e.site_id, siteName: siteNameById[e.site_id] || '' };
        }
      });
      if (!ev || ev.length < 1000) break;
    }
    setCompanyNoIndex(noIndex);

    const list: SiteItem[] = (sitesData || []).map(d => mapSiteRow(d, realCount, realNos));

    setSites(list);

    if (userInfo?.accountType !== 'personal') {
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
    } else {
      setTeams([]);
    }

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

  // 설정 › 현장 편의 › 일정 기본 보기 '내 팀' — 목록이 처음 열릴 때 한 번만 내 팀으로 맞춘다
  const appliedScopeRef = useRef(false);
  useEffect(() => {
    if (appliedScopeRef.current) return;
    if (getDefaultTeamScope() !== 'mine') { appliedScopeRef.current = true; return; }
    if (!userInfo || userInfo.accountType === 'personal') return;
    const myTeam = (userInfo.team || '').trim();
    if (!myTeam || teams.length === 0) return;
    appliedScopeRef.current = true;
    if (teams.includes(myTeam)) setSelectedTeam(myTeam);
  }, [userInfo, teams]);

  // ─── 거래처 엑셀 일괄등록 저장 완료 → 목록·상세 즉시 최신화 + 재조회 ───
  const handleImportApplied = async (result: ImportAppliedResult) => {
    // 1) UPDATE 된 현장을 목록 상태·열린 상세 모달에 즉시 반영 (리로드 없이 바로 보이게)
    if (result.updates.length > 0) {
      const byId = new Map<string, Record<string, string>>();
      result.updates.forEach(u => byId.set(u.siteId, u.patch));
      setSites(prev => prev.map(s => {
        const p = byId.get(s.id);
        return p ? applySitePatch(s, p) : s;
      }));
      setSelectedSite(prev => {
        if (!prev) return prev;
        const p = byId.get(prev.id);
        return p ? applySitePatch(prev, p) : prev;
      });
      setEditForm(prev => {
        if (!prev?.id) return prev;
        const p = byId.get(prev.id);
        if (!p) return prev;
        const merged = applySitePatch(prev as SiteItem, p);
        return { ...prev, address: merged.address, bizNo: merged.bizNo, bizCeo: merged.bizCeo, bizBranchNo: merged.bizBranchNo, bizUptae: merged.bizUptae, bizJongmok: merged.bizJongmok, bizEmail: merged.bizEmail };
      });
    }
    // 2) 신규 INSERT 된 현장을 목록 맨 앞에 즉시 추가 (총 현장 수 증가)
    if (result.created.length > 0) {
      const createdItems = result.created.map(d => mapSiteRow(d));
      setSites(prev => {
        const existed = new Set(prev.map(s => s.id));
        const fresh = createdItems.filter(c => c.id && !existed.has(c.id));
        return fresh.length ? [...fresh, ...prev] : prev;
      });
    }
    // 3) 재조회로 서버 최신 상태와 동기화 (실패해도 위 즉시 반영은 유지)
    if (userInfo?.companyId) {
      try { await reloadSites(userInfo.companyId); } catch (e) { console.error(e); }
    }
  };

  // ─── 현장 클릭 시 호기 로드 ───
  async function handleSiteClick(site: SiteItem) {
    setSelectedSite(site);
    setEditForm(site);
    setEditMode(false);
    setShowSitePassword(false);
    setExpandedElevatorId(null);
    setInfoUserState('auto');
    setDetailTab('info');
    setSiteElevators([]);
    setElevatorsLoading(true);

    try {
      const { data, error } = await supabase
        .from('elevators')
        .select(`
          id, dong, hogi_no, elevator_no, type, status, install_date, inspection_date,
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
        elevatorNo: String(d.elevator_no ?? '').trim(),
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

  // ─── 승강기 번호 복사 (호기 정보 펼침의 '승강기 번호' 옆 복사 버튼) ───
  async function copyElevatorNo(no: string) {
    const v = (no || '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      toast.success(`승강기 번호 ${v} 복사했어요`);
    } catch {
      // 클립보드 권한이 없을 때도 번호는 화면에 그대로 보이므로 값을 토스트로 알려준다
      toast.info(`승강기 번호: ${v}`);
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
  // exactRoad가 주어지면 그 도로명+번지로만 조회한다. (재파싱하지 않음 — 자동/수동 결과 100% 일치 보장)
  //   예전에는 road_name/main_no 컬럼으로 eq 조회했지만 캐시 전 행이 NULL(0/831,338)이라
  //   address1/address2/building trgm 텍스트 경로(runRoadSearch)로 바꿨다. (Seq Scan 5~10초 → 수십 ms)
  // force: QR 스캔으로 맞춘 번호 — 관리업체명과 무관하게 그 호기는 무조건 자동 체크
  async function searchElevatorCache(
    overrideQuery?: string,
    exactRoad?: { road: string; number: string } | null,
    force?: { no: string; row?: CacheRow } | null,
  ): Promise<CacheRow[]> {
    const rawQ = (overrideQuery ?? addForm.address ?? '').trim();
    if (!rawQ && !exactRoad) {
      toast.info('먼저 주소나 건물명을 입력해주세요.');
      return [];
    }

    setCacheSearching(true);
    setCacheResults([]);
    setCacheGrouped([]);
    setSelectedCacheKeys(new Set());
    setCacheTruncated(false);

    try {
      const runTextSearch = async (q: string) => {
        // PostgREST .or() 문법 문자(%, (, ), ,)는 주소에 들어오면 필터가 깨지므로 공백으로 치환
        const safeQ = q.replace(/[%,()]/g, ' ').trim();
        if (!safeQ) return [];
        const { data, error } = await supabase
          .from('elevator_national_cache')
          .select(CACHE_SELECT_COLS)
          .or(`address1.ilike.%${safeQ}%,address2.ilike.%${safeQ}%,building.ilike.%${safeQ}%`)
          .limit(500);
        if (error) throw error;
        return data || [];
      };

      // 도로명+번지 → address1/address2/building trgm 경로. (road_name/main_no 는 전 행 NULL 이라 더 이상 쓰지 않는다)
      const runRoadSearch = async (road: string, number: string): Promise<CacheRow[]> => {
        const hit = await runTextSearch(`${road} ${number}`);   // 예 '청석로 300' → address1 ilike '%청석로 300%' (BitmapOr 3 trgm · 실측 27ms)
        if (hit.length > 0) return hit;
        // 띄어쓰기·표기 차이로 0건이면 → 도로명만으로 후보를 받아 번지 토큰으로 거른다
        const cand = await runTextSearch(road);
        return cand.filter(r => `${r.address1 || ''} ${r.address2 || ''}`.split(/\s+/).includes(number));
      };

      let rows: CacheRow[] = [];

      // 1) exactRoad(원본 값)가 있으면 이것만 사용 — 텍스트 재파싱 절대 하지 않음
      if (exactRoad) {
        rows = await runRoadSearch(exactRoad.road, exactRoad.number);
        if (rows.length === 0) rows = await runTextSearch(rawQ);
      } else {
        // 2) exactRoad가 없을 때만 텍스트 기반 추정 검색 (건물명 직접 입력 등)
        const cleaned = cleanAddressInput(rawQ);
        const normalizedQ = stripSidoPrefix(cleaned);

        const roadInfo = extractRoadAndNumber(normalizedQ);
        if (roadInfo) {
          rows = await runRoadSearch(roadInfo.road, roadInfo.number);
        }

        if (rows.length === 0) {
          rows = await runTextSearch(normalizedQ);
        }

        if (rows.length === 0 && normalizedQ !== rawQ) {
          rows = await runTextSearch(rawQ);
        }
      }

      // QR 스캔으로 찾은 호기가 건물 조회 결과에 없으면(주소 원문이 비었는 등) 맨 앞에 넣어 자동 체크
      if (force?.no) {
        const hasForced = rows.some((r) => digitsOf(r.elevator_no) === force.no);
        if (!hasForced && force.row) {
          rows = [force.row, ...rows];
        }
      }

      setCacheResults(rows);
      setCacheTruncated(rows.length >= 500);

      const groupMap = new Map<string, number>();
      rows.forEach((r) => {
        const key = r.dong && String(r.dong).trim() ? dongLabel(r.dong) : '동 정보 없음';
        groupMap.set(key, (groupMap.get(key) || 0) + 1);
      });
      setCacheGrouped(Array.from(groupMap.entries()).map(([dong, count]) => ({ dong, count })));

      const myCompanyName = (userInfo?.companyDisplayName || '').trim();
      const autoSelected = new Set<string>();
      rows.forEach((r, idx) => {
        const key = cacheRowKey(r, idx);
        // QR 스캔으로 맞춘 호기는 무조건 자동 체크
        if (force?.no && digitsOf(r.elevator_no) === force.no) {
          autoSelected.add(key);
          return;
        }
        // 관리업체명 비교는 공백·(주)·㈜·주식회사 제거 후 정규화 비교
        if (companyNamesMatch(r.mnt_cpny_nm, myCompanyName)) {
          autoSelected.add(key);
        }
      });
      setSelectedCacheKeys(autoSelected);
      setAddForm(prev => ({ ...prev, elevatorCount: autoSelected.size || 0 }));

      if (rows.length === 0) {
        toast.info('일치하는 승강기 정보를 찾지 못했어요. 주소나 건물명을 다시 확인해주세요.');
      } else if (autoSelected.size === 0) {
        toast.info(`${rows.length}대가 조회됐어요. 이 중 우리 회사가 관리하는 호기만 체크한 뒤 저장해주세요. (같은 주소에 다른 관리업체 승강기가 섞여 있을 수 있어요)`);
      }
      return rows;
    } catch (e: any) {
      console.error(e);
      toast.error(`조회 중 오류가 발생했어요\n\n[디버그] ${e?.message || e?.details || e?.hint || JSON.stringify(e)}`);
      return [];
    } finally {
      setCacheSearching(false);
    }
  }

  // ── 승강기 번호(7자리)로 검색 ──
  // overrideNo: QR 스캔으로 얻은 번호를 바로 넘길 때 사용 · opts.force: 스캔한 호기 무조건 자동 체크
  async function searchByElevatorNo(overrideNo?: string, opts?: { force?: boolean }) {
    const norm = normalizeElevatorNo(overrideNo ?? elevatorNoSearch);
    if (!norm) {
      toast.info('승강기 번호 7자리를 정확히 입력해주세요. (예: 1234567 또는 1234-567)');
      return;
    }
    const forceNo = opts?.force ? norm.plain : null;
    setQrForceNo(forceNo);

    setElevatorNoSearching(true);
    setElevatorNoResults([]);

    try {
      const { data, error } = await supabase
        .from('elevator_national_cache')
        .select(CACHE_SELECT_COLS)
        .or(`elevator_no.eq.${norm.plain},elevator_no.eq.${norm.formatted}`)
        .limit(20);

      if (error) throw error;

      if (!data || data.length === 0) {
        toast.info('해당 번호의 승강기를 찾지 못했어요. 번호를 다시 확인해주세요.');
        return;
      }

      if (data.length === 1) {
        await selectElevatorNoResult(data[0], forceNo || undefined);
      } else {
        setElevatorNoResults(data);
      }
    } catch (e) {
      console.error(e);
      toast.error('조회 중 오류가 발생했어요.');
    } finally {
      setElevatorNoSearching(false);
    }
  }

  // ── 번호 조회 결과 선택 → 현장명·주소를 채우고, 주소1에서 도로명+번지를 뽑아
  //     그 값 그대로 건물 전체 조회를 자동 실행 (수동 버튼도 이 값을 그대로 재사용함) ──
  async function selectElevatorNoResult(row: CacheRow, forceNo?: string) {
    const buildingName = row.building || '';
    const addressText = row.address1 || row.address2 || '';

    // 수정 중에는 이미 입력된 현장명·주소를 덮어쓰지 않음 (비어 있을 때만 채움)
    setAddForm(prev => ({
      ...prev,
      name: editingSiteId ? (prev.name || buildingName) : (buildingName || prev.name),
      address: editingSiteId ? (prev.address || addressText) : (addressText || prev.address),
    }));
    setElevatorNoResults([]);
    setElevatorNoSearch('');
    setSelectedCoords(null);
    setAddrTyped('');
    setPlaceSugs([]);
    setPlaceOpen(false);

    const exact = splitRoadAddress(row.address1 || '');
    setAddressExactMatch(exact);
    const force = forceNo ? { no: forceNo, row } : null;

    if (exact) {
      await searchElevatorCache(addressText, exact, force);
    } else {
      const queryText = addressText || buildingName;
      if (queryText) await searchElevatorCache(queryText, null, force);
    }
  }

  // ── QR 스캔 결과 → 번호 입력칸 채우고 기존 '번호 조회' 그대로 실행(스캔한 호기 무조건 체크) ──
  function handleQrDetected(plain: string) {
    setQrOpen(false);
    if (!/^\d{7}$/.test(plain)) return;
    const formatted = `${plain.slice(0, 4)}-${plain.slice(4)}`;
    setElevatorNoSearch(formatted);
    searchByElevatorNo(formatted, { force: true });
  }

  // ── 건물명·주소 자동완성 (카카오맵 Places.keywordSearch) ──
  useEffect(() => {
    if (!showAddModal) return;
    const q = addrTyped.trim();
    if (q.length < 2) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      const w = window as any;
      const Places = w.kakao?.maps?.services?.Places;
      if (!Places) {
        if (!cancelled) { setPlaceLoading(false); setPlaceSugs([]); setPlaceOpen(false); }
        return;
      }
      try {
        const places = new Places();
        places.keywordSearch(q, (data: KakaoPlace[], status: string) => {
          if (cancelled) return;
          if (status === w.kakao.maps.services.Status.OK && Array.isArray(data) && data.length > 0) {
            setPlaceSugs(data.slice(0, 8));
            setPlaceIdx(-1);
            setPlaceOpen(true);
          } else {
            setPlaceSugs([]);
            setPlaceOpen(true);
          }
          setPlaceLoading(false);
        }, { size: 8 });
      } catch {
        setPlaceLoading(false);
      }
    };
    // SDK 스크립트가 아직 로딩 중이면 잠시 기다렸다가 시도
    const kick = (tries: number) => {
      if (cancelled) return;
      const w = window as any;
      if (w.kakao?.maps?.services) { run(); return; }
      if (tries >= 12) { setPlaceLoading(false); return; }
      retryTimer = setTimeout(() => kick(tries + 1), 150);
    };
    const debounce = setTimeout(() => { setPlaceLoading(true); kick(0); }, 250);
    return () => {
      cancelled = true;
      clearTimeout(debounce);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [addrTyped, showAddModal]);

  // 자동완성 드롭다운 바깥 클릭 → 닫기
  useEffect(() => {
    if (!placeOpen) return;
    const onDown = (ev: MouseEvent | TouchEvent) => {
      const box = placeBoxRef.current;
      if (box && ev.target instanceof Node && box.contains(ev.target)) return;
      setPlaceOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [placeOpen]);

  // 자동완성 항목 선택 → 도로명·건물번호 분리 → 정확 매칭 조회 + 전체 도로명주소·좌표 저장 준비
  function selectPlace(sug: KakaoPlace) {
    const road = (sug.road_address_name || '').trim();
    const jibun = (sug.address_name || '').trim();
    const addrText = road || jibun;
    const placeName = (sug.place_name || '').trim();

    setPlaceOpen(false);
    setPlaceSugs([]);
    setPlaceIdx(-1);
    setAddrTyped('');

    setAddForm(prev => ({
      ...prev,
      address: addrText || prev.address,
      name: prev.name?.trim() ? prev.name : placeName,
    }));

    const lat = parseFloat(sug.y);
    const lng = parseFloat(sug.x);
    setSelectedCoords(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null);

    const exact = road ? splitRoadAddress(road) : null;
    setAddressExactMatch(exact);
    searchElevatorCache(addrText, exact);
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
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        const qc = q.replace(/\s+/g, ''); // 공백 무시 비교 (예: '금촌동45-2' ↔ '금촌동 45-2')
        const hit = (v?: string) => {
          const text = (v || '').toLowerCase();
          return text.includes(q) || (qc !== '' && text.replace(/\s+/g, '').includes(qc));
        };
        return (
          hit(s.name) ||
          hit(siteLabel(s)) ||
          hit(s.address) ||
          hit(s.teamName) ||
          hit(s.managerName) ||
          (s.phones || []).some(p => hit(p)) ||
          (s.emergencyPhones || []).some(p => hit(p))
        );
      }
      return true;
    })
    .sort((a, b) => {
      let valA: string | number = '';
      let valB: string | number = '';
      if (sortKey === 'name') { valA = siteLabel(a); valB = siteLabel(b); }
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
          created_at: new Date().toISOString(),
        }));
  }

  // ─── 현장 추가 ───
  async function handleAddSite() {
    if (editingSiteId) return handleEditViaModal();
    if (!userInfo?.companyId) return;
    if (!addForm.name?.trim()) {
      toast.info('현장명을 입력해주세요.');
      return;
    }
    if (!canEdit && !userInfo?.team) {
      toast.error('배정된 팀이 없어 현장을 추가할 수 없어요. 관리자에게 팀 배정을 요청해주세요.');
      return;
    }
    setAddLoading(true);
    try {
      const selectedRows = cacheResults.filter((r, idx) => selectedCacheKeys.has(cacheRowKey(r, idx)));

      // 승강기를 조회해서 1대 이상 체크해야 등록 가능 (호기 없는 현장 방지)
      if (selectedRows.length === 0) {
        toast.info('승강기를 조회해서 우리 회사가 관리하는 호기를 1대 이상 체크해야 등록할 수 있어요.\n\n승강기 번호 또는 주소로 먼저 조회해 주세요.');
        return;
      }

      // 회사 내 다른 현장에 이미 등록된 승강기번호가 있으면 현장명과 함께 경고 후 확인
      if (!(await confirmDuplicates(selectedRows))) return;

      // 자동완성으로 받은 좌표가 있으면 그대로 저장, 없으면 주소로 지오코딩
      const coords = selectedCoords ?? (addForm.address ? await geocodeAddress(addForm.address) : null);

      const teamToSave = isPersonal ? '' : (canEdit ? (addForm.teamName || '') : (userInfo.team || ''));

      const cleanedPhones = (addForm.phones || []).map(p => p.trim()).filter(p => p !== '');
      const cleanedEmergencyPhones = (addForm.emergencyPhones || []).map(p => p.trim()).filter(p => p !== '');
      const nowIso = new Date().toISOString();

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
          created_at: nowIso,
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
          toast.error('현장은 저장됐지만 호기 정보 자동 저장 중 오류가 있었어요.');
        }
      }

      // 등록 직후 목록에 바로 반영 — 재조회가 늦거나 실패해도 새 현장을 눌러 상세·수정으로 들어갈 수 있게 함
      if (newSite?.id) {
        const created: SiteItem = {
          id: newSite.id,
          name: addForm.name,
          address: addForm.address || '',
          lat: coords?.lat,
          lng: coords?.lng,
          elevatorCount: selectedRows.length,
          phones: cleanedPhones,
          emergencyPhones: cleanedEmergencyPhones,
          contractType: addForm.contractType || '',
          contractStart: addForm.contractStart || '',
          contractEnd: addForm.contractEnd || '',
          teamName: teamToSave,
          source: 'team',
          createdAt: nowIso,
          managerName: addForm.managerName || '',
          memo: addForm.memo || '',
          password: addForm.password || '',
          maintenanceFee: addForm.maintenanceFee || 0,
        };
        setSites(prev => [created, ...prev.filter(s => s.id !== created.id)]);
      }

      closeAddModal();
      await reloadSites();
    } catch (e: any) {
      console.error(e);
      toast.error('현장 등록에 실패했어요.\n' + (e?.message || e));
    } finally {
      setAddLoading(false);
    }
  }

  // ─── 수정: 추가 모달을 수정 모드로 열기 ───
  async function openEditInAddModal(site: SiteItem) {
    setAddForm({ ...site });
    setEditingSiteId(site.id);
    setEditOrigAddress(site.address || '');
    resetLookupState();
    setSelectedSite(null);
    setExpandedElevatorId(null);
    setInfoUserState('auto');
    setDetailTab('info');
    setShowAddModal(true);
    const { data } = await supabase.from('elevators').select('elevator_no, dong, hogi_no').eq('site_id', site.id);
    setExistingElevs(data || []);
  }

  // 조회·자동완성·QR 상태 초기화 (모달 열기·닫기 공용)
  function resetLookupState() {
    setCacheResults([]);
    setCacheGrouped([]);
    setSelectedCacheKeys(new Set());
    setCacheTruncated(false);
    setElevatorNoSearch('');
    setElevatorNoResults([]);
    setQrForceNo(null);
    setQrOpen(false);
    setAddressExactMatch(null);
    setAddrTyped('');
    setPlaceSugs([]);
    setPlaceOpen(false);
    setPlaceIdx(-1);
    setPlaceLoading(false);
    setSelectedCoords(null);
  }

  function closeAddModal() {
    setShowAddModal(false);
    setAddForm({});
    resetLookupState();
    setEditingSiteId(null);
    setExistingElevs([]);
  }

  // ─── 수정 저장 (현장 정보 + 새로 체크한 호기만 추가) ───
  async function handleEditViaModal() {
    if (!editingSiteId || !userInfo?.companyId) return;
    if (!addForm.name?.trim()) {
      toast.info('현장명을 입력해주세요.');
      return;
    }
    const siteName = addForm.name.trim();
    setAddLoading(true);
    try {
      const addressChanged = (addForm.address || '') !== editOrigAddress;
      const coords = addressChanged && addForm.address
        ? (selectedCoords ?? await geocodeAddress(addForm.address))
        : null;
      const cleanedPhones = (addForm.phones || []).map(p => p.trim()).filter(p => p !== '');
      const cleanedEmergencyPhones = (addForm.emergencyPhones || []).map(p => p.trim()).filter(p => p !== '');

      const newRows = cacheResults.filter((r, idx) => selectedCacheKeys.has(cacheRowKey(r, idx)) && !isRegistered(r));
      // 새로 추가할 호기 중 다른 현장에 이미 등록된 번호가 있으면 확인
      if (newRows.length > 0 && !(await confirmDuplicates(newRows))) return;
      const totalElev = existingElevs.length + newRows.length;
      const teamValue = isPersonal ? '' : (canEdit ? (addForm.teamName || '') : undefined);
      const nextElevCount = totalElev || addForm.elevatorCount || 0;

      const payload = {
        name: siteName,
        site_name: siteName,
        address: addForm.address || '',
        ...(addressChanged ? { lat: coords?.lat ?? null, lng: coords?.lng ?? null } : {}),
        phones: cleanedPhones,
        emergency_phones: cleanedEmergencyPhones,
        contract_type: addForm.contractType || '',
        contract_start: addForm.contractStart || null,
        contract_end: addForm.contractEnd || null,
        elevator_count: nextElevCount,
        ...(canEdit && !isPersonal ? { team: teamValue } : {}),
        manager_name: addForm.managerName || '',
        memo: addForm.memo || '',
        access_code: addForm.password || '',
        maintenance_fee: addForm.maintenanceFee || 0,
        updated_at: new Date().toISOString(),
      };

      // .select('id') 로 실제 반영된 행을 확인 — RLS 등으로 0행만 바뀌는 '조용한 실패' 방지
      const { data: updatedRows, error } = await supabase
        .from('sites')
        .update(payload)
        .eq('id', editingSiteId)
        .select('id');
      if (error) throw error;
      if (!updatedRows || updatedRows.length === 0) {
        toast.error('수정 내용이 저장되지 않았어요.\n이 현장을 수정할 권한이 없거나 연결에 문제가 있을 수 있어요.');
        return;
      }

      // 목록에도 즉시 반영 (재조회가 끝나기 전에도 바뀐 값이 보이게)
      const savedId = editingSiteId;
      setSites(prev => prev.map(s => (s.id === savedId ? {
        ...s,
        name: siteName,
        address: payload.address,
        ...(addressChanged ? { lat: coords?.lat, lng: coords?.lng } : {}),
        phones: cleanedPhones,
        emergencyPhones: cleanedEmergencyPhones,
        contractType: payload.contract_type,
        contractStart: payload.contract_start || '',
        contractEnd: payload.contract_end || '',
        elevatorCount: nextElevCount,
        ...(canEdit ? { teamName: teamValue || '' } : {}),
        managerName: payload.manager_name,
        memo: payload.memo,
        password: payload.access_code,
        maintenanceFee: payload.maintenance_fee,
      } : s)));

      if (newRows.length > 0) {
        // 기존 호기 번호를 피해서 동별 번호 부여
        const fixed = assignDongHogi(newRows, existingElevs);
        const { error: elevError } = await supabase.from('elevators').insert(buildElevatorRows(fixed, editingSiteId));
        if (elevError) {
          console.error('호기 추가 오류:', elevError);
          toast.error('현장 정보는 저장됐지만 호기 추가 중 오류가 있었어요.');
        }
      }

      closeAddModal();
      await reloadSites();
    } catch (e: any) {
      console.error(e);
      toast.error('저장 실패: ' + (e?.message || e));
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
    const targetSite = sites.find(s => s.id === siteId);
    const ok = await confirm({
      title: '현장을 삭제할까요?',
      body: targetSite
        ? `"${displaySiteName(targetSite)}" 현장을 삭제하면 연결된 호기 정보도 함께 정리돼요.`
        : '현장을 삭제하면 연결된 호기 정보도 함께 정리돼요.',
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    try {
      const { error } = await supabase
        .from('sites')
        .delete()
        .eq('id', siteId);

      if (error) throw error;

      setSelectedSite(null);
      setDetailTab('info');
      setSites(prev => prev.filter(s => s.id !== siteId));
    } catch (e) {
      console.error(e);
      toast.error('❌ 삭제 중 오류가 발생했어요.');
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
        title={isPersonal ? '내 현장' : '팀별 현장'}
        right={
          canAddSite ? (
            <HeaderButton
              variant="primary"
              onClick={() => {
                setAddForm(canEdit ? {} : { teamName: userInfo?.team || '' });
                resetLookupState();
                setEditingSiteId(null);
                setExistingElevs([]);
                setShowAddModal(true);
              }}
            >
              + 현장 추가
            </HeaderButton>
          ) : undefined
        }
      />

      <div className="lf-ts-main" style={{ maxWidth: 1180, margin: '0 auto', padding: '14px 16px 0' }}>

        {/* 관리자 전용 세금계산서 도구 바 — 일반 팀원(member)에게는 0개 */}
        <HometaxToolsBar
          allowed={isAdminUser}
          onOpenImport={() => setShowImportModal(true)}
          onOpenMonthly={() => setShowMonthlyModal(true)}
        />

        {/* 검색 + 필터 */}
        <div className="lf-ts-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' }}>
          <SearchBar
            value={searchText}
            onChange={setSearchText}
            placeholder={isPersonal ? '현장명 · 주소 · 담당자 · 전화번호 · 비통번호 검색' : '현장명 · 주소 · 팀명 · 담당자 · 전화번호 · 비통번호 검색'}
            style={{ flex: '1 1 260px' }}
          />

          {!isPersonal && (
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
          )}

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
                  <p className="lf-ts-empty-sub">+ 현장 추가 버튼으로 배정하거나, 기존 현장을 수정해 팀을 바꿀 수 있어요</p>
                )}
              </>
            ) : (
              <p className="lf-ts-empty-t">{isPersonal ? '등록된 현장이 없어요' : '팀별 현장이 없어요'}</p>
            )}
          </div>
        ) : groupByContract ? (
          <div className="lf-ts-groups">
            {groupKeys.map(key => (
              <section key={key} className="lf-ts-group">
                <div className="lf-ts-grouphead">
                  <span className="lf-ts-groupname">
                    <span aria-hidden="true">📂</span>
                    <span className={`lf-ts-ctype ${contractTypeClass(key === '미분류' ? '' : key)}`}>{key === '미분류' ? CONTRACT_NONE_LABEL : key}</span>
                  </span>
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

      {/* ─── 현장 등록 / 수정 모달 ─── */}
      {showAddModal && (() => {
        const addNewCount = cacheResults.filter((r, i) => selectedCacheKeys.has(cacheRowKey(r, i)) && !isRegistered(r)).length;
        const footText = editingSiteId
          ? `등록된 호기 ${existingElevs.length}대${selectedCacheKeys.size ? ` + 추가 ${addNewCount}대` : ''}`
          : selectedCacheKeys.size > 0
            ? `승강기 ${selectedCacheKeys.size}대가 함께 등록돼요`
            : '승강기를 조회해서 1대 이상 체크해야 저장할 수 있어요';
        const footTone = editingSiteId ? 'reg' : selectedCacheKeys.size > 0 ? 'ok' : 'warn';
        return (
        <div
          className="lf-tsm-ov"
          onClick={e => { if (e.target === e.currentTarget && !addLoading) closeAddModal(); }}
        >
          <div
            className="lf-tsm-sheet lf-tsm-sheet--create"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lf-tsm-add-title"
          >
            <div className="lf-tsm-grab" aria-hidden="true" />

            {/* sticky 헤더: 제목 · 안내 · 닫기 44px */}
            <header className="lf-tsm-head">
              <div className="lf-tsm-headtop lf-tsm-headtop--title">
                <div className="lf-tsm-headtxt">
                  <h2 className="lf-tsm-headname" id="lf-tsm-add-title">{editingSiteId ? '현장 수정' : '현장 등록'}</h2>
                  <p className="lf-tsm-headsub">
                    {editingSiteId
                      ? `등록된 호기 ${existingElevs.length}대 · 승강기 번호나 주소로 조회해서 빠진 호기를 체크하면 추가돼요`
                      : '승강기를 조회해서 우리 회사가 관리하는 호기를 1대 이상 체크하세요'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeAddModal}
                  disabled={addLoading}
                  className="lf-tsm-x"
                  aria-label="닫기(ESC)"
                >
                  {TsMIcon.x}
                </button>
              </div>
            </header>

            <div className="lf-tsm-body">

              {/* 01 승강기 조회 */}
              <section className="lf-tsm-card">
                <h3 className="lf-tsm-cardh">
                  <span className="lf-tsm-cardt">{TsMIcon.searchSm}01 승강기 조회</span>
                </h3>

                <div className="lf-tsm-lookup">
                  <div className="lf-tsm-lkg">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-elevno">승강기 번호로 조회</label>
                    <div className="lf-tsm-lkrow numrow">
                      <input
                        id="lf-tsm-elevno"
                        type="text"
                        value={elevatorNoSearch}
                        onChange={e => { setElevatorNoSearch(e.target.value); setQrForceNo(null); }}
                        placeholder="예: 1234567"
                        className="lf-tsm-inp lf-tsm-mono"
                      />
                      <button
                        type="button"
                        onClick={() => searchByElevatorNo()}
                        disabled={elevatorNoSearching}
                        className="lf-tsm-btn tonal"
                      >
                        {TsMIcon.search}{elevatorNoSearching ? '조회 중...' : '번호 조회'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrOpen(true)}
                        disabled={elevatorNoSearching}
                        className="lf-tsm-btn tonal lf-tsm-qrbtn"
                        aria-label="QR 스캔으로 승강기 번호 읽기"
                      >
                        {TsMIcon.qr}QR 스캔
                      </button>
                    </div>

                    {elevatorNoResults.length > 1 && (
                      <div className="lf-tsm-elres">
                        <p className="lf-tsm-elrest">일치하는 결과가 여러 건이에요. 하나를 선택해주세요.</p>
                        {elevatorNoResults.map((r, idx) => (
                          <button
                            type="button"
                            key={`${r.elevator_no}_${idx}`}
                            onClick={() => selectElevatorNoResult(r, qrForceNo || undefined)}
                            className="lf-tsm-elrow"
                          >
                            <span className="lf-tsm-elrow1">{r.building || '건물명 없음'}</span>
                            <span className="lf-tsm-elrow2">
                              {r.address1 ? `${r.address1} · ${r.elevator_no}` : r.elevator_no}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="lf-tsm-lkg">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-addr">주소·건물명으로 조회</label>
                    <div className="lf-tsm-acwrap" ref={placeBoxRef}>
                      <div className="lf-tsm-lkrow addrrow">
                        <input
                          id="lf-tsm-addr"
                          type="text"
                          value={addForm.address || ''}
                          onChange={e => {
                            const v = e.target.value;
                            setAddForm(prev => ({ ...prev, address: v }));
                            // 사용자가 주소를 직접 고치면 원본 일치 보장·좌표가 깨지므로 기억해둔 값 초기화
                            setAddressExactMatch(null);
                            setSelectedCoords(null);
                            setAddrTyped(v);
                            // 2글자 미만으로 줄이면 떠 있던 추천 목록 닫기
                            if (v.trim().length < 2) {
                              setPlaceSugs([]);
                              setPlaceOpen(false);
                              setPlaceIdx(-1);
                              setPlaceLoading(false);
                            }
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Escape' && placeOpen) {
                              e.stopPropagation();
                              setPlaceOpen(false);
                              return;
                            }
                            if (!placeOpen || placeSugs.length === 0) return;
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setPlaceIdx(i => (i + 1) % placeSugs.length);
                            } else if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setPlaceIdx(i => (i <= 0 ? placeSugs.length - 1 : i - 1));
                            } else if (e.key === 'Enter') {
                              e.preventDefault();
                              const pick = placeSugs[placeIdx] || placeSugs[0];
                              if (pick) selectPlace(pick);
                            }
                          }}
                          placeholder="도로명주소 또는 건물(아파트)명"
                          className="lf-tsm-inp"
                          autoComplete="off"
                          role="combobox"
                          aria-autocomplete="list"
                          aria-expanded={placeOpen}
                          aria-controls="lf-tsm-addr-sugs"
                          aria-activedescendant={placeOpen && placeIdx >= 0 ? `lf-tsm-addr-opt-${placeIdx}` : undefined}
                        />
                        <button
                          type="button"
                          onClick={() => { setPlaceOpen(false); searchElevatorCache(addForm.address, addressExactMatch); }}
                          disabled={cacheSearching}
                          className="lf-tsm-btn tonal"
                        >
                          {TsMIcon.building}{cacheSearching ? '조회 중...' : '건물 전체 조회'}
                        </button>
                      </div>
                      {placeOpen && (
                        <div className="lf-tsm-acmenu" id="lf-tsm-addr-sugs" role="listbox" aria-label="건물·주소 추천">
                          {placeLoading ? (
                            <p className="lf-tsm-acmsg">건물·주소 찾는 중...</p>
                          ) : placeSugs.length === 0 ? (
                            <p className="lf-tsm-acmsg">추천할 건물·주소가 없어요. 주소를 더 자세히 입력하거나 건물 전체 조회를 눌러 주세요.</p>
                          ) : (
                            placeSugs.map((s, i) => (
                              <button
                                type="button"
                                key={`${s.id || s.place_name}_${i}`}
                                id={`lf-tsm-addr-opt-${i}`}
                                role="option"
                                aria-selected={i === placeIdx}
                                onMouseEnter={() => setPlaceIdx(i)}
                                onClick={() => selectPlace(s)}
                                className={`lf-tsm-acitem${i === placeIdx ? ' on' : ''}`}
                              >
                                <span className="lf-tsm-ac1">{s.place_name}</span>
                                {(s.road_address_name || s.address_name) && (
                                  <span className="lf-tsm-ac2">{s.road_address_name || s.address_name}</span>
                                )}
                                {s.road_address_name && s.address_name && (
                                  <span className="lf-tsm-ac3">지번 {s.address_name}</span>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <p className="lf-tsm-helper">
                  현장명·주소가 자동으로 채워지고, 이어서 같은 건물의 승강기 대수까지 함께 조회돼요. 아래 결과에서 우리 회사가 관리하는 호기만 체크해 저장하세요. 승강기 번호는 QR 스캔으로도 읽을 수 있고, 건물명·주소는 2글자 이상 입력하면 추천 목록이 떠요.
                </p>

                {cacheResults.length > 0 && (
                  <div className="lf-tsm-res">
                    <div className="lf-tsm-resh">
                      <span className="lf-tsm-rescnt">총 {cacheResults.length}대 조회됨</span>
                      <span className="lf-tsm-ressel">{selectedCacheKeys.size}대 선택됨</span>
                      <span className="lf-tsm-resbtn">
                        <button type="button" onClick={selectAllCache} className="lf-tsm-pill">전체 선택</button>
                        <button type="button" onClick={clearAllCache} className="lf-tsm-pill">전체 해제</button>
                      </span>
                    </div>

                    <p className="lf-tsm-reswarn">
                      <span aria-hidden="true">⚠️</span>
                      <span>같은 주소에 다른 관리업체 승강기가 섞여 있을 수 있어요. 관리업체명을 확인해서 우리 회사가 관리하는 호기만 체크해 주세요.</span>
                    </p>

                    {cacheTruncated && (
                      <p className="lf-tsm-trunc">상위 500건만 표시됐어요. 주소를 더 자세히 입력해 주세요.</p>
                    )}

                    <div className="lf-tsm-reslist">
                      {cacheResults.map((r, idx) => {
                        const key = cacheRowKey(r, idx);
                        const registered = isRegistered(r);
                        const dup = registered ? null : dupSiteOf(r);
                        const checked = registered || selectedCacheKeys.has(key);
                        return (
                          <label
                            key={key}
                            className={`lf-tsm-row${checked ? ' on' : ''}${registered ? ' reg' : ''}`}
                          >
                            <input
                              type="checkbox"
                              className="lf-tsm-cbin"
                              checked={checked}
                              onChange={() => { if (!registered) toggleCacheRow(key); }}
                              disabled={registered}
                            />
                            <span className="lf-tsm-cb" aria-hidden="true">{checked ? TsMIcon.checkSm : null}</span>
                            <span className="lf-tsm-c1">{r.dong ? dongLabel(r.dong) : '동 없음'}</span>
                            <span className="lf-tsm-c2">{r.hogi_no || '-'}호기</span>
                            <span className="lf-tsm-c3">{r.elevator_no || '-'}</span>
                            <span className="lf-tsm-c4">{r.mnt_cpny_nm || '관리업체 정보 없음'}</span>
                            {registered && <span className="lf-tsm-tag">등록됨</span>}
                            {dup && (
                              <span className="lf-tsm-tag dup" title={`${dup.siteName || '다른 현장'}에 이미 등록된 승강기번호예요`}>
                                <span className="lf-tsm-tag-t">중복 · {dup.siteName || '다른 현장'}</span>
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>

                    {cacheGrouped.length > 0 && (
                      <div className="lf-tsm-dchips">
                        {cacheGrouped.map(g => (
                          <span key={g.dong} className="lf-tsm-dchip">{g.dong} {g.count}대</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* 02 기본 정보 */}
              <section className="lf-tsm-card">
                <h3 className="lf-tsm-cardh">
                  <span className="lf-tsm-cardt">{TsMIcon.note}02 기본 정보</span>
                </h3>
                <div className="lf-tsm-grid2 keep2">
                  <div className="lf-tsm-fld span2">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-name">현장명<span className="lf-tsm-req">*</span></label>
                    <input
                      id="lf-tsm-name"
                      type="text"
                      value={addForm.name || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, name: e.target.value }))}
                      className="lf-tsm-inp"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-mgr">담당자</label>
                    <input
                      id="lf-tsm-mgr"
                      type="text"
                      value={addForm.managerName || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, managerName: e.target.value }))}
                      className="lf-tsm-inp"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-pw">비밀번호</label>
                    <input
                      id="lf-tsm-pw"
                      type="text"
                      value={addForm.password || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, password: e.target.value }))}
                      className="lf-tsm-inp"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-fee">보수료(원)</label>
                    <input
                      id="lf-tsm-fee"
                      type="text"
                      inputMode="numeric"
                      value={addForm.maintenanceFee ? Number(addForm.maintenanceFee).toLocaleString() : ''}
                      onChange={e => setAddForm(prev => ({ ...prev, maintenanceFee: Number(e.target.value.replace(/[^0-9]/g, '')) }))}
                      className="lf-tsm-inp lf-tsm-mono"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-memo">메모</label>
                    <input
                      id="lf-tsm-memo"
                      type="text"
                      value={addForm.memo || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, memo: e.target.value }))}
                      className="lf-tsm-inp"
                    />
                  </div>
                </div>
              </section>

              {/* 03 연락처 */}
              <section className="lf-tsm-card">
                <h3 className="lf-tsm-cardh">
                  <span className="lf-tsm-cardt">{TsMIcon.phone}03 연락처</span>
                </h3>
                <div className="lf-tsm-grid2">
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-phone-0">전화번호</label>
                    <PhoneListEditor
                      phones={addForm.phones || []}
                      onChange={(phones) => setAddForm(prev => ({ ...prev, phones }))}
                      addLabel="번호 추가"
                      inputIdPrefix="lf-tsm-phone"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-emer-0">비통번호</label>
                    <PhoneListEditor
                      phones={addForm.emergencyPhones || []}
                      onChange={(phones) => setAddForm(prev => ({ ...prev, emergencyPhones: phones }))}
                      addLabel="번호 추가"
                      inputIdPrefix="lf-tsm-emer"
                    />
                  </div>
                </div>
              </section>

              {/* 04 계약 · 팀 */}
              <section className="lf-tsm-card">
                <h3 className="lf-tsm-cardh">
                  <span className="lf-tsm-cardt">{TsMIcon.cal}04 계약{isPersonal ? '' : ' · 팀'}</span>
                </h3>
                <div className="lf-tsm-grid2 keep2">
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-ctype">계약종류</label>
                    <select
                      id="lf-tsm-ctype"
                      value={addForm.contractType || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, contractType: e.target.value }))}
                      className="lf-tsm-inp"
                    >
                      <option value="">선택 안 함</option>
                      {CONTRACT_TYPES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  {!isPersonal && (
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-team">팀 배정</label>
                    {canEdit ? (
                      <select
                        id="lf-tsm-team"
                        value={addForm.teamName || ''}
                        onChange={e => setAddForm(prev => ({ ...prev, teamName: e.target.value }))}
                        className="lf-tsm-inp"
                      >
                        <option value="">팀 미배정</option>
                        {teams.map(t => <option key={t} value={t}>{t}</option>)}
                      </select>
                    ) : (
                      <input
                        id="lf-tsm-team"
                        type="text"
                        value={editingSiteId ? (addForm.teamName || '') : (userInfo?.team || '')}
                        disabled
                        className="lf-tsm-inp"
                      />
                    )}
                  </div>
                  )}
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-start">계약 시작일</label>
                    <input
                      id="lf-tsm-start"
                      type="date"
                      value={addForm.contractStart || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, contractStart: e.target.value }))}
                      className="lf-tsm-inp lf-tsm-mono"
                    />
                  </div>
                  <div className="lf-tsm-fld">
                    <label className="lf-tsm-lbl" htmlFor="lf-tsm-end">계약 종료일</label>
                    <input
                      id="lf-tsm-end"
                      type="date"
                      value={addForm.contractEnd || ''}
                      onChange={e => setAddForm(prev => ({ ...prev, contractEnd: e.target.value }))}
                      className="lf-tsm-inp lf-tsm-mono"
                    />
                  </div>
                </div>
              </section>
            </div>

            {/* sticky 하단 바: 상태 배너 + 취소 · 저장 (모두 44px) */}
            <footer className="lf-tsm-foot">
              <span className={`lf-tsm-footnote ${footTone}`}>{footText}</span>
              <span className="lf-tsm-spacer" />
              <div className="lf-tsm-footbtns">
                <button type="button" onClick={closeAddModal} disabled={addLoading} className="lf-tsm-btn sec">취소</button>
                <button
                  type="button"
                  onClick={handleAddSite}
                  disabled={addLoading || (!editingSiteId && selectedCacheKeys.size === 0)}
                  title={!editingSiteId && selectedCacheKeys.size === 0 ? '승강기를 조회해서 1대 이상 체크해 주세요' : undefined}
                  className="lf-tsm-btn pri"
                >
                  {addLoading ? '저장 중...' : <>{TsMIcon.check}<span>{editingSiteId ? '수정 저장' : '저장'}</span></>}
                </button>
              </div>
            </footer>
          </div>
        </div>
        );
      })()}

      {/* ─── 현장 상세 모달 ─── */}
      {selectedSite && (() => {
        const isOwnTeamSite = hasTeam && selectedSite.teamName === userInfo?.team;
        // 삭제 권한: 기존 규칙 유지(관리자 + 본인 팀 현장)
        const canManageThisSite = canEdit || isOwnTeamSite;
        const dd = contractDday(selectedSite.contractEnd);
        // 현장 정보 카드 펼침: 사용자가 직접 고른 open/closed 우선, 아니면 화면 폭·호기 펼침에 따라 자동
        //  · 넓은 화면(≥728px): 기본 펼침 · 호기 펼치면 슬림 1줄로 자동 접힘 · 호기 모두 닫으면 원복
        //  · 좁은 화면(<728px): 기본은 컴팩트 요약만 · 호기 펼치면 더보기 자동 닫힘
        const infoExpanded = infoUserState === 'auto' ? (isNarrowSheet ? false : !expandedElevatorId) : infoUserState === 'open';
        const toggleInfo = () => {
          setInfoUserState(infoExpanded ? 'closed' : 'open');
        };
        const toggleElevator = (elevId: string) => {
          setExpandedElevatorId(prev => (prev === elevId ? null : elevId));
          // 호기를 누르면 정보 카드는 다시 자동 규칙으로
          setInfoUserState('auto');
        };
        // 표시 전용: 한 칸에 이어 붙은 번호를 번호별 tel: 칩으로 나눔 (DB 저장값 무변경 · lib/phone.ts)
        const phoneNums = splitPhoneList(selectedSite.phones);
        const emergencyNums = splitPhoneList(selectedSite.emergencyPhones);
        const canCall = phoneNums.length > 0;
        const canMap = !!(selectedSite.address || (selectedSite.lat && selectedSite.lng));
        const closeDetail = () => { setSelectedSite(null); setExpandedElevatorId(null); setInfoUserState('auto'); setDetailTab('info'); };
        return (
        <div
          className="lf-tsm-ov"
          onClick={e => { if (e.target === e.currentTarget) closeDetail(); }}
        >
          <div
            className="lf-tsm-sheet lf-tsm-sheet--detail"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lf-tsm-detail-title"
          >
            <div className="lf-tsm-grab" aria-hidden="true" />

            {/* sticky 헤더: 팀·계약·D-day 배지 + 현장명 + 닫기 44px */}
            <header className="lf-tsm-head">
              <div className="lf-tsm-headtop">
                {selectedSite.teamName && <span className="lf-tsm-badge team">{selectedSite.teamName}</span>}
                <span className={`lf-tsm-badge ctype ${contractTypeClass(selectedSite.contractType)}`}>{selectedSite.contractType || CONTRACT_NONE_LABEL}</span>
                {dd && <span className={`lf-tsm-badge dd ${dd.tone}`}>{dd.label}</span>}
                <button type="button" onClick={closeDetail} className="lf-tsm-x" aria-label="닫기(ESC)">
                  {TsMIcon.x}
                </button>
              </div>
              <h2 className="lf-tsm-headname" id="lf-tsm-detail-title">{siteLabel(selectedSite)}</h2>
            </header>

            {/* 탭: 현장 정보(기존 100% 유지) · 이력(누를 때만 lazy 조회) */}
            <div className="lf-tsm-tabs" role="tablist" aria-label="현장 상세 탭">
              <button
                type="button"
                role="tab"
                id="lf-tsm-tab-info"
                aria-selected={detailTab === 'info'}
                aria-controls="lf-tsm-panel-info"
                className={`lf-tsm-tab${detailTab === 'info' ? ' on' : ''}`}
                onClick={() => setDetailTab('info')}
              >
                현장 정보
              </button>
              <button
                type="button"
                role="tab"
                id="lf-tsm-tab-timeline"
                aria-selected={detailTab === 'timeline'}
                aria-controls="lf-tsm-panel-timeline"
                className={`lf-tsm-tab${detailTab === 'timeline' ? ' on' : ''}`}
                onClick={() => setDetailTab('timeline')}
              >
                이력
              </button>
            </div>

            <div
              className="lf-tsm-body"
              id={detailTab === 'timeline' ? 'lf-tsm-panel-timeline' : 'lf-tsm-panel-info'}
              role="tabpanel"
              aria-labelledby={detailTab === 'timeline' ? 'lf-tsm-tab-timeline' : 'lf-tsm-tab-info'}
            >
              {detailTab === 'timeline' ? (
                <SiteTimeline
                  companyId={userInfo?.companyId || ''}
                  siteId={selectedSite.id}
                  elevators={siteElevators}
                />
              ) : (
              <div className="lf-tsm-grid">
                <div className="lf-tsm-col">

                  {/* ① 기본 정보 — 2×2 타일 (비밀번호 표시 44px) */}
                  <section className="lf-tsm-card">
                    <h3 className="lf-tsm-cardh">
                      <span className="lf-tsm-cardt">{TsMIcon.user}기본 정보</span>
                    </h3>
                    <div className="lf-tsm-tiles">
                      {!isPersonal && (
                      <div className="lf-tsm-tile">
                        <div className="lf-tsm-tilel">배정 팀</div>
                        <div className="lf-tsm-tilev">{selectedSite.teamName || '-'}</div>
                      </div>
                      )}
                      <div className="lf-tsm-tile">
                        <div className="lf-tsm-tilel">담당자</div>
                        <div className="lf-tsm-tilev">{selectedSite.managerName || '-'}</div>
                      </div>
                      <div className="lf-tsm-tile">
                        <div className="lf-tsm-tilel">승강기 대수</div>
                        <div className="lf-tsm-tilev">{selectedSite.elevatorCount ? `${selectedSite.elevatorCount}대` : '-'}</div>
                      </div>
                      <div className="lf-tsm-tile">
                        <div className="lf-tsm-tilel">비밀번호</div>
                        <div className="lf-tsm-tilev">
                          {selectedSite.password ? (
                            <>
                              <span className="lf-tsm-pw">{showSitePassword ? selectedSite.password : '•'.repeat(selectedSite.password.length)}</span>
                              <button
                                type="button"
                                onClick={() => setShowSitePassword(prev => !prev)}
                                className="lf-tsm-eye"
                                aria-label={showSitePassword ? '비밀번호 숨기기' : '비밀번호 표시'}
                                aria-pressed={showSitePassword}
                              >
                                {showSitePassword ? TsMIcon.eyeOff : TsMIcon.eye}
                              </button>
                            </>
                          ) : <span className="lf-tsm-muted">-</span>}
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* ② 연락처 — 번호별 44px tel: 칩 */}
                  <section className="lf-tsm-card">
                    <h3 className="lf-tsm-cardh">
                      <span className="lf-tsm-cardt">{TsMIcon.phone}연락처</span>
                    </h3>
                    {phoneNums.length === 0 && emergencyNums.length === 0 ? (
                      <p className="lf-tsm-nophone">등록된 전화번호 없음</p>
                    ) : (
                      <>
                        {phoneNums.length > 0 && (
                          <>
                            <p className="lf-tsm-subl">전화번호{phoneNums.length > 1 ? ` · ${phoneNums.length}개` : ''}</p>
                            <div className={`lf-tsm-chips${phoneNums.length === 1 ? ' single' : ''}`}>
                              {phoneNums.map((num, i) => (
                                <a key={`p${i}`} className="lf-tsm-chip" href={`tel:${phoneTel(num)}`}>
                                  {TsMIcon.phone}
                                  <span className="lf-tsm-num">{num}</span>
                                </a>
                              ))}
                            </div>
                          </>
                        )}
                        {emergencyNums.length > 0 && (
                          <>
                            <p className="lf-tsm-subl">비통번호{emergencyNums.length > 1 ? ` · ${emergencyNums.length}개` : ''}</p>
                            <div className={`lf-tsm-chips${emergencyNums.length === 1 ? ' single' : ''}`}>
                              {emergencyNums.map((num, i) => (
                                <a key={`e${i}`} className="lf-tsm-chip em" href={`tel:${phoneTel(num)}`}>
                                  {TsMIcon.siren}
                                  <span className="lf-tsm-num">{num}</span>
                                </a>
                              ))}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </section>

                  {/* ③ 주소 · 위치 — 지도 버튼 44px */}
                  {selectedSite.address && (
                    <section className="lf-tsm-card">
                      <h3 className="lf-tsm-cardh">
                        <span className="lf-tsm-cardt">{TsMIcon.pin}주소 · 위치</span>
                      </h3>
                      <div className="lf-tsm-addr">
                        <span className="lf-tsm-addric" aria-hidden="true">{TsMIcon.pinLg}</span>
                        <span className="lf-tsm-addrt">{selectedSite.address}</span>
                        <button type="button" className="lf-tsm-btn sec" onClick={() => openNavigation(selectedSite, toast.info)}>
                          {TsMIcon.route}지도
                        </button>
                      </div>
                      {!selectedSite.lat && (
                        <p className="lf-tsm-warn">⚠️ 좌표가 없어 지도에 표시되지 않아요. 수정 후 저장하면 다시 시도돼요.</p>
                      )}
                    </section>
                  )}
                </div>

                <div className="lf-tsm-col">
                  {/* ⑤ 호기 목록 — 동별 그룹 + 46px 아코디언 + 펼침 2열 kv */}
                  <section className="lf-tsm-card">
                    <h3 className="lf-tsm-cardh">
                      <span className="lf-tsm-cardt">{TsIcon.elev}호기 목록</span>
                      {!elevatorsLoading && siteElevators.length > 0 && (
                        <span className="lf-tsm-cardcnt">{siteElevators.length}대</span>
                      )}
                    </h3>
                    {elevatorsLoading ? (
                      <p className="lf-tsm-empty">로딩 중...</p>
                    ) : siteElevators.length === 0 ? (
                      <p className="lf-tsm-empty">등록된 호기가 없어요</p>
                    ) : (
                      <div className="lf-tsm-elevs">
                        {groupedSiteElevators.map(([dong, list]) => (
                          <div key={dong}>
                            {dong !== '동 미지정' && (
                              <div className="lf-tsm-dong"><span className="lf-tsm-dot" aria-hidden="true" />{dong}</div>
                            )}
                            {list.map(elev => {
                              const isOpen = expandedElevatorId === elev.id;
                              const hogiDisplay = elev.installationPlace
                                ? `(${elev.installationPlace})`
                                : (elev.hogiNo || elev.id);
                              return (
                                <div key={elev.id} className={`lf-tsm-acc${isOpen ? ' open' : ''}`}>
                                  <button
                                    type="button"
                                    onClick={() => toggleElevator(elev.id)}
                                    className="lf-tsm-accb"
                                    aria-expanded={isOpen}
                                  >
                                    <span className="lf-tsm-accname">{hogiDisplay}</span>
                                    {elev.type && <span className="lf-tsm-acctype">{elev.type}</span>}
                                    <span className={`lf-tsm-st ${elev.status === '정상' ? 'ok' : 'bad'}`}>{elev.status || '-'}</span>
                                    <span className={`lf-tsm-accar${isOpen ? ' open' : ''}`} aria-hidden="true">{TsMIcon.chevron}</span>
                                  </button>
                                  {isOpen && (
                                    <div className="lf-tsm-accd">
                                      {/* 승강기 번호(고유번호) — 호기 정보를 누르면 가장 먼저 보이게 강조 */}
                                      <div className="lf-tsm-elno" data-elno-strip>
                                        <span className="lf-tsm-elno-k">승강기 번호</span>
                                        {elev.elevatorNo ? (
                                          <>
                                            <span className="lf-tsm-elno-v" data-elno-value>{elev.elevatorNo}</span>
                                            <button
                                              type="button"
                                              className="lf-tsm-elno-cp"
                                              data-elno-copy
                                              onClick={() => copyElevatorNo(elev.elevatorNo || '')}
                                              aria-label={`승강기 번호 ${elev.elevatorNo} 복사`}
                                            >
                                              {TsMIcon.copy}복사
                                            </button>
                                          </>
                                        ) : (
                                          <span className="lf-tsm-elno-v none" data-elno-value>미등록</span>
                                        )}
                                      </div>
                                      <div className="lf-tsm-kv2">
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
                                          <div key={label} className="lf-tsm-kv">
                                            <span className="lf-tsm-kvl">{label}</span>
                                            <span className="lf-tsm-kvv">{value}</span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* ⑥ 계약·현장 정보 — 호기 목록 아래 (넓은 화면 기본 펼침 · 호기 펼치면 슬림 1줄 / 좁은 화면은 헤더 바로 아래 컴팩트 요약) */}
                  <SiteInfoCard
                    site={selectedSite}
                    dd={dd}
                    narrow={isNarrowSheet}
                    expanded={infoExpanded}
                    onToggle={toggleInfo}
                  />
                </div>
              </div>
              )}
            </div>

            {/* sticky 하단 액션바: 전화 · 지도 · (관리자) 삭제 · 수정 — 모두 44px */}
            <footer className="lf-tsm-foot">
              {canCall ? (
                <a className="lf-tsm-btn tonal" href={`tel:${phoneTel(phoneNums[0])}`}>{TsMIcon.phone}전화</a>
              ) : (
                <button type="button" className="lf-tsm-btn tonal off" aria-disabled="true">{TsMIcon.phone}전화</button>
              )}
              <button
                type="button"
                className={`lf-tsm-btn sec${canMap ? '' : ' off'}`}
                aria-disabled={!canMap}
                onClick={() => { if (canMap) openNavigation(selectedSite, toast.info); }}
              >
                {TsMIcon.route}지도
              </button>
              <span className="lf-tsm-spacer" />
              {canManageThisSite && canEdit && (
                <button type="button" className="lf-tsm-btn del" onClick={() => handleDeleteSite(selectedSite.id)}>삭제</button>
              )}
              {canAddSite && (
                <button type="button" className="lf-tsm-btn pri" onClick={() => openEditInAddModal(selectedSite)}>
                  수정 {TsMIcon.arrow}
                </button>
              )}
            </footer>
          </div>
        </div>
        );
      })()}

      <TabBar active="sites" />

      {/* QR 스캔 오버레이 — 카메라(BarcodeDetector) 또는 사진 촬영 폴백 */}
      {qrOpen && (
        <QrScanner onClose={() => setQrOpen(false)} onDetected={handleQrDetected} />
      )}

      {/* ─── 관리자 전용 ① 거래처 엑셀 일괄 매칭 등록 (isAdmin 가드) ─── */}
      {isAdminUser && showImportModal && userInfo && (
        <ClientImportModal
          allowed={isAdminUser}
          companyId={userInfo.companyId}
          userId={userInfo.uid}
          companyBizNo={company?.biz_no || ''}
          companyName={company?.company_name || ''}
          teams={teams}
          defaultTeam={selectedTeam === '전체' ? '' : selectedTeam}
          sites={sites}
          bizColumnsReady={bizColumnsReady}
          onClose={() => setShowImportModal(false)}
          onApplied={handleImportApplied}
        />
      )}

      {/* ─── 관리자 전용 ② 월보수료 홈택스 일괄 작성 (isAdmin 가드) ─── */}
      {isAdminUser && showMonthlyModal && (
        <MonthlyFeeExportModal
          allowed={isAdminUser}
          company={company}
          sites={sites}
          teams={teams}
          defaultTeam={selectedTeam === '전체' ? '' : selectedTeam}
          onClose={() => setShowMonthlyModal(false)}
          onOpenImport={() => { setShowMonthlyModal(false); setShowImportModal(true); }}
        />
      )}
    </div>
  );
}

// ─── 전화번호 여러 개 입력 컴포넌트 ───
function PhoneListEditor({
  phones, onChange, addLabel = '+ 전화번호 추가', inputIdPrefix,
}: {
  phones: string[];
  onChange: (phones: string[]) => void;
  addLabel?: string;
  inputIdPrefix?: string;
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
    <div className="lf-tsm-pl">
      {list.map((phone, idx) => (
        <div key={idx} className="lf-tsm-plrow">
          <input
            id={inputIdPrefix ? `${inputIdPrefix}-${idx}` : undefined}
            type="text"
            value={phone}
            onChange={e => update(idx, e.target.value)}
            placeholder="010-0000-0000"
            className="lf-tsm-inp lf-tsm-mono"
          />
          {list.length > 1 && (
            <button
              type="button"
              onClick={() => remove(idx)}
              className="lf-tsm-pldel"
              aria-label="번호 삭제"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        onClick={add}
        className="lf-tsm-pladd"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        {addLabel}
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

// ─── 모달 아이콘 (현장 상세 · 등록/수정 모달 시안과 동일) ───
const TsMIcon = {
  user: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20c.9-3.7 3.9-5.8 7.5-5.8s6.6 2.1 7.5 5.8" /></svg>
  ),
  note: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h14v16H5z" /><path d="M8 9h8M8 13h8M8 17h5" /></svg>
  ),
  pin: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s7-5.6 7-11a7 7 0 10-14 0c0 5.4 7 11 7 11z" /><circle cx="12" cy="10" r="2.4" /></svg>
  ),
  pinLg: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s7-5.6 7-11a7 7 0 10-14 0c0 5.4 7 11 7 11z" /><circle cx="12" cy="10" r="2.4" /></svg>
  ),
  route: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l18-7-7 18-2.5-7.5L3 11z" /></svg>
  ),
  phone: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6.62 10.79a15.053 15.053 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.46.57 3.58a1 1 0 01-.25 1.01l-2.2 2.2z" /></svg>
  ),
  siren: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 18v-5a5 5 0 0110 0v5" /><path d="M4 18h16v2.5H4z" /><path d="M12 3v2M4.9 5.9l1.4 1.4M19.1 5.9l-1.4 1.4" /></svg>
  ),
  search: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></svg>
  ),
  searchSm: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></svg>
  ),
  building: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 21V5l8-2 8 2v16" /><path d="M9 21v-5h6v5M8 8h2M14 8h2M8 12h2M14 12h2" /></svg>
  ),
  cal: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="5" width="16" height="15" rx="2.5" /><path d="M4 10h16M8 3v4M16 3v4" /></svg>
  ),
  doc: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4" /><path d="M10 12h5M10 16h5" /></svg>
  ),
  chevSm: (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
  ),
  x: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
  ),
  eye: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
  ),
  eyeOff: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /><path d="M4 4l16 16" /></svg>
  ),
  arrow: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
  ),
  check: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  ),
  checkSm: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  ),
  chevron: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
  ),
  qr: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.2" /><rect x="14" y="3" width="7" height="7" rx="1.2" /><rect x="3" y="14" width="7" height="7" rx="1.2" /><path d="M14 14h3v3h-3zM20 14v1M20 18v3h-3M14 20h1" /></svg>
  ),
  copy: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="8.5" y="8.5" width="11.5" height="12.5" rx="2" /><path d="M15.5 8.5v-3a2 2 0 0 0-2-2h-6.5a2 2 0 0 0-2 2v9.5a2 2 0 0 0 2 2h1.5" /></svg>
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

// ─── 계약기간 경과율 (계약·현장 정보 카드 경과 막대) — contract_start/contract_end 만으로 계산 ───
function parseYmd(v?: string): Date | null {
  const m = String(v || '').trim().slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}

function contractProgress(start?: string, end?: string): { pct: number; daysLeft: number } | null {
  const s = parseYmd(start);
  const e = parseYmd(end);
  if (!s || !e) return null;
  const total = e.getTime() - s.getTime();
  if (total <= 0) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const elapsed = Math.min(Math.max(today - s.getTime(), 0), total);
  return {
    pct: Math.round((elapsed / total) * 100),
    daysLeft: Math.round((e.getTime() - today) / 86400000),
  };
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
  const toast = useToast();
  const dd = contractDday(site.contractEnd);
  // 카드도 상세 모달과 같은 규칙(lib/phone.ts)으로 번호별로 나눠 tel: 링크를 건다
  const phones = splitPhoneList(site.phones);
  const emergencyPhones = splitPhoneList(site.emergencyPhones);
  const callHref = phones.length > 0 ? `tel:${phoneTel(phones[0])}` : null;
  const hasMeta = !!(site.elevatorCount || site.managerName || site.maintenanceFee);

  return (
    <article
      className="lf-ts-card"
      role="button"
      tabIndex={0}
      aria-label={`${siteLabel(site) || '현장'} 상세 보기`}
      onClick={onClick}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
      }}
    >
      <div className="lf-ts-top">
        {site.teamName && <span className="lf-ts-team">{site.teamName}</span>}
        <span className={`lf-ts-ctype ${contractTypeClass(site.contractType)}`}>{site.contractType || CONTRACT_NONE_LABEL}</span>
        {dd && <span className={`lf-ts-dd ${dd.tone}`}>{dd.label}</span>}
      </div>

      <div className="lf-ts-name" title={siteLabel(site)}>{siteLabel(site)}</div>
      {!!site.elevatorNos?.length && (
        <div className="lf-ts-elno-row">
          <span className="lf-ts-elno-lbl" aria-hidden="true">승강기번호</span>
          <span className="lf-ts-elno" title={`승강기번호 ${site.elevatorNos.join(', ')}`}>
            {site.elevatorNos[0]}{site.elevatorNos.length > 1 ? ` 외 ${site.elevatorNos.length - 1}대` : ''}
          </span>
        </div>
      )}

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
                <a className="lf-ts-ph" href={`tel:${phoneTel(p)}`} onClick={e => e.stopPropagation()}><span className="lf-ts-pico" aria-hidden>{TsIcon.phone}</span>{p}</a>
              </React.Fragment>
            ))}
            {emergencyPhones.map((p, i) => (
              <React.Fragment key={`e${i}`}>
                {i > 0 && <span className="lf-ts-phsep">·</span>}
                <a className="lf-ts-ph em" href={`tel:${phoneTel(p)}`} onClick={e => e.stopPropagation()}><span className="lf-ts-pico" aria-hidden>{TsIcon.siren}</span>{p}</a>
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
        <button type="button" className="lf-ts-act sec" onClick={e => { e.stopPropagation(); openNavigation(site, toast.info); }}>{TsIcon.route}지도</button>
        <button type="button" className="lf-ts-act pri" onClick={e => { e.stopPropagation(); onClick(); }}>상세 {TsIcon.arrow}</button>
        {canEdit && (
          <button type="button" className="lf-ts-act del" onClick={e => { e.stopPropagation(); onDelete(); }}>삭제</button>
        )}
      </div>
    </article>
  );
}

// ─── 계약·현장 정보 카드 (상세 모달 ⑥) — 이미 받은 SITE_BASE_COLS/SITE_BIZ_COLS 값만 사용(추가 쿼리 0) ───
function SiteInfoCard({
  site, dd, narrow, expanded, onToggle,
}: {
  site: SiteItem;
  dd: { label: string; tone: DdayTone } | null;
  narrow: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const fee = site.maintenanceFee || 0;
  const hasPeriod = !!(site.contractStart || site.contractEnd);
  const periodText = hasPeriod ? `${site.contractStart || '?'} ~ ${site.contractEnd || '?'}` : '계약기간 미등록';
  const progress = contractProgress(site.contractStart, site.contractEnd);
  const hasBiz = !!(site.bizNo || site.bizCeo || site.bizBranchNo || site.bizUptae || site.bizJongmok || site.bizEmail);
  const bizRows = [
    { label: '사업자번호', value: site.bizNo },
    { label: '대표자', value: site.bizCeo },
    { label: '업태', value: site.bizUptae },
    { label: '종목', value: site.bizJongmok },
  ].filter(r => r.value);
  const toggleLabel = expanded ? '접기' : (narrow ? '현장 정보 더보기' : '펼치기');

  return (
    <section
      className={`lf-tsm-card lf-tsm-info${expanded ? '' : ' is-closed'}`}
      id="lf-tsm-site-info"
      aria-label="계약·현장 정보"
    >
      <div className="lf-tsm-info-h">
        <span className="lf-tsm-cardt">{TsMIcon.doc}계약·현장 정보</span>
        {dd && <span className="lf-tsm-info-dd"><span className={`lf-tsm-badge dd ${dd.tone}`}>{dd.label}</span></span>}
        <span className="lf-tsm-info-slim">
          <span className="dds">{dd ? dd.label : '계약기간 미등록'}</span><span className="sep">·</span>
          {fee ? <>월 <b>{fee.toLocaleString()}원</b></> : <b>월 보수료 미등록</b>}
        </span>
        <button
          type="button"
          className="lf-tsm-info-toggle"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls="lf-tsm-info-body"
        >
          <span>{toggleLabel}</span>{TsMIcon.chevSm}
        </button>
      </div>
      <div className="lf-tsm-info-m-sum">
        {periodText} <span className="u">·</span> {fee ? `월 ${fee.toLocaleString()}원` : '월 보수료 미등록'}
      </div>
      <div className="lf-tsm-info-b" id="lf-tsm-info-body">
        <div className="lf-tsm-ct-tiles">
          <div className="lf-tsm-ct-tile">
            <div className="lf-tsm-ct-l">계약기간</div>
            {hasPeriod ? (
              <div className="lf-tsm-ct-v">{site.contractStart || '?'} <span className="tilde">~</span> {site.contractEnd || '?'}</div>
            ) : (
              <div className="lf-tsm-ct-v none">미등록</div>
            )}
          </div>
          <div className="lf-tsm-ct-tile">
            <div className="lf-tsm-ct-l">월 보수료</div>
            {fee ? (
              <div className="lf-tsm-ct-v fee">{fee.toLocaleString()}<span className="u">원/월</span></div>
            ) : (
              <div className="lf-tsm-ct-v fee none">미등록</div>
            )}
          </div>
        </div>
        <div className="lf-tsm-progrow">
          <div className="lf-tsm-prog"><span style={{ width: `${progress ? progress.pct : 0}%` }} /></div>
          <div className="lf-tsm-progcap">
            {progress ? (
              progress.daysLeft > 0
                ? <><b>{progress.pct}%</b> 경과 · {progress.daysLeft}일 남음</>
                : <><b>{progress.pct}%</b> 경과 · 계약만료</>
            ) : '미등록'}
          </div>
        </div>
        <div className="lf-tsm-info-sec">
          <div className="lf-tsm-info-sech">
            <span className="t">사업자 · 세금계산서</span>
            <span className={`lf-tsm-reg ${hasBiz ? 'ok' : 'none'}`}>{hasBiz ? '등록됨' : '미등록'}</span>
          </div>
          {hasBiz ? (
            <div className="lf-tsm-kv2">
              {bizRows.map(r => (
                <div key={r.label} className="lf-tsm-kv"><span className="lf-tsm-kvl">{r.label}</span><span className="lf-tsm-kvv">{r.value}</span></div>
              ))}
              {site.bizBranchNo && (
                <div className="lf-tsm-kv"><span className="lf-tsm-kvl">종사업장번호</span><span className="lf-tsm-kvv">{site.bizBranchNo}</span></div>
              )}
              {site.bizEmail && (
                <div className="lf-tsm-kv span2"><span className="lf-tsm-kvl">세금계산서</span><span className="lf-tsm-kvv">{site.bizEmail}</span></div>
              )}
            </div>
          ) : (
            <p className="lf-tsm-info-empty">사업자·세금계산서 정보 미등록 — 관리자 엑셀 일괄등록에서 입력하면 세금계산서 발급에 바로 쓸 수 있어요.</p>
          )}
        </div>
        <div className="lf-tsm-info-sec lf-tsm-info-memosec">
          <span className="t">현장 메모</span>
          {site.memo ? <p className="lf-tsm-memo">{site.memo}</p> : <span className="lf-tsm-info-empty">미등록</span>}
        </div>
      </div>
    </section>
  );
}
