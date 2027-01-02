// lib/oauth.ts
// ─────────────────────────────────────────────────────────────
// 1단계 간편 로그인(카카오 · Google OAuth) 공용 헬퍼 (2027-01-01)
//
//  · 실제 OAuth 는 각 사업자(카카오/Google) + Supabase Auth 제공자 설정을 켜고
//    Vercel 환경변수 NEXT_PUBLIC_OAUTH_KAKAO_ENABLED / NEXT_PUBLIC_OAUTH_GOOGLE_ENABLED 를
//    'true' 로 둔 뒤에만 시작한다.
//  · 기본값(변수 없음)에서는 실서버의 400 OAuth 오류 화면으로 튕기지 않고
//    안내 문구만 띄운다 — 버튼은 A안 시안대로 그대로 노출.
//  · 설정 순서는 work/ui-audit/login-redesign-live/OAUTH_SETUP.md 참고.
// ─────────────────────────────────────────────────────────────
import { supabase } from '@/lib/supabase';
import { safeRedirectPath } from '@/lib/safeRedirect';

export type OAuthProvider = 'kakao' | 'google';

/** 간편 로그인이 아직 켜지지 않았을 때 보여 주는 안내 (보스 요청 문구 그대로) */
export const OAUTH_PREPARING_MESSAGE =
  '카카오/Google 간편 로그인은 연동 준비 중이에요. 지금은 이메일로 로그인해 주세요.';

export const OAUTH_GENERIC_ERROR_MESSAGE =
  '간편 로그인을 시작하지 못했어요. 잠시 후 다시 시도하거나 이메일로 로그인해 주세요.';

/** 콜백 라우트(app/auth/callback/route.ts) 경로 */
export const OAUTH_CALLBACK_PATH = '/auth/callback';

/** 화면 하단 토스트 요소 id (AuthShell 이 렌더) */
export const OAUTH_TOAST_ID = 'lf-auth-toast';

/**
 * 환경변수 스위치 — NEXT_PUBLIC_ 값은 빌드 시 인라인되므로 반드시 직접 참조한다.
 *   NEXT_PUBLIC_OAUTH_KAKAO_ENABLED  === 'true'  → 카카오 로그인 시작 가능
 *   NEXT_PUBLIC_OAUTH_GOOGLE_ENABLED === 'true'  → Google 로그인 시작 가능
 */
export function isOAuthEnabled(provider: OAuthProvider): boolean {
  if (provider === 'kakao') return process.env.NEXT_PUBLIC_OAUTH_KAKAO_ENABLED === 'true';
  return process.env.NEXT_PUBLIC_OAUTH_GOOGLE_ENABLED === 'true';
}

/**
 * 간편 로그인 시작.
 *  · 꺼져 있으면 supabase 에 요청하지 않고 안내 문구만 돌려준다(실서버 400 오류 화면 방지).
 *  · 켜져 있으면 signInWithOAuth({ provider, options: { redirectTo } }) 로 사업자 로그인 화면으로 보낸다.
 *    (redirectTo 는 /auth/callback — code 교환·기존 계정 확인은 그 라우트가 처리)
 *  · invite: 회원가입 화면에서 초대 코드와 함께 간편 로그인을 시작한 경우 —
 *    콜백이 코드를 이어받아 미가입자 온보딩(/signup?oauth=1&code=…)으로 넘긴다.
 *    ※ 파라미터 이름을 'code' 가 아니라 'invite' 로 쓴다 — Supabase 가 redirectTo 에 붙이는
 *      인증 코드(?code=…)와 겹치지 않게.
 */
export async function startOAuthSignIn(
  provider: OAuthProvider,
  opts?: { next?: string; invite?: string }
): Promise<{ ok: boolean; message?: string }> {
  if (!isOAuthEnabled(provider)) {
    return { ok: false, message: OAUTH_PREPARING_MESSAGE };
  }

  try {
    const next = safeRedirectPath(opts?.next, '');
    const invite = (opts?.invite || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const qs = new URLSearchParams();
    if (next) qs.set('next', next);
    if (invite) qs.set('invite', invite);
    const q = qs.toString();
    const redirectTo = `${window.location.origin}${OAUTH_CALLBACK_PATH}${q ? `?${q}` : ''}`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo },
    });
    if (error) {
      console.warn('[oauth] signInWithOAuth 실패:', error.message);
      return { ok: false, message: OAUTH_GENERIC_ERROR_MESSAGE };
    }
    return { ok: true };
  } catch (e: any) {
    console.warn('[oauth] signInWithOAuth 예외:', e?.message || e);
    return { ok: false, message: OAUTH_GENERIC_ERROR_MESSAGE };
  }
}

/**
 * /login?oauth_error=… 로 돌아왔을 때 보여 줄 안내 문구.
 * (app/auth/callback/route.ts 가 코드를 붙여 리다이렉트한다)
 */
export function oauthErrorMessage(code: string | null | undefined): string {
  const c = String(code || '').trim();
  if (!c) return '';
  switch (c) {
    case 'access_denied':
    case 'cancelled':
      return '간편 로그인을 취소하셨어요. 이메일로 로그인해 주세요.';
    case 'email_exists':
      return '이미 같은 이메일로 가입된 계정이 있어요. 이메일로 로그인해 주세요.';
    case 'no_access':
      return '접근 권한이 없습니다. 관리자에게 문의해 주세요.';
    case 'suspended':
      return '정지된 계정이에요. 회사 관리자에게 문의해 주세요.';
    case 'no_email':
      return '간편 계정에서 이메일 주소를 받지 못했어요. 이메일로 회원가입해 주세요.';
    case 'exchange_failed':
    case 'invalid_code':
      return '간편 로그인 확인이 만료됐거나 이미 사용됐어요. 다시 시도하거나 이메일로 로그인해 주세요.';
    default:
      return '간편 로그인을 마무리하지 못했어요. 잠시 후 다시 시도하거나 이메일로 로그인해 주세요.';
  }
}

/**
 * '로그인 유지' 체크를 풀고 로그인한 경우 — 방금 브라우저 저장소(@supabase/ssr 쿠키)에
 * 400일 만료로 쓰인 sb-…-auth-token* 쿠키를 '브라우저 세션 쿠키'(Max-Age/Expires 없음)로 다시 쓴다.
 *  → 브라우저를 닫으면 로그인이 풀린다. (토큰 자동 갱신이 다시 만료를 붙일 수 있는 best-effort 처리)
 */
export function applyRememberMe(keep: boolean): void {
  if (typeof document === 'undefined' || keep) return;
  try {
    const parts = document.cookie ? document.cookie.split('; ') : [];
    const authNames = parts
      .map((p) => p.split('=')[0])
      .filter((n) => n.startsWith('sb-') && n.includes('-auth-token'));
    for (const name of authNames) {
      const raw = parts.find((p) => p.startsWith(name + '='));
      if (!raw) continue;
      const value = raw.slice(name.length + 1);
      document.cookie = `${name}=${value}; path=/; SameSite=Lax`;
    }
  } catch {
    /* 쿠키 접근이 막힌 환경(사생활 보호 모드 등) — 로그인 자체는 그대로 진행 */
  }
}
