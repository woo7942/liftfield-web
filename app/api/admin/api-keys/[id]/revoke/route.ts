// POST /api/admin/api-keys/{id}/revoke — 즉시 회수(revoked_at 설정 → 다음 요청부터 401 · DELETE 없음)
//  · D-1: 같은 회사 관리자는 동료/퇴사자 관리자 키도 회수 가능 · 타 회사는 404
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, keyStatus, type ApiKeyRowView } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { writeAudit } from '@/lib/api-keys/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;

  const { data: curData, error: curErr } = await supabase
    .from('api_keys')
    .select('id, company_id, role, name, key_prefix, key_last4, owner_user_id, member_user_id, team_name, expires_at, revoked_at, revoked_by_name')
    .eq('id', id)
    .eq('company_id', companyId)
    .maybeSingle();
  if (curErr) return adminError(500, 'key_query_failed', 'API 키를 확인하지 못했어요.');
  const cur = curData as Partial<ApiKeyRowView> | null;
  if (!cur) return adminError(404, 'not_found', 'API 키를 찾을 수 없어요.');

  if (keyStatus(cur as ApiKeyRowView) === 'revoked') {
    return Response.json(
      { ok: true, already_revoked: true, revoked_at: cur.revoked_at, revoked_by_name: cur.revoked_by_name || null },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  const body = await req.json().catch(() => ({}));
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  const now = new Date().toISOString();
  const { error: upErr } = await supabase
    .from('api_keys')
    .update({
      revoked_at: now,
      revoked_by: ctx.auth.userId,
      revoked_by_name: ctx.name,
      revoke_reason: reason || null,
    })
    .eq('id', id)
    .eq('company_id', companyId)
    .is('revoked_at', null);
  if (upErr) {
    console.error('[api-keys admin] 회수 실패:', upErr.message);
    return adminError(500, 'revoke_failed', 'API 키를 회수하지 못했어요.');
  }

  await writeAudit(supabase, {
    company_id: companyId,
    key_id: cur.id || id,
    key_role: cur.role || null,
    key_prefix: cur.key_prefix || null,
    key_last4: cur.key_last4 || null,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'key.revoke',
    method: 'POST',
    endpoint: `/api/admin/api-keys/${id}/revoke`,
    team_name: cur.team_name || null,
    target_type: 'api_key',
    target_id: cur.id || id,
    status_code: 200,
    snapshot_before: { revoked_at: null },
    snapshot_after: { revoked_at: now, revoke_reason: reason || null, revoked_by_name: ctx.name },
  });

  return Response.json({ ok: true, revoked_at: now, revoked_by_name: ctx.name }, { status: 200, headers: NO_STORE_HEADERS });
}
