-- ─────────────────────────────────────────────
-- [되돌리기] supabase/migration_part_replacements.sql
--
--  ⚠ 주의: part_replacements 테이블에 저장된 「현장 교체기록」이 함께 삭제됩니다.
--  · 기존 material_requests · fault_reports · elevators 는 이 마이그레이션이 건드리지 않으므로 그대로 남습니다.
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
-- ─────────────────────────────────────────────

-- 1) 백업(읽기 전용) — 결과를 복사해 두세요
select * from public.part_replacements order by replaced_on desc;

-- 2) 테이블 제거 (없으면 아무것도 하지 않음 · 정책·인덱스도 함께 삭제됨)
drop table if exists public.part_replacements;

notify pgrst, 'reload schema';
