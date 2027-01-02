-- ============================================================
-- supabase/rollback_member_force_delete_rls.sql
-- (2027-01-02 · liftfield / jeaxgivmcvfoungwcxau)
-- migration_member_force_delete_rls.sql 되돌리기 —
-- public.users 의 users_select_company · users_update_company · users_delete_admin 를 지우고
-- 원래의 users_auth (PERMISSIVE · FOR ALL · company_id = my_company_id()) 를 복원한다.
-- ============================================================

drop policy if exists users_delete_admin   on public.users;
drop policy if exists users_update_company on public.users;
drop policy if exists users_select_company on public.users;
drop policy if exists users_auth           on public.users;

create policy users_auth on public.users
  for all to authenticated
  using (company_id = public.my_company_id())
  with check (company_id = public.my_company_id());

notify pgrst, 'reload schema';

-- 확인 SELECT — 원래 정책 구성으로 돌아왔는지 읽기 전용 점검
select policyname, permissive, cmd, roles::text as roles, qual, with_check
  from pg_policies
 where schemaname = 'public' and tablename = 'users'
 order by policyname;
