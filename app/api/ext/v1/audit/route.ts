// GET /api/ext/v1/audit — audit.list (이 키의 감사 이력 · 관리자 키 전용)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleAuditList } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'audit.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleAuditList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] audit.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
