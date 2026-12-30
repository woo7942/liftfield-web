// /api/ext/v1/mcp — MCP Streamable HTTP 어댑터 (JSON-RPC 2.0 · initialize · ping · tools/list · tools/call)
//  · 같은 Bearer 키(lf_adm_… / lf_fld_…) · 같은 Scope · 같은 감사 로그 · 같은 dry_run 미리보기.
import { NextRequest } from 'next/server';
import { handleMcpPost, handleMcpGet, handleMcpOptions } from '@/lib/api-keys/mcp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    return await handleMcpPost(req);
  } catch (e: any) {
    console.error('[api/ext] mcp 오류:', e?.message || e);
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'internal_error' } }),
      { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } }
    );
  }
}

export async function GET() {
  return handleMcpGet();
}

export async function OPTIONS() {
  return handleMcpOptions();
}
