-- ============================================================
-- rollback_admin_audit_logs.sql — P1-1 되돌리기 (migration_admin_audit_logs.sql)
--  · 이번에 새로 만든 객체만 제거. 기존 테이블(users/companies/announcements/qna)과 행은 그대로.
--  · ⚠ admin_audit_logs 에 쌓인 감사 기록은 함께 삭제된다. 필요하면 먼저 백업:
--      copy (select * from public.admin_audit_logs order by id) to stdout with csv header;  -- SQL Editor 에서는 아래 select 결과를 복사
--  · 실행 순서: (권장) 앱 코드 revert 로 래퍼 RPC 호출을 멈춘 뒤 이 SQL 실행
-- ============================================================

-- 0) 백업(읽기 전용) — 결과를 복사해 둔다
select * from public.admin_audit_logs order by id desc limit 1000;

-- 1) 트리거 제거 (기존 테이블의 다른 트리거는 건드리지 않는다)
drop trigger if exists trg_admin_audit_immutable      on public.admin_audit_logs;
drop trigger if exists trg_admin_audit_users           on public.users;
drop trigger if exists trg_admin_audit_announcements   on public.announcements;
drop trigger if exists trg_admin_audit_qna             on public.qna;
drop trigger if exists trg_admin_audit_companies       on public.companies;

-- 2) 함수 제거 (래퍼 → 내부 헬퍼 → 본체 순)
drop function if exists public.lf_admin_delete_company_permanently(text, text, text);
drop function if exists public.lf_admin_cancel_company_deletion(text, text);
drop function if exists public.lf_admin_schedule_company_deletion(text, int, text);
drop function if exists public.lf_admin_update_company_subscription(text, text, text, timestamptz, int, text);
drop function if exists public.lf_admin_notice_delete(text, text);
drop function if exists public.lf_admin_notice_toggle(text, boolean, text);
drop function if exists public.lf_admin_notice_save(text, text, text, text, text, timestamptz, timestamptz, text);
drop function if exists public.lf_admin_delete_qna(text, text);
drop function if exists public.lf_admin_purge_orphan_auth_users(text);
drop function if exists public.lf_admin_delete_user(text, text);
drop function if exists public.lf_admin_set_user_status(text, text, text);
drop function if exists public.lf_admin_set_super_admin(text, boolean, text);
drop function if exists public.lf_admin_update_subscription(text, text, text, timestamptz, int, text);
drop function if exists public.lf_admin_begin_audit(text, text, boolean, text);
drop function if exists public.lf_admin_audit_change();
drop function if exists public.lf_admin_audit_immutable();
drop function if exists public.lf_admin_audit_insert(text, text, text, text, jsonb, jsonb, text);
drop function if exists public.lf_admin_audit_write(text, text, text, text, text, text, text, jsonb, jsonb, text, boolean, text);
drop function if exists public.lf_admin_audit_pick(jsonb, text[], jsonb);
drop function if exists public.lf_client_ip();
drop function if exists public.lf_is_super_admin();

-- 3) 테이블 제거 (정책·인덱스·시퀀스 함께 삭제)
drop table if exists public.admin_audit_logs;

notify pgrst, 'reload schema';

-- 4) 확인 (읽기 전용) — 0행이어야 완전 제거
select table_name from information_schema.tables
 where table_schema = 'public' and table_name = 'admin_audit_logs';
select proname from pg_proc
 where pronamespace = 'public'::regnamespace and proname like 'lf_admin_%';
