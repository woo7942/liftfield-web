// lib/api-keys/previewStore.ts
// ─────────────────────────────────────────────────────────────
// dry_run 미리보기 저장소 (api_previews · Phase 2)
//  · payload = 확정 실행(applyPlan)에 쓸 검증 완료 계획 · snapshot_before = undo 스냅샷
//  · TTL 10분 · 1회용(committed_at) · company_id/key_id 로만 조회·확정한다.
//  · 쓰기는 전부 서버 service_role — 클라이언트 RLS 는 같은 회사 관리자 SELECT 만.
// ─────────────────────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js';

export const PREVIEW_TTL_SECONDS = 600;

export type PreviewRow = {
  id: string;
  company_id: string;
  key_id: string;
  tool_name: string;
  target_type: string | null;
  target_id: string | null;
  payload: Record<string, any> | null;
  snapshot_before: any;
  expires_at: string;
  committed_at: string | null;
  created_at: string;
};

export type CreatePreviewInput = {
  tool: string;
  target_type: string;
  target_id?: string | null;
  payload: Record<string, any>;
  snapshot_before?: unknown;
};

export async function createPreviewRow(
  supabase: SupabaseClient,
  companyId: string,
  keyId: string,
  input: CreatePreviewInput
): Promise<{ id: string; expires_at: string } | null> {
  const now = Date.now();
  const expiresAt = new Date(now + PREVIEW_TTL_SECONDS * 1000).toISOString();
  try {
    const { data, error } = await supabase
      .from('api_previews')
      .insert({
        company_id: companyId,
        key_id: keyId,
        tool_name: input.tool,
        target_type: input.target_type ?? null,
        target_id: input.target_id != null ? String(input.target_id) : null,
        payload: input.payload || {},
        snapshot_before: input.snapshot_before ?? null,
        expires_at: expiresAt,
      })
      .select('id, expires_at')
      .single();
    if (error || !data) {
      console.warn('[api-keys] api_previews insert 실패:', error?.message || 'no data');
      return null;
    }
    return { id: String((data as any).id), expires_at: String((data as any).expires_at || expiresAt) };
  } catch (e: any) {
    console.warn('[api-keys] api_previews insert 예외:', e?.message || e);
    return null;
  }
}

export async function getPreviewRow(supabase: SupabaseClient, id: string): Promise<PreviewRow | null> {
  const { data, error } = await supabase
    .from('api_previews')
    .select('id, company_id, key_id, tool_name, target_type, target_id, payload, snapshot_before, expires_at, committed_at, created_at')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return (data as PreviewRow) || null;
}

/** 1회용 원자 잠금 RPC (lf_api_claim_preview) — true 면 이번 호출이 유일한 확정자 */
export async function claimPreview(supabase: SupabaseClient, id: string, companyId: string, keyId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('lf_api_claim_preview', { p_id: id, p_company_id: companyId, p_key_id: keyId });
  if (error) throw error;
  return data === true;
}

/** 적용 실패 시 잠금 해제(재시도 가능하게) — best effort */
export async function releasePreview(supabase: SupabaseClient, id: string, companyId: string): Promise<void> {
  try {
    await supabase.from('api_previews').update({ committed_at: null }).eq('id', id).eq('company_id', companyId);
  } catch {
    /* 잠금 해제 실패는 원래 오류를 가리지 않는다 */
  }
}
