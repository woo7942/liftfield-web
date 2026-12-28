-- ─────────────────────────────────────────────
-- DB 용량 진단 (Supabase Free 500MB 초과 원인 파악)
--
--  · 100% 읽기 전용 — 어떤 테이블/데이터도 삭제·수정하지 않습니다.
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
--  · 되돌리기: supabase/rollback_diag_db_size.sql (변경 없음)
-- ─────────────────────────────────────────────

-- 1) DB 전체 용량 vs 무료 한도 500MB
select current_database() as database_name,
       pg_size_pretty(pg_database_size(current_database())) as total_size,
       round(pg_database_size(current_database()) / 1024.0 / 1024.0, 1) as total_mb,
       round(pg_database_size(current_database()) / 1024.0 / 1024.0 / 500.0 * 100.0, 1) as pct_of_500mb;

-- 2) 상위 15개 테이블 — 총 용량(인덱스·TOAST 포함), 본체/인덱스/TOAST 크기, 추정 행 수
--    (pg_stat_user_tables.n_live_tup 은 통계 기반 추정치 — ANALYZE 후 더 정확)
select c.relname as table_name,
       pg_size_pretty(pg_total_relation_size(c.oid)) as total_size,
       round(pg_total_relation_size(c.oid) / 1024.0 / 1024.0, 2) as total_mb,
       pg_size_pretty(pg_relation_size(c.oid)) as heap_size,
       pg_size_pretty(pg_indexes_size(c.oid)) as index_size,
       case when c.reltoastrelid <> 0
            then pg_size_pretty(pg_total_relation_size(c.reltoastrelid))
            else '-' end as toast_size,
       coalesce(s.n_live_tup, 0) as est_rows
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_stat_user_tables s on s.relid = c.oid
 where n.nspname = 'public'
   and c.relkind in ('r', 'p')
 order by pg_total_relation_size(c.oid) desc
 limit 15;

-- 3) (참고) 정확한 행 수가 필요할 때 — 위 1~15위 테이블 이름을 넣어 하나씩 실행 (읽기 전용)
-- select count(*) as exact_rows from public.elevator_national_cache;
-- select count(*) as exact_rows from public.safety_inspections;
-- select count(*) as exact_rows from public.fault_reports;
