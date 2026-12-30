// /api/ext/v1/quotes — GET quotes.list · POST quotes.create_draft (관리자 키 전용 · sites.company_id 경유 격리)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleQuotesList, handleQuotesCreateDraft } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'quotes.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleQuotesList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] quotes.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'quotes.create_draft');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleQuotesCreateDraft(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] quotes.create_draft 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
