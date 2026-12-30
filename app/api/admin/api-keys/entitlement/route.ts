// POST /api/admin/api-keys/entitlement — (super_admin 전용) 회사 API 이용 권한 수동 열기/닫기
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { writeAudit } from '@/lib/api-keys/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  if (!ctx.auth.isSuperAdmin) return adminError(403, 'super_admin_only', '플랫폼 최고 관리자만 사용할 수 있어요.');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return adminError(400, 'invalid_body', '요청 본문이 올바르지 않아요.');
  const companyId = typeof body.company_id === 'string' ? body.company_id.trim() : '';
  if (!companyId) return adminError(422, 'validation_failed', 'company_id 가 필요해요.');
  const enabled = body.enabled === true;
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 100) : 'manual';

  const supabase = ctx.auth.supabaseAdmin;
  const { error } = await supabase.rpc('lf_api_set_entitlement_manual', {
    p_company_id: companyId,
    p_enabled: enabled,
    p_reason: enabled ? 'manual' : reason,
  });
  if (error) {
    console.error('[api-keys admin] 수동 권한 변경 실패:', error.message);
    return adminError(500, 'entitlement_failed', '이용 권한을 바꾸지 못했어요.');
  }
  await writeAudit(supabase, {
    company_id: companyId,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'entitlement.manual',
    method: 'POST',
    endpoint: '/api/admin/api-keys/entitlement',
    target_type: 'company',
    target_id: companyId,
    status_code: 200,
    snapshot_after: { enabled, reason: enabled ? null : reason },
  });
  return Response.json({ ok: true, company_id: companyId, enabled }, { status: 200, headers: NO_STORE_HEADERS });
}
