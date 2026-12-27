// components/TabBar.tsx
"use client";

import { Fragment, useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { C, Icon } from "@/lib/theme";
import { supabase } from "@/lib/supabase";
import AdminAlerts from "@/components/AdminAlerts";
import FaultAlerts from "@/components/FaultAlerts";
import AnnouncementBar from "@/components/AnnouncementBar";
import { fetchUserProfile } from "@/lib/account";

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
  { key: "inspection", path: "/inspection", icon: Icon.tool,      label: "점검" },
  { key: "inspect",    path: "/inspect",    icon: Icon.clipboard, label: "검사" },
  { key: "material",   path: "/material",   icon: Icon.box,       label: "자재" },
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
];

// 관리자는 '홈'을 누르면 운영 대시보드로 이동
const ADMIN_PATH_OVERRIDE: Record<string, string> = {
  home: "/dashboard",   // 새 관리자 홈 (예전 화면: /dashboard-old)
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
  { title: "자료",      keys: ["manual"] },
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
const CACHE_KEY = "lf_account_mode_v1";
let modeCache: { uid: string; mode: AccountMode } | null = null;

function readCache(): { uid: string; mode: AccountMode } | null {
  if (modeCache) return modeCache;
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeCache(v: { uid: string; mode: AccountMode } | null) {
  modeCache = v;
  if (typeof window === "undefined") return;
  if (v) sessionStorage.setItem(CACHE_KEY, JSON.stringify(v));
  else sessionStorage.removeItem(CACHE_KEY);
}

function useAccountMode(): AccountMode | null {
  // 첫 렌더는 무조건 "판별 전(null)" → 팀원 화면에 사이드바가 깜빡 보이는 일 없음
  const [mode, setMode] = useState<AccountMode | null>(null);

  useEffect(() => {
    let alive = true;
    sessionStorage.removeItem("lf_is_admin"); // 이전 버전 캐시 정리
    sessionStorage.removeItem("lf_admin_v2");

    const resolve = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { writeCache(null); if (alive) setMode("company_member"); return; }
      const uid = session.user.id;

      const c = readCache();
      if (c && c.uid === uid) { if (alive) setMode(c.mode); return; }

      const { data, accountType } = await fetchUserProfile(uid, "role, super_admin");
      const m: AccountMode =
        accountType === "personal"
          ? "personal"
          : data && (data.role === "admin" || data.super_admin === true)
            ? "company_admin"
            : "company_member";
      writeCache({ uid, mode: m });
      if (alive) setMode(m);
    };
    resolve();

    // 로그아웃 / 다른 계정 로그인 시 다시 판별
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") { writeCache(null); if (alive) setMode("company_member"); return; }
      const c = readCache();
      if (session && (!c || c.uid !== session.user.id)) { writeCache(null); resolve(); }
    });
    return () => { alive = false; subscription.unsubscribe(); };
  }, []);

  return mode;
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
  const mode = useAccountMode();
  const isDesktop = useIsDesktop();

  if (mode === null) return null; // 첫 판별 전 깜빡임 방지
  // 개인(1인 작업공간): 항상 하단바(개인 메뉴 11개) · 승인 알림(AdminAlerts)·팀 고장 알림 없음
  if (mode === "personal") return <><AnnouncementBar /><BottomTabBar active={active} mode={mode} /></>;
  const isAdmin = mode === "company_admin";
  // 관리자는 어느 화면에 있든 자재·견적·휴가 신청 알림을 받음
  // 고장 알림(FaultAlerts)은 팀원·관리자 모두, 신청 알림(AdminAlerts)은 관리자만
  if (isAdmin && isDesktop) return <><AnnouncementBar /><AdminSidebar active={active} /><AdminAlerts /><FaultAlerts /></>;
  return <><AnnouncementBar /><BottomTabBar active={active} mode={mode} />{isAdmin && <AdminAlerts />}<FaultAlerts /></>;
}

// ─────────────────────────────────────────────
// 관리자 왼쪽 고정 사이드바
// ─────────────────────────────────────────────
function AdminSidebar({ active }: { active: string }) {
  const router = useRouter();
  const [mini, setMini] = useState(false);
  const [userName, setUserName] = useState("");
  const [isSuper, setIsSuper] = useState(false);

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

  const byKey = Object.fromEntries(
    [...TABS, ...ADMIN_ONLY].map((t) => [t.key, { ...t, path: ADMIN_PATH_OVERRIDE[t.key] || t.path }])
  );

  return (
    <aside
      style={{
        position: "fixed", top: "var(--lf-ann-h, 0px)", left: 0, bottom: 0, width,
        background: "#fff", borderRight: `1px solid ${C.line}`,
        display: "flex", flexDirection: "column", zIndex: 35,
        transition: "width .2s ease",
      }}
    >
      {/* 로고 */}
      <div
        style={{
          height: 64, display: "flex", alignItems: "center", gap: 10,
          padding: mini ? 0 : "0 18px", justifyContent: mini ? "center" : "flex-start",
          borderBottom: `1px solid ${C.line}`, cursor: "pointer", flexShrink: 0,
        }}
        onClick={() => router.push(ADMIN_PATH_OVERRIDE.home)}
      >
        <div
          style={{
            width: 30, height: 30, borderRadius: 9, background: C.primary, color: "#fff",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontWeight: 800, fontSize: 13, flexShrink: 0,
          }}
        >
          LF
        </div>
        {!mini && (
          <>
            <span style={{ fontSize: 16, fontWeight: 800, color: C.ink }}>LiftField</span>
            <span
              style={{
                fontSize: 11, fontWeight: 700, color: C.primary,
                background: `${C.primary}14`, padding: "2px 6px", borderRadius: 5,
              }}
            >
              관리자
            </span>
          </>
        )}
      </div>

      {/* 접기 버튼 */}
      <button
        onClick={toggle}
        title={mini ? "사이드바 펼치기" : "사이드바 접기"}
        style={{
          position: "absolute", top: 20, right: -12, width: 24, height: 24, borderRadius: "50%",
          background: "#fff", border: `1px solid ${C.line}`, color: C.inkDim,
          display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
          fontSize: 12, fontWeight: 800, lineHeight: 1,
        }}
      >
        {mini ? "›" : "‹"}
      </button>

      {/* 메뉴 */}
      <nav style={{ flex: 1, overflowY: "auto", padding: "12px 12px" }}>
        {SIDE_GROUPS.map((g) => (
          <div key={g.title} style={{ marginBottom: 8 }}>
            {!mini && (
              <div style={{ fontSize: 11, fontWeight: 700, color: C.inkFaint, padding: "10px 10px 6px" }}>
                {g.title}
              </div>
            )}
            {g.keys.map((k) => {
              const t = byKey[k];
              if (!t) return null;
              const on = t.key === active;
              return (
                <div
                  key={t.key}
                  title={t.label}
                  onClick={() => router.push(t.path)}
                  style={{
                    display: "flex", alignItems: "center", gap: 11, height: 42,
                    padding: mini ? 0 : "0 12px", justifyContent: mini ? "center" : "flex-start",
                    borderRadius: 10, cursor: "pointer", marginBottom: 2,
                    background: on ? `${C.primary}14` : "transparent",
                    color: on ? C.primary : C.inkDim,
                    fontWeight: on ? 700 : 600, fontSize: 14,
                    transition: "background .15s",
                  }}
                  onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = C.bg; }}
                  onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = "transparent"; }}
                >
                  {t.icon(19)}
                  {!mini && <span style={{ whiteSpace: "nowrap" }}>{t.label}</span>}
                </div>
              );
            })}
          </div>
        ))}
        {/* 개발자(슈퍼어드민) 전용 */}
        {isSuper && (
          <div style={{ marginTop: 8 }}>
            {!mini && (
              <div style={{ fontSize: 11, fontWeight: 700, color: "#dc2626", padding: "10px 10px 6px" }}>개발자</div>
            )}
            <div
              title="개발자 관리"
              onClick={() => router.push("/admin")}
              style={{
                display: "flex", alignItems: "center", gap: 11, height: 42,
                padding: mini ? 0 : "0 12px", justifyContent: mini ? "center" : "flex-start",
                borderRadius: 10, cursor: "pointer",
                background: active === "admin" ? "#fee2e2" : "transparent",
                color: active === "admin" ? "#dc2626" : C.inkDim, fontWeight: 700, fontSize: 14,
              }}
            >
              <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7l8-4z" /><path d="M9 12l2 2 4-4" />
              </svg>
              {!mini && <span style={{ whiteSpace: "nowrap" }}>개발자 관리</span>}
            </div>
          </div>
        )}
      </nav>

      {/* 사용자 */}
      <div
        style={{
          borderTop: `1px solid ${C.line}`, padding: mini ? "14px 0" : "14px 16px",
          display: "flex", alignItems: "center", gap: 10,
          justifyContent: mini ? "center" : "flex-start", flexShrink: 0,
        }}
      >
        <div
          style={{
            width: 34, height: 34, borderRadius: "50%", background: C.bg, color: C.inkSoft,
            display: "flex", alignItems: "center", justifyContent: "center",
            fontWeight: 800, fontSize: 13, flexShrink: 0,
          }}
        >
          {userName ? userName[0] : "관"}
        </div>
        {!mini && (
          <>
            <div style={{ minWidth: 0, lineHeight: 1.3 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.ink }}>{userName || "관리자"}</div>
              <div style={{ fontSize: 12, color: C.inkFaint }}>관리자</div>
            </div>
            <button
              onClick={logout}
              style={{
                marginLeft: "auto", background: "none", border: "none", cursor: "pointer",
                color: C.inkFaint, fontSize: 12, fontWeight: 700,
              }}
            >
              로그아웃
            </button>
          </>
        )}
      </div>
    </aside>
  );
}

// ─────────────────────────────────────────────
// 팀원·개인·모바일 관리자 하단 메뉴 — A+D 합체 플로팅 알약 바
//   · 넓은 화면(≥600px: 폴드7 펼침 · 태블릿 · 개인 PC): AD-와이드
//       같은 유리 알약을 넓혀 11개 전부 한 줄, 그룹 구분선 2개, 고장접수만 44px 레드 원형(8px 솟음)
//   · 좁은 폰(<600px: 344 · 390): AD-1
//       [홈] [현장] (🔴고장접수) [점검] [전체] · 가운데 52px 고장접수 원형이 알약 위로 15~16px 솟음
//       알약 바(핸들 포함) 위로 36px+ 스와이프 또는 [전체] 탭 → 3그룹 전체메뉴 시트
//       시트 상단 핸들에서 아래로 48px+ 스와이프 / Esc / 딤 클릭 → 닫힘
//   · PC 관리자(≥768px)는 AdminSidebar 그대로 (위쪽 분기 유지)
// ─────────────────────────────────────────────
const AD_WIDE_MIN = 600;   // 이 폭 이상이면 AD-와이드
const AD_SWIPE_OPEN = 36;  // 알약 바에서 위로 스와이프 → 시트 열기
const AD_SWIPE_CLOSE = 48; // 시트 핸들에서 아래로 스와이프 → 시트 닫기

// 같은 맥락끼리 3그룹 (시트 · AD-와이드 공용)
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

// 넓은 화면 판별 (판별 전 null → 좁은/넓은 바가 깜빡이지 않게)
function useIsWide() {
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${AD_WIDE_MIN}px)`);
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

// 하단바 메뉴 결정 — 개인 / 회사 관리자(모바일) / 회사 팀원
//   관리자 모바일: 휴가신청 → 연차/휴가, 홈 → /dashboard
//   개인 계정: 내 현장 · 고장기록 · 자재기록 + 설정 포함 11개
function tabsFor(mode: AccountMode): Tab[] {
  if (mode === "personal") return PERSONAL_TABS;
  if (mode !== "company_admin") return TABS;
  return TABS.map((t) =>
    t.key === "myleave" ? { ...t, key: "leave", path: "/leave", label: "연차/휴가" } :
    t.key === "home" ? { ...t, path: ADMIN_PATH_OVERRIDE.home || t.path } : t
  );
}

// 현재 계정의 메뉴를 3그룹으로 묶는다 (없는 메뉴는 자동 제외, 모든 메뉴가 정확히 한 그룹에 들어감)
function adGroupsFor(tabs: Tab[]): { id: string; name: string; items: Tab[] }[] {
  const byKey = new Map(tabs.map((t) => [t.key, t]));
  return AD_GROUPS
    .map((g) => ({ id: g.id, name: g.name, items: g.keys.map((k) => byKey.get(k)).filter(Boolean) as Tab[] }))
    .filter((g) => g.items.length > 0);
}

function BottomTabBar({ active, mode }: { active: string; mode: AccountMode }) {
  const tabs = tabsFor(mode);
  const wide = useIsWide();
  if (wide === null) return null;
  if (wide) return <AdWideBar active={active} tabs={tabs} />;
  return <AdCompactBar active={active} tabs={tabs} mode={mode} />;
}

// ─────────────────────────────────────────────
// AD-와이드 (≥600px) — 같은 유리 알약을 넓혀 11개 전부 한 줄
//   그룹 구분선 2개 · 고장접수만 44px 레드 원형(알약 위로 8px 솟음)
// ─────────────────────────────────────────────
function AdWideBar({ active, tabs }: { active: string; tabs: Tab[] }) {
  const router = useRouter();
  const groups = adGroupsFor(tabs);

  return (
    <div className="lf-adbar">
      <div className="lf-adwrap lf-adwrap-wide">
        <nav className="lf-adpill lf-adpill-wide" aria-label="하단 메뉴">
          {groups.map((g, gi) => (
            <Fragment key={g.id}>
              {gi > 0 && <span className="lf-adsep" aria-hidden="true" />}
              {g.items.map((t) => {
                const on = t.key === active;
                const fault = t.key === "fault";
                return (
                  <button
                    key={t.key}
                    type="button"
                    data-key={t.key}
                    title={t.label}
                    aria-label={t.label}
                    aria-current={on ? "page" : undefined}
                    className={`lf-adwd${fault ? " lf-adfault" : ""}${on ? " lf-on" : ""}`}
                    onClick={() => router.push(t.path)}
                  >
                    {fault ? (
                      <span className="lf-adcircle">{t.icon(20)}</span>
                    ) : (
                      <span className="lf-adic">{t.icon(20)}</span>
                    )}
                    <span className="lf-adlab">{t.label}</span>
                  </button>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// AD-1 (<600px) — 플로팅 알약 5자리 + 솟은 고장접수 + 위로 스와이프 전체메뉴 시트
// ─────────────────────────────────────────────
function AdCompactBar({ active, tabs, mode }: { active: string; tabs: Tab[]; mode: AccountMode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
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

  const go = (path: string) => { setOpen(false); router.push(path); };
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
    inspection: byKey.get("inspection")?.label || "점검",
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
                    return (
                      <button
                        key={t.key}
                        type="button"
                        data-key={t.key}
                        title={t.label}
                        aria-current={on ? "page" : undefined}
                        className={`lf-adtile${fault ? " lf-tilefault" : ""}${on ? " lf-on" : ""}`}
                        onClick={() => go(t.path)}
                      >
                        <span className="lf-adbic">{t.icon(17)}</span>
                        <span className="lf-adbl">{t.label}</span>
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
