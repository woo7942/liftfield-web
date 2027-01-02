// /api/ext/v1/docs/{id} — GET docs.get · PATCH docs.update (각종서류 상세·수정 · dry_run · 되돌리기)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleDocsGet, handleDocsUpdate } from '@/lib/api-keys/handlers-docs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'docs.get');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handleDocsGet(auth.ctx, String(id || '')));
  } catch (e: any) {
    console.error('[api/ext] docs.get 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'docs.update');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handleDocsUpdate(auth.ctx, String(id || ''), req));
  } catch (e: any) {
    console.error('[api/ext] docs.update 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
