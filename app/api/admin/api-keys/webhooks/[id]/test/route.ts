// POST /api/admin/api-keys/webhooks/{id}/test — 테스트 발송(webhook.test 이벤트 · HMAC 서명 · 실패 시 재시도 큐 기록)
//  · 같은 회사 관리자만 · 구독·체험 활성 상태에서만 · 타 회사 id 404
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, getCompanyApiState } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { writeAudit } from '@/lib/api-keys/audit';
import { deliverToEndpoint, type WebhookEndpointRow } from '@/lib/api-keys/webhooks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;
  if (!UUID_RE.test(id)) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  const { state } = await getCompanyApiState(supabase, companyId);
  if (state.state !== 'active') {
    return adminError(403, 'subscription_inactive', '구독·체험이 활성 상태일 때 테스트 발송을 할 수 있어요.');
  }

  const { data: epData, error: epErr } = await supabase.from('webhook_endpoints').select('*').eq('id', id).eq('company_id', companyId).maybeSingle();
  if (epErr) return adminError(500, 'webhook_query_failed', 'Webhook 을 확인하지 못했어요.');
  const ep = epData as WebhookEndpointRow | null;
  if (!ep) return adminError(404, 'not_found', 'Webhook 을 찾을 수 없어요.');

  const res = await deliverToEndpoint(supabase, ep, 'webhook.test', {
    message: 'LiftField Webhook 테스트 발송입니다.',
    sent_by: ctx.name,
    sent_at: new Date().toISOString(),
  });

  await writeAudit(supabase, {
    company_id: companyId,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'webhook.test',
    method: 'POST',
    endpoint: `/api/admin/api-keys/webhooks/${id}/test`,
    target_type: 'webhook_endpoint',
    target_id: id,
    status_code: 200,
    snapshot_after: { delivery_id: res.delivery_id, ok: res.ok, status: res.status, attempts: res.attempts, response_status: res.response_status, last_error: res.last_error },
  });

  return Response.json(
    {
      ok: res.ok,
      delivery: {
        id: res.delivery_id,
        event: 'webhook.test',
        status: res.status,
        attempts: res.attempts,
        response_status: res.response_status,
        next_retry_at: res.next_retry_at,
        last_error: res.last_error,
      },
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
