-- ============================================================
-- supabase/rollback_company_hidden_teams.sql   (2027-01-02 · 91단계 되돌리기)
-- 91단계 P1-1(migration_company_hidden_teams.sql) 이전 상태로 복원.
--   · 순서: 앱 코드를 먼저 되돌린다(git revert) → 이 SQL 실행(hidden_teams 컬럼을 읽는 코드가 없어진 뒤 drop)
--   · 되돌리면 동성 '운영팀' 숨김 설정이 사라지고(컬럼 삭제), 예전처럼 앱 하드코딩이 없어진 상태에서는 아무 팀도 숨기지 않는다.
-- ============================================================

update public.companies
   set hidden_teams = '{}'::text[]
 where id = '8ucQiiIY0YOM3Lyuo4zAADImRYo2';

alter table public.companies drop column if exists hidden_teams;

notify pgrst, 'reload schema';
