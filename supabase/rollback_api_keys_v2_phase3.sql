-- ============================================================
-- supabase/rollback_api_keys_v2_phase3.sql
-- migration_api_keys_v2_phase3.sql 되돌리기 — Phase 3 에서 새로 만든 객체(테이블 2개)만 안전하게 제거.
--  · webhook_deliveries → webhook_endpoints 순서(FK). 정책·인덱스는 테이블과 함께 제거된다.
--  · Phase 1·2 객체(api_keys · api_audit_logs · api_company_settings · api_previews · 함수·트리거)와
--    기존 업무 테이블/행은 변경·삭제하지 않는다.
--  · 실행 전 권장: webhook_endpoints / webhook_deliveries 를 CSV 로 백업(필요 시).
-- ============================================================

drop table if exists public.webhook_deliveries;
drop table if exists public.webhook_endpoints;

notify pgrst, 'reload schema';
