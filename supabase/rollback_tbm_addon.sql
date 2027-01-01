-- ============================================================
-- rollback_tbm_addon.sql — 안전교육 · TBM 일지 + 서명 애드온 되돌리기
--   (migration_tbm_addon.sql 의 반대)
--  · 이번에 새로 만든 것만 제거: tbm_logs · tbm_signatures 테이블 · 함수 5개 · 트리거 · RLS 정책 ·
--    Storage 버킷 tbm-assets(+정책 3)
--    + lf_admin_update_company_feature_flags 를 직전 버전(출퇴근 + 경비 · addons.attendance/expense 만 보존,
--      migration_expense_addon.sql 원문)으로 복원
--  · ⚠ tbm_logs · tbm_signatures 에 저장된 TBM 일지·서명과 Storage 의 현장 사진·서명 PNG 는 함께 사라진다.
--      필요하면 먼저 0) SELECT 결과를 복사해 둔다(사진·서명은 Dashboard > Storage > tbm-assets 에서 내려받기).
--  · ⚠ companies.feature_flags.addons.tbm 값은 남는다(직전 버전 RPC 는 attendance·expense 만 저장한다 —
--      다음 저장 때 addons 에서 tbm 키는 빠진다). 깔끔히 지우려면 5) 의 UPDATE 주석 참고.
--  · 실행 순서(권장): 앱 코드 revert 를 먼저 배포한 뒤 이 SQL 을 실행.
--      → 코드 revert 만으로도 tbm_logs·버킷이 없는 DB 에서 기존 화면(출퇴근·경비 포함)은 100% 그대로 동작한다
--        (TBM 메뉴는 flag OFF 라 노출 0 · 출퇴근·경비 메뉴·기록은 그대로).
-- ============================================================

-- 0) 백업(읽기 전용) — 결과를 복사해 둔다
select count(1) as tbm_log_rows from public.tbm_logs;
select count(1) as tbm_signature_rows from public.tbm_signatures;
select id, coalesce(company_name, name) as company, feature_flags
  from public.companies
 order by id;
select count(1) as tbm_objects from storage.objects where bucket_id = 'tbm-assets';

-- 1) 트리거 · 함수 제거
drop trigger if exists trg_tbm_logs_touch on public.tbm_logs;
drop trigger if exists trg_tbm_signatures_status on public.tbm_signatures;
drop trigger if exists trg_tbm_logs_photo_status on public.tbm_logs;
drop function if exists public.lf_tbm_signatures_status_trg();
drop function if exists public.lf_tbm_logs_photo_status_trg();
drop function if exists public.lf_tbm_refresh_status(uuid);
drop function if exists public.lf_tbm_touch_updated_at();
drop function if exists public.lf_tbm_enabled(text);

-- 2) 테이블 제거 (RLS 정책·인덱스·제약은 테이블과 함께 사라진다 · tbm_signatures 가 먼저)
drop table if exists public.tbm_signatures;
drop table if exists public.tbm_logs;

-- 3) Storage 버킷·정책 제거
drop policy if exists "tbm_assets_select" on storage.objects;
drop policy if exists "tbm_assets_insert" on storage.objects;
drop policy if exists "tbm_assets_delete" on storage.objects;
-- ⚠ 현장 사진·서명 PNG 까지 지우려면 아래 한 줄의 주석을 풀고 실행 (되돌릴 수 없음)
-- delete from storage.objects where bucket_id = 'tbm-assets';
delete from storage.buckets b
 where b.id = 'tbm-assets'
   and not exists (select 1 from storage.objects o where o.bucket_id = 'tbm-assets');

-- 4) lf_admin_update_company_feature_flags 를 직전 버전(출퇴근 + 현장 경비)으로 복원 — migration_expense_addon.sql 원문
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
  --   · 기존 값에서 attendance / expense 를 읽어 두고
  --   · p_flags.addons 가 객체면: 요청에 '있는 키'만 갱신(JSON true 만 ON) · 없는 키는 기존 값 유지
  --   · p_flags.addons 가 없으면 둘 다 기존 값 유지 · 객체가 아니면 둘 다 OFF
  v_addons_prev := case when jsonb_typeof(v_before -> 'addons') = 'object' then v_before -> 'addons' else '{}'::jsonb end;
  v_att_on := coalesce((v_addons_prev ->> 'attendance') = 'true', false);
  v_exp_on := coalesce((v_addons_prev ->> 'expense') = 'true', false);

  if p_flags ? 'addons' then
    if jsonb_typeof(p_flags -> 'addons') = 'object' then
      if (p_flags -> 'addons') ? 'attendance' then
        v_att_on := coalesce((p_flags -> 'addons' ->> 'attendance') = 'true', false);
      end if;
      if (p_flags -> 'addons') ? 'expense' then
        v_exp_on := coalesce((p_flags -> 'addons' ->> 'expense') = 'true', false);
      end if;
    else
      v_att_on := false;
      v_exp_on := false;
    end if;
  end if;

  v_addons_next := v_addons_prev || jsonb_build_object('attendance', v_att_on, 'expense', v_exp_on);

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

-- 5) (선택) companies.feature_flags 에서 addons.tbm 키만 제거 — 필요할 때만 주석을 풀어 실행
-- update public.companies
--    set feature_flags = jsonb_set(
--          feature_flags,
--          '{addons}',
--          coalesce(feature_flags -> 'addons', '{}'::jsonb) - 'tbm',
--          false)
--  where feature_flags ? 'addons';

notify pgrst, 'reload schema';

-- 6) 확인 (읽기 전용) — 테이블 0행 · 함수 0행이어야 완전 제거
select table_name from information_schema.tables
 where table_schema = 'public' and table_name in ('tbm_logs', 'tbm_signatures');
select proname from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('lf_tbm_enabled', 'lf_tbm_refresh_status', 'lf_tbm_touch_updated_at',
                   'lf_tbm_signatures_status_trg', 'lf_tbm_logs_photo_status_trg');
select policyname from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and policyname like 'tbm_assets_%';
select id, public from storage.buckets where id = 'tbm-assets';
select proname,
       (prosrc like '%attendance%') as keeps_attendance,
       (prosrc like '%expense%') as keeps_expense,
       (prosrc like '%tbm%') as touches_tbm
  from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags';
select count(1) as expense_rows from public.expense_claims;
select count(1) as attendance_rows from public.attendance_records;
select count(1) as companies_rows from public.companies;
