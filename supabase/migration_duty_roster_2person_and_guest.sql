-- ============================================================
-- supabase/migration_duty_roster_2person_and_guest.sql   (2027-01-02 · liftfield / jeaxgivmcvfoungwcxau · 78단계)
-- LiftField 근무표 · 숙직표 애드온 — ① 1인/2인 근무 인원 설정 ② 미가입(이름만) 배정 ③ 2인 교대·고장 수신 보강
--
--  · duty_roster_settings.slots_per_shift  integer not null default 1 check (in (1,2))
--      → 일반 회사 기본 1명(기존 그대로: 숙직 1칸 + 당직 1칸) · 2명 회사는 2 (하루 숙직 1번·2번 두 칸)
--  · duty_roster_entries.slot  smallint not null default 1 check (in (1,2))
--      · UNIQUE (company_id, work_date, shift)       DROP → UNIQUE (company_id, work_date, shift, slot) 신설
--      · UNIQUE (company_id, work_date, user_id)     DROP → 부분 유니크 인덱스 (… ) WHERE user_id IS NOT NULL
--        (이름만 넣은 미가입 행 user_id NULL 은 하루에 여러 개 가능 · 같은 사람 중복 배정은 계속 차단)
--      · user_id NOT NULL → nullable (미가입) · CHECK (user_id is not null or btrim(user_name) <> '')
--  · duty_swap_requests.slot smallint not null default 1 check (in (1,2)) — 2인 모드 교대 요청이 몇 번 칸인지
--  · lf_resolve_duty_swap 교체 — slot 환경에서 요청자·상대의 '본인 행'으로 칸을 찾고 교체 시 slot 보존
--  · lf_resolve_fault_recipients 교체 — user_id 가 있는 실제 가입자만 · 2인 모드 slot 1·2 모두 · night → duty · slot 순
--  · 기존 행·기존 정책·다른 회사 변경 0 · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_duty_roster_2person_and_guest.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 설정 — 근무 인원(칸 수): 1명(기본) / 2명
-- ─────────────────────────────────────────────
alter table public.duty_roster_settings
  add column if not exists slots_per_shift integer not null default 1;

alter table public.duty_roster_settings
  drop constraint if exists duty_roster_settings_slots_chk;
alter table public.duty_roster_settings
  add constraint duty_roster_settings_slots_chk check (slots_per_shift in (1, 2));

comment on column public.duty_roster_settings.slots_per_shift is
  '78단계: 근무 인원(구분마다 칸 수). 1 = 일반 회사 기본(숙직 1칸 + 당직 1칸) · 2 = 2인 근무(하루 숙직 1번·2번 두 칸)';

-- ─────────────────────────────────────────────
-- 2) 근무표 칸 — slot(1·2) · 미가입(user_id null) 허용 · 유니크 개편
-- ─────────────────────────────────────────────
alter table public.duty_roster_entries
  add column if not exists slot smallint not null default 1;

alter table public.duty_roster_entries
  drop constraint if exists duty_roster_entries_slot_chk;
alter table public.duty_roster_entries
  add constraint duty_roster_entries_slot_chk check (slot in (1, 2));

-- 미가입(이름만) 배정: 로그인 계정이 없어도 이름으로 칸을 채울 수 있다
alter table public.duty_roster_entries alter column user_id drop not null;

alter table public.duty_roster_entries
  drop constraint if exists duty_roster_entries_guest_name_chk;
alter table public.duty_roster_entries
  add constraint duty_roster_entries_guest_name_chk
  check (user_id is not null or char_length(btrim(user_name)) > 0);

comment on column public.duty_roster_entries.slot is
  '78단계: 같은 날 같은 구분에서 몇 번째 칸인지(1·2). 2인 회사는 하루 숙직 1번(slot 1)·2번(slot 2) 두 칸을 쓴다';
comment on column public.duty_roster_entries.user_id is
  '78단계: null 허용 = 미가입(이름만) 배정. 이때 user_name 은 필수(guest_name_chk). 고장 자동 배정·교대 대상에서는 빠진다';

-- 하루·구분 1명 → 하루·구분·칸 1명
alter table public.duty_roster_entries
  drop constraint if exists duty_roster_entries_day_shift_uniq;
alter table public.duty_roster_entries
  drop constraint if exists duty_roster_entries_day_shift_slot_uniq;
alter table public.duty_roster_entries
  add constraint duty_roster_entries_day_shift_slot_uniq unique (company_id, work_date, shift, slot);

-- 하루·한 사람 1근무 — UNIQUE 제약 → user_id 가 있는 행만의 부분 유니크 인덱스 (미가입 NULL 행은 여러 개 허용)
alter table public.duty_roster_entries
  drop constraint if exists duty_roster_entries_day_user_uniq;
drop index if exists public.duty_roster_entries_day_user_uniq;
create unique index duty_roster_entries_day_user_uniq
  on public.duty_roster_entries (company_id, work_date, user_id)
  where user_id is not null;

-- ─────────────────────────────────────────────
-- 3) 교대 요청 — 몇 번 칸(slot)인지 기록
-- ─────────────────────────────────────────────
alter table public.duty_swap_requests
  add column if not exists slot smallint not null default 1;

alter table public.duty_swap_requests
  drop constraint if exists duty_swap_requests_slot_chk;
alter table public.duty_swap_requests
  add constraint duty_swap_requests_slot_chk check (slot in (1, 2));

comment on column public.duty_swap_requests.slot is
  '78단계: 교대 요청이 가리키는 칸 번호(1·2). 기본 1 (1인 회사 그대로)';

-- ─────────────────────────────────────────────
-- 4) RPC 교체
-- ─────────────────────────────────────────────
-- ─────────────────────────────────────────────
-- 12) RPC lf_resolve_duty_swap — 교대 수락·거절·취소·승인·반려 + 원자적 근무표 교체
--     78단계 보강: 하루 같은 구분(slot 1·2) 두 칸 환경 — 요청자·상대의 '본인 행'으로 칸을 찾고
--     교체 INSERT 에 원래 칸의 slot 을 그대로 보존한다. 미가입(user_id null) 행은 교대 대상이 아니다.
--     p_action: accept | reject | cancel | approve | deny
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
    || case when v_r.shift = 'night' then ' 숙직' else ' 당직' end
    || case when coalesce(v_r.slot, 1) = 2 then ' 2번' else '' end;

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

    -- 내 근무 칸 (78단계: 하루 같은 구분에 1번·2번 두 칸이 있을 수 있다 → 요청자 본인 행으로 찾는다)
    v_e_a := null;
    select * into v_e_a from public.duty_roster_entries
     where company_id = v_r.company_id and work_date = v_r.work_date and shift = v_r.shift
       and user_id = v_r.requester_id for update;
    if v_e_a.id is null or v_e_a.user_id is distinct from v_r.requester_id then
      raise exception 'stale_entry: 내 근무가 이미 바뀌었어요. 화면을 새로 확인해 주세요.' using errcode = '22023';
    end if;

    if v_r.kind = 'swap' then
      -- 상대의 바꿀 칸 — 78단계: 상대 본인 행(날짜·구분·대상자)으로 찾는다 (slot 이 달라도 정확)
      v_e_b := null;
      select * into v_e_b from public.duty_roster_entries
       where company_id = v_r.company_id and work_date = v_r.swap_date and shift = v_r.swap_shift
         and user_id = v_r.target_id for update;
      if v_e_b.id is null or v_e_b.user_id is distinct from v_r.target_id then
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
      insert into public.duty_roster_entries (company_id, work_date, user_id, user_name, team, shift, slot, note)
      values
        (v_r.company_id, v_r.work_date, v_r.target_id, coalesce(nullif(v_e_b.user_name, ''), v_r.target_name, ''), coalesce(nullif(v_e_b.team, ''), v_e_a.team, ''), v_r.shift, v_e_a.slot, v_e_a.note),
        (v_r.company_id, v_r.swap_date, v_r.requester_id, coalesce(nullif(v_e_a.user_name, ''), v_r.requester_name, ''), coalesce(nullif(v_e_a.team, ''), v_e_b.team, ''), v_r.swap_shift, v_e_b.slot, v_e_b.note);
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
      insert into public.duty_roster_entries (company_id, work_date, user_id, user_name, team, shift, slot, note)
      values (v_r.company_id, v_r.work_date, v_r.target_id, v_t_name, coalesce(v_t_team, v_e_a.team, ''), v_r.shift, v_e_a.slot, v_e_a.note);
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
--     · 78단계: user_id 가 있는 실제 가입자만 반환 (이름만 넣은 미가입 행은 제외) · 2인 모드는 slot 1 → 2 순
--     · 반환: 그날 근무표의 숙직(night) → 당직(duty) 순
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
      join public.users u on u.id::text = e.user_id   -- 78단계: 실제 가입자만 (미가입 이름만 행 제외)
     where e.company_id = p_company_id
       and e.work_date = v_date
       and e.shift in ('night', 'duty')
       and e.user_id is not null
     order by case when e.shift = 'night' then 0 else 1 end, e.slot asc;   -- 78단계: 같은 구분 1번 → 2번 순
end;
$fn$;
revoke all on function public.lf_resolve_fault_recipients(text, timestamptz) from public, anon;
grant execute on function public.lf_resolve_fault_recipients(text, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────
-- 5) 적용 확인 (읽기 전용 · 한 결과표)
-- ─────────────────────────────────────────────
select '01_cols' as k,
       string_agg(table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable || ' def=' || coalesce(column_default, '-'), ' | ' order by table_name, ordinal_position) as v
  from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'duty_roster_settings' and column_name = 'slots_per_shift')
     or (table_name = 'duty_roster_entries' and column_name in ('slot', 'user_id'))
     or (table_name = 'duty_swap_requests' and column_name = 'slot'))
union all
select '02_entry_con', string_agg(conname || ' :: ' || pg_get_constraintdef(oid), ' || ' order by conname)
  from pg_constraint where conrelid = 'public.duty_roster_entries'::regclass
union all
select '03_entry_idx', string_agg(indexname || ' :: ' || indexdef, ' || ' order by indexname)
  from pg_indexes where schemaname = 'public' and tablename = 'duty_roster_entries' and indexname = 'duty_roster_entries_day_user_uniq'
union all
select '04_swap_con', string_agg(conname || ' :: ' || pg_get_constraintdef(oid), ' || ' order by conname)
  from pg_constraint where conrelid = 'public.duty_swap_requests'::regclass and conname = 'duty_swap_requests_slot_chk'
union all
select '05_fault_src', ((prosrc like '%user_id is not null%') and (prosrc like '%e.slot asc%'))::text
  from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lf_resolve_fault_recipients'
union all
select '06_swap_src', ((prosrc like '%v_e_a.slot%') and (prosrc like '%v_e_b.slot%') and (prosrc like '%coalesce(v_r.slot, 1)%'))::text
  from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lf_resolve_duty_swap'
union all
select '07_rows', (select count(*)::text from public.duty_roster_entries) || ' entries / ' ||
       (select count(*)::text from public.duty_roster_settings) || ' settings / ' ||
       (select count(*)::text from public.duty_swap_requests) || ' requests / ' ||
       (select count(*)::text from public.duty_roster_logs) || ' logs'
union all
select '08_flags', feature_flags::text from public.companies where id = '8ucQiiIY0YOM3Lyuo4zAADImRYo2';
