-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 개인 → 회사 초대코드 합류 (3단계) 마이그레이션
--
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--  ※ 이 파일은 "검수용 초안"입니다. 실제 DB에는 사용자가 검토한 뒤 실행하세요.
--  ※ 여러 번 실행해도 안전합니다 (create or replace / if not exists).
--
--  하는 일
--   public.lf_personal_join_company(p_code text, p_move_data boolean default true)
--    · 로그인한 개인 계정(또는 기존 Pro 1인 워크스페이스)이 초대코드로 회사/팀에 합류한다.
--    · 검증: auth.uid() 로그인 확인 → users 본인 행 잠금(for update) → 개인 계정 확인
--            → invitations 잠금(for update): status='active' · 미만료 ·
--              used_count < max_members
--    · p_move_data = true 이면 개인 워크스페이스의 9개 테이블을 새 회사/팀으로 이관
--        sites, elevators, fault_reports, material_requests, quotes,
--        site_inspections, site_inspection_units, schedule_events, safety_inspections
--        - sites.id · elevators.id 는 그대로 유지 (호기·검사·일정 참조 보존)
--        - team / team_id 는 초대 invitations.team_name 으로 보정
--        - safety_inspections 는 회사에 이미 같은 (elevator_id, inspct_de) 이력이 있으면
--          개인 쪽 중복 행을 건너뛴다 (유니크 충돌 방지)
--    · invitations.used_count + 1
--    · 마지막에 users 행을
--        account_type='company' · subscription_plan='company' ·
--        subscription_status='active' · company_id = 초대 회사 ·
--        company_display_name = 초대 회사명 · team = 초대 팀명 · role='member'
--      로 갱신
--    · 함수는 호출 한 번이 한 트랜잭션이다 — 중간에 예외가 나면 전부 자동 롤백.
--    · SECURITY DEFINER 함수 안에서만 동작한다.
--      (클라이언트 update 로는 "users.company_id 를 바꾸는 순간 RLS 경계" 때문에
--       이관이 불가능하다. 함수 소유자 권한으로 9개 테이블 갱신 + users 행 갱신을
--       한 번에 처리하고, 실행 권한은 authenticated 에게만 준다.)
--
--  선행 조건
--   · 1·2단계 마이그레이션(supabase/migration_personal_company.sql)을 먼저 실행하는 것을 권장.
--     (users.account_type 컬럼이 없어도 이 파일 0) 이 추가한다)
--   · invitations · users · 9개 테이블은 기존 스키마 그대로 사용한다 (컬럼 추가 없음).
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 0) users.account_type — 1·2단계와 동일 (없을 때만 · 기존 행은 'company')
-- ────────────────────────────────────────────────────────────────────────
alter table public.users
  add column if not exists account_type text not null default 'company';


-- ────────────────────────────────────────────────────────────────────────
-- 1) 개인 → 회사 초대코드 합류 RPC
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
  --    · account_type = 'personal'  또는  subscription_plan in ('personal','pro')
  --    · 기존 회사 계정(동성엘리베이터 등, account_type='company' · plan='company'/'trial')은 차단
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

  v_new  := v_inv.company_id::text;
  v_old  := coalesce(v_user.company_id::text, '');
  v_team := coalesce(v_inv.team_name, '');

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
  --    · company_id 컬럼이 uuid 든 text 든 되도록 EXECUTE + %L(문자열 리터럴) 로 대입한다.
  --    · 필터도 company_id::text = v_old 로 맞춘다.
  if v_move and v_old <> '' then

    -- quotes — [실DB 스키마 보정] 이 DB의 public.quotes 에는 company_id 컬럼이 없다.
    --   (RLS: quotes_auth — site_id IN (내 회사 현장) 경유. 원본 파일의 company_id update 는 42703 오류로 전체 롤백됨)
    --   → 견적의 회사 이관은 아래 sites.company_id 변경으로 자동으로 따라오고,
    --     여기서는 team_id 만 초대 팀명으로 보정한다.
    --   ※ sites 를 옮기기 전에 실행해야 '내 개인 현장(sites.company_id = v_old)'으로 내 견적을 정확히 찾을 수 있다.
    execute format(
      'update public.quotes set team_id = %L
        where created_by::text = %L
           or site_id in (select id from public.sites where company_id::text = %L)',
      v_team, v_uid, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{quotes}', to_jsonb(v_cnt));


    -- sites — team 을 초대 팀명으로 보정 (개인 현장은 team='')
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

    -- fault_reports — team 보정 (개인 기록은 team='')
    execute format(
      'update public.fault_reports set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{fault_reports}', to_jsonb(v_cnt));

    -- material_requests — team 보정 (개인 기록은 team is null)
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

    -- schedule_events — team 보정 (elevator_id · day_plans[].ids 는 호기 id 를 유지하므로 그대로)
    execute format(
      'update public.schedule_events set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{schedule_events}', to_jsonb(v_cnt));

    -- safety_inspections — 중복 안전 처리
    --   대상 회사에 이미 같은 (elevator_id, inspct_de) 검사이력이 있으면 개인 쪽 중복 행을
    --   먼저 삭제(건너뜀)한 뒤 나머지만 company_id 를 옮긴다.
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
  --    · company_id 컬럼이 uuid 든 text 든 되도록 EXECUTE + %L 로 갱신
  --    · subscription 컬럼 타입(jsonb / json / text)에 맞춰 값 형태를 고른다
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

  execute format(
    'update public.users set
       account_type         = ''company'',
       subscription_plan    = ''company'',
       subscription_status  = ''active'',
       company_id           = %L,
       company_display_name = %L,
       team                 = %L,
       role                 = ''member'',
       joined_at            = %L::timestamptz,
       updated_at           = %L::timestamptz%s
     where id::text = %L',
    v_new, coalesce(v_inv.company_display_name, ''), v_team, v_now, v_now, v_sub_sql, v_uid);

  return jsonb_build_object(
    'ok', true,
    'already_member', false,
    'company_id', v_new,
    'company_display_name', coalesce(v_inv.company_display_name, ''),
    'team', v_team,
    'move_data', v_move,
    'moved', v_moved,
    'safety_duplicates_skipped', v_dup_safety
  );
end;
$$;


-- ────────────────────────────────────────────────────────────────────────
-- 2) 실행 권한 — 로그인 사용자(authenticated)만. anon / public 은 차단.
-- ────────────────────────────────────────────────────────────────────────
revoke all on function public.lf_personal_join_company(text, boolean) from public, anon;
grant execute on function public.lf_personal_join_company(text, boolean) to authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 3) PostgREST 스키마 캐시 새로고침 — 새 RPC 가 앱에서 바로 보이도록
-- ────────────────────────────────────────────────────────────────────────
notify pgrst, 'reload schema';


-- 확인용 (선택 — 따로 실행해 결과를 눈으로 확인)
-- select p.proname, pg_get_function_arguments(p.oid), p.prosecdef
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public' and p.proname = 'lf_personal_join_company';
-- select grantee, privilege_type
--   from information_schema.routine_privileges
--  where routine_schema = 'public' and routine_name = 'lf_personal_join_company';
