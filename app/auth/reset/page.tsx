'use client';
// ────────────────────────────────────────────────────────────────
//  lf-auth-reset-v1
//  app/auth/reset/page.tsx  ·  비밀번호 재설정 전용 화면
//
//  Supabase 재설정 메일 링크는 모양이 3가지입니다. 셋 다 받습니다.
//    #access_token=…&refresh_token=…&type=recovery   (implicit)
//    ?code=…                                         (PKCE)
//    ?token_hash=…&type=recovery                     (OTP)
//
//  그리고 8초 워치독을 둡니다. 예전 화면은 onAuthStateChange /
//  getSession 을 await 한 채 세션이 안 잡히면 영원히 "확인 중"
//  에 머물러서 화면이 멈춘 것처럼 보였습니다. 여기서는 반드시
//  결론(ready 또는 invalid)을 냅니다.
// ────────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';

type Phase = 'checking' | 'ready' | 'invalid' | 'done';

const MIN_LEN = 8;
const CHECK_TIMEOUT_MS = 8000;

export default function ResetPasswordPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('checking');
  const [note, setNote] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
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

        // 토큰을 주소창에 남겨 두면 새로고침 때 같은 일을 반복합니다.
        if (url.hash || code || tokenHash) {
          window.history.replaceState(null, '', url.pathname);
        }

        if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        } else if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (tokenHash) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: 'recovery',
          });
          if (error) throw error;
        } else {
          // 이미 로그인된 상태에서 같은 탭으로 들어온 경우만 통과
          const { data } = await supabase.auth.getSession();
          if (!data.session) throw new Error('NO_SESSION');
        }

        setPhase('ready');
      } catch (e: any) {
        const msg = String(e?.message || e || '');
        setNote(
          msg === 'NO_SESSION' || /expired|invalid|already|used/i.test(msg)
            ? '링크가 만료되었거나 이미 사용된 링크예요. 재설정 메일을 다시 받아 주세요.'
            : '링크를 확인하지 못했어요. ' + msg
        );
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
          <div className="w-11 h-11 rounded-2xl bg-gray-900 text-white mx-auto flex items-center justify-center text-lg font-black">
            L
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
              <p className="text-base font-bold text-gray-900">링크를 사용할 수 없어요</p>
              <p className="mt-2 text-sm leading-relaxed text-gray-500">{note}</p>
              <div className="mt-5 space-y-2">
                <button
                  onClick={() => router.replace('/login')}
                  className="w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-bold"
                >
                  재설정 메일 다시 받기
                </button>
                <button
                  onClick={goLogin}
                  className="w-full py-3 rounded-xl bg-gray-100 text-gray-700 text-sm font-semibold"
                >
                  로그인 화면으로
                </button>
              </div>
            </div>
          )}

          {phase === 'ready' && (
            <form onSubmit={submit}>
              <p className="text-base font-bold text-gray-900">새 비밀번호 설정</p>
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
              <p className="mt-4 text-base font-bold text-gray-900">비밀번호를 바꿨어요</p>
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
