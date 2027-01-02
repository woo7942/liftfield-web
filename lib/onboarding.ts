import { supabase } from '@/lib/supabase';
import { isMissingAccountTypeColumn } from '@/lib/account';
import { newTrialEnd, newDataDeletionAt } from '@/lib/trial';

interface OnboardingMeta {
  name?: string;
  phone?: string;
  pending_invite_code?: string | null;
  pending_company_name?: string | null;
  pending_account_type?: 'personal' | 'company' | null;
  agree_marketing?: boolean;
}

// 체험 기간 정책(2027-01-02 · 77단계): 개인 14일 · 회사 30일 — lib/trial.ts
//  · 개인: subscription_plan='personal' · subscription_end_date = now + 14일
//  · 회사: subscription_plan='trial'    · subscription_end_date = now + 30일 · data_deletion_at = 체험종료 + 90일
//  · 기존 회원의 만료일은 이 코드가 건드리지 않는다(신규 INSERT 시에만 기록)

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
    // B5: 초대 확인·users INSERT·used_count +1 을 정의자 RPC 한 번(한 트랜잭션)으로 처리.
    //     - 좌석(대표 관리자 max_members)·만료·인원 초과는 RPC 가 거부한다
    //     - role 은 invitations.role (팀원 / 추가 관리자)
    const { data: rpcData, error: rpcError } = await supabase.rpc('lf_accept_invite', {
      p_code: inviteCode,
      p_name: meta.name || '',
      p_phone: meta.phone || '',
      p_agree_marketing: meta.agree_marketing || false,
    });
    if (rpcError) {
      throw new Error(rpcError.message || '초대코드로 합류하지 못했어요. 관리자에게 새 코드를 요청해주세요.');
    }
    const res: any = rpcData && typeof rpcData === 'object' ? rpcData : null;
    if (res && res.ok === false) {
      throw new Error(res.message || '초대코드로 합류하지 못했어요. 관리자에게 새 코드를 요청해주세요.');
    }
    return { ok: true, companyId: res?.company_id, team: res?.team };
  }

  // ── 초대코드 없음 + 개인으로 시작 → 1인 워크스페이스 (회사·팀·초대 없음) ──
  //    기존 회사와 똑같이 company_id 하나를 발급해 모든 테이블의 company_id 격리를 그대로 쓴다.
  //    role='admin' 은 "내 워크스페이스 전체의 주인"이라는 뜻 (회사 전용 화면은 account_type 으로 막는다).
  if (meta.pending_account_type === 'personal') {
    const workspaceId = crypto.randomUUID();
    const personalTrialEndsAt = newTrialEnd('personal');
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
      subscription_end_date: personalTrialEndsAt.toISOString(),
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
  const trialEndsAt = newTrialEnd('company');
  const dataDeletionAt = newDataDeletionAt(trialEndsAt);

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

  // 신규 회사 행 자동 생성(91단계 · P1-2) — 가입 직후부터 견적서 회사정보·홈택스 공급자 정보·운영 콘솔 스위치가 저장된다.
  //  · companies RLS(companies_auth): id = my_company_id() 또는 owner_uid = auth.uid() — users 행을 막 넣은 뒤라 내 회사 id 로 통과
  //  · 같은 id·이름(lower(name) unique) 행이 이미 있으면 무시(23505) — 회사 행 때문에 가입 자체가 실패하지 않도록 best-effort
  //    (실패해도 이후 견적서 저장·홈택스 저장이 upsert 로 회사 행을 만들 수 있다)
  try {
    const { error: companyError } = await supabase.from('companies').insert({
      id: newCompanyId,
      name: companyName,
      company_name: companyName,
      owner_uid: uid,
      owner_name: meta.name || '',
      created_at: now,
      updated_at: now,
    });
    if (companyError && companyError.code !== '23505') {
      console.warn('[onboarding] companies 행 자동 생성 실패(가입은 계속):', companyError.message || companyError);
    }
  } catch (e) {
    console.warn('[onboarding] companies 행 자동 생성 예외(가입은 계속):', e);
  }

  return { ok: true, companyId: newCompanyId, team: '', accountType: 'company' as const };
}
