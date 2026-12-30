// /api/admin/api-keys — GET: 카드 초기 데이터(이용 상태·키 목록·구성원) / POST: 키 발급
//  · 회사 관리자(role='admin'·super_admin) 전용 · 개인 계정 403 · 모든 응답 Cache-Control: no-store
//  · 같은 회사 키만 조회·발급 (타 회사 id 는 404)
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError, getCompanyApiState, presentKey, daysFromNowIso, type ApiKeyRowView } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { generateApiKey } from '@/lib/api-keys/crypto';
import { normalizeScopes, ADMIN_SCOPES, FIELD_SCOPES, DEFAULT_EXPIRES_DAYS, ROLE_RATE } from '@/lib/api-keys/scopes';
import { writeAudit } from '@/lib/api-keys/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KEY_COLS =
  'id, company_id, role, name, key_prefix, key_last4, scopes, owner_user_id, owner_name, owner_email, member_user_id, member_name, team_id, team_name, rate_per_min, rate_per_day, expires_at, created_via, created_by, created_by_name, created_at, last_used_at, revoked_at, revoked_by, revoked_by_name, revoke_reason';

export async function GET(req: NextRequest) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;

  const { state, settings, plan_label } = await getCompanyApiState(supabase, companyId);

  const [keysRes, usersRes] = await Promise.all([
    supabase.from('api_keys').select(KEY_COLS).eq('company_id', companyId).order('created_at', { ascending: false }).limit(200),
    supabase
      .from('users')
      .select('id, name, email, role, team, is_active, deleted_at')
      .eq('company_id', companyId)
      .order('name', { ascending: true })
      .limit(500),
  ]);
  if (keysRes.error) {
    // 마이그레이션 미적용(테이블 없음) 등 → 카드가 안내 문구를 보여 줄 수 있게 구분 코드
    console.error('[api-keys admin] 목록 조회 실패:', keysRes.error.message);
    return adminError(500, 'keys_query_failed', 'API 키 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  const keys = ((keysRes.data || []) as ApiKeyRowView[]).map((k) => presentKey(k, ctx.auth.userId));
  const members = (usersRes.data || [])
    .filter((u: any) => u.deleted_at == null && u.is_active !== false)
    .map((u: any) => ({ id: String(u.id), name: String(u.name || ''), email: String(u.email || ''), role: String(u.role || 'member'), team: String(u.team || '').trim() }));

  const firstAdminId = settings?.first_key_admin_id || null;
  const firstAdmin = firstAdminId ? members.find((m) => m.id === firstAdminId) : null;

  return Response.json(
    {
      entitlement: {
        state: state.state, // active | readonly | none
        active: state.state === 'active',
        readonly: state.state === 'readonly',
        paid_active: state.paid_active,
        trial_active: state.trial_active,
        cancelled: state.cancelled,
        plan: state.plan,
        plan_label,
        status: state.status,
        end_date: state.end_date,
        api_enabled: settings?.api_enabled === true,
        disabled_reason: settings?.disabled_reason || null,
        first_key_status: settings?.first_key_status || 'none',
        first_key_admin_id: firstAdminId,
        first_key_admin_name: firstAdmin?.name || null,
        first_key_issued_at: settings?.first_key_issued_at || null,
        is_first_admin: !!firstAdminId && firstAdminId === ctx.auth.userId,
        can_claim_first: state.state === 'active' && settings?.first_key_status === 'pending' && firstAdminId === ctx.auth.userId,
      },
      keys,
      members,
      me: { id: ctx.auth.userId, name: ctx.name, email: ctx.email, role: ctx.auth.role, is_super_admin: ctx.auth.isSuperAdmin },
      scopes_options: {
        admin: ADMIN_SCOPES.map((s) => ({ key: s.key, group: s.group, label: s.label, desc: s.desc, locked: s.locked === true, default: s.adminDefault, phase: s.phase })),
        field: FIELD_SCOPES,
      },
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
  if (!body || typeof body !== 'object') return adminError(400, 'invalid_body', '요청 본문이 올바르지 않아요.');

  const role = body.role === 'field' ? 'field' : body.role === 'admin' ? 'admin' : null;
  if (!role) return adminError(422, 'validation_failed', "role 은 'admin' 또는 'field' 여야 해요.");

  const { state } = await getCompanyApiState(supabase, companyId);
  if (state.state !== 'active') {
    return adminError(403, 'subscription_inactive', '지금은 API 키를 발급할 수 없어요. 구독·체험이 활성 상태일 때 발급할 수 있어요.');
  }

  const expiresRaw = body.expires_in_days;
  let expiresDays = DEFAULT_EXPIRES_DAYS[role];
  if (expiresRaw !== undefined && expiresRaw !== null && expiresRaw !== '') {
    const n = Number(expiresRaw);
    if (!Number.isFinite(n) || n < 1 || n > 3650) return adminError(422, 'validation_failed', 'expires_in_days 는 1~3650 사이여야 해요.');
    expiresDays = Math.floor(n);
  }

  let name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
  let scopes: Record<string, boolean>;
  let ownerUserId: string | null = null;
  let ownerName: string | null = null;
  let ownerEmail: string | null = null;
  let memberUserId: string | null = null;
  let memberName: string | null = null;
  let teamId: string | null = null;
  let teamName: string | null = null;

  if (role === 'admin') {
    // 관리자 키는 항상 호출자 본인 명의로만 발급(owner 고정)
    ownerUserId = ctx.auth.userId;
    ownerName = ctx.name;
    ownerEmail = ctx.email;
    if (!name) name = `${ctx.name} 관리자 키`;
    scopes = normalizeScopes('admin', body.scopes, true);
    if (!Object.values(scopes).some((v) => v === true)) {
      return adminError(422, 'scope_required', '최소 1개 이상의 Scope 를 선택해 주세요.');
    }
  } else {
    const memberId = typeof body.member_user_id === 'string' ? body.member_user_id.trim() : '';
    if (!memberId) return adminError(422, 'validation_failed', '현장 키는 member_user_id(팀원)가 필요해요.');
    const { data: mRow, error: mErr } = await supabase
      .from('users')
      .select('id, name, company_id, role, team, is_active, deleted_at')
      .eq('id', memberId)
      .eq('company_id', companyId)
      .maybeSingle();
    if (mErr) {
      console.error('[api-keys admin] member 조회 실패:', mErr.message);
      return adminError(500, 'member_query_failed', '팀원 정보를 확인하지 못했어요.');
    }
    const m = mRow as any;
    if (!m || m.deleted_at || m.is_active === false) return adminError(422, 'invalid_member', '같은 회사의 활성 팀원만 현장 키를 발급할 수 있어요.');
    if (m.role !== 'member') return adminError(422, 'invalid_member', '현장 키는 팀원(member) 계정에게만 발급할 수 있어요.');
    const memberTeam = String(m.team || '').trim();
    if (!memberTeam) return adminError(422, 'member_team_missing', '팀이 지정되지 않은 팀원에게는 현장 키를 발급할 수 없어요.');
    memberUserId = String(m.id);
    memberName = String(m.name || '');
    teamName = memberTeam;
    const { data: tRow } = await supabase
      .from('teams')
      .select('id, name')
      .eq('company_id', companyId)
      .eq('name', memberTeam)
      .limit(1);
    teamId = tRow && tRow[0] ? String(tRow[0].id) : null;
    if (!name) name = `${memberName || '팀원'} 현장 키`;
    scopes = normalizeScopes('field', null, false);
  }

  const gen = generateApiKey(role);
  const rate = ROLE_RATE[role];
  const expiresAt = daysFromNowIso(expiresDays);
  const { data: insData, error: insErr } = await supabase
    .from('api_keys')
    .insert({
      company_id: companyId,
      role,
      name,
      key_prefix: gen.prefix,
      key_last4: gen.last4,
      key_hash: gen.hash,
      scopes,
      owner_user_id: ownerUserId,
      owner_name: ownerName,
      owner_email: ownerEmail,
      member_user_id: memberUserId,
      member_name: memberName,
      team_id: teamId,
      team_name: teamName,
      rate_per_min: rate.perMin,
      rate_per_day: rate.perDay,
      expires_at: expiresAt,
      created_via: 'manual',
      created_by: ctx.auth.userId,
      created_by_name: ctx.name,
    })
    .select(KEY_COLS)
    .single();
  if (insErr || !insData) {
    console.error('[api-keys admin] 발급 실패:', insErr?.message);
    return adminError(500, 'issue_failed', 'API 키 발급에 실패했어요.');
  }
  const row = insData as ApiKeyRowView;
  await writeAudit(supabase, {
    company_id: companyId,
    key_id: row.id,
    key_role: role,
    key_prefix: gen.prefix,
    key_last4: gen.last4,
    actor_user_id: ctx.auth.userId,
    actor_name: ctx.name,
    source: 'admin_ui',
    action: 'key.issue',
    method: 'POST',
    endpoint: '/api/admin/api-keys',
    team_name: teamName,
    target_type: 'api_key',
    target_id: row.id,
    status_code: 201,
    snapshot_after: { role, name, scopes, expires_at: expiresAt, owner_user_id: ownerUserId, member_user_id: memberUserId, team_name: teamName },
  });

  return Response.json(
    { key: { ...presentKey(row, ctx.auth.userId), plaintext: gen.full } },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}
