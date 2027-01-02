-- ============================================================
-- supabase/rollback_security_100.sql   (2027-01-03 · 100단계 되돌리기)
-- migration_security_100.sql 로 추가한 것만 원래대로 되돌린다.
--   · 트리거 3개(a_users_guard_update · a_companies_guard_update · a_companies_guard_insert) · 함수 3개 제거
--   · users_update_company 정책을 100단계 이전 정의(같은 회사 전체 UPDATE)로 복원
--   · api_rate_buckets 표 · lf_api_rate_hit 함수 제거
--   ※ 기존 트리거(block_privilege_escalation · guard_user_insert · join_existing_company · trg_admin_audit_* ·
--      trg_users_subscription_api_sync · trg_admin_audit_companies)와 기존 함수·정책은 건드리지 않는다.
--   ※ 앱 코드는 git revert 로 함께 되돌린다(lib/api-keys/auth.ts 가 lf_api_rate_hit 을 호출하므로
--      DB 함수를 먼저 지우면 API 레이트리밋은 감사 로그 fallback 으로 동작한다 — 그래도 코드를 먼저 되돌리는 걸 권장).
--   · 여러 번 실행해도 안전(idempotent)
-- ============================================================

-- 1) users 가드
drop trigger if exists a_users_guard_update on public.users;
drop function if exists public.trg_guard_user_update_100();

drop policy if exists users_update_company on public.users;
create policy users_update_company on public.users
  for update to authenticated
  using (company_id = public.my_company_id())
  with check (company_id = public.my_company_id());

-- 2) companies 가드
drop trigger if exists a_companies_guard_update on public.companies;
drop function if exists public.trg_guard_company_update_100();
drop trigger if exists a_companies_guard_insert on public.companies;
drop function if exists public.trg_guard_company_insert_100();

-- 3) 레이트리밋 카운터
drop function if exists public.lf_api_rate_hit(uuid, integer, integer);
drop table if exists public.api_rate_buckets;

notify pgrst, 'reload schema';

-- 확인 SELECT
select 'trg' as k, c.relname as tbl, t.tgname as name
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where c.relname in ('users', 'companies') and not t.tgisinternal
union all
select 'pol', 'users', policyname
  from pg_policies where schemaname = 'public' and tablename = 'users' and policyname = 'users_update_company'
union all
select 'tbl', 'api_rate_buckets', coalesce(to_regclass('public.api_rate_buckets')::text, '(none)');
