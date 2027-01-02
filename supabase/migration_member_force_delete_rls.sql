-- ============================================================
-- supabase/migration_member_force_delete_rls.sql
-- (2027-01-02 · liftfield / jeaxgivmcvfoungwcxau)
-- 「관리자 삭제 → 강제 탈퇴」 개편 — public.users 의 users_auth FOR ALL 권한 구멍 차단
--
-- 문제: public.users 의 users_auth (PERMISSIVE · FOR ALL · USING/CHECK company_id = my_company_id())
--       정책 때문에 같은 회사라면 일반 팀원(role='member')도 REST 로 동료의 public.users 행을 DELETE 할 수 있었다.
--       (auth.users 는 남아 로그인 계정은 그대로 · public.users 행만 사라지는 반쪽 삭제 · 0건 삭제에도 성공 토스트)
-- 해결: users_auth FOR ALL 을 세 정책으로 분리한다 —
--       · users_select_company : SELECT — 같은 회사 (기존 users_auth 의 SELECT 범위 그대로)
--       · users_update_company : UPDATE — 같은 회사 (기존 범위 그대로 · 내 설정 저장 · 관리자 팀원 정보 수정)
--       · users_delete_admin   : DELETE — 같은 회사 + 회사 관리자(is_company_admin() = role 'admin' 또는 super_admin)
--                                       + 본인 id 금지 + super_admin 행 금지
--       INSERT 는 기존 'Users can insert their own row' 정책만 남긴다
--       (users_auth 의 INSERT 는 새 행에서 my_company_id() 가 null 이라 실제로 쓰이지 않았음).
--       super_admin 용 'Super admin can view/update all users' · RESTRICTIVE lf_imp_block_delete/writes 는 그대로 둔다.
-- 팀원 강제 탈퇴는 서버 API(DELETE /api/members/[id], service_role)가
-- push_subscriptions → public.users → auth.users 순으로 처리하고, 업무 자료(현장·고장접수·견적서 등)는 건드리지 않는다.
-- 데이터 변경 0 (정책 DDL만) · 여러 번 실행해도 안전(idempotent)
-- 되돌리기: supabase/rollback_member_force_delete_rls.sql
-- ============================================================

-- 1) FOR ALL 정책 제거 — 일반 member 의 동료 계정 DELETE 구멍
drop policy if exists users_auth on public.users;

-- 2) 조회 — 같은 회사 (기존과 동일)
drop policy if exists users_select_company on public.users;
create policy users_select_company on public.users
  for select to authenticated
  using (company_id = public.my_company_id());

-- 3) 수정 — 같은 회사 (기존과 동일)
drop policy if exists users_update_company on public.users;
create policy users_update_company on public.users
  for update to authenticated
  using (company_id = public.my_company_id())
  with check (company_id = public.my_company_id());

-- 4) 삭제 — 같은 회사의 관리자(role='admin' 또는 super_admin)만 · 본인 계정 · super_admin 계정 금지
drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin on public.users
  for delete to authenticated
  using (
    company_id = public.my_company_id()
    and public.is_company_admin()
    and id::text <> auth.uid()::text
    and coalesce(super_admin, false) = false
  );

notify pgrst, 'reload schema';

-- 확인 SELECT — 정책이 기대대로인지 읽기 전용 점검
select policyname, permissive, cmd, roles::text as roles, qual, with_check
  from pg_policies
 where schemaname = 'public' and tablename = 'users'
 order by policyname;
