// lib/examAlerts.ts
// ─────────────────────────────────────────────────────────────
// 검사일정 알림(B안) 공용 순수 모듈 — 서버(cron) · 클라이언트(벨·시트·배너)가 같은 규칙을 쓴다.
//
//  · 날짜는 항상 KST(Asia/Seoul) 기준 'YYYY-MM-DD' 로 계산한다 (서버 UTC·기기 시간대 무관).
//  · 대상: schedule_events.kind = 'exam' 을 [오늘, 오늘+3] 범위로 전개(반복은 expandOccurrences).
//    기간 일정은 첫날(start)만 알림 — D-day 는 occurrence 의 시작일 기준.
//  · 팀 판정: ev.team(비어 있지 않으면) || sites.team[ev.site_id]  (ScheduleTab 과 같은 규칙)
//  · 마일스톤: D-3 · D-1 · D-0 (3회) + 보완 규칙(D-3 이내인데 발송·확인 기록이 없으면 1차 알림 구제)
//  · 수신자: 팀원 = 본인 팀 검사만 / 관리자(role='admin' 또는 super_admin) = 회사 전체 요약(팀원 상세와 중복 금지)
//            팀 미지정 일정은 관리자 요약에만 '(팀 미지정)' 으로 포함. 개인 계정 제외.
// ─────────────────────────────────────────────────────────────

import { addDays, daysBetween, dowOf, expandOccurrences } from "@/components/inspection-calendar/util";
import { decodeHtmlEntities } from "@/lib/html-entities";

export const EXAM_KST_TZ = "Asia/Seoul";
export const EXAM_LOOKAHEAD_DAYS = 3;
/** 규칙 발송일(오늘 기준 남은 일수) — D-3 · D-1 · 당일 */
export const EXAM_RULE_DAYS: readonly number[] = [3, 1, 0];
export const EXAM_MILESTONES = ["D-3", "D-2", "D-1", "D-0"] as const;
export type ExamMilestone = (typeof EXAM_MILESTONES)[number];

export const EXAM_UNASSIGNED_TEAM_LABEL = "(팀 미지정)";
export const EXAM_SETTING_LS_KEY = "lf_exam_alert_enabled_v1";
export const EXAM_ACK_LS_KEY = "lf_exam_ack_v1";
export const EXAM_SETTING_EVENT = "lf-exam-alert-setting";

const KST_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: EXAM_KST_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** KST 기준 오늘 'YYYY-MM-DD' (Date 의 로컬 시간대와 무관) */
export function kstToday(now: Date = new Date()): string {
  const parts = KST_DATE_FMT.formatToParts(now);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value || "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** 'YYYY-MM-DD' → 연/월 숫자 */
export function ymOf(dateStr: string): { y: number; m: number } {
  const [y, m] = String(dateStr || "").split("-").map(Number);
  return { y: y || 1970, m: m || 1 };
}

/** 달력 링크 — 그 달의 점검 일정 캘린더로 이동 */
export function scheduleUrlForDate(dateStr: string): string {
  const { y, m } = ymOf(dateStr);
  return `/inspection/schedule?y=${y}&m=${m}`;
}

/** '12.31' 표기 */
export function fmtMonthDay(dateStr: string): string {
  const [, m, d] = String(dateStr || "").split("-");
  if (!m || !d) return "";
  return `${Number(m)}.${Number(d)}`;
}

export function dowKo(dateStr: string): string {
  return ["일", "월", "화", "수", "목", "금", "토"][dowOf(dateStr)] || "";
}

export function milestoneOfDays(d: number): ExamMilestone {
  const v = Math.max(0, Math.min(3, Math.trunc(d)));
  return (`D-${v}` as ExamMilestone);
}

/** '오늘' · '내일' · '2일 뒤' · '3일 뒤' */
export function dayLabel(d: number): string {
  if (d <= 0) return "오늘";
  if (d === 1) return "내일";
  return `${d}일 뒤`;
}

/** 칩 라벨 — 오늘 또는 D-n */
export function chipLabel(d: number): string {
  return d <= 0 ? "오늘" : `D-${d}`;
}

/** 칩 색 — D-1·오늘(빨강) / D-2·D-3(앰버) */
export function chipTone(d: number): "red" | "amber" {
  return d <= 1 ? "red" : "amber";
}

// ── 사용자 판정 (lib/account.ts 는 supabase 브라우저 클라이언트를 import 하므로 여기서 직접 판정) ──
export function isPersonalUserRow(u: any): boolean {
  if (!u) return false;
  if (u.account_type === "personal" || u.account_type === "company") return u.account_type === "personal";
  return u.subscription_plan === "personal";
}

export function isAdminUserRow(u: any): boolean {
  if (!u) return false;
  return u.role === "admin" || u.super_admin === true;
}

/** users 행에서 검사 알림을 받을 수 있는 회사 계정인지 */
export function isExamAlertEligibleUser(u: any): boolean {
  if (!u || !u.id) return false;
  if (u.is_active === false) return false;
  if (isPersonalUserRow(u)) return false;
  if (!u.company_id) return false;
  return true;
}

// ── 일정 정규화 ─────────────────────────────────────────────
export type ExamPlan = { date: string; elevator_ids: string[]; labels: string[] };

export type ExamEventRecord = {
  id: string;
  company_id: string;
  title: string;
  start_date: string;
  end_date: string;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  site_id: string;
  site_name: string;
  team: string; // ev.team 원본(trim)
  elevator_id: string | null;
  repeat_rule: string;
  repeat_until: string | null;
  plans: ExamPlan[];
  grouped: boolean;
};

function normTime(v: any): string | null {
  if (!v) return null;
  const s = String(v).trim();
  return s ? s.slice(0, 5) : null;
}

function normPlans(row: any, fallbackDate: string): ExamPlan[] {
  const raw = Array.isArray(row?.day_plans) ? row.day_plans : [];
  return raw.map((j: any) => ({
    date: String(j?.date || fallbackDate),
    elevator_ids: Array.isArray(j?.ids)
      ? j.ids.map(String)
      : Array.isArray(j?.elevator_ids)
        ? j.elevator_ids.map(String)
        : [],
    labels: Array.isArray(j?.labels) ? j.labels.map(String) : [],
  }));
}

/**
 * schedule_events 행들을 알림용 이벤트로 정리.
 *  · ScheduleTab.mergeGroups 와 같은 규칙으로 group_key 묶음(날짜별 배정)을 하나의 기간 일정으로 합친다.
 *  · kind 가 있는데 'exam' 이 아니면 제외(방어).
 */
export function mergeExamRecords(rows: any[]): ExamEventRecord[] {
  const plain: any[] = [];
  const groups: Record<string, any[]> = {};
  for (const r of rows || []) {
    if (!r || !r.start_date) continue;
    if (r.kind && String(r.kind) !== "exam") continue;
    const gk = r.group_key ? String(r.group_key) : "";
    if (gk) (groups[gk] = groups[gk] || []).push(r);
    else plain.push(r);
  }

  const out: ExamEventRecord[] = [];

  for (const r of plain) {
    const start = String(r.start_date);
    const end = r.end_date && String(r.end_date) >= start ? String(r.end_date) : start;
    out.push({
      id: String(r.id ?? `${start}|${r.title || ""}`),
      company_id: String(r.company_id || ""),
      title: String(r.title || "").trim(),
      start_date: start,
      end_date: end,
      all_day: r.all_day !== false,
      start_time: normTime(r.start_time),
      end_time: normTime(r.end_time),
      site_id: r.site_id ? String(r.site_id) : "",
      site_name: String(r.site_name || "").trim(),
      team: String(r.team || "").trim(),
      elevator_id: r.elevator_id != null && String(r.elevator_id).trim() !== "" ? String(r.elevator_id) : null,
      repeat_rule: String(r.repeat_rule || "none"),
      repeat_until: r.repeat_until ? String(r.repeat_until) : null,
      plans: normPlans(r, start),
      grouped: false,
    });
  }

  for (const [key, list] of Object.entries(groups)) {
    const sorted = [...list].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
    const first = sorted[0];
    const dates = sorted.map((r) => String(r.start_date)).sort();
    const plans: ExamPlan[] = sorted.map((r) => {
      const j = Array.isArray(r.day_plans) ? r.day_plans[0] : null;
      const elevatorIds = Array.isArray(j?.ids)
        ? j.ids.map(String)
        : r.elevator_id
          ? String(r.elevator_id).split(",").map((s) => s.trim()).filter(Boolean)
          : [];
      const labels = Array.isArray(j?.labels) ? j.labels.map(String) : [];
      return { date: String(r.start_date), elevator_ids: elevatorIds, labels };
    });
    const allCount = plans.reduce((a, p) => a + p.elevator_ids.length, 0);
    out.push({
      id: key,
      company_id: String(first.company_id || ""),
      title: String(first.title || "").trim(),
      start_date: dates[0],
      end_date: dates[dates.length - 1],
      all_day: first.all_day !== false,
      start_time: normTime(first.start_time),
      end_time: normTime(first.end_time),
      site_id: first.site_id ? String(first.site_id) : "",
      site_name: String(first.site_name || "").trim(),
      team: String(first.team || "").trim(),
      elevator_id: allCount ? String(allCount) : null,
      repeat_rule: String(first.repeat_rule || "none"),
      repeat_until: first.repeat_until ? String(first.repeat_until) : null,
      plans,
      grouped: true,
    });
  }

  return out;
}

export function examTimeLabel(ev: Pick<ExamEventRecord, "all_day" | "start_time" | "end_time">): string {
  if (ev.all_day === false) {
    const a = ev.start_time || "";
    const b = ev.end_time || "";
    if (a && b) return a === b ? a : `${a} ~ ${b}`;
    if (a || b) return a || b;
  }
  return "";
}

function hogiOf(ev: ExamEventRecord, occurrenceDate: string): string {
  // 호기 라벨은 elevators.dong 에서 만들어져 'R&amp;D동 9호기' 처럼 엔티티가 섞일 수 있다 → 표시 전에 되돌린다
  let raw = "";
  if (ev.plans.length > 0) {
    const plan = ev.plans.find((p) => p.date === occurrenceDate) || ev.plans[0];
    if (plan?.labels?.length) raw = plan.labels.join(", ");
    else if (plan?.elevator_ids?.length) raw = plan.elevator_ids.join(", ");
  }
  // 묶음(grouped)의 elevator_id 는 '대수' 라서 호기 표기로 쓰지 않는다.
  if (!raw && !ev.grouped && ev.elevator_id && !/^\d+$/.test(ev.elevator_id)) raw = ev.elevator_id;
  return decodeHtmlEntities(raw);
}

// ── 다가오는 검사 occurrence ────────────────────────────────
export type ExamOccurrence = {
  event_id: string;
  company_id: string;
  occurrence_date: string;
  /** 오늘(KST) 기준 남은 일수 0..3 */
  d: number;
  /** 오늘 시점의 단계 라벨 (D-0..D-3) */
  milestone: ExamMilestone;
  title: string;
  site_id: string;
  site_name: string;
  /** 화면 표시용 현장명(없으면 제목) */
  site_label: string;
  /** ev.team || sites.team[ev.site_id] (없으면 '') */
  team: string;
  team_label: string; // 팀 또는 '(팀 미지정)'
  hogi: string;
  time_label: string;
  all_day: boolean;
  /** occurrence 첫날의 달력 링크 */
  schedule_url: string;
  month: { y: number; m: number };
};

/**
 * schedule_events 행 → 오늘부터 windowDays(기본 3)일 안의 검사 occurrence 목록.
 *  · 반복 일정은 expandOccurrences 로 전개, 기간 일정은 첫날(occ.start)만.
 *  · 팀 = ev.team(비어 있지 않으면) || sites.team[ev.site_id].
 */
export function collectExamOccurrences(
  rows: any[],
  siteTeams: Record<string, string>,
  today: string,
  windowDays: number = EXAM_LOOKAHEAD_DAYS
): ExamOccurrence[] {
  const rangeEnd = addDays(today, windowDays);
  const events = mergeExamRecords(rows);
  const out: ExamOccurrence[] = [];

  for (const ev of events) {
    let occs: { ev: any; start: string; end: string; key: string }[] = [];
    try {
      occs = expandOccurrences(ev as any, today, rangeEnd);
    } catch {
      occs = [];
    }
    for (const occ of occs) {
      const date = occ.start;
      if (!date || date < today || date > rangeEnd) continue; // 기간 일정은 첫날만
      const d = daysBetween(today, date);
      if (d < 0 || d > windowDays) continue;
      const team = ev.team || siteTeams[ev.site_id] || "";
      const month = ymOf(date);
      const title = decodeHtmlEntities(ev.title || (ev.site_name ? `${ev.site_name} 검사` : "검사 일정"));
      const siteName = decodeHtmlEntities(ev.site_name);
      out.push({
        event_id: ev.id,
        company_id: ev.company_id,
        occurrence_date: date,
        d,
        milestone: milestoneOfDays(d),
        title,
        site_id: ev.site_id,
        site_name: siteName,
        site_label: siteName || title,
        team,
        team_label: team || EXAM_UNASSIGNED_TEAM_LABEL,
        hogi: hogiOf(ev, date),
        time_label: examTimeLabel(ev),
        all_day: ev.all_day,
        schedule_url: scheduleUrlForDate(date),
        month,
      });
    }
  }

  out.sort(
    (a, b) =>
      a.occurrence_date.localeCompare(b.occurrence_date) ||
      a.title.localeCompare(b.title, "ko") ||
      a.event_id.localeCompare(b.event_id)
  );
  return out;
}

export function buildSiteTeamMap(siteRows: any[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of siteRows || []) {
    if (!s?.id) continue;
    const t = String(s.team || "").trim();
    if (t) map[String(s.id)] = t;
  }
  return map;
}

/** 사용자 화면/푸시에 보여줄 occurrence — 관리자는 전체(팀 미지정 포함), 팀원은 본인 팀만 */
export function occurrencesForUser(occs: ExamOccurrence[], user: any): ExamOccurrence[] {
  if (!user) return [];
  const cid = user.company_id ? String(user.company_id) : "";
  const inCompany = cid ? occs.filter((o) => o.company_id === cid) : occs;
  if (isAdminUserRow(user)) return inCompany;
  const team = String(user.team || "").trim();
  if (!team) return [];
  return inCompany.filter((o) => o.team === team);
}

// ── 확인(읽음) 키 ───────────────────────────────────────────
export function ackKeyOf(item: Pick<ExamOccurrence, "event_id" | "occurrence_date" | "milestone">): string {
  return `${item.event_id}|${item.occurrence_date}|${item.milestone}`;
}

export function logKeyOf(row: { event_id: any; occurrence_date: any; milestone: any }): string {
  return `${row.event_id}|${row.occurrence_date}|${row.milestone}`;
}

// ── 발송 계획 (cron · dedupe) ───────────────────────────────
export type ExamAlertLog = {
  user_id: string;
  event_id: string;
  occurrence_date: string;
  milestone: string;
  push_sent_at?: string | null;
  read_at?: string | null;
  error?: string | null;
};

export type PlannedAlert = {
  occ: ExamOccurrence;
  milestone: ExamMilestone;
  kind: "rule" | "rescue";
};

/**
 * 한 사용자에게 오늘 보낼 알림 목록 계산.
 *  · 규칙: d ∈ {3,1,0} → 그 마일스톤이 아직 전송·확인되지 않았을 때
 *  · 보완(구제): 규칙 첫 단계(D-3)보다 늦은 d ≤ 3 인데 그 일정·날짜에 전송/확인이 하나도 없으면 1차 알림
 *    (예: 월요일 08:30 동기화로 새로 잡힌 D-2 일정 → 다음 아침 바로 알림)
 *  · 전송(push_sent_at) 또는 확인(read_at) 이 있는 마일스톤은 다시 보내지 않는다.
 *  · error 만 남은 실패 행(push_sent_at·read_at 모두 null)은 다음 실행에서 재시도한다.
 */
export function planAlertsForUser(occs: ExamOccurrence[], logs: ExamAlertLog[], userId: string): PlannedAlert[] {
  const mine = (logs || []).filter((l) => l.user_id === userId);
  const out: PlannedAlert[] = [];
  for (const occ of occs) {
    const rows = mine.filter((l) => l.event_id === occ.event_id && l.occurrence_date === occ.occurrence_date);
    const delivered = new Set(rows.filter((r) => r.push_sent_at || r.read_at).map((r) => String(r.milestone)));
    const anyDelivered = rows.some((r) => r.push_sent_at || r.read_at);
    const d = occ.d;
    const ms = milestoneOfDays(d);
    if (EXAM_RULE_DAYS.includes(d)) {
      if (!delivered.has(ms)) out.push({ occ, milestone: ms, kind: "rule" });
    } else if (d >= 0 && d <= EXAM_LOOKAHEAD_DAYS && d < EXAM_RULE_DAYS[0] && !anyDelivered) {
      out.push({ occ, milestone: ms, kind: "rescue" });
    }
  }
  out.sort(
    (a, b) =>
      a.occ.d - b.occ.d ||
      a.occ.title.localeCompare(b.occ.title, "ko") ||
      a.milestone.localeCompare(b.milestone)
  );
  return out;
}

// ── 푸시 문구 ───────────────────────────────────────────────
export type ExamPushPayload = { title: string; body: string; url: string; tag: string };

function shortTitle(occ: ExamOccurrence): string {
  return occ.title.replace(/\s+/g, " ").trim();
}

function itemLine(occ: ExamOccurrence): string {
  const bits = [shortTitle(occ)];
  if (occ.hogi) bits.push(`(${occ.hogi})`);
  return bits.join(" ");
}

function urlsFor(planned: PlannedAlert[]): string {
  const first = planned[0]?.occ;
  return first ? scheduleUrlForDate(first.occurrence_date) : "/inspection/schedule";
}

/** 팀원용 — 내 팀 검사 일정을 하루 1건 푸시로 묶음 */
export function buildMemberPush(
  team: string,
  planned: PlannedAlert[],
  today: string
): ExamPushPayload {
  const counts = new Map<number, number>();
  for (const p of planned) counts.set(p.occ.d, (counts.get(p.occ.d) || 0) + 1);
  const parts = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([d, n]) => `${dayLabel(d)} ${n}건`);
  const title = `🔔 검사 알림 · ${parts.join(" · ")}`;

  const lines = planned.slice(0, 3).map((p) => `${dayLabel(p.occ.d)}: ${itemLine(p.occ)}`);
  let body = lines.join(" / ");
  if (planned.length > 3) body += ` 외 ${planned.length - 3}건`;

  const tagTeam = (team || "myteam").replace(/\s+/g, "");
  return {
    title,
    body,
    url: urlsFor(planned),
    tag: `exam-team-${tagTeam}-${today}`,
  };
}

/** 관리자용 — 회사 전체를 팀별로 요약해 하루 1건 푸시 */
export function buildAdminPush(planned: PlannedAlert[], today: string): ExamPushPayload {
  const counts = new Map<number, number>();
  for (const p of planned) counts.set(p.occ.d, (counts.get(p.occ.d) || 0) + 1);
  const parts = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([d, n]) => (d === 0 ? `오늘 ${n}건` : `D-${d} ${n}건`));
  const title = `📊 검사 요약 · ${parts.join(" · ")}`;

  const lines = planned
    .slice(0, 3)
    .map((p) => `${p.occ.team_label} ${shortTitle(p.occ)}(${chipLabel(p.occ.d)})`);
  let body = lines.join(" · ");
  if (planned.length > 3) body += ` 외 ${planned.length - 3}건`;

  return {
    title,
    body,
    url: urlsFor(planned),
    tag: `exam-admin-${today}`,
  };
}

export function buildExamPushForUser(user: any, planned: PlannedAlert[], today: string): ExamPushPayload {
  if (isAdminUserRow(user)) return buildAdminPush(planned, today);
  return buildMemberPush(String(user.team || ""), planned, today);
}

/** 팀별 요약 문자열(배너·드라이런용): [{team, label, count}] */
export function teamSummaryOf(occs: ExamOccurrence[]): { team: string; label: string; count: number }[] {
  const map = new Map<string, number>();
  for (const o of occs) map.set(o.team_label, (map.get(o.team_label) || 0) + 1);
  return [...map.entries()]
    .sort((a, b) => (a[0] === EXAM_UNASSIGNED_TEAM_LABEL ? 1 : 0) - (b[0] === EXAM_UNASSIGNED_TEAM_LABEL ? 1 : 0) || a[0].localeCompare(b[0], "ko"))
    .map(([label, count]) => ({ team: label === EXAM_UNASSIGNED_TEAM_LABEL ? "" : label, label, count }));
}

// ── 스키마 오류 판별 (테이블/컬럼 미적용 fallback) ─────────
export function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`;
  if (code === "42P01" || code === "PGRST205" || code === "PGRST204") return true;
  return /does not exist|could not find|not find the .* in the schema cache/i.test(text) && /relation|table|schema cache/i.test(text);
}

export function isMissingColumnError(err: any, col?: string): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`;
  if (!(code === "42703" || code === "PGRST204" || /does not exist|column/i.test(text))) return false;
  if (col) return new RegExp(col, "i").test(text) || code === "42703" || code === "PGRST204";
  return true;
}
