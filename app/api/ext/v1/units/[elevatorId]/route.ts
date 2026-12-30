// GET /api/ext/v1/units/{elevatorId} — units.get (호기 상세 + 검사·점검 이력 요약)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult, handleUnitGet } from '@/lib/api-keys/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ elevatorId: string }> }) {
  const auth = await authenticateExt(req, 'units.get');
  if (!auth.ok) return auth.response;
  try {
    const { elevatorId } = await params;
    return await sendResult(auth.ctx, await handleUnitGet(auth.ctx, decodeURIComponent(String(elevatorId || ''))));
  } catch (e: any) {
    console.error('[api/ext] units.get 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
