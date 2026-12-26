'use client';
// lf-auth-reset-v2
// ────────────────────────────────────────────────────────────────
//  components/RecoveryRedirect.tsx
//
//  비밀번호 재설정 메일 링크가 엉뚱한 주소('/' , '/login')로 떨어지면
//  그 화면은 세션을 기다리다 그대로 멈춥니다. 토큰이 보이는 순간
//  /auth/reset 으로 넘겨서 항상 같은 화면에서 끝나게 만듭니다.
//  app/layout.tsx 의 <body> 안에 한 번만 두세요.
// ────────────────────────────────────────────────────────────────
import { useEffect } from 'react';

export default function RecoveryRedirect() {
  useEffect(() => {
    const { pathname, search, hash } = window.location;

    if (pathname.indexOf('/auth/reset') === 0) return;
    if (pathname.indexOf('/auth/callback') === 0) return;
    // lf-err-url-code: 에러검색 탭의 ?code=1007 은 에러코드입니다 (비밀번호 재설정 코드가 아님)
    if (pathname.indexOf('/error-search') === 0) return;
    // lf-invite-code: 초대 가입 링크(/signup?code=, /join?code=)의 code 는 회사 초대코드입니다
    // (비밀번호 재설정 코드가 아니므로 /auth/reset 으로 보내면 초대 가입 화면이 열리지 않음)
    if (pathname.indexOf('/signup') === 0 || pathname.indexOf('/join') === 0) return;

    const h = new URLSearchParams(hash.replace(/^#/, ''));
    const q = new URLSearchParams(search);

    const hashType = h.get('type');
    const queryType = q.get('type');

    const isRecovery =
      hashType === 'recovery' ||
      queryType === 'recovery' ||
      !!q.get('token_hash') ||
      (!!h.get('access_token') && hashType !== 'signup') ||
      (!!q.get('code') && pathname.indexOf('/auth') !== 0) ||
      !!q.get('error_description');

    if (!isRecovery) return;
    window.location.replace('/auth/reset' + search + hash);
  }, []);

  return null;
}
