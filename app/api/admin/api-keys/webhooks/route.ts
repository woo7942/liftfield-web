// /api/admin/api-keys/webhooks — GET: Webhook 목록·최근 발송 기록·이벤트 카탈로그 / POST: 등록(시크릿 1회 표시)
//  · 회사 관리자 전용(requireCompanyAdmin · 개인 계정 403) · 같은 회사만 · Cache-Control: no-store
//  · 시크릿 원문은 등록 응답에서 딱 1회만 반환(D B 에는 AES-256-GCM 암호문 + sha256 + 힌트만 저장)
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, getCompanyApiState } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { writeAudit } from '@/lib/api-keys/audit';
import {
  WEBHOOK_EVENTS,
  WEBHOOK_MAX_ENDPOINTS,
  generateWebhookSecret,
  validateWebhookUrl,
  normalizeEvents,
  presentWebhookEndpoint,
  presentWebhookDelivery,
  type WebhookEndpointRow,
  type WebhookDeliveryRow,
} from '@/lib/api-keys/webhooks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;

  const [epRes, delRes] = await Promise.all([
    supabase.from('webhook_endpoints').select('*').eq('company_id', companyId).order('created_at', { ascending: false }).limit(50),
    supabase.from('webhook_deliveries').select('*').eq('company_id', companyId).order('created_at', { ascending: false }).limit(20),
  ]);
  if (epRes.error) {
    console.error('[api-keys webhooks] 목록 조회 실패:', epRes.error.message);
    return adminError(500, 'webhooks_query_failed', 'Webhook 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  const endpoints = ((epRes.data || []) as WebhookEndpointRow[]).map(presentWebhookEndpoint);
  const urlById = new Map(endpoints.map((e) => [e.id, e.url]));
  const deliveries = delRes.error
    ? []
    : ((delRes.data || []) as WebhookDeliveryRow[]).map((d) => presentWebhookDelivery(d, urlById.get(d.endpoint_id) || null));

  let origin = 'https://liftfield.co.kr';
  try {
    origin = new URL(req.url).origin;
  } catch {
    /* 기본값 */
  }

  return Response.json(
    {
      endpoints,
      deliveries,
      events: WEBHOOK_EVENTS.map((e) => ({ key: e.key, label: e.label, desc: e.desc })),
      max_endpoints: WEBHOOK_MAX_ENDPOINTS,
      mcp_endpoint: `${origin}/api/ext/v1/mcp`,
      mcp_transport: 'streamable-http · JSON-RPC 2.0 (initialize · ping · tools/list · tools/call)',
      signature_header: 'X-LiftField-Signature: t=<unix>,v1=<hmac_sha256(secret, `${t}.${rawBody}`)>',
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function POST(req: NextRequest) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return adminError(400, 'invalid_body', '요청 본문이 올바르지 않아요.');
  }

  const { state } = await getCompanyApiState(supabase, companyId);
  if (state.state !== 'active') {
    return adminError(403, 'subscription_inactive', '구독·체험이 활성 상태일 때 Webhook 을 등록할 수 있어요.');
  }

  const urlCheck = validateWebhookUrl(body.url);
  if (!urlCheck.ok) return adminError(422, 'invalid_url', urlCheck.reason);

  const ev = normalizeEvents(body.events);
  if (!ev.ok) return adminError(422, 'invalid_events', ev.reason);

  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 80) : '';
  const active = body.active === undefined ? true : body.active === true;

  const { count } = await supabase
    .from('webhook_endpoints')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId);
  if ((count || 0) >= WEBHOOK_MAX_ENDPOINTS) {
    return adminError(409, 'limit_reached', `Webhook 은 회사당 최대 ${WEBHOOK_MAX_ENDPOINTS}개까지 등록할 수 있어요.`);
  }

  const secret = generateWebhookSecret();
  const nowIso = new Date().toISOString();
  const { data: ins, error: insErr } = await supabase
    .from('webhook_endpoints')
    .insert({
      company_id: companyId,
      url: urlCheck.url,
      description: description || null,
      events: ev.events,
      secret_enc: secret.enc,
      secret_hash: secret.hash,
      secret_hint: secret.hint,
      active,
      created_by: ctx.auth.userId,
      created_by_name: ctx.name,
      created_at: nowIso,
      updated_at: nowIso,
      last_delivery_at: null,
      last_status: null,
    })
    .select('*')
    .single();
  if (insErr || !ins) {
    console.error('[api-keys webhooks] 등록 실패:', insErr?.message);
    return adminError(500, 'webhook_create_failed', 'Webhook 을 등록하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  const row = ins as WebhookEndpointRow;

  await writeAudit(supabase, {
    company_id: companyId,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'webhook.create',
    method: 'POST',
    endpoint: '/api/admin/api-keys/webhooks',
    target_type: 'webhook_endpoint',
    target_id: row.id,
    status_code: 201,
    snapshot_after: { url: row.url, events: ev.events, active: row.active, secret_hint: secret.hint },
  });

  return Response.json(
    { endpoint: presentWebhookEndpoint(row), secret: secret.full, secret_notice: '이 시크릿은 지금 한 번만 표시돼요. 수신 서버에서 X-LiftField-Signature 검증에 사용하세요.' },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}
