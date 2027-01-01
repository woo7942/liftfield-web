-- ============================================================
-- rollback_attendance_addon.sql — 출퇴근 관리 애드온 되돌리기
--   (migration_attendance_addon.sql 의 반대)
--  · 이번에 새로 만든 것만 제거: attendance_records 테이블 · 함수 3개 · RLS 정책
--    + lf_admin_update_company_feature_flags 를 이전 버전(addons 없음 · migration_company_feature_flags.sql 원문)으로 복원
--  · ⚠ attendance_records 에 저장된 출퇴근 기록은 테이블과 함께 사라진다.
--      필요하면 먼저 아래 0) SELECT 결과를 복사해 둔다.
--  · ⚠ companies.feature_flags.addons.attendance 값은 남는다(무시됨 — 이전 버전 RPC 는 addons 를 저장하지 않는다).
--      깔끔히 지우려면 4) 의 UPDATE 주석을 참고(필요한 회사만 직접).
--  · 실행 순서(권장): 앱 코드 revert 를 먼저 배포한 뒤 이 SQL 을 실행
--      → 코드 revert 만으로도 attendance_records 가 없는 DB 에서 기존 화면은 100% 그대로 동작한다(출퇴근 메뉴는 flag OFF 라 노출 0).
-- ============================================================

-- 0) 백업(읽기 전용) — 결과를 복사해 둔다
select count(1) as attendance_rows from public.attendance_records;
select id, coalesce(company_name, name) as company, feature_flags
  from public.companies
 order by id;

-- 1) 트리거 · 함수 제거
drop trigger if exists trg_attendance_records_touch on public.attendance_records;
drop function if exists public.lf_attendance_touch_updated_at();
drop function if exists public.lf_attendance_enabled(text);

-- 2) 테이블 제거 (RLS 정책·인덱스·제약은 테이블과 함께 사라진다)
drop table if exists public.attendance_records;

-- 3) lf_admin_update_company_feature_flags 를 이전 버전(addons 없음)으로 복원 — migration_company_feature_flags.sql 원문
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
begin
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

  select left(coalesce(nullif(btrim(coalesce(company_name, '')), ''), nullif(btrim(coalesce(name, '')), ''), p_company_id), 120),
         coalesce(feature_flags, '{}'::jsonb)
    into v_name, v_before
    from public.companies
   where id = p_company_id
     for update;
  if not found then
    raise exception 'company_not_found: companies 정보가 없는 회사는 메뉴 설정을 저장할 수 없어요.' using errcode = 'P0002';
  end if;

  if p_flags ? 'hiddenMenus' and jsonb_typeof(p_flags -> 'hiddenMenus') = 'array' then
    for v_key in select jsonb_array_elements_text(p_flags -> 'hiddenMenus') loop
      if v_key = any(v_known) and not (v_key = any(v_hidden)) then
        v_hidden := array_append(v_hidden, v_key);
      end if;
    end loop;
  end if;

  v_addon := coalesce((p_flags -> 'customAddonEnabled') = 'true'::jsonb, false);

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

  v_after := jsonb_build_object(
    'hiddenMenus', to_jsonb(v_hidden),
    'customAddonEnabled', v_addon,
    'customMenus', v_custom
  );

  if v_after = coalesce(v_before, '{}'::jsonb) then
    return v_after;
  end if;

  perform set_config('lf.audit_skip', '1', true);
  update public.companies
     set feature_flags = v_after
   where id = p_company_id;
  perform set_config('lf.audit_skip', '', true);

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

-- 4) (선택) companies.feature_flags 에서 addons 키 제거 — 필요할 때만 주석을 풀어 실행
-- update public.companies
--    set feature_flags = feature_flags - 'addons'
--  where feature_flags ? 'addons';

notify pgrst, 'reload schema';

-- 5) 확인 (읽기 전용) — 테이블 0행 · 함수 0행이어야 완전 제거
select table_name from information_schema.tables
 where table_schema = 'public' and table_name = 'attendance_records';
select proname from pg_proc
 where pronamespace = 'public'::regnamespace and proname in ('lf_attendance_enabled', 'lf_attendance_touch_updated_at');
select proname, (prosrc like '%addons%') as has_addons from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags';
select count(1) as companies_rows from public.companies;
