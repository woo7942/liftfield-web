// lib/api-keys/maintenance.ts
// ─────────────────────────────────────────────────────────────
// API 키 v2 운영 마감(Phase 3) — 기존 일일 크론(/api/cron/exam-alerts) 끝에 편승하는 유지보수 훅
//  1) retryDueWebhooks : 재시도 예약(next_retry_at)이 도래한 Webhook 발송 건 처리(1/5/30분 · 최대 4회)
//  2) cleanupOldApiLogs: api_audit_logs 90일 · webhook_deliveries 30일 지난 행 정리(Free 500MB 보호)
//  · 각 단계는 독립적으로 try/catch — 하나가 실패해도 크론 응답과 다른 단계는 깨지지 않는다.
//  · 새 Vercel 크론을 추가하지 않는다(무료 플랜 크론 1개 유지).
// ─────────────────────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js';
import { retryDueWebhooks } from './webhooks';

export const AUDIT_LOG_RETENTION_DAYS = 90;
export const WEBHOOK_DELIVERY_RETENTION_DAYS = 30;

async function deleteOlderThan(supabase: SupabaseClient, table: string, cutoffIso: string): Promise<{ deleted: number | null; error?: string }> {
  try {
    const { count, error: cErr } = await supabase.from(table).select('id', { count: 'exact', head: true }).lt('created_at', cutoffIso);
    if (cErr) return { deleted: null, error: cErr.message };
    const { error: dErr } = await supabase.from(table).delete().lt('created_at', cutoffIso);
    if (dErr) return { deleted: null, error: dErr.message };
    return { deleted: count ?? null };
  } catch (e: any) {
    return { deleted: null, error: e?.message || String(e) };
  }
}

export async function cleanupOldApiLogs(supabase: SupabaseClient, opts?: { nowMs?: number; auditDays?: number; deliveryDays?: number }) {
  const nowMs = opts?.nowMs ?? Date.now();
  const auditDays = opts?.auditDays ?? AUDIT_LOG_RETENTION_DAYS;
  const deliveryDays = opts?.deliveryDays ?? WEBHOOK_DELIVERY_RETENTION_DAYS;
  const auditCutoff = new Date(nowMs - auditDays * 86400000).toISOString();
  const deliveryCutoff = new Date(nowMs - deliveryDays * 86400000).toISOString();
  const audit = await deleteOlderThan(supabase, 'api_audit_logs', auditCutoff);
  const deliveries = await deleteOlderThan(supabase, 'webhook_deliveries', deliveryCutoff);
  return {
    audit_cutoff: auditCutoff,
    audit_deleted: audit.deleted,
    audit_error: audit.error ?? null,
    delivery_cutoff: deliveryCutoff,
    deliveries_deleted: deliveries.deleted,
    deliveries_error: deliveries.error ?? null,
  };
}

export async function runApiMaintenance(supabase: SupabaseClient, opts?: { nowMs?: number; retryLimit?: number }) {
  let webhooks: unknown = { checked: 0, delivered: 0, retrying: 0, failed: 0, error: null as string | null };
  try {
    const r = await retryDueWebhooks(supabase, { limit: opts?.retryLimit ?? 20, nowMs: opts?.nowMs });
    webhooks = { ...r, error: null };
  } catch (e: any) {
    webhooks = { checked: 0, delivered: 0, retrying: 0, failed: 0, error: e?.message || String(e) };
  }
  let cleanup: unknown = null;
  try {
    cleanup = await cleanupOldApiLogs(supabase, { nowMs: opts?.nowMs });
  } catch (e: any) {
    cleanup = { error: e?.message || String(e) };
  }
  return { webhooks, cleanup };
}
