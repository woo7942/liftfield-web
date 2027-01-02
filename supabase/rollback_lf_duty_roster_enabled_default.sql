-- ============================================================
-- supabase/rollback_lf_duty_roster_enabled_default.sql   (2027-01-02 · 91단계 되돌리기)
-- 91단계 P0(migration_lf_duty_roster_enabled_default.sql) 이전의 함수 정의 그대로 복원.
--   출처: supabase/migration_duty_roster_addon.sql 165-179행 (실DB pg_get_functiondef 백업과 동일)
--   되돌리면: addons.dutyRoster = true 인 회사(동성엘리베이터)만 숙직표 RLS·RPC 허용(예전 동작).
-- 실행 후 확인: select pg_get_functiondef('public.lf_duty_roster_enabled(text)'::regprocedure);
-- ============================================================

create or replace function public.lf_duty_roster_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select (c.feature_flags -> 'addons' ->> 'dutyRoster') = 'true'
       from public.companies c where c.id = p_company_id),
    false
  );
$fn$;
revoke all on function public.lf_duty_roster_enabled(text) from public, anon;
grant execute on function public.lf_duty_roster_enabled(text) to authenticated, service_role;

notify pgrst, 'reload schema';
