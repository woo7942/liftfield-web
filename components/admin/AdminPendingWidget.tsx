"use client";

/**
 * components/admin/AdminPendingWidget.tsx — 「미처리 업무」 상시 플로팅 위젯 (관리자 전용)
 *
 * 관리자 본인이 승인·처리해야 하는 9가지를 보여준다 (고장 접수·초과/임박 검사는 제외):
 *   1) 견적서 승인 대기  quotes.status = '승인대기'      → /quote?status=승인대기
 *   2) 자재 접수·분출 대기 material_requests.status = '신청중' → /material
 *   3) 연차/휴가 승인 대기 leave_requests.status = 'pending'  → /leave
 *   4) 미답변 QnA        qna.answer_count = 0            → /qna
 *   5) 검사 지적사항     safety_inspections.status = '미대응' (호기별 최신 검사 기준 · lib/pendingDefects.ts) → /inspect?filter=pending
 *   ── 2027-01-01(73단계) 애드온 3종 — 회사 스위치(companies.feature_flags.addons)가 ON 인 애드온만 조회한다 ──
 *   6) 경비 승인 대기    expense_claims.status = 'pending'              → /expense/admin?status=pending
 *   ── 2027-01-02 「근무·휴가」 통합 메뉴: 근무표·숙직표는 기본 메뉴 (addons.dutyRoster 스위치 안 읽음) ──
 *   7) 근무표 승인 대기  duty_swap_requests.status = 'pending_admin'    → /leave?tab=duty&sub=requests
 *   8) TBM 미서명        tbm_logs.status in ('unsig','nophoto') 최근 30일 → /tbm/admin?status=unsig
 *   9) 출퇴근 지각       attendance_records 오늘(KST) + isLateClockIn(clock_in_at) → /attendance/admin?date={오늘}
 *   · OFF 인 애드온은 조회 자체를 건너뛴다. 근무표(숙직표)는 기본 메뉴라 기본 메뉴 스위치 members 가 OFF 일 때만 숨긴다.
 *
 * · 닫기(×) 없음 — 접기/펼치기만. 접힘 상태는 localStorage 에 기억. 기본값은 접힘(배지 요약 · 99단계).
 * · 0건이면 초록 「✓ 모두 처리됨」 칩 — 단, 조회한 항목이 **모두 성공**했을 때만.
 * · 하나라도 조회 에러가 나면 절대 「모두 처리됨」으로 덮지 않고 「일부 조회 실패」+「재시도」를 표시.
 * · 60초 폴링 + 포커스/탭 복귀 갱신 + Supabase realtime 변경 시 재조회.
 *
 * [DB 컬럼 정합성] 실제 테이블 스키마에 없는 컬럼을 이름으로 부르면 42703 이 나고 결과가 통째로 비어버린다.
 *   · leave_requests: days 컬럼 없음 → start_date/end_date/type 으로 일수 계산 (/leave 와 같은 규칙)
 *   · material_requests: 날짜는 request_at (requested_at 없음)
 *   · quotes: company_id 컬럼 없음 — RLS quotes_auth 가 site_id→sites.company_id 로 격리.
 *     /quote 와 같이 관리자는 status 조건만, 팀원은 team_id 조건으로 조회.
 * → 그래서 4개 쿼리 모두 select("*") 로 받고, 화면에서 쓰는 필드는 안전 접근(폴백 포함)한다.
 * · 관리자 사이드바 배지(견적·자재·연차/휴가)도 같은 스토어를 구독한다.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { leaveDisplayDays } from "@/lib/korean-holidays";
import { loadPendingDefects, type PendingDefect } from "@/lib/pendingDefects";
import { isLateClockIn, isoAddDays, kstDateStr, kstHM } from "@/lib/attendance";
import { slotLabel } from "@/lib/dutyRoster";
import { isTabKeyHidden, normalizeFeatureFlags } from "@/lib/featureFlags";

// ── 아이콘 (24 그리드) ───────────────────────────────
const ico = (d: React.ReactNode, s: number, sw = 2) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const WIcon = {
  bell: (s: number) => ico(<><path d="M18 8a6 6 0 10-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>, s),
  quote: (s: number) => ico(<><path d="M6 3h9l4 4v14H6z" /><path d="M9 11h7M9 15h7" /></>, s),
  box: (s: number) => ico(<><path d="M21 8L12 3 3 8l9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" /></>, s),
  calendar: (s: number) => ico(<><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>, s, 1.9),
  search: (s: number) => ico(<><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></>, s, 1.9),
  check: (s: number) => ico(<path d="M5 12l4 4 9-9" />, s),
  info: (s: number) => ico(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>, s, 1.9),
  chevR: (s: number) => ico(<path d="M9 6l6 6-6 6" />, s, 2.4),
  chevU: (s: number) => ico(<path d="M5 15l7-7 7 7" />, s, 2.8),
  chevD: (s: number) => ico(<path d="M5 9l7 7 7-7" />, s, 2.8),
  refresh: (s: number) => ico(<><path d="M20 11a8 8 0 10-2.3 5.7" /><path d="M20 4v7h-7" /></>, s, 2),
  alert: (s: number) => ico(<><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17h.01" /></>, s, 1.9),
  inspect: (s: number) => ico(<><rect x="5" y="4" width="14" height="17" rx="2.5" /><path d="M9 3h6v3H9z" /><path d="M9 12h6M9 16h4" /></>, s, 1.9),
  receipt: (s: number) => ico(<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h4" /></>, s, 1.9),
  swap: (s: number) => ico(<><path d="M4 8h13l-3-3" /><path d="M20 16H7l3 3" /></>, s, 2),
  shield: (s: number) => ico(<><path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7l8-4z" /><path d="M9 12l2 2 4-4" /></>, s, 1.9),
  clock: (s: number) => ico(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>, s, 1.9),
};

// ── 타입 ─────────────────────────────────────────────
export type PendingKey = "quote" | "material" | "leave" | "qna" | "inspect" | "expense" | "duty" | "tbm" | "attendance";
const BASE_KEYS: PendingKey[] = ["quote", "material", "leave", "qna", "inspect"];
const ADDON_KEYS: PendingKey[] = ["expense", "duty", "tbm", "attendance"];
const ALL_KEYS: PendingKey[] = [...BASE_KEYS, ...ADDON_KEYS];
const PENDING_LABEL: Record<PendingKey, string> = { quote: "견적서", material: "자재", leave: "연차/휴가", qna: "QnA", inspect: "검사 지적사항", expense: "경비 승인 대기", duty: "근무표 승인 대기", tbm: "TBM 미서명", attendance: "출퇴근 지각" };

type QuoteRow = { id: string; title?: string; subject?: string; team_id?: string; status?: string; created_at?: string };
type MatRow = { id: string; site_name?: string; material_name?: string; item_name?: string; part_name?: string; quantity?: number | string; qty?: number | string; status?: string; request_at?: string; requested_at?: string; created_at?: string };
type LeaveRow = { id: string; user_name?: string; type?: string; start_date?: string; end_date?: string; days?: number | string; status?: string; created_at?: string };
type QnaRow = { id: string; title?: string; answer_count?: number | string; created_at?: string };
export type ExpenseRow = { id: string; user_name?: string | null; amount?: number | string | null; status?: string; spent_on?: string | null; created_at?: string | null };
export type DutyRow = { id: string; requester_name?: string | null; target_name?: string | null; work_date?: string | null; shift?: string | null; kind?: string | null; status?: string | null; created_at?: string | null };
export type TbmRow = { id: string; writer_name?: string | null; work_date?: string | null; site_name?: string | null; status?: string | null; created_at?: string | null };
export type AttRow = { id: string; user_id?: string | null; user_name?: string | null; work_date?: string | null; clock_in_at?: string | null };

export type PendingSnapshot = {
  ready: boolean;
  quote: QuoteRow[];
  material: MatRow[];
  leave: LeaveRow[];
  qna: QnaRow[];
  /** 미대응 검사 지적사항 — lib/pendingDefects.ts 기준(호기별 최신 검사 · failRow.status='미대응') */
  inspect: PendingDefect[];
  /** 애드온 3종 + 근무표(기본 메뉴) — 스위치가 OFF 인 애드온은 항상 빈 배열(조회 자체를 건너뛴다) */
  expense: ExpenseRow[];
  duty: DutyRow[];
  tbm: TbmRow[];
  attendance: AttRow[];
  /** 조회에 실패한 테이블 키. 비어 있지 않으면 「모두 처리됨」을 표시하지 않는다. */
  failed: PendingKey[];
  /** 마지막 조회 에러 메시지(디버그·안내용, 1줄) */
  lastError?: string;
  /** 재시도 요청 중 여부 */
  retrying?: boolean;
};

export type PendingRow = {
  key: PendingKey;
  label: string;
  sub: string;
  n: number;
  href: string;
};

const COLLAPSE_KEY = "lf_admin_pending_collapsed"; // "1" 접힘 · "0" 펼침

// ── 공용 스토어 (위젯 + 사이드바 배지 공유 · 폴링 1개) ──
const EMPTY: PendingSnapshot = { ready: false, quote: [], material: [], leave: [], qna: [], inspect: [], expense: [], duty: [], tbm: [], attendance: [], failed: [] };
let snapshot: PendingSnapshot = EMPTY;
const listeners = new Set<() => void>();
let started = false;
let inflight = false;
let queuedRetry = false;
let companyId = "";
let isAdminUser = false;
let teamName = "";
let pollTimer: ReturnType<typeof setInterval> | null = null;
let realtimeTimer: ReturnType<typeof setTimeout> | null = null;
let channel: any = null;

function emit() {
  snapshot = { ...snapshot };
  listeners.forEach((fn) => { try { fn(); } catch {} });
}

const byDesc = (a: any, b: any) => String(b?.created_at || b?.request_at || b?.requested_at || "").localeCompare(String(a?.created_at || a?.request_at || a?.requested_at || ""));
const errText = (e: any) => (typeof e === "string" ? e : e?.message || e?.details || "조회 실패");

async function fetchPending(force = false) {
  if (inflight) { if (force) queuedRetry = true; return; }
  inflight = true;
  let addonKeysUsed: PendingKey[] = [];
  try {
    const { data: authData } = await supabase.auth.getSession();
    const session = authData?.session;
    if (!session?.user) return;
    if (!companyId) {
      // role·team 까지 함께 읽는다 — /quote 와 같은 기준(관리자=전체, 팀원=본인 팀)으로 견적을 세기 위해
      const { data: me } = await supabase.from("users").select("company_id, role, team, super_admin").eq("id", session.user.id).single();
      companyId = me?.company_id || "";
      isAdminUser = me?.role === "admin" || me?.super_admin === true;
      teamName = me?.team || "";
    }
    const cid = companyId;

    // 애드온 3종 스위치(companies.feature_flags.addons) — OFF 인 애드온은 조회 자체를 건너뛴다.
    //  · 기본 OFF 회사는 기존 5종과 100% 동일 (애드온 쿼리 0)
    //  · flags 조회 실패는 기존 5종 표시를 막지 않는다 (애드온 OFF 로 간주)
    //  · 2027-01-02: 근무표(숙직표)는 애드온에서 빠져 기본 메뉴 「근무·휴가」 — 기본 메뉴 스위치 members 가 OFF 일 때만 숨긴다
    let flagsNorm = normalizeFeatureFlags(null);
    if (cid) {
      try {
        const { data: co } = await supabase.from("companies").select("feature_flags").eq("id", cid).maybeSingle();
        if (co) flagsNorm = normalizeFeatureFlags((co as any).feature_flags);
      } catch { /* flags 조회 실패 → 애드온 OFF 로 간주 */ }
    }
    const addons = flagsNorm.addons;
    const dutyOn = !isTabKeyHidden("duty", flagsNorm);
    addonKeysUsed = [
      ...(addons.expense ? (["expense"] as PendingKey[]) : []),
      ...(dutyOn ? (["duty"] as PendingKey[]) : []),
      ...(addons.tbm ? (["tbm"] as PendingKey[]) : []),
      ...(addons.attendance ? (["attendance"] as PendingKey[]) : []),
    ];
    const todayKst = kstDateStr(new Date());
    const since30 = isoAddDays(todayKst, -30);
    const none = () => Promise.resolve({ data: [] as any[], error: null } as any);

    // 앞의 4개 테이블은 select("*") — 실제 DB에 없는 컬럼을 이름으로 부르지 않는다.
    //  · quotes: company_id 컬럼 없음(RLS quotes_auth 가 site_id→sites.company_id 로 격리).
    //    /quote 의 loadQuotes 와 동일하게 관리자는 status 조건만, 팀원은 team_id 조건.
    //  · material_requests: company_id + status='신청중' (날짜 컬럼은 request_at — requested_at 없음)
    //  · leave_requests: company_id + status='pending' (days 컬럼 없음 — 일수는 날짜로 계산)
    //  · qna: /qna 과 동일하게 전체에서 answer_count=0
    //  · safety_inspections: lib/pendingDefects.ts — 기존 컬럼만 골라 조회해 호기별 '미대응' 지적사항을 센다
    //  · 애드온 4종: expense_claims · duty_swap_requests · tbm_logs · attendance_records (ON 인 회사만)
    let quoteQ = supabase.from("quotes").select("*").eq("status", "승인대기").order("created_at", { ascending: false });
    if (!isAdminUser && teamName) quoteQ = quoteQ.eq("team_id", teamName);

    const [qRes, mRes, lRes, nRes, dRes, eRes, duRes, tRes, aRes, uRes] = await Promise.all([
      quoteQ,
      cid
        ? supabase.from("material_requests").select("*").eq("company_id", cid).eq("status", "신청중").order("created_at", { ascending: false })
        : none(),
      cid
        ? supabase.from("leave_requests").select("*").eq("company_id", cid).eq("status", "pending").order("created_at", { ascending: false })
        : none(),
      supabase.from("qna").select("*").eq("answer_count", 0).order("created_at", { ascending: false }),
      cid
        ? loadPendingDefects(supabase, cid)
        : Promise.resolve({ data: [] as PendingDefect[], error: null }),
      // ── 애드온 3종 + 근무표(기본 메뉴) ──
      cid && addons.expense
        ? supabase.from("expense_claims").select("*").eq("company_id", cid).eq("status", "pending").order("created_at", { ascending: false })
        : none(),
      cid && dutyOn
        ? supabase.from("duty_swap_requests").select("*").eq("company_id", cid).eq("status", "pending_admin").order("created_at", { ascending: false })
        : none(),
      cid && addons.tbm
        ? supabase.from("tbm_logs").select("*").eq("company_id", cid).in("status", ["unsig", "nophoto"]).gte("work_date", since30).order("work_date", { ascending: false })
        : none(),
      cid && addons.attendance
        ? supabase.from("attendance_records").select("*").eq("company_id", cid).eq("work_date", todayKst)
        : none(),
      cid && addons.attendance
        ? supabase.from("users").select("id, name").eq("company_id", cid)
        : none(),
    ]);

    // 에러는 숨기지 않는다 — 실패한 키를 모아 위젯에 「일부 조회 실패」로 노출하고, 「모두 처리됨」으로 덮지 않는다.
    //  OFF 인 애드온은 조회하지 않았으므로 실패로도 세지 않는다.
    const failed: PendingKey[] = [];
    const msgs: string[] = [];
    const collect = (key: PendingKey, res: any) => {
      if (res?.error) {
        failed.push(key);
        msgs.push(`${PENDING_LABEL[key]}: ${errText(res.error)}`);
        console.warn(`[pending] ${key}`, errText(res.error));
      }
    };
    collect("quote", qRes); collect("material", mRes); collect("leave", lRes); collect("qna", nRes); collect("inspect", dRes);
    if (addons.expense) collect("expense", eRes);
    if (dutyOn) collect("duty", duRes);
    if (addons.tbm) collect("tbm", tRes);
    if (addons.attendance) { collect("attendance", aRes); }

    // 서버 필터에 더해 한 번 더 상태값을 확인한다 (값이 어긋나면 위젯이 틀린 건수를 보여주지 않도록)
    const quote = qRes?.error ? [] : ((qRes?.data || []) as QuoteRow[]).filter((r) => r.status === "승인대기").sort(byDesc);
    const material = mRes?.error ? [] : ((mRes?.data || []) as MatRow[]).filter((r) => r.status === "신청중").sort(byDesc);
    const leave = lRes?.error ? [] : ((lRes?.data || []) as LeaveRow[]).filter((r) => r.status === "pending").sort(byDesc);
    const qna = nRes?.error ? [] : ((nRes?.data || []) as QnaRow[]).filter((r) => Number(r.answer_count || 0) === 0).sort(byDesc);
    const inspect = dRes?.error ? [] : ((dRes?.data || []) as PendingDefect[]);
    const expense = eRes?.error ? [] : ((eRes?.data || []) as ExpenseRow[]).filter((r) => r.status === "pending").sort(byDesc);
    const duty = duRes?.error ? [] : ((duRes?.data || []) as DutyRow[]).filter((r) => r.status === "pending_admin").sort(byDesc);
    const tbm = tRes?.error ? [] : ((tRes?.data || []) as TbmRow[])
      .filter((r) => r.status === "unsig" || r.status === "nophoto")
      .sort((a, b) => String(b.work_date || "").localeCompare(String(a.work_date || "")));
    const nameById = new Map<string, string>();
    for (const u of ((uRes?.data || []) as any[])) if (u?.id) nameById.set(String(u.id), String(u.name || ""));
    const attendance = aRes?.error ? [] : ((aRes?.data || []) as AttRow[])
      .filter((r) => r.work_date === todayKst && isLateClockIn(r.clock_in_at))
      .map((r) => ({ ...r, user_name: r.user_name || nameById.get(String(r.user_id)) || "" }))
      .sort((a, b) => String(b.clock_in_at || "").localeCompare(String(a.clock_in_at || "")));

    snapshot = { ready: true, quote, material, leave, qna, inspect, expense, duty, tbm, attendance, failed, lastError: msgs.length ? msgs.join(" · ") : undefined, retrying: false };
    emit();
  } catch (e: any) {
    console.warn("[pending] 조회 실패", e);
    // 네트워크 예외 등으로 통째로 실패해도 「0건 = 모두 처리됨」으로 보이면 안 된다
    snapshot = { ready: true, quote: [], material: [], leave: [], qna: [], inspect: [], expense: [], duty: [], tbm: [], attendance: [], failed: [...BASE_KEYS, ...addonKeysUsed], lastError: errText(e), retrying: false };
    emit();
  } finally {
    inflight = false;
    if (queuedRetry) { queuedRetry = false; setTimeout(() => fetchPending(), 0); }
  }
}

/** 위젯 「재시도」 버튼 — 실패한 조회를 즉시 다시 시도 */
function retryPending() {
  if (inflight) { queuedRetry = true; return; }
  snapshot = { ...snapshot, retrying: true };
  emit();
  fetchPending(true);
}

function scheduleRefresh(delay = 400) {
  if (realtimeTimer) clearTimeout(realtimeTimer);
  realtimeTimer = setTimeout(() => { realtimeTimer = null; fetchPending(); }, delay);
}

function onFocus() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  fetchPending();
}
function onVisible() {
  if (document.visibilityState === "visible") fetchPending();
}

function ensureStarted() {
  if (started || typeof window === "undefined") return;
  started = true;
  fetchPending();
  pollTimer = setInterval(fetchPending, 60000);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  // 실시간: 테이블 중 하나라도 바뀌면 잠시 뒤 다시 센다 (73단계: 애드온 4테이블 추가)
  try {
    const ch = supabase.channel(`admin-pending-widget-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
    ["quotes", "material_requests", "leave_requests", "qna", "expense_claims", "duty_swap_requests", "tbm_logs", "attendance_records"].forEach((table) => {
      ch.on("postgres_changes", { event: "*", schema: "public", table }, () => scheduleRefresh());
    });
    channel = ch.subscribe();
  } catch { /* realtime 미설정 환경 무시 */ }
}

function stopIfIdle() {
  if (listeners.size > 0 || !started) return;
  started = false;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (realtimeTimer) { clearTimeout(realtimeTimer); realtimeTimer = null; }
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisible);
  try { if (channel) supabase.removeChannel(channel); } catch {}
  channel = null;
  companyId = ""; // 다음에 로그인한 계정의 회사로 다시 조회
  isAdminUser = false;
  teamName = "";
}

/** 관리자 미처리 업무 스냅샷 (위젯·사이드바 배지 공용). 마지막 구독자가 떠나면 폴링을 멈춘다. */
export function useAdminPending(): PendingSnapshot {
  const [snap, setSnap] = useState<PendingSnapshot>(snapshot);
  useEffect(() => {
    const on = () => setSnap(snapshot);
    listeners.add(on);
    ensureStarted();
    on();
    return () => {
      listeners.delete(on);
      stopIfIdle();
    };
  }, []);
  return snap;
}

// ── 행 만들기 ────────────────────────────────────────
function md(ymd?: string) {
  const p = String(ymd || "").split("-");
  if (p.length < 3) return String(ymd || "");
  return `${Number(p[1])}.${Number(p[2])}`;
}

/**
 * leave_requests 에는 days 컬럼이 없다 — /leave · /my-leave 와 **같은** lib/korean-holidays.ts 의
 * calcLeaveDays() 규칙으로 날짜에서 계산한다 (주말·법정공휴일 자동 제외 · 반차 0.5일 · 주말/공휴일 반차 0일).
 *   · 연차·반차 → 실제 차감 일수 (예: 12.31~1.2 → 신정·토 제외 1일, 1.8~1.11 → 2일)
 *   · 휴가·병가·경조사·기타 → 연차 미차감이므로 기간 일수
 */
export function leaveDayCount(l: LeaveRow): number | null {
  if (!l.start_date) return null;
  const d = leaveDisplayDays({
    type: l.type || "연차",
    start_date: l.start_date,
    end_date: l.end_date || l.start_date,
  });
  if (d === null) return null;
  return Math.round(d * 10) / 10;
}

export function buildPendingRows(s: PendingSnapshot): PendingRow[] {
  const rows: PendingRow[] = [];
  if (s.quote.length) {
    const first = s.quote[0];
    const teams = Array.from(new Set(s.quote.map((q) => q.team_id).filter(Boolean)));
    const sub = [
      `${first.title || first.subject || "견적서"}${s.quote.length > 1 ? ` 외 ${s.quote.length - 1}건` : ""}`,
      teams.join("·"),
    ].filter(Boolean).join(" · ");
    rows.push({ key: "quote", label: "견적서 승인 대기", sub, n: s.quote.length, href: "/quote?status=승인대기" });
  }
  if (s.material.length) {
    const first = s.material[0];
    const nm = first.material_name || first.item_name || first.part_name || "자재";
    const rawQty = first.quantity ?? first.qty;
    const qty = rawQty !== undefined && rawQty !== null && rawQty !== "" ? ` ×${rawQty}` : "";
    const sub = [first.site_name, `${nm}${qty}`].filter(Boolean).join(" · ");
    rows.push({ key: "material", label: "자재 접수·분출 대기", sub, n: s.material.length, href: "/material" });
  }
  if (s.leave.length) {
    const first = s.leave[0];
    const range = first.start_date
      ? `${md(first.start_date)}${first.end_date && first.end_date !== first.start_date ? ` ~ ${md(first.end_date)}` : ""}`
      : "";
    const d = leaveDayCount(first);
    const days = d !== null ? ` (${d}일)` : "";
    const sub = [`${first.user_name || "팀원"} · ${first.type || "휴가"}${range ? ` ${range}` : ""}${days}`].join("");
    rows.push({ key: "leave", label: "연차/휴가 승인 대기", sub, n: s.leave.length, href: "/leave" });
  }
  if (s.qna.length) {
    rows.push({ key: "qna", label: "미답변 QnA", sub: s.qna[0].title || "질문", n: s.qna.length, href: "/qna" });
  }
  if (s.inspect.length) {
    const first = s.inspect[0];
    // inspct_de 는 YYYYMMDD (앞 8자리) — md() 와 달리 '-' 가 없으므로 직접 표기
    const d = String(first.inspct_de || '').replace(/[^0-9]/g, '');
    const when = d.length >= 8 ? `${d.slice(0, 4)}.${Number(d.slice(4, 6))}.${Number(d.slice(6, 8))}` : '';
    const kind = [when, first.inspct_kind_nm].filter(Boolean).join(' ');
    const sub = [first.site_name || "현장", kind].filter(Boolean).join(" · ")
      + (s.inspect.length > 1 ? ` 외 ${s.inspect.length - 1}건` : "");
    rows.push({ key: "inspect", label: "검사 지적사항", sub, n: s.inspect.length, href: "/inspect?filter=pending" });
  }
  // ── 애드온 4종 (73단계) — 회사 스위치가 OFF 면 배열이 비어 있어 행이 생기지 않는다 ──
  if (s.expense.length) {
    const first = s.expense[0];
    const amount = `${Math.round(Number(first.amount) || 0).toLocaleString("ko-KR")}원`;
    const sub = [first.user_name || "직원", amount].join(" · ") + (s.expense.length > 1 ? ` 외 ${s.expense.length - 1}건` : "");
    rows.push({ key: "expense", label: "경비 승인 대기", sub, n: s.expense.length, href: "/expense/admin?status=pending" });
  }
  if (s.duty.length) {
    const first = s.duty[0];
    const p = String(first.work_date || "").split("-");
    const mdd = p.length >= 3 ? `${p[1]}/${p[2]}` : String(first.work_date || "");
    const slot = first.shift === "night" || first.shift === "duty" ? slotLabel(first.shift) : slotLabel("duty");
    const sub = [`${first.requester_name || "팀원"} → ${first.target_name || "상대"}`, `${mdd} ${slot}`.trim()].filter(Boolean).join(" · ")
      + (s.duty.length > 1 ? ` 외 ${s.duty.length - 1}건` : "");
    rows.push({ key: "duty", label: "근무표 승인 대기", sub, n: s.duty.length, href: "/leave?tab=duty&sub=requests" });
  }
  if (s.tbm.length) {
    const first = s.tbm[0];
    const sub = `${first.writer_name || "작성자"} · ${[first.work_date, first.site_name].filter(Boolean).join(" ")}`.trim()
      + (s.tbm.length > 1 ? ` 외 ${s.tbm.length - 1}건` : "");
    rows.push({ key: "tbm", label: "TBM 미서명", sub, n: s.tbm.length, href: "/tbm/admin?status=unsig" });
  }
  if (s.attendance.length) {
    const first = s.attendance[0];
    const todayKst = kstDateStr(new Date());
    const sub = `${todayKst} ${first.clock_in_at ? kstHM(first.clock_in_at) : ""} ${first.user_name || "직원"}`.replace(/\s+/g, " ").trim()
      + (s.attendance.length > 1 ? ` 외 ${s.attendance.length - 1}건` : "");
    rows.push({ key: "attendance", label: "출퇴근 지각", sub, n: s.attendance.length, href: `/attendance/admin?date=${todayKst}` });
  }
  return rows;
}

const RowIcon: Record<PendingRow["key"], (s: number) => React.ReactNode> = {
  quote: WIcon.quote,
  material: WIcon.box,
  leave: WIcon.calendar,
  qna: WIcon.search,
  inspect: WIcon.inspect,
  expense: WIcon.receipt,
  duty: WIcon.swap,
  tbm: WIcon.shield,
  attendance: WIcon.clock,
};

// ── 위젯 본체 ────────────────────────────────────────
function narrowNow(): boolean {
  if (typeof window === "undefined") return false;
  const pl = parseFloat(getComputedStyle(document.body).paddingLeft) || 0;
  return window.innerWidth - pl < 900;
}

export default function AdminPendingWidget() {
  const router = useRouter();
  const snap = useAdminPending();
  const rows = useMemo(() => buildPendingRows(snap), [snap]);
  const total = rows.reduce((a, r) => a + r.n, 0);
  const failed = snap.failed || [];
  const hasError = failed.length > 0;

  const [narrow, setNarrow] = useState<boolean>(narrowNow);
  const [collapsedPref, setCollapsedPref] = useState<boolean | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(COLLAPSE_KEY);
      return raw === "1" ? true : raw === "0" ? false : null;
    } catch { return null; }
  });
  const rootRef = useRef<HTMLDivElement>(null);
  /* 99단계: 사용자가 직접 펼침/접힘을 저장(localStorage)한 적이 없으면 PC·모바일 모두 접힌 배지 요약으로 시작.
     · 예전에는 collapsedPref===null 이면 narrow(모바일)만 접힘 → PC(1920)에서 316×555 카드가 기본 펼침으로 우측 콘텐츠를 덮었음.
     · 사용자가 펼침(localStorage '0')을 저장한 경우엔 그 설정을 그대로 존중한다. */
  const collapsed = collapsedPref === null ? true : collapsedPref;

  // 모바일 판정: 사이드바 폭(body paddingLeft)을 뺀 본문 폭 < 900
  useEffect(() => {
    const check = () => setNarrow(narrowNow());
    check();
    window.addEventListener("resize", check);
    const mo = new MutationObserver(check);
    mo.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] });
    return () => { window.removeEventListener("resize", check); mo.disconnect(); };
  }, []);

  // 조회 실패가 하나라도 있으면 접힘 설정과 무관하게 오류 카드를 펼쳐 보여준다 (「모두 처리됨」 금지)
  const state: "open" | "collapsed" | "done" | "error" = !snap.ready ? "done" : hasError ? "error" : rows.length === 0 ? "done" : collapsed ? "collapsed" : "open";

  // 알림음 토글(AdminAlerts)이 위젯 위로 비켜서도록 위젯의 꼭대기 위치를 CSS 변수로 알려준다
  useEffect(() => {
    if (!snap.ready) return;
    const el = rootRef.current;
    if (!el) return;
    const setVar = () => {
      const r = el.getBoundingClientRect();
      document.documentElement.style.setProperty("--lf-aw-top", `${Math.max(0, Math.round(window.innerHeight - r.top))}px`);
    };
    setVar();
    const ro = new ResizeObserver(setVar);
    ro.observe(el);
    window.addEventListener("resize", setVar);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", setVar);
      document.documentElement.style.removeProperty("--lf-aw-top");
    };
  }, [snap.ready, state, narrow, rows.length, failed.length]);

  const setCollapsed = (v: boolean) => {
    setCollapsedPref(v);
    try { window.localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0"); } catch {}
  };

  // 첫 조회 전에는 아무것도 그리지 않는다 (0건 '모두 처리됨'이 잠깐 잘못 보이지 않게)
  if (!snap.ready) return null;

  const cls = `aw${narrow ? " aw-narrow" : ""}${state === "open" || state === "error" ? "" : " collapsed-chip"}`;

  if (state === "error") {
    const failedText = failed.map((k) => PENDING_LABEL[k]).join(" · ");
    const allFailed = rows.length === 0;
    return (
      <div ref={rootRef} className={cls} data-state="error" data-failed={failed.join(",")}>
        <div className="aw-card aw-card-err" role="alert" aria-live="assertive">
          <div className="aw-head">
            <span className="aw-ic aw-ic-err">{WIcon.alert(16)}</span>
            <div className="aw-tt">
              <div className="aw-t1">
                {allFailed ? "미처리 업무" : <>미처리 업무 <span className="num">{total}</span></>}
              </div>
              <div className="aw-t2">{failedText} 조회에 실패했어요</div>
            </div>
          </div>
          {rows.length > 0 && (
            <div className="aw-list">
              {rows.map((p, idx) => (
                <button
                  key={p.key}
                  type="button"
                  className="aw-row"
                  data-key={p.key}
                  onClick={() => router.push(p.href)}
                  title={p.label}
                >
                  <span className="aw-ric">{RowIcon[p.key](14)}</span>
                  <span className="aw-rm">
                    <span className="aw-rl">{p.label}</span>
                    <span className="aw-rs">{p.sub}</span>
                  </span>
                  <span className={`aw-cnt${idx === 0 ? " hot" : ""}`}>{p.n}</span>
                  <span className="aw-go">{WIcon.chevR(13)}</span>
                </button>
              ))}
            </div>
          )}
          <div className="aw-errbox">
            <span className="aw-errt">일부 조회 실패</span>
            <span className="aw-errd">
              {allFailed ? "대기 건수를 확인하지 못했어요." : `${failedText} 항목이 빠져 있을 수 있어요.`}
            </span>
            <button
              type="button"
              className="aw-retry"
              onClick={(e) => { e.stopPropagation(); retryPending(); }}
              disabled={!!snap.retrying}
              aria-label="미처리 업무 다시 조회"
            >
              {WIcon.refresh(12)} {snap.retrying ? "확인 중" : "재시도"}
            </button>
          </div>
          {snap.lastError && <div className="aw-errm" title={snap.lastError}>{snap.lastError}</div>}
          <div className="aw-foot">
            {WIcon.info(11)}
            <span>조회 실패 항목은 숨기지 않음 · 60초마다 자동 재시도</span>
          </div>
        </div>
      </div>
    );
  }

  if (state === "done") {
    return (
      <div ref={rootRef} className={cls} data-state="done">
        <div className="aw-chip ca" role="status" aria-live="polite">
          <span className="cic">{WIcon.check(15)}</span>
          <span className="cl">✓ 모두 처리됨</span>
        </div>
      </div>
    );
  }

  if (state === "collapsed") {
    return (
      <div ref={rootRef} className={cls} data-state="collapsed">
        <button
          type="button"
          className="aw-chip"
          aria-label={`미처리 업무 ${total}건 — 펼치기`}
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          <span className="cic">{WIcon.bell(15)}</span>
          <span className="cl">미처리 업무</span>
          <span className="cn">{total}</span>
          <span className="cch">{WIcon.chevU(11)}</span>
        </button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={cls} data-state="open">
      <div className="aw-card" role="region" aria-label="미처리 업무">
        <div className="aw-head">
          <span className="aw-ic">{WIcon.bell(16)}</span>
          <div className="aw-tt">
            <div className="aw-t1">미처리 업무 <span className="num">{total}</span></div>
            <div className="aw-t2">관리자 승인·처리 대기 · 고장 제외</div>
          </div>
          <button type="button" className="aw-min" aria-label="미처리 업무 접기" aria-expanded={true} onClick={() => setCollapsed(true)}>
            접기 {WIcon.chevD(10)}
          </button>
        </div>
        <div className="aw-list">
          {rows.map((p, idx) => (
            <button
              key={p.key}
              type="button"
              className="aw-row"
              data-key={p.key}
              onClick={() => router.push(p.href)}
              title={p.label}
            >
              <span className="aw-ric">{RowIcon[p.key](14)}</span>
              <span className="aw-rm">
                <span className="aw-rl">{p.label}</span>
                <span className="aw-rs">{p.sub}</span>
              </span>
              <span className={`aw-cnt${idx === 0 ? " hot" : ""}`}>{p.n}</span>
              <span className="aw-go">{WIcon.chevR(13)}</span>
            </button>
          ))}
        </div>
        <div className="aw-foot">
          {WIcon.info(11)}
          <span>접기만 제공 — 처리 전까지 계속 표시 · 60초마다 새로고침</span>
        </div>
      </div>
    </div>
  );
}
