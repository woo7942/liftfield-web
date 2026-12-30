// /api/ext/v1/faults — GET faults.list · POST faults.create
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleFaultsList, handleFaultsCreate } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'faults.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleFaultsList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] faults.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'faults.create');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleFaultsCreate(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] faults.create 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
