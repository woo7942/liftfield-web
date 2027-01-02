'use client';

// app/login/page.tsx — 로그인 A안 (2단 스플릿 B2B SaaS형 · 2027-01-01)
//  · 시안: work/ui-audit/login-redesign-mockup/a.html
//  · 기존 이메일 로그인·초대 코드·redirect/next 착지 로직은 그대로 보존
//  · 카카오/Google 버튼은 A안대로 노출하되, 환경변수 스위치가 'true' 일 때만 OAuth 를 시작한다
//    (꺼져 있으면 실서버 오류 화면 대신 안내 문구만 띄운다 — lib/oauth.ts)
import { useRouter, useSearchParams } from 'next/navigation';
import { useRef, useState, Suspense } from 'react';
import { supabase } from '@/lib/supabase';
import { completeOnboarding } from '@/lib/onboarding';
import { checkTenantGate } from '@/lib/tenantGate';
import { accountTypeOf } from '@/lib/account';
import { pickStartPage } from '@/lib/userPrefs';
import { safeRedirectPath } from '@/lib/safeRedirect';
import { superAdminConsoleTarget, isAdminConsolePath } from '@/lib/superAdminLanding';
import AuthShell from '@/components/auth/AuthShell';
import { useAuthToast } from '@/components/auth/useAuthToast';
import {
  startOAuthSignIn,
  oauthErrorMessage,
  applyRememberMe,
  type OAuthProvider,
} from '@/lib/oauth';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast, showToast } = useAuthToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [fieldErr, setFieldErr] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState('');
  const [trialBanner, setTrialBanner] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  // redirect(기존) · next(별칭) 모두 안전한 내부 경로만 허용 — 오픈 리다이렉트 차단
  const redirectParam = safeRedirectPath(searchParams.get('redirect') || searchParams.get('next'), '');
  const inviteCodeMatch = redirectParam.match(/code=([^&]+)/);
  let inviteFromQuery = '';
  try {
    inviteFromQuery = decodeURIComponent(inviteCodeMatch ? inviteCodeMatch[1] : '');
  } catch {
    inviteFromQuery = inviteCodeMatch ? inviteCodeMatch[1] : '';
  }
  const inviteCode = (searchParams.get('code') || inviteFromQuery || '').trim().toUpperCase();

  // 초대 코드로 들어온 로그인 화면 → 초대 코드 패널을 펼쳐 코드를 미리 채워 둔다
  const [inviteOpen, setInviteOpen] = useState(!!inviteCode);
  const [inviteInput, setInviteInput] = useState(inviteCode);
  const [inviteErr, setInviteErr] = useState('');

  // /auth/callback 이 문제를 알리고 돌려보낸 경우 (oauth_error)
  const oauthError = searchParams.get('oauth_error');
  const [infoBanner, setInfoBanner] = useState(() => oauthErrorMessage(oauthError));

  const handleSocial = async (provider: OAuthProvider) => {
    const res = await startOAuthSignIn(provider, { next: redirectParam || undefined });
    if (!res.ok && res.message) showToast(res.message);
  };

  const goInviteJoin = () => {
    const code = inviteInput.trim().toUpperCase();
    if (!code) {
      setInviteErr('초대 코드를 입력해주세요.');
      document.getElementById('inviteCode')?.focus();
      return;
    }
    setInviteErr('');
    router.push(`/signup?code=${encodeURIComponent(code)}`);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    setFormError('');
    setTrialBanner('');
    setInfoBanner('');

    // ── 필드 검증 (빈 입력 · 이메일 형식) ──
    const errs: { email?: string; password?: string } = {};
    const em = email.trim();
    if (!em) errs.email = '이메일을 입력해주세요.';
    else if (!EMAIL_RE.test(em)) errs.email = '이메일 형식이 올바르지 않아요. 예: name@company.co.kr';
    if (!password) errs.password = '비밀번호를 입력해주세요.';
    if (errs.email || errs.password) {
      setFieldErr(errs);
      if (errs.email) emailRef.current?.focus();
      else pwRef.current?.focus();
      return;
    }
    setFieldErr({});
    setLoading(true);

    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email: em,
        password,
      });

      if (authError) {
        setFormError('이메일 또는 비밀번호가 올바르지 않습니다.');
        return;
      }

      const uid = data.user?.id;
      if (!uid) { setFormError('로그인 정보를 확인할 수 없습니다.'); return; }

      // '로그인 유지' 체크를 푼 경우 → 세션 쿠키로 전환(브라우저를 닫으면 로그아웃)
      applyRememberMe(remember);

      const { data: userData, error: userError } = await supabase
        .from('users')
        .select('*')
        .eq('id', uid)
        .single();

      if (userError || !userData) {
        // 프로필이 아직 없음 → 이메일 인증 후 첫 로그인일 가능성이 높음
        const meta: any = data.user?.user_metadata || {};
        if (meta.pending_invite_code || meta.pending_company_name || meta.pending_account_type) {
          try {
            await completeOnboarding(uid, data.user?.email || em, {
              name: meta.name,
              phone: meta.pending_phone,
              pending_invite_code: meta.pending_invite_code,
              pending_company_name: meta.pending_company_name,
              pending_account_type: meta.pending_account_type || null,
              agree_marketing: meta.pending_agree_marketing,
            });
            router.push(pickStartPage(meta.pending_account_type === 'personal' ? '/work' : '/dashboard'));
            return;
          } catch (err: any) {
            setFormError(err.message || '가입 처리 중 오류가 발생했어요.');
            await supabase.auth.signOut();
            return;
          }
        }
        setFormError('사용자 정보를 찾을 수 없습니다.');
        await supabase.auth.signOut();
        return;
      }

      // P2-1(100단계): 정지된 계정(status='suspended')은 로그인 차단 — 세션을 바로 해제한다
      if (String((userData as any).status ?? '').trim().toLowerCase() === 'suspended') {
        setFormError('정지된 계정이에요. 회사 관리자에게 문의해 주세요.');
        await supabase.auth.signOut();
        return;
      }

      // 개인 계정 판별 (account_type 컬럼이 아직 없으면 'company' 로 본다)
      const isPersonal = accountTypeOf(userData) === 'personal';

      // 설정 › 현장 편의 › 기본 시작 화면 (저장값이 없으면 기존 흐름 '/dashboard' 그대로)
      const redirectUrl = redirectParam || pickStartPage('/dashboard');

      // ── 구독/체험 상태 확인 ──
      //  · 회사 계정: 회사 대표 관리자 기준(get_company_subscription)
      //  · 개인 계정: 개인 워크스페이스의 14일 체험 만료일 기준 (77단계 — subscription_end_date)
      //    단, 초대코드로 회사 합류(/join)하러 가는 경우에는 막지 않는다 — 합류하면 회사 구독을 따른다
      if (!isPersonal || !redirectUrl.startsWith('/join')) {
        const gate = await checkTenantGate(userData.company_id, userData.super_admin === true);
        if (!gate.ok) {
          setFormError(gate.message);
          await supabase.auth.signOut();
          return;
        }
        if (gate.banner) {
          setTrialBanner(gate.banner);
        }
      }

      const isSuperAdmin = userData.super_admin === true;
      const isAdmin = userData.role === 'admin';
      const isMember = userData.role === 'member';

      // P2 보안 수정(2026-12-31): 내부 경로('/'로 시작, '//'·'\'·'://' 없음)만 허용 — 오픈 리다이렉트 차단
      if (redirectUrl.startsWith('/join')) {
        router.push(redirectUrl);
        return;
      }

      if (isPersonal) {
        // 개인은 운영 대시보드가 없다 → 작업 홈(/work)으로
        router.push(redirectUrl === '/dashboard' ? '/work' : redirectUrl);
        return;
      }

      if (!isSuperAdmin && !isAdmin && !isMember) {
        setFormError('접근 권한이 없습니다.');
        await supabase.auth.signOut();
        return;
      }

      // 개발자(super_admin) 계정 — 활성 대리접속 중이 아니면 운영자 전용 콘솔(/admin)로 바로 착지
      //  · redirect/next 가 /admin 계열이면 그 경로 그대로(/admin · /admin/companies …)
      //  · 없거나 /dashboard·/·/work 등이면 /admin (일반 admin·member·개인 계정은 이 블록을 타지 않음 → 변화 0)
      //  · 활성 대리접속 중('이 회사로 보기')이면 null → 아래 router.push(redirectUrl) 로 대상 회사 화면 이동
      if (isSuperAdmin) {
        const consoleTarget = await superAdminConsoleTarget(userData);
        if (consoleTarget) {
          router.push(isAdminConsolePath(redirectUrl) ? redirectUrl : consoleTarget);
          return;
        }
      }

      router.push(redirectUrl);

    } catch (e: any) {
      setFormError('로그인 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell toast={toast}>
      <section data-view-panel="login" aria-labelledby="loginTitle">
        <div className="card-head">
          <span className="card-kicker">로그인</span>
          <h2 id="loginTitle">다시 오신 걸 환영해요</h2>
          <p className="card-sub">현장 업무를 이어서 하려면 로그인하세요.</p>
        </div>

        {infoBanner && (
          <div className="auth-banner err" role="alert" style={{ marginTop: 12 }}>{infoBanner}</div>
        )}

        {redirectParam && (
          <div className="auth-banner" style={{ marginTop: 12 }}>먼저 로그인 후 해당 페이지로 자동 이동합니다!</div>
        )}

        {trialBanner && (
          <div className="auth-banner warn" style={{ marginTop: 12 }}>⏳ {trialBanner}</div>
        )}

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

        <div className="divider" role="separator"><span>또는 이메일로 로그인</span></div>

        <form id="loginForm" className="form" onSubmit={handleLogin} noValidate>
          <div className="field">
            <label className="lbl" htmlFor="loginEmail">이메일</label>
            <div className="inp-wrap">
              <svg className="inp-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M4 7l8 6 8-6" /></svg>
              <input
                ref={emailRef}
                className={`inp has-ic${fieldErr.email ? ' is-invalid' : ''}`}
                id="loginEmail"
                data-field="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="name@company.co.kr"
                aria-describedby="loginEmailErr"
                aria-invalid={fieldErr.email ? true : undefined}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErr.email) setFieldErr((p) => ({ ...p, email: undefined }));
                }}
              />
            </div>
            <p className="field-err" id="loginEmailErr" data-err-for="email" hidden={!fieldErr.email}>{fieldErr.email || ''}</p>
          </div>

          <div className="field">
            <label className="lbl" htmlFor="loginPw">비밀번호</label>
            <div className="inp-wrap">
              <svg className="inp-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 018 0v2.5" /></svg>
              <input
                ref={pwRef}
                className={`inp has-ic has-btn${fieldErr.password ? ' is-invalid' : ''}`}
                id="loginPw"
                data-field="password"
                type={showPw ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="비밀번호 입력"
                aria-describedby="loginPwErr"
                aria-invalid={fieldErr.password ? true : undefined}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (fieldErr.password) setFieldErr((p) => ({ ...p, password: undefined }));
                }}
              />
              <button
                type="button"
                className={`pw-btn${showPw ? ' is-show' : ''}`}
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? '비밀번호 숨기기' : '비밀번호 표시'}
                aria-pressed={showPw}
                aria-controls="loginPw"
              >
                <svg className="eye eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></svg>
                <svg className="eye eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.6A10 10 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-3.2 4.1" /><path d="M6.4 7.3A17 17 0 002.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1" /><path d="M9.9 9.9a3 3 0 004.2 4.2" /></svg>
              </button>
            </div>
            <p className="field-err" id="loginPwErr" data-err-for="password" hidden={!fieldErr.password}>{fieldErr.password || ''}</p>
          </div>

          <div className="row-between">
            <label className="check">
              <input
                type="checkbox"
                id="loginRemember"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span className="box" aria-hidden="true"></span>
              <span>로그인 유지</span>
            </label>
            <button type="button" className="link-btn" onClick={() => router.push('/forgot-password')}>비밀번호 찾기</button>
          </div>

          {formError && (
            <div className="form-err" role="alert">{formError}</div>
          )}

          <button type="submit" className="btn-primary" disabled={loading} data-login-submit="">
            {loading ? '로그인 중...' : '로그인'}
          </button>
        </form>

        <button
          type="button"
          className="invite-toggle"
          onClick={() => {
            setInviteOpen((v) => {
              const next = !v;
              if (next) window.setTimeout(() => document.getElementById('inviteCode')?.focus(), 0);
              return next;
            });
            setInviteErr('');
          }}
          aria-expanded={inviteOpen}
          aria-controls="invitePanel"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l3 3M14 9l2 2" /></svg>
          <span>초대 코드로 합류하기</span>
          <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
        <div className="invite-panel" id="invitePanel" hidden={!inviteOpen}>
          <label className="lbl" htmlFor="inviteCode">초대 코드</label>
          <div className="invite-row">
            <input
              className={`inp${inviteErr ? ' is-invalid' : ''}`}
              id="inviteCode"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              placeholder="관리자에게 받은 코드"
              aria-describedby="inviteErr"
              aria-invalid={inviteErr ? true : undefined}
              value={inviteInput}
              onChange={(e) => {
                setInviteInput(e.target.value);
                if (inviteErr) setInviteErr('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); goInviteJoin(); }
              }}
            />
            <button type="button" className="btn-soft" onClick={goInviteJoin}>합류하기</button>
          </div>
          <p className="field-err" id="inviteErr" data-err-for="invite" hidden={!inviteErr}>{inviteErr || ''}</p>
          <p className="invite-hint">초대 코드를 넣으면 회사 팀에 바로 합류해요.</p>
        </div>

        <button type="button" className="trial-btn" onClick={() => router.push('/signup')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M8 3v4M16 3v4M3.5 10h17" /></svg>
          <span>처음이신가요? <em>개인 14일 · 회사 1개월 무료 체험 시작</em></span>
        </button>

        <p className="trust-line">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></svg>
          <span>가입 시 이메일 인증 또는 카카오·Google 계정 인증으로 본인 확인을 거쳐요.</span>
        </p>
      </section>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="lf-auth lf-auth-loading">
        <div className="spin" />
      </div>
    }>
      <LoginContent />
    </Suspense>
  );
}
