// PATCH /api/admin/api-keys/webhooks/{id} — URL·이벤트·설명·활성 수정 · DELETE — 삭제(발송 기록 포함)
//  · 같은 회사 관리자만 · 타 회사 id 는 404 (존재 여부 노출 금지)
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { writeAudit } from '@/lib/api-keys/audit';
import { validateWebhookUrl, normalizeEvents, presentWebhookEndpoint, type WebhookEndpointRow } from '@/lib/api-keys/webhooks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;
  if (!UUID_RE.test(id)) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  const { data: curData, error: curErr } = await supabase.from('webhook_endpoints').select('*').eq('id', id).eq('company_id', companyId).maybeSingle();
  if (curErr) return adminError(500, 'webhook_query_failed', 'Webhook 을 확인하지 못했어요.');
  const cur = curData as WebhookEndpointRow | null;
  if (!cur) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return adminError(400, 'invalid_body', '요청 본문이 올바르지 않아요.');

  const upd: Record<string, unknown> = {};
  if (body.url !== undefined) {
    const urlCheck = validateWebhookUrl(body.url);
    if (!urlCheck.ok) return adminError(422, 'invalid_url', urlCheck.reason);
    upd.url = urlCheck.url;
  }
  if (body.events !== undefined) {
    const ev = normalizeEvents(body.events);
    if (!ev.ok) return adminError(422, 'invalid_events', ev.reason);
    upd.events = ev.events;
  }
  if (body.description !== undefined) {
    upd.description = typeof body.description === 'string' ? body.description.trim().slice(0, 80) || null : null;
  }
  if (body.active !== undefined) upd.active = body.active === true;
  if (Object.keys(upd).length === 0) return adminError(422, 'validation_failed', '수정할 값이 없어요.');
  upd.updated_at = new Date().toISOString();

  const { data: upData, error: upErr } = await supabase.from('webhook_endpoints').update(upd).eq('id', id).eq('company_id', companyId).select('*').single();
  if (upErr || !upData) {
    console.error('[api-keys webhooks] 수정 실패:', upErr?.message);
    return adminError(500, 'webhook_update_failed', 'Webhook 을 수정하지 못했어요.');
  }
  const row = upData as WebhookEndpointRow;

  await writeAudit(supabase, {
    company_id: companyId,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'webhook.update',
    method: 'PATCH',
    endpoint: `/api/admin/api-keys/webhooks/${id}`,
    target_type: 'webhook_endpoint',
    target_id: id,
    status_code: 200,
    snapshot_before: { url: cur.url, events: cur.events, active: cur.active, description: cur.description },
    snapshot_after: { url: row.url, events: row.events, active: row.active, description: row.description },
  });

  return Response.json({ endpoint: presentWebhookEndpoint(row) }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;
  if (!UUID_RE.test(id)) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  const { data: curData, error: curErr } = await supabase.from('webhook_endpoints').select('*').eq('id', id).eq('company_id', companyId).maybeSingle();
  if (curErr) return adminError(500, 'webhook_query_failed', 'Webhook 을 확인하지 못했어요.');
  const cur = curData as WebhookEndpointRow | null;
  if (!cur) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  // DB FK(on delete cascade)와 같은 효과를 앱에서도 보장(발송 기록 먼저 삭제 → 엔드포인트 삭제)
  await supabase.from('webhook_deliveries').delete().eq('endpoint_id', id).eq('company_id', companyId);
  const { error: delErr } = await supabase.from('webhook_endpoints').delete().eq('id', id).eq('company_id', companyId);
  if (delErr) {
    console.error('[api-keys webhooks] 삭제 실패:', delErr.message);
    return adminError(500, 'webhook_delete_failed', 'Webhook 을 삭제하지 못했어요.');
  }

  await writeAudit(supabase, {
    company_id: companyId,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'webhook.delete',
    method: 'DELETE',
    endpoint: `/api/admin/api-keys/webhooks/${id}`,
    target_type: 'webhook_endpoint',
    target_id: id,
    status_code: 200,
    snapshot_before: { url: cur.url, events: cur.events, active: cur.active, secret_hint: cur.secret_hint },
  });

  return Response.json({ ok: true, deleted: id }, { status: 200, headers: NO_STORE_HEADERS });
}
