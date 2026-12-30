// GET /api/ext/v1/inspections/pending — inspections.pending_list (그 달 미완료 점검 목록)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleInspectionsPending } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'inspections.pending_list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleInspectionsPending(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] inspections.pending_list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
