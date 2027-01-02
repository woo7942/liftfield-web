// POST /api/my/api-key/extend — 회사 팀원(role='member') 본인 현장 키 1개를 +90일 연장 (로그인 세션 Bearer)
//  · 본인 소유(member_user_id === 호출자) · 같은 회사 · role='field' · 폐기 아님 · 활성/만료 키만
//  · +90일 고정 · 남은 만료일이 있으면 그 위에 누적 · 이미 만료됐으면 지금부터 · 최대 지금+3,650일 cap
//  · 대리접속(impersonation) 세션은 차단 · 개인 계정·관리자·super_admin 은 403
//  · 타사·다른 팀원의 키는 존재 여부를 노출하지 않고 404 · 폐기된 키는 409
//  · 성공 시 api_audit_logs 에 action='key.extend' 기록 · 응답은 마스킹 메타데이터만 (원문·해시 없음)
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { getCompanyApiState } from '@/lib/api-keys/admin';
import { writeAudit } from '@/lib/api-keys/audit';
import { FIELD_SCOPES } from '@/lib/api-keys/scopes';
import { MEMBER_EXTEND_DAYS, MAX_KEY_DAYS, computeExtendedExpiry } from '@/lib/api-keys/expiry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// key_hash 는 SELECT 목록에도 넣지 않는다 — 평문·해시 모두 응답 밖
const KEY_COLS =
  'id, company_id, role, name, key_prefix, key_last4, scopes, team_name, expires_at, revoked_at, last_used_at, rate_per_min, rate_per_day, created_at, member_user_id';

function meJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export async function POST(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (!auth.ok) {
    // 401 응답에도 Cache-Control: no-store 를 붙여 그대로 돌려준다
    const body = await auth.response.clone().json().catch(() => ({ error: '로그인이 필요합니다.' }));
    return meJson(body, auth.response.status);
  }
  // 대리접속 중에는 팀원 본인 키를 연장할 수 없다 (읽기 전용 대리접속은 requireApiUser 가 이미 403)
  if (auth.impersonating) {
    return meJson({ error: '대리접속 중에는 팀원 본인 키를 연장할 수 없어요.', code: 'impersonation_blocked' }, 403);
  }
  const supabase = auth.supabaseAdmin;

  let row: any = null;
  try {
    const { data, error } = await supabase
      .from('users')
      .select('name, email, account_type, role, super_admin')
      .eq('id', auth.userId)
      .maybeSingle();
    if (error || !data) return meJson({ error: '회원 정보를 확인할 수 없습니다.' }, 401);
    row = data;
  } catch {
    return meJson({ error: '회원 정보를 확인할 수 없습니다.' }, 401);
  }

  const accountType = String(row.account_type || 'company');
  const role = String(row.role || auth.role || 'member');
  const isSuper = auth.isSuperAdmin || row.super_admin === true;
  if (accountType === 'personal' || role !== 'member' || isSuper) {
    return meJson({ error: '회사 팀원만 본인 현장 키를 연장할 수 있어요.', code: 'member_only' }, 403);
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return meJson({ error: '요청 본문이 올바르지 않아요.', code: 'invalid_body' }, 400);
  const keyId = typeof (body as any).key_id === 'string' ? String((body as any).key_id).trim() : '';
  if (!keyId) return meJson({ error: '연장할 현장 키를 지정해 주세요.', code: 'key_required' }, 422);

  // 본인 소유 · 같은 회사 · 현장 키(field)만 — 그 밖(타사·다른 팀원·관리자 키)은 404
  const { data: curData, error: curErr } = await supabase
    .from('api_keys')
    .select(KEY_COLS)
    .eq('id', keyId)
    .eq('company_id', auth.companyId)
    .eq('member_user_id', auth.userId)
    .eq('role', 'field')
    .maybeSingle();
  if (curErr) {
    console.error('[api/my/api-key/extend] 조회 실패:', curErr.message);
    return meJson({ error: '현장 키를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.', code: 'key_query_failed' }, 500);
  }
  const cur = curData as any;
  if (!cur) return meJson({ error: '연장할 현장 키를 찾을 수 없어요.', code: 'not_found' }, 404);
  if (cur.revoked_at) return meJson({ error: '이미 회수(폐기)된 키는 연장할 수 없어요.', code: 'key_revoked' }, 409);

  const ext = computeExtendedExpiry(cur.expires_at, MEMBER_EXTEND_DAYS, Date.now());
  if (!ext.changed) {
    return meJson({ error: `이미 최대 만료일(지금부터 ${MAX_KEY_DAYS.toLocaleString('ko-KR')}일)까지 연장돼 있어요.`, code: 'cap_reached' }, 409);
  }

  const { data: nextData, error: nextErr } = await supabase
    .from('api_keys')
    .update({ expires_at: ext.expiresAt })
    .eq('id', cur.id)
    .eq('company_id', auth.companyId)
    .eq('member_user_id', auth.userId)
    .select(KEY_COLS)
    .single();
  if (nextErr || !nextData) {
    console.error('[api/my/api-key/extend] 저장 실패:', nextErr?.message);
    return meJson({ error: '현장 키 만료일을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.', code: 'update_failed' }, 500);
  }
  const next = nextData as any;

  await writeAudit(supabase, {
    company_id: auth.companyId,
    key_id: String(cur.id),
    key_role: 'field',
    key_prefix: cur.key_prefix || null,
    key_last4: cur.key_last4 || null,
    actor_user_id: auth.userId,
    actor_name: String(row.name || auth.email || '팀원'),
    source: 'admin_ui',
    action: 'key.extend',
    method: 'POST',
    endpoint: '/api/my/api-key/extend',
    team_name: cur.team_name || null,
    target_type: 'api_key',
    target_id: String(cur.id),
    status_code: 200,
    snapshot_before: { expires_at: cur.expires_at || null },
    snapshot_after: { expires_at: next.expires_at, extend_days: MEMBER_EXTEND_DAYS, capped: ext.capped },
  });

  // GET /api/me/api-key 과 같은 마스킹 키 뷰
  const { state } = await getCompanyApiState(supabase, auth.companyId);
  const apiState = state.state;
  const expired = !!next.expires_at && new Date(next.expires_at).getTime() <= Date.now();
  const scopes = (next.scopes || {}) as Record<string, boolean>;
  const view = {
    id: String(next.id),
    name: String(next.name || ''),
    key_prefix: String(next.key_prefix || ''),
    key_last4: String(next.key_last4 || ''),
    team_name: next.team_name ? String(next.team_name) : '',
    scopes_count: Object.values(scopes).filter((v) => v === true).length,
    scopes_total: FIELD_SCOPES.length,
    expires_at: next.expires_at || null,
    revoked_at: next.revoked_at || null,
    last_used_at: next.last_used_at || null,
    rate_per_min: Number(next.rate_per_min || 0),
    rate_per_day: Number(next.rate_per_day || 0),
    access_state: expired
      ? 'expired'
      : apiState === 'active'
        ? 'active'
        : apiState === 'readonly'
          ? 'readonly'
          : 'inactive',
  };

  return meJson({
    ok: true,
    key: view,
    extension: { days: MEMBER_EXTEND_DAYS, capped: ext.capped, expires_at: next.expires_at },
  });
}
