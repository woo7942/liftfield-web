// DELETE /api/unit-history/replacements/{id} — 현장 교체기록 삭제
//  · 같은 회사(company_id)의 기록만 · 작성자 본인 또는 같은 회사 관리자(role='admin')/super_admin 만 삭제 가능.
//  · 타 회사 기록은 존재 여부를 노출하지 않고 404.
//  · 사진(photo_path)이 있으면 company-assets 버킷의 파일도 지우지만, 실패해도 행 삭제는 유지한다.
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { isValidReplacementPhotoPath } from '@/lib/replacementPhotoPath';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;
  const { supabaseAdmin: db, companyId, userId, role, isSuperAdmin } = auth;
  const { id } = await params;
  const rid = String(id || '').trim();
  if (!rid) return NextResponse.json({ error: '삭제할 기록 id 가 필요해요.' }, { status: 400, headers: NO_STORE });

  try {
    const { data: row, error: rowErr } = await db
      .from('part_replacements')
      .select('id, company_id, created_by, photo_path')
      .eq('id', rid)
      .eq('company_id', companyId)
      .maybeSingle();
    if (rowErr) {
      console.error('[unit-history/replacements DELETE] 조회 실패:', rowErr.message);
      return NextResponse.json({ error: '교체 기록을 확인하지 못했어요.' }, { status: 500, headers: NO_STORE });
    }
    if (!row) {
      return NextResponse.json({ error: '교체 기록을 찾을 수 없어요.' }, { status: 404, headers: NO_STORE });
    }
    const createdBy = String((row as any).created_by || '');
    const allowed = isSuperAdmin || role === 'admin' || createdBy === userId;
    if (!allowed) {
      return NextResponse.json({ error: '작성자 본인 또는 관리자만 삭제할 수 있어요.' }, { status: 403, headers: NO_STORE });
    }

    // P2 보안 수정(2026-12-31): 저장된 photo_path 도 다시 검증한다.
    // 허용 형태({companyId}/part-replacements/{파일})가 아니면 행·파일 모두 지우지 않고 400.
    const photoPathRaw = (row as any).photo_path ? String((row as any).photo_path).trim() : '';
    if (photoPathRaw && !isValidReplacementPhotoPath(photoPathRaw, companyId)) {
      return NextResponse.json({ error: '사진 경로가 올바르지 않아요.' }, { status: 400, headers: NO_STORE });
    }

    const { error: delErr } = await db
      .from('part_replacements')
      .delete()
      .eq('id', rid)
      .eq('company_id', companyId);
    if (delErr) {
      console.error('[unit-history/replacements DELETE] 삭제 실패:', delErr.message);
      return NextResponse.json({ error: '교체 기록을 삭제하지 못했어요.' }, { status: 500, headers: NO_STORE });
    }

    if (photoPathRaw) {
      try {
        await db.storage.from('company-assets').remove([photoPathRaw]);
      } catch (e: any) {
        console.warn('[unit-history/replacements DELETE] 사진 삭제 실패(무시):', e?.message || e);
      }
    }

    return NextResponse.json({ ok: true, id: rid }, { headers: NO_STORE });
  } catch (err: any) {
    console.error('[unit-history/replacements DELETE] 오류:', err?.message || err);
    return NextResponse.json({ error: '교체 기록을 삭제하지 못했어요.' }, { status: 500, headers: NO_STORE });
  }
}
