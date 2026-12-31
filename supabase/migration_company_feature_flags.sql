-- ============================================================
-- supabase/migration_company_feature_flags.sql   (2026-12-31 · jeaxgivmcvfoungwcxau)
-- LiftField 회사별 전용 메뉴 · 기능 스위치 (feature flags) — 운영자 콘솔 A안
--
--  · companies.feature_flags jsonb not null default '{}'::jsonb
--      기존 행 그대로 보존 · default '{}' = 기본 메뉴 10종 전부 ON · 전용 메뉴 애드온 OFF
--      { hiddenMenus?: string[], customAddonEnabled?: boolean, customMenus?: { id, label }[] }
--  · lf_admin_update_company_feature_flags(p_company_id text, p_flags jsonb, p_reason text)
--      SECURITY DEFINER · lf_is_super_admin() 검증 · 사유 2자 이상
--      → companies.feature_flags 갱신(값 검증·정규화)
--      → admin_audit_logs 에 action 'company.feature_flags.update' · before/after 기록
--        (companies AFTER 트리거 lf_admin_audit_change 는 lf.audit_skip='1' 로 중복 기록을 건너뛴다)
--  · 기존 테이블·기존 행 변경 0 (컬럼 1개 추가 + 함수 1개 추가) · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_company_feature_flags.sql
--  · 클라이언트: lib/featureFlags.ts · components/admin/CompanyFeatureFlagsPanel.tsx · components/TabBar.tsx
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 컬럼 추가 (기존 행 보존 · 기본값 '{}' = 전부 ON)
-- ─────────────────────────────────────────────
alter table public.companies
  add column if not exists feature_flags jsonb not null default '{}'::jsonb;

comment on column public.companies.feature_flags is
  '회사별 전용 메뉴·기능 스위치 — { hiddenMenus?: string[], customAddonEnabled?: boolean, customMenus?: {id,label}[] }. ''{}'' = 기본 메뉴 10종 전부 ON · 애드온 OFF. 쓰기는 lf_admin_update_company_feature_flags RPC 만';

-- ─────────────────────────────────────────────
-- 1-2) super_admin SELECT 정책 — 운영자 콘솔이 회사별 스위치 값을 읽을 수 있게
--      실DB companies RLS: companies_auth [ALL] ((id = my_company_id()) OR (owner_uid = auth.uid()::text))
--      → super_admin(company_id='__system__')은 companies 행을 못 읽어 값이 기본값으로만 보임
--      → PERMISSIVE SELECT 정책 1개 추가(기존 정책은 그대로 — OR 로 합쳐짐 · super_admin 에게만 SELECT)
-- ─────────────────────────────────────────────
drop policy if exists companies_select_super_admin on public.companies;
create policy companies_select_super_admin
  on public.companies for select to authenticated
  using (public.lf_is_super_admin());

-- ─────────────────────────────────────────────
-- 2) 래퍼 RPC — super_admin 확인 · 사유 필수 · 값 검증 · 감사 로그(before/after)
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

  v_after := jsonb_build_object(
    'hiddenMenus', to_jsonb(v_hidden),
    'customAddonEnabled', v_addon,
    'customMenus', v_custom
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

-- 적용 확인 (읽기 전용)
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'companies' and column_name = 'feature_flags';
select proname, prosecdef, prorettype::regtype as returns
  from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags';
select count(*) as companies_rows,
       count(*) filter (where feature_flags = '{}'::jsonb) as default_flags_rows
  from public.companies;
select policyname, cmd, roles::text, qual
  from pg_policies
 where schemaname = 'public' and tablename = 'companies'
 order by policyname;
