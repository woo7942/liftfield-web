// lib/api-keys/mcp.ts
// ─────────────────────────────────────────────────────────────
// MCP Streamable HTTP 어댑터 (JSON-RPC 2.0 최소 구현) — POST /api/ext/v1/mcp
//  · 지원 메서드: initialize · ping · tools/list · tools/call (+ notifications/initialized → 202)
//  · 인증·권한·D-2 읽기전용·레이트리밋·감사 로그·dry_run 전부 기존 authenticateExt + dispatchToolCall + sendResult 를 그대로 탄다.
//      - initialize · ping · tools/list : authenticateExt(req,'__mcp__') (유효한 키 · Scope 검사 없음 · 읽기)
//      - tools/call                     : authenticateExt(req, <도구 이름>) → 도구의 Scope·현장 키 허용·쓰기 readonly 차단을 REST 와 동일하게 강제
//                                         → dispatchToolCall(handlers.ts / handlers-phase2.ts) → sendResult(감사·dry_run 미리보기)
//  · 응답: MCP result.content[0].text = REST 응답 JSON 문자열 · structuredContent = 같은 객체. 도구 오류는 HTTP 상태를 그대로 유지한 JSON-RPC error.
// ─────────────────────────────────────────────────────────────
import { NextRequest, NextResponse } from 'next/server';
import { authenticateExt } from './auth';
import { finishAudit } from './audit';
import { NO_STORE_HEADERS, type ExtErrorCode } from './respond';
import { TOOL_SCOPES } from './scopes';
import { dispatchToolCall, toolInputSchema } from './dispatch';
import { sendResult, type HandlerResult } from './handlers';

export const MCP_SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MCP_SERVER_INFO = { name: 'LiftField MCP', version: '3.0.0-phase3' };
export const MCP_MAX_BODY_BYTES = 32 * 1024;

type JsonRpcId = string | number | null;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'X-LiftField-Key, X-Request-Id, Mcp-Session-Id',
};

function baseHeaders(extra?: Record<string, string>): Record<string, string> {
  return { ...NO_STORE_HEADERS, ...CORS_HEADERS, ...(extra || {}) };
}

function mapStatusToRpcCode(status: number, code: string): number {
  if (code === 'invalid_json') return -32700;
  if (status === 400) return -32602;
  if (status === 401) return -32001;
  if (status === 403) return -32003;
  if (status === 404) return -32004;
  if (status === 409) return -32009;
  if (status === 422) return -32022;
  if (status === 429) return -32029;
  return -32000;
}

function rpcResult(id: JsonRpcId, result: unknown, headers?: Record<string, string>): Response {
  return NextResponse.json({ jsonrpc: '2.0', id, result }, { status: 200, headers: baseHeaders(headers) });
}

function rpcError(id: JsonRpcId, httpStatus: number, rpcCode: number, message: string, data?: unknown, headers?: Record<string, string>): Response {
  const error: Record<string, unknown> = { code: rpcCode, message };
  if (data !== undefined) error.data = data;
  return NextResponse.json({ jsonrpc: '2.0', id, error }, { status: httpStatus, headers: baseHeaders(headers) });
}

/** authenticateExt 의 401/403/404/429 응답(extError)을 같은 HTTP 상태의 JSON-RPC error 로 바꾼다. */
async function extFailureToRpc(res: Response, id: JsonRpcId): Promise<Response> {
  let code = 'internal_error';
  let message = '요청을 처리하지 못했어요.';
  try {
    const j: any = await res.clone().json();
    if (j?.error?.code) code = String(j.error.code);
    if (j?.error?.message) message = String(j.error.message);
  } catch {
    /* 본문 없음 */
  }
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  const out = NextResponse.json(
    {
      jsonrpc: '2.0',
      id,
      error: {
        code: mapStatusToRpcCode(res.status, code),
        message: code,
        data: { status: res.status, code, message },
      },
    },
    { status: res.status, headers }
  );
  return out;
}

function metaHeaders(masked: string, requestId: string): Record<string, string> {
  return { 'X-LiftField-Key': masked, 'X-Request-Id': requestId };
}

/** GET — 이 서버는 SSE 스트림을 제공하지 않는다(Streamable HTTP 의 JSON 응답만 지원) → 405 */
export async function handleMcpGet(): Promise<Response> {
  return rpcError(null, 405, -32000, 'method_not_allowed', {
    message: '이 MCP 엔드포인트는 POST(JSON-RPC 2.0 · application/json 응답)만 지원해요. Accept: application/json 으로 POST 해 주세요.',
  }, { Allow: 'POST, OPTIONS' });
}

export async function handleMcpOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      ...baseHeaders(),
      'Access-Control-Allow-Headers': 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    },
  });
}

export async function handleMcpPost(req: NextRequest): Promise<Response> {
  const raw = await req.text().catch(() => '');
  if (Buffer.byteLength(raw, 'utf8') > MCP_MAX_BODY_BYTES) {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, null);
    await finishAudit(auth.ctx, { status_code: 413, error_code: 'body_too_large', action: 'mcp.invalid_request' });
    return rpcError(null, 413, -32600, 'invalid_request', { message: `본문이 너무 커요(최대 ${MCP_MAX_BODY_BYTES / 1024}KB).` });
  }

  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, null);
    await finishAudit(auth.ctx, { status_code: 400, error_code: 'invalid_json', action: 'mcp.parse_error' });
    return rpcError(null, 400, -32700, 'parse_error', { message: 'JSON 본문이 올바르지 않아요.' });
  }

  if (Array.isArray(msg)) {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, null);
    await finishAudit(auth.ctx, { status_code: 400, error_code: 'invalid_request', action: 'mcp.invalid_request' });
    return rpcError(null, 400, -32600, 'invalid_request', { message: 'JSON-RPC 배치는 지원하지 않아요. 요청을 하나씩 보내 주세요.' });
  }

  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, null);
    await finishAudit(auth.ctx, { status_code: 400, error_code: 'invalid_request', action: 'mcp.invalid_request' });
    return rpcError(msg && msg.id != null ? msg.id : null, 400, -32600, 'invalid_request', { message: 'JSON-RPC 2.0 요청 형식이 아니에요.' });
  }

  const id: JsonRpcId = msg.id === undefined ? null : msg.id;
  const method = String(msg.method);
  const params: Record<string, any> = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
  const isNotification = msg.id === undefined;

  // ── 알림(응답 본문 없음) ────────────────────────────────────
  if (isNotification || method.startsWith('notifications/')) {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, null);
    await finishAudit(auth.ctx, { status_code: 202, action: `mcp.${method.replace(/[^a-z0-9_]+/gi, '_').slice(0, 40)}` });
    return new Response(null, { status: 202, headers: baseHeaders(metaHeaders(auth.ctx.masked, auth.ctx.requestId)) });
  }

  // ── initialize ────────────────────────────────────────────
  if (method === 'initialize') {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, id);
    const ctx = auth.ctx;
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = MCP_SUPPORTED_PROTOCOLS.includes(requested) ? requested : MCP_SUPPORTED_PROTOCOLS[0];
    await finishAudit(ctx, { status_code: 200, action: 'mcp.initialize' });
    return rpcResult(
      id,
      {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions:
          'LiftField 승강기 현장 관리 MCP 서버입니다. Authorization: Bearer <lf_adm_… 관리자 키 또는 lf_fld_… 현장 키> 로 인증하세요. ' +
          'tools/list 의 도구 이름은 REST /api/ext/v1/* 와 1:1 이며(faults.create · sites.search 등) 같은 Scope · 같은 감사 로그 · 같은 dry_run 미리보기(previews.commit)를 그대로 씁니다. ' +
          '현장 키(lf_fld_…)는 본인 팀 데이터만 접근하고 관리자 전용 도구는 403 field_key_admin_scope 로 차단됩니다. ' +
          '구독·체험이 만료되면 읽기 도구만 허용되고 쓰기 도구는 403 subscription_inactive_readonly 로 차단됩니다.',
      },
      metaHeaders(ctx.masked, ctx.requestId)
    );
  }

  // ── ping ──────────────────────────────────────────────────
  if (method === 'ping') {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, id);
    await finishAudit(auth.ctx, { status_code: 200, action: 'mcp.ping' });
    return rpcResult(id, {}, metaHeaders(auth.ctx.masked, auth.ctx.requestId));
  }

  // ── tools/list ────────────────────────────────────────────
  if (method === 'tools/list') {
    const auth = await authenticateExt(req, '__mcp__');
    if (!auth.ok) return extFailureToRpc(auth.response, id);
    const ctx = auth.ctx;
    const tools = Object.values(TOOL_SCOPES)
      .filter((t) => ctx.role !== 'field' || t.fieldAllowed)
      .map((t) => ({
        name: t.name,
        description:
          `${t.description} · 필요 Scope: ${t.scope || '없음'} · ${t.fieldAllowed ? '현장 키 허용(본인 팀)' : '관리자 키 전용'} · ` +
          `${t.write ? '쓰기(DB 변경)' : '읽기'}${t.dryRun ? ' · dry_run 미리보기 지원' : ''}${t.undoable ? ' · 되돌리기 가능' : ''}`,
        inputSchema: toolInputSchema(t),
        annotations: { readOnlyHint: !t.write, destructiveHint: false, idempotentHint: t.method === 'GET' },
        _meta: {
          'liftfield/scope': t.scope || null,
          'liftfield/phase': t.phase,
          'liftfield/write': t.write,
          'liftfield/fieldAllowed': t.fieldAllowed,
          'liftfield/dryRun': t.dryRun === true,
          'liftfield/undoable': t.undoable === true,
          'liftfield/allowed': !t.scope || ctx.scopes[t.scope] === true,
        },
      }));
    await finishAudit(ctx, { status_code: 200, action: 'mcp.tools_list' });
    return rpcResult(id, { tools }, metaHeaders(ctx.masked, ctx.requestId));
  }

  // ── tools/call ────────────────────────────────────────────
  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    if (!toolName || !TOOL_SCOPES[toolName]) {
      const auth = await authenticateExt(req, '__mcp__');
      if (!auth.ok) return extFailureToRpc(auth.response, id);
      await finishAudit(auth.ctx, { status_code: 404, error_code: 'not_found', action: 'mcp.tools_call' });
      return rpcError(id, 404, -32602, 'not_found', { status: 404, code: 'not_found', message: `MCP 도구를 찾을 수 없어요: ${toolName || '(이름 없음)'} · tools/list 에서 도구 이름을 확인해 주세요.` }, metaHeaders(auth.ctx.masked, auth.ctx.requestId));
    }

    // 도구별 인증 — REST 와 완전히 같은 6단계(키·회수/만료·소유자/팀·구독 readonly·Scope·현장 키·레이트리밋)
    const auth = await authenticateExt(req, toolName);
    if (!auth.ok) return extFailureToRpc(auth.response, id);
    const ctx = auth.ctx;

    let res: HandlerResult;
    try {
      res = await dispatchToolCall(ctx, toolName, params.arguments);
    } catch (e: any) {
      console.error('[api/ext mcp] tools/call 오류:', toolName, e?.message || e);
      res = { status: 500, error_code: 'internal_error' as ExtErrorCode };
    }

    let out: Response;
    try {
      out = await sendResult(ctx, res); // 감사 로그·dry_run 미리보기(api_previews)까지 REST 와 동일
    } catch (e: any) {
      console.error('[api/ext mcp] sendResult 오류:', toolName, e?.message || e);
      return rpcError(id, 500, -32000, 'internal_error', { status: 500, code: 'internal_error' }, metaHeaders(ctx.masked, ctx.requestId));
    }

    const status = out.status;
    const headers = new Headers(out.headers);
    headers.delete('content-length');
    const body: any = await out.json().catch(() => ({}));

    if (status >= 400) {
      const code = String(body?.error?.code || 'internal_error');
      const message = String(body?.error?.message || '요청을 처리하지 못했어요.');
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id,
          error: {
            code: mapStatusToRpcCode(status, code),
            message: code,
            data: { status, code, message },
          },
        },
        { status, headers }
      );
    }

    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(body) }],
          structuredContent: body,
          isError: false,
        },
      },
      { status: 200, headers }
    );
  }

  // ── 알 수 없는 메서드 ─────────────────────────────────────
  const auth = await authenticateExt(req, '__mcp__');
  if (!auth.ok) return extFailureToRpc(auth.response, id);
  await finishAudit(auth.ctx, { status_code: 200, error_code: 'method_not_found', action: 'mcp.unknown_method' });
  return rpcError(id, 200, -32601, 'method_not_found', { method, supported: ['initialize', 'ping', 'tools/list', 'tools/call'] }, metaHeaders(auth.ctx.masked, auth.ctx.requestId));
}
