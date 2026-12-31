-- ============================================================
-- rollback_impersonation_sessions.sql — P1-2 되돌리기 (migration_impersonation_sessions.sql)
--  · 새로 만든 함수·정책·테이블만 제거. 기존 업무 테이블의 기존 정책은 그대로.
--  · ⚠ 실행 전에 활성 대리접속이 남아 있으면 먼저 복구한다(아래 1번).
--  · pg_cron 을 등록했다면 함께 해제: select cron.unschedule('lf-impersonation-reconcile');
-- ============================================================

-- 0) 활성 세션이 남긴 users.company_id 미러를 원래대로 되돌린다 (없으면 아무것도 안 함)
do $$
declare r record;
begin
  for r in select * from public.impersonation_sessions where status = 'active' loop
    update public.users
       set company_id = r.original_company_id,
           company_display_name = r.original_company_display_name
     where id::text = r.actor_user_id and company_id = r.target_company_id;
  end loop;
end $$;
-- 남은 활성 세션이 없는지 확인(읽기 전용)
select id, actor_user_id, target_company_id, original_company_id, status, expires_at
  from public.impersonation_sessions where status = 'active';

-- 1) 읽기 전용 차단 정책 제거 (RESTRICTIVE)
do $$
declare t record;
begin
  for t in
    select distinct schemaname, tablename from pg_policies
     where schemaname = 'public' and policyname in ('lf_imp_block_writes', 'lf_imp_block_delete')
  loop
    execute format('drop policy if exists lf_imp_block_writes on public.%I', t.tablename);
    execute format('drop policy if exists lf_imp_block_delete on public.%I', t.tablename);
  end loop;
end $$;

-- 2) 함수 제거
drop function if exists public.lf_impersonation_end(text);
drop function if exists public.lf_impersonation_start(text, text, int);
drop function if exists public.lf_impersonation_reconcile_all();
drop function if exists public.lf_impersonation_reconcile_self();
drop function if exists public.lf_impersonation_current();
drop function if exists public.lf_impersonation_is_readonly();

-- 3) 테이블 제거 (정책·인덱스·시퀀스 함께)
drop table if exists public.impersonation_sessions;

notify pgrst, 'reload schema';

-- 4) 확인 (읽기 전용): 남은 정책 0 · 테이블 0
select count(*) as leftover_policies from pg_policies
 where schemaname = 'public' and policyname in ('lf_imp_block_writes', 'lf_imp_block_delete');
select table_name from information_schema.tables
 where table_schema = 'public' and table_name = 'impersonation_sessions';

-- 참고: P1-1(admin_audit_logs)은 유지된다. 감사 트리거는 'impersonation.*' action 을
--       더 이상 받지 못하게 될 뿐 기존 동작에 영향이 없다.
-- 참고: 기존(레거시) 대리접속 코드(app/admin/page.tsx viewAsCompany, AnnouncementBar.backHome)는
--       이 SQL 되돌리기 전에 먼저 git revert 로 되살려야 한다(그 코드가 쓰는 home_company_id 컬럼은 지우지 않는다).
