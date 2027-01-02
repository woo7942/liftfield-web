// DELETE /api/members/{id} — 회사 관리자의 팀원 강제 탈퇴(계정 삭제)
//  · 회사 관리자(role='admin') 또는 super_admin 전용 · 개인 계정 403
//  · 같은 회사 소속 팀원만 — 없는 id · 타 회사 id 는 구분 없이 404 (존재 여부 노출 금지)
//  · 본인 계정 삭제 차단(403) · super_admin 계정 삭제 차단(403)
//  · 처리 순서: push_subscriptions 정리 → public.users 삭제 → auth.users 삭제(service_role, 강제 탈퇴)
//  · public.users 참조 FK 0개 — 고장접수·현장·견적서·근무표 등 업무 자료는 팀/회사 단위로 그대로 남는다(절대 건드리지 않음)
//  · public.users 삭제가 0건이면 절대 성공으로 응답하지 않는다(409 not_deleted)
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };
// users.id 는 text 지만 값은 auth.users.id 와 같은 UUID — auth.admin.deleteUser 가 UUID 만 받으므로 여기서 먼저 막는다
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status: number, code: string, error: string) {
  return NextResponse.json({ ok: false, code, error }, { status, headers: NO_STORE });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // 1) 로그인 세션(Authorization: Bearer) 검증 — 무토큰 401 · 읽기 전용 대리접속 중 쓰기 403
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const targetId = String(id || '').trim();
  if (!ID_RE.test(targetId)) {
    return fail(400, 'invalid_id', '강제 탈퇴할 팀원 id 가 올바르지 않아요.');
  }
  const db = auth.supabaseAdmin;

  try {
    // 2) 호출자 확인 — 회사 관리자(role='admin') 또는 super_admin, 개인 계정 제외
    const { data: me, error: meErr } = await db
      .from('users')
      .select('id, company_id, role, super_admin, account_type')
      .eq('id', auth.userId)
      .maybeSingle();
    if (meErr || !me) {
      console.error('[members DELETE] 호출자 조회 실패:', meErr?.message || 'no row');
      return fail(401, 'user_not_found', '회원 정보를 확인할 수 없습니다.');
    }
    const meRow = me as any;
    if (String(meRow.account_type || 'company') === 'personal') {
      return fail(403, 'personal_account', '개인 계정에서는 팀원을 강제 탈퇴할 수 없어요.');
    }
    if (meRow.role !== 'admin' && meRow.super_admin !== true) {
      return fail(403, 'admin_only', '회사 관리자만 팀원을 강제 탈퇴할 수 있어요.');
    }
    const myCompanyId = String(meRow.company_id || '').trim();
    if (!myCompanyId) {
      return fail(403, 'company_required', '회사 소속이 확인되지 않아 처리할 수 없어요.');
    }

    // 3) 대상 확인
    const { data: target, error: tErr } = await db
      .from('users')
      .select('id, name, email, role, super_admin, company_id')
      .eq('id', targetId)
      .maybeSingle();
    if (tErr) {
      console.error('[members DELETE] 대상 조회 실패:', tErr.message);
      return fail(500, 'target_query_failed', '팀원 정보를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    const t = (target || null) as any;
    // 없는 id 와 타 회사 id 를 같은 404 로 응답한다.
    if (!t || String(t.company_id || '').trim() !== myCompanyId) {
      return fail(404, 'not_found', '팀원을 찾을 수 없어요.');
    }
    if (targetId === String(auth.userId)) {
      return fail(403, 'self_delete_blocked', '본인 계정은 강제 탈퇴할 수 없어요.');
    }
    if (t.super_admin === true) {
      return fail(403, 'super_admin_protected', 'SuperAdmin 계정은 강제 탈퇴할 수 없어요.');
    }

    // 4) 알림 구독 정리 — 실패하면 아직 아무것도 지우지 않았으므로 그대로 중단(재시도 안전)
    const { error: pushErr } = await db.from('push_subscriptions').delete().eq('user_id', targetId);
    if (pushErr) {
      console.error('[members DELETE] push_subscriptions 정리 실패:', pushErr.message);
      return fail(500, 'push_cleanup_failed', '알림 구독을 정리하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }

    // 5) public.users 삭제 — 반드시 1건이 지워졌는지 확인한다(0건이면 성공 아님)
    const { data: deletedRows, error: delErr } = await db
      .from('users')
      .delete()
      .eq('id', targetId)
      .eq('company_id', myCompanyId)
      .select('id');
    if (delErr) {
      console.error('[members DELETE] users 삭제 실패:', delErr.message);
      return fail(500, 'user_delete_failed', '팀원 계정을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return fail(409, 'not_deleted', '이미 삭제된 팀원이에요. 목록을 새로고침해 주세요.');
    }

    // 6) auth.users 삭제 — 로그인 계정까지 완전히 제거(강제 탈퇴). 업무 자료는 손대지 않는다.
    const { error: authErr } = await db.auth.admin.deleteUser(targetId);
    if (authErr) {
      const status = Number((authErr as any).status || 0);
      const msg = String((authErr as any).message || '');
      const alreadyGone = status === 404 || /user\s+not\s+found|not\s+found/i.test(msg);
      if (!alreadyGone) {
        console.error('[members DELETE] auth.users 삭제 실패:', msg);
        return fail(500, 'auth_delete_failed', '계정 정보는 정리했지만 로그인 계정 삭제에 실패했어요. 다시 시도해 주세요.');
      }
    }

    return NextResponse.json(
      { ok: true, id: targetId, name: String(t.name || ''), email: String(t.email || '') },
      { status: 200, headers: NO_STORE },
    );
  } catch (e: any) {
    console.error('[members DELETE] 오류:', e?.message || e);
    return fail(500, 'internal_error', '팀원 강제 탈퇴 처리 중 오류가 발생했어요.');
  }
}
