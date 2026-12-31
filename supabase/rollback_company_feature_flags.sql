-- ============================================================
-- rollback_company_feature_flags.sql — 회사별 전용 메뉴 · 기능 스위치 되돌리기
--   (migration_company_feature_flags.sql 의 반대)
--  · 이번에 새로 만든 함수 1개 + 컬럼 1개만 제거. 다른 테이블·기존 컬럼·기존 행은 그대로.
--  · ⚠ companies.feature_flags 에 저장된 회사별 스위치 값은 컬럼과 함께 사라진다.
--      필요하면 먼저 아래 0) SELECT 결과를 복사해 둔다.
--  · 실행 순서(권장): 앱 코드 revert(TabBar·운영자 콘솔)를 먼저 배포한 뒤 이 SQL 을 실행
--      → 코드 revert 만으로도 feature_flags 컬럼이 없는 DB 에서 기본값(전부 ON)으로 동작한다(헬퍼가 안전 폴백).
-- ============================================================

-- 0) 백업(읽기 전용) — 결과를 복사해 둔다
select id, coalesce(company_name, name) as company, feature_flags
  from public.companies
 order by id;

-- 1) 래퍼 RPC 제거
drop function if exists public.lf_admin_update_company_feature_flags(text, jsonb, text);

-- 1-2) super_admin SELECT 정책 제거 (migration 1-2 에서 추가한 것만)
drop policy if exists companies_select_super_admin on public.companies;

-- 2) 컬럼 제거
alter table public.companies drop column if exists feature_flags;

notify pgrst, 'reload schema';

-- 3) 확인 (읽기 전용) — 0행이어야 완전 제거
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'companies' and column_name = 'feature_flags';
select proname from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags';
select count(*) as companies_rows from public.companies;
