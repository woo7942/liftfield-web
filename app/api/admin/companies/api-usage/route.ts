// GET /api/admin/companies/api-usage — /admin/companies "API 사용 중" 배지용 회사별 API 사용 요약 (super_admin 전용)
//  · 기존 업무 테이블 쓰기 0 · 읽기 전용 · Cache-Control: no-store
import { NextRequest } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;
  if (!auth.isSuperAdmin) {
    return Response.json({ error: '플랫폼 관리자(super_admin)만 볼 수 있어요.', code: 'super_admin_only' }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const supabase = auth.supabaseAdmin;
  const now = Date.now();

  const [keysRes, setRes, whRes] = await Promise.all([
    supabase.from('api_keys').select('company_id, role, revoked_at, expires_at, last_used_at').limit(5000),
    supabase.from('api_company_settings').select('company_id, api_enabled, first_key_status').limit(500),
    supabase.from('webhook_endpoints').select('company_id, active').limit(500),
  ]);
  if (keysRes.error) {
    console.error('[admin api-usage] api_keys 조회 실패:', keysRes.error.message);
    return Response.json({ error: 'API 사용 현황을 불러오지 못했어요.', code: 'usage_query_failed' }, { status: 500, headers: NO_STORE_HEADERS });
  }

  type Agg = { api_enabled: boolean; active_keys: number; admin_keys: number; field_keys: number; total_keys: number; last_used_at: string | null; webhooks: number };
  const usage: Record<string, Agg> = {};
  const get = (cid: string): Agg => {
    if (!usage[cid]) usage[cid] = { api_enabled: false, active_keys: 0, admin_keys: 0, field_keys: 0, total_keys: 0, last_used_at: null, webhooks: 0 };
    return usage[cid];
  };
  for (const s of setRes.data || []) {
    const cid = String(s.company_id || '');
    if (!cid) continue;
    get(cid).api_enabled = s.api_enabled === true;
  }
  for (const k of keysRes.data || []) {
    const cid = String(k.company_id || '');
    if (!cid) continue;
    const a = get(cid);
    a.total_keys += 1;
    const expired = k.expires_at && new Date(k.expires_at).getTime() <= now;
    if (!k.revoked_at && !expired) {
      a.active_keys += 1;
      if (k.role === 'field') a.field_keys += 1;
      else a.admin_keys += 1;
    }
    if (k.last_used_at && (!a.last_used_at || String(k.last_used_at) > a.last_used_at)) a.last_used_at = String(k.last_used_at);
  }
  for (const w of whRes.data || []) {
    const cid = String(w.company_id || '');
    if (!cid) continue;
    if (w.active !== false) get(cid).webhooks += 1;
  }

  return Response.json({ usage, generated_at: new Date().toISOString() }, { status: 200, headers: NO_STORE_HEADERS });
}
