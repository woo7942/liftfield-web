// GET /api/ext/v1/summary/morning — summary.morning_briefing (관리자 키 전용 · 오늘 점검·미처리 고장·검사 D-3)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleSummaryMorning } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'summary.morning_briefing');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleSummaryMorning(auth.ctx));
  } catch (e: any) {
    console.error('[api/ext] summary.morning_briefing 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
