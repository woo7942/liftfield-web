-- ============================================================================
-- 101단계 · 💾 DB 무료 한도 회복 — elevator_national_cache 무손실 슬림화
-- 적용: 2027-01-03 (Supabase SQL Editor · liftfield `jeaxgivmcvfoungwcxau` · PostgreSQL 17.6)
-- 결과: DB 580,275,347B(553.39MiB) → 394,701,971B(376.42MiB) · 831,963행 100% 보존
--
-- ⚠ 이 파일은 실제로 실행한 SQL 의 기록(이력 보존용)입니다. 이미 적용된 상태에서
--   그대로 다시 실행하면 실패합니다(중복 생성). 되돌리기는 `rollback_db_slim_101.sql` 참고.
--
-- 원칙: 행 데이터 삭제 0(전국 83만 행 100% 보존) · 앱이 읽는 19컬럼·검색 성능 회귀 0
-- ============================================================================

-- ────────────────────────────────────────────────────────────────────────────
-- Step A. 미사용 PK 인덱스 제거 — elevator_national_cache_pkey (id uuid, 32.6MB)
--   · 코드 참조 0 (id 컬럼을 읽는 쿼리 없음 · 앱 쿼리는 elevator_no/주소/건물만)
--   · pg_stat_user_indexes.idx_scan = 4 (스테이지 22/101 진단 쿼리 자신뿐)
--   · 실제 실행: work/ui-audit/db-slim-101/step_a_drop_pkey.sql (DO 가드 idx_scan<=20)
-- ────────────────────────────────────────────────────────────────────────────
alter table public.elevator_national_cache drop constraint elevator_national_cache_pkey;

-- ────────────────────────────────────────────────────────────────────────────
-- Step B-1. 앱이 실제로 쓰는 19컬럼만 남긴 경량 테이블 생성
--   사용처(전수 grep, work/ui-audit/repo):
--     app/team-sites/page.tsx:187  CACHE_SELECT_COLS 19컬럼 (주소·건물 trgm 검색 + 번호 조회)
--     app/inspect/page.tsx:497,589  elevator_no, exam_date, install_date, status
--     app/api/unit-history/route.ts:103  16컬럼(위 19의 부분집합)
--     lib/opinion-install-date.ts:134,157  elevator_no, building, address1, install_date
--   제거 컬럼 7개(모두 코드/함수/뷰 미참조):
--     id(uuid, PK) · sido(text) · sigungu(text) · build_mgt_no(text) ·
--     road_name(text, 전 행 NULL) · main_no(text, 전 행 NULL) · synced_at(timestamptz)
-- ────────────────────────────────────────────────────────────────────────────
create table public.elevator_national_cache_v2 (
  elevator_no text not null,
  dong text,
  hogi_no text,
  building text,
  installation_place text,
  type text,
  elvtr_model text,
  manufacturer_name text,
  mnt_cpny_nm text,
  subcntr_cpny text,
  live_load text,
  rated_speed text,
  shuttle_section text,
  status text,
  last_result_nm text,
  exam_date text,
  install_date text,
  address1 text,
  address2 text
);

-- Step B-2. 831,963행 복사 (ns: 2027-01-03 03:4x KST · 약 90초)
set statement_timeout = '15min';
insert into public.elevator_national_cache_v2
  (elevator_no, dong, hogi_no, building, installation_place, type, elvtr_model, manufacturer_name,
   mnt_cpny_nm, subcntr_cpny, live_load, rated_speed, shuttle_section, status, last_result_nm,
   exam_date, install_date, address1, address2)
select
   elevator_no, dong, hogi_no, building, installation_place, type, elvtr_model, manufacturer_name,
   mnt_cpny_nm, subcntr_cpny, live_load, rated_speed, shuttle_section, status, last_result_nm,
   exam_date, install_date, address1, address2
from public.elevator_national_cache;

-- Step B-3. 복사 무결성 검증 (실행 결과 전부 일치 — step_b3_verify.sql / step_b3c_hashsum.sql)
--   · count(*) 양쪽 831,963
--   · 19컬럼별 octet_length 합 208,163,305 양쪽 동일 (bytes_diff = {})
--   · 행별 hashtextextended(concat_ws(US, 19컬럼)) 합 동일 = 6865557261042627483293
--   · 샘플 5키 md5 동일 (3cba7c9635f4885e49fd5c78710d177b) · min/max elevator_no 동일 (0000001/9999999)
--   (참고: EXCEPT ALL 전수 비교는 임시 정렬 파일이 디스크 한도에 걸려 ENOSPC 로 실패 → 위 4종으로 대체 검증)

-- Step B-4. 새 테이블에 기존과 동일한 보안·정책·권한 적용 (step_b4_prep.sql)
alter table public.elevator_national_cache_v2 enable row level security;
grant all on table public.elevator_national_cache_v2 to anon, authenticated, service_role;
create policy "authenticated users can read elevator cache" on public.elevator_national_cache_v2
  as permissive for select to authenticated using (true);
create policy "lf_imp_block_delete" on public.elevator_national_cache_v2
  as restrictive for delete to authenticated using ((not lf_impersonation_is_readonly()));
create policy "lf_imp_block_writes" on public.elevator_national_cache_v2
  as restrictive for all to authenticated using (true) with check ((not lf_impersonation_is_readonly()));

-- Step B-5. 원자적 교체 (한 배치 = 암묵 트랜잭션 · step_b5_swap.sql)
--   디스크가 꽉 찬 상태(복사 직후 765.88MiB)여서 인덱스는 교체 후에 만든다.
drop table public.elevator_national_cache;
alter table public.elevator_national_cache_v2 rename to elevator_national_cache;

-- Step B-6. 필수 인덱스 4개 재생성 (교체 후 — DB 255MiB → 376MiB)
--   · elevator_no PK(text) — 기존 UNIQUE(elevator_no) + PK(id) 2개를 PK 1개로 통합
--   · trgm 3개는 team-sites 주소·건물명 ilike OR 검색이 실제로 타는 인덱스(전부 유지)
set statement_timeout = '15min';
alter table public.elevator_national_cache add constraint elevator_national_cache_pkey primary key (elevator_no);
create index idx_elevator_cache_address1_trgm on public.elevator_national_cache using gin (address1 gin_trgm_ops);
create index idx_elevator_cache_address2_trgm on public.elevator_national_cache using gin (address2 gin_trgm_ops);
create index idx_elevator_cache_building_trgm on public.elevator_national_cache using gin (building gin_trgm_ops);
analyze public.elevator_national_cache;

-- ────────────────────────────────────────────────────────────────────────────
-- Step C. 최종 상태 (final_snapshot.sql 실측 · 2027-01-03 04:0x KST)
--   pg_database_size 394,701,971B (376.42MiB / 394.7MB) · 사용량 페이지 0.41/0.5GB (82%)
--   elevator_national_cache: heap 255,311,872B + idx 105,529,344B = 360,939,520B (344.22MiB)
--   인덱스: pkey 18,718,720B · address1_trgm 37,830,656B · address2_trgm 13,115,392B · building_trgm 35,864,576B
--   rls=true · 정책 3개(동일) · acl = {postgres,anon,authenticated,service_role}=arwdDxtm
-- ────────────────────────────────────────────────────────────────────────────
