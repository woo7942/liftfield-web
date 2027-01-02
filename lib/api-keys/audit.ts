// lib/api-keys/audit.ts
// api_audit_logs 기록 — 실패해도 본 응답은 깨지지 않게 예외를 삼킨다.
// 평문 키·민감 필드(password/access_code/email 등)는 절대 남기지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js';
import { after, type NextRequest } from 'next/server';
import type { ExtCtx } from './auth';

export type AuditSource = 'api' | 'admin_ui' | 'subscription' | 'auth_fail';

export type AuditRow = {
  company_id: string;
  key_id?: string | null;
  key_role?: string | null;
  key_prefix?: string | null;
  key_last4?: string | null;
  actor_user_id?: string | null;
  actor_name?: string | null;
  source: AuditSource;
  action: string;
  method?: string | null;
  endpoint?: string | null;
  team_name?: string | null;
  dry_run?: boolean;
  target_type?: string | null;
  target_id?: string | null;
  status_code: number;
  duration_ms?: number | null;
  error_code?: string | null;
  ip?: string | null;
  user_agent?: string | null;
  snapshot_before?: unknown;
  snapshot_after?: unknown;
  undoable?: boolean;
  undo_of_log_id?: number | null;
};

export function clientMeta(req: NextRequest): { ip: string | null; userAgent: string | null } {
  const fwd = req.headers.get('x-forwarded-for') || '';
  const ip = (fwd.split(',')[0] || req.headers.get('x-real-ip') || '').trim() || null;
  const ua = (req.headers.get('user-agent') || '').trim().slice(0, 300) || null;
  return { ip, userAgent: ua };
}

/** 010-1234-5678 → 010-****-5678 (그 밖 형식은 가운데 가림) */
export function maskPhone(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 10) {
    const head = digits.slice(0, 3);
    const tail = digits.slice(-4);
    return `${head}-****-${tail}`;
  }
  if (digits.length >= 7) return `${digits.slice(0, 2)}-****-${digits.slice(-2)}`;
  return '****';
}

export async function writeAudit(supabase: SupabaseClient, row: AuditRow): Promise<void> {
  try {
    const payload: Record<string, unknown> = { ...row };
    if (payload.dry_run === undefined) delete payload.dry_run;
    const { error } = await supabase.from('api_audit_logs').insert(payload);
    if (error) console.warn('[api-keys] audit insert 실패:', error.message);
  } catch (e: any) {
    console.warn('[api-keys] audit insert 예외:', e?.message || e);
  }
}

export type FinishAuditArgs = {
  status_code: number;
  error_code?: string | null;
  target_type?: string | null;
  target_id?: string | null;
  snapshot_before?: unknown;
  snapshot_after?: unknown;
  undoable?: boolean;
  action?: string;
  dry_run?: boolean;
  undo_of_log_id?: number | null;
};

/** 외부 API 호출 성공/실패 마무리 감사 + last_used_at 갱신
 *  · 감사 INSERT 와 last_used_at UPDATE 는 서로 독립이라 병렬로 보낸다(왕복 1회). */
export async function finishAudit(ctx: ExtCtx, args: FinishAuditArgs): Promise<void> {
  const duration = Date.now() - ctx.startedAt;
  const auditP = writeAudit(ctx.supabase, {
    company_id: ctx.companyId,
    key_id: ctx.key.id,
    key_role: ctx.role,
    key_prefix: ctx.key.key_prefix,
    key_last4: ctx.key.key_last4,
    actor_user_id: ctx.actorUserId,
    actor_name: ctx.actorName,
    source: 'api',
    action: args.action || ctx.tool.name,
    method: ctx.method,
    endpoint: ctx.endpoint,
    team_name: ctx.teamName,
    dry_run: args.dry_run === true,
    target_type: args.target_type ?? null,
    target_id: args.target_id != null ? String(args.target_id) : null,
    status_code: args.status_code,
    duration_ms: duration,
    error_code: args.error_code ?? null,
    ip: ctx.ip,
    user_agent: ctx.userAgent,
    snapshot_before: args.snapshot_before ?? null,
    snapshot_after: args.snapshot_after ?? null,
    undoable: args.undoable === true,
    undo_of_log_id: args.undo_of_log_id ?? null,
  });
  const touchP = (async () => {
    try {
      await ctx.supabase.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', ctx.key.id);
    } catch {
      /* last_used_at 갱신 실패는 응답에 영향을 주지 않는다 */
    }
  })();
  await Promise.all([auditP, touchP]);
}

/** 응답을 돌려준 **뒤에** 마무리 감사 + last_used_at 갱신(Next after() → Vercel waitUntil).
 *  · 응답 경로에서 왕복 1회를 없앤다 — 기록은 그대로 남는다(유실 0).
 *  · Next 요청 컨텍스트 밖(단위 테스트 등)에서는 즉시 실행한다. */
export function queueAudit(ctx: ExtCtx, args: FinishAuditArgs): void {
  const task = async (): Promise<void> => {
    try {
      await finishAudit(ctx, args);
    } catch (e: any) {
      console.warn('[api-keys] 마무리 감사 예외:', e?.message || e);
    }
  };
  try {
    after(() => task());
  } catch {
    void task();
  }
}
