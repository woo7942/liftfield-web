// app/api/cron/exam-alerts/route.ts
// ─────────────────────────────────────────────────────────────
// 매일 아침(08:00~08:59 KST) 검사일정 웹 푸시 — Vercel Cron 이 호출한다.
//   GET/POST  Authorization: Bearer $CRON_SECRET   (?dryRun=1 이면 발송 없이 계획만 반환)
//
//  1. KST 오늘 기준 [오늘, 오늘+3] 검사(kind='exam') occurrence 계산 (반복 전개 · 기간 일정은 첫날만)
//  2. 회사 계정(개인 제외 · is_active=false 제외 · 설정 OFF 제외)만
//       팀원 = 본인 팀 검사만 / 관리자 = 회사 전체 요약(팀 미지정 포함)
//  3. inspection_alert_logs 로 중복 방지 — D-3·D-1·D-0 규칙 + D-3 이내 미발송 1차 구제
//  4. 사용자별 하루 1건 묶음 푸시(sendPushToUsers 재사용)
//  5. 성공/실패 로그 기록 · occurrence_date < 오늘-30 자동 삭제 (Free 500MB 보호)
//  6. JSON 요약 { events, users, sent, skipped, failed, ... }
//
//  ※ 테이블(exam_alert_settings / inspection_alert_logs)이 아직 없어도 절대 깨지지 않는다:
//     설정 테이블 없음 → 전원 ON, 로그 테이블 없음 → 중복 방지 없이 발송(경고 포함).
// ─────────────────────────────────────────────────────────────
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendPushToUsers } from "@/lib/sendPush";
import { addDays } from "@/components/inspection-calendar/util";
import {
  buildWeeklySummaryPush,
  collectWeeklySummary,
  isWeeklySummaryDay,
  weeklySummaryEventId,
  WEEKLY_SUMMARY_LOG_MILESTONE,
} from "@/lib/weeklySummary";
import {
  EXAM_LOOKAHEAD_DAYS,
  buildExamPushForUser,
  buildSiteTeamMap,
  collectExamOccurrences,
  isAdminUserRow,
  isExamAlertEligibleUser,
  isMissingColumnError,
  isMissingTableError,
  kstToday,
  occurrencesForUser,
  planAlertsForUser,
  type ExamAlertLog,
  type ExamOccurrence,
  type ExamPushPayload,
  type PlannedAlert,
} from "@/lib/examAlerts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CLEANUP_DAYS = 30;

type UserRow = {
  id: string;
  name?: string;
  team?: string;
  role?: string;
  super_admin?: boolean;
  company_id?: string;
  [key: string]: any;
};

function sbAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}

async function handle(req: NextRequest) {
  const secret = process.env.CRON_SECRET || "";
  const authHeader = req.headers.get("authorization") || "";
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET 환경변수가 설정되지 않았습니다." },
      { status: 503 }
    );
  }
  if (authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const dryParam = (url.searchParams.get("dryRun") || "").toLowerCase();
  const dryRun = dryParam === "1" || dryParam === "true";
  const today = kstToday();
  const nowIso = new Date().toISOString();
  const cutoff = addDays(today, -CLEANUP_DAYS);
  const warnings: string[] = [];

  const sb = sbAdmin();

  // ── 1) 검사 일정 + 현장 팀 맵 ──────────────────────────────
  const evRes = await sb.from("schedule_events").select("*").eq("kind", "exam").limit(5000);
  if (evRes.error) {
    return NextResponse.json(
      { ok: false, error: `schedule_events 조회 실패: ${evRes.error.message || evRes.error}` },
      { status: 500 }
    );
  }

  const siteRes = await sb.from("sites").select("id, team").limit(5000);
  const siteTeams = siteRes.error ? {} : buildSiteTeamMap(siteRes.data || []);
  if (siteRes.error) warnings.push(`sites 조회 실패: ${siteRes.error.message || siteRes.error}`);

  const allOccs = collectExamOccurrences(evRes.data || [], siteTeams, today, EXAM_LOOKAHEAD_DAYS);
  const companyIds = new Set(allOccs.map((o) => o.company_id).filter(Boolean));

  // ── 2) 사용자 (select('*') — 없는 컬럼 42703 방지) ─────────
  const usersRes = await sb.from("users").select("*").limit(5000);
  if (usersRes.error) {
    return NextResponse.json(
      { ok: false, error: `users 조회 실패: ${usersRes.error.message || usersRes.error}` },
      { status: 500 }
    );
  }
  const allUsers: UserRow[] = (usersRes.data || []) as UserRow[];
  const eligibleAll = allUsers.filter(
    (u) => isExamAlertEligibleUser(u) && companyIds.has(String(u.company_id || ""))
  );

  // ── 3) 검사 알림 ON/OFF (테이블 없으면 전원 ON) ─────────────
  let settingsAvailable = true;
  const disabledIds = new Set<string>();
  const setRes = await sb.from("exam_alert_settings").select("*").limit(5000);
  if (setRes.error) {
    if (isMissingTableError(setRes.error) || isMissingColumnError(setRes.error)) {
      settingsAvailable = false;
      warnings.push("exam_alert_settings 테이블 미적용 — 전원 ON 으로 처리");
    } else {
      warnings.push(`exam_alert_settings 조회 실패: ${setRes.error.message || setRes.error}`);
    }
  } else {
    for (const row of setRes.data || []) {
      if (row && row.enabled === false) disabledIds.add(String(row.user_id));
    }
  }
  const eligible = eligibleAll.filter((u) => !disabledIds.has(String(u.id)));
  const disabled = eligibleAll.length - eligible.length;

  // ── 4) 기존 로그 (중복 방지 · 오늘 이후 occurrence 만) ──────
  let logsAvailable = true;
  let logs: ExamAlertLog[] = [];
  const logRes = await sb
    .from("inspection_alert_logs")
    .select("*")
    .gte("occurrence_date", today);
  if (logRes.error) {
    if (isMissingTableError(logRes.error)) {
      logsAvailable = false;
      warnings.push("inspection_alert_logs 테이블 미적용 — 중복 방지·확인 로그 없이 발송");
    } else {
      logsAvailable = false;
      warnings.push(`inspection_alert_logs 조회 실패: ${logRes.error.message || logRes.error}`);
    }
  } else {
    logs = (logRes.data || []) as ExamAlertLog[];
  }

  /** 성공/실패 로그 upsert — error·updated_at 컬럼이 없는 예전 스키마면 빼고 재시도 */
  async function saveLogs(user: UserRow, alerts: PlannedAlert[], patch: { push_sent_at: string | null; error: string | null }) {
    if (!logsAvailable) return;
    const base = alerts.map((a) => ({
      company_id: String(user.company_id || ""),
      user_id: String(user.id),
      event_id: a.occ.event_id,
      occurrence_date: a.occ.occurrence_date,
      milestone: a.milestone,
      push_sent_at: patch.push_sent_at,
      error: patch.error,
      updated_at: nowIso,
    }));
    let res = await sb
      .from("inspection_alert_logs")
      .upsert(base, { onConflict: "user_id,event_id,occurrence_date,milestone" });
    if (res.error && isMissingColumnError(res.error)) {
      const stripped = base.map((r) => {
        const { error: _e, updated_at: _u, ...rest } = r;
        return rest;
      });
      res = await sb
        .from("inspection_alert_logs")
        .upsert(stripped, { onConflict: "user_id,event_id,occurrence_date,milestone" });
    }
    if (res.error) {
      if (isMissingTableError(res.error)) {
        logsAvailable = false;
        warnings.push("inspection_alert_logs 테이블 미적용 — 로그 저장 생략");
      } else {
        warnings.push(`inspection_alert_logs 저장 실패: ${res.error.message || res.error}`);
      }
    }
  }

  // ── 5) 사용자별 계획 · 발송 ────────────────────────────────
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let wouldSend = 0;
  let noSubscription = 0;
  const dryPlans: any[] = [];

  for (const user of eligible) {
    const occs: ExamOccurrence[] = occurrencesForUser(allOccs, user);
    const alerts = planAlertsForUser(occs, logs, String(user.id));
    if (alerts.length === 0) {
      skipped++;
      continue;
    }
    const payload: ExamPushPayload = buildExamPushForUser(user, alerts, today);

    if (dryRun) {
      wouldSend++;
      dryPlans.push({
        user_id: user.id,
        name: user.name || "",
        role: isAdminUserRow(user) ? "admin" : "member",
        team: user.team || "",
        title: payload.title,
        body: payload.body,
        url: payload.url,
        tag: payload.tag,
        alerts: alerts.map((a) => ({
          event_id: a.occ.event_id,
          occurrence_date: a.occ.occurrence_date,
          milestone: a.milestone,
          kind: a.kind,
          d: a.occ.d,
          title: a.occ.title,
          team: a.occ.team_label,
          hogi: a.occ.hogi,
        })),
      });
      continue;
    }

    const res = await sendPushToUsers([String(user.id)], payload);
    if (res.error) {
      failed++;
      await saveLogs(user, alerts, {
        push_sent_at: null,
        error: `push_subscriptions 조회 실패: ${res.error.message || res.error}`,
      });
    } else if (res.sent > 0) {
      sent++;
      await saveLogs(user, alerts, { push_sent_at: nowIso, error: null });
    } else if (res.failed > 0) {
      failed++;
      await saveLogs(user, alerts, {
        push_sent_at: null,
        error: "웹 푸시 발송 실패 (구독 응답 오류)",
      });
    } else {
      // 구독 기기가 없는 사용자 — 앱 안 알림(벨·배너)은 그대로 뜬다. 로그를 남기지 않아
      // 나중에 같은 날 재실행하거나 구독을 등록하면 그 실행에서 보낼 수 있다.
      skipped++;
      noSubscription++;
    }
  }

  // ── 6) 오래된 로그 정리 (실행 시에만) ──────────────────────
  let cleaned = 0;
  if (!dryRun && logsAvailable) {
    try {
      const del = await sb
        .from("inspection_alert_logs")
        .delete()
        .lt("occurrence_date", cutoff)
        .select("id");
      if (del.error) {
        if (isMissingTableError(del.error)) logsAvailable = false;
        else warnings.push(`오래된 로그 정리 실패: ${del.error.message || del.error}`);
      } else {
        cleaned = (del.data || []).length;
      }
    } catch (e: any) {
      warnings.push(`오래된 로그 정리 예외: ${e?.message || e}`);
    }
  }

  const teamless = allOccs.filter((o) => !o.team).length;

  // ── 7) 월요일 주간 경영 요약 (관리자 · 기존 검사 알림과 격리) ─────
  //   · KST 월요일이면 발송, weeklyDryRun=1 이면 요일과 무관하게 읽기 전용 시뮬레이션.
  //   · dryRun=1 또는 weeklyDryRun=1 이면 절대 발송하지 않는다.
  //   · 이 블록의 어떤 오류도 위의 검사일정 알림 결과(sent/failed/…)를 바꾸지 않는다.
  const weeklyParam = (url.searchParams.get("weeklyDryRun") || "").toLowerCase();
  const weeklyDryRun = weeklyParam === "1" || weeklyParam === "true";
  const weeklyIsMonday = isWeeklySummaryDay(today);
  const weeklyDue = weeklyIsMonday || weeklyDryRun;
  const weeklyReadOnly = dryRun || weeklyDryRun;
  const weeklyEventId = weeklySummaryEventId(today);
  const weekly: any = {
    isMonday: weeklyIsMonday,
    due: weeklyDue,
    dryRun: weeklyReadOnly,
    admins: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    wouldSend: 0,
    alreadySent: 0,
    noSubscription: 0,
    warnings: [],
    plans: weeklyReadOnly && weeklyDue ? [] : undefined,
  };

  if (weeklyDue) {
    try {
      const weeklyAdmins = allUsers.filter(
        (u) => isExamAlertEligibleUser(u) && isAdminUserRow(u) && !disabledIds.has(String(u.id))
      );
      weekly.admins = weeklyAdmins.length;
      const byCompany: Record<string, UserRow[]> = {};
      for (const u of weeklyAdmins) {
        const cid = String(u.company_id || "");
        if (!cid) continue;
        (byCompany[cid] = byCompany[cid] || []).push(u);
      }

      /** 주간 요약 로그 — 기존 inspection_alert_logs 에 같은 event_id 행으로 남겨 중복 발송 방지 (새 테이블 없음) */
      const saveWeeklyLog = async (user: UserRow, patch: { push_sent_at: string | null; error: string | null }) => {
        if (!logsAvailable) return;
        const row: any = {
          company_id: String(user.company_id || ""),
          user_id: String(user.id),
          event_id: weeklyEventId,
          occurrence_date: today,
          milestone: WEEKLY_SUMMARY_LOG_MILESTONE,
          push_sent_at: patch.push_sent_at,
          error: patch.error,
          updated_at: nowIso,
        };
        let res = await sb
          .from("inspection_alert_logs")
          .upsert(row, { onConflict: "user_id,event_id,occurrence_date,milestone" });
        if (res.error && isMissingColumnError(res.error)) {
          const { error: _e, updated_at: _u, ...rest } = row;
          res = await sb
            .from("inspection_alert_logs")
            .upsert(rest, { onConflict: "user_id,event_id,occurrence_date,milestone" });
        }
        if (res.error) {
          if (isMissingTableError(res.error)) {
            logsAvailable = false;
            weekly.warnings.push("inspection_alert_logs 테이블 미적용 — 주간 요약 로그 저장 생략");
          } else {
            weekly.warnings.push(`주간 요약 로그 저장 실패: ${res.error.message || res.error}`);
          }
        }
      };

      for (const [cid, list] of Object.entries(byCompany)) {
        try {
          const companyName = String(
            list.find((u) => u.company_display_name)?.company_display_name ||
              list[0].company_display_name ||
              list[0].company_name ||
              ""
          );
          const metrics = await collectWeeklySummary(sb as any, cid, today);
          const payload = buildWeeklySummaryPush(metrics, companyName, today);

          for (const user of list) {
            const delivered =
              logsAvailable &&
              logs.some(
                (l) =>
                  String(l.user_id) === String(user.id) &&
                  String(l.event_id) === weeklyEventId &&
                  (!!l.push_sent_at || !!l.read_at)
              );
            if (delivered) {
              weekly.alreadySent++;
              weekly.skipped++;
              continue;
            }

            if (weeklyReadOnly) {
              weekly.wouldSend++;
              weekly.plans.push({
                user_id: user.id,
                name: user.name || "",
                company_id: cid,
                company_name: companyName,
                ...payload,
                metrics,
              });
              continue;
            }

            const wres = await sendPushToUsers([String(user.id)], payload);
            if (wres.error) {
              weekly.failed++;
              await saveWeeklyLog(user, {
                push_sent_at: null,
                error: `push_subscriptions 조회 실패: ${wres.error.message || wres.error}`,
              });
            } else if (wres.sent > 0) {
              weekly.sent++;
              await saveWeeklyLog(user, { push_sent_at: nowIso, error: null });
            } else if (wres.failed > 0) {
              weekly.failed++;
              await saveWeeklyLog(user, {
                push_sent_at: null,
                error: "웹 푸시 발송 실패 (구독 응답 오류)",
              });
            } else {
              weekly.skipped++;
              weekly.noSubscription++;
            }
          }
        } catch (e: any) {
          weekly.warnings.push(`주간 요약 생성 실패(${cid}): ${e?.message || e}`);
        }
      }
    } catch (e: any) {
      weekly.warnings.push(`주간 요약 예외: ${e?.message || e}`);
    }
  }

  // ── Phase 3 API 키 유지보수 훅 (새 크론 없이 편승) ──────────────
  //   · 재시도 예약이 도래한 Webhook 발송 건 재시도(1/5/30분 · 최대 4회)
  //   · api_audit_logs 90일 · webhook_deliveries 30일 지난 행 정리
  let apiMaintenance: any = null;
  try {
    const { runApiMaintenance } = await import("@/lib/api-keys/maintenance");
    apiMaintenance = await runApiMaintenance(sb);
  } catch (e: any) {
    warnings.push(`API 유지보수 훅 실패: ${e?.message || e}`);
    apiMaintenance = { error: e?.message || String(e) };
  }

  // ── API 키 만료 D-7 ~ D-0 알림 (같은 일일 크론에 편승 · 실패해도 본 크론 결과는 그대로) ──
  //   · 관리자 키: 소유자 + 같은 회사 활성 관리자 / 현장 키: 팀원 본인 + 같은 회사 활성 관리자
  //   · 하루 같은 키·같은 수신자 1회만 (api_audit_logs action='key.expiry_alert') · dryRun=1 이면 발송 없이 계획만
  let apiKeyAlerts: any = null;
  try {
    const { runApiKeyExpiryAlerts } = await import("@/lib/api-keys/expiryAlerts");
    apiKeyAlerts = await runApiKeyExpiryAlerts(sb, { dryRun, nowMs: Date.now() });
  } catch (e: any) {
    warnings.push(`API 키 만료 알림 훅 실패: ${e?.message || e}`);
    apiKeyAlerts = { error: e?.message || String(e) };
  }

  return NextResponse.json({
    ok: true,
    dryRun,
    today,
    cutoff,
    events: allOccs.length,
    users: eligible.length,
    sent,
    skipped,
    failed,
    wouldSend,
    disabled,
    noSubscription,
    teamless,
    cleaned,
    logsAvailable,
    settingsAvailable,
    warnings,
    plans: dryRun ? dryPlans : undefined,
    weekly,
    apiMaintenance,
    apiKeyAlerts,
  });
}

export async function GET(req: NextRequest) {
  try {
    return await handle(req);
  } catch (e: any) {
    console.error("exam-alerts cron error:", e);
    return NextResponse.json({ ok: false, error: e?.message || "internal error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    return await handle(req);
  } catch (e: any) {
    console.error("exam-alerts cron error:", e);
    return NextResponse.json({ ok: false, error: e?.message || "internal error" }, { status: 500 });
  }
}
