-- ============================================================
-- supabase/rollback_api_keys_v2_phase2.sql
-- migration_api_keys_v2_phase2.sql 되돌리기 — Phase 2 에서 새로 만든 객체(함수·테이블)만 안전하게 제거.
--  · Phase 1 객체(api_keys · api_audit_logs · api_company_settings · 함수·트리거)와
--    기존 업무 테이블/행은 변경·삭제하지 않는다.
--  · 실행 전 권장: api_previews 를 CSV 로 백업(필요 시).
-- ============================================================

drop function if exists public.lf_api_claim_preview(uuid, text, uuid);
drop table if exists public.api_previews;

notify pgrst, 'reload schema';
