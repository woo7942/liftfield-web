// PATCH /api/admin/api-keys/{id} — 이름 · Scope · 만료일 변경·연장 (키 원문 변경 없음 · 같은 회사만)
//  · 관리자 키는 소유자 본인(또는 super_admin)만 수정 · 현장 키는 회사 관리자 누구나(Scope 는 고정)
//  · expires_in_days = 지금부터 N일로 덮어쓰기 / extend_days = 남은 만료일 위에 N일 누적(이미 만료면 지금부터 · 최대 3,650일)
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, presentKey, daysFromNowIso, keyStatus, type ApiKeyRowView } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { normalizeScopes, FIELD_SCOPES } from '@/lib/api-keys/scopes';
import { writeAudit } from '@/lib/api-keys/audit';
import { computeExtendedExpiry, MAX_KEY_DAYS } from '@/lib/api-keys/expiry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KEY_COLS =
  'id, company_id, role, name, key_prefix, key_last4, scopes, owner_user_id, owner_name, owner_email, member_user_id, member_name, team_id, team_name, rate_per_min, rate_per_day, expires_at, created_via, created_by, created_by_name, created_at, last_used_at, revoked_at, revoked_by, revoked_by_name, revoke_reason';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;

  // 같은 회사 키만 (타 회사는 존재 여부 노출 없이 404)
  const { data: curData, error: curErr } = await supabase
    .from('api_keys')
    .select(KEY_COLS)
    .eq('id', id)
    .eq('company_id', companyId)
    .maybeSingle();
  if (curErr) return adminError(500, 'key_query_failed', 'API 키를 확인하지 못했어요.');
  const cur = curData as ApiKeyRowView | null;
  if (!cur) return adminError(404, 'not_found', 'API 키를 찾을 수 없어요.');
  if (keyStatus(cur) === 'revoked') return adminError(409, 'key_revoked', '이미 회수(폐기)된 키는 바꿀 수 없어요.');
  if (cur.role === 'admin' && cur.owner_user_id !== ctx.auth.userId && !ctx.auth.isSuperAdmin) {
    return adminError(403, 'not_key_owner', '관리자 키의 설정은 키 소유자 본인만 바꿀 수 있어요. (회수는 같은 회사 관리자도 가능)');
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return adminError(400, 'invalid_body', '요청 본문이 올바르지 않아요.');

  const upd: Record<string, any> = {};
  if (body.name !== undefined) {
    const nm = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
    if (!nm) return adminError(422, 'validation_failed', '이름을 입력해 주세요(1~60자).');
    upd.name = nm;
  }
  if (cur.role === 'admin' && body.scopes !== undefined) {
    const sc = normalizeScopes('admin', body.scopes, false);
    if (!Object.values(sc).some((v) => v === true)) return adminError(422, 'scope_required', '최소 1개 이상의 Scope 를 선택해 주세요.');
    upd.scopes = sc;
  }
  if (cur.role === 'field') {
    // 현장 키 Scope 는 고정 — 늘리거나 줄일 수 없다
    const fixed: Record<string, boolean> = {};
    for (const k of FIELD_SCOPES) fixed[k] = true;
    if (body.scopes !== undefined) {
      const reqList: string[] = Array.isArray(body.scopes)
        ? body.scopes.filter((v: unknown): v is string => typeof v === 'string')
        : body.scopes && typeof body.scopes === 'object'
          ? Object.entries(body.scopes as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k)
          : [];
      const sameSet = reqList.length === FIELD_SCOPES.length && FIELD_SCOPES.every((k) => reqList.includes(k));
      if (!sameSet) {
        return adminError(422, 'scope_fixed', `현장 키 Scope 는 고정 ${FIELD_SCOPES.length}종이라 바꿀 수 없어요.`);
      }
    }
    upd.scopes = fixed;
  }
  let extension: { days: number; capped: boolean } | null = null;
  const hasExpiresIn = body.expires_in_days !== undefined && body.expires_in_days !== null && body.expires_in_days !== '';
  const hasExtend = body.extend_days !== undefined && body.extend_days !== null && body.extend_days !== '';
  if (hasExpiresIn && hasExtend) {
    return adminError(422, 'validation_failed', 'expires_in_days 와 extend_days 는 함께 보낼 수 없어요.');
  }
  if (hasExpiresIn) {
    const n = Number(body.expires_in_days);
    if (!Number.isFinite(n) || n < 1 || n > 3650) return adminError(422, 'validation_failed', 'expires_in_days 는 1~3650 사이여야 해요.');
    upd.expires_at = daysFromNowIso(Math.floor(n));
  }
  if (hasExtend) {
    const n = Number(body.extend_days);
    if (!Number.isFinite(n) || n < 1 || n > MAX_KEY_DAYS) return adminError(422, 'validation_failed', `extend_days 는 1~${MAX_KEY_DAYS} 사이여야 해요.`);
    const ext = computeExtendedExpiry(cur.expires_at, Math.floor(n), Date.now());
    if (!ext.changed) {
      return adminError(409, 'cap_reached', `이미 최대 만료일(지금부터 ${MAX_KEY_DAYS.toLocaleString('ko-KR')}일)까지 연장돼 있어요.`);
    }
    upd.expires_at = ext.expiresAt;
    extension = { days: Math.floor(n), capped: ext.capped };
  }
  if (Object.keys(upd).length === 0) return adminError(422, 'validation_failed', '바꿀 값이 없어요.');

  const { data: nextData, error: nextErr } = await supabase
    .from('api_keys')
    .update(upd)
    .eq('id', id)
    .eq('company_id', companyId)
    .select(KEY_COLS)
    .single();
  if (nextErr || !nextData) {
    console.error('[api-keys admin] 수정 실패:', nextErr?.message);
    return adminError(500, 'update_failed', 'API 키 설정을 저장하지 못했어요.');
  }
  const next = nextData as ApiKeyRowView;

  await writeAudit(supabase, {
    company_id: companyId,
    key_id: cur.id,
    key_role: cur.role,
    key_prefix: cur.key_prefix,
    key_last4: cur.key_last4,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'key.update',
    method: 'PATCH',
    endpoint: `/api/admin/api-keys/${cur.id}`,
    team_name: cur.team_name,
    target_type: 'api_key',
    target_id: cur.id,
    status_code: 200,
    snapshot_before: { name: cur.name, scopes: cur.scopes, expires_at: cur.expires_at },
    snapshot_after: {
      name: next.name,
      scopes: next.scopes,
      expires_at: next.expires_at,
      ...(extension ? { extend_days: extension.days, capped: extension.capped } : {}),
    },
  });

  return Response.json(
    { key: presentKey(next, ctx.auth.userId), ...(extension ? { extension } : {}) },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
