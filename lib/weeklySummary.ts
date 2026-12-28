// lib/weeklySummary.ts
// ─────────────────────────────────────────────────────────────
// 월요일 주간 경영 요약 — 기존 매일 08:00 KST 검사일정 cron(/api/cron/exam-alerts)이
// 월요일에만 관리자에게 푸시 1건을 더 보낸다. (Vercel cron 추가 0개 · 새 테이블 0개)
//
// 4개 핵심 숫자 (Promise.allSettled — 1개가 실패해도 나머지는 그대로 집계):
//  1. 계약 만료 / 90일 내 만료 현장 수   sites.contract_end  (만료 d<0 + 90일 내 0<=d<=90)
//  2. 승인 후 미결제·미발행 견적 건수·합계 quotes.status='승인' && (!payment_confirmed || !invoice_issued)
//  3. 이번 달 미착수 현장 수             elevators + site_inspection_units — /dashboard '미착수 현장' 계산식과 동일
//  4. 미대응 검사 지적사항 건수           lib/pendingDefects.ts 재사용 (loadPendingDefects)
//
// 읽기 전용 — 테이블 생성/변경 없음. 기존에 확인된 컬럼만 조회한다.
// ─────────────────────────────────────────────────────────────

import { daysBetween, dowOf } from "@/components/inspection-calendar/util";
import { dowKo, ymOf } from "@/lib/examAlerts";
import { loadPendingDefects } from "@/lib/pendingDefects";

type Db = { from: (table: string) => any };

export const WEEKLY_SUMMARY_EXPIRING_DAYS = 90;
export const WEEKLY_SUMMARY_URL = "/dashboard";
export const WEEKLY_SUMMARY_TAG_PREFIX = "weekly-summary-";
/** 주간 요약 전용 이벤트 id — 기존 examination occurrence 의 event_id 와 절대 겹치지 않는다 */
export const WEEKLY_SUMMARY_EVENT_PREFIX = "weekly-summary-";
/** inspection_alert_logs.milestone CHECK 제약(D-3/D-2/D-1/D-0) 안에서 쓰는 값 — 기존 검사 알림 occurrence 와 event_id 가 달라 충돌 없음 */
export const WEEKLY_SUMMARY_LOG_MILESTONE = "D-0";

const PAGE = 1000;

export type WeeklySummaryPush = { title: string; body: string; url: string; tag: string };

export type WeeklySummaryMetrics = {
  expiring: { ok: boolean; total: number; expired: number; soon: number; noEnd: number; error?: string };
  unpaidQuotes: { ok: boolean; count: number; totalAmount: number; unpaidCount: number; unissuedCount: number; error?: string };
  notStarted: { ok: boolean; count: number; error?: string };
  pendingDefects: { ok: boolean; count: number; error?: string };
  partial: boolean;
  warnings: string[];
};

/** KST 'YYYY-MM-DD' 가 월요일인지 */
export function isWeeklySummaryDay(today: string): boolean {
  return dowOf(today) === 1;
}

/** 주간 요약 중복 방지용 event_id */
export function weeklySummaryEventId(today: string): string {
  return `${WEEKLY_SUMMARY_EVENT_PREFIX}${today}`;
}

function errText(e: any): string {
  if (!e) return "unknown error";
  if (typeof e === "string") return e;
  return String(e.message || e.error_description || e.details || e.code || e);
}

/** Supabase 1,000행 제한을 넘겨 끝까지 읽기 */
async function fetchAllRows(
  db: Db,
  table: string,
  cols: string,
  apply?: (q: any) => any
): Promise<{ data: any[]; error: any }> {
  const all: any[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db.from(table).select(cols);
    if (apply) q = apply(q);
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) return { data: all, error };
    all.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { data: all, error: null };
}

/** 계약만료일 문자열 → 'YYYY-MM-DD' (형식이 어긋나면 null) */
export function normalizeEndDate(v: any): string | null {
  const m = String(v == null ? "" : v).trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 1) 계약 만료 / 90일 내 만료 현장 수 */
async function collectExpiring(db: Db, companyId: string, today: string) {
  const res = await fetchAllRows(db, "sites", "id, contract_end", (q) => q.eq("company_id", companyId));
  if (res.error) {
    const error = `sites 조회 실패: ${errText(res.error)}`;
    return { ok: false, total: 0, expired: 0, soon: 0, noEnd: 0, error };
  }
  let expired = 0;
  let soon = 0;
  let noEnd = 0;
  for (const s of res.data || []) {
    const end = normalizeEndDate(s?.contract_end);
    if (!end) {
      noEnd++;
      continue;
    }
    const d = daysBetween(today, end);
    if (d < 0) expired++;
    else if (d <= WEEKLY_SUMMARY_EXPIRING_DAYS) soon++;
  }
  return { ok: true, total: expired + soon, expired, soon, noEnd };
}

/** 2) 승인 후 미결제·미발행 견적 건수 & 합계 금액
 *  ※ 실DB quotes 에는 company_id 컬럼이 없다 (site_id → sites.company_id 로 격리, lib/siteTimeline.ts 주석과 동일).
 *     따라서 회사 현장 id 목록으로 site_id in.(…) 조회한다. */
const QUOTE_SITE_CHUNK = 80; // URL 길이 제한을 피해 site_id in.(…) 를 나눠 조회
async function collectUnpaidQuotes(db: Db, companyId: string) {
  const empty = { ok: true, count: 0, totalAmount: 0, unpaidCount: 0, unissuedCount: 0 };
  const sitesRes = await fetchAllRows(db, "sites", "id", (q) => q.eq("company_id", companyId));
  if (sitesRes.error) {
    const error = `quotes 조회 실패 (sites): ${errText(sitesRes.error)}`;
    return { ...empty, ok: false, error };
  }
  const siteIds = (sitesRes.data || []).map((s: any) => String(s?.id ?? "")).filter(Boolean);
  if (siteIds.length === 0) return empty;

  const rows: any[] = [];
  for (let i = 0; i < siteIds.length; i += QUOTE_SITE_CHUNK) {
    const chunk = siteIds.slice(i, i + QUOTE_SITE_CHUNK);
    const res = await fetchAllRows(db, "quotes", "id, site_id, status, amount, payment_confirmed, invoice_issued", (q) =>
      q.eq("status", "승인").in("site_id", chunk)
    );
    if (res.error) {
      const error = `quotes 조회 실패: ${errText(res.error)}`;
      return { ...empty, ok: false, error };
    }
    for (const q of res.data || []) {
      if (q && q.status === "승인" && (!q.payment_confirmed || !q.invoice_issued)) rows.push(q);
    }
  }

  let totalAmount = 0;
  let unpaidCount = 0;
  let unissuedCount = 0;
  for (const q of rows) {
    totalAmount += Number(q.amount) || 0;
    if (!q.payment_confirmed) unpaidCount++;
    if (!q.invoice_issued) unissuedCount++;
  }
  return { ok: true, count: rows.length, totalAmount, unpaidCount, unissuedCount };
}

/** 3) 이번 달 미착수 현장 수 — /dashboard 의 '미착수 현장' 계산식과 동일 */
async function collectNotStarted(db: Db, companyId: string, today: string) {
  const { y, m } = ymOf(today);
  const [sitesRes, elevRes, unitRes] = await Promise.all([
    fetchAllRows(db, "sites", "id", (q) => q.eq("company_id", companyId)),
    fetchAllRows(db, "elevators", "id, site_id", (q) => q.eq("company_id", companyId)),
    fetchAllRows(db, "site_inspection_units", "elevator_id, year, month, completed", (q) =>
      q.eq("company_id", companyId).eq("year", y).eq("month", m).eq("completed", true)
    ),
  ]);
  const err = sitesRes.error || elevRes.error || unitRes.error;
  if (err) {
    const error = `미착수 집계 조회 실패: ${errText(err)}`;
    return { ok: false, count: 0, error };
  }
  const siteIds = new Set((sitesRes.data || []).map((s: any) => String(s?.id ?? "")).filter(Boolean));
  // 이번 달 완료된 호기 (dashboard: units 중 year===Y && month===M && completed)
  const done = new Set(
    (unitRes.data || [])
      .filter(
        (u: any) =>
          u &&
          Number(u.year) === y &&
          Number(u.month) === m &&
          (u.completed === true || u.completed === "true")
      )
      .map((u: any) => String(u.elevator_id ?? ""))
      .filter(Boolean)
  );
  const stats: Record<string, { total: number; done: number }> = {};
  for (const e of elevRes.data || []) {
    const sid = String(e?.site_id ?? "");
    if (!sid || !siteIds.has(sid)) continue;
    if (!stats[sid]) stats[sid] = { total: 0, done: 0 };
    stats[sid].total++;
    if (done.has(String(e?.id ?? ""))) stats[sid].done++;
  }
  let count = 0;
  for (const sid of Object.keys(stats)) {
    const x = stats[sid];
    if (x.total > 0 && x.done === 0) count++;
  }
  return { ok: true, count };
}

/** 4) 미대응 검사 지적사항 건수 — 기존 lib/pendingDefects.ts 재사용 */
async function collectPendingDefects(db: Db, companyId: string) {
  const res = await loadPendingDefects(db, companyId);
  if (res.error) {
    const error = `safety_inspections 조회 실패: ${errText(res.error)}`;
    return { ok: false, count: 0, error };
  }
  return { ok: true, count: (res.data || []).length };
}

/**
 * 회사 1곳의 주간 요약 4개 숫자 집계.
 * 각 집계는 서로 독립 — 하나가 실패하면 그 항목만 ok:false (문구에서 '—') 로 남고 나머지는 유지된다.
 */
export async function collectWeeklySummary(db: Db, companyId: string, today: string): Promise<WeeklySummaryMetrics> {
  const warnings: string[] = [];
  const [expS, quo, nst, def] = await Promise.allSettled([
    collectExpiring(db, companyId, today),
    collectUnpaidQuotes(db, companyId),
    collectNotStarted(db, companyId, today),
    collectPendingDefects(db, companyId),
  ]);

  const expiring: WeeklySummaryMetrics["expiring"] =
    expS.status === "fulfilled"
      ? expS.value
      : { ok: false, total: 0, expired: 0, soon: 0, noEnd: 0, error: errText(expS.reason) };
  const unpaidQuotes: WeeklySummaryMetrics["unpaidQuotes"] =
    quo.status === "fulfilled"
      ? quo.value
      : { ok: false, count: 0, totalAmount: 0, unpaidCount: 0, unissuedCount: 0, error: errText(quo.reason) };
  const notStarted: WeeklySummaryMetrics["notStarted"] =
    nst.status === "fulfilled" ? nst.value : { ok: false, count: 0, error: errText(nst.reason) };
  const pendingDefects: WeeklySummaryMetrics["pendingDefects"] =
    def.status === "fulfilled" ? def.value : { ok: false, count: 0, error: errText(def.reason) };

  for (const m of [expiring, unpaidQuotes, notStarted, pendingDefects]) {
    if (!m.ok && m.error) warnings.push(m.error);
  }

  return {
    expiring,
    unpaidQuotes,
    notStarted,
    pendingDefects,
    partial: warnings.length > 0,
    warnings,
  };
}

/** 제목용 '12/28' 표기 (월/일, 0 제거) */
export function fmtSlashMonthDay(dateStr: string): string {
  const [, m, d] = String(dateStr || "").split("-");
  if (!m || !d) return "";
  return `${Number(m)}/${Number(d)}`;
}

/** 합계 금액 짧은 표기 — 1,469만원 / 12,340원 */
export function formatWonShort(n: number): string {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v >= 10000) return `${Math.round(v / 10000).toLocaleString("ko-KR")}만원`;
  return `${v.toLocaleString("ko-KR")}원`;
}

/** 푸시 문구 — 제목 1줄 + 본문 1줄(핵심 수치 4개) */
export function buildWeeklySummaryPush(
  metrics: WeeklySummaryMetrics,
  companyName: string,
  today: string
): WeeklySummaryPush {
  const cname = String(companyName || "").trim();
  const cnameSuffix = cname ? ` ${cname}` : "";
  const title = `[주간 요약] ${fmtSlashMonthDay(today)}(${dowKo(today)})${cnameSuffix}`;
  const expPart = metrics.expiring.ok ? `만료임박 ${metrics.expiring.total.toLocaleString("ko-KR")}곳` : "만료임박 —";
  const quotePart = metrics.unpaidQuotes.ok
    ? `미결제 견적 ${metrics.unpaidQuotes.count.toLocaleString("ko-KR")}건(${formatWonShort(metrics.unpaidQuotes.totalAmount)})`
    : "미결제 견적 —";
  const notStartedPart = metrics.notStarted.ok
    ? `미착수 ${metrics.notStarted.count.toLocaleString("ko-KR")}곳`
    : "미착수 —";
  const defectPart = metrics.pendingDefects.ok
    ? `지적 ${metrics.pendingDefects.count.toLocaleString("ko-KR")}건`
    : "지적 —";
  const body = [expPart, quotePart, notStartedPart, defectPart].join(" · ");
  return {
    title,
    body,
    url: WEEKLY_SUMMARY_URL,
    tag: `${WEEKLY_SUMMARY_TAG_PREFIX}${today}`,
  };
}
