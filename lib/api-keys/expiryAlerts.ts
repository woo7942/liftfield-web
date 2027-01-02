// lib/api-keys/expiryAlerts.ts
// ─────────────────────────────────────────────────────────────
// API 키 만료 D-7 ~ D-0 자동 알림 — 기존 일일 크론(/api/cron/exam-alerts) 끝에 편승한다(새 크론 0).
//  · 대상: revoked_at IS NULL 이고 expires_at 이 KST 기준 D-7 ~ D-0 인 키
//  · 수신자: 관리자 키 = 소유자 + 같은 회사 활성 관리자 / 현장 키 = 팀원 본인 + 같은 회사 활성 관리자 (둘 다)
//  · 중복 방지: 하루에 같은 키·같은 수신자 1회만 — api_audit_logs 에 action='key.expiry_alert' ·
//    status_code=200(발송 성공) · snapshot_after.alert_date=오늘(KST) 인 행이 있으면 건너뛴다. (DB 스키마 변경 없음)
//  · 구독 기기가 없는 사용자는 기록을 남기지 않아(나중에 구독을 등록하거나 같은 날 재실행하면 보낼 수 있음)
//  · dryRun=true 이면 절대 발송·기록하지 않고 계획만 돌려준다.
//  · 어떤 오류도 크론 본체(검사일정 알림) 결과를 바꾸지 않도록 이 모듈은 결과 객체에 담아 반환한다.
// ─────────────────────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendPushToUsers } from '@/lib/sendPush';
import { kstToday } from '@/lib/examAlerts';
import { writeAudit } from './audit';
import { planKeyExpiryAlerts, type ExpiryKeyInfo, type ExpiryUser } from './expiry';

export const EXPIRY_ALERT_ACTION = 'key.expiry_alert';

type PushFn = (userIds: string[], payload: { title: string; body: string; url: string; tag?: string }) => Promise<{ sent: number; failed: number; error?: any }>;

export type ApiKeyExpiryAlertResult = {
  today: string;
  due_keys: number;
  due_recipients: number;
  sent: number;
  failed: number;
  skipped: number;
  wouldSend: number;
  noSubscription: number;
  alreadySent: number;
  dedupAvailable: boolean;
  warnings: string[];
  plans?: any[];
  error?: string;
};

const KEY_COLS =
  'id, company_id, role, name, key_prefix, key_last4, owner_user_id, owner_name, member_user_id, member_name, team_id, team_name, expires_at, revoked_at';

function parseSnapshot(raw: any): any {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }
  return {};
}

export async function runApiKeyExpiryAlerts(
  supabase: SupabaseClient,
  opts?: { dryRun?: boolean; nowMs?: number; send?: PushFn }
): Promise<ApiKeyExpiryAlertResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const dryRun = opts?.dryRun === true;
  const send: PushFn = opts?.send ?? (sendPushToUsers as unknown as PushFn);
  const today = kstToday(new Date(nowMs));

  const result: ApiKeyExpiryAlertResult = {
    today,
    due_keys: 0,
    due_recipients: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    wouldSend: 0,
    noSubscription: 0,
    alreadySent: 0,
    dedupAvailable: true,
    warnings: [],
  };
  if (dryRun) result.plans = [];

  // ── 1) 폐기되지 않은 키 (expires_at 필터는 순수 함수에서 — 연산자 호환성 위해 JS 필터) ──
  let keyRows: ExpiryKeyInfo[] = [];
  try {
    const { data, error } = await supabase
      .from('api_keys')
      .select(KEY_COLS)
      .is('revoked_at', null)
      .order('expires_at', { ascending: true })
      .limit(5000);
    if (error) {
      result.error = `api_keys 조회 실패: ${error.message || error}`;
      result.warnings.push(result.error);
      return result;
    }
    keyRows = (data || []) as ExpiryKeyInfo[];
  } catch (e: any) {
    result.error = `api_keys 조회 예외: ${e?.message || e}`;
    result.warnings.push(result.error);
    return result;
  }

  // ── 2) 사용자 (활성 관리자·팀원 판정용 — select('*') 로 없는 컬럼 오류 방지) ──
  let users: ExpiryUser[] = [];
  try {
    const { data, error } = await supabase.from('users').select('*').limit(5000);
    if (error) {
      result.error = `users 조회 실패: ${error.message || error}`;
      result.warnings.push(result.error);
      return result;
    }
    users = (data || []) as ExpiryUser[];
  } catch (e: any) {
    result.error = `users 조회 예외: ${e?.message || e}`;
    result.warnings.push(result.error);
    return result;
  }

  // ── 3) 만료 임박 키 · 수신자 계획 (순수 함수) ──
  const plans = planKeyExpiryAlerts(keyRows, users, nowMs);
  result.due_keys = plans.length;
  result.due_recipients = plans.reduce((n, p) => n + p.recipients.length, 0);
  if (plans.length === 0) return result;

  // ── 4) 오늘(KST) 이미 발송 성공한 (키|수신자) 쌍 — api_audit_logs ──
  const sentSet = new Set<string>();
  try {
    const startTodayKst = Date.parse(`${today}T00:00:00+09:00`);
    const sinceIso = new Date(startTodayKst - 86400000).toISOString(); // 시계 오차·경계 여유 1일
    const { data: logRows, error: logErr } = await supabase
      .from('api_audit_logs')
      .select('id, key_id, target_id, actor_user_id, action, status_code, snapshot_after')
      .eq('action', EXPIRY_ALERT_ACTION)
      .gte('created_at', sinceIso)
      .limit(5000);
    if (logErr) {
      result.dedupAvailable = false;
      result.warnings.push(`api_audit_logs 조회 실패(중복 방지 불가 → 발송 보류): ${logErr.message || logErr}`);
      return result;
    }
    for (const r of (logRows || []) as any[]) {
      if (Number(r.status_code) !== 200) continue;
      const snap = parseSnapshot(r.snapshot_after);
      if (String(snap.alert_date || '') !== today) continue;
      const kid = String(r.target_id || r.key_id || '');
      const uid = String(r.actor_user_id || '');
      if (kid && uid) sentSet.add(`${kid}|${uid}`);
    }
  } catch (e: any) {
    result.dedupAvailable = false;
    result.warnings.push(`api_audit_logs 조회 예외(중복 방지 불가 → 발송 보류): ${e?.message || e}`);
    return result;
  }

  // ── 5) 수신자별 발송 ──
  for (const plan of plans) {
    const k = plan.key as any;
    for (const rcpt of plan.recipients) {
      const pair = `${k.id}|${rcpt.id}`;
      if (sentSet.has(pair)) {
        result.alreadySent++;
        continue;
      }
      if (dryRun) {
        result.wouldSend++;
        result.plans!.push({
          key_id: String(k.id),
          key_role: k.role,
          key_name: k.name || '',
          company_id: String(k.company_id || ''),
          key_last4: k.key_last4 || '',
          team_name: k.team_name || '',
          days_left: plan.daysLeft,
          expired: plan.expired,
          recipient_id: rcpt.id,
          recipient_name: rcpt.name,
          recipient_kind: rcpt.kind,
          ...plan.push,
        });
        continue;
      }

      let res: { sent: number; failed: number; error?: any };
      try {
        res = await send([rcpt.id], plan.push);
      } catch (e: any) {
        res = { sent: 0, failed: 1, error: e };
      }

      if (res.error) {
        result.failed++;
        result.warnings.push(`만료 알림 발송 실패(${k.id} → ${rcpt.id}): ${res.error?.message || res.error}`);
        continue; // 실패는 기록하지 않음 → 같은 날 재실행 시 재시도 가능
      }
      if (res.sent > 0) {
        result.sent++;
        sentSet.add(pair);
        await writeAudit(supabase, {
          company_id: String(k.company_id || ''),
          key_id: String(k.id),
          key_role: k.role || null,
          key_prefix: k.key_prefix || null,
          key_last4: k.key_last4 || null,
          actor_user_id: rcpt.id,
          actor_name: rcpt.name || null,
          source: 'subscription',
          action: EXPIRY_ALERT_ACTION,
          method: 'CRON',
          endpoint: '/api/cron/exam-alerts',
          team_name: k.team_name || null,
          target_type: 'api_key',
          target_id: String(k.id),
          status_code: 200,
          snapshot_before: { expires_at: k.expires_at || null },
          snapshot_after: {
            alert_date: today,
            days_left: plan.daysLeft,
            expired: plan.expired,
            recipient_kind: rcpt.kind,
            title: plan.push.title,
            body: plan.push.body,
            url: plan.push.url,
          },
        });
      } else if (res.failed > 0) {
        result.failed++;
        result.warnings.push(`만료 알림 발송 실패(구독 응답 오류 ${k.id} → ${rcpt.id})`);
        // 실패 기록은 남기되 status_code 502 → 중복 방지에는 잡히지 않아 재실행 시 재시도된다
        await writeAudit(supabase, {
          company_id: String(k.company_id || ''),
          key_id: String(k.id),
          key_role: k.role || null,
          key_prefix: k.key_prefix || null,
          key_last4: k.key_last4 || null,
          actor_user_id: rcpt.id,
          actor_name: rcpt.name || null,
          source: 'subscription',
          action: EXPIRY_ALERT_ACTION,
          method: 'CRON',
          endpoint: '/api/cron/exam-alerts',
          team_name: k.team_name || null,
          target_type: 'api_key',
          target_id: String(k.id),
          status_code: 502,
          error_code: 'push_failed',
          snapshot_before: { expires_at: k.expires_at || null },
          snapshot_after: { alert_date: today, days_left: plan.daysLeft, delivered: false, recipient_kind: rcpt.kind },
        });
      } else {
        // 구독 기기 없음 — 기록하지 않아 같은 날 재실행·구독 등록 후 발송 가능
        result.skipped++;
        result.noSubscription++;
      }
    }
  }

  return result;
}
