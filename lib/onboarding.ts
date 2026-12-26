import { supabase } from '@/lib/supabase';
import { isMissingAccountTypeColumn } from '@/lib/account';

interface OnboardingMeta {
  name?: string;
  phone?: string;
  pending_invite_code?: string | null;
  pending_company_name?: string | null;
  pending_account_type?: 'personal' | 'company' | null;
  agree_marketing?: boolean;
}

const TRIAL_DAYS = 15;
const GRACE_DAYS = 90; // 체험 종료 후 데이터가 보존되는 유예 기간(관리자 수동 확인 전까지 삭제하지 않음)

export async function completeOnboarding(uid: string, email: string, meta: OnboardingMeta) {
  const { data: existing } = await supabase
    .from('users')
    .select('id')
    .eq('id', uid)
    .maybeSingle();

  if (existing) return { ok: true };

  const now = new Date().toISOString();
  const inviteCode = (meta.pending_invite_code || '').trim().toUpperCase();

  if (inviteCode) {
    const { data: invRows, error: invError } = await supabase
      .from('invitations')
      .select('*')
      .eq('code', inviteCode)
      .eq('status', 'active');

    if (invError || !invRows || invRows.length === 0) {
      throw new Error('초대코드가 유효하지 않아요. 관리자에게 새 코드를 요청해주세요.');
    }
    const inv = invRows[0];
    const expireAt = inv.expire_at ? new Date(inv.expire_at) : null;
    if (expireAt && expireAt < new Date()) {
      throw new Error('초대코드가 만료됐어요. 관리자에게 새 코드를 요청해주세요.');
    }
    if ((inv.used_count || 0) >= inv.max_members) {
      throw new Error('초대 가능 인원이 초과됐어요. 관리자에게 문의해주세요.');
    }

    const { error: insertError } = await supabase.from('users').insert({
      id: uid,
      email,
      name: meta.name || '',
      phone: meta.phone || '',
      role: 'member',
      team: inv.team_name || '',
      status: 'approved',
      permissions: {},
      company_id: inv.company_id,
      company_display_name: inv.company_display_name || '',
      super_admin: false,
      subscription_plan: 'company',
      subscription_status: 'active',
      subscription: 'company',
      max_members: 1,
      joined_at: now,
      created_at: now,
      updated_at: now,
      agree_marketing: meta.agree_marketing || false,
      created_from: 'web_signup',
    });
    if (insertError) throw insertError;

    await supabase.rpc('increment_invitation_used_count', { invitation_id: inv.id });
    return { ok: true, companyId: inv.company_id, team: inv.team_name };
  }

  // ── 초대코드 없음 + 개인으로 시작 → 1인 워크스페이스 (회사·팀·초대 없음) ──
  //    기존 회사와 똑같이 company_id 하나를 발급해 모든 테이블의 company_id 격리를 그대로 쓴다.
  //    role='admin' 은 "내 워크스페이스 전체의 주인"이라는 뜻 (회사 전용 화면은 account_type 으로 막는다).
  if (meta.pending_account_type === 'personal') {
    const workspaceId = crypto.randomUUID();
    const personalRow: Record<string, any> = {
      id: uid,
      email,
      name: meta.name || '',
      phone: meta.phone || '',
      role: 'admin',
      team: '',
      status: 'approved',
      permissions: {},
      company_id: workspaceId,
      company_display_name: '',
      super_admin: false,
      account_type: 'personal',
      subscription_plan: 'personal',
      subscription_status: 'active',
      subscription: 'personal',
      max_members: 1,
      joined_at: now,
      created_at: now,
      updated_at: now,
      agree_marketing: meta.agree_marketing || false,
      created_from: 'web_signup',
    };

    let { error: insertError } = await supabase.from('users').insert(personalRow);
    if (insertError && isMissingAccountTypeColumn(insertError)) {
      // users.account_type 컬럼이 아직 DB에 없을 때 — 그 컬럼만 빼고 다시 저장한다.
      // (subscription_plan='personal' 로 개인 계정을 판별하므로 화면 동작은 그대로 유지)
      const fallbackRow = { ...personalRow };
      delete fallbackRow.account_type;
      const retry = await supabase.from('users').insert(fallbackRow);
      insertError = retry.error;
    }
    if (insertError) throw insertError;

    return { ok: true, companyId: workspaceId, team: '', accountType: 'personal' as const };
  }

  // ── 초대코드 없음 → 신규 회사 관리자로 가입 ──
  const companyName = (meta.pending_company_name || '').trim();
  if (!companyName) {
    throw new Error('회사명이 입력되지 않았어요. 다시 시도해주세요.');
  }

  const newCompanyId = crypto.randomUUID();
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  const dataDeletionAt = new Date(trialEndsAt.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000);

  // 관리자 계정 생성 — 체험/구독 상태는 users 테이블 한 곳에서만 관리
  const { error: insertError } = await supabase.from('users').insert({
    id: uid,
    email,
    name: meta.name || '',
    phone: meta.phone || '',
    role: 'admin',
    team: '',
    status: 'approved',
    permissions: {},
    company_id: newCompanyId,
    company_display_name: companyName,
    super_admin: false,
    subscription_plan: 'trial',
    subscription_status: 'active',
    subscription: 'trial',
    subscription_end_date: trialEndsAt.toISOString(),
    data_deletion_at: dataDeletionAt.toISOString(),
    max_members: 5,
    joined_at: now,
    created_at: now,
    updated_at: now,
    agree_marketing: meta.agree_marketing || false,
    created_from: 'web_signup',
  });
  if (insertError) throw insertError;

  return { ok: true, companyId: newCompanyId, team: '', accountType: 'company' as const };
}
