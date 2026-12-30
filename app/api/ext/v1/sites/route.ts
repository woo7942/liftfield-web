// GET /api/ext/v1/sites — sites.search (현장 검색 · 현장 키는 본인 팀만)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleSitesSearch } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'sites.search');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleSitesSearch(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] sites.search 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
