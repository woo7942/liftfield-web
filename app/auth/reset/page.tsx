'use client';
import { supabaseReset } from '@/lib/supabase-reset'; // lf-auth-reset-v3
// ────────────────────────────────────────────────────────────────
//  lf-auth-reset-v2
//  app/auth/reset/page.tsx  ·  비밀번호 재설정 화면
//
//  Supabase 재설정 메일 링크는 모양이 3가지입니다.
//    #access_token=…&refresh_token=…&type=recovery   (implicit)  ← 권장
//    ?token_hash=…&type=recovery                     (OTP)
//    ?code=…                                         (PKCE)
//
//  ⚠ PKCE(?code=)는 "코드 검증 값(code verifier)"이 메일을 요청한 바로 그
//    브라우저의 저장소에만 있어야 동작합니다. 휴대폰 메일 앱에서 링크를
//    열면 저장소가 달라서 반드시 실패합니다
//    → "PKCE code verifier not found in storage".
//    그래서 lib/supabase.ts 의 flowType 을 implicit 으로 두는 것이 정답입니다.
//    (같은 스크립트가 자동으로 바꿔 줍니다.)
//
//  이 화면은 그 경우에도 막다른 길이 되지 않도록, 실패 화면에서
//  "이 브라우저로 새 메일 받기" 를 제공합니다. 8초 워치독으로
//  "확인 중" 에 영원히 머무는 일도 없습니다.
// ────────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import PageTitleLogo from '@/components/PageTitleLogo';

type Phase = 'checking' | 'ready' | 'invalid' | 'done';

const MIN_LEN = 8;
const CHECK_TIMEOUT_MS = 8000;
const REDIRECT_PATH = '/auth/reset';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('checking');
  const [note, setNote] = useState('');
  const [pkceIssue, setPkceIssue] = useState(false);

  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const [email, setEmail] = useState('');
  const [sent, setSent] = useState('');
  const [sending, setSending] = useState(false);

  const booted = useRef(false);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;

    const watchdog = window.setTimeout(() => {
      setPhase((p) => (p === 'checking' ? 'invalid' : p));
      setNote((n) => n || '링크 확인이 오래 걸려요. 재설정 메일을 다시 받아 주세요.');
    }, CHECK_TIMEOUT_MS);

    (async () => {
      try {
        const url = new URL(window.location.href);
        const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
        const q = url.searchParams;

        const accessToken = hash.get('access_token');
        const refreshToken = hash.get('refresh_token');
        const code = q.get('code');
        const tokenHash = q.get('token_hash');
        const errCode = q.get('error') || hash.get('error');

        // 토큰을 주소창에 남기면 새로고침 때 같은 일을 반복합니다.
        if (url.hash || code || tokenHash || errCode) {
          window.history.replaceState(null, '', url.pathname);
        }

        if (errCode) throw new Error(q.get('error_description') || hash.get('error_description') || errCode);

        if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        } else if (tokenHash) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: 'recovery',
          });
          if (error) throw error;
        } else if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else {
          const { data } = await supabase.auth.getSession();
          if (!data.session) throw new Error('NO_SESSION');
        }

        setPhase('ready');
      } catch (e: any) {
        const msg = String(e?.message || e || '');

        if (/code verifier|pkce/i.test(msg)) {
          setPkceIssue(true);
          setNote(
            '메일 앱에서 링크를 열면 보안 정보(코드 검증 값)가 없어 확인할 수 없어요. ' +
            '휴대폰 브라우저(Chrome·Safari)에서 링크를 열거나, 아래에서 이 브라우저로 새 메일을 받아 주세요.'
          );
        } else if (msg === 'NO_SESSION' || /expired|invalid|already|used|access_denied/i.test(msg)) {
          setNote('링크가 만료되었거나 이미 사용된 링크예요. 재설정 메일을 다시 받아 주세요.');
        } else {
          setNote('링크를 확인하지 못했어요. ' + msg);
        }
        setPhase('invalid');
      } finally {
        window.clearTimeout(watchdog);
      }
    })();

    return () => window.clearTimeout(watchdog);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr('');
    if (pw.length < MIN_LEN) {
      setErr('비밀번호는 ' + MIN_LEN + '자 이상으로 정해 주세요.');
      return;
    }
    if (pw !== pw2) {
      setErr('두 비밀번호가 서로 달라요.');
      return;
    }

    setBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) throw error;
      setPhase('done');
    } catch (e: any) {
      setErr('변경하지 못했어요. ' + (e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const resend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const mail = email.trim();
    if (!mail || mail.indexOf('@') < 0) {
      setSent('이메일 주소를 확인해 주세요.');
      return;
    }
    setSending(true);
    setSent('');
    try {
      const { error } = await supabaseReset.auth.resetPasswordForEmail(mail, {
        redirectTo: window.location.origin + REDIRECT_PATH,
      });
      if (error) throw error;
      setSent('메일을 보냈어요. 이 브라우저(같은 창)에서 링크를 열어 주세요.');
    } catch (e: any) {
      setSent('보내지 못했어요. ' + (e?.message || e));
    } finally {
      setSending(false);
    }
  };

  const goLogin = async () => {
    try { await supabase.auth.signOut(); } catch {}
    router.replace('/login');
  };

  const field =
    'w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm outline-none ' +
    'focus:border-gray-400 focus:ring-2 focus:ring-gray-100';

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <div style={{ display: 'grid', placeItems: 'center' }}>
            <PageTitleLogo size={44} />
          </div>
          <div className="mt-3 text-[11px] font-bold tracking-[0.3em] text-gray-400">LIFTFIELD</div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          {phase === 'checking' && (
            <div className="py-6 text-center">
              <div className="w-8 h-8 mx-auto rounded-full border-[3px] border-gray-200 border-t-gray-800 animate-spin" />
              <p className="mt-4 text-sm font-semibold text-gray-700">링크 확인 중…</p>
              <p className="mt-1 text-xs text-gray-400">잠시만 기다려 주세요.</p>
            </div>
          )}

          {phase === 'invalid' && (
            <div className="py-2">
              <p className="text-base font-bold text-gray-900 flex items-center gap-2"><PageTitleLogo size={20} />링크를 사용할 수 없어요</p>
              <p className="mt-2 text-sm leading-relaxed text-gray-500">{note}</p>

              {pkceIssue && (
                <form onSubmit={resend} className="mt-4 rounded-xl bg-gray-50 p-3">
                  <label className="block text-xs font-semibold text-gray-500 mb-1">
                    이 브라우저로 새 메일 받기
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e2) => setEmail(e2.target.value)}
                    placeholder="가입한 이메일"
                    autoComplete="email"
                    className={field}
                  />
                  {sent && (
                    <p className="mt-2 text-[11px] font-semibold leading-relaxed text-gray-600">{sent}</p>
                  )}
                  <button
                    type="submit"
                    disabled={sending}
                    className="mt-2 w-full py-2.5 rounded-xl bg-gray-900 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {sending ? '보내는 중…' : '메일 보내기'}
                  </button>
                </form>
              )}

              <div className="mt-4 space-y-2">
                <button
                  onClick={() => router.replace('/login')}
                  className="w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-bold"
                >
                  로그인 화면으로
                </button>
              </div>
            </div>
          )}

          {phase === 'ready' && (
            <form onSubmit={submit}>
              <p className="text-base font-bold text-gray-900 flex items-center gap-2"><PageTitleLogo size={20} />새 비밀번호 설정</p>
              <p className="mt-1 text-xs text-gray-400">{MIN_LEN}자 이상, 영문·숫자를 섞어 주세요.</p>

              <div className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">새 비밀번호</label>
                  <div className="relative">
                    <input
                      type={show ? 'text' : 'password'}
                      value={pw}
                      onChange={(e) => setPw(e.target.value)}
                      autoComplete="new-password"
                      placeholder="••••••••"
                      className={field + ' pr-14'}
                    />
                    <button
                      type="button"
                      onClick={() => setShow((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-1 text-[11px] font-bold text-gray-400"
                    >
                      {show ? '숨기기' : '표시'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">새 비밀번호 확인</label>
                  <input
                    type={show ? 'text' : 'password'}
                    value={pw2}
                    onChange={(e) => setPw2(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    className={field}
                  />
                </div>
              </div>

              {err && (
                <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-600">{err}</p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="mt-5 w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-bold disabled:opacity-50"
              >
                {busy ? '변경 중…' : '비밀번호 변경'}
              </button>
            </form>
          )}

          {phase === 'done' && (
            <div className="py-2 text-center">
              <div className="w-12 h-12 mx-auto rounded-full bg-green-50 text-green-600 flex items-center justify-center text-xl font-black">
                ✓
              </div>
              <p className="mt-4 text-base font-bold text-gray-900 flex items-center justify-center gap-2"><PageTitleLogo size={20} />비밀번호를 바꿨어요</p>
              <p className="mt-2 text-sm text-gray-500">새 비밀번호로 다시 로그인해 주세요.</p>
              <button
                onClick={goLogin}
                className="mt-5 w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-bold"
              >
                로그인 화면으로
              </button>
            </div>
          )}
        </div>

        <p className="mt-4 text-center text-[11px] leading-relaxed text-gray-400">
          링크는 1회만 사용할 수 있어요. 다시 필요하면 로그인 화면에서 재설정 메일을 요청하세요.
        </p>
      </div>
    </div>
  );
}
