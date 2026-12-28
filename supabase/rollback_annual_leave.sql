-- ─────────────────────────────────────────────
-- [되돌리기] supabase/migration_annual_leave.sql
--
--  ⚠ 주의: 이 컬럼에 저장된 연차 일수 값이 함께 삭제됩니다. (되돌리기 힘든 작업)
--  실행 전에 먼저 값을 백업하세요:
--    select id, name, annual_leave from public.users;
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
-- ─────────────────────────────────────────────

-- 1) 백업 (읽기 전용) — 결과를 복사해 두세요
select id, name, annual_leave
  from public.users
 order by name;

-- 2) 컬럼 제거 (없으면 아무것도 하지 않음)
alter table public.users
  drop column if exists annual_leave;
