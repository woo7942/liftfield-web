// GET /api/admin/api-keys/{id}/logs?limit=50 — 그 키의 최근 호출·변경 이력 (같은 회사만)
import { NextRequest } from 'next/server';
import { requireCompanyAdmin, adminError } from '@/lib/api-keys/admin';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireCompanyAdmin(req);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const supabase = ctx.auth.supabaseAdmin;
  const companyId = ctx.auth.companyId;
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  const limRaw = Number(sp.get('limit') || 50);
  const limit = Number.isFinite(limRaw) ? Math.min(100, Math.max(1, Math.floor(limRaw))) : 50;

  const { data: keyRow, error: keyErr } = await supabase
    .from('api_keys')
    .select('id, company_id')
    .eq('id', id)
    .eq('company_id', companyId)
    .maybeSingle();
  if (keyErr) return adminError(500, 'key_query_failed', 'API 키를 확인하지 못했어요.');
  if (!keyRow) return adminError(404, 'not_found', 'API 키를 찾을 수 없어요.');

  const { data, error } = await supabase
    .from('api_audit_logs')
    .select('id, created_at, source, action, method, endpoint, status_code, duration_ms, actor_name, team_name, target_type, target_id, error_code')
    .eq('company_id', companyId)
    .eq('key_id', id)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('[api-keys admin] 로그 조회 실패:', error.message);
    return adminError(500, 'logs_query_failed', '호출 이력을 불러오지 못했어요.');
  }
  const logs = (data || []).map((l: any) => ({
    id: l.id,
    created_at: l.created_at,
    source: l.source,
    action: l.action,
    method: l.method ?? null,
    endpoint: l.endpoint ?? null,
    status_code: l.status_code,
    duration_ms: l.duration_ms ?? null,
    actor_name: l.actor_name ?? null,
    team_name: l.team_name ?? null,
    target_type: l.target_type ?? null,
    target_id: l.target_id ?? null,
    error_code: l.error_code ?? null,
  }));
  return Response.json({ count: logs.length, logs }, { status: 200, headers: NO_STORE_HEADERS });
}
