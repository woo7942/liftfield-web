// POST /api/ext/v1/inspections/complete — inspections.complete (호기 점검 완료 처리)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleInspectionsComplete } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'inspections.complete');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleInspectionsComplete(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] inspections.complete 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
