// POST /api/ext/v1/previews/{id}/commit — dry_run 미리보기 확정 실행 (1회용 · TTL 10분)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handlePreviewCommit } from '@/lib/api-keys/previews';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'previews.commit');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handlePreviewCommit(auth.ctx, String(id || '')));
  } catch (e: any) {
    console.error('[api/ext] previews.commit 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
