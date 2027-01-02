// lib/api-auth.ts
// ─────────────────────────────────────────────────────────────
// API 라우트 공용 "로그인 문지기"
//  · 요청 헤더 `Authorization: Bearer <supabase access_token>` 를
//    Supabase Auth(auth.getUser)로 검증한다.
//  · users 테이블에서 호출자의 company_id 를 조회한다. (없거나 실패 → 401)
//  · Vercel 환경변수는 새로 만들거나 바꾸지 않는다 — 이미 설정된
//    NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY /
//    SUPABASE_SERVICE_ROLE_KEY 를 그대로 읽어 쓴다.
//  · env 는 런타임에 읽는다(빌드 시점 인라인 방지) — Vercel·로컬 모두 동일 동작.
// ─────────────────────────────────────────────────────────────
import { NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type ApiAuthOk = {
  ok: true;
  userId: string;
  email: string | null;
  companyId: string;
  role: string;
  isSuperAdmin: boolean;
  /** 활성 대리접속 세션(있을 때만) — read_only 면 비-GET 요청은 이 함수가 403 으로 막는다 */
  impersonating: { sessionId: number; mode: string } | null;
  /** service_role 클라이언트 — 호출자 회사 소속 확인 등 서버 내부 조회용 */
  supabaseAdmin: SupabaseClient;
};

export type ApiAuthFail = {
  ok: false;
  response: NextResponse;
};

export type ApiAuthResult = ApiAuthOk | ApiAuthFail;

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

/** `Authorization: Bearer <token>` 헤더에서 토큰만 꺼낸다 */
export function getBearerToken(req: NextRequest): string | null {
  const header = req.headers.get('authorization') || req.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  return token || null;
}

function unauthorized(message: string): ApiAuthFail {
  return {
    ok: false,
    response: NextResponse.json({ error: message }, { status: 401 }),
  };
}

/**
 * 로그인한 같은 회사 사용자인지 확인한다.
 *  · 토큰 없음 / 만료 · 위조 / users 행 없음 / company_id 없음 → 401 응답을 함께 돌려준다.
 *  · 성공 시 호출자의 userId·companyId 와 service_role 클라이언트를 돌려준다.
 */
export async function requireApiUser(req: NextRequest): Promise<ApiAuthResult> {
  const token = getBearerToken(req);
  if (!token) return unauthorized('로그인이 필요합니다.');

  const url = readEnv('NEXT_PUBLIC_SUPABASE_URL');
  const anonKey = readEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  const serviceKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey) {
    console.error('[api-auth] Supabase URL/ANON_KEY 환경변수가 없습니다.');
    return unauthorized('인증 서버 설정이 완료되지 않았습니다.');
  }

  // 1) access_token 검증 — Supabase Auth 에게 토큰이 유효한지 물어본다.
  let user: { id: string; email?: string | null } | null = null;
  try {
    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data?.user?.id) {
      return unauthorized('로그인 세션이 만료되었거나 유효하지 않습니다.');
    }
    user = { id: data.user.id, email: data.user.email ?? null };
  } catch (e: any) {
    console.error('[api-auth] 토큰 검증 실패:', e?.message || e);
    return unauthorized('로그인 세션을 확인하지 못했습니다.');
  }

  // 2) users 테이블에서 소속 회사(company_id) 조회 — service_role 로 RLS 우회.
  try {
    const supabaseAdmin = createClient(url, serviceKey || anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: row, error } = await supabaseAdmin
      .from('users')
      .select('company_id, role, super_admin, status')
      .eq('id', user.id)
      .maybeSingle();

    if (error || !row) {
      console.warn('[api-auth] users 조회 실패:', error?.message || 'no row');
      return unauthorized('회원 정보를 확인할 수 없습니다.');
    }

    const companyId = typeof row.company_id === 'string' ? row.company_id.trim() : '';
    if (!companyId) {
      return unauthorized('회사 소속이 확인되지 않는 계정입니다.');
    }

    // P2-1(100단계): 정지된 계정(status='suspended')은 로그인 상태여도 API 를 쓸 수 없다.
    //  · 운영자 콘솔의 계정 정지(lf_admin_set_user_status)가 실제로 막히도록 여기서 403 으로 끊는다.
    //  · 기존 계정(active · null · approved)은 영향 없다.
    if (String((row as any).status ?? '').trim().toLowerCase() === 'suspended') {
      return {
        ok: false,
        response: NextResponse.json(
          { error: '정지된 계정이에요. 회사 관리자에게 문의해 주세요.', code: 'account_suspended' },
          { status: 403 },
        ),
      };
    }

    // 3) 대리접속(P1-2): 내 활성 세션이 있으면 함께 싣는다.
    //    · 읽기 전용(read_only) 세션 중에는 GET·HEAD·OPTIONS 외의 요청을 403 impersonation_read_only 로 막는다.
    //    · 테이블이 없거나 조회 실패 → 대리접속 아님으로 간주(기존 동작 유지).
    let impersonating: { sessionId: number; mode: string } | null = null;
    try {
      const { data: imp, error: impErr } = await supabaseAdmin
        .from('impersonation_sessions')
        .select('id, mode')
        .eq('actor_user_id', user.id)
        .eq('status', 'active')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!impErr && imp) {
        impersonating = { sessionId: Number(imp.id), mode: String(imp.mode || 'read_only') };
      }
    } catch {
      impersonating = null;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (impersonating && impersonating.mode === 'read_only' && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: '읽기 전용 대리접속 중에는 수정할 수 없어요.', code: 'impersonation_read_only' },
          { status: 403 },
        ),
      };
    }

    return {
      ok: true,
      userId: user.id,
      email: user.email ?? null,
      companyId,
      role: typeof row.role === 'string' ? row.role : 'member',
      isSuperAdmin: row.super_admin === true,
      impersonating,
      supabaseAdmin,
    };
  } catch (e: any) {
    console.error('[api-auth] 사용자 정보 조회 실패:', e?.message || e);
    return unauthorized('회원 정보를 확인하지 못했습니다.');
  }
}
