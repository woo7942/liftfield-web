// app/auth/callback/route.ts
// ─────────────────────────────────────────────────────────────
// 카카오 · Google 간편 로그인(OAuth) 콜백 — 1단계 (2027-01-01)
//
//   1) 사업자 로그인 → Supabase 가 ?code=… 로 이 라우트에 돌려보낸다
//   2) code 교환(PKCE verifier 는 로그인을 시작한 브라우저의 sb-… 쿠키에 있음) → 세션 쿠키 설정
//   3) users 테이블에 내 행(id)이 있으면 → 기존 계정 로그인: next(안전 경로) 또는 /dashboard
//        · 개인 계정 → /work · super_admin → 대시보드가 /admin 으로 보정 · 회사 팀원 → 대시보드가 /work 로 보정
//   4) 내 행이 없으면 → /signup?oauth=1 (간편 로그인 온보딩: 이름·회사 정보만 받아 계정 생성)
//   5) 같은 이메일로 이미 가입된 다른 계정(users.email)이 있으면 → 세션을 지우고 이메일 로그인으로 안내
//      (기존 이메일 계정 보호 — 같은 이메일로 새 행이 생기지 않게 막는다)
//
//  실패는 전부 /login?oauth_error=… 로 돌려보내 로그인 화면이 친절한 안내를 보여 준다.
// ─────────────────────────────────────────────────────────────
import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { safeRedirectPath } from '@/lib/safeRedirect';

const FLOW_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

/**
 * 리다이렉트의 기준 주소 — 요청이 실제로 도착한 호스트를 그대로 쓴다.
 *  · Vercel: x-forwarded-host(liftfield.co.kr) + x-forwarded-proto(https)
 *  · 로컬: Host 헤더(127.0.0.1:3234 …) — req.url 의 호스트가 localhost 로 바뀌어
 *    세션 쿠키 도메인(127.0.0.1)과 어긋나는 것을 막는다.
 */
function originOf(req: NextRequest): string {
  const h = req.headers;
  const host = h.get('x-forwarded-host') || h.get('host');
  if (!host) return req.nextUrl.origin;
  const xfProto = h.get('x-forwarded-proto');
  let proto = xfProto ? xfProto.split(',')[0].trim() : '';
  if (!proto) {
    try {
      proto = new URL(req.url).protocol.replace(':', '');
    } catch {
      proto = 'https';
    }
  }
  return `${proto}://${host}`;
}

function redirectTo(req: NextRequest, path: string): NextResponse {
  return NextResponse.redirect(new URL(path, originOf(req)));
}

function loginError(req: NextRequest, code: string): NextResponse {
  return redirectTo(req, `/login?oauth_error=${encodeURIComponent(code)}`);
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const code = sp.get('code') || '';
  const providerError = sp.get('error') || '';
  const next = safeRedirectPath(sp.get('next'), '');
  const inviteRaw = (sp.get('invite') || '').trim().toUpperCase();
  const invite = /^[A-Z0-9_-]{1,64}$/.test(inviteRaw) ? inviteRaw : '';
  const flowIdRaw = sp.get('sb_flow_id') || '';
  const flowId = FLOW_ID_RE.test(flowIdRaw) ? flowIdRaw : null;

  if (providerError) {
    const c = providerError === 'access_denied' ? 'access_denied' : 'provider_error';
    return loginError(req, c);
  }
  if (!code) return loginError(req, 'missing_code');

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnon) {
    console.error('[auth/callback] Supabase URL/ANON_KEY 환경변수가 없습니다.');
    return loginError(req, 'not_configured');
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(supabaseUrl, supabaseAnon, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          /* 라우트 핸들러 밖(읽기 전용 컨텍스트)에서는 무시 — 이 라우트는 항상 쓰기 가능 */
        }
      },
    },
  });

  let userId = '';
  let userEmail = '';
  try {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (error || !data?.user?.id) {
      console.warn('[auth/callback] code 교환 실패:', error?.message || 'no user');
      return loginError(req, 'exchange_failed');
    }
    userId = data.user.id;
    userEmail = (data.user.email || '').trim();
  } catch (e: any) {
    console.warn('[auth/callback] code 교환 예외:', e?.message || e);
    return loginError(req, 'exchange_failed');
  }

  if (!userEmail) {
    try { await supabase.auth.signOut(); } catch { /* noop */ }
    return loginError(req, 'no_email');
  }

  // users 행 확인 — service_role 키가 있으면 RLS 없이(읽기 전용) 확인해 오판을 줄인다
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const admin = serviceKey
    ? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;
  const db = admin ?? supabase;

  try {
    const { data: row, error: rowError } = await db
      .from('users')
      .select('id, email, role, super_admin, account_type, status')
      .eq('id', userId)
      .maybeSingle();

    if (rowError) {
      console.warn('[auth/callback] users 조회 실패:', rowError.message);
      return loginError(req, 'lookup_failed');
    }

    if (!row) {
      // 같은 이메일로 이미 가입된 '다른' 계정이 있으면 새 계정을 만들지 않는다
      const { data: sameEmail } = await db
        .from('users')
        .select('id, email')
        .ilike('email', userEmail)
        .limit(5);
      const takenByOther = (sameEmail || []).some(
        (r: any) => r.id !== userId && String(r.email || '').toLowerCase() === userEmail.toLowerCase()
      );
      if (takenByOther) {
        try { await supabase.auth.signOut(); } catch { /* noop */ }
        return loginError(req, 'email_exists');
      }
      const qs: string[] = [];
      if (invite) qs.push(`code=${encodeURIComponent(invite)}`);
      if (next) qs.push(`next=${encodeURIComponent(next)}`);
      const to = `/signup?oauth=1${qs.length ? `&${qs.join('&')}` : ''}`;
      return redirectTo(req, to);
    }

    // P2-1(100단계): 정지된 계정(status='suspended')은 간편 로그인으로도 들어올 수 없다
    if (String((row as any).status ?? '').trim().toLowerCase() === 'suspended') {
      try { await supabase.auth.signOut(); } catch { /* noop */ }
      return loginError(req, 'suspended');
    }

    // 기존 계정 — 로그인과 같은 규칙으로 착지 경로 결정
    const isPersonal = row.account_type === 'personal';
    const isSuperAdmin = row.super_admin === true;
    const role = row.role;

    if (!isPersonal && !isSuperAdmin && role !== 'admin' && role !== 'member') {
      try { await supabase.auth.signOut(); } catch { /* noop */ }
      return loginError(req, 'no_access');
    }

    if (next) return redirectTo(req, next);
    return redirectTo(req, isPersonal ? '/work' : '/dashboard');
  } catch (e: any) {
    console.warn('[auth/callback] 처리 예외:', e?.message || e);
    return loginError(req, 'lookup_failed');
  }
}
