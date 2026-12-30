-- supabase/rollback_api_keys_hide_hash.sql
-- migration_api_keys_hide_hash.sql 되돌리기 (P3-9)
--
--  · 적용 전 상태로 복원: api_keys 테이블 전체 SELECT 권한을 anon, authenticated 에 재부여.
--    (컬럼별 SELECT 부여는 테이블 전체 SELECT 로 대체된다 — key_hash 포함 다시 조회 가능.)
--  · 데이터·스키마 변경 없음.

begin;

grant select on public.api_keys to anon, authenticated;

notify pgrst, 'reload schema';

commit;
