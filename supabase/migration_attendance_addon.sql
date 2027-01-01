-- ============================================================
-- supabase/migration_attendance_addon.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 출퇴근 관리 애드온 (회사별 전용 메뉴 · 기본 OFF)
--
--  · 신규 테이블 1개: public.attendance_records
--      하루 1행 (company_id, user_id, work_date) UNIQUE — 출근 시 INSERT · 퇴근 시 UPDATE
--      좌표/정확도/주소/현장/거리/직출·직퇴 + 메모. GPS 원본 좌표는 서버(DB)에만 저장
--  · RLS 엄격 적용
--      - anon 전권 차단 (revoke all · authenticated 만 select/insert/update)
--      - 같은 company_id 안에서: 본인 행 조회/등록/수정 · 회사 admin 은 전체 조회
--      - INSERT/UPDATE 는 '회사 스위치(addons.attendance)가 ON' 일 때만 허용 → 플래그 OFF 회사는 DB 에서도 쓰기 차단
--      - super_admin: 기존 대리접속 read_only RESTRICTIVE 정책(lf_imp_block_writes / lf_imp_block_delete) 2개 부착
--      - DELETE 정책 없음 (기록 삭제 불가 · service_role 만)
--  · lf_admin_update_company_feature_flags RPC 를 교체 — companies.feature_flags.addons.attendance 보존/저장
--      (기존 감사 로그 company.feature_flags.update 그대로 · addons 키가 빠진 요청은 기존 값 유지)
--  · 기존 테이블·기존 행 변경 0 · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_attendance_addon.sql
--  · 클라이언트: lib/attendance.ts · lib/attendanceGeo.ts · lib/featureFlags.ts ·
--                app/attendance/page.tsx · app/attendance/admin/page.tsx · components/TabBar.tsx ·
--                components/admin/CompanyFeatureFlagsPanel.tsx
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블 (하루 1행 · UNIQUE company_id + user_id + work_date)
-- ─────────────────────────────────────────────
create table if not exists public.attendance_records (
  id             uuid primary key default gen_random_uuid(),
  company_id     text not null,
  user_id        text not null,
  work_date      date not null,
  clock_in_at    timestamptz,
  clock_out_at   timestamptz,
  in_lat         double precision,
  in_lng         double precision,
  in_accuracy    double precision,
  in_address     text,
  in_site_id     text,
  in_site_name   text,
  in_distance_m  integer,
  in_is_direct   boolean not null default false,
  out_lat        double precision,
  out_lng        double precision,
  out_accuracy   double precision,
  out_address    text,
  out_site_id    text,
  out_site_name  text,
  out_distance_m integer,
  out_is_direct  boolean not null default false,
  memo           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint attendance_records_company_user_date_key unique (company_id, user_id, work_date),
  constraint attendance_records_memo_len check (memo is null or char_length(memo) <= 200),
  constraint attendance_records_accuracy_chk check (
    (in_accuracy is null or in_accuracy >= 0) and (out_accuracy is null or out_accuracy >= 0)
  ),
  constraint attendance_records_distance_chk check (
    (in_distance_m is null or in_distance_m >= 0) and (out_distance_m is null or out_distance_m >= 0)
  )
);

comment on table public.attendance_records is
  '출퇴근 관리 애드온(기본 OFF · companies.feature_flags.addons.attendance) — 하루 1행(company_id, user_id, work_date UNIQUE). 출근 INSERT · 퇴근 UPDATE. 지각 기준 08:30 KST · 현장 반경 200m. RLS: 본인 조회/등록/수정 · 회사 admin 전체 조회 · 애드온 ON 회사만 쓰기';

create index if not exists attendance_records_company_date_idx
  on public.attendance_records (company_id, work_date);
create index if not exists attendance_records_company_user_date_idx
  on public.attendance_records (company_id, user_id, work_date);

-- ─────────────────────────────────────────────
-- 2) updated_at 자동 갱신 트리거
-- ─────────────────────────────────────────────
create or replace function public.lf_attendance_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function public.lf_attendance_touch_updated_at() from public, anon;

drop trigger if exists trg_attendance_records_touch on public.attendance_records;
create trigger trg_attendance_records_touch
  before update on public.attendance_records
  for each row execute function public.lf_attendance_touch_updated_at();

-- ─────────────────────────────────────────────
-- 3) 애드온 ON 판별 헬퍼 — RLS 정책에서 companies.feature_flags 를 안전하게 읽는다(SECURITY DEFINER)
--    · false 기본값 · addons.attendance 가 JSON true 일 때만 true
-- ─────────────────────────────────────────────
create or replace function public.lf_attendance_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select (c.feature_flags -> 'addons' ->> 'attendance') = 'true'
       from public.companies c where c.id = p_company_id),
    false
  );
$fn$;
revoke all on function public.lf_attendance_enabled(text) from public, anon;
grant execute on function public.lf_attendance_enabled(text) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 4) RLS — 엄격 정책
-- ─────────────────────────────────────────────
alter table public.attendance_records enable row level security;

drop policy if exists attendance_select_company on public.attendance_records;
drop policy if exists attendance_insert_own     on public.attendance_records;
drop policy if exists attendance_update_own     on public.attendance_records;
drop policy if exists lf_imp_block_writes       on public.attendance_records;
drop policy if exists lf_imp_block_delete       on public.attendance_records;

-- 조회: 같은 회사 + (본인 또는 회사 admin) · super_admin
create policy attendance_select_company on public.attendance_records
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and (user_id = auth.uid()::text or public.is_company_admin())
    )
  );

-- 등록: 같은 회사 · 본인 · 애드온 ON 회사만 · super_admin
create policy attendance_insert_own on public.attendance_records
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and public.lf_attendance_enabled(company_id)
    )
  );

-- 수정(퇴근 기록): 같은 회사 · 본인 · 애드온 ON 회사만 · super_admin
create policy attendance_update_own on public.attendance_records
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (company_id = public.my_company_id() and user_id = auth.uid()::text)
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and public.lf_attendance_enabled(company_id)
    )
  );

-- 대리접속('이 회사로 보기') 읽기 전용 강제 — 다른 업무 테이블과 동일하게 RESTRICTIVE 2개 부착
create policy lf_imp_block_writes on public.attendance_records
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.attendance_records
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 5) 권한 — anon 전권 차단 · authenticated 는 select/insert/update 만 (DELETE 정책 없음)
-- ─────────────────────────────────────────────
revoke all on table public.attendance_records from public, anon, authenticated;
grant select, insert, update on table public.attendance_records to authenticated;
grant all on table public.attendance_records to service_role;

-- ─────────────────────────────────────────────
-- 6) 운영자 콘솔 스위치 RPC 갱신 — companies.feature_flags.addons.attendance
--    · 기존 함수(2026-12-31 · migration_company_feature_flags.sql)와 같은 시그니처·감사 로그
--    · p_flags.addons.attendance === true 만 ON (그 외 OFF)
--    · p_flags 에 addons 키가 없으면 기존 값을 보존한다(구버전 클라이언트가 켜 둔 스위치를 끄지 않게)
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
  v_att_prev    boolean := false;
  v_att_on      boolean := false;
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

  -- addons.attendance (전용 메뉴 애드온 · 기본 OFF)
  --   · p_flags.addons 가 객체면 그 값(JSON true 만 ON) · addons 키가 없으면 기존 값 보존
  v_att_prev := coalesce((v_before -> 'addons' ->> 'attendance') = 'true', false);
  if p_flags ? 'addons' then
    if jsonb_typeof(p_flags -> 'addons') = 'object' then
      v_att_on := coalesce((p_flags -> 'addons' ->> 'attendance') = 'true', false);
    else
      v_att_on := false;
    end if;
  else
    v_att_on := v_att_prev;
  end if;

  v_after := jsonb_build_object(
    'hiddenMenus', to_jsonb(v_hidden),
    'customAddonEnabled', v_addon,
    'customMenus', v_custom,
    'addons', jsonb_build_object('attendance', v_att_on)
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
-- 7) 적용 확인 (읽기 전용)
-- ─────────────────────────────────────────────
select 'tbl_attendance_records' as k,
       (select count(1)::text from information_schema.tables
         where table_schema = 'public' and table_name = 'attendance_records') as v,
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position)
          from information_schema.columns
         where table_schema = 'public' and table_name = 'attendance_records') as v2
union all
select 'rls_on', (select relrowsecurity::text from pg_class
                   where relnamespace = 'public'::regnamespace and relname = 'attendance_records'), null
union all
select 'policies', (select count(1)::text from pg_policies
                     where schemaname = 'public' and tablename = 'attendance_records'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'public' and tablename = 'attendance_records')
union all
select 'grants_anon', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name = 'attendance_records' and grantee = 'anon'), 'none'), null
union all
select 'grants_auth', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name = 'attendance_records' and grantee = 'authenticated'), 'none'), null
union all
select 'fn_lf_attendance_enabled', (select count(1)::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_attendance_enabled'), null
union all
select 'fn_lf_admin_update_company_feature_flags', (select count(1)::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags'),
       (select (prosrc like '%addons%')::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags' limit 1)
union all
select 'companies_flags', (select count(1)::text from public.companies),
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'attendance') = 'true', false))::text || ' ON'
union all
select 'rows_attendance_records', (select count(1)::text from public.attendance_records), null
union all
select 'audit_logs', (select count(1)::text from public.admin_audit_logs), null
union all
select 'users_sites_leave', (select count(1)::text from public.users) || ' / ' ||
       (select count(1)::text from public.sites) || ' / ' || (select count(1)::text from public.leave_requests), null
order by 1;
