-- ─────────────────────────────────────────────
-- Supabase Realtime publication 점검 + 누락 테이블 안전 등록
--
--  대상 테이블(앱이 postgres_changes 로 구독하는 곳):
--    quotes · material_requests · leave_requests · qna · qna_answers · fault_reports
--  · 데이터·테이블 삭제·수정 없음 — supabase_realtime publication 등록 상태만 확인/추가
--  · 여러 번 실행해도 안전(idempotent) — 이미 등록된 테이블은 건너뜀
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
--  · 되돌리기: supabase/rollback_realtime_check.sql
-- ─────────────────────────────────────────────

-- 1) 진단(읽기 전용): 지금 supabase_realtime 에 등록된 테이블 전체
select schemaname, tablename
  from pg_publication_tables
 where pubname = 'supabase_realtime'
 order by schemaname, tablename;

-- 2) 진단(읽기 전용): 구독 대상 테이블별 '테이블 존재 여부 / publication 등록 여부'
with wanted(tablename) as (
  values ('quotes'), ('material_requests'), ('leave_requests'),
         ('qna'), ('qna_answers'), ('fault_reports')
)
select w.tablename,
       case when exists (
         select 1
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = w.tablename and c.relkind in ('r', 'p')
       ) then '있음' else '테이블 없음' end as table_status,
       case when exists (
         select 1 from pg_publication_tables p
          where p.pubname = 'supabase_realtime'
            and p.schemaname = 'public'
            and p.tablename = w.tablename
       ) then '등록됨' else '누락' end as publication_status
  from wanted w
 order by w.tablename;

-- 3) 누락된 테이블만 추가 (idempotent · 없는 테이블은 건너뜀)
do $$
declare
  t text;
  tbls text[] := array[
    'quotes', 'material_requests', 'leave_requests',
    'qna', 'qna_answers', 'fault_reports'
  ];
  added text[] := array[]::text[];
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication 이 없습니다 — Supabase Dashboard > Database > Replication 에서 먼저 활성화하세요.';
    return;
  end if;

  foreach t in array tbls loop
    if exists (
      select 1
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = t and c.relkind in ('r', 'p')
    ) and not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
      added := array_append(added, t);
      raise notice 'publication에 추가됨: public.%', t;
    end if;
  end loop;

  if coalesce(array_length(added, 1), 0) = 0 then
    raise notice '추가할 누락 테이블이 없습니다 (모두 등록되어 있거나 테이블이 없음).';
  end if;
end $$;

-- (선택) quotes UPDATE 알림에서 '이전 status'(승인대기 → 다른 값)를 비교하려면
-- old 레코드에 전체 컬럼이 필요합니다. 필요할 때만 주석을 풀어 실행하세요.
--   alter table public.quotes replica identity full;

-- 4) 추가 후 재확인 (읽기 전용)
select tablename
  from pg_publication_tables
 where pubname = 'supabase_realtime'
 order by tablename;
