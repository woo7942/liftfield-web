-- ============================================================
-- supabase/rollback_api_keys_v2.sql
-- migration_api_keys_v2.sql 되돌리기 — 이번에 새로 만든 객체(트리거·함수·테이블)만 안전하게 제거.
--  · 기존 테이블(companies/users/teams/sites/… )과 기존 행은 변경·삭제하지 않는다.
--  · 실행 전 권장: api_company_settings / api_keys / api_audit_logs 를 CSV 로 백업(필요 시).
-- ============================================================

-- 1) 트리거 (users 의 기존 트리거 block_privilege_escalation · join_existing_company 는 그대로 둔다)
drop trigger if exists trg_users_subscription_api_sync on public.users;

-- 2) 함수
drop function if exists public.lf_users_subscription_sync_trigger();
drop function if exists public.lf_sync_company_api_entitlement(text);
drop function if exists public.lf_api_claim_first_key_slot(text, text);
drop function if exists public.lf_api_set_entitlement_manual(text, boolean, text);
drop function if exists public.lf_api_is_company_admin(text);
drop function if exists public.lf_company_api_state(text);

-- 3) 신규 테이블 (FK 자식 → 부모 순)
drop table if exists public.api_audit_logs;
drop table if exists public.api_keys;
drop table if exists public.api_company_settings;

notify pgrst, 'reload schema';
