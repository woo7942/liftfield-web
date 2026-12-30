// GET /api/ext/v1/me — 이 키의 정보(종류·마스킹·소유자/팀·Scope·한도·접근 상태)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { ROLE_RATE } from '@/lib/api-keys/scopes';
import { maskKey } from '@/lib/api-keys/crypto';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, '__me__');
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  try {
    const scopeKeys = Object.keys(ctx.scopes).filter((k) => ctx.scopes[k] === true);
    const rate = ROLE_RATE[ctx.role];
    return await sendResult(ctx, {
      status: 200,
      body: {
        key: {
          role: ctx.role,
          name: ctx.key.name,
          masked: maskKey(ctx.key.key_prefix, ctx.key.key_last4),
          prefix: ctx.key.key_prefix,
          last4: ctx.key.key_last4,
          scopes: scopeKeys,
          rate: {
            per_min: ctx.key.rate_per_min > 0 ? ctx.key.rate_per_min : rate.perMin,
            per_day: ctx.key.rate_per_day > 0 ? ctx.key.rate_per_day : rate.perDay,
          },
          expires_at: ctx.key.expires_at,
          created_at: ctx.key.created_at,
          last_used_at: ctx.key.last_used_at,
        },
        company_id: ctx.companyId,
        principal:
          ctx.role === 'admin'
            ? { type: 'admin', user_id: ctx.actorUserId, name: ctx.actorName }
            : { type: 'field', user_id: ctx.actorUserId, name: ctx.actorName, team: ctx.teamName },
        access: ctx.mode, // 'active' = 읽기·쓰기 · 'readonly' = 구독/체험 만료로 읽기만
        mode_note: ctx.mode === 'readonly' ? '구독·체험이 만료되어 지금은 읽기 도구만 사용할 수 있어요. 재구독하면 같은 키로 자동 재개돼요.' : null,
      },
      target_type: 'key',
      target_id: ctx.key.id,
      audit_action: 'me',
    });
  } catch (e: any) {
    console.error('[api/ext] me 오류:', e?.message || e);
    return await sendResult(ctx, { status: 500, error_code: 'internal_error' });
  }
}
