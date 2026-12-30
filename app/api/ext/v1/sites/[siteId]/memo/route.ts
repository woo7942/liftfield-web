// PATCH /api/ext/v1/sites/{siteId}/memo — sites.update_memo (현장 메모 수정 · sites:write · 관리자 키 전용)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleSiteMemoUpdate } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ siteId: string }> }) {
  const auth = await authenticateExt(req, 'sites.update_memo');
  if (!auth.ok) return auth.response;
  try {
    const { siteId } = await params;
    return await sendResult(auth.ctx, await handleSiteMemoUpdate(auth.ctx, String(siteId || ''), req));
  } catch (e: any) {
    console.error('[api/ext] sites.update_memo 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
