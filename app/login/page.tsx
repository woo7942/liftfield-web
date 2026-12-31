'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, Suspense } from 'react';
import { supabase } from '@/lib/supabase';
import { completeOnboarding } from '@/lib/onboarding';
import { checkTenantGate } from '@/lib/tenantGate';
import { accountTypeOf } from '@/lib/account';
import PageTitleLogo from '@/components/PageTitleLogo';
import { pickStartPage } from '@/lib/userPrefs';
import { safeRedirectPath } from '@/lib/safeRedirect';
import { superAdminConsoleTarget, isAdminConsolePath } from '@/lib/superAdminLanding';

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [trialBanner, setTrialBanner] = useState('');

  // redirect(기존) · next(별칭) 모두 안전한 내부 경로만 허용 — 오픈 리다이렉트 차단
  const redirectParam = safeRedirectPath(searchParams.get('redirect') || searchParams.get('next'), '');
  const inviteCodeMatch = redirectParam.match(/code=([^&]+)/);
  const inviteCode = inviteCodeMatch ? inviteCodeMatch[1] : '';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setTrialBanner('');

    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (authError) {
        setError('이메일 또는 비밀번호가 올바르지 않습니다.');
        return;
      }

      const uid = data.user?.id;
      if (!uid) { setError('로그인 정보를 확인할 수 없습니다.'); return; }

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
            await completeOnboarding(uid, data.user?.email || email, {
              name: meta.name,
              phone: meta.pending_phone,
              pending_invite_code: meta.pending_invite_code,
              pending_company_name: meta.pending_company_name,
              pending_account_type: meta.pending_account_type || null,
              agree_marketing: meta.pending_agree_marketing,
            });
            router.push(pickStartPage(meta.pending_account_type === 'personal' ? '/work' : '/dashboard'));
            return;
          } catch (e: any) {
            setError(e.message || '가입 처리 중 오류가 발생했어요.');
            await supabase.auth.signOut();
            return;
          }
        }
        setError('사용자 정보를 찾을 수 없습니다.');
        await supabase.auth.signOut();
        return;
      }

      // 개인 계정 판별 (account_type 컬럼이 아직 없으면 'company' 로 본다)
      const isPersonal = accountTypeOf(userData) === 'personal';

      // ── 회사(테넌트) 구독/체험 상태 확인 — 개인은 회사 체험/구독 게이트를 건너뛴다 ──
      if (!isPersonal) {
        const gate = await checkTenantGate(userData.company_id, userData.super_admin === true);
        if (!gate.ok) {
          setError(gate.message);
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

      // 설정 › 현장 편의 › 기본 시작 화면 (저장값이 없으면 기존 흐름 '/dashboard' 그대로)
      // P2 보안 수정(2026-12-31): 내부 경로('/'로 시작, '//'·'\'·'://' 없음)만 허용 — 오픈 리다이렉트 차단
      const redirectUrl = redirectParam || pickStartPage('/dashboard');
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
        setError('접근 권한이 없습니다.');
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
      setError('로그인 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const goSignup = (path: string) => router.push(path);

  return (
    <div className="lf-su">
      <div className="lf-su-card">

        <div className="lf-su-head">
          <div className="lf-su-titlerow">
            <PageTitleLogo size={40} />
            <h1 className="lf-su-title lf-su-title--brand">LiftField</h1>
          </div>
          <p className="lf-su-sub">엘리베이터 관리 시스템</p>
        </div>

        {redirectParam && (
          <div className="lf-lo-info">
            먼저 로그인 후 해당 페이지로 자동 이동합니다!
          </div>
        )}

        {trialBanner && (
          <div className="lf-lo-trial">
            ⏳ {trialBanner}
          </div>
        )}

        <form onSubmit={handleLogin} className="lf-su-form">
          <div className="lf-su-field">
            <label className="lf-su-lbl" htmlFor="lf-lo-email">이메일</label>
            <input
              id="lf-lo-email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="이메일 입력"
              className="lf-su-inp"
              required
            />
          </div>

          <div className="lf-su-field">
            <label className="lf-su-lbl" htmlFor="lf-lo-pw">비밀번호</label>
            <input
              id="lf-lo-pw"
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="비밀번호 입력"
              className="lf-su-inp"
              required
            />
          </div>

          {error && (
            <div className="lf-su-err" role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="lf-su-btn"
          >
            {loading ? '로그인 중...' : '로그인'}
          </button>
        </form>

        <p className="lf-su-foot" style={{ marginTop: 12 }}>
          <button type="button" onClick={() => router.push('/forgot-password')} className="lf-su-link">
            비밀번호를 잊으셨나요?
          </button>
        </p>

        <div className="lf-lo-join">
          <p className="lf-lo-joint">계정이 없으신가요?</p>
          {inviteCode ? (
            <button
              type="button"
              className="lf-su-btn lf-su-btn--ghost"
              onClick={() => goSignup(`/signup?code=${inviteCode}`)}
            >
              초대받은 팀으로 가입하기
            </button>
          ) : (
            <div className="lf-lo-jopts">
              <button
                type="button"
                className="lf-lo-jbtn"
                data-type="personal"
                onClick={() => goSignup('/signup?type=personal')}
              >
                <span className="lf-lo-jic" aria-hidden>👤</span>
                <span className="lf-lo-jtx">
                  <span className="lf-lo-jt">개인으로 시작</span>
                  <span className="lf-lo-jd">혼자 쓰는 1인 작업공간</span>
                </span>
              </button>
              <button
                type="button"
                className="lf-lo-jbtn"
                data-type="company"
                onClick={() => goSignup('/signup?type=company')}
              >
                <span className="lf-lo-jic" aria-hidden>🏢</span>
                <span className="lf-lo-jtx">
                  <span className="lf-lo-jt">회사로 시작</span>
                  <span className="lf-lo-jd">회사 관리자 · 팀원 초대</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="lf-su lf-su-loading">
        <div className="lf-su-spin" />
      </div>
    }>
      <LoginContent />
    </Suspense>
  );
}
