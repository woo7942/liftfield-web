// /api/ext/v1/defects — GET defects.list (미대응 검사 지적사항 · 관리자 키 전용 · exams:read)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleDefectsList } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'defects.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleDefectsList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] defects.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
