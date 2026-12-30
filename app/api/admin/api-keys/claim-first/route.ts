// POST /api/admin/api-keys/claim-first — 최초 관리자 키 1회 발급(pending → issued, 원자적 잠금)
//  · 지정된 최초 관리자(first_key_admin_id === 호출자)만 · 1회 · 평문은 이 응답에서만 반환 · DB엔 SHA-256 해시만
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, getCompanyApiState, presentKey, daysFromNowIso, type ApiKeyRowView } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { generateApiKey } from '@/lib/api-keys/crypto';
import { normalizeScopes, DEFAULT_EXPIRES_DAYS, ROLE_RATE } from '@/lib/api-keys/scopes';
import { writeAudit } from '@/lib/api-keys/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KEY_COLS =
  'id, company_id, role, name, key_prefix, key_last4, scopes, owner_user_id, owner_name, owner_email, member_user_id, member_name, team_id, team_name, rate_per_min, rate_per_day, expires_at, created_via, created_by, created_by_name, created_at, last_used_at, revoked_at, revoked_by, revoked_by_name, revoke_reason';

export async function POST(req: NextRequest) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;

  const { state, settings } = await getCompanyApiState(supabase, companyId);
  if (state.state !== 'active') {
    return adminError(403, 'subscription_inactive', '구독·체험이 활성 상태일 때 관리자 키를 받을 수 있어요.');
  }
  if (!settings || settings.first_key_status === 'issued') {
    return adminError(409, 'not_pending', '이미 최초 관리자 키가 발급되었어요. 새 키는 [내 관리자 키 발급]으로 만들 수 있어요.');
  }
  if (settings.first_key_status !== 'pending') {
    return adminError(409, 'not_pending', '지금은 최초 관리자 키를 받을 수 있는 상태가 아니에요.');
  }
  if (settings.first_key_admin_id !== ctx.auth.userId) {
    return adminError(409, 'not_first_admin', '최초 관리자 키는 지정된 최초 관리자만 받을 수 있어요.');
  }

  // pending → issued 원자적 전환 (동시 클릭에도 1명만 성공)
  const { data: slot, error: slotErr } = await supabase.rpc('lf_api_claim_first_key_slot', {
    p_company_id: companyId,
    p_admin_id: ctx.auth.userId,
  });
  if (slotErr || slot !== true) {
    if (slotErr) console.error('[api-keys admin] claim slot 실패:', slotErr.message);
    return adminError(409, 'not_pending', '이미 최초 관리자 키가 발급되었어요.');
  }

  const gen = generateApiKey('admin');
  const rate = ROLE_RATE.admin;
  const expiresAt = daysFromNowIso(DEFAULT_EXPIRES_DAYS.admin);
  const scopes = normalizeScopes('admin', null, true); // 기본 4종(sites:read · units:read · faults:read · summary:read)
  const name = `${ctx.name} 관리자 키`;

  const { data: insData, error: insErr } = await supabase
    .from('api_keys')
    .insert({
      company_id: companyId,
      role: 'admin',
      name,
      key_prefix: gen.prefix,
      key_last4: gen.last4,
      key_hash: gen.hash,
      scopes,
      owner_user_id: ctx.auth.userId,
      owner_name: ctx.name,
      owner_email: ctx.email,
      rate_per_min: rate.perMin,
      rate_per_day: rate.perDay,
      expires_at: expiresAt,
      created_via: 'subscription_auto',
      created_by: ctx.auth.userId,
      created_by_name: ctx.name,
    })
    .select(KEY_COLS)
    .single();

  if (insErr || !insData) {
    console.error('[api-keys admin] 최초 키 저장 실패:', insErr?.message);
    // 잠금 롤백 — 다시 pending 으로 되돌려 재시도 가능하게
    await supabase
      .from('api_company_settings')
      .update({ first_key_status: 'pending', first_key_issued_at: null, updated_at: new Date().toISOString() })
      .eq('company_id', companyId)
      .eq('first_key_admin_id', ctx.auth.userId);
    return adminError(500, 'issue_failed', 'API 키 발급에 실패했어요. 잠시 후 다시 시도해 주세요.');
  }

  const row = insData as ApiKeyRowView;
  await writeAudit(supabase, {
    company_id: companyId,
    key_id: row.id,
    key_role: 'admin',
    key_prefix: gen.prefix,
    key_last4: gen.last4,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'subscription',
    action: 'key.first_issue',
    method: 'POST',
    endpoint: '/api/admin/api-keys/claim-first',
    target_type: 'api_key',
    target_id: row.id,
    status_code: 200,
    snapshot_after: { role: 'admin', name, scopes, expires_at: expiresAt, created_via: 'subscription_auto' },
  });

  return Response.json(
    { key: { ...presentKey(row, ctx.auth.userId), plaintext: gen.full } },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
