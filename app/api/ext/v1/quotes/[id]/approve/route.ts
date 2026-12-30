// POST /api/ext/v1/quotes/{id}/approve — quotes.approve (quotes:publish 를 명시적으로 켠 관리자 키만)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleQuotesApprove } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'quotes.approve');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handleQuotesApprove(auth.ctx, String(id || ''), req));
  } catch (e: any) {
    console.error('[api/ext] quotes.approve 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
