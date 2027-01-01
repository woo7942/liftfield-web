'use client';

// app/signup/page.tsx — 회원가입 A안 (2단 스플릿 · 2027-01-01)
//  · 시안: work/ui-audit/login-redesign-mockup/a.html (signup 뷰)
//  · 기존 흐름 100% 보존:
//      - 초대 코드 합류(lf_invite_preview / pending_invite_code → lf_accept_invite)
//      - 개인 / 회사 가입(type=personal|company 사전 선택 포함) · 회사명 중복 확인
//      - 이메일 인증 필요 시 "인증 메일을 보냈어요!" 안내
//  · 추가: 간편 로그인(카카오·Google) 온보딩 (?oauth=1 — 콜백에서 users 행이 없을 때)
import { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { completeOnboarding } from '@/lib/onboarding';
import { safeRedirectPath } from '@/lib/safeRedirect';
import AuthShell from '@/components/auth/AuthShell';
import { useAuthToast } from '@/components/auth/useAuthToast';
import { startOAuthSignIn, type OAuthProvider } from '@/lib/oauth';

interface InvitePreview {
  companyDisplayName: string;
  teamName: string;
  role: 'member' | 'admin';
  remaining: number;
}

type AccountChoice = 'personal' | 'company';
type FieldKey = 'accountType' | 'name' | 'company' | 'email' | 'password' | 'password2';
type FieldErrs = Partial<Record<FieldKey, string>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const FIELD_ID: Record<FieldKey, string> = {
  accountType: 'suAcctPersonal',
  name: 'suName',
  company: 'suCompany',
  email: 'suEmail',
  password: 'suPw',
  password2: 'suPw2',
};

function SignupContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast, showToast } = useAuthToast();

  const codeParam = (searchParams.get('code') || '').toUpperCase();
  const typeParam = searchParams.get('type');
  const isOAuth = searchParams.get('oauth') === '1';
  const nextParam = safeRedirectPath(searchParams.get('next'), '');

  const isInvite = !!codeParam;

  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState('');
  const [checkingInvite, setCheckingInvite] = useState(!!codeParam);

  // 개인 / 회사 선택 (초대코드가 있으면 쓰지 않음 — 초대 합류는 기존 흐름 그대로)
  const [accountChoice, setAccountChoice] = useState<AccountChoice | null>(
    typeParam === 'personal' || typeParam === 'company' ? (typeParam as AccountChoice) : null
  );

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showPw2, setShowPw2] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [agreeMarketing, setAgreeMarketing] = useState(false);

  const [fieldErr, setFieldErr] = useState<FieldErrs>({});
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState('');
  const [needsEmailConfirm, setNeedsEmailConfirm] = useState(false);

  // ── 간편 로그인 온보딩 (?oauth=1) ──
  const [oauthPhase, setOauthPhase] = useState<'checking' | 'ready' | 'nosession'>(isOAuth ? 'checking' : 'ready');
  const [oauthUid, setOauthUid] = useState('');
  const [oauthEmail, setOauthEmail] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);

  const isPersonal = !isInvite && accountChoice === 'personal';
  const isCompany = !isInvite && accountChoice === 'company';

  // 초대 코드 확인 (기존과 동일 RPC · 최소 필드)
  useEffect(() => {
    if (!codeParam) { setCheckingInvite(false); return; }
    let alive = true;
    const check = async () => {
      // S1: invitations 테이블은 anon 조회 불가 — 최소 필드만 돌려주는 정의자 RPC 로 확인한다
      const { data, error: err } = await supabase.rpc('lf_invite_preview', { p_code: codeParam });
      if (!alive) return;
      const row: any = Array.isArray(data) ? data[0] : data;

      if (err || !row) {
        setInviteError('유효하지 않거나 만료된 초대코드예요.');
        setCheckingInvite(false);
        return;
      }
      const state = String(row.state || '');
      if (state === 'expired') {
        setInviteError('만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.');
        setCheckingInvite(false);
        return;
      }
      if (state === 'full') {
        setInviteError('초대 가능 인원이 초과됐어요.');
        setCheckingInvite(false);
        return;
      }
      if (state === 'seats_full') {
        setInviteError('회사 최대 인원이 가득 차서 더 이상 합류할 수 없어요. 관리자에게 문의해주세요.');
        setCheckingInvite(false);
        return;
      }
      if (state !== 'ok') {
        setInviteError('유효하지 않거나 만료된 초대코드예요.');
        setCheckingInvite(false);
        return;
      }
      setInvitePreview({
        companyDisplayName: row.company_display_name || '초대받은 회사',
        teamName: row.team_name || '',
        role: row.role === 'admin' ? 'admin' : 'member',
        remaining: Number(row.remaining) || 0,
      });
      setCheckingInvite(false);
    };
    check();
    return () => { alive = false; };
  }, [codeParam]);

  // 간편 로그인 직후 — 콜백이 만들어 둔 세션 확인 (이미 가입된 계정이면 바로 보내 버린다)
  useEffect(() => {
    if (!isOAuth) return;
    let alive = true;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const u = data.session?.user;
        if (!u) { if (alive) setOauthPhase('nosession'); return; }

        const meta: any = u.user_metadata || {};
        const presetName = String(meta.name || meta.full_name || meta.nickname || meta.preferred_username || '').trim();
        if (!alive) return;
        setOauthUid(u.id);
        setOauthEmail(u.email || '');
        setName((prev) => prev || presetName);

        // 이미 users 행이 있으면(예: 새로고침) 온보딩을 다시 시키지 않는다
        const { data: existing } = await supabase.from('users').select('id, account_type').eq('id', u.id).maybeSingle();
        if (existing) {
          router.replace(nextParam || (existing.account_type === 'personal' ? '/work' : '/dashboard'));
          return;
        }
        if (alive) setOauthPhase('ready');
      } catch {
        if (alive) setOauthPhase('nosession');
      }
    })();
    return () => { alive = false; };
  }, [isOAuth, nextParam, router]);

  const setField = (key: FieldKey, msg: string) => {
    setFieldErr((p) => ({ ...p, [key]: msg || undefined }));
  };
  const clearField = (key: FieldKey) => {
    setFieldErr((p) => {
      if (!p[key]) return p;
      const next = { ...p };
      delete next[key];
      return next;
    });
  };

  const handleSocial = async (provider: OAuthProvider) => {
    const res = await startOAuthSignIn(provider, { invite: codeParam || undefined });
    if (!res.ok && res.message) showToast(res.message);
  };

  const companyNameTaken = async (): Promise<'taken' | 'error' | 'ok'> => {
    const { data: existingCompany, error: companyCheckError } = await supabase
      .from('companies')
      .select('id')
      .ilike('name', companyName.trim())
      .maybeSingle();
    if (companyCheckError) return 'error';
    return existingCompany ? 'taken' : 'ok';
  };

  const validate = (): FieldErrs => {
    const errs: FieldErrs = {};
    if (!isInvite && !accountChoice) errs.accountType = '개인 또는 회사 중 하나를 선택해주세요.';
    if (!name.trim()) errs.name = '이름을 입력해주세요.';
    if (isCompany && !companyName.trim()) errs.company = '회사명을 입력해주세요.';
    if (!isOAuth) {
      const em = email.trim();
      if (!em) errs.email = '이메일을 입력해주세요.';
      else if (!EMAIL_RE.test(em)) errs.email = '이메일 형식이 올바르지 않아요. 예: name@company.co.kr';
      if (password.length < 6) errs.password = '비밀번호는 6자 이상 입력해주세요.';
      if (!password2 || password !== password2) errs.password2 = '비밀번호가 일치하지 않아요.';
    }
    return errs;
  };

  const applyFieldErrors = (errs: FieldErrs) => {
    setFieldErr(errs);
    const first = (['accountType', 'name', 'company', 'email', 'password', 'password2'] as FieldKey[]).find((k) => errs[k]);
    if (first) document.getElementById(FIELD_ID[first])?.focus();
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setFormError('');

    if (isOAuth && oauthPhase !== 'ready') return;
    if (isInvite && inviteError) { setFormError(inviteError); return; }

    const errs = validate();
    if (Object.keys(errs).length) { applyFieldErrors(errs); return; }
    setFieldErr({});

    const pendingAccountType: AccountChoice | null = isInvite ? null : accountChoice;
    const pendingCompanyName = isCompany ? companyName.trim() : null;

    setLoading(true);
    try {
      if (isOAuth) {
        // ── 간편 로그인 온보딩: 회원 유형·회사명 확인 후 users 행 생성 ──
        if (isCompany) {
          const dup = await companyNameTaken();
          if (dup === 'error') { setFormError('회사명 확인 중 오류가 발생했어요. 다시 시도해주세요.'); return; }
          if (dup === 'taken') { setFormError('이미 등록된 회사명이에요. 같은 회사에 합류하려면 관리자에게 초대코드를 요청해주세요.'); return; }
        }
        if (!oauthUid || !oauthEmail) {
          setFormError('간편 로그인 정보를 확인할 수 없어요. 다시 시도해 주세요.');
          setOauthPhase('nosession');
          return;
        }
        await completeOnboarding(oauthUid, oauthEmail, {
          name: name.trim(),
          phone: phone.trim(),
          pending_invite_code: codeParam || null,
          pending_company_name: pendingCompanyName,
          pending_account_type: pendingAccountType,
          agree_marketing: agreeMarketing,
        });
        router.replace(nextParam || (pendingAccountType === 'personal' ? '/work' : '/dashboard'));
        return;
      }

      // ── 이메일 가입 (기존 흐름 그대로) ──
      // 회사 관리자 가입(초대코드 없음 + 회사로 시작)만 회사명 중복 확인
      if (isCompany) {
        const dup = await companyNameTaken();
        if (dup === 'error') { setFormError('회사명 확인 중 오류가 발생했어요. 다시 시도해주세요.'); return; }
        if (dup === 'taken') { setFormError('이미 등록된 회사명이에요. 같은 회사에 합류하려면 관리자에게 초대코드를 요청해주세요.'); return; }
      }

      const { data, error: signUpError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            name: name.trim(),
            pending_invite_code: codeParam || null,
            pending_company_name: pendingCompanyName,
            pending_account_type: pendingAccountType,
            pending_phone: phone.trim() || null,
            pending_agree_marketing: agreeMarketing,
          },
        },
      });

      if (signUpError) {
        if (signUpError.message.includes('already registered') || signUpError.message.includes('User already')) {
          setFormError('이미 가입된 이메일이에요. 로그인해주세요.');
        } else {
          setFormError('가입 중 오류가 발생했어요: ' + signUpError.message);
        }
        return;
      }

      // Supabase는 이미 가입 + 인증 완료된 이메일로 signUp을 호출해도
      // 에러 없이 성공한 것처럼 응답하면서 identities를 빈 배열로 돌려준다.
      if (data.user && data.user.identities && data.user.identities.length === 0) {
        setFormError('이미 가입된 이메일이에요. 로그인해주세요.');
        return;
      }

      const uid = data.user?.id;
      if (!uid) { setFormError('계정 생성에 실패했어요. 다시 시도해주세요.'); return; }

      if (!data.session) {
        setNeedsEmailConfirm(true);
        return;
      }

      await completeOnboarding(uid, email.trim(), {
        name: name.trim(),
        phone: phone.trim(),
        pending_invite_code: codeParam || null,
        pending_company_name: pendingCompanyName,
        pending_account_type: pendingAccountType,
        agree_marketing: agreeMarketing,
      });

      // 개인은 회사 대시보드 없이 작업 홈(/work)으로, 회사·초대 합류는 기존처럼 /dashboard
      router.push(pendingAccountType === 'personal' ? '/work' : '/dashboard');
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (/duplicate key|users_email|already registered/i.test(msg)) {
        setFormError('이미 같은 이메일로 가입된 계정이 있어요. 이메일로 로그인해 주세요.');
      } else {
        setFormError(msg || '가입 처리 중 오류가 발생했어요.');
      }
    } finally {
      setLoading(false);
    }
  };

  // 이메일 가입: 계정 유형(개인/회사)은 폼 안에서 고르므로 폼을 항상 보여 준다 (초대 코드도 동일)
  // 간편 로그인 온보딩: 세션 확인이 끝난 뒤에만 폼을 보여 준다
  const showForm = isOAuth ? oauthPhase === 'ready' : true;

  const trialKicker = isPersonal ? '개인 14일 무료 체험' : isCompany ? '회사 1개월 무료 체험' : '개인 14일 · 회사 1개월 무료 체험';
  const kicker = isOAuth ? '간편 로그인 가입' : isInvite ? '초대 코드 합류' : trialKicker;
  const heading = isOAuth ? '거의 다 됐어요' : '회원가입';
  const sub = isOAuth
    ? '카카오·Google 인증을 마쳤어요. 이름과 회사 정보만 입력하면 시작할 수 있어요.'
    : isInvite
      ? '초대받은 팀에 합류해요. 정보를 입력하면 팀에 바로 합류합니다.'
      : '개인 또는 회사 계정을 골라 시작하세요. 개인 14일 · 회사 1개월 무료 체험(카드 등록 없음), 체험 후 유료 구독이에요.';

  return (
    <AuthShell toast={toast}>
      <section data-view-panel="signup" aria-labelledby="signupTitle">
        <div className="card-head">
          <span className="card-kicker">{kicker}</span>
          <h2 id="signupTitle">{heading}</h2>
          <p className="card-sub">{sub}</p>
        </div>

        {/* ── 간편 로그인 온보딩: 인증된 계정 ── */}
        {isOAuth && oauthPhase === 'ready' && (
          <div className="oauth-who" style={{ marginTop: 14 }}>
            <span className="oauth-who-ic" aria-hidden="true">✓</span>
            <span className="oauth-who-tx">
              <b>{oauthEmail}</b>
              <span>간편 로그인 인증 완료 · 이 이메일로 계정이 만들어져요</span>
            </span>
          </div>
        )}

        {isOAuth && oauthPhase === 'checking' && (
          <div className="auth-banner" style={{ marginTop: 14 }}>간편 로그인 정보를 확인하고 있어요...</div>
        )}

        {isOAuth && oauthPhase === 'nosession' && (
          <div className="done-panel">
            <div className="done-ic" aria-hidden="true">!</div>
            <p className="done-t">간편 로그인 정보가 없어요</p>
            <p className="done-d">로그인이 만료됐거나 이미 처리된 요청이에요. 로그인 화면에서 다시 시도해 주세요.</p>
            <button type="button" className="btn-primary" onClick={() => router.push('/login')}>로그인 화면으로</button>
          </div>
        )}

        {/* ── 간편 로그인 버튼 (이메일 가입 화면에서도 사용 가능) ── */}
        {!isOAuth && (
          <>
            <div className="social-stack">
              <button type="button" className="btn-social kakao" onClick={() => handleSocial('kakao')}>
                <svg className="s-ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="#191919" d="M12 3C6.48 3 2 6.58 2 11c0 2.79 1.86 5.24 4.66 6.68-.2.72-.73 2.64-.84 3.05-.13.5.19.49.4.36.16-.1 2.58-1.75 3.62-2.46.68.1 1.38.15 2.16.15 5.52 0 10-3.58 10-8S17.52 3 12 3z" /></svg>
                <span>카카오로 계속하기</span>
              </button>
              <button type="button" className="btn-social google" onClick={() => handleSocial('google')}>
                <svg className="s-ic" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>Google로 계속하기</span>
              </button>
            </div>

            <div className="divider" role="separator"><span>또는 이메일로 가입</span></div>
          </>
        )}

        {/* ── 초대 코드 확인 상태 (이메일 가입 · 간편 로그인 온보딩 공통) ── */}
        {checkingInvite && (
          <div className="auth-banner" style={isOAuth ? { marginTop: 10 } : undefined}>초대코드 확인 중...</div>
        )}

        {!checkingInvite && isInvite && invitePreview && (
          <div className="inv-sum" style={isOAuth ? { marginTop: 10 } : undefined}>
            <p className="inv-sum-t">✓ 유효한 초대코드예요</p>
            <div className="inv-row">
              <span>회사명</span>
              <b>{invitePreview.companyDisplayName}</b>
            </div>
            <div className="inv-row">
              <span>팀명</span>
              <b className="team">{invitePreview.teamName}</b>
            </div>
            <div className="inv-row">
              <span>역할</span>
              <b>{invitePreview.role === 'admin' ? '추가 관리자' : '팀원'}</b>
            </div>
            <div className="inv-row">
              <span>남은 초대 인원</span>
              <b>{invitePreview.remaining}명</b>
            </div>
          </div>
        )}

        {!checkingInvite && isInvite && inviteError && (
          <div className="auth-banner err" role="alert" style={isOAuth ? { marginTop: 10 } : undefined}>⚠️ {inviteError}</div>
        )}

        {needsEmailConfirm ? (
          <div className="done-panel">
            <div className="done-ic" aria-hidden="true">✉️</div>
            <p className="done-t">인증 메일을 보냈어요!</p>
            <p className="done-d">
              <b>{email}</b>로 전송된 링크를 눌러 인증을 완료하시면
              {isInvite
                ? ' 자동으로 팀에 합류돼요.'
                : isPersonal
                  ? ' 바로 로그인해서 개인 작업공간을 시작할 수 있어요.'
                  : ' 바로 로그인해서 시작할 수 있어요.'}
            </p>
            <button type="button" className="btn-primary" onClick={() => router.push('/login')}>
              로그인 화면으로
            </button>
          </div>
        ) : showForm ? (
          <form id="signupForm" className="form" onSubmit={handleSignup} noValidate style={{ marginTop: isOAuth ? 14 : 0 }}>
            {!isInvite && (
              <fieldset className="acct-set">
                <legend className="lbl">계정 유형</legend>
                <div className="acct-grid">
                  <button
                    type="button"
                    id="suAcctPersonal"
                    className="acct-opt"
                    data-account-type="personal"
                    aria-pressed={accountChoice === 'personal'}
                    onClick={() => { setAccountChoice('personal'); clearField('accountType'); clearField('company'); }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
                    <span className="ao-tx"><b>개인으로 시작</b><span>14일 무료 체험 · 1인 작업공간</span></span>
                  </button>
                  <button
                    type="button"
                    className="acct-opt"
                    data-account-type="company"
                    aria-pressed={accountChoice === 'company'}
                    onClick={() => { setAccountChoice('company'); clearField('accountType'); }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 7h2M14 7h2M8 11h2M14 11h2M8 15h2M14 15h2M10 21v-3h4v3" /></svg>
                    <span className="ao-tx"><b>회사로 시작</b><span>1개월 무료 체험 · 팀원 초대</span></span>
                  </button>
                </div>
                <p className="field-err" data-err-for="accountType" hidden={!fieldErr.accountType}>{fieldErr.accountType || ''}</p>
              </fieldset>
            )}

            <div className="field">
              <label className="lbl" htmlFor="suName">이름</label>
              <input
                ref={nameRef}
                className={`inp${fieldErr.name ? ' is-invalid' : ''}`}
                id="suName"
                data-field="name"
                type="text"
                autoComplete="name"
                placeholder="홍길동"
                aria-describedby="suNameErr"
                aria-invalid={fieldErr.name ? true : undefined}
                value={name}
                onChange={(e) => { setName(e.target.value); clearField('name'); }}
              />
              <p className="field-err" id="suNameErr" data-err-for="name" hidden={!fieldErr.name}>{fieldErr.name || ''}</p>
            </div>

            {isCompany && (
              <div className="field">
                <label className="lbl" htmlFor="suCompany">회사명</label>
                <input
                  className={`inp${fieldErr.company ? ' is-invalid' : ''}`}
                  id="suCompany"
                  data-field="company"
                  type="text"
                  autoComplete="organization"
                  placeholder="예: 한빛승강기"
                  aria-describedby="suCompanyErr"
                  aria-invalid={fieldErr.company ? true : undefined}
                  value={companyName}
                  onChange={(e) => { setCompanyName(e.target.value); clearField('company'); }}
                />
                <p className="field-err" id="suCompanyErr" data-err-for="company" hidden={!fieldErr.company}>{fieldErr.company || ''}</p>
              </div>
            )}

            {!isOAuth && (
              <div className="field">
                <label className="lbl" htmlFor="suEmail">이메일</label>
                <input
                  className={`inp${fieldErr.email ? ' is-invalid' : ''}`}
                  id="suEmail"
                  data-field="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="name@company.co.kr"
                  aria-describedby="suEmailErr"
                  aria-invalid={fieldErr.email ? true : undefined}
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); clearField('email'); }}
                />
                <p className="field-err" id="suEmailErr" data-err-for="email" hidden={!fieldErr.email}>{fieldErr.email || ''}</p>
              </div>
            )}

            <div className="field">
              <label className="lbl" htmlFor="suPhone">휴대폰 <span className="opt">(선택)</span></label>
              <input
                className="inp"
                id="suPhone"
                data-field="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="비상 연락처로만 사용해요"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>

            {!isOAuth && (
              <>
                <div className="field">
                  <label className="lbl" htmlFor="suPw">비밀번호</label>
                  <div className="inp-wrap">
                    <input
                      className={`inp has-btn${fieldErr.password ? ' is-invalid' : ''}`}
                      id="suPw"
                      data-field="password"
                      type={showPw ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="6자 이상"
                      aria-describedby="suPwErr"
                      aria-invalid={fieldErr.password ? true : undefined}
                      value={password}
                      onChange={(e) => { setPassword(e.target.value); clearField('password'); }}
                    />
                    <button
                      type="button"
                      className={`pw-btn${showPw ? ' is-show' : ''}`}
                      onClick={() => setShowPw((v) => !v)}
                      aria-label={showPw ? '비밀번호 숨기기' : '비밀번호 표시'}
                      aria-pressed={showPw}
                      aria-controls="suPw"
                    >
                      <svg className="eye eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></svg>
                      <svg className="eye eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.6A10 10 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-3.2 4.1" /><path d="M6.4 7.3A17 17 0 002.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1" /><path d="M9.9 9.9a3 3 0 004.2 4.2" /></svg>
                    </button>
                  </div>
                  <p className="field-err" id="suPwErr" data-err-for="password" hidden={!fieldErr.password}>{fieldErr.password || ''}</p>
                </div>

                <div className="field">
                  <label className="lbl" htmlFor="suPw2">비밀번호 확인</label>
                  <div className="inp-wrap">
                    <input
                      className={`inp has-btn${fieldErr.password2 ? ' is-invalid' : ''}`}
                      id="suPw2"
                      data-field="password2"
                      type={showPw2 ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="한 번 더 입력"
                      aria-describedby="suPw2Err"
                      aria-invalid={fieldErr.password2 ? true : undefined}
                      value={password2}
                      onChange={(e) => { setPassword2(e.target.value); clearField('password2'); }}
                    />
                    <button
                      type="button"
                      className={`pw-btn${showPw2 ? ' is-show' : ''}`}
                      onClick={() => setShowPw2((v) => !v)}
                      aria-label={showPw2 ? '비밀번호 숨기기' : '비밀번호 표시'}
                      aria-pressed={showPw2}
                      aria-controls="suPw2"
                    >
                      <svg className="eye eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></svg>
                      <svg className="eye eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.6A10 10 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-3.2 4.1" /><path d="M6.4 7.3A17 17 0 002.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1" /><path d="M9.9 9.9a3 3 0 004.2 4.2" /></svg>
                    </button>
                  </div>
                  <p className="field-err" id="suPw2Err" data-err-for="password2" hidden={!fieldErr.password2}>{fieldErr.password2 || ''}</p>
                </div>
              </>
            )}

            <label className="check">
              <input
                type="checkbox"
                id="agreeMarketing"
                checked={agreeMarketing}
                onChange={(e) => setAgreeMarketing(e.target.checked)}
              />
              <span className="box" aria-hidden="true"></span>
              <span>마케팅 정보 수신 동의 (선택)</span>
            </label>

            <p className="trust-note">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></svg>
              {isOAuth ? (
                <span><b>본인 확인 완료</b> — 카카오·Google 계정 인증으로 확인됐어요. 휴대폰 번호는 선택이며 비상 연락처로만 쓰여요.</span>
              ) : (
                <span><b>가입 시 본인 확인</b> — 이메일 인증 링크로 확인해요. 카카오·Google 가입은 해당 계정 인증으로 처리돼요. 휴대폰 번호는 선택이며 비상 연락처로만 쓰여요.</span>
              )}
            </p>

            {formError && (
              <div className="form-err" role="alert">{formError}</div>
            )}

            <button
              type="submit"
              disabled={loading || (isInvite && (checkingInvite || !!inviteError))}
              className="btn-primary"
            >
              {loading ? '가입 처리 중...' : isOAuth ? '시작하기' : '회원가입'}
            </button>
          </form>
        ) : null}

        <p className="switch-line">
          이미 계정이 있으신가요?{' '}
          <button
            type="button"
            className="link-btn strong"
            onClick={() => router.push(codeParam ? `/login?redirect=${encodeURIComponent(`/join?code=${codeParam}`)}` : '/login')}
          >
            로그인
          </button>
        </p>
      </section>
    </AuthShell>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={
      <div className="lf-auth lf-auth-loading">
        <div className="spin" />
      </div>
    }>
      <SignupContent />
    </Suspense>
  );
}
