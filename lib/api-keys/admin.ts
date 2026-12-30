// lib/api-keys/admin.ts
// 내부 관리 API(/api/admin/api-keys/*) 공용 — 회사 관리자 확인 · 상태 조회 · 키 표시 변환(마스킹)
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireApiUser, type ApiAuthOk } from '@/lib/api-auth';
import { NO_STORE_HEADERS } from './respond';
import { maskKey } from './crypto';
import { summarizeScopes, ROLE_RATE, type KeyRole } from './scopes';

export type CompanyAdminCtx = {
  auth: ApiAuthOk;
  name: string;
  email: string | null;
  accountType: string;
};

export function adminError(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ error: message, code }, { status, headers: NO_STORE_HEADERS });
}

/** 로그인 + 회사 관리자(role='admin' 또는 super_admin) + 개인 계정 제외 */
export async function requireCompanyAdmin(req: NextRequest): Promise<{ ok: true; ctx: CompanyAdminCtx } | { ok: false; response: NextResponse }> {
  const auth = await requireApiUser(req);
  if (!auth.ok) return { ok: false, response: auth.response };
  let row: any = null;
  try {
    const { data, error } = await auth.supabaseAdmin
      .from('users')
      .select('name, email, account_type, role, company_id')
      .eq('id', auth.userId)
      .maybeSingle();
    if (error || !data) return { ok: false, response: adminError(401, 'user_not_found', '회원 정보를 확인할 수 없습니다.') };
    row = data;
  } catch {
    return { ok: false, response: adminError(401, 'user_not_found', '회원 정보를 확인할 수 없습니다.') };
  }
  const accountType = String(row.account_type || 'company');
  if (accountType === 'personal') {
    return { ok: false, response: adminError(403, 'personal_account', '개인 계정에서는 API 키를 관리할 수 없어요. 회사 계정 관리자만 사용할 수 있어요.') };
  }
  if (auth.role !== 'admin' && !auth.isSuperAdmin) {
    return { ok: false, response: adminError(403, 'admin_only', '회사 관리자만 API 키를 관리할 수 있어요.') };
  }
  return {
    ok: true,
    ctx: {
      auth,
      name: String(row.name || auth.email || '관리자'),
      email: auth.email,
      accountType,
    },
  };
}

export type ApiState = {
  allowed: boolean;
  state: 'active' | 'readonly' | 'none';
  paid_active: boolean;
  trial_active: boolean;
  cancelled: boolean;
  plan: string | null;
  status: string | null;
  end_date: string | null;
  admin_count: number;
};

export async function getCompanyApiState(supabase: SupabaseClient, companyId: string): Promise<{ state: ApiState; settings: any | null; plan_label: string }> {
  const fallback: ApiState = {
    allowed: false, state: 'none', paid_active: false, trial_active: false, cancelled: false,
    plan: null, status: null, end_date: null, admin_count: 0,
  };
  let state: ApiState = fallback;
  try {
    const { data } = await supabase.rpc('lf_company_api_state', { p_company_id: companyId });
    const row = Array.isArray(data) ? data[0] : data;
    if (row) {
      state = {
        allowed: row.allowed === true,
        state: row.state === 'active' ? 'active' : row.state === 'readonly' ? 'readonly' : 'none',
        paid_active: row.paid_active === true,
        trial_active: row.trial_active === true,
        cancelled: row.cancelled === true,
        plan: row.plan ?? null,
        status: row.status ?? null,
        end_date: row.end_date ?? null,
        admin_count: Number(row.admin_count ?? 0),
      };
    }
  } catch { /* 아래 기본값 */ }
  let settings: any = null;
  try {
    const { data } = await supabase
      .from('api_company_settings')
      .select('company_id, api_enabled, enabled_at, enabled_by, disabled_reason, first_key_status, first_key_admin_id, first_key_issued_at, updated_at')
      .eq('company_id', companyId)
      .maybeSingle();
    settings = data || null;
  } catch { settings = null; }
  if (state.state === 'active' && settings && settings.api_enabled === false && settings.disabled_reason === 'manual') {
    state = { ...state, state: 'none', allowed: false };
  }
  const planLabel = state.trial_active ? '체험' : state.paid_active ? '구독' : state.plan || '';
  return { state, settings, plan_label: planLabel };
}

export type ApiKeyRowView = {
  id: string;
  company_id: string;
  role: KeyRole;
  name: string;
  key_prefix: string;
  key_last4: string;
  scopes: Record<string, boolean> | null;
  owner_user_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  member_user_id: string | null;
  member_name: string | null;
  team_id: string | null;
  team_name: string | null;
  rate_per_min: number;
  rate_per_day: number;
  expires_at: string | null;
  created_via: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_by_name: string | null;
  revoke_reason: string | null;
};

export function keyStatus(k: Pick<ApiKeyRowView, 'revoked_at' | 'expires_at'>): 'active' | 'revoked' | 'expired' {
  if (k.revoked_at) return 'revoked';
  if (k.expires_at && new Date(k.expires_at).getTime() <= Date.now()) return 'expired';
  return 'active';
}

/** 마스킹된 키 뷰 (평문·해시 절대 포함 금지) */
export function presentKey(k: ApiKeyRowView, meId: string) {
  const status = keyStatus(k);
  const rate = ROLE_RATE[k.role] || ROLE_RATE.admin;
  return {
    id: k.id,
    role: k.role,
    name: k.name,
    masked: maskKey(k.key_prefix, k.key_last4),
    prefix: k.key_prefix,
    last4: k.key_last4,
    status,
    scopes: k.scopes || {},
    scope_summary: summarizeScopes(k.role, k.scopes || {}),
    owner: k.role === 'admin' && k.owner_user_id
      ? { id: k.owner_user_id, name: k.owner_name || '', email: k.owner_email || '' }
      : null,
    member: k.role === 'field' && k.member_user_id ? { id: k.member_user_id, name: k.member_name || '' } : null,
    team: k.role === 'field' ? { id: k.team_id, name: k.team_name || '' } : null,
    is_mine: k.role === 'admin' ? k.owner_user_id === meId : k.member_user_id === meId,
    created_via: k.created_via,
    created_by_name: k.created_by_name || null,
    created_at: k.created_at,
    expires_at: k.expires_at,
    last_used_at: k.last_used_at,
    revoked_at: k.revoked_at,
    revoked_by_name: k.revoked_by_name || null,
    revoke_reason: k.revoke_reason || null,
    rate: {
      per_min: k.rate_per_min > 0 ? k.rate_per_min : rate.perMin,
      per_day: k.rate_per_day > 0 ? k.rate_per_day : rate.perDay,
    },
  };
}

export function daysFromNowIso(days: number): string {
  return new Date(Date.now() + Math.max(1, Math.floor(days)) * 86400000).toISOString();
}
