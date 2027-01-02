-- ============================================================================
-- 101단계 되돌리기 — elevator_national_cache 슬림화 (2027-01-03 · liftfield `jeaxgivmcvfoungwcxau`)
--
-- ⚠ 먼저 읽을 것
--   · 831,963행의 19컬럼 데이터는 지금 그대로 살아 있으므로 복원할 것이 없다.
--   · 아래 SQL 은 "스키마 모양"을 22단계(12-30) 이전과 비슷하게 되돌리는 최선 노력(best effort)이다.
--   · 슬림화로 제거한 7컬럼의 값은 SQL 로 되살릴 수 없다:
--       - id (uuid, gen_random_uuid)  → 새 UUID 가 채워진다
--       - sido · sigungu              → 값을 다시 채워야 한다(address1 접두와 97.5% 일치하지만 100% 파생 불가)
--       - build_mgt_no                → 값 없음(NULL)
--       - synced_at                   → now() 기본값(원래 동기화 시각은 소실)
--       - road_name · main_no         → 원래도 전 행 NULL 이었음
--   · 제거 컬럼의 실제 값이 필요해지면 공공데이터(승강기 검사정보 API)에서 재적재하거나
--     외부 적재 스크립트로 다시 채워야 한다. (제거 전 통계는 work/ui-audit/db-slim-101/·rollback-log 101단계에 보존)
--   · 모두 한 배치(암묵 트랜잭션)로 실행된다. 실패 시 전체 롤백.
-- ============================================================================

set statement_timeout = '15min';

-- 1) 현재 PK(elevator_no) 해제
alter table public.elevator_national_cache drop constraint elevator_national_cache_pkey;

-- 2) 제거했던 7컬럼 재생성 (값은 기본값/NULL — 위 경고 참조)
alter table public.elevator_national_cache add column id uuid not null default gen_random_uuid();
alter table public.elevator_national_cache add column sido text;
alter table public.elevator_national_cache add column sigungu text;
alter table public.elevator_national_cache add column build_mgt_no text;
alter table public.elevator_national_cache add column road_name text;
alter table public.elevator_national_cache add column main_no text;
alter table public.elevator_national_cache add column synced_at timestamptz not null default now();

-- 3) 옛 제약·인덱스 모양으로 복원 (101단계 전: PK(id) + UNIQUE(elevator_no) + btree building·address1)
--    ※ btree building/address1 은 실제로는 미사용이라 22단계에서 DROP 했던 인덱스다 — 필요 없으면 생략 가능.
alter table public.elevator_national_cache add constraint elevator_national_cache_pkey primary key (id);
alter table public.elevator_national_cache add constraint elevator_national_cache_elevator_no_key unique (elevator_no);
create index elevator_national_cache_building_idx on public.elevator_national_cache using btree (building);
create index elevator_national_cache_address_idx on public.elevator_national_cache using btree (address1);

-- 4) (선택) 정책·권한은 슬림화 때 그대로 재현해 두었으므로 되돌릴 것이 없다.
--    RLS on · 3정책 · anon/authenticated/service_role = arwdDxtm 유지.
--    ANALYZE 후 확인:
analyze public.elevator_national_cache;
-- select count(*) from public.elevator_national_cache;  -- 831,963 유지 기대
