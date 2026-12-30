// POST /api/ext/v1/webhooks/test — 관리자 키로 회사 Webhook 테스트 발송 (Phase 3)
//  · 인증: 같은 Bearer 키(관리자 키 전용 · 현장 키 403 field_key_admin_scope · readonly 403 subscription_inactive_readonly)
//  · body(선택): { endpoint_id? } — 생략 시 그 회사의 첫 번째(최신) Webhook 엔드포인트로 test 이벤트 발송
//  · 서명: X-LiftField-Signature: t=<unix>,v1=hmac_sha256(secret, `${t}.${rawBody}`)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { extError, extOk, type ExtErrorCode } from '@/lib/api-keys/respond';
import { finishAudit } from '@/lib/api-keys/audit';
import { deliverToEndpoint, presentWebhookDelivery, type WebhookEndpointRow } from '@/lib/api-keys/webhooks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, '__webhooks_test__');
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const text = await req.text().catch(() => '');
  if (text.length > 4096) return extError(ctx, 400, 'body_too_large');
  let body: any = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return extError(ctx, 400, 'invalid_json');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return extError(ctx, 400, 'invalid_body');
  }
  const wantId = typeof body.endpoint_id === 'string' ? body.endpoint_id.trim() : '';

  let ep: WebhookEndpointRow | null = null;
  try {
    let q = ctx.supabase.from('webhook_endpoints').select('*').eq('company_id', ctx.companyId);
    if (wantId) {
      if (!UUID_RE.test(wantId)) return extError(ctx, 404, 'not_found');
      q = q.eq('id', wantId);
    }
    const { data, error } = await q.order('created_at', { ascending: false }).limit(1);
    if (error) {
      console.error('[api/ext webhooks/test] 조회 실패:', error.message);
      return await sendAndAudit(ctx, 500, 'internal_error');
    }
    ep = ((data || [])[0] as WebhookEndpointRow) || null;
  } catch (e: any) {
    console.error('[api/ext webhooks/test] 예외:', e?.message || e);
    return await sendAndAudit(ctx, 500, 'internal_error');
  }
  if (!ep) {
    await finishAudit(ctx, { status_code: 404, error_code: 'not_found', action: 'webhooks.test' });
    return extError(ctx, 404, 'not_found', { message: '등록된 Webhook 엔드포인트가 없어요.' });
  }

  const res = await deliverToEndpoint(ctx.supabase, ep, 'webhook.test', {
    message: 'LiftField Webhook 테스트 발송입니다.',
    request_id: ctx.requestId,
    sent_by: ctx.actorName,
    sent_at: new Date().toISOString(),
  });
  await finishAudit(ctx, {
    status_code: 200,
    action: 'webhooks.test',
    target_type: 'webhook_endpoint',
    target_id: ep.id,
    dry_run: false,
  });
  const ok = res.ok;
  return extOk(ctx, {
    ok,
    endpoint: { id: ep.id, url: ep.url },
    delivery: presentWebhookDelivery(
      {
        id: res.delivery_id ?? 0,
        endpoint_id: ep.id,
        company_id: ep.company_id,
        event: 'webhook.test',
        payload: null,
        status: res.status,
        attempts: res.attempts,
        next_retry_at: res.next_retry_at,
        last_error: res.last_error,
        response_status: res.response_status,
        delivered_at: ok ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
      },
      ep.url
    ),
  });
}

async function sendAndAudit(ctx: any, status: number, code: ExtErrorCode): Promise<Response> {
  await finishAudit(ctx, { status_code: status, error_code: code, action: 'webhooks.test' });
  return extError(ctx, status, code);
}
