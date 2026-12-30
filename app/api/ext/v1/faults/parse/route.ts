// POST /api/ext/v1/faults/parse — faults.parse (한 줄 텍스트 → 현장·호기·증상 · DB 쓰기 0)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleFaultsParse } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'faults.parse');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleFaultsParse(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] faults.parse 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
