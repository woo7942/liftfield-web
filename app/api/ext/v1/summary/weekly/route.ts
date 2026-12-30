// GET /api/ext/v1/summary/weekly — summary.weekly_overview (주간 운영 요약 · summary:read · 관리자 키 전용)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleSummaryWeekly } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'summary.weekly_overview');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleSummaryWeekly(auth.ctx));
  } catch (e: any) {
    console.error('[api/ext] summary.weekly_overview 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
