// /api/ext/v1/leave — GET leave.list · POST leave.request (관리자 키 전용 · leave:read / leave:write)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleLeaveList, handleLeaveRequest } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'leave.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleLeaveList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] leave.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'leave.request');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleLeaveRequest(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] leave.request 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
