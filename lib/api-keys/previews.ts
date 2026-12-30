// lib/api-keys/previews.ts
// ─────────────────────────────────────────────────────────────
// POST /api/ext/v1/previews/{id}/commit — dry_run 미리보기 확정 실행 (Phase 2)
//  · 1회용 · TTL 10분 · company_id 와 key_id 일치 검증(다른 키·다른 회사 미리보기는 404)
//  · 원래 도구의 Scope·현장 키 허용을 지금 키로 다시 확인한다(미리보기 생성 후 키 권한이 바뀌었을 수 있음)
//  · lf_api_claim_preview RPC 로 원자 잠금(동시 두 번 확정 불가) → applyPlan → 감사 로그(원래 도구 이름)
//  · 적용이 실패하면 잠금을 풀어 같은 미리보기로 다시 시도할 수 있게 한다.
// ─────────────────────────────────────────────────────────────
import type { ExtCtx } from './auth';
import { TOOL_SCOPES } from './scopes';
import { getPreviewRow, claimPreview, releasePreview } from './previewStore';
import { applyPlan } from './handlers-phase2';
import { type HandlerResult, fail } from './handlers';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handlePreviewCommit(ctx: ExtCtx, previewId: string): Promise<HandlerResult> {
  if (!UUID_RE.test(previewId)) return fail(404, 'not_found');
  const row = await getPreviewRow(ctx.supabase, previewId);
  if (!row || row.company_id !== ctx.companyId || row.key_id !== ctx.key.id) return fail(404, 'not_found');

  const origTool = TOOL_SCOPES[row.tool_name];
  if (!origTool || !origTool.write) return fail(404, 'not_found');
  if (ctx.role === 'field' && !origTool.fieldAllowed) return fail(403, 'field_key_admin_scope');
  if (origTool.scope && ctx.scopes[origTool.scope] !== true) return fail(403, 'scope_denied');

  if (row.committed_at) return fail(409, 'conflict', '이미 확정된 미리보기예요(1회용).');
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return fail(409, 'conflict', '미리보기 유효시간(10분)이 지났어요. dry_run 으로 계획을 다시 만들어 주세요.');
  }

  const claimed = await claimPreview(ctx.supabase, row.id, ctx.companyId, ctx.key.id);
  if (!claimed) return fail(409, 'conflict', '이미 처리되었거나 만료된 미리보기예요.');

  let res: HandlerResult;
  try {
    res = await applyPlan(ctx, row.tool_name, row.payload || {});
  } catch (e) {
    await releasePreview(ctx.supabase, row.id, ctx.companyId);
    throw e;
  }
  if (res.status >= 400) {
    await releasePreview(ctx.supabase, row.id, ctx.companyId);
    return res;
  }
  return {
    ...res,
    target_type: res.target_type ?? row.target_type ?? origTool.name,
    target_id: res.target_id ?? row.target_id ?? null,
    snapshot_before: res.snapshot_before ?? row.snapshot_before ?? null,
    audit_action: row.tool_name,
  };
}
