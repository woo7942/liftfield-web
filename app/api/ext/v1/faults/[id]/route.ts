// PATCH /api/ext/v1/faults/{id} — faults.update_status (접수대기→접수/처리중→완료)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleFaultUpdate } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'faults.update_status');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handleFaultUpdate(auth.ctx, String(id || ''), req));
  } catch (e: any) {
    console.error('[api/ext] faults.update_status 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
