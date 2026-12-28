-- ─────────────────────────────────────────────
-- [되돌리기] supabase/migration_realtime_check.sql
--
--  migration 이 '새로 등록한' 테이블만 supabase_realtime publication 에서 뺍니다.
--  ⚠ migration 실행 전부터 이미 등록되어 있던 테이블은 빼면 안 됩니다.
--     먼저 migration 직전 진단(또는 아래 1번 조회)에서 '누락'이었던 테이블만
--     아래 2번의 해당 줄 주석을 풀어 실행하세요.
--  · 테이블/데이터 자체는 삭제되지 않습니다 (publication 등록만 해제).
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
-- ─────────────────────────────────────────────

-- 1) 현재 등록 상태 확인 (읽기 전용)
select schemaname, tablename
  from pg_publication_tables
 where pubname = 'supabase_realtime'
 order by schemaname, tablename;

-- 2) migration 으로 새로 등록된 테이블만 주석 해제해서 실행
-- alter publication supabase_realtime drop table public.quotes;
-- alter publication supabase_realtime drop table public.material_requests;
-- alter publication supabase_realtime drop table public.leave_requests;
-- alter publication supabase_realtime drop table public.qna;
-- alter publication supabase_realtime drop table public.qna_answers;
-- alter publication supabase_realtime drop table public.fault_reports;

-- (참고) mutation 으로 replica identity full 을 바꿨다면 함께 되돌리기:
-- alter table public.quotes replica identity default;
