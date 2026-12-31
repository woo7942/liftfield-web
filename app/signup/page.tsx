'use client';

import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { completeOnboarding } from '@/lib/onboarding';
import PageTitleLogo from '@/components/PageTitleLogo';

interface InvitePreview {
  companyDisplayName: string;
  teamName: string;
  role: 'member' | 'admin';
  remaining: number;
}

type AccountChoice = 'personal' | 'company';

function SignupContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const codeParam = (searchParams.get('code') || '').toUpperCase();
  const typeParam = searchParams.get('type');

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
  const [companyName, setCompanyName] = useState('');
  const [agreeMarketing, setAgreeMarketing] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [needsEmailConfirm, setNeedsEmailConfirm] = useState(false);

  const isInvite = !!codeParam;
  const isPersonal = !isInvite && accountChoice === 'personal';
  const isCompany = !isInvite && accountChoice === 'company';
  const showForm = isInvite || accountChoice !== null;

  useEffect(() => {
    if (!codeParam) { setCheckingInvite(false); return; }
    const check = async () => {
      // S1: invitations 테이블은 anon 조회 불가 — 최소 필드만 돌려주는 정의자 RPC 로 확인한다
      const { data, error: err } = await supabase.rpc('lf_invite_preview', { p_code: codeParam });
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
  }, [codeParam]);

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!isInvite && !accountChoice) { setError('개인 또는 회사 중 하나를 선택해주세요.'); return; }
    if (!name.trim()) { setError('이름을 입력해주세요.'); return; }
    if (!email.trim()) { setError('이메일을 입력해주세요.'); return; }
    if (password.length < 6) { setError('비밀번호는 6자 이상 입력해주세요.'); return; }
    if (password !== password2) { setError('비밀번호가 일치하지 않아요.'); return; }
    if (isCompany && !companyName.trim()) { setError('회사명을 입력해주세요.'); return; }
    if (isInvite && inviteError) { setError(inviteError); return; }

    setLoading(true);
    try {
      // 회사 관리자 가입(초대코드 없음 + 회사로 시작)만 회사명 중복 확인 (기존과 동일)
      if (isCompany) {
        const { data: existingCompany, error: companyCheckError } = await supabase
          .from('companies')
          .select('id')
          .ilike('name', companyName.trim())
          .maybeSingle();

        if (companyCheckError) {
          setError('회사명 확인 중 오류가 발생했어요. 다시 시도해주세요.');
          setLoading(false);
          return;
        }
        if (existingCompany) {
          setError('이미 등록된 회사명이에요. 같은 회사에 합류하려면 관리자에게 초대코드를 요청해주세요.');
          setLoading(false);
          return;
        }
      }

      const pendingAccountType: AccountChoice | null = isInvite ? null : accountChoice;
      const pendingCompanyName = isCompany ? companyName.trim() : null;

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
          setError('이미 가입된 이메일이에요. 로그인해주세요.');
        } else {
          setError('가입 중 오류가 발생했어요: ' + signUpError.message);
        }
        return;
      }

      // Supabase는 이미 가입 + 인증 완료된 이메일로 signUp을 호출해도
      // 에러 없이 성공한 것처럼 응답하면서 identities를 빈 배열로 돌려준다.
      if (data.user && data.user.identities && data.user.identities.length === 0) {
        setError('이미 가입된 이메일이에요. 로그인해주세요.');
        return;
      }

      const uid = data.user?.id;
      if (!uid) { setError('계정 생성에 실패했어요. 다시 시도해주세요.'); return; }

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
    } catch (e: any) {
      setError(e.message || '가입 처리 중 오류가 발생했어요.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="lf-su">
      <div className="lf-su-card">

        <div className="lf-su-head">
          <div className="lf-su-titlerow">
            <PageTitleLogo size={38} />
            <h1 className="lf-su-title">LiftField 회원가입</h1>
          </div>
          <p className="lf-su-sub">
            {isInvite
              ? '초대받은 팀에 합류해요'
              : isPersonal
                ? '혼자 쓰는 개인 작업공간을 만들어요'
                : isCompany
                  ? '새 회사 계정을 만들어요'
                  : '개인으로 시작할지, 회사로 시작할지 골라주세요'}
          </p>
        </div>

        {checkingInvite && (
          <div className="lf-su-note">초대코드 확인 중...</div>
        )}

        {!checkingInvite && isInvite && invitePreview && (
          <div className="lf-su-invite">
            <p className="lf-su-invite-t">✅ 유효한 초대코드예요</p>
            <div className="lf-su-row">
              <span>회사명</span>
              <b>{invitePreview.companyDisplayName}</b>
            </div>
            <div className="lf-su-row">
              <span>팀명</span>
              <b className="lf-su-invite-team">{invitePreview.teamName}</b>
            </div>
            <div className="lf-su-row">
              <span>역할</span>
              <b>{invitePreview.role === 'admin' ? '추가 관리자' : '팀원'}</b>
            </div>
            <div className="lf-su-row">
              <span>남은 초대 인원</span>
              <b>{invitePreview.remaining}명</b>
            </div>
          </div>
        )}

        {!checkingInvite && isInvite && inviteError && (
          <div className="lf-su-err" role="alert">⚠️ {inviteError}</div>
        )}

        {needsEmailConfirm ? (
          <div className="lf-su-done">
            <p className="lf-su-done-ic">📧</p>
            <p className="lf-su-done-t">인증 메일을 보냈어요!</p>
            <p className="lf-su-done-d">
              {email}로 전송된 링크를 눌러 인증을 완료하시면
              {isInvite
                ? ' 자동으로 팀에 합류돼요.'
                : isPersonal
                  ? ' 바로 로그인해서 개인 작업공간을 시작할 수 있어요.'
                  : ' 바로 로그인해서 시작할 수 있어요.'}
            </p>
            <button
              type="button"
              onClick={() => router.push('/login')}
              className="lf-su-btn"
            >
              로그인 화면으로
            </button>
          </div>
        ) : (
          <>
            {/* ── 개인 / 회사 선택 카드 (초대코드 없을 때만) ── */}
            {!isInvite && !accountChoice && (
              <div className="lf-su-choose" role="group" aria-label="계정 유형 선택">
                <button
                  type="button"
                  className="lf-su-opt"
                  data-type="personal"
                  onClick={() => setAccountChoice('personal')}
                >
                  <span className="lf-su-opt-ic" aria-hidden>👤</span>
                  <span className="lf-su-opt-tx">
                    <span className="lf-su-opt-t">개인으로 시작</span>
                    <span className="lf-su-opt-d">혼자 쓰는 1인 작업공간 · 회사명·팀원 초대 없이 바로 사용</span>
                  </span>
                  <span className="lf-su-opt-ar" aria-hidden>›</span>
                </button>
                <button
                  type="button"
                  className="lf-su-opt"
                  data-type="company"
                  onClick={() => setAccountChoice('company')}
                >
                  <span className="lf-su-opt-ic" aria-hidden>🏢</span>
                  <span className="lf-su-opt-tx">
                    <span className="lf-su-opt-t">회사로 시작</span>
                    <span className="lf-su-opt-d">회사 관리자 계정 · 회사 설정 후 팀원 초대</span>
                  </span>
                  <span className="lf-su-opt-ar" aria-hidden>›</span>
                </button>
              </div>
            )}

            {!isInvite && accountChoice && (
              <div className={`lf-su-pick ${accountChoice}`}>
                <span className="lf-su-pick-ic" aria-hidden>{accountChoice === 'personal' ? '👤' : '🏢'}</span>
                <span className="lf-su-pick-t">{accountChoice === 'personal' ? '개인으로 시작' : '회사로 시작'}</span>
                <button type="button" className="lf-su-change" onClick={() => { setAccountChoice(null); setError(''); }}>
                  변경
                </button>
              </div>
            )}

            {showForm && (
              <form onSubmit={handleSignup} className="lf-su-form" noValidate>
                <div className="lf-su-field">
                  <label className="lf-su-lbl" htmlFor="lf-su-name">이름 *</label>
                  <input
                    id="lf-su-name"
                    type="text"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    className="lf-su-inp"
                    required
                  />
                </div>

                {isCompany && (
                  <div className="lf-su-field">
                    <label className="lf-su-lbl" htmlFor="lf-su-company">회사명 *</label>
                    <input
                      id="lf-su-company"
                      type="text"
                      value={companyName}
                      onChange={e => setCompanyName(e.target.value)}
                      placeholder="예: 우정승강기"
                      className="lf-su-inp"
                      required
                    />
                  </div>
                )}

                <div className="lf-su-field">
                  <label className="lf-su-lbl" htmlFor="lf-su-email">이메일 *</label>
                  <input
                    id="lf-su-email"
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    className="lf-su-inp"
                    required
                  />
                </div>

                <div className="lf-su-field">
                  <label className="lf-su-lbl" htmlFor="lf-su-phone">휴대폰</label>
                  <input
                    id="lf-su-phone"
                    type="tel"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="선택 입력"
                    className="lf-su-inp"
                  />
                </div>

                <div className="lf-su-field">
                  <label className="lf-su-lbl" htmlFor="lf-su-pw">비밀번호 *</label>
                  <input
                    id="lf-su-pw"
                    type="password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder="6자 이상"
                    className="lf-su-inp"
                    required
                  />
                </div>

                <div className="lf-su-field">
                  <label className="lf-su-lbl" htmlFor="lf-su-pw2">비밀번호 확인 *</label>
                  <input
                    id="lf-su-pw2"
                    type="password"
                    value={password2}
                    onChange={e => setPassword2(e.target.value)}
                    className="lf-su-inp"
                    required
                  />
                </div>

                <label className="lf-su-agree">
                  <input
                    type="checkbox"
                    checked={agreeMarketing}
                    onChange={e => setAgreeMarketing(e.target.checked)}
                  />
                  마케팅 정보 수신에 동의합니다 (선택)
                </label>

                {error && (
                  <div className="lf-su-err" role="alert">{error}</div>
                )}

                <button
                  type="submit"
                  disabled={loading || (isInvite && (checkingInvite || !!inviteError))}
                  className="lf-su-btn"
                >
                  {loading ? '가입 처리 중...' : isPersonal ? '개인으로 가입하기' : isCompany ? '회사로 가입하기' : '가입하기'}
                </button>
              </form>
            )}
          </>
        )}

        <p className="lf-su-foot">
          이미 계정이 있으신가요?{' '}
          <button
            type="button"
            onClick={() => router.push(codeParam ? `/login?redirect=${encodeURIComponent(`/join?code=${codeParam}`)}` : '/login')}
            className="lf-su-link"
          >
            로그인
          </button>
        </p>
      </div>
    </div>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={
      <div className="lf-su lf-su-loading">
        <div className="lf-su-spin" />
      </div>
    }>
      <SignupContent />
    </Suspense>
  );
}
