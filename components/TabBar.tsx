// components/TabBar.tsx
"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { C, Icon } from "@/lib/theme";
import { useBackClose } from "@/lib/useBackClose";
import { supabase } from "@/lib/supabase";
import AdminAlerts from "@/components/AdminAlerts";
import FaultAlerts from "@/components/FaultAlerts";
import ExamAlerts from "@/components/ExamAlerts";
import AnnouncementBar from "@/components/AnnouncementBar";
import { fetchUserProfile } from "@/lib/account";
import AdminPendingWidget, { useAdminPending } from "@/components/admin/AdminPendingWidget";
import { filterTabsByFlags, normalizeFeatureFlags, type NormalizedFeatureFlags } from "@/lib/featureFlags";

// ─────────────────────────────────────────────
// 메뉴 정의 (팀원 하단바 / 관리자 사이드바 공용)
// ─────────────────────────────────────────────
// 아이콘 (lib/theme 에 없는 것만 여기서 정의) — TABS 보다 먼저 선언해야 함
type IconFn = (s: number) => React.ReactNode;
const svg = (d: React.ReactNode): IconFn => (s: number) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
const AIcon = {
  calendar: svg(<><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>),
  users: svg(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14.5c2.3 0 4 1.5 4.5 4" /></>),
  search: svg(<><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></>),
  userPlus: svg(<><circle cx="10" cy="8" r="3.5" /><path d="M3.5 20c.8-3.5 3.4-5.5 6.5-5.5 1.6 0 3 .5 4.1 1.4" /><path d="M19 14v6M16 17h6" /></>),
  clock: svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.2V12l3.2 2" /></>),
  receipt: svg(<><path d="M6 3.5h12v17l-2.4-1.6-2.4 1.6-2.4-1.6L8.4 20.5 6 18.9z" /><path d="M9 8.2h6M9 11.8h6M9 15.2h3.6" /></>),
  shield: svg(<><path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7z" /><path d="M9 12l2 2 4-4" /></>),
};

const DocsIcon = (s: number) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M3.5 9h17M8 4.5v-2M16 4.5v-2" />
    <rect x="6.5" y="12" width="5" height="4.5" rx="1" />
    <path d="M14 12.5h3.5M14 15.5h3.5" />
  </svg>
);

type Tab = { key: string; path: string; icon: IconFn; label: string };

const TABS: Tab[] = [
  { key: "home",       path: "/work",       icon: Icon.home,      label: "홈" },
  { key: "sites",      path: "/team-sites", icon: Icon.building,  label: "팀별현장" },
  { key: "fault",      path: "/fault",      icon: Icon.wrench,    label: "고장접수" },
  { key: "inspection", path: "/inspection", icon: Icon.tool,      label: "점검·일정" },
  { key: "inspect",    path: "/inspect",    icon: Icon.clipboard, label: "검사·일정" },
  { key: "material",   path: "/material",   icon: Icon.box,       label: "자재신청" },
  { key: "errorsearch", path: "/error-search", icon: AIcon.search, label: "에러검색" },
  { key: "manual",     path: "/manual",     icon: Icon.zap,       label: "매뉴얼" },
  { key: "quote",      path: "/quote",      icon: Icon.fileText,  label: "견적서" },
  { key: "docs", path: "/docs", icon: DocsIcon, label: "각종서류" },
  { key: "myleave",    path: "/my-leave",   icon: AIcon.calendar, label: "휴가신청" },
];

// 관리자 전용 메뉴 (하단바에는 안 나옴)
// ※ path 는 프로젝트의 app 폴더 기준 — 다르면 여기만 고치면 됩니다.
const ADMIN_ONLY: Tab[] = [
  { key: "members", path: "/members", icon: AIcon.users,    label: "팀원 관리" },
  { key: "leave",   path: "/leave",   icon: AIcon.calendar, label: "연차/휴가" },
  { key: "team",    path: "/team",    icon: AIcon.userPlus, label: "팀원 초대" },
  { key: "settings", path: "/settings", icon: Icon.settings, label: "설정" },
];

// 관리자는 '홈'을 누르면 운영 대시보드로 이동
const ADMIN_PATH_OVERRIDE: Record<string, string> = {
  home: "/dashboard",   // 관리자 홈
};

// ─────────────────────────────────────────────
// 전용 메뉴 애드온 · 출퇴근 관리 (companies.feature_flags.addons.attendance === true 일 때만 노출)
//   · 기본값 없음 / false(OFF) → 기존 회사는 메뉴 변화 0
//   · 팀원: /attendance (내 출퇴근) · 관리자: /attendance/admin (출퇴근 현황)
// ─────────────────────────────────────────────
const ATTENDANCE_ADDON_TABS: { member: Tab; admin: Tab } = {
  member: { key: "attendance", path: "/attendance", icon: AIcon.clock, label: "출퇴근" },
  admin: { key: "attendance", path: "/attendance/admin", icon: AIcon.clock, label: "출퇴근 관리" },
};

// ─────────────────────────────────────────────
// 전용 메뉴 애드온 · 현장 경비·영수증 (companies.feature_flags.addons.expense === true 일 때만 노출)
//   · 기본값 없음 / false(OFF) → 기존 회사는 메뉴 변화 0
//   · 팀원: /expense (내 경비 청구) · 관리자: /expense/admin (경비 승인·정산)
// ─────────────────────────────────────────────
const EXPENSE_ADDON_TABS: { member: Tab; admin: Tab } = {
  member: { key: "expense", path: "/expense", icon: AIcon.receipt, label: "경비청구" },
  admin: { key: "expense", path: "/expense/admin", icon: AIcon.receipt, label: "경비·영수증" },
};

// ─────────────────────────────────────────────
// 전용 메뉴 애드온 · 안전교육 TBM 일지 + 서명 (companies.feature_flags.addons.tbm === true 일 때만 노출)
//   · 기본값 없음 / false(OFF) → 기존 회사는 메뉴 변화 0
//   · 팀원: /tbm (TBM 일지 작성·서명) · 관리자: /tbm/admin (TBM 일지 보관·점검)
// ─────────────────────────────────────────────
const TBM_ADDON_TABS: { member: Tab; admin: Tab } = {
  member: { key: "tbm", path: "/tbm", icon: AIcon.shield, label: "TBM 일지" },
  admin: { key: "tbm", path: "/tbm/admin", icon: AIcon.shield, label: "TBM 일지" },
};

// ─────────────────────────────────────────────
// 전용 메뉴 애드온 · 근무표 · 숙직표 (companies.feature_flags.addons.dutyRoster === true 일 때만 노출)
//   · 기본값 없음 / false(OFF) → 기존 회사는 메뉴 변화 0
//   · 팀원: /duty (오늘·내일 당직·숙직자 · 내 근무 · 교대 요청) · 관리자: /duty/admin (근무표 관리)
// ─────────────────────────────────────────────
const DUTY_ADDON_TABS: { member: Tab; admin: Tab } = {
  member: { key: "duty", path: "/duty", icon: AIcon.calendar, label: "근무표" },
  admin: { key: "duty", path: "/duty/admin", icon: AIcon.calendar, label: "근무표·숙직표" },
};

// ─────────────────────────────────────────────
// 개인 계정 메뉴 (1인 작업공간 — 휴가·팀원·관리자 대시보드 없음)
//   회사 메뉴(TABS)에서 휴가신청을 빼고, 라벨 3개를 개인용으로 바꾸고, 설정을 더한다.
// ─────────────────────────────────────────────
const PERSONAL_LABEL_OVERRIDE: Record<string, string> = {
  sites: "내 현장",
  fault: "고장기록",
  material: "자재기록",
};
const PERSONAL_TAB_KEYS = ["home", "sites", "fault", "inspection", "inspect", "material", "errorsearch", "manual", "quote", "docs"];
const PERSONAL_TABS: Tab[] = [
  ...PERSONAL_TAB_KEYS.map((k) => {
    const t = TABS.find((x) => x.key === k)!;
    return PERSONAL_LABEL_OVERRIDE[k] ? { ...t, label: PERSONAL_LABEL_OVERRIDE[k] } : t;
  }),
  { key: "settings", path: "/settings", icon: Icon.settings, label: "설정" },
];

export type AccountMode = "personal" | "company_admin" | "company_member";

// 관리자 사이드바 그룹 구성 (key만 나열 — 순서/묶음 자유롭게 수정)
const SIDE_GROUPS: { title: string; keys: string[] }[] = [
  { title: "운영",      keys: ["home", "inspection", "inspect", "fault", "errorsearch"] },
  { title: "현장 관리", keys: ["sites", "quote", "material", "docs"] },
  { title: "팀 관리",   keys: ["members", "leave", "team"] },
  { title: "자료",      keys: ["manual", "settings"] },
];

const SIDE_W = 232;      // 펼친 폭
const SIDE_W_MINI = 72;  // 접은 폭
const DESKTOP_MIN = 768; // 이 폭 이상 + 관리자일 때만 사이드바

// ─────────────────────────────────────────────
// 계정 모드 판별: personal | company_admin | company_member
// (페이지 이동마다 재조회하지 않도록 로그인 사용자 id 와 함께 캐시)
// ─────────────────────────────────────────────
// ※ 캐시는 "로그인한 사용자 id" 와 함께 저장 → 같은 브라우저에서 계정을 바꿔도
//    이전 판정이 남지 않음. account_type 컬럼이 아직 DB에 없어도 fetchUserProfile 이 재시도한다.
// 2027-01-01(65단계): 구버전 캐시(v1)에 cid 없이 저장된 회사 계정이 남아 있으면
//   useCompanyFlags 가 companyId=null 로 건너뛰어 애드온 메뉴가 사라지던 버그 → 키를 v2 로 올리고
//   회사 계정은 cid 가 실제로 있을 때만 캐시를 신뢰한다(없으면 자동 재조회).
const CACHE_KEY = "lf_account_mode_v2";
const LEGACY_CACHE_KEYS = ["lf_account_mode_v1", "lf_is_admin", "lf_admin_v2"];
type AccountCache = { uid: string; mode: AccountMode; cid?: string | null };
type AccountInfo = { mode: AccountMode; companyId: string | null };
let modeCache: AccountCache | null = null;

function cacheValid(c: AccountCache | null, uid: string): c is AccountCache {
  if (!c || c.uid !== uid) return false;
  return c.mode === "personal" || !!c.cid;
}

function readCache(): AccountCache | null {
  if (modeCache) return modeCache;
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeCache(v: AccountCache | null) {
  modeCache = v;
  if (typeof window === "undefined") return;
  if (v) sessionStorage.setItem(CACHE_KEY, JSON.stringify(v));
  else sessionStorage.removeItem(CACHE_KEY);
}

function useAccountInfo(): AccountInfo | null {
  // 첫 렌더는 무조건 "판별 전(null)" → 팀원 화면에 사이드바가 깜빡 보이는 일 없음
  const [info, setInfo] = useState<AccountInfo | null>(null);

  useEffect(() => {
    let alive = true;
    for (const k of LEGACY_CACHE_KEYS) sessionStorage.removeItem(k); // 이전 버전 캐시 정리

    const resolve = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { writeCache(null); if (alive) setInfo({ mode: "company_member", companyId: null }); return; }
      const uid = session.user.id;

      const c = readCache();
      if (cacheValid(c, uid)) { if (alive) setInfo({ mode: c.mode, companyId: c.cid ?? null }); return; }

      const { data, accountType } = await fetchUserProfile(uid, "role, super_admin, company_id");
      const m: AccountMode =
        accountType === "personal"
          ? "personal"
          : data && (data.role === "admin" || data.super_admin === true)
            ? "company_admin"
            : "company_member";
      const cid: string | null = data?.company_id ?? null;
      writeCache({ uid, mode: m, cid });
      if (alive) setInfo({ mode: m, companyId: cid });
    };
    resolve();

    // 로그아웃 / 다른 계정 로그인 시 다시 판별
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") { writeCache(null); if (alive) setInfo({ mode: "company_member", companyId: null }); return; }
      const c = readCache();
      if (session && !cacheValid(c, session.user.id)) { writeCache(null); resolve(); }
    });
    return () => { alive = false; subscription.unsubscribe(); };
  }, []);

  return info;
}

// 회사별 전용 메뉴·기능 스위치(companies.feature_flags) — 회사 사용자 메뉴 필터
//  · null · 빈 값 · 컬럼/행 없음 → 기본값(숨김 0) → 기존과 100% 똑같이 모든 메뉴가 보인다
//  · 2027-01-01(64단계): 휴대폰에서 애드온 메뉴가 사라져 보이던 문제 대비 —
//    ① 성공한 값을 회사별로 localStorage 에 캐시(다음 진입·오프라인에서도 즉시 표시)
//    ② 일시적 실패는 짧은 백오프로 최대 3회 재시도
//    ③ 탭으로 돌아오거나(visibilitychange·focus) 네트워크가 복구되면(online) 다시 조회
//    (flags 조회는 한 번뿐이고 실패·지연 시 재로그인/새로고침 전까지 애드온 메뉴가 빠지던 문제)
const FLAGS_CACHE_PREFIX = "lf_company_flags_v2:";

function readFlagsCache(companyId: string): NormalizedFeatureFlags | null {
  try {
    const raw = localStorage.getItem(FLAGS_CACHE_PREFIX + companyId);
    if (!raw) return null;
    return normalizeFeatureFlags(JSON.parse(raw));
  } catch { return null; }
}
function writeFlagsCache(companyId: string, f: NormalizedFeatureFlags) {
  try { localStorage.setItem(FLAGS_CACHE_PREFIX + companyId, JSON.stringify(f)); } catch { /* 저장 불가(사생활 모드 등) — 무시 */ }
}

function useCompanyFlags(companyId: string | null | undefined): NormalizedFeatureFlags | null {
  const [flags, setFlags] = useState<NormalizedFeatureFlags | null>(null);
  const lastAt = useRef(0);
  useEffect(() => {
    if (!companyId) { setFlags(null); return; }
    let alive = true;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cached = readFlagsCache(companyId);
    setFlags(cached); // 캐시가 있으면 먼저 그려 애드온 메뉴 깜빡임·누락을 막는다

    const load = async () => {
      attempt += 1;
      lastAt.current = Date.now();
      try {
        const { data: co, error } = await supabase.from("companies").select("feature_flags").eq("id", companyId).maybeSingle();
        if (!alive) return;
        if (error) throw error;
        if (!co) { if (!cached) setFlags(null); return; } // 회사 행 없음(__system__ 등) → 기본값 유지
        const next = normalizeFeatureFlags((co as { feature_flags?: unknown }).feature_flags);
        writeFlagsCache(companyId, next);
        attempt = 0;
        setFlags(next);
      } catch {
        if (!alive) return;
        if (attempt < 3) timer = setTimeout(load, attempt === 1 ? 900 : 2500);
      }
    };
    load();

    // 탭 복귀·포커스·온라인 복구 시 다시 확인 (짧은 간격의 중복 호출은 묶는다)
    const refresh = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - lastAt.current < 4000) return;
      attempt = 0;
      load();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [companyId]);
  return flags;
}

function useIsDesktop() {
  const [desk, setDesk] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${DESKTOP_MIN}px)`);
    const on = () => setDesk(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desk;
}

// ─────────────────────────────────────────────
// 진입점: 관리자(PC) → 사이드바 / 그 외 → 기존 하단바
// 각 페이지의 <TabBar active="..." /> 는 그대로 두면 됩니다.
// ─────────────────────────────────────────────
export default function TabBar({ active }: { active: string }) {
  const info = useAccountInfo();
  const isDesktop = useIsDesktop();
  const flags = useCompanyFlags(info?.companyId);

  if (!info) return null; // 첫 판별 전 깜빡임 방지
  const mode = info.mode;
  // 개인(1인 작업공간): 항상 하단바(개인 메뉴 11개) · 승인 알림(AdminAlerts)·팀 고장 알림 없음
  if (mode === "personal") return <><AnnouncementBar /><BottomTabBar active={active} mode={mode} flags={flags} /></>;
  const isAdmin = mode === "company_admin";
  // 관리자는 어느 화면에 있든 자재·견적·휴가 신청 알림을 받음
  // 고장 알림(FaultAlerts)은 팀원·관리자 모두, 신청 알림(AdminAlerts)은 관리자만
  if (isAdmin && isDesktop) return <><AnnouncementBar /><AdminSidebar active={active} flags={flags} /><AdminAlerts /><FaultAlerts /><ExamAlerts /><AdminPendingWidget /></>;
  return <><AnnouncementBar /><BottomTabBar active={active} mode={mode} flags={flags} />{isAdmin && <AdminAlerts />}<FaultAlerts /><ExamAlerts />{isAdmin && <AdminPendingWidget />}</>;
}

// ─────────────────────────────────────────────
// 관리자 왼쪽 고정 사이드바
// ─────────────────────────────────────────────
function AdminSidebar({ active, flags }: { active: string; flags: NormalizedFeatureFlags | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const [mini, setMini] = useState(false);

  // 현재 보고 있는 탭을 다시 누르면 페이지를 그대로 둔 채 '탭 초기화' 이벤트를 보낸다
  // (예: /inspect 현장 화면에서 검사 탭 재클릭 → 검사 목록으로 복귀)
  const goTab = (path: string) => {
    if (path === pathname) {
      window.dispatchEvent(new CustomEvent('lf-tab-reset', { detail: { path } }));
      return;
    }
    router.push(path);
  };
  const [userName, setUserName] = useState("");
  const [isSuper, setIsSuper] = useState(false);
  const pending = useAdminPending();

  // 승인 대기 배지 — 견적 · 자재 · 연차/휴가 (고장·검사는 제외)
  //  · 73단계: 애드온 4종(경비·근무표·TBM·출퇴근) — 스위치 OFF 회사는 pending 배열이 항상 비어 0 이다
  const badgeOf: Record<string, number> = {
    quote: pending.quote.length,
    material: pending.material.length,
    leave: pending.leave.length,
    expense: pending.expense.length,
    duty: pending.duty.length,
    tbm: pending.tbm.length,
    attendance: pending.attendance.length,
  };

  useEffect(() => {
    setMini(localStorage.getItem("lf_side_mini") === "1");
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const { data } = await supabase.from("users").select("name, super_admin").eq("id", session.user.id).single();
      if (data?.name) setUserName(data.name);
      setIsSuper(data?.super_admin === true);
    })();
  }, []);

  const width = mini ? SIDE_W_MINI : SIDE_W;

  // 본문을 사이드바 폭만큼 밀기 (언마운트 시 원복)
  useEffect(() => {
    const prevPL = document.body.style.paddingLeft;
    document.body.style.paddingLeft = `${width}px`;
    document.body.style.transition = "padding-left .2s ease";
    return () => { document.body.style.paddingLeft = prevPL; };
  }, [width]);

  const toggle = () => {
    const v = !mini;
    setMini(v);
    localStorage.setItem("lf_side_mini", v ? "1" : "0");
  };

  const logout = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  // 회사별 스위치(feature_flags.hiddenMenus)에 포함된 메뉴만 숨긴다 — null/미설정이면 원본 그대로
  //  · 설정(settings)·홈(home)은 스위치 대상이 아니므로 항상 남는다
  const byKey = Object.fromEntries(
    filterTabsByFlags([...TABS, ...ADMIN_ONLY], flags).map((t) => [t.key, { ...t, path: ADMIN_PATH_OVERRIDE[t.key] || t.path }])
  );
  // 전용 메뉴 애드온(관리자 사이드바) — 스위치가 ON 인 것만, TBM 일지 → 경비·영수증 → 출퇴근 순. OFF 면 빈 배열(기존과 동일)
  const addonSideItems: Tab[] = [
    ...(flags?.addons?.dutyRoster === true ? [DUTY_ADDON_TABS.admin] : []),
    ...(flags?.addons?.tbm === true ? [TBM_ADDON_TABS.admin] : []),
    ...(flags?.addons?.expense === true ? [EXPENSE_ADDON_TABS.admin] : []),
    ...(flags?.addons?.attendance === true ? [ATTENDANCE_ADDON_TABS.admin] : []),
  ];

  return (
    <aside className={`lf-as${mini ? " is-mini" : ""}`} style={{ width }}>
      {/* 로고 */}
      <div className="lf-as-logo" onClick={() => router.push(ADMIN_PATH_OVERRIDE.home)}>
        <img src="/lf-logo.png" alt="" width={34} height={34} className="lf-as-logot" aria-hidden="true" draggable={false} />
        {!mini && (
          <>
            <span className="lf-as-logon">LiftField</span>
            <span className="lf-as-logop">관리자</span>
          </>
        )}
      </div>

      {/* 접기 버튼 */}
      <button
        type="button"
        className="lf-as-toggle"
        onClick={toggle}
        title={mini ? "사이드바 펼치기" : "사이드바 접기"}
        aria-label={mini ? "사이드바 펼치기" : "사이드바 접기"}
      >
        {mini ? "›" : "‹"}
      </button>

      {/* 메뉴 */}
      <nav className="lf-as-nav">
        {SIDE_GROUPS.map((g) => (
          <div key={g.title} className="lf-as-grp">
            {!mini && <div className="lf-as-gtitle">{g.title}</div>}
            {g.keys.map((k) => {
              const t = byKey[k];
              if (!t) return null;
              const on = t.key === active;
              const cnt = badgeOf[t.key] || 0;
              return (
                <div
                  key={t.key}
                  title={cnt > 0 ? `${t.label} (${cnt})` : t.label}
                  onClick={() => goTab(t.path)}
                  className={`lf-as-item${on ? " on" : ""}${mini ? " is-mini" : ""}`}
                >
                  {t.icon(19)}
                  {!mini && <span className="lf-as-lab">{t.label}</span>}
                  {cnt > 0 && (mini
                    ? <span className="lf-as-dot" aria-hidden="true" />
                    : <span className={`lf-as-cnt${t.key === "quote" ? " hot" : ""}`}>{cnt}</span>)}
                </div>
              );
            })}
          </div>
        ))}
        {/* 전용 메뉴 애드온 — 회사 스위치(addons.dutyRoster · addons.tbm · addons.expense · addons.attendance)가 ON 일 때만 (각각 독립) */}
        {addonSideItems.length > 0 && (
          <div className="lf-as-grp is-addon">
            {!mini && <div className="lf-as-gtitle is-addon">애드온</div>}
            {addonSideItems.map((t) => {
              const on = active === t.key;
              const cnt = badgeOf[t.key] || 0;
              return (
                <div
                  key={t.key}
                  title={cnt > 0 ? `${t.label} (${cnt})` : t.label}
                  onClick={() => goTab(t.path)}
                  className={`lf-as-item${on ? " on" : ""}${mini ? " is-mini" : ""}`}
                  data-key={t.key}
                  data-badge={cnt}
                >
                  {t.icon(19)}
                  {!mini && <span className="lf-as-lab">{t.label}</span>}
                  {!mini && cnt === 0 && <span className="lf-as-addon-tag">ADD-ON</span>}
                  {cnt > 0 && (mini
                    ? <span className="lf-as-dot" aria-hidden="true" />
                    : <span className="lf-as-cnt">{cnt}</span>)}
                </div>
              );
            })}
          </div>
        )}
        {/* 개발자(슈퍼어드민) 전용 */}
        {isSuper && (
          <div className="lf-as-grp" style={{ marginTop: 8 }}>
            {!mini && <div className="lf-as-gtitle is-dev">개발자</div>}
            <div
              title="개발자 관리"
              onClick={() => router.push("/admin")}
              className={`lf-as-item is-dev${active === "admin" ? " on" : ""}${mini ? " is-mini" : ""}`}
            >
              <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7l8-4z" /><path d="M9 12l2 2 4-4" />
              </svg>
              {!mini && <span className="lf-as-lab">개발자 관리</span>}
            </div>
          </div>
        )}
      </nav>

      {/* 사용자 */}
      <div className="lf-as-user">
        <span className="lf-as-av">{userName ? userName[0] : "관"}</span>
        {!mini && (
          <>
            <div className="lf-as-uinfo">
              <div className="lf-as-un">{userName || "관리자"}</div>
              <div className="lf-as-ur">관리자</div>
            </div>
            <button type="button" className="lf-as-out" onClick={logout}>로그아웃</button>
          </>
        )}
      </div>
    </aside>
  );
}

// ─────────────────────────────────────────────
// 팀원·개인·모바일 관리자 하단 메뉴 — A+D 합체 플로팅 알약 바 (전 폭 AD-1 통일)
//   · 모든 폭(344 · 390 · 728 · 태블릿 · PC): AD-1 — 5자리 플로팅 알약(가운데 정렬, 최대 440px)
//       [홈] [현장] (🔴고장접수) [점검] [전체] · 가운데 52px 고장접수 원형이 알약 위로 15~16px 솟음
//       알약 바(핸들 포함) 위로 36px+ 스와이프 또는 [전체] 탭 → 3그룹 전체메뉴 시트
//       시트 상단 핸들에서 아래로 48px+ 스와이프 / Esc / 딤 클릭 → 닫힘
//   · 넓은 화면에서도 11개 한 줄(AD-와이드) 분기는 쓰지 않는다 — 정신없다는 실사용 피드백
//   · PC 관리자(≥768px)는 AdminSidebar 그대로 (위쪽 분기 유지)
// ─────────────────────────────────────────────
const AD_SWIPE_OPEN = 36;  // 알약 바에서 위로 스와이프 → 시트 열기
const AD_SWIPE_CLOSE = 48; // 시트 핸들에서 아래로 스와이프 → 시트 닫기

// 같은 맥락끼리 3그룹 (전체메뉴 시트)
//   현장 업무: 홈 · 팀별현장 · 고장접수 · 점검 · 검사
//   자재·기술: 자재 · 에러검색 · 매뉴얼
//   서류·휴가: 견적서 · 각종서류 · (휴가신청 | 연차/휴가 | 설정)
const AD_GROUPS: { id: string; name: string; keys: string[] }[] = [
  { id: "field", name: "현장 업무", keys: ["home", "sites", "fault", "inspection", "inspect"] },
  { id: "tech",  name: "자재·기술", keys: ["material", "errorsearch", "manual"] },
  { id: "docs",  name: "서류·휴가", keys: ["quote", "docs", "myleave", "leave", "settings"] },
];

// 좁은 폰 알약 바 4자리 (+ 가운데 고장접수 + 전체)
const AD_BAR_KEYS = ["home", "sites", "fault", "inspection"];

const AdXIcon = (s: number) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
const AdGrid4Icon = (s: number) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
  </svg>
);
const AdChevIcon = (dir: "up" | "down", s: number) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir === "up" ? "M5 15l7-7 7 7" : "M5 9l7 7 7-7"} />
  </svg>
);

// 하단바 메뉴 결정 — 개인 / 회사 관리자(모바일) / 회사 팀원
//   관리자 모바일: 휴가신청 → 연차/휴가, 홈 → /dashboard
//   개인 계정: 내 현장 · 고장기록 · 자재기록 + 설정 포함 11개
function tabsFor(mode: AccountMode): Tab[] {
  if (mode === "personal") return PERSONAL_TABS;
  if (mode !== "company_admin") return TABS;
  return [
    ...TABS.map((t) =>
      t.key === "myleave" ? { ...t, key: "leave", path: "/leave", label: "연차/휴가" } :
      t.key === "home" ? { ...t, path: ADMIN_PATH_OVERRIDE.home || t.path } : t
    ),
    // 관리자 모바일 전체메뉴에서도 /settings 로 갈 수 있게 (검사일정 알림 ON/OFF 등)
    { key: "settings", path: "/settings", icon: Icon.settings, label: "설정" },
  ];
}

// 현재 계정의 메뉴를 3그룹으로 묶는다 (없는 메뉴는 자동 제외, 모든 메뉴가 정확히 한 그룹에 들어감)
function adGroupsFor(tabs: Tab[]): { id: string; name: string; items: Tab[] }[] {
  const byKey = new Map(tabs.map((t) => [t.key, t]));
  const groups = AD_GROUPS
    .map((g) => ({ id: g.id, name: g.name, items: g.keys.map((k) => byKey.get(k)).filter(Boolean) as Tab[] }))
    .filter((g) => g.items.length > 0);
  // 전용 메뉴 애드온(TBM 일지 · 경비·영수증 · 출퇴근) — 켜진 회사만 맨 앞 '애드온' 그룹에 붙는다(TBM → 경비 → 출퇴근 순)
  const addonItems = [byKey.get("duty"), byKey.get("tbm"), byKey.get("expense"), byKey.get("attendance")].filter(Boolean) as Tab[];
  if (addonItems.length > 0) groups.unshift({ id: "addon", name: "애드온", items: addonItems });
  return groups;
}

function BottomTabBar({ active, mode, flags }: { active: string; mode: AccountMode; flags: NormalizedFeatureFlags | null }) {
  // 회사별 스위치(feature_flags.hiddenMenus)에 포함된 메뉴만 숨긴다 — null/미설정이면 원본 그대로
  const baseTabs = filterTabsByFlags(tabsFor(mode), flags);
  // 전용 메뉴 애드온(TBM 일지 · 경비·영수증 · 출퇴근) — 스위치가 true 일 때만 전체메뉴 맨 앞에 추가(개인 계정 제외)
  //  · 셋 다 OFF 면 baseTabs 배열을 그대로 넘긴다(기존 화면 변화 0)
  const addonTabs: Tab[] = mode === "personal" ? [] : [
    ...(flags?.addons?.dutyRoster === true ? [mode === "company_admin" ? DUTY_ADDON_TABS.admin : DUTY_ADDON_TABS.member] : []),
    ...(flags?.addons?.tbm === true ? [mode === "company_admin" ? TBM_ADDON_TABS.admin : TBM_ADDON_TABS.member] : []),
    ...(flags?.addons?.expense === true ? [mode === "company_admin" ? EXPENSE_ADDON_TABS.admin : EXPENSE_ADDON_TABS.member] : []),
    ...(flags?.addons?.attendance === true ? [mode === "company_admin" ? ATTENDANCE_ADDON_TABS.admin : ATTENDANCE_ADDON_TABS.member] : []),
  ];
  const tabs = addonTabs.length > 0 ? [...addonTabs, ...baseTabs] : baseTabs;
  // 폭과 무관하게 항상 AD-1(5자리 플로팅 알약 + 전체메뉴 시트) — 가운데 정렬은 globals.css(.lf-adwrap)
  return <AdCompactBar active={active} tabs={tabs} mode={mode} />;
}

// ─────────────────────────────────────────────
// AD-1 (전 폭 공통) — 플로팅 알약 5자리 + 솟은 고장접수 + 위로 스와이프 전체메뉴 시트
// ─────────────────────────────────────────────
function AdCompactBar({ active, tabs, mode }: { active: string; tabs: Tab[]; mode: AccountMode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // 모바일 뒤로가기: 전체메뉴 시트가 열려 있으면 시트만 닫는다(페이지 유지)
  const back = useBackClose(open, () => setOpen(false));
  const byKey = new Map(tabs.map((t) => [t.key, t]));
  const groups = adGroupsFor(tabs);

  // 알약에 직접 없는 메뉴(시트 안)를 보고 있으면 [전체]를 은은하게 활성 표시
  const directKeys = [...AD_BAR_KEYS, "more"];
  const activeInSheet = !directKeys.includes(active) && byKey.has(active);
  const moreOn = open || activeInSheet;

  const barSwipe = useRef<{ x: number; y: number } | null>(null);
  const sheetSwipeY = useRef<number | null>(null);
  // 스와이프로 시트를 연 뒤 손가락을 떼면 버튼 클릭이 따라오지 않도록 한 번 무시
  const suppressClick = useRef(false);

  // Esc 로 시트 닫기
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // 시트가 열린 채 다른 페이지로 이동할 때: 더미 엔트리를 되돌리면 이동이 취소되므로
  // leave() 로 레이어만 해제한 뒤 router.replace → [이전 페이지, 목적지] 스택(죽은 뒤로가기 0)
  const go = (path: string) => {
    // 현재 보고 있는 탭을 다시 누르면: 시트만 닫고 '탭 초기화' 이벤트를 보낸다
    // (예: /inspect 현장 화면에서 검사 타일 재클릭 → 검사 목록으로 복귀)
    if (path === pathname) {
      if (open) setOpen(false);
      window.dispatchEvent(new CustomEvent('lf-tab-reset', { detail: { path } }));
      return;
    }
    if (!open) { router.push(path); return; }
    back.leave();
    setOpen(false);
    router.replace(path);
  };
  // 스와이프 직후 따라오는 클릭 무시 (일반 탭은 그대로 동작)
  const tap = (fn: () => void) => () => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    fn();
  };

  // 좁은 폰 알약 라벨: 회사 계정은 디자인대로 짧게(현장), 개인 계정은 계정 용어 그대로(내 현장·고장기록)
  const barLabel: Record<string, string> = {
    home: byKey.get("home")?.label || "홈",
    sites: mode === "personal" ? (byKey.get("sites")?.label || "내 현장") : "현장",
    fault: byKey.get("fault")?.label || "고장접수",
    inspection: byKey.get("inspection")?.label || "점검·일정",
  };

  // 알약 바(핸들 포함)에서 위로 36px+ 스와이프 → 시트 열기
  const onBarTouchStart = (e: React.TouchEvent) => {
    suppressClick.current = false;
    if (open) return;
    const t = e.touches[0];
    barSwipe.current = { x: t.clientX, y: t.clientY };
  };
  const onBarTouchEnd = (e: React.TouchEvent) => {
    const s = barSwipe.current;
    barSwipe.current = null;
    if (!s || open) return;
    const t = e.changedTouches[0];
    const dy = s.y - t.clientY;             // 위로 올린 거리
    const dx = Math.abs(s.x - t.clientX);
    if (Math.hypot(dx, dy) >= 12) {
      // 손가락이 움직인 제스처 — 뒤따르는 click 무시 (클릭이 없으면 잠시 뒤 해제)
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 400);
    }
    if (dy >= AD_SWIPE_OPEN && dy > dx) setOpen(true);
  };

  // 시트 상단 핸들에서 아래로 48px+ 스와이프 → 시트 닫기
  const onSheetTouchStart = (e: React.TouchEvent) => {
    sheetSwipeY.current = e.touches[0].clientY;
  };
  const onSheetTouchEnd = (e: React.TouchEvent) => {
    const y0 = sheetSwipeY.current;
    sheetSwipeY.current = null;
    if (y0 == null) return;
    const dy = e.changedTouches[0].clientY - y0; // 아래로 내린 거리
    if (dy >= AD_SWIPE_CLOSE) setOpen(false);
  };

  const barItem = (key: string) => {
    const t = byKey.get(key);
    if (!t) return null;
    const on = t.key === active;
    if (key === "fault") {
      return (
        <button
          key={key}
          type="button"
          data-key={key}
          title={t.label}
          aria-label={t.label}
          aria-current={on ? "page" : undefined}
          className={`lf-adfault${on ? " lf-on" : ""}`}
          onClick={tap(() => go(t.path))}
        >
          <span className="lf-adcircle">{t.icon(24)}</span>
          <span className="lf-adlab">{barLabel.fault}</span>
        </button>
      );
    }
    return (
      <button
        key={key}
        type="button"
        data-key={key}
        title={t.label}
        aria-label={t.label}
        aria-current={on ? "page" : undefined}
        className={`lf-aditem${on ? " lf-on" : ""}`}
        onClick={tap(() => go(t.path))}
      >
        <span className="lf-adic">{t.icon(21)}</span>
        <span className="lf-adlab">{barLabel[key]}</span>
      </button>
    );
  };

  return (
    <div className="lf-adbar">
      {/* 바 뒤·아래 12px 틈으로 뒤 콘텐츠가 어수선하게 비치지 않게 — 하단 그라데이션 페이드 (클릭 통과) */}
      <div className="lf-adfade" aria-hidden="true" />
      {/* 전체메뉴 시트 */}
      {open && (
        <>
          <div className="lf-addim" onClick={() => setOpen(false)} aria-hidden="true" />
          <div id="lf-ad-sheet" className="lf-adsheet" role="dialog" aria-modal="true" aria-label="전체메뉴">
            <div
              className="lf-adsheet-top"
              onTouchStart={onSheetTouchStart}
              onTouchEnd={onSheetTouchEnd}
              onTouchCancel={() => { sheetSwipeY.current = null; }}
            >
              <div className="lf-adsheet-handle" aria-hidden="true" />
              <div className="lf-adsheet-head">
                <div>
                  <div className="lf-adsheet-title">전체메뉴</div>
                  <div className="lf-adsheet-sub">{tabs.length}개 메뉴 · {groups.length}그룹</div>
                </div>
                <button type="button" className="lf-adsheet-x" aria-label="전체메뉴 닫기" onClick={() => setOpen(false)}>
                  <i>{AdXIcon(14)}</i>
                </button>
              </div>
            </div>
            {groups.map((g) => (
              <div key={g.id} className="lf-adgrp" data-g={g.id}>
                <div className="lf-adghead">
                  <span className="gbar" aria-hidden="true" />
                  <span className="lf-adgname">{g.name}</span>
                  <span className="lf-adgcount">{g.items.length}</span>
                </div>
                <div className="lf-adgrid">
                  {g.items.map((t) => {
                    const on = t.key === active;
                    const fault = t.key === "fault";
                    const addon = t.key === "attendance" || t.key === "expense" || t.key === "tbm" || t.key === "duty";
                    return (
                      <button
                        key={t.key}
                        type="button"
                        data-key={t.key}
                        title={t.label}
                        aria-current={on ? "page" : undefined}
                        className={`lf-adtile${fault ? " lf-tilefault" : ""}${addon ? " lf-tileaddon" : ""}${on ? " lf-on" : ""}`}
                        onClick={() => go(t.path)}
                      >
                        <span className="lf-adbic">{t.icon(17)}</span>
                        <span className="lf-adbl">{t.label}</span>
                        {addon && <span className="lf-att-new" aria-hidden="true">NEW</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* 플로팅 알약 바 + 그랩 핸들·힌트 */}
      <div
        className="lf-adwrap"
        onTouchStart={onBarTouchStart}
        onTouchEnd={onBarTouchEnd}
        onTouchCancel={() => { barSwipe.current = null; }}
      >
        <div className="lf-adhint" aria-hidden="true">
          <span className="lf-adhint-chip">
            {AdChevIcon(open ? "down" : "up", 10)}
            {open ? "아래로 내리면 닫기" : "위로 올리면 전체메뉴"}
          </span>
          <span className="lf-adhandle" />
        </div>
        <nav className="lf-adpill" aria-label="하단 메뉴">
          {barItem("home")}
          {barItem("sites")}
          {barItem("fault")}
          {barItem("inspection")}
          <button
            type="button"
            data-key="more"
            title="전체메뉴"
            aria-label={open ? "전체메뉴 닫기" : "전체메뉴 열기"}
            aria-expanded={open}
            aria-controls="lf-ad-sheet"
            aria-haspopup="dialog"
            className={`lf-aditem${moreOn ? " lf-moreon" : ""}`}
            onClick={tap(() => setOpen((v) => !v))}
          >
            <span className="lf-adic">{open ? AdXIcon(21) : AdGrid4Icon(21)}</span>
            <span className="lf-adlab">{open ? "닫기" : "전체"}</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
