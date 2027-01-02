// /api/ext/v1/docs — GET docs.list · POST docs.create (각종서류 3종: 자재교체 사진철·고장처리 보고서·부품 교체 소견서)
//  · docs:read / docs:write Scope · 현장 키는 본인 팀(team_name) 문서만 · 관리자 키는 회사 전체
//  · 텍스트·메타만 저장(사진 원본은 웹 화면이 비공개 Storage 버킷 docs-photos 에 올림) · 생성은 dry_run 미리보기 지원
import { NextRequest } from 'next/server';
import { authenticateExt } from '@/lib/api-keys/auth';
import { sendResult } from '@/lib/api-keys/handlers';
import { handleDocsList, handleDocsCreate } from '@/lib/api-keys/handlers-docs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await authenticateExt(req, 'docs.list');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleDocsList(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] docs.list 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateExt(req, 'docs.create');
  if (!auth.ok) return auth.response;
  try {
    return await sendResult(auth.ctx, await handleDocsCreate(auth.ctx, req));
  } catch (e: any) {
    console.error('[api/ext] docs.create 오류:', e?.message || e);
    return await sendResult(auth.ctx, { status: 500, error_code: 'internal_error' });
  }
}
