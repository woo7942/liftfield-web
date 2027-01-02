// lib/featureFlags.ts
// ─────────────────────────────────────────────────────────────
// 회사별 전용 메뉴 · 기능 스위치 — companies.feature_flags(JSONB) 해석 헬퍼
//
//  구조: { hiddenMenus?: string[], customAddonEnabled?: boolean, customMenus?: { id, label }[],
//          addons?: { attendance?: boolean, expense?: boolean, tbm?: boolean } }
//   · null · 빈 객체 · 키 없음 → 기본 메뉴 10종 전부 ON · 전용 메뉴 애드온 OFF · 출퇴근 관리 OFF · 현장 경비 OFF · TBM 일지 OFF
//     (기존 회사 사용자 화면은 100% 그대로 — 숨김 메뉴가 있을 때만 TabBar 가 그 항목을 뺀다)
//   · addons.attendance / addons.expense / addons.tbm 는 회사별 전용 메뉴 애드온 스위치 — 기본값 없음/ false(OFF).
//     운영자 콘솔(/admin)에서 명시적으로 켠 회사만 사이드바·전체메뉴에 그 메뉴가 붙는다.
//     세 스위치는 서로 독립 — 한쪽을 저장해도 다른 쪽 값은 그대로 보존된다.
//   · 2027-01-02 「근무·휴가」 통합 메뉴: addons.dutyRoster(근무표·숙직표)는 애드온에서 빠져 기본 메뉴(members → 근무·휴가)로 이동.
//     이 값은 메뉴 판단에 읽지 않고 보존만 한다(롤백 대비 — toFlagsPayload/sameFeatureFlags 가 값 그대로 유지).
//   · 숨김 판정은 hiddenMenus 에 '담긴 항목만 숨김' (화이트리스트 밖 값은 무시)
//   · DB 저장·검증은 supabase/migration_company_feature_flags.sql 의
//     lf_admin_update_company_feature_flags RPC 가 담당한다(클라이언트는 읽기·표시만).
// ─────────────────────────────────────────────────────────────

export type BaseMenuKey =
  | 'sites' | 'inspection' | 'inspect' | 'fault' | 'material'
  | 'quote' | 'docs' | 'errorsearch' | 'manual' | 'members';

export interface BaseMenuDef {
  key: BaseMenuKey;
  label: string;
  desc: string;
  /** OperatorIcon(AdminIcon) 이름 */
  icon: 'building' | 'clipboard' | 'tool' | 'wrench' | 'box' | 'card' | 'files' | 'search' | 'book' | 'users';
}

/** 회사별 스위치로 켜고 끄는 기본 메뉴 10종 (순서 고정) */
export const BASE_MENUS: BaseMenuDef[] = [
  { key: 'sites',       label: '팀별현장', desc: '현장·호기 목록과 팀 배정',      icon: 'building' },
  { key: 'inspection',  label: '점검',     desc: '정기 점검표·일지 작성',         icon: 'clipboard' },
  { key: 'inspect',     label: '검사',     desc: '검사 일정·합격증 관리',         icon: 'tool' },
  { key: 'fault',       label: '고장접수', desc: '고장 접수·처리 상태',           icon: 'wrench' },
  { key: 'material',    label: '자재',     desc: '자재 신청·입출고',              icon: 'box' },
  { key: 'quote',       label: '견적서',   desc: '견적 작성·발행',                icon: 'card' },
  { key: 'docs',        label: '각종서류', desc: '소견서·확인서 발행',            icon: 'files' },
  { key: 'errorsearch', label: '에러검색', desc: '승강기 에러코드 조회',          icon: 'search' },
  { key: 'manual',      label: '매뉴얼',   desc: '모델별 매뉴얼 열람',            icon: 'book' },
  { key: 'members',     label: '팀원·연차', desc: '팀원 관리 · 근무·휴가(휴가·연차·숙직표)', icon: 'users' },
];

export const BASE_MENU_KEYS: BaseMenuKey[] = BASE_MENUS.map((m) => m.key);

/** 스위치(기본 메뉴) → TabBar 메뉴 key(들). '팀원·연차' 스위치는 팀원 관리·근무·휴가(휴가·연차·숙직표)를 함께 숨긴다. */
export const FLAG_TO_TAB_KEYS: Record<BaseMenuKey, string[]> = {
  sites: ['sites'],
  inspection: ['inspection'],
  inspect: ['inspect'],
  fault: ['fault'],
  material: ['material'],
  quote: ['quote'],
  docs: ['docs'],
  errorsearch: ['errorsearch'],
  manual: ['manual'],
  members: ['members', 'leave', 'myleave', 'duty'],
};

export interface CustomMenu {
  id: string;
  label: string;
}

export interface CompanyAddonFlags {
  /** 출퇴근 관리 전용 메뉴 애드온 — 기본 OFF (true 일 때만 노출) */
  attendance?: boolean;
  /** 현장 경비·영수증 청구 전용 메뉴 애드온 — 기본 OFF (true 일 때만 노출) */
  expense?: boolean;
  /** 안전교육 · TBM 일지 + 서명 전용 메뉴 애드온 — 기본 OFF (true 일 때만 노출) */
  tbm?: boolean;
  /** @deprecated 2027-01-02 「근무·휴가」 통합 메뉴 — 근무표·숙직표는 기본 메뉴로 이동. 값은 보존만 하고 메뉴 판단에 읽지 않는다 */
  dutyRoster?: boolean;
}

export interface CompanyFeatureFlags {
  hiddenMenus?: string[];
  customAddonEnabled?: boolean;
  customMenus?: CustomMenu[];
  addons?: CompanyAddonFlags;
}

export interface NormalizedFeatureFlags {
  hiddenMenus: BaseMenuKey[];
  customAddonEnabled: boolean;
  customMenus: CustomMenu[];
  addons: { attendance: boolean; expense: boolean; tbm: boolean; dutyRoster: boolean };
}

export const MAX_CUSTOM_MENUS = 20;
export const MAX_CUSTOM_LABEL = 40;

export const EMPTY_FLAGS: NormalizedFeatureFlags = {
  hiddenMenus: [],
  customAddonEnabled: false,
  customMenus: [],
  addons: { attendance: false, expense: false, tbm: false, dutyRoster: false },
};

function isBaseMenuKey(v: unknown): v is BaseMenuKey {
  return typeof v === 'string' && (BASE_MENU_KEYS as string[]).includes(v);
}

/** 어떤 모양의 값이든 안전한 기본값으로 정규화 (null/미설정 → 전부 ON · 애드온 OFF) */
export function normalizeFeatureFlags(raw: unknown): NormalizedFeatureFlags {
  let obj: any = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { hiddenMenus: [], customAddonEnabled: false, customMenus: [], addons: { attendance: false, expense: false, tbm: false, dutyRoster: false } };
  }

  const hidden: BaseMenuKey[] = [];
  if (Array.isArray(obj.hiddenMenus)) {
    for (const k of obj.hiddenMenus) {
      if (isBaseMenuKey(k) && !hidden.includes(k)) hidden.push(k);
    }
  }

  const customMenus: CustomMenu[] = [];
  if (Array.isArray(obj.customMenus)) {
    for (const el of obj.customMenus) {
      if (!el || typeof el !== 'object') continue;
      const label = String((el as any).label ?? '').trim().slice(0, MAX_CUSTOM_LABEL);
      if (!label) continue;
      const id = String((el as any).id ?? '').trim() || `menu-${customMenus.length + 1}`;
      if (customMenus.some((m) => m.id === id)) continue;
      customMenus.push({ id, label });
      if (customMenus.length >= MAX_CUSTOM_MENUS) break;
    }
  }

  const rawAddons = !!obj.addons && typeof obj.addons === 'object' && !Array.isArray(obj.addons) ? obj.addons : {};
  const addons = {
    // JSON boolean true 만 ON — 그 밖의 값(누락·문자열·숫자)은 전부 OFF
    attendance: rawAddons.attendance === true,
    expense: rawAddons.expense === true,
    tbm: rawAddons.tbm === true,
    dutyRoster: rawAddons.dutyRoster === true,
  };

  return {
    hiddenMenus: hidden,
    customAddonEnabled: obj.customAddonEnabled === true,
    customMenus,
    addons,
  };
}

/** 전용 메뉴 애드온이 이 회사에서 켜져 있는지 (기본 OFF) */
export function isAddonEnabled(key: keyof CompanyAddonFlags, flags: unknown): boolean {
  return normalizeFeatureFlags(flags).addons[key] === true;
}

/** 실제로 구현된 전용 메뉴 애드온 3종(출퇴근 · 경비 · TBM) 중 켜진 개수 (0~3) — 운영자 콘솔 표시용 (dutyRoster 는 기본 메뉴로 이동해 제외) */
export function enabledAddonCount(flags: unknown): number {
  const a = normalizeFeatureFlags(flags).addons;
  return [a.attendance, a.expense, a.tbm].filter(Boolean).length;
}

export const ADDON_KEYS: (keyof CompanyAddonFlags)[] = ['attendance', 'expense', 'tbm'];

/** 기본 메뉴 스위치가 켜져 있는지 (hiddenMenus 에 없으면 ON) */
export function isBaseMenuEnabled(key: BaseMenuKey, flags: unknown): boolean {
  return !normalizeFeatureFlags(flags).hiddenMenus.includes(key);
}

/** TabBar 메뉴 key 가 이 회사에서 숨겨졌는지 */
export function isTabKeyHidden(tabKey: string, flags: unknown): boolean {
  const hidden = normalizeFeatureFlags(flags).hiddenMenus;
  if (hidden.length === 0) return false;
  for (const h of hidden) {
    if (FLAG_TO_TAB_KEYS[h]?.includes(tabKey)) return true;
  }
  return false;
}

/** 탭 목록에서 이 회사가 숨긴 메뉴만 제거 (flags 없음 → 원본 그대로) */
export function filterTabsByFlags<T extends { key: string }>(tabs: T[], flags: unknown): T[] {
  const hidden = normalizeFeatureFlags(flags).hiddenMenus;
  if (hidden.length === 0) return tabs;
  return tabs.filter((t) => !isTabKeyHidden(t.key, flags));
}

/** 두 플래그가 같은지 (저장된 값 대비 변경 여부 판정) */
export function sameFeatureFlags(a: unknown, b: unknown): boolean {
  const na = normalizeFeatureFlags(a);
  const nb = normalizeFeatureFlags(b);
  return JSON.stringify({
    h: [...na.hiddenMenus].sort(),
    a: na.customAddonEnabled,
    c: na.customMenus.map((m) => `${m.id}:${m.label}`),
    d: na.addons.attendance,
    e: na.addons.expense,
    f: na.addons.tbm,
    g: na.addons.dutyRoster,
  }) === JSON.stringify({
    h: [...nb.hiddenMenus].sort(),
    a: nb.customAddonEnabled,
    c: nb.customMenus.map((m) => `${m.id}:${m.label}`),
    d: nb.addons.attendance,
    e: nb.addons.expense,
    f: nb.addons.tbm,
    g: nb.addons.dutyRoster,
  });
}

/** 저장용 페이로드 (RPC p_flags) */
export function toFlagsPayload(f: NormalizedFeatureFlags): CompanyFeatureFlags {
  return {
    hiddenMenus: [...f.hiddenMenus],
    customAddonEnabled: !!f.customAddonEnabled,
    customMenus: f.customMenus.map((m) => ({ id: m.id, label: m.label })),
    addons: { attendance: f.addons.attendance === true, expense: f.addons.expense === true, tbm: f.addons.tbm === true, dutyRoster: f.addons.dutyRoster === true },
  };
}
