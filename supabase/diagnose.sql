-- 저장 실패 원인 확인용 (읽기 전용, 아무것도 바꾸지 않음)
-- Supabase > SQL Editor 에 붙여넣고 RUN

-- 1) 테이블이 있는지
select 'table exists' as check, count(*) as n
  from information_schema.tables
 where table_schema = 'public' and table_name = 'schedule_events';

-- 2) 칸이 다 있는지 (19개가 나와야 정상)
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_name = 'schedule_events'
 order by ordinal_position;

-- 3) RLS 가 켜져 있는지 + 정책이 있는지
select relrowsecurity as rls_on from pg_class where relname = 'schedule_events';
select policyname, cmd, qual, with_check from pg_policies where tablename = 'schedule_events';

-- 4) 지금 로그인한 사람 기준으로 읽기/쓰기가 되는지 흉내만 내보기
select count(*) as visible_rows from public.schedule_events;
