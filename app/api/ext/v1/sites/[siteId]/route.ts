// GET /api/ext/v1/sites/{siteId} — sites.get (현장 상세 + 호기 + 최근 고장 10건)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleSiteGet } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ siteId: string }> }) {
  const auth = await authenticateExt(req, 'sites.get');
  if (!auth.ok) return auth.response;
  try {
    const { siteId } = await params;
    return await sendResult(auth.ctx, await handleSiteGet(auth.ctx, decodeURIComponent(String(siteId || ''))));
  } catch (e: any) {
    console.error('[api/ext] sites.get 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
