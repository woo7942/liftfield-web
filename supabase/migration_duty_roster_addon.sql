-- ============================================================
-- supabase/migration_duty_roster_addon.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 근무표 · 숙직표 애드온 (초심플 고장 자동 배정판 · 회사별 전용 메뉴 · 기본 OFF)
--
--  · 신규 테이블 4개:
--      public.duty_roster_entries   — 근무표 1칸 (회사·날짜·근무자·구분[duty 당직 / night 숙직 / day 주간 / off 휴무]·비고·timestamps)
--                                     하루·구분 1명(unique company+date+shift) · 하루·한 사람 1근무(unique company+date+user)
--      public.duty_swap_requests    — 교대 요청 (유형[swap 맞교대 / cover 대타]·요청자·상대·대상 날짜/구분·상대 날짜/구분·
--                                     사유·상태[pending_peer / pending_admin / approved / rejected / canceled]·거절 주체·처리자/시각)
--      public.duty_roster_settings  — 회사당 1행 (PK company_id) · 교대 반영 방식[auto / admin] ·
--                                     fault_auto_assign boolean default true · work_start_time '08:30' · work_end_time '17:30'
--      public.duty_roster_logs      — 간단한 변경 이력 (요청·수락·반영·거절·설정·자동순번)
--  · 애드온 ON 판별: public.lf_duty_roster_enabled(company_id) — companies.feature_flags.addons.dutyRoster = JSON true 일 때만
--      → RLS 모든 정책이 이 함수를 요구: OFF 회사는 DB 에서도 조회·쓰기 차단
--  · RLS (4개 테이블 모두 ENABLE · anon 전권 회수 · 대리접속 read_only RESTRICTIVE 2개씩)
--      - entries      : 회사 소속 조회 / 회사 admin 만 등록·수정·삭제 (자동 순번·직접 수정)
--      - swap_requests: 회사 소속 조회 / 팀원 본인 요청 INSERT / 팀원 본인 수락·거절(pending_peer → pending_admin·rejected) ·
--                       요청자 취소 · admin 승인·반려 (전이 가드 트리거 lf_duty_swap_guard)
--      - settings     : 회사 소속 조회 / 회사 admin 만 변경
--      - logs         : 회사 소속 조회·등록 (수정·삭제 불가)
--  · RPC public.lf_resolve_duty_swap(p_request_id uuid, p_action text) — SECURITY DEFINER
--      · accept(상대 수락 — auto 면 즉시 반영) · reject(상대 거절) · cancel(요청자 취소) · approve(관리자 승인 → 반영) · deny(관리자 반려)
--      · 반영 시 두 날짜(맞교대) 또는 한 날짜(대타)의 duty_roster_entries 를 한 트랜잭션 안에서 원자적으로 교체
--        (기존 행 삭제 → 바뀐 사람으로 INSERT · 하루·구분/하루·사람 unique 충돌 시 예외 → 전부 롤백)
--  · RPC public.lf_resolve_fault_recipients(p_company_id text, p_at timestamptz) — SECURITY DEFINER
--      · dutyRoster ON + fault_auto_assign ON 일 때만
--      · KST 기준 평일 work_start_time~work_end_time(기본 08:30~17:30) 외(야간) · 주말 · 한국 법정공휴일 → 그날 당직·숙직자 반환
--      · 평일 근무시간 안 · OFF 회사 · 규칙 OFF → 0행 (기존 /fault 팀 알림 로직 영향 0)
--  · lf_admin_update_company_feature_flags RPC 교체 — addons.attendance · expense · tbm · dutyRoster 4개 키별 독립 보존
--  · 기존 테이블·기존 행 변경 0 · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_duty_roster_addon.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블 — 근무표 1칸 (duty_roster_entries)
-- ─────────────────────────────────────────────
create table if not exists public.duty_roster_entries (
  id          uuid primary key default gen_random_uuid(),
  company_id  text not null,
  work_date   date not null,
  user_id     text not null,
  user_name   text not null default '',
  team        text not null default '',
  shift       text not null,
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint duty_roster_entries_shift_chk check (shift in ('duty', 'night', 'day', 'off')),
  constraint duty_roster_entries_name_len check (char_length(btrim(user_name)) <= 60),
  constraint duty_roster_entries_team_len check (char_length(team) <= 40),
  constraint duty_roster_entries_note_len check (note is null or char_length(note) <= 200),
  -- 하루·구분에는 한 사람만 (당직 1 · 숙직 1)
  constraint duty_roster_entries_day_shift_uniq unique (company_id, work_date, shift),
  -- 하루에 한 사람은 한 근무만 (당직과 숙직을 같은 날 겹쳐 배정할 수 없다)
  constraint duty_roster_entries_day_user_uniq unique (company_id, work_date, user_id)
);

comment on table public.duty_roster_entries is
  '근무표·숙직표 애드온(기본 OFF · companies.feature_flags.addons.dutyRoster) — 근무표 1칸(날짜·사람·구분). 구분: duty(당직)·night(숙직)·day(주간)·off(휴무). 하루·구분 unique · 하루·사람 unique. RLS: 회사 소속 조회 / 회사 admin 등록·수정·삭제 (애드온 ON 회사만) · 교대 반영은 RPC lf_resolve_duty_swap 이 원자적으로 교체';

create index if not exists duty_roster_entries_company_date_idx
  on public.duty_roster_entries (company_id, work_date);
create index if not exists duty_roster_entries_company_user_date_idx
  on public.duty_roster_entries (company_id, user_id, work_date);
create index if not exists duty_roster_entries_company_shift_idx
  on public.duty_roster_entries (company_id, shift, work_date);

-- ─────────────────────────────────────────────
-- 2) 테이블 — 교대 요청 (duty_swap_requests)
-- ─────────────────────────────────────────────
create table if not exists public.duty_swap_requests (
  id              uuid primary key default gen_random_uuid(),
  company_id      text not null,
  kind            text not null,
  requester_id    text not null,
  requester_name  text not null default '',
  target_id       text not null,
  target_name     text not null default '',
  work_date       date not null,
  shift           text not null,
  swap_date       date,
  swap_shift      text,
  reason          text not null default '',
  status          text not null default 'pending_peer',
  reject_side     text,
  resolved_by     text,
  resolved_name   text,
  resolved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint duty_swap_requests_kind_chk check (kind in ('swap', 'cover')),
  constraint duty_swap_requests_shift_chk check (shift in ('duty', 'night')),
  constraint duty_swap_requests_swap_shift_chk check (swap_shift is null or swap_shift in ('duty', 'night')),
  constraint duty_swap_requests_status_chk check (status in ('pending_peer', 'pending_admin', 'approved', 'rejected', 'canceled')),
  constraint duty_swap_requests_reject_chk check (reject_side is null or reject_side in ('peer', 'admin')),
  constraint duty_swap_requests_reason_len check (char_length(reason) <= 60),
  constraint duty_swap_requests_name_len check (char_length(requester_name) <= 60 and char_length(target_name) <= 60),
  constraint duty_swap_requests_self_chk check (requester_id <> target_id),
  -- 맞교대 = 상대 날짜·구분 필수(내 날짜와 다름) · 대타 = 상대 날짜 없음
  constraint duty_swap_requests_shape_chk check (
    (kind = 'cover' and swap_date is null and swap_shift is null)
    or (kind = 'swap' and swap_date is not null and swap_shift is not null and swap_date <> work_date)
  ),
  -- 거절 주체는 rejected 일 때만
  constraint duty_swap_requests_reject_side_chk check (
    (status = 'rejected' and reject_side is not null)
    or (status <> 'rejected' and reject_side is null)
  )
);

comment on table public.duty_swap_requests is
  '근무표·숙직표 애드온 — 교대 요청(맞교대 swap / 대타 cover). 상태: pending_peer(상대 수락 대기)·pending_admin(관리자 승인 대기)·approved(반영 완료)·rejected(상대 거절 reject_side=peer / 관리자 반려 reject_side=admin)·canceled(취소). 반영은 RPC lf_resolve_duty_swap 이 원자적으로 처리';

create index if not exists duty_swap_requests_company_created_idx
  on public.duty_swap_requests (company_id, created_at desc);
create index if not exists duty_swap_requests_company_status_idx
  on public.duty_swap_requests (company_id, status);
create index if not exists duty_swap_requests_target_idx
  on public.duty_swap_requests (target_id, status);

-- ─────────────────────────────────────────────
-- 3) 테이블 — 회사 설정 (duty_roster_settings · 회사당 1행)
-- ─────────────────────────────────────────────
create table if not exists public.duty_roster_settings (
  company_id         text primary key,
  swap_mode          text not null default 'admin',
  fault_auto_assign  boolean not null default true,
  work_start_time    text not null default '08:30',
  work_end_time      text not null default '17:30',
  updated_by         text,
  updated_at         timestamptz not null default now(),
  constraint duty_roster_settings_mode_chk check (swap_mode in ('auto', 'admin')),
  constraint duty_roster_settings_start_chk check (work_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  constraint duty_roster_settings_end_chk check (work_end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);

comment on table public.duty_roster_settings is
  '근무표·숙직표 애드온 — 회사별 설정 1행. 교대 반영 방식(swap_mode auto=상대 수락 즉시 자동 반영 / admin=관리자 승인 후 반영) · 고장 자동 배정(fault_auto_assign 기본 true) · 평일 근무시간(work_start_time 08:30 ~ work_end_time 17:30). 행이 없으면 기본값으로 동작';

-- ─────────────────────────────────────────────
-- 4) 테이블 — 변경 이력 (duty_roster_logs)
-- ─────────────────────────────────────────────
create table if not exists public.duty_roster_logs (
  id          bigint generated always as identity primary key,
  company_id  text not null,
  actor_id    text,
  actor_name  text not null default '',
  kind        text not null default 'info',
  text        text not null,
  created_at  timestamptz not null default now(),
  constraint duty_roster_logs_kind_chk check (kind in ('request', 'accept', 'apply', 'reject', 'setting', 'auto', 'info')),
  constraint duty_roster_logs_text_len check (char_length(btrim(text)) between 1 and 400)
);

comment on table public.duty_roster_logs is
  '근무표·숙직표 애드온 — 간단한 변경 이력(요청·수락·반영·거절·설정·자동순번). 회사 소속 조회·등록, 수정·삭제 없음';

create index if not exists duty_roster_logs_company_created_idx
  on public.duty_roster_logs (company_id, created_at desc);

-- ─────────────────────────────────────────────
-- 5) 애드온 ON 판별 헬퍼 — RLS 정책에서 companies.feature_flags 를 안전하게 읽는다(SECURITY DEFINER)
--    · false 기본값 · addons.dutyRoster 가 JSON true 일 때만 true
-- ─────────────────────────────────────────────
create or replace function public.lf_duty_roster_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select (c.feature_flags -> 'addons' ->> 'dutyRoster') = 'true'
       from public.companies c where c.id = p_company_id),
    false
  );
$fn$;
revoke all on function public.lf_duty_roster_enabled(text) from public, anon;
grant execute on function public.lf_duty_roster_enabled(text) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 6) updated_at 자동 갱신 · 교대 전이 가드 트리거
-- ─────────────────────────────────────────────
create or replace function public.lf_duty_roster_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function public.lf_duty_roster_touch_updated_at() from public, anon;

drop trigger if exists trg_duty_roster_entries_touch on public.duty_roster_entries;
create trigger trg_duty_roster_entries_touch
  before update on public.duty_roster_entries
  for each row execute function public.lf_duty_roster_touch_updated_at();

drop trigger if exists trg_duty_swap_requests_touch on public.duty_swap_requests;
create trigger trg_duty_swap_requests_touch
  before update on public.duty_swap_requests
  for each row execute function public.lf_duty_roster_touch_updated_at();

-- 교대 요청 상태 전이 가드 — 직접 UPDATE 로 승인(approved)을 위조하지 못하게 한다.
--   · 반영(approved)은 RPC lf_resolve_duty_swap 만 (RPC 가 트랜잭션 안에서 lf.duty_swap_rpc='1' 을 세팅)
--   · pending_peer  → 상대(target): pending_admin(수락) · rejected(reject_side=peer)
--                     요청자(requester): canceled
--                     관리자: pending_admin · rejected(reject_side=admin) · canceled
--   · pending_admin → 관리자: rejected(reject_side=admin) · canceled / RPC 승인
--                     요청자: canceled
--   · 종결 상태(approved·rejected·canceled)는 바꿀 수 없다
create or replace function public.lf_duty_swap_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid   text := auth.uid()::text;
  v_admin boolean := false;
  v_rpc   boolean := coalesce(current_setting('lf.duty_swap_rpc', true) = '1', false);
begin
  if new.company_id is distinct from old.company_id
     or new.requester_id is distinct from old.requester_id
     or new.target_id is distinct from old.target_id
     or new.work_date is distinct from old.work_date
     or new.shift is distinct from old.shift
     or new.swap_date is distinct from old.swap_date
     or new.swap_shift is distinct from old.swap_shift
     or new.kind is distinct from old.kind then
    raise exception 'duty_swap_immutable: 교대 요청서의 내용은 바꿀 수 없어요.' using errcode = '42501';
  end if;

  if old.status in ('approved', 'rejected', 'canceled') then
    raise exception 'duty_swap_closed: 이미 끝난 교대 요청은 바꿀 수 없어요.' using errcode = '42501';
  end if;

  if new.status = old.status then
    return new;
  end if;

  -- 승인(반영)은 RPC 만
  if new.status = 'approved' then
    if not v_rpc then
      raise exception 'duty_swap_approve_rpc_only: 반영은 수락·승인 처리로만 할 수 있어요.' using errcode = '42501';
    end if;
    return new;
  end if;

  if v_rpc then
    return new;
  end if;

  select coalesce(u.role = 'admin' or u.super_admin = true, false)
    into v_admin from public.users u where u.id::text = v_uid;
  v_admin := coalesce(v_admin, false) or public.lf_is_super_admin();

  if old.status = 'pending_peer' then
    if new.status = 'pending_admin' and (v_uid = old.target_id or v_admin) then
      return new;
    end if;
    if new.status = 'rejected' and new.reject_side = 'peer' and v_uid = old.target_id then
      return new;
    end if;
    if new.status = 'rejected' and new.reject_side = 'admin' and v_admin then
      return new;
    end if;
    if new.status = 'canceled' and (v_uid = old.requester_id or v_admin) then
      return new;
    end if;
  elsif old.status = 'pending_admin' then
    if new.status = 'rejected' and new.reject_side = 'admin' and v_admin then
      return new;
    end if;
    if new.status = 'canceled' and (v_uid = old.requester_id or v_admin) then
      return new;
    end if;
  end if;

  raise exception 'duty_swap_transition: 이 교대 요청은 지금 바꿀 수 없어요.' using errcode = '42501';
end;
$fn$;
revoke all on function public.lf_duty_swap_guard() from public, anon;

drop trigger if exists trg_duty_swap_guard on public.duty_swap_requests;
create trigger trg_duty_swap_guard
  before update on public.duty_swap_requests
  for each row execute function public.lf_duty_swap_guard();

-- ─────────────────────────────────────────────
-- 7) RLS — duty_roster_entries
-- ─────────────────────────────────────────────
alter table public.duty_roster_entries enable row level security;

drop policy if exists duty_roster_entries_select_company on public.duty_roster_entries;
drop policy if exists duty_roster_entries_insert_admin   on public.duty_roster_entries;
drop policy if exists duty_roster_entries_update_admin   on public.duty_roster_entries;
drop policy if exists duty_roster_entries_delete_admin   on public.duty_roster_entries;
drop policy if exists lf_imp_block_writes                on public.duty_roster_entries;
drop policy if exists lf_imp_block_delete                on public.duty_roster_entries;

create policy duty_roster_entries_select_company on public.duty_roster_entries
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id))
  );

create policy duty_roster_entries_insert_admin on public.duty_roster_entries
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  );

create policy duty_roster_entries_update_admin on public.duty_roster_entries
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  )
  with check (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  );

create policy duty_roster_entries_delete_admin on public.duty_roster_entries
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  );

create policy lf_imp_block_writes on public.duty_roster_entries
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.duty_roster_entries
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 8) RLS — duty_swap_requests
-- ─────────────────────────────────────────────
alter table public.duty_swap_requests enable row level security;

drop policy if exists duty_swap_requests_select_company on public.duty_swap_requests;
drop policy if exists duty_swap_requests_insert_own     on public.duty_swap_requests;
drop policy if exists duty_swap_requests_update_own     on public.duty_swap_requests;
drop policy if exists lf_imp_block_writes               on public.duty_swap_requests;
drop policy if exists lf_imp_block_delete               on public.duty_swap_requests;

-- 조회: 회사 소속 팀원·관리자 (같은 회사 · 애드온 ON) · super_admin
create policy duty_swap_requests_select_company on public.duty_swap_requests
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id))
  );

-- 요청: 요청자 본인 · 새 요청(pending_peer)으로만 · 같은 회사 · 애드온 ON
create policy duty_swap_requests_insert_own on public.duty_swap_requests
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_duty_roster_enabled(company_id)
      and requester_id = auth.uid()::text
      and status = 'pending_peer'
      and reject_side is null
    )
  );

-- 수정: 당사자(요청자·상대) 또는 회사 admin · 애드온 ON — 전이 규칙은 트리거 lf_duty_swap_guard 가 강제
create policy duty_swap_requests_update_own on public.duty_swap_requests
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_duty_roster_enabled(company_id)
      and (requester_id = auth.uid()::text or target_id = auth.uid()::text or public.is_company_admin())
    )
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_duty_roster_enabled(company_id)
      and (requester_id = auth.uid()::text or target_id = auth.uid()::text or public.is_company_admin())
    )
  );

create policy lf_imp_block_writes on public.duty_swap_requests
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.duty_swap_requests
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 9) RLS — duty_roster_settings
-- ─────────────────────────────────────────────
alter table public.duty_roster_settings enable row level security;

drop policy if exists duty_roster_settings_select_company on public.duty_roster_settings;
drop policy if exists duty_roster_settings_insert_admin   on public.duty_roster_settings;
drop policy if exists duty_roster_settings_update_admin   on public.duty_roster_settings;
drop policy if exists lf_imp_block_writes                 on public.duty_roster_settings;
drop policy if exists lf_imp_block_delete                 on public.duty_roster_settings;

create policy duty_roster_settings_select_company on public.duty_roster_settings
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id))
  );

create policy duty_roster_settings_insert_admin on public.duty_roster_settings
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  );

create policy duty_roster_settings_update_admin on public.duty_roster_settings
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  )
  with check (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id) and public.is_company_admin())
  );

create policy lf_imp_block_writes on public.duty_roster_settings
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.duty_roster_settings
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 10) RLS — duty_roster_logs
-- ─────────────────────────────────────────────
alter table public.duty_roster_logs enable row level security;

drop policy if exists duty_roster_logs_select_company on public.duty_roster_logs;
drop policy if exists duty_roster_logs_insert_company on public.duty_roster_logs;
drop policy if exists lf_imp_block_writes              on public.duty_roster_logs;
drop policy if exists lf_imp_block_delete              on public.duty_roster_logs;

create policy duty_roster_logs_select_company on public.duty_roster_logs
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id))
  );

create policy duty_roster_logs_insert_company on public.duty_roster_logs
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and public.lf_duty_roster_enabled(company_id))
  );

create policy lf_imp_block_writes on public.duty_roster_logs
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.duty_roster_logs
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 11) 권한 — anon 전권 차단 · authenticated 는 RLS 범위 안에서만
-- ─────────────────────────────────────────────
revoke all on table public.duty_roster_entries from public, anon, authenticated;
grant select, insert, update, delete on table public.duty_roster_entries to authenticated;
grant all on table public.duty_roster_entries to service_role;

revoke all on table public.duty_swap_requests from public, anon, authenticated;
grant select, insert, update on table public.duty_swap_requests to authenticated;
grant all on table public.duty_swap_requests to service_role;

revoke all on table public.duty_roster_settings from public, anon, authenticated;
grant select, insert, update on table public.duty_roster_settings to authenticated;
grant all on table public.duty_roster_settings to service_role;

revoke all on table public.duty_roster_logs from public, anon, authenticated;
grant select, insert on table public.duty_roster_logs to authenticated;
grant all on table public.duty_roster_logs to service_role;

-- ─────────────────────────────────────────────
-- 12) RPC lf_resolve_duty_swap — 교대 수락·거절·취소·승인·반려 + 원자적 근무표 교체
--     p_action: accept | reject | cancel | approve | deny
--     · accept  : 상대(target)만 · pending_peer → (설정 swap_mode=auto 면 즉시 반영 approved) / admin 이면 pending_admin
--     · reject  : 상대만 · pending_peer → rejected (reject_side = peer)
--     · cancel  : 요청자 · pending_peer/pending_admin → canceled
--     · approve : 회사 admin 만 · pending_admin → 반영(approved) + 근무표 교체
--     · deny    : 회사 admin 만 · pending_admin → rejected (reject_side = admin)
--     반환: jsonb { ok, status, auto, request }
-- ─────────────────────────────────────────────
create or replace function public.lf_resolve_duty_swap(p_request_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid        text := auth.uid()::text;
  v_admin      boolean := false;
  v_actor_name text := '';
  v_r          public.duty_swap_requests%rowtype;
  v_mode       text := 'admin';
  v_auto       boolean := false;
  v_status     text := '';
  v_side       text := null;
  v_e_a        public.duty_roster_entries%rowtype;
  v_e_b        public.duty_roster_entries%rowtype;
  v_lv         text := null;
  v_summary    text := '';
  v_json       jsonb;
  v_t_name     text := '';
  v_t_team     text := '';
begin
  if p_action is null or p_action not in ('accept', 'reject', 'cancel', 'approve', 'deny') then
    raise exception 'invalid_action: 알 수 없는 교대 처리예요.' using errcode = '22023';
  end if;

  select * into v_r from public.duty_swap_requests where id = p_request_id for update;
  if not found then
    raise exception 'request_not_found: 교대 요청을 찾을 수 없어요.' using errcode = 'P0002';
  end if;

  if not public.lf_duty_roster_enabled(v_r.company_id) and not public.lf_is_super_admin() then
    raise exception 'addon_off: 근무표 애드온이 꺼져 있어 처리할 수 없어요.' using errcode = '42501';
  end if;

  select coalesce(u.role = 'admin' or u.super_admin = true, false), coalesce(u.name, '')
    into v_admin, v_actor_name from public.users u where u.id::text = v_uid;
  v_admin := coalesce(v_admin, false) or public.lf_is_super_admin();

  -- 같은 회사 사람만
  if not public.lf_is_super_admin() and public.my_company_id() is distinct from v_r.company_id then
    raise exception 'wrong_company: 다른 회사의 교대 요청이에요.' using errcode = '42501';
  end if;

  v_summary := coalesce(nullif(v_r.requester_name, ''), '요청자') || ' → ' || coalesce(nullif(v_r.target_name, ''), '상대')
    || ' · ' || case when v_r.kind = 'swap' then '맞교대 ' else '대타 ' end || to_char(v_r.work_date, 'MM/DD')
    || case when v_r.shift = 'night' then ' 숙직' else ' 당직' end;

  -- ── 상대 수락 / 상대 거절 / 취소 / 승인 / 반려 ──
  if p_action = 'accept' then
    if v_uid is distinct from v_r.target_id then
      raise exception 'not_target: 받은 사람만 수락할 수 있어요.' using errcode = '42501';
    end if;
    if v_r.status <> 'pending_peer' then
      raise exception 'bad_status: 이미 처리된 요청이에요.' using errcode = '22023';
    end if;
    select coalesce(s.swap_mode, 'admin') into v_mode from public.duty_roster_settings s where s.company_id = v_r.company_id;
    v_mode := coalesce(v_mode, 'admin');
    if v_mode = 'auto' then
      v_auto := true;
    else
      v_status := 'pending_admin';
    end if;
  elsif p_action = 'reject' then
    if v_uid is distinct from v_r.target_id then
      raise exception 'not_target: 받은 사람만 거절할 수 있어요.' using errcode = '42501';
    end if;
    if v_r.status <> 'pending_peer' then
      raise exception 'bad_status: 이미 처리된 요청이에요.' using errcode = '22023';
    end if;
    v_status := 'rejected'; v_side := 'peer';
  elsif p_action = 'cancel' then
    if v_uid is distinct from v_r.requester_id and not v_admin then
      raise exception 'not_requester: 요청한 사람만 취소할 수 있어요.' using errcode = '42501';
    end if;
    if v_r.status not in ('pending_peer', 'pending_admin') then
      raise exception 'bad_status: 이미 처리된 요청이에요.' using errcode = '22023';
    end if;
    v_status := 'canceled';
  elsif p_action = 'approve' then
    if not v_admin then
      raise exception 'not_admin: 관리자만 승인할 수 있어요.' using errcode = '42501';
    end if;
    if v_r.status <> 'pending_admin' then
      raise exception 'bad_status: 상대 수락을 기다리는 요청이 아니에요.' using errcode = '22023';
    end if;
    v_status := 'approved';
  elsif p_action = 'deny' then
    if not v_admin then
      raise exception 'not_admin: 관리자만 반려할 수 있어요.' using errcode = '42501';
    end if;
    if v_r.status <> 'pending_admin' then
      raise exception 'bad_status: 상대 수락을 기다리는 요청이 아니에요.' using errcode = '22023';
    end if;
    v_status := 'rejected'; v_side := 'admin';
  end if;

  -- ── 반영(원자적 교체) — 관리자 승인 또는 자동 반영 수락 ──
  if (p_action = 'approve') or v_auto then
    v_status := 'approved';

    -- 내 근무 칸
    select * into v_e_a from public.duty_roster_entries
     where company_id = v_r.company_id and work_date = v_r.work_date and shift = v_r.shift for update;
    if not found or v_e_a.user_id is distinct from v_r.requester_id then
      raise exception 'stale_entry: 내 근무가 이미 바뀌었어요. 화면을 새로 확인해 주세요.' using errcode = '22023';
    end if;

    if v_r.kind = 'swap' then
      select * into v_e_b from public.duty_roster_entries
       where company_id = v_r.company_id and work_date = v_r.swap_date and shift = v_r.swap_shift for update;
      if not found or v_e_b.user_id is distinct from v_r.target_id then
        raise exception 'stale_entry: 상대 근무가 이미 바뀌었어요. 화면을 새로 확인해 주세요.' using errcode = '22023';
      end if;
      -- 하루·사람 unique 충돌 사전 차단 (상대가 내 날짜에, 내가 상대 날짜에 이미 다른 근무가 있는 경우)
      if exists (select 1 from public.duty_roster_entries e
                  where e.company_id = v_r.company_id and e.work_date = v_r.work_date
                    and e.user_id = v_r.target_id and e.id not in (v_e_a.id, v_e_b.id)) then
        raise exception 'target_busy: 상대가 그날 이미 다른 근무가 있어요.' using errcode = '23505';
      end if;
      if exists (select 1 from public.duty_roster_entries e
                  where e.company_id = v_r.company_id and e.work_date = v_r.swap_date
                    and e.user_id = v_r.requester_id and e.id not in (v_e_a.id, v_e_b.id)) then
        raise exception 'requester_busy: 내가 상대 날짜에 이미 다른 근무가 있어요.' using errcode = '23505';
      end if;
      -- 원자적 교체: 두 칸을 지우고 바뀐 사람으로 다시 넣는다 (실패 시 예외 → 트랜잭션 전체 롤백)
      delete from public.duty_roster_entries where id in (v_e_a.id, v_e_b.id);
      insert into public.duty_roster_entries (company_id, work_date, user_id, user_name, team, shift, note)
      values
        (v_r.company_id, v_r.work_date, v_r.target_id, coalesce(nullif(v_e_b.user_name, ''), v_r.target_name, ''), coalesce(nullif(v_e_b.team, ''), v_e_a.team, ''), v_r.shift, v_e_a.note),
        (v_r.company_id, v_r.swap_date, v_r.requester_id, coalesce(nullif(v_e_a.user_name, ''), v_r.requester_name, ''), coalesce(nullif(v_e_a.team, ''), v_e_b.team, ''), v_r.swap_shift, v_e_b.note);
    else
      -- 대타: 상대가 그날 연차면 반영 불가
      select l.type into v_lv from public.leave_requests l
       where l.company_id = v_r.company_id and l.user_id::text = v_r.target_id and l.status = 'approved'
         and l.start_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
         and l.start_date::date <= v_r.work_date
         and coalesce(nullif(l.end_date, ''), l.start_date)::date >= v_r.work_date limit 1;
      if v_lv is not null then
        raise exception 'target_on_leave: 상대가 그날 연차라 대타를 반영할 수 없어요.' using errcode = '22023';
      end if;
      if exists (select 1 from public.duty_roster_entries e
                  where e.company_id = v_r.company_id and e.work_date = v_r.work_date
                    and e.user_id = v_r.target_id and e.id <> v_e_a.id) then
        raise exception 'target_busy: 상대가 그날 이미 다른 근무가 있어요.' using errcode = '23505';
      end if;
      -- 대상자의 이름·팀은 users 에서 (없으면 요청서 값 · 교대 칸의 팀이 아니라 사람의 팀)
      select coalesce(nullif(u.name, ''), v_r.target_name, ''), coalesce(u.team, '')
        into v_t_name, v_t_team from public.users u where u.id::text = v_r.target_id;
      v_t_name := coalesce(nullif(v_t_name, ''), nullif(v_r.target_name, ''), v_e_a.user_name, '');
      delete from public.duty_roster_entries where id = v_e_a.id;
      insert into public.duty_roster_entries (company_id, work_date, user_id, user_name, team, shift, note)
      values (v_r.company_id, v_r.work_date, v_r.target_id, v_t_name, coalesce(v_t_team, v_e_a.team, ''), v_r.shift, v_e_a.note);
    end if;

    v_status := 'approved';
  end if;

  -- 상태 저장 (가드 트리거에는 RPC 반영임을 알린다)
  perform set_config('lf.duty_swap_rpc', '1', true);
  update public.duty_swap_requests
     set status = v_status,
         reject_side = v_side,
         resolved_by = v_uid,
         resolved_name = coalesce(nullif(v_actor_name, ''), case when v_admin then '관리자' else '상대' end),
         resolved_at = now()
   where id = v_r.id;
  perform set_config('lf.duty_swap_rpc', '', true);

  -- 이력 로그
  insert into public.duty_roster_logs (company_id, actor_id, actor_name, kind, text)
  values (
    v_r.company_id, v_uid,
    coalesce(nullif(v_actor_name, ''), case when v_admin then '관리자' else '상대' end),
    case
      when p_action = 'accept' and v_auto then 'apply'
      when p_action = 'accept' then 'accept'
      when p_action in ('reject', 'deny') then 'reject'
      when p_action = 'cancel' then 'info'
      else 'apply'
    end,
    case
      when p_action = 'accept' and v_auto then '상대 수락 → 즉시 반영 · ' || v_summary
      when p_action = 'accept' then '상대 수락 — 관리자 승인 대기 · ' || v_summary
      when p_action = 'approve' then '관리자 승인 → 근무표 반영 · ' || v_summary
      when p_action = 'reject' then '상대 거절 · ' || v_summary
      when p_action = 'deny' then '관리자 반려 · ' || v_summary
      else '요청 취소 · ' || v_summary
    end
  );

  select to_jsonb(x) into v_json from public.duty_swap_requests x where x.id = v_r.id;
  return jsonb_build_object('ok', true, 'status', v_status, 'auto', v_auto, 'request', v_json);
end;
$fn$;
revoke all on function public.lf_resolve_duty_swap(uuid, text) from public, anon;
grant execute on function public.lf_resolve_duty_swap(uuid, text) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 13) RPC lf_resolve_fault_recipients — 근무시간 외·주말·공휴일 고장 자동 배정 대상
--     · dutyRoster ON + fault_auto_assign ON 일 때만 결과 있음
--     · KST 기준: 주말·한국 법정공휴일 → 대상 있음 / 평일 work_start_time~work_end_time 안 → 0행
--     · 반환: 그날 근무표의 숙직(night) → 당직(duty) 순
-- ─────────────────────────────────────────────
create or replace function public.lf_resolve_fault_recipients(p_company_id text, p_at timestamptz)
returns table (user_id text, user_name text, team text, shift text, work_date date)
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  -- 한국 법정공휴일(대체공휴일·선거일·임시공휴일 포함) — lib/korean-holidays.ts 와 같은 목록 (2025~2028)
  v_holidays constant text[] := array[
    '2025-01-01',
    '2025-01-27',
    '2025-01-28',
    '2025-01-29',
    '2025-01-30',
    '2025-03-01',
    '2025-03-03',
    '2025-05-05',
    '2025-05-06',
    '2025-06-03',
    '2025-06-06',
    '2025-08-15',
    '2025-10-03',
    '2025-10-05',
    '2025-10-06',
    '2025-10-07',
    '2025-10-08',
    '2025-10-09',
    '2025-12-25',
    '2026-01-01',
    '2026-02-16',
    '2026-02-17',
    '2026-02-18',
    '2026-03-01',
    '2026-03-02',
    '2026-05-01',
    '2026-05-05',
    '2026-05-24',
    '2026-05-25',
    '2026-06-03',
    '2026-06-06',
    '2026-07-17',
    '2026-08-15',
    '2026-08-17',
    '2026-09-24',
    '2026-09-25',
    '2026-09-26',
    '2026-10-03',
    '2026-10-05',
    '2026-10-09',
    '2026-12-25',
    '2027-01-01',
    '2027-02-06',
    '2027-02-07',
    '2027-02-08',
    '2027-02-09',
    '2027-03-01',
    '2027-05-01',
    '2027-05-03',
    '2027-05-05',
    '2027-05-13',
    '2027-06-06',
    '2027-07-17',
    '2027-07-19',
    '2027-08-15',
    '2027-08-16',
    '2027-09-14',
    '2027-09-15',
    '2027-09-16',
    '2027-10-03',
    '2027-10-04',
    '2027-10-09',
    '2027-10-11',
    '2027-12-25',
    '2027-12-27',
    '2028-01-01',
    '2028-01-26',
    '2028-01-27',
    '2028-01-28',
    '2028-03-01',
    '2028-04-12',
    '2028-05-01',
    '2028-05-02',
    '2028-05-05',
    '2028-06-06',
    '2028-07-17',
    '2028-08-15',
    '2028-10-02',
    '2028-10-03',
    '2028-10-04',
    '2028-10-05',
    '2028-10-09',
    '2028-12-25'
  ];
  v_set       public.duty_roster_settings%rowtype;
  v_start     time := time '08:30';
  v_end       time := time '17:30';
  v_auto      boolean := true;
  v_local     timestamp;
  v_date      date;
  v_time      time;
  v_dow       integer;
  v_off       boolean := false;
begin
  if p_company_id is null or not public.lf_duty_roster_enabled(p_company_id) then
    return;
  end if;

  select * into v_set from public.duty_roster_settings where company_id = p_company_id;
  if found then
    v_auto := v_set.fault_auto_assign;
    if v_set.work_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then v_start := v_set.work_start_time::time; end if;
    if v_set.work_end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then v_end := v_set.work_end_time::time; end if;
  end if;
  if not v_auto then
    return;
  end if;

  v_local := coalesce(p_at, now()) at time zone 'Asia/Seoul';
  v_date := v_local::date;
  v_time := v_local::time;
  v_dow := extract(dow from v_date)::integer;

  if to_char(v_date, 'YYYY-MM-DD') = any (v_holidays) then
    v_off := true;                       -- 한국 법정공휴일
  elsif v_dow = 0 or v_dow = 6 then
    v_off := true;                       -- 주말
  elsif v_start <= v_end then
    v_off := not (v_time >= v_start and v_time < v_end);
  else
    v_off := not (v_time >= v_start or v_time < v_end);
  end if;

  if not v_off then
    return;                              -- 평일 근무시간 안 → 기존 팀 알림 그대로
  end if;

  return query
    select e.user_id::text,
           coalesce(nullif(e.user_name, ''), u.name, '')::text,
           coalesce(nullif(e.team, ''), u.team, '')::text,
           e.shift::text,
           e.work_date
      from public.duty_roster_entries e
      left join public.users u on u.id::text = e.user_id
     where e.company_id = p_company_id
       and e.work_date = v_date
       and e.shift in ('night', 'duty')
     order by case when e.shift = 'night' then 0 else 1 end;
end;
$fn$;
revoke all on function public.lf_resolve_fault_recipients(text, timestamptz) from public, anon;
grant execute on function public.lf_resolve_fault_recipients(text, timestamptz) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 14) 운영자 콘솔 스위치 RPC 갱신 — companies.feature_flags.addons.{attendance, expense, tbm, dutyRoster}
--     · 기존 함수(60단계 · migration_tbm_addon.sql)와 같은 시그니처·감사 로그
--     · p_flags.addons.<키> === true 만 ON (그 외 OFF)
--     · 키별 독립: p_flags.addons 에 없는 키는 기존 값을 보존한다 (4개 서로 덮어쓰지 않음)
--       p_flags 에 addons 키 자체가 없으면 넷 다 기존 값 보존 · 알 수 없는 addons 하위 키도 보존
-- ─────────────────────────────────────────────
create or replace function public.lf_admin_update_company_feature_flags(
  p_company_id text, p_flags jsonb, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public
as $fn$
declare
  v_known constant text[] := array[
    'sites', 'inspection', 'inspect', 'fault', 'material',
    'quote', 'docs', 'errorsearch', 'manual', 'members'
  ];
  v_name        text;
  v_before      jsonb;
  v_after       jsonb;
  v_hidden      text[] := array[]::text[];
  v_custom      jsonb  := '[]'::jsonb;
  v_key         text;
  v_el          jsonb;
  v_label       text;
  v_id          text;
  v_addon       boolean := false;
  v_addons_prev jsonb := '{}'::jsonb;
  v_addons_next jsonb := '{}'::jsonb;
  v_att_on      boolean := false;
  v_exp_on      boolean := false;
  v_tbm_on      boolean := false;
  v_duty_on     boolean := false;
begin
  -- 권한 + 사유 검증 (실패 시 42501 / 22023)
  perform public.lf_admin_begin_audit('company.feature_flags.update', p_reason, true, p_company_id);

  if p_flags is null or jsonb_typeof(p_flags) <> 'object' then
    raise exception 'invalid_flags: feature_flags 는 JSON 객체여야 해요.' using errcode = '22023';
  end if;
  if p_flags ? 'hiddenMenus' and p_flags -> 'hiddenMenus' is not null
     and jsonb_typeof(p_flags -> 'hiddenMenus') <> 'array' then
    raise exception 'invalid_flags: hiddenMenus 는 문자열 배열이어야 해요.' using errcode = '22023';
  end if;
  if p_flags ? 'customMenus' and p_flags -> 'customMenus' is not null
     and jsonb_typeof(p_flags -> 'customMenus') <> 'array' then
    raise exception 'invalid_flags: customMenus 는 배열이어야 해요.' using errcode = '22023';
  end if;

  -- 대상 회사 (행이 없으면 저장 불가 — companies 행 없는 회사는 프론트가 기본값으로만 보여 준다)
  select left(coalesce(nullif(btrim(coalesce(company_name, '')), ''), nullif(btrim(coalesce(name, '')), ''), p_company_id), 120),
         coalesce(feature_flags, '{}'::jsonb)
    into v_name, v_before
    from public.companies
   where id = p_company_id
     for update;
  if not found then
    raise exception 'company_not_found: companies 정보가 없는 회사는 메뉴 설정을 저장할 수 없어요.' using errcode = 'P0002';
  end if;

  -- hiddenMenus: 알려진 기본 메뉴 키만 · 중복 제거 (화이트리스트 밖 값은 무시)
  if p_flags ? 'hiddenMenus' and jsonb_typeof(p_flags -> 'hiddenMenus') = 'array' then
    for v_key in select jsonb_array_elements_text(p_flags -> 'hiddenMenus') loop
      if v_key = any(v_known) and not (v_key = any(v_hidden)) then
        v_hidden := array_append(v_hidden, v_key);
      end if;
    end loop;
  end if;

  -- customAddonEnabled: JSON boolean true 만 ON
  v_addon := coalesce((p_flags -> 'customAddonEnabled') = 'true'::jsonb, false);

  -- customMenus: { id, label } · label 1~40자 · 최대 20개 · id 중복 금지
  if p_flags ? 'customMenus' and jsonb_typeof(p_flags -> 'customMenus') = 'array' then
    for v_el in select value from jsonb_array_elements(p_flags -> 'customMenus') loop
      exit when jsonb_array_length(v_custom) >= 20;
      continue when jsonb_typeof(v_el) <> 'object';
      v_label := left(btrim(coalesce(v_el ->> 'label', '')), 40);
      continue when v_label = '';
      v_id := left(regexp_replace(btrim(coalesce(v_el ->> 'id', '')), '[^a-zA-Z0-9_-]', '', 'g'), 40);
      if v_id = '' or exists (select 1 from jsonb_array_elements(v_custom) e where e ->> 'id' = v_id) then
        v_id := 'menu-' || replace(gen_random_uuid()::text, '-', '');
        v_id := left(v_id, 40);
      end if;
      v_custom := v_custom || jsonb_build_array(jsonb_build_object('id', v_id, 'label', v_label));
    end loop;
  end if;

  -- addons (전용 메뉴 애드온 · 기본 OFF) — 키별 독립 보존 (attendance · expense · tbm · dutyRoster)
  --   · 기존 값에서 attendance / expense / tbm / dutyRoster 를 읽어 두고
  --   · p_flags.addons 가 객체면: 요청에 '있는 키'만 갱신(JSON true 만 ON) · 없는 키는 기존 값 유지
  --   · p_flags.addons 가 없으면 셋 다 기존 값 유지 · 객체가 아니면 셋 다 OFF
  v_addons_prev := case when jsonb_typeof(v_before -> 'addons') = 'object' then v_before -> 'addons' else '{}'::jsonb end;
  v_att_on := coalesce((v_addons_prev ->> 'attendance') = 'true', false);
  v_exp_on := coalesce((v_addons_prev ->> 'expense') = 'true', false);
  v_tbm_on := coalesce((v_addons_prev ->> 'tbm') = 'true', false);
  v_duty_on := coalesce((v_addons_prev ->> 'dutyRoster') = 'true', false);

  if p_flags ? 'addons' then
    if jsonb_typeof(p_flags -> 'addons') = 'object' then
      if (p_flags -> 'addons') ? 'attendance' then
        v_att_on := coalesce((p_flags -> 'addons' ->> 'attendance') = 'true', false);
      end if;
      if (p_flags -> 'addons') ? 'expense' then
        v_exp_on := coalesce((p_flags -> 'addons' ->> 'expense') = 'true', false);
      end if;
      if (p_flags -> 'addons') ? 'tbm' then
        v_tbm_on := coalesce((p_flags -> 'addons' ->> 'tbm') = 'true', false);
      end if;
      if (p_flags -> 'addons') ? 'dutyRoster' then
        v_duty_on := coalesce((p_flags -> 'addons' ->> 'dutyRoster') = 'true', false);
      end if;
    else
      v_att_on := false;
      v_exp_on := false;
      v_tbm_on := false;
      v_duty_on := false;
    end if;
  end if;

  v_addons_next := v_addons_prev || jsonb_build_object('attendance', v_att_on, 'expense', v_exp_on, 'tbm', v_tbm_on, 'dutyRoster', v_duty_on);

  v_after := jsonb_build_object(
    'hiddenMenus', to_jsonb(v_hidden),
    'customAddonEnabled', v_addon,
    'customMenus', v_custom,
    'addons', v_addons_next
  );

  if v_after = coalesce(v_before, '{}'::jsonb) then
    -- 바뀐 것이 없으면 UPDATE·감사 기록 없이 그대로 돌려준다
    return v_after;
  end if;

  -- companies AFTER 트리거(lf_admin_audit_change)가 빈 before/after 로 중복 기록하지 않게 잠시 건너뛴다
  perform set_config('lf.audit_skip', '1', true);
  update public.companies
     set feature_flags = v_after
   where id = p_company_id;
  perform set_config('lf.audit_skip', '', true);

  -- 감사 로그 — action 'company.feature_flags.update' · before/after 전체 스냅샷
  perform public.lf_admin_audit_write(
    p_actor_id      => auth.uid()::text,
    p_action        => 'company.feature_flags.update',
    p_source        => 'rpc',
    p_function_name => 'lf_admin_update_company_feature_flags',
    p_target_company=> p_company_id,
    p_target_user   => null,
    p_target_label  => v_name,
    p_before        => jsonb_build_object('feature_flags', coalesce(v_before, '{}'::jsonb)),
    p_after         => jsonb_build_object('feature_flags', v_after),
    p_reason        => btrim(p_reason)
  );

  return v_after;
end;
$fn$;

revoke all on function public.lf_admin_update_company_feature_flags(text, jsonb, text) from public, anon;
grant execute on function public.lf_admin_update_company_feature_flags(text, jsonb, text) to authenticated;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────
-- 15) 적용 확인 (읽기 전용)
-- ─────────────────────────────────────────────
select 'tbl_duty_roster_entries' as k,
       (select count(1)::text from information_schema.tables where table_schema = 'public' and table_name = 'duty_roster_entries') as v,
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) from information_schema.columns
         where table_schema = 'public' and table_name = 'duty_roster_entries') as v2
union all
select 'tbl_duty_swap_requests', (select count(1)::text from information_schema.tables where table_schema = 'public' and table_name = 'duty_swap_requests'),
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) from information_schema.columns
         where table_schema = 'public' and table_name = 'duty_swap_requests')
union all
select 'tbl_duty_roster_settings', (select count(1)::text from information_schema.tables where table_schema = 'public' and table_name = 'duty_roster_settings'),
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) from information_schema.columns
         where table_schema = 'public' and table_name = 'duty_roster_settings')
union all
select 'tbl_duty_roster_logs', (select count(1)::text from information_schema.tables where table_schema = 'public' and table_name = 'duty_roster_logs'),
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) from information_schema.columns
         where table_schema = 'public' and table_name = 'duty_roster_logs')
union all
select 'rls_on', (select count(*)::text from pg_class
                   where relnamespace = 'public'::regnamespace and relname in ('duty_roster_entries', 'duty_swap_requests', 'duty_roster_settings', 'duty_roster_logs')
                     and relrowsecurity = true), '4 tables'
union all
select 'policies_entries', (select count(1)::text from pg_policies where schemaname = 'public' and tablename = 'duty_roster_entries'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'duty_roster_entries')
union all
select 'policies_swap_requests', (select count(1)::text from pg_policies where schemaname = 'public' and tablename = 'duty_swap_requests'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'duty_swap_requests')
union all
select 'policies_settings', (select count(1)::text from pg_policies where schemaname = 'public' and tablename = 'duty_roster_settings'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'duty_roster_settings')
union all
select 'policies_logs', (select count(1)::text from pg_policies where schemaname = 'public' and tablename = 'duty_roster_logs'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'duty_roster_logs')
union all
select 'triggers_duty', (select count(1)::text from pg_trigger where tgrelid in ('public.duty_roster_entries'::regclass, 'public.duty_swap_requests'::regclass, 'public.duty_roster_settings'::regclass) and not tgisinternal),
       (select string_agg(tgname, ', ' order by tgname) from pg_trigger where tgrelid in ('public.duty_roster_entries'::regclass, 'public.duty_swap_requests'::regclass, 'public.duty_roster_settings'::regclass) and not tgisinternal)
union all
select 'fn_duty', (select string_agg(proname, ', ' order by proname) from pg_proc
          where pronamespace = 'public'::regnamespace
            and proname in ('lf_duty_roster_enabled', 'lf_duty_swap_guard', 'lf_duty_roster_touch_updated_at', 'lf_resolve_duty_swap', 'lf_resolve_fault_recipients')), null
union all
select 'fn_lf_admin_update_company_feature_flags', (select count(1)::text from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags'),
       (select (prosrc like '%expense%' and prosrc like '%attendance%' and prosrc like '%tbm%' and prosrc like '%dutyRoster%')::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags' limit 1)
union all
select 'grants_anon', coalesce((select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants
         where table_schema = 'public' and table_name in ('duty_roster_entries', 'duty_swap_requests', 'duty_roster_settings', 'duty_roster_logs') and grantee = 'anon'), 'none'), null
union all
select 'grants_auth', coalesce((select string_agg(table_name || ':' || privilege_type, ',' order by table_name, privilege_type) from information_schema.role_table_grants
         where table_schema = 'public' and table_name in ('duty_roster_entries', 'duty_swap_requests', 'duty_roster_settings', 'duty_roster_logs') and grantee = 'authenticated'), 'none'), null
union all
select 'companies_flags', (select count(1)::text from public.companies),
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'dutyRoster') = 'true', false))::text || ' ON(dutyRoster) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'tbm') = 'true', false))::text || ' ON(tbm) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'expense') = 'true', false))::text || ' ON(expense) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'attendance') = 'true', false))::text || ' ON(attendance)'
union all
select 'rows_duty', (select count(1)::text from public.duty_roster_entries) || ' entries / ' ||
       (select count(1)::text from public.duty_swap_requests) || ' requests / ' ||
       (select count(1)::text from public.duty_roster_settings) || ' settings / ' ||
       (select count(1)::text from public.duty_roster_logs) || ' logs', null
union all
select 'audit_logs', (select count(1)::text from public.admin_audit_logs), null
union all
select 'users_sites_leave', (select count(1)::text from public.users) || ' / ' ||
       (select count(1)::text from public.sites) || ' / ' || (select count(1)::text from public.leave_requests), null
order by 1;
