-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 신규 가입 체험기간 로직 통일 — 개인 14일 · 회사 30일 (77단계)
--  (2027-01-02 · 실DB Supabase liftfield `jeaxgivmcvfoungwcxau`)
--
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--  ※ 여러 번 실행해도 안전합니다 (create or replace).
--  ※ 되돌리기: supabase/rollback_trial_personal14_company30.sql
--  ※ 데이터 변경 0 — 함수 정의(DDL)만 교체한다. 기존 회원 행 UPDATE 0.
--
--  다루는 항목
--   [T1] trg_guard_user_insert — users self-INSERT 가드
--        · 새 회사 계정(체험): subscription_end_date 상한 now()+16일 → now()+31일 (30일 체험 + 1일 여유)
--        · 개인 계정(체험 14일): subscription_end_date 를 허용하되 상한 now()+15일 (14일 + 1일 여유)
--          (기존에는 개인 계정에 만료일 자체를 두지 않았음 — 77단계부터 now()+14일 기록)
--   [T2] lf_personal_join_company — 개인 → 회사 합류
--        · 전환 UPDATE 시 개인 체험 만료일(subscription_end_date)·data_deletion_at 을 null 로 초기화
--          (합류 후에는 회사 대표 관리자의 구독·체험을 따른다 — 개인 14일 만료일이 남지 않게)
--
--  선행 조건: 2026-12-31 invite_security_p0_p1 적용 상태 (기준 커밋 68a909a)
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 1) [T1] users self-INSERT 가드 트리거 — 체험 상한 개인 15일 · 회사 31일
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.trg_guard_user_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_uid text := auth.uid()::text;
begin
  -- SQL Editor · service_role : auth.uid() 없음 → 그대로 통과
  if caller_uid is null or caller_uid = '' then
    return new;
  end if;

  -- 신뢰된 서버 함수(lf_accept_invite 등)가 켠 플래그 → 통과
  if coalesce(current_setting('liftfield.privileged', true), 'off') = 'on' then
    return new;
  end if;

  -- 개발자는 그대로 통과
  if exists (select 1 from public.users u where u.id::text = caller_uid and u.super_admin is true) then
    return new;
  end if;

  -- ① 본인 행만 만들 수 있다
  if new.id::text is distinct from caller_uid then
    raise exception '권한 없음: 본인 계정만 만들 수 있어요' using errcode = '42501';
  end if;

  -- ② super_admin 승격 차단
  if coalesce(new.super_admin, false) is true then
    raise exception '권한 없음: 개발자 권한은 직접 부여할 수 없어요' using errcode = '42501';
  end if;

  -- ③ 회사 정보 필수
  if new.company_id is null or btrim(new.company_id::text) = '' then
    raise exception '회사 정보가 필요해요. 초대코드 또는 새 회사·개인 가입으로 시작해주세요.' using errcode = '23514';
  end if;

  -- ④ 이미 있는 회사(다른 사용자가 쓰는 company_id)로 임의 합류 차단 — 초대 RPC 로만
  if exists (select 1 from public.users u where u.company_id::text = new.company_id::text) then
    raise exception '이미 있는 회사에는 초대코드로만 합류할 수 있어요' using errcode = '42501';
  end if;

  -- ⑤ 같은 이름의 기존 회사로 이름 기반 재매핑(trg_join_existing_company) 유도 차단
  if new.company_display_name is not null and _norm_company(new.company_display_name) <> '' then
    if exists (
      select 1 from public.users u
       where u.company_id is not null
         and u.id::text <> new.id::text
         and _norm_company(u.company_display_name) = _norm_company(new.company_display_name)
    ) then
      raise exception '이미 가입된 회사 이름이에요. 같은 회사에 합류하려면 관리자에게 초대코드를 요청해주세요.'
        using errcode = '42501';
    end if;
  end if;

  -- ⑥ 새 워크스페이스는 관리자로만
  if new.role is distinct from 'admin' then
    raise exception '권한 없음: 새 워크스페이스는 관리자 계정으로만 만들 수 있어요' using errcode = '42501';
  end if;

  -- ⑦ 구독·좌석 값 제한 (개인 1명·체험 14일 / 새 회사는 체험 5명·30일)
  if coalesce(new.account_type, 'company') = 'personal' or new.subscription_plan = 'personal' then
    if new.subscription_plan is distinct from 'personal'
       or new.subscription_status is distinct from 'active'
       or coalesce(new.max_members, 1) > 1
       or (new.subscription_end_date is not null
           and new.subscription_end_date > now() + interval '15 days') then
      raise exception '권한 없음: 개인 계정 설정이 올바르지 않아요' using errcode = '42501';
    end if;
    new.account_type := 'personal';
  else
    if new.subscription_plan is distinct from 'trial'
       or new.subscription_status is distinct from 'active'
       or coalesce(new.max_members, 5) > 5
       or new.subscription_end_date is null
       or new.subscription_end_date > now() + interval '31 days' then
      raise exception '권한 없음: 새 회사 계정은 무료 체험으로만 시작할 수 있어요' using errcode = '42501';
    end if;
  end if;

  -- ⑧ 세부 권한은 비워 둔다
  new.permissions := '{}'::jsonb;
  new.super_admin := false;
  return new;
end $$;


drop trigger if exists guard_user_insert on public.users;
create trigger guard_user_insert
  before insert on public.users
  for each row execute function public.trg_guard_user_insert();



-- ────────────────────────────────────────────────────────────────────────
-- 2) [T2] lf_personal_join_company — 개인 → 회사 합류 시 개인 체험 만료일 초기화
--    · 그 외 로직(좌석 검증 · role · 데이터 이관 · privileged 플래그)은 2026-12-31 버전 그대로
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.lf_personal_join_company(
  p_code text,
  p_move_data boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        text;
  v_user       public.users%rowtype;
  v_inv        public.invitations%rowtype;
  v_code       text;
  v_team       text;
  v_old        text;
  v_new        text;
  v_now        timestamptz := now();
  v_move       boolean := coalesce(p_move_data, true);
  v_moved      jsonb := '{}'::jsonb;
  v_cnt        bigint;
  v_dup_safety bigint := 0;
  v_sub_type   text;
  v_sub_sql    text := '';
  v_seat_limit integer;
  v_seat_used  integer;
  v_role       text;
begin
  -- ① 로그인 확인
  v_uid := auth.uid()::text;
  if v_uid is null or v_uid = '' then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  -- ② 본인 users 행 잠금
  select * into v_user
    from public.users
   where id::text = v_uid
     for update;
  if not found then
    raise exception '사용자 정보를 찾을 수 없어요.' using errcode = 'P0002';
  end if;

  -- ③ 개인 계정(또는 기존 Pro 1인 워크스페이스)만 합류 가능
  if coalesce(v_user.account_type, 'company') <> 'personal'
     and coalesce(v_user.subscription_plan, '') not in ('personal', 'pro') then
    raise exception '이미 회사 계정이에요. 초대코드로 회사 합류는 개인 계정에서만 할 수 있어요.'
      using errcode = 'P0001';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code = '' then
    raise exception '초대코드를 입력해주세요.' using errcode = 'P0001';
  end if;

  -- ④ 초대코드 잠금 + 검증
  select * into v_inv
    from public.invitations
   where upper(btrim(code)) = v_code
     and status = 'active'
   order by id
   limit 1
     for update;

  if not found then
    raise exception '유효하지 않거나 만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.'
      using errcode = 'P0001';
  end if;
  if v_inv.expire_at is not null and v_inv.expire_at < v_now then
    raise exception '만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.'
      using errcode = 'P0001';
  end if;
  if coalesce(v_inv.used_count, 0) >= coalesce(v_inv.max_members, 0) then
    raise exception '초대 가능 인원이 초과됐어요. 관리자에게 문의해주세요.'
      using errcode = 'P0001';
  end if;

  -- ④-b 좌석(회사 최대 인원) 검증 — 대표 관리자 max_members 기준
  v_seat_limit := public.lf_company_seat_limit(v_inv.company_id::text);
  select count(*)::int into v_seat_used
    from public.users u
   where u.company_id = v_inv.company_id;
  if v_seat_used >= v_seat_limit then
    raise exception '회사 최대 인원(%명)을 초과해 합류할 수 없어요. 관리자에게 문의해주세요.', v_seat_limit
      using errcode = 'P0001';
  end if;

  v_new  := v_inv.company_id::text;
  v_old  := coalesce(v_user.company_id::text, '');
  v_team := coalesce(v_inv.team_name, '');
  v_role := case when coalesce(v_inv.role, 'member') = 'admin' then 'admin' else 'member' end;

  -- ⑤ 이미 같은 회사 소속이면 아무 것도 바꾸지 않고 성공 반환 (no-op)
  if v_old = v_new then
    return jsonb_build_object(
      'ok', true,
      'already_member', true,
      'company_id', v_new,
      'company_display_name', coalesce(v_inv.company_display_name, ''),
      'team', v_team,
      'moved', v_moved,
      'safety_duplicates_skipped', 0
    );
  end if;

  -- ⑥ p_move_data = true → 개인 워크스페이스 9개 테이블을 새 회사/팀으로 이관
  if v_move and v_old <> '' then

    -- quotes — 이 DB의 public.quotes 에는 company_id 컬럼이 없다 (site_id → sites.company_id 경유)
    execute format(
      'update public.quotes set team_id = %L
        where created_by::text = %L
           or site_id in (select id from public.sites where company_id::text = %L)',
      v_team, v_uid, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{quotes}', to_jsonb(v_cnt));

    -- sites — team 을 초대 팀명으로 보정
    execute format(
      'update public.sites set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{sites}', to_jsonb(v_cnt));

    -- elevators — id 유지
    execute format(
      'update public.elevators set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{elevators}', to_jsonb(v_cnt));

    -- fault_reports — team 보정
    execute format(
      'update public.fault_reports set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{fault_reports}', to_jsonb(v_cnt));

    -- material_requests — team 보정
    execute format(
      'update public.material_requests set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{material_requests}', to_jsonb(v_cnt));

    -- site_inspections — site_id 유지
    execute format(
      'update public.site_inspections set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{site_inspections}', to_jsonb(v_cnt));

    -- site_inspection_units — elevator_id / site_id 유지
    execute format(
      'update public.site_inspection_units set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{site_inspection_units}', to_jsonb(v_cnt));

    -- schedule_events — team 보정
    execute format(
      'update public.schedule_events set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{schedule_events}', to_jsonb(v_cnt));

    -- safety_inspections — 중복 안전 처리
    execute format(
      'delete from public.safety_inspections s
        where s.company_id::text = %L
          and exists (
            select 1
              from public.safety_inspections t
             where t.company_id::text = %L
               and t.elevator_id is not distinct from s.elevator_id
               and t.inspct_de   is not distinct from s.inspct_de
               and t.id          is distinct from s.id
          )',
      v_old, v_new);
    get diagnostics v_dup_safety = row_count;

    execute format(
      'update public.safety_inspections set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{safety_inspections}', to_jsonb(v_cnt));
  end if;

  -- ⑦ invitations.used_count + 1
  update public.invitations
     set used_count = coalesce(used_count, 0) + 1
   where id = v_inv.id;

  -- ⑧ 마지막에 users 행 전환
  select c.data_type into v_sub_type
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = 'users'
     and c.column_name = 'subscription';

  if v_sub_type = 'jsonb' then
    v_sub_sql := format(', subscription = %L::jsonb',
      jsonb_build_object('plan', 'company', 'status', 'active', 'start_date', v_now)::text);
  elsif v_sub_type = 'json' then
    v_sub_sql := format(', subscription = %L::json',
      json_build_object('plan', 'company', 'status', 'active', 'start_date', v_now)::text);
  elsif v_sub_type in ('text', 'character varying') then
    v_sub_sql := ', subscription = ''company''';
  end if;

  -- [B1] company_id·subscription_*·role 변경은 trg_block_privilege_escalation 이 막는다 →
  --      신뢰된 이 함수의 마지막 UPDATE 에서만 privileged 플래그를 켠다
  perform set_config('liftfield.privileged', 'on', true);

  execute format(
    'update public.users set
       account_type         = ''company'',
       subscription_plan    = ''company'',
       subscription_status  = ''active'',
       subscription_end_date = null,
       data_deletion_at      = null,
       company_id           = %L,
       company_display_name = %L,
       team                 = %L,
       role                 = %L,
       joined_at            = %L::timestamptz,
       updated_at           = %L::timestamptz%s
     where id::text = %L',
    v_new, coalesce(v_inv.company_display_name, ''), v_team, v_role, v_now, v_now, v_sub_sql, v_uid);

  return jsonb_build_object(
    'ok', true,
    'already_member', false,
    'company_id', v_new,
    'company_display_name', coalesce(v_inv.company_display_name, ''),
    'team', v_team,
    'role', v_role,
    'move_data', v_move,
    'moved', v_moved,
    'safety_duplicates_skipped', v_dup_safety
  );
end;
$$;


revoke all on function public.lf_personal_join_company(text, boolean) from public, anon;
grant execute on function public.lf_personal_join_company(text, boolean) to authenticated;



notify pgrst, 'reload schema';
