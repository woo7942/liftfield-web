"use client";

/**
 * components/examAlertsStore.ts — 검사일정 알림(B안) 클라이언트 공용 스토어
 *
 *  · ExamAlerts(플로팅 벨·시트) 와 ExamAlertBanner(/work · /dashboard 배너) 가 같은 스냅샷을 공유한다.
 *  · 앱 열기 / 탭 복귀 / 5분 폴링 / 설정 변경 이벤트 때마다 KST 오늘 기준 [오늘, 오늘+3] 검사 일정을 다시 계산.
 *  · 개인 계정은 personal=true (벨·배너 모두 숨김).
 *  · 설정 OFF(exam_alert_settings.enabled=false · 테이블 미적용 시 localStorage)면 enabled=false → 벨·배너 숨김.
 *  · [확인] 은 inspection_alert_logs.read_at upsert (테이블 없으면 localStorage lf_exam_ack_v1 fallback).
 */

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import {
  EXAM_ACK_LS_KEY,
  EXAM_LOOKAHEAD_DAYS,
  EXAM_SETTING_EVENT,
  EXAM_SETTING_LS_KEY,
  ackKeyOf,
  buildSiteTeamMap,
  collectExamOccurrences,
  isAdminUserRow,
  isMissingTableError,
  isPersonalUserRow,
  kstToday,
  logKeyOf,
  occurrencesForUser,
  type ExamOccurrence,
} from "@/lib/examAlerts";

export type ExamAlertsSnapshot = {
  ready: boolean;
  personal: boolean;
  enabled: boolean;
  isAdmin: boolean;
  uid: string;
  companyId: string;
  team: string;
  today: string;
  items: ExamOccurrence[];
  acks: Record<string, string>;
  ackStorage: "db" | "local";
  error: string;
};

const INITIAL: ExamAlertsSnapshot = {
  ready: false,
  personal: false,
  enabled: true,
  isAdmin: false,
  uid: "",
  companyId: "",
  team: "",
  today: "",
  items: [],
  acks: {},
  ackStorage: "db",
  error: "",
};

let snap: ExamAlertsSnapshot = INITIAL;
const listeners = new Set<() => void>();
let started = false;
let inflight = false;
let queued = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  snap = { ...snap };
  listeners.forEach((fn) => {
    try { fn(); } catch { /* noop */ }
  });
}

function lsGet(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* noop */ }
}

function readLocalAcks(): Record<string, string> {
  try {
    const raw = lsGet(EXAM_ACK_LS_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === "string" && v) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

function writeLocalAcks(acks: Record<string, string>) {
  try {
    if (Object.keys(acks).length === 0) window.localStorage.removeItem(EXAM_ACK_LS_KEY);
    else lsSet(EXAM_ACK_LS_KEY, JSON.stringify(acks));
  } catch { /* noop */ }
}

async function fetchSnapshot() {
  if (inflight) { queued = true; return; }
  inflight = true;
  try {
    const { data: authData } = await supabase.auth.getSession();
    const session = authData?.session;
    if (!session?.user) {
      snap = { ...INITIAL, ready: true, personal: true };
      emit();
      return;
    }
    const uid = session.user.id;

    // users 는 항상 select('*') — 없는 컬럼을 부르면 42703 이 나므로 화면에서 안전 접근한다.
    const { data: u, error: uErr } = await supabase.from("users").select("*").eq("id", uid).single();
    if (uErr || !u) {
      snap = { ...snap, ready: true, error: "사용자 정보를 불러오지 못했어요" };
      emit();
      return;
    }
    const personal = isPersonalUserRow(u);
    const isAdmin = isAdminUserRow(u);
    const companyId = u.company_id ? String(u.company_id) : "";
    const team = String(u.team || "");
    if (personal || !companyId) {
      snap = { ...INITIAL, ready: true, personal: true };
      emit();
      return;
    }

    // ── 검사 알림 ON/OFF ──
    let enabled = true;
    const sRes = await supabase.from("exam_alert_settings").select("*").eq("user_id", uid).maybeSingle();
    if (sRes.error) {
      // 테이블 미적용 등 → 이 기기(localStorage) 설정 fallback (기본 ON)
      enabled = lsGet(EXAM_SETTING_LS_KEY) !== "0";
    } else if (sRes.data) {
      enabled = sRes.data.enabled !== false;
      lsSet(EXAM_SETTING_LS_KEY, enabled ? "1" : "0");
    }

    if (!enabled) {
      snap = {
        ready: true,
        personal: false,
        enabled: false,
        isAdmin,
        uid,
        companyId,
        team,
        today: kstToday(),
        items: [],
        acks: {},
        ackStorage: "db",
        error: "",
      };
      emit();
      return;
    }

    const [evRes, siteRes, logRes] = await Promise.all([
      supabase
        .from("schedule_events")
        .select("*")
        .eq("company_id", companyId)
        .eq("kind", "exam")
        .order("start_date", { ascending: true })
        .limit(1000),
      supabase.from("sites").select("id, team").eq("company_id", companyId).limit(1000),
      supabase.from("inspection_alert_logs").select("*").eq("user_id", uid).limit(1000),
    ]);

    const siteTeams = buildSiteTeamMap(siteRes.data || []);
    const today = kstToday();
    let items: ExamOccurrence[] = [];
    let error = "";
    if (evRes.error) {
      if (!isMissingTableError(evRes.error)) error = "검사 일정을 불러오지 못했어요";
      items = [];
    } else {
      const occs = collectExamOccurrences(evRes.data || [], siteTeams, today, EXAM_LOOKAHEAD_DAYS);
      items = occurrencesForUser(occs, u);
    }

    let acks: Record<string, string> = {};
    let ackStorage: "db" | "local" = "db";
    if (logRes.error) {
      ackStorage = "local";
      acks = readLocalAcks();
    } else {
      for (const row of logRes.data || []) {
        if (row && row.read_at) acks[logKeyOf(row)] = String(row.read_at);
      }
    }

    snap = {
      ready: true,
      personal: false,
      enabled: true,
      isAdmin,
      uid,
      companyId,
      team,
      today,
      items,
      acks,
      ackStorage,
      error,
    };
    emit();
  } catch (e: any) {
    console.warn("[examAlerts] 조회 실패", e?.message || e);
    snap = { ...snap, ready: true, error: "검사 알림을 불러오지 못했어요" };
    emit();
  } finally {
    inflight = false;
    if (queued) {
      queued = false;
      setTimeout(() => { fetchSnapshot(); }, 0);
    }
  }
}

function scheduleRefresh(delay = 250) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    fetchSnapshot();
  }, delay);
}

function onFocus() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  scheduleRefresh(50);
}
function onVisible() {
  if (document.visibilityState === "visible") scheduleRefresh(50);
}
function onSettingEvent() {
  scheduleRefresh(0);
}
function onStorage(e: StorageEvent) {
  if (e.key === EXAM_SETTING_LS_KEY || e.key === EXAM_ACK_LS_KEY) scheduleRefresh(50);
}

function ensureStarted() {
  if (started || typeof window === "undefined") return;
  started = true;
  fetchSnapshot();
  pollTimer = setInterval(fetchSnapshot, 5 * 60 * 1000); // 5분 폴링
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener(EXAM_SETTING_EVENT, onSettingEvent);
  window.addEventListener("storage", onStorage);
}

function stopIfIdle() {
  if (listeners.size > 0 || !started) return;
  started = false;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener(EXAM_SETTING_EVENT, onSettingEvent);
  window.removeEventListener("storage", onStorage);
}

/** 즉시 다시 조회 (설정 변경 · [확인] 후 등) */
export function refreshExamAlerts() {
  scheduleRefresh(0);
}

/** 구독 훅 — ExamAlerts(벨) · ExamAlertBanner(홈 배너) 공용 */
export function useExamAlertsState(): ExamAlertsSnapshot {
  const [state, setState] = useState<ExamAlertsSnapshot>(snap);
  useEffect(() => {
    const on = () => setState(snap);
    listeners.add(on);
    ensureStarted();
    on();
    return () => {
      listeners.delete(on);
      stopIfIdle();
    };
  }, []);
  return state;
}

/** 확인 여부 (현재 단계 milestone 기준) */
export function isExamAcked(s: Pick<ExamAlertsSnapshot, "acks">, item: ExamOccurrence): boolean {
  return !!s.acks[ackKeyOf(item)];
}

/**
 * [확인] / 확인 취소 — 낙관적 반영 후 DB(inspection_alert_logs.read_at) upsert.
 * 테이블이 없으면 localStorage 로 fallback 한다.
 */
export async function setExamAck(
  item: ExamOccurrence,
  acked: boolean
): Promise<{ ok: boolean; error?: string }> {
  if (!snap.ready || snap.personal) return { ok: false, error: "not ready" };
  const key = ackKeyOf(item);
  const prevAcks = snap.acks;
  const nextAcks: Record<string, string> = { ...prevAcks };
  const nowIso = new Date().toISOString();
  if (acked) nextAcks[key] = nowIso;
  else delete nextAcks[key];

  snap = { ...snap, acks: nextAcks };
  emit();

  if (snap.ackStorage === "local") {
    writeLocalAcks(nextAcks);
    return { ok: true };
  }

  const { error } = await supabase.from("inspection_alert_logs").upsert(
    {
      company_id: snap.companyId,
      user_id: snap.uid,
      event_id: item.event_id,
      occurrence_date: item.occurrence_date,
      milestone: item.milestone,
      read_at: acked ? nowIso : null,
    },
    { onConflict: "user_id,event_id,occurrence_date,milestone" }
  );
  if (error) {
    if (isMissingTableError(error)) {
      snap = { ...snap, ackStorage: "local", acks: nextAcks };
      writeLocalAcks(nextAcks);
      emit();
      return { ok: true };
    }
    snap = { ...snap, acks: prevAcks };
    emit();
    return { ok: false, error: error.message || String(error) };
  }
  return { ok: true };
}
