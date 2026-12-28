-- ─────────────────────────────────────────────
-- users.annual_leave 컬럼 추가 (연차 일수 · 기본 15일)
--
--  · 여러 번 실행해도 안전(idempotent) — 이미 있으면 아무것도 하지 않음
--  · 기존 행 데이터 변경·삭제 없음 (기본값 15 가 NULL 인 기존 행에 적용됨)
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
--  · 되돌리기: supabase/rollback_annual_leave.sql
-- ─────────────────────────────────────────────

alter table public.users
  add column if not exists annual_leave numeric default 15;

comment on column public.users.annual_leave is '연차 일수(기본 15일)';

-- 적용 확인 (읽기 전용)
select column_name, data_type, column_default, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and table_name = 'users'
   and column_name = 'annual_leave';
