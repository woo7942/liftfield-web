// POST /api/ext/v1/audit/{logId}/undo — audit.undo (snapshot_before 복원 · 충돌 409 · 관리자 키 전용)
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleAuditUndo } from '@/lib/api-keys/handlers-phase2';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ logId: string }> }) {
  const auth = await authenticateExt(req, 'audit.undo');
  if (!auth.ok) return auth.response;
  try {
    const { logId } = await params;
    return await sendResult(auth.ctx, await handleAuditUndo(auth.ctx, String(logId || '')));
  } catch (e: any) {
    console.error('[api/ext] audit.undo 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
