// PATCH /api/ext/v1/defects/{id} — defects.update_status (지적사항 항목 조치 체크 · 상태 변경 · defects:write)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleDefectsUpdate } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateExt(req, 'defects.update_status');
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    return await sendResult(auth.ctx, await handleDefectsUpdate(auth.ctx, String(id || ''), req));
  } catch (e: any) {
    console.error('[api/ext] defects.update_status 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
