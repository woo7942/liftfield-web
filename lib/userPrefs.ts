// lib/userPrefs.ts — 연결 없이 이 기기(localStorage)에만 저장하는 화면·알림·현장 편의 설정
// · theme: 'light' | 'dark' | 'system' (기본 'light' — 기존 사용자 화면 변화 0)
// · fontScale: 'normal' | 'large' (기본 'normal')
// · notif: { fault, status, weekly } (기본 모두 true)
// · defaultStartPage: '' | '/work' | '/dashboard' | '/inspection' | '/fault' | '/inspect' (기본 '')
// · defaultTeamScope: 'mine' | 'all' (기본 'all' = 기존 유지)
// 검사일정 알림은 기존 exam_alert_settings(DB/로컬) 그대로 — 이 파일은 건드리지 않는다.
// 값 변경 시 document.documentElement.dataset.theme / .fontScale 을 즉시 반영하고
// window 에 'lf-prefs-change' CustomEvent 를 날려 열려 있는 화면과 동기화한다.

export type LfTheme = "light" | "dark" | "system";
export type LfFontScale = "normal" | "large";
export type LfNotifPrefs = { fault: boolean; status: boolean; weekly: boolean };
export type LfStartPage = "" | "/work" | "/dashboard" | "/inspection" | "/fault" | "/inspect";
export type LfTeamScope = "mine" | "all";

export const LF_PREFS_EVENT = "lf-prefs-change";

// layout.tsx 의 pre-paint 스크립트와 같은 키를 쓴다 (문자열 그대로 유지!)
export const LS_THEME = "lf_theme";
export const LS_FONT_SCALE = "lf_font_scale";
export const LS_NOTIF = "lf_notif";
export const LS_START_PAGE = "lf_default_start_page";
export const LS_TEAM_SCOPE = "lf_default_team_scope";

export const THEME_OPTIONS: { value: LfTheme; label: string }[] = [
  { value: "light", label: "라이트" },
  { value: "dark", label: "다크" },
  { value: "system", label: "시스템 자동" },
];

export const START_PAGE_OPTIONS: { value: LfStartPage; label: string }[] = [
  { value: "", label: "기본 흐름" },
  { value: "/work", label: "작업 홈" },
  { value: "/dashboard", label: "운영 대시보드" },
  { value: "/inspection", label: "점검 지도" },
  { value: "/fault", label: "고장 관리" },
  { value: "/inspect", label: "검사 조회" },
];

export const DEFAULT_NOTIF: LfNotifPrefs = { fault: true, status: true, weekly: true };

function hasWindow(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function readLS(key: string): string | null {
  if (!hasWindow()) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLS(key: string, value: string): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 저장 차단(사생활 보호 모드 등)이어도 화면은 정상 동작 */
  }
}

function removeLS(key: string): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* noop */
  }
}

function emit(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(LF_PREFS_EVENT, { detail: { key } }));
  } catch {
    /* noop */
  }
}

// ── theme ─────────────────────────────────────
export function normalizeTheme(v: unknown): LfTheme {
  return v === "dark" || v === "system" || v === "light" ? v : "light";
}

export function getTheme(): LfTheme {
  return normalizeTheme(readLS(LS_THEME));
}

export function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/** 실제 화면에 적용할 테마 (system 이면 기기 설정을 따른다) */
export function resolveTheme(theme: LfTheme): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "system") return systemPrefersDark() ? "dark" : "light";
  return "light";
}

export function applyThemeToDom(theme: LfTheme = getTheme()): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(theme);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePref = theme;
}

export function setTheme(theme: LfTheme): void {
  const next = normalizeTheme(theme);
  writeLS(LS_THEME, next);
  applyThemeToDom(next);
  emit(LS_THEME);
}

// ── fontScale ─────────────────────────────────
export function normalizeFontScale(v: unknown): LfFontScale {
  return v === "large" ? "large" : "normal";
}

export function getFontScale(): LfFontScale {
  return normalizeFontScale(readLS(LS_FONT_SCALE));
}

export function applyFontScaleToDom(scale: LfFontScale = getFontScale()): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.fontScale = normalizeFontScale(scale);
}

export function setFontScale(scale: LfFontScale): void {
  const next = normalizeFontScale(scale);
  writeLS(LS_FONT_SCALE, next);
  applyFontScaleToDom(next);
  emit(LS_FONT_SCALE);
}

// ── notif ─────────────────────────────────────
export function getNotifPrefs(): LfNotifPrefs {
  const raw = readLS(LS_NOTIF);
  if (!raw) return { ...DEFAULT_NOTIF };
  try {
    const o = JSON.parse(raw);
    return {
      fault: o?.fault !== false,
      status: o?.status !== false,
      weekly: o?.weekly !== false,
    };
  } catch {
    return { ...DEFAULT_NOTIF };
  }
}

export function setNotifPref(key: keyof LfNotifPrefs, value: boolean): LfNotifPrefs {
  const next = { ...getNotifPrefs(), [key]: !!value };
  writeLS(LS_NOTIF, JSON.stringify(next));
  emit(LS_NOTIF);
  return next;
}

/** 다른 컴포넌트에서 최신 값을 바로 읽기 위한 헬퍼 (false 일 때만 알림 억제) */
export function notifEnabled(key: keyof LfNotifPrefs): boolean {
  return getNotifPrefs()[key];
}

// ── defaultStartPage ──────────────────────────
const START_PAGES: LfStartPage[] = ["/work", "/dashboard", "/inspection", "/fault", "/inspect"];

export function normalizeStartPage(v: unknown): LfStartPage {
  return typeof v === "string" && (START_PAGES as string[]).includes(v) ? (v as LfStartPage) : "";
}

export function getDefaultStartPage(): LfStartPage {
  return normalizeStartPage(readLS(LS_START_PAGE));
}

export function setDefaultStartPage(page: LfStartPage): void {
  const next = normalizeStartPage(page);
  if (next) writeLS(LS_START_PAGE, next);
  else removeLS(LS_START_PAGE);
  emit(LS_START_PAGE);
}

/** 로그인 직후 이동 경로 — 설정값이 있으면 그곳, 없으면 기존 흐름(fallback) 그대로 */
export function pickStartPage(fallback: string): string {
  const pref = getDefaultStartPage();
  return pref || fallback;
}

// ── defaultTeamScope ──────────────────────────
export function getDefaultTeamScope(): LfTeamScope {
  return readLS(LS_TEAM_SCOPE) === "mine" ? "mine" : "all";
}

export function setDefaultTeamScope(scope: LfTeamScope): void {
  writeLS(LS_TEAM_SCOPE, scope === "mine" ? "mine" : "all");
  emit(LS_TEAM_SCOPE);
}

// ── 전체 초기화 ──────────────────────────────
export function resetDisplayPrefs(): void {
  removeLS(LS_THEME);
  removeLS(LS_FONT_SCALE);
  removeLS(LS_NOTIF);
  removeLS(LS_START_PAGE);
  removeLS(LS_TEAM_SCOPE);
  applyThemeToDom("light");
  applyFontScaleToDom("normal");
  emit("reset");
}

// ── 구독 / 초기화 ─────────────────────────────
export function subscribePrefs(cb: (key: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (e: Event) => cb((e as CustomEvent)?.detail?.key || "");
  const onStorage = (e: StorageEvent) => cb(e.key || "");
  window.addEventListener(LF_PREFS_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(LF_PREFS_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

/** 앱 시작 시 1회 호출 — 저장된 테마·글자크기를 DOM에 반영하고 시스템 테마 변화를 따라간다 */
export function initUserPrefs(): () => void {
  if (typeof window === "undefined") return () => {};
  applyThemeToDom();
  applyFontScaleToDom();

  let mql: MediaQueryList | null = null;
  try {
    mql = window.matchMedia("(prefers-color-scheme: dark)");
  } catch {
    mql = null;
  }
  const onSystem = () => {
    if (getTheme() === "system") applyThemeToDom("system");
  };
  if (mql) {
    if (typeof mql.addEventListener === "function") mql.addEventListener("change", onSystem);
    else if (typeof (mql as any).addListener === "function") (mql as any).addListener(onSystem);
  }
  const unsub = subscribePrefs((key) => {
    if (key === LS_THEME || key === "reset") applyThemeToDom();
    if (key === LS_FONT_SCALE || key === "reset") applyFontScaleToDom();
  });
  return () => {
    if (mql) {
      if (typeof mql.removeEventListener === "function") mql.removeEventListener("change", onSystem);
      else if (typeof (mql as any).removeListener === "function") (mql as any).removeListener(onSystem);
    }
    unsub();
  };
}
