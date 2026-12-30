// GET /api/me/api-key — 회사 팀원(role='member') 본인 현장 키(lf_fld_) 보안 마스킹 조회
//  · 원문 키(평문)·key_hash 절대 반환 금지 — 마스킹 메타데이터만 반환
//  · 오직 member_user_id === 호출자 AND company_id === 호출자 회사 AND role === 'field' 행만
//    (revoked 제외 · 최신순 · 최대 20건)
//  · 개인 계정 · 회사 관리자(role='admin') · super_admin → { visible: false }
//  · 발급·수정·회수·타 팀원 키 조회 없음 (GET 전용)
//  · 모든 응답 Cache-Control: no-store
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';
import { getCompanyApiState } from '@/lib/api-keys/admin';
import { FIELD_SCOPES } from '@/lib/api-keys/scopes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// key_hash 는 SELECT 목록에도 넣지 않는다 — 평문·해시 모두 응답 밖
const KEY_COLS =
  'id, name, key_prefix, key_last4, scopes, team_name, expires_at, revoked_at, last_used_at, rate_per_min, rate_per_day, created_at';

function meJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

/** 요청 origin — 프록시(Vercel)의 x-forwarded-host/proto 우선, 없으면 req.url */
function requestOrigin(req: NextRequest): string {
  const h = req.headers;
  const host = (h.get('x-forwarded-host') || h.get('host') || '').split(',')[0].trim();
  let proto = (h.get('x-forwarded-proto') || '').split(',')[0].trim();
  if (!proto) {
    try {
      proto = new URL(req.url).protocol.replace(':', '');
    } catch {
      proto = 'https';
    }
  }
  if (host) return `${proto || 'https'}://${host}`;
  try {
    return new URL(req.url).origin;
  } catch {
    return 'https://liftfield.co.kr';
  }
}

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (!auth.ok) {
    // 401 응답에도 Cache-Control: no-store 를 붙여 그대로 돌려준다
    const body = await auth.response.clone().json().catch(() => ({ error: '로그인이 필요합니다.' }));
    return meJson(body, auth.response.status);
  }
  const supabase = auth.supabaseAdmin;

  let row: any = null;
  try {
    const { data, error } = await supabase
      .from('users')
      .select('name, email, account_type, role, super_admin, team')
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

  // 팀원 카드는 회사 팀원(role='member') 전용 — 개인 계정·관리자는 표시하지 않는다
  if (accountType === 'personal' || role !== 'member' || isSuper) {
    return meJson({ visible: false });
  }

  const companyId = auth.companyId;
  const userId = auth.userId;

  const mcp_endpoint = `${requestOrigin(req)}/api/ext/v1/mcp`;

  const { state } = await getCompanyApiState(supabase, companyId);
  const apiState = state.state; // active | readonly | none

  const { data: keysRes, error: keysErr } = await supabase
    .from('api_keys')
    .select(KEY_COLS)
    .eq('company_id', companyId)
    .eq('member_user_id', userId)
    .eq('role', 'field')
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(20);

  if (keysErr) {
    console.error('[api/me/api-key] 조회 실패:', keysErr.message);
    return meJson(
      { error: '현장 키 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.', code: 'keys_query_failed' },
      500
    );
  }

  const now = Date.now();
  const keys = ((keysRes || []) as any[]).map((k) => {
    const expired = !!k.expires_at && new Date(k.expires_at).getTime() <= now;
    const scopes = (k.scopes || {}) as Record<string, boolean>;
    const scopes_count = Object.values(scopes).filter((v) => v === true).length;
    const access_state = expired
      ? 'expired'
      : apiState === 'active'
        ? 'active'
        : apiState === 'readonly'
          ? 'readonly'
          : 'inactive';
    return {
      id: String(k.id),
      name: String(k.name || ''),
      key_prefix: String(k.key_prefix || ''),
      key_last4: String(k.key_last4 || ''),
      team_name: k.team_name ? String(k.team_name) : '',
      scopes_count,
      scopes_total: FIELD_SCOPES.length,
      expires_at: k.expires_at || null,
      revoked_at: k.revoked_at || null,
      last_used_at: k.last_used_at || null,
      rate_per_min: Number(k.rate_per_min || 0),
      rate_per_day: Number(k.rate_per_day || 0),
      access_state,
    };
  });

  return meJson({ visible: true, api_state: apiState, mcp_endpoint, keys });
}
