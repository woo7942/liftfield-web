// /api/ext/v1/materials — GET materials.list (관리자 키 전용 · materials:read) · POST materials.request (자재 신청 등록)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleMaterialsRequest } from '@/lib/api-keys/handlers';
import { handleMaterialsList } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'materials.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleMaterialsList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] materials.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'materials.request');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleMaterialsRequest(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] materials.request 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
