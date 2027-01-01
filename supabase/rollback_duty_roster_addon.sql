-- ============================================================
-- supabase/rollback_duty_roster_addon.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- 61단계(근무표 · 숙직표 애드온) 되돌리기 — 테이블·함수·정책 제거 + 운영자 콘솔 RPC 를 60단계 버전으로 복원
--
--  ※ 되돌리면 duty_roster_* 네 테이블의 저장 내용(근무표·교대 요청·설정·이력)도 함께 사라진다.
--     필요하면 0) 백업 SELECT 결과를 먼저 보관할 것.
--  ※ 회사 스위치 companies.feature_flags.addons.dutyRoster 는 기본 OFF 이므로 보통 지울 필요가 없다.
--     (선택) 5) 에서 addons 키의 'dutyRoster' 만 빼는 SQL 을 주석으로 제공한다.
-- ============================================================

-- 0) 백업 (읽기 전용) ─────────────────────────────────────
select 'backup_rows' as k,
       (select count(1)::text from public.duty_roster_entries) as entries,
       (select count(1)::text from public.duty_swap_requests) as requests,
       (select count(1)::text from public.duty_roster_settings) as settings,
       (select count(1)::text from public.duty_roster_logs) as logs,
       (select coalesce(string_agg(id || ' | ' || coalesce(feature_flags::text, '{}'), ' || ' order by id), '(none)')
          from public.companies) as companies_flags;

-- 1) 트리거 제거 ────────────────────────────────────────
drop trigger if exists trg_duty_swap_guard on public.duty_swap_requests;
drop trigger if exists trg_duty_swap_requests_touch on public.duty_swap_requests;
drop trigger if exists trg_duty_roster_entries_touch on public.duty_roster_entries;

-- 2) 함수 제거 ──────────────────────────────────────────
drop function if exists public.lf_resolve_fault_recipients(text, timestamptz);
drop function if exists public.lf_resolve_duty_swap(uuid, text);
drop function if exists public.lf_duty_swap_guard();
drop function if exists public.lf_duty_roster_touch_updated_at();
drop function if exists public.lf_duty_roster_enabled(text);

-- 3) 테이블 제거 (정책·인덱스·행 함께 삭제) ────────────────
drop table if exists public.duty_roster_logs;
drop table if exists public.duty_roster_settings;
drop table if exists public.duty_swap_requests;
drop table if exists public.duty_roster_entries;

-- 4) 운영자 콘솔 스위치 RPC — 60단계(attendance + expense + tbm) 버전으로 복원 ─────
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

  -- addons (전용 메뉴 애드온 · 기본 OFF) — 키별 독립 보존
  --   · 기존 값에서 attendance / expense / tbm 을 읽어 두고
  --   · p_flags.addons 가 객체면: 요청에 '있는 키'만 갱신(JSON true 만 ON) · 없는 키는 기존 값 유지
  --   · p_flags.addons 가 없으면 셋 다 기존 값 유지 · 객체가 아니면 셋 다 OFF
  v_addons_prev := case when jsonb_typeof(v_before -> 'addons') = 'object' then v_before -> 'addons' else '{}'::jsonb end;
  v_att_on := coalesce((v_addons_prev ->> 'attendance') = 'true', false);
  v_exp_on := coalesce((v_addons_prev ->> 'expense') = 'true', false);
  v_tbm_on := coalesce((v_addons_prev ->> 'tbm') = 'true', false);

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
    else
      v_att_on := false;
      v_exp_on := false;
      v_tbm_on := false;
    end if;
  end if;

  v_addons_next := v_addons_prev || jsonb_build_object('attendance', v_att_on, 'expense', v_exp_on, 'tbm', v_tbm_on);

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

-- 5) (선택) companies.feature_flags.addons 에서 'dutyRoster' 키만 제거
--    · 지금은 전 회사 OFF 라 값이 없거나 false 로 남는다. 굳이 지우지 않아도 기존 동작과 같다.
-- update public.companies
--    set feature_flags = jsonb_set(feature_flags, '{addons}', coalesce(feature_flags -> 'addons', '{}'::jsonb) - 'dutyRoster')
--  where feature_flags -> 'addons' ? 'dutyRoster';

notify pgrst, 'reload schema';

-- 6) 확인 (읽기 전용) ────────────────────────────────────
select 'tables_left' as k,
       (select count(1)::text from information_schema.tables
         where table_schema = 'public'
           and table_name in ('duty_roster_entries', 'duty_swap_requests', 'duty_roster_settings', 'duty_roster_logs')) as v,
       (select count(1)::text from pg_proc
         where pronamespace = 'public'::regnamespace
           and proname in ('lf_duty_roster_enabled', 'lf_duty_swap_guard', 'lf_duty_roster_touch_updated_at', 'lf_resolve_duty_swap', 'lf_resolve_fault_recipients'))::text as fn_left,
       (select (prosrc like '%tbm%' and prosrc not like '%dutyRoster%')::text from pg_proc
         where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags' limit 1) as rpc_restored;
