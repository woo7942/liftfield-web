// /api/ext/v1/schedules — GET exams.list · POST schedules.upsert (관리자 키 전용 · exams:read / exams:write)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleExamsList, handleSchedulesUpsert } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'exams.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleExamsList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] exams.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'schedules.upsert');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleSchedulesUpsert(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] schedules.upsert 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
