-- ─────────────────────────────────────────────────────────────
-- 점검완료가 저장되지 않거나, 저장해도 "미완료"로 다시 보이는 문제 수정
-- Supabase > SQL Editor 에 붙여넣고 RUN (여러 번 실행해도 안전)
--
-- 원인
--   site_inspection_units 에는 두 가지 저장 방식이 섞여 있다.
--     ① elevators 에 등록된 현장 → elevator_id 로 저장
--     ② 승강기 정보가 없는 현장   → elevator_id 없이 unit_no(순번) 로 저장
--   앱이 ②번 행을 읽지도 않고, ②번 upsert 에 필요한 유니크 인덱스도 없어서
--   "저장 실패" 또는 "저장은 되는데 완료로 표시 안 됨" 이 생겼다.
--   (힉스혼·정수빌딩처럼 승강기 정보가 등록되지 않은 현장에서 특히 잘 난다)
-- ─────────────────────────────────────────────────────────────

-- 1) 먼저 두 현장이 어느 상태인지 확인 (결과를 캡처해 두면 좋아요)
select s.id, s.name, s.site_name, s.team,
       (s.lat is null or s.lng is null)                 as no_coord,
       (select count(*) from public.elevators e where e.site_id = s.id) as elevators,
       s.elevator_count
  from public.sites s
 where coalesce(s.name, s.site_name) in ('힉스혼', '정수빌딩')
    or coalesce(s.name, s.site_name) like '%힉스%'
    or coalesce(s.name, s.site_name) like '%정수%'
 order by s.name;

-- 2) 이번 달(예: 2026-11) 점검 기록이 어떻게 들어가 있는지
select site_id,
       count(*)                                             as rows,
       count(elevator_id)                                   as with_elevator_id,
       count(*) filter (where elevator_id is null)          as without_elevator_id,
       count(*) filter (where completed)                    as completed_rows
  from public.site_inspection_units
 where year = extract(year  from current_date)
   and month = extract(month from current_date)
 group by site_id
 order by without_elevator_id desc;

-- 3) 중복 행 정리 (유니크 인덱스를 만들기 전에 필요 · 최신 updated_at 만 남김)
delete from public.site_inspection_units a
 using public.site_inspection_units b
 where a.elevator_id is not null
   and a.elevator_id = b.elevator_id
   and a.year = b.year and a.month = b.month
   and a.ctid < b.ctid;

delete from public.site_inspection_units a
 using public.site_inspection_units b
 where a.elevator_id is null and b.elevator_id is null
   and a.site_id = b.site_id
   and a.year = b.year and a.month = b.month
   and a.unit_no = b.unit_no
   and a.ctid < b.ctid;

-- 4) upsert(onConflict) 에 필요한 유니크 인덱스 2종
create unique index if not exists site_inspection_units_elev_uk
  on public.site_inspection_units (elevator_id, year, month)
  where elevator_id is not null;

create unique index if not exists site_inspection_units_unit_uk
  on public.site_inspection_units (site_id, year, month, unit_no)
  where elevator_id is null;

-- 5) 스키마 캐시 새로고침
notify pgrst, 'reload schema';

-- 6) 확인: 인덱스 2개가 보이면 정상
select indexname from pg_indexes
 where tablename = 'site_inspection_units'
 order by indexname;
