// lib/api-keys/dispatch.ts
// ─────────────────────────────────────────────────────────────
// MCP tools/call → 기존 Phase 1·2 핸들러(handlers.ts / handlers-phase2.ts) 100% 재사용 디스패처.
//  · 코드 중복 0: REST 라우트가 부르는 바로 그 함수를 같은 ctx·같은 인증 결과로 호출한다.
//  · MCP arguments(객체)를 각 핸들러가 기대하는 NextRequest 모양(GET=쿼리, POST/PATCH=JSON 본문)으로 변환.
//  · 경로 파라미터: sites.get/sites.update_memo=siteId · units.get=elevatorId · faults.update_status/defects.update_status/quotes.approve/previews.commit=id · audit.undo=logId
//  · 반환은 HandlerResult → 호출자(mcp.ts)가 sendResult 로 감사 로그·dry_run 미리보기까지 동일하게 처리한다.
// ─────────────────────────────────────────────────────────────
import { NextRequest } from 'next/server';
import type { ExtCtx } from './auth';
import { TOOL_SCOPES, type ToolDef } from './scopes';
import { fail, type HandlerResult } from './handlers';
import {
  handleSitesSearch,
  handleSiteGet,
  handleUnitGet,
  handleFaultsParse,
  handleFaultsList,
  handleFaultsCreate,
  handleFaultUpdate,
  handleInspectionsPending,
  handleInspectionsComplete,
  handleMaterialsRequest,
  handleSummaryMorning,
} from './handlers';
import {
  handleExamsList,
  handleSchedulesUpsert,
  handleDefectsList,
  handleDefectsUpdate,
  handleQuotesList,
  handleQuotesCreateDraft,
  handleQuotesApprove,
  handleMaterialsList,
  handleLeaveList,
  handleLeaveRequest,
  handleSummaryWeekly,
  handleSiteMemoUpdate,
  handleAuditList,
  handleAuditUndo,
} from './handlers-phase2';
import { handlePreviewCommit } from './previews';
import { handleDocsList, handleDocsGet, handleDocsCreate, handleDocsUpdate } from './handlers-docs';

const PATH_PARAM_KEY: Record<string, string> = {
  'sites.get': 'siteId',
  'sites.update_memo': 'siteId',
  'units.get': 'elevatorId',
  'faults.update_status': 'id',
  'defects.update_status': 'id',
  'quotes.approve': 'id',
  'previews.commit': 'id',
  'audit.undo': 'logId',
  'docs.get': 'id',
  'docs.update': 'id',
};

function asArgs(input: unknown): Record<string, any> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, any>) : {};
}

function buildRequest(tool: ToolDef, args: Record<string, any>): NextRequest {
  const pathKey = PATH_PARAM_KEY[tool.name];
  const url = new URL(`https://liftfield.internal/api/ext/v1${tool.path.replace(/\{[^}]+\}/g, (m) => m)}`);
  const headers = new Headers({ 'content-type': 'application/json' });
  if (tool.method === 'GET') {
    for (const [k, v] of Object.entries(args)) {
      if (k === pathKey || v === undefined || v === null) continue;
      if (Array.isArray(v)) continue;
      if (typeof v === 'object') url.searchParams.set(k, JSON.stringify(v));
      else url.searchParams.set(k, String(v));
    }
    return new NextRequest(url.toString(), { method: 'GET', headers });
  }
  const body: Record<string, any> = { ...args };
  if (pathKey) delete body[pathKey];
  return new NextRequest(url.toString(), { method: tool.method, headers, body: JSON.stringify(body) });
}

function pathId(toolName: string, args: Record<string, any>): string {
  const key = PATH_PARAM_KEY[toolName];
  if (!key) return '';
  const v = args[key];
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  return '';
}

/** MCP tools/call 도구 이름 → 기존 핸들러 실행 (인증·권한·레이트리밋은 authenticateExt 가 이미 끝낸 상태) */
export async function dispatchToolCall(ctx: ExtCtx, toolName: string, rawArgs: unknown): Promise<HandlerResult> {
  const tool = TOOL_SCOPES[toolName];
  if (!tool) return fail(404, 'not_found');
  const args = asArgs(rawArgs);
  const req = buildRequest(tool, args);
  switch (toolName) {
    // ── Phase 1 ─────────────────────────────────────────────
    case 'sites.search': return handleSitesSearch(ctx, req);
    case 'sites.get': return handleSiteGet(ctx, pathId(toolName, args));
    case 'units.get': return handleUnitGet(ctx, pathId(toolName, args));
    case 'faults.parse': return handleFaultsParse(ctx, req);
    case 'faults.list': return handleFaultsList(ctx, req);
    case 'faults.create': return handleFaultsCreate(ctx, req);
    case 'faults.update_status': return handleFaultUpdate(ctx, pathId(toolName, args), req);
    case 'inspections.pending_list': return handleInspectionsPending(ctx, req);
    case 'inspections.complete': return handleInspectionsComplete(ctx, req);
    case 'materials.request': return handleMaterialsRequest(ctx, req);
    case 'summary.morning_briefing': return handleSummaryMorning(ctx);
    // ── Phase 2 ─────────────────────────────────────────────
    case 'sites.update_memo': return handleSiteMemoUpdate(ctx, pathId(toolName, args), req);
    case 'exams.list': return handleExamsList(ctx, req);
    case 'schedules.upsert': return handleSchedulesUpsert(ctx, req);
    case 'defects.list': return handleDefectsList(ctx, req);
    case 'defects.update_status': return handleDefectsUpdate(ctx, pathId(toolName, args), req);
    case 'quotes.list': return handleQuotesList(ctx, req);
    case 'quotes.create_draft': return handleQuotesCreateDraft(ctx, req);
    case 'quotes.approve': return handleQuotesApprove(ctx, pathId(toolName, args), req);
    case 'materials.list': return handleMaterialsList(ctx, req);
    case 'leave.list': return handleLeaveList(ctx, req);
    case 'leave.request': return handleLeaveRequest(ctx, req);
    case 'summary.weekly_overview': return handleSummaryWeekly(ctx);
    case 'previews.commit': return handlePreviewCommit(ctx, pathId(toolName, args));
    case 'audit.list': return handleAuditList(ctx, req);
    case 'audit.undo': return handleAuditUndo(ctx, pathId(toolName, args));
    // ── Phase 3 (96단계) ─────────────────────────────────────
    case 'docs.list': return handleDocsList(ctx, req);
    case 'docs.get': return handleDocsGet(ctx, pathId(toolName, args));
    case 'docs.create': return handleDocsCreate(ctx, req);
    case 'docs.update': return handleDocsUpdate(ctx, pathId(toolName, args), req);
    default: return fail(404, 'not_found');
  }
}

/** MCP tools/list inputSchema — OpenAPI 경로·본문과 같은 이름의 인자 */
export function toolInputSchema(tool: ToolDef): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const required: string[] = [];
  if (tool.path.includes('{siteId}')) {
    props.siteId = { type: 'string', description: '현장 ID' };
    required.push('siteId');
  }
  if (tool.path.includes('{elevatorId}')) {
    props.elevatorId = { type: 'string', description: '호기 ID' };
    required.push('elevatorId');
  }
  if (tool.path.includes('{id}')) {
    props.id = { type: 'string', description: tool.name === 'previews.commit' ? '미리보기 ID (dry_run 응답의 preview.id)' : tool.name === 'quotes.approve' ? '견적 ID' : tool.name === 'defects.update_status' ? '지적사항 행 ID' : (tool.name === 'docs.get' || tool.name === 'docs.update') ? '문서 ID (docs.list 의 docs[].id)' : '대상 ID' };
    required.push('id');
  }
  if (tool.path.includes('{logId}')) {
    props.logId = { type: 'string', description: '되돌릴 감사 로그 ID (audit.list 의 logs[].id)' };
    required.push('logId');
  }
  // 쿼리/본문 인자는 REST 와 동일한 이름을 그대로 받는다(핸들러가 검증).
  if (tool.method === 'GET') {
    props._query = { type: 'object', description: 'REST 의 쿼리 파라미터와 같은 이름의 인자를 최상위에 그대로 넣어 주세요(예: limit, status, from, to, year, month).' };
  } else {
    props._body = { type: 'object', description: 'REST JSON 본문과 같은 필드를 최상위에 그대로 넣어 주세요(쓰기 도구는 dry_run:true 미리보기 지원).' };
  }
  return { type: 'object', properties: props, ...(required.length ? { required } : {}), additionalProperties: true };
}
