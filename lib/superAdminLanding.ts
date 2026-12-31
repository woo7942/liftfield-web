// lib/superAdminLanding.ts
// ─────────────────────────────────────────────
// 개발자(super_admin) 계정의 첫 착지 경로
//
//  · super_admin 이고 '활성 대리접속 세션(impersonation_sessions.status = active)' 이 없으면
//    로그인 직후·홈(/·/dashboard·/work) 진입 시 운영자 전용 콘솔(/admin)로 바로 보낸다.
//  · 활성 대리접속 중(운영자 콘솔의 '이 회사로 보기')에는 대상 회사의 화면(/dashboard·/work 등)을 그대로 본다.
//  · 일반 회사 사용자(admin·member) / 개인 계정 → 항상 null (기존 흐름 그대로, 변화 0)
//
//  대리접속 판별은 components/AnnouncementBar.tsx 와 같은 서버 RPC 흐름을 쓴다:
//    1) lf_impersonation_reconcile_self() — 만료된 내 세션을 닫고 users.company_id 를 원래 회사로 되돌림(멱등)
//    2) lf_impersonation_current()        — 내 활성 세션 1행(없으면 0행)
//  RPC/테이블이 없거나 실패하면 '대리접속 없음'으로 간주한다(AnnouncementBar 와 같은 폴백).
// ─────────────────────────────────────────────
import { supabase } from "@/lib/supabase";

/** 운영자 전용 콘솔 경로 */
export const ADMIN_CONSOLE_PATH = "/admin";

/** 운영자 콘솔 계열 경로인지 (/admin · /admin/companies · /admin?view=…) */
export function isAdminConsolePath(path: string): boolean {
  return path === "/admin" || path.startsWith("/admin/") || path.startsWith("/admin?") || path.startsWith("/admin#");
}

/** 지금 활성 대리접속 세션이 있는지 (만료 세션은 먼저 정리한다) */
export async function hasActiveImpersonation(): Promise<boolean> {
  try {
    await supabase.rpc("lf_impersonation_reconcile_self");
    const { data, error } = await supabase.rpc("lf_impersonation_current");
    if (error || !data) return false;
    const row: any = Array.isArray(data) ? data[0] : data;
    return !!(row && row.id != null);
  } catch {
    return false;
  }
}

/**
 * 이 사용자를 운영자 콘솔(/admin)로 보내야 하면 그 경로를, 아니면 null 을 돌려준다.
 *  · super_admin === true 이고 활성 대리접속이 없을 때만 '/admin'
 *  · 일반 admin·member·개인 계정·대리접속 중 super_admin → null (호출한 화면의 기존 흐름 유지)
 */
export async function superAdminConsoleTarget(user: { super_admin?: boolean | null } | null | undefined): Promise<string | null> {
  if (!user || user.super_admin !== true) return null;
  if (await hasActiveImpersonation()) return null;
  return ADMIN_CONSOLE_PATH;
}
