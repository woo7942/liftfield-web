-- ============================================================
-- supabase/migration_company_hidden_teams.sql   (2027-01-02 · 91단계 · jeaxgivmcvfoungwcxau)
-- P1-1 — 홈·근무·휴가 화면의 HIDDEN_TEAMS = ['운영팀'] 하드코딩을 회사별 설정으로 이동
--
--  · companies.hidden_teams text[] not null default '{}'
--      홈(대시보드) 팀 목록과 근무·휴가(연차 현황) 팀 칩·잔여 연차 계산에서 숨길 팀 이름 목록.
--      기본값 '{}' = 숨김 0 → 타사에 '운영팀' 이라는 팀이 있어도 그대로 보인다.
--  · 동성엘리베이터(8ucQiiIY0YOM3Lyuo4zAADImRYo2)만 ['운영팀'] 으로 설정 → 기존 화면과 동일(회귀 0).
--      (동성 '운영팀' = 관리자 계정 양지은 — 예전에도 이 팀만 홈·연차 현황에서 빠져 있었다)
--  · 기존 행·기존 feature_flags 변경 없음(컬럼 1개 추가 + 동성 1행 값 설정) · 여러 번 실행해도 안전(idempotent)
--  · 앱: lib/hiddenTeams.ts · app/dashboard/page.tsx · components/leave/LeaveAdminView.tsx
--  · 되돌리기: supabase/rollback_company_hidden_teams.sql (앱 git revert 와 함께)
-- ============================================================

alter table public.companies
  add column if not exists hidden_teams text[] not null default '{}'::text[];

comment on column public.companies.hidden_teams is
  '홈·근무·휴가 화면에서 숨길 팀 이름 목록(회사별 설정 · 기본 {} = 숨김 0). 읽기는 앱 lib/hiddenTeams.ts, 쓰기는 운영 SQL 만';

-- 동성엘리베이터만 기존 동작 유지 — 예전 HIDDEN_TEAMS = ['운영팀'] 을 회사 설정으로 옮김
update public.companies
   set hidden_teams = array['운영팀']::text[]
 where id = '8ucQiiIY0YOM3Lyuo4zAADImRYo2'
   and hidden_teams = '{}'::text[];

notify pgrst, 'reload schema';
