-- ============================================================
-- supabase/migration_expense_addon.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 현장 경비 · 영수증 청구 애드온 (회사별 전용 메뉴 · 기본 OFF)
--
--  · 신규 테이블 1개: public.expense_claims
--      영수증 1장 = 청구 1행. 회사·작성자·사용일·항목·결제수단·금액·현장(선택)·메모·영수증 사진 경로
--      + 상태(pending/approved/rejected) · 반려 사유 · 처리자/시각 · timestamps
--      항목: parking(주차비) · fuel(주유비) · supply(소모품·자재) · meal(식대) · etc(기타)
--      결제수단: corp(법인카드) · personal(개인카드) · cash(현금)
--  · 영수증 사진: 비공개 Storage 버킷 expense-receipts (public=false)
--      경로 규칙 {company_id}/{user_id}/{uuid}.{ext} · 회사/본인(관리자는 회사 전체)만 읽기 · 본인만 올리기
--      (읽기는 서명 URL 로만 · 공개 URL 없음)
--  · RLS 엄격 적용 (expense_claims)
--      - anon 전권 차단 (revoke all · authenticated 만 select/insert/update/delete)
--      - 조회: 같은 회사 + (본인 또는 회사 admin) · super_admin
--      - 등록/수정: 본인 · 대기(pending) 상태만 · '회사 스위치(addons.expense)가 ON' 일 때만
--          → 플래그 OFF 회사는 DB 에서도 쓰기 차단(42501)
--      - 삭제(청구 취소): 본인 · 대기(pending) 상태만 · 애드온 ON 회사만
--      - 승인/반려: 회사 admin(또는 super_admin) · 애드온 ON 회사만 · 반려는 사유 필수(CHECK + 정책)
--      - 대리접속 read_only RESTRICTIVE 2개 부착 (lf_imp_block_writes / lf_imp_block_delete)
--  · lf_admin_update_company_feature_flags RPC 교체 — addons.attendance 와 addons.expense 를
--      서로 덮어쓰지 않고 보존/저장 (키별 독립: 요청에 없는 키는 기존 값 유지 · 기존 감사 로그 그대로)
--  · 기존 테이블·기존 행 변경 0 · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_expense_addon.sql
--  · 클라이언트: lib/expense.ts · lib/featureFlags.ts · app/expense/page.tsx · app/expense/admin/page.tsx ·
--                components/expense/* · components/TabBar.tsx · components/admin/CompanyFeatureFlagsPanel.tsx
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블 — 영수증 1장 = 청구 1행
-- ─────────────────────────────────────────────
create table if not exists public.expense_claims (
  id            uuid primary key default gen_random_uuid(),
  company_id    text not null,
  user_id       text not null,
  user_name     text not null default '',
  spent_on      date not null,
  category      text not null,
  pay_method    text not null,
  amount        integer not null,
  site_id       text,
  site_name     text,
  memo          text,
  receipt_path  text not null,
  status        text not null default 'pending',
  reject_reason text,
  decided_by    text,
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint expense_claims_category_chk check (category in ('parking', 'fuel', 'supply', 'meal', 'etc')),
  constraint expense_claims_pay_method_chk check (pay_method in ('corp', 'personal', 'cash')),
  constraint expense_claims_amount_chk check (amount > 0 and amount <= 5000000),
  constraint expense_claims_status_chk check (status in ('pending', 'approved', 'rejected')),
  constraint expense_claims_memo_len check (memo is null or char_length(memo) <= 40),
  constraint expense_claims_user_name_len check (char_length(user_name) <= 60),
  constraint expense_claims_receipt_path_len check (char_length(receipt_path) between 1 and 400),
  constraint expense_claims_reject_reason_len check (reject_reason is null or char_length(reject_reason) <= 80),
  -- 반려는 사유 필수 · 반려가 아니면 사유 없음
  constraint expense_claims_reject_reason_chk check (
    (status = 'rejected' and reject_reason is not null and char_length(btrim(reject_reason)) >= 1)
    or (status <> 'rejected' and reject_reason is null)
  ),
  -- 승인/반려는 처리자·처리시각이 반드시 있고, 대기 상태에는 처리 흔적이 없다
  constraint expense_claims_decision_chk check (
    (status = 'pending' and decided_by is null and decided_at is null)
    or (status in ('approved', 'rejected') and decided_by is not null and decided_at is not null)
  )
);

comment on table public.expense_claims is
  '현장 경비·영수증 청구 애드온(기본 OFF · companies.feature_flags.addons.expense) — 영수증 1장 = 청구 1행. 항목 parking/fuel/supply/meal/etc · 결제수단 corp/personal/cash · 상태 pending/approved/rejected · 반려 시 reject_reason 필수. RLS: 본인·회사 admin 조회 / 본인 등록·수정·취소(대기 상태만) / 회사 admin 승인·반려 / 애드온 ON 회사만 쓰기';

create index if not exists expense_claims_company_spent_idx
  on public.expense_claims (company_id, spent_on desc);
create index if not exists expense_claims_company_status_idx
  on public.expense_claims (company_id, status);
create index if not exists expense_claims_company_user_spent_idx
  on public.expense_claims (company_id, user_id, spent_on desc);

-- ─────────────────────────────────────────────
-- 2) updated_at 자동 갱신 트리거
-- ─────────────────────────────────────────────
create or replace function public.lf_expense_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function public.lf_expense_touch_updated_at() from public, anon;

drop trigger if exists trg_expense_claims_touch on public.expense_claims;
create trigger trg_expense_claims_touch
  before update on public.expense_claims
  for each row execute function public.lf_expense_touch_updated_at();

-- ─────────────────────────────────────────────
-- 3) 애드온 ON 판별 헬퍼 — RLS 정책에서 companies.feature_flags 를 안전하게 읽는다(SECURITY DEFINER)
--    · false 기본값 · addons.expense 가 JSON true 일 때만 true
-- ─────────────────────────────────────────────
create or replace function public.lf_expense_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select (c.feature_flags -> 'addons' ->> 'expense') = 'true'
       from public.companies c where c.id = p_company_id),
    false
  );
$fn$;
revoke all on function public.lf_expense_enabled(text) from public, anon;
grant execute on function public.lf_expense_enabled(text) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 4) RLS — 엄격 정책 (expense_claims)
-- ─────────────────────────────────────────────
alter table public.expense_claims enable row level security;

drop policy if exists expense_select_company   on public.expense_claims;
drop policy if exists expense_insert_own       on public.expense_claims;
drop policy if exists expense_update_own       on public.expense_claims;
drop policy if exists expense_update_admin     on public.expense_claims;
drop policy if exists expense_delete_own       on public.expense_claims;
drop policy if exists lf_imp_block_writes      on public.expense_claims;
drop policy if exists lf_imp_block_delete      on public.expense_claims;

-- 조회: 같은 회사 + (본인 또는 회사 admin) · super_admin
create policy expense_select_company on public.expense_claims
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and (user_id = auth.uid()::text or public.is_company_admin())
    )
  );

-- 등록: 같은 회사 · 본인 · 애드온 ON 회사만 · 대기 상태로만 · super_admin
create policy expense_insert_own on public.expense_claims
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and public.lf_expense_enabled(company_id)
      and status = 'pending'
      and decided_by is null and decided_at is null and reject_reason is null
    )
  );

-- 수정(본인 · 대기 상태만): 대기 중인 청구만 고칠 수 있고, 고친 뒤에도 대기 상태여야 한다
create policy expense_update_own on public.expense_claims
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and status = 'pending'
      and public.lf_expense_enabled(company_id)
    )
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and public.lf_expense_enabled(company_id)
      and status = 'pending'
      and decided_by is null and decided_at is null and reject_reason is null
    )
  );

-- 수정(회사 admin 승인·반려): 같은 회사 admin · 애드온 ON 회사만 · 처리자/시각 기록 · 반려는 사유 필수
create policy expense_update_admin on public.expense_claims
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_expense_enabled(company_id)
    )
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_expense_enabled(company_id)
      and status in ('approved', 'rejected')
      and decided_by = auth.uid()::text
      and decided_at is not null
      and (status = 'approved' or (reject_reason is not null and char_length(btrim(reject_reason)) >= 1))
    )
  );

-- 삭제(본인 청구 취소): 대기 상태만 · 애드온 ON 회사만
create policy expense_delete_own on public.expense_claims
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and user_id = auth.uid()::text
      and status = 'pending'
      and public.lf_expense_enabled(company_id)
    )
  );

-- 대리접속('이 회사로 보기') 읽기 전용 강제 — 다른 업무 테이블과 동일하게 RESTRICTIVE 2개 부착
create policy lf_imp_block_writes on public.expense_claims
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.expense_claims
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 5) 권한 — anon 전권 차단 · authenticated 는 select/insert/update/delete (RLS 가 범위 제한)
-- ─────────────────────────────────────────────
revoke all on table public.expense_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.expense_claims to authenticated;
grant all on table public.expense_claims to service_role;

-- ─────────────────────────────────────────────
-- 6) 영수증 사진 저장소 — 비공개 버킷 expense-receipts
--    · public = false (공개 URL 없음 · 서명 URL 로만 읽기)
--    · 경로 규칙: {company_id}/{user_id}/{uuid}.{ext}
--    · RLS(storage.objects): 같은 회사 + (본인 폴더 또는 회사 admin) 읽기 · 본인 폴더만 쓰기/지우기 · 애드온 ON 회사만
-- ─────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expense-receipts', 'expense-receipts', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

drop policy if exists "expense_receipts_select" on storage.objects;
drop policy if exists "expense_receipts_insert" on storage.objects;
drop policy if exists "expense_receipts_delete" on storage.objects;

create policy "expense_receipts_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and ((storage.foldername(name))[2] = auth.uid()::text or public.is_company_admin())
      )
    )
  );

create policy "expense_receipts_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'expense-receipts'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and (storage.foldername(name))[2] = auth.uid()::text
        and public.lf_expense_enabled(public.my_company_id())
      )
    )
  );

create policy "expense_receipts_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and (storage.foldername(name))[2] = auth.uid()::text
        and public.lf_expense_enabled(public.my_company_id())
      )
    )
  );

-- ─────────────────────────────────────────────
-- 7) 운영자 콘솔 스위치 RPC 갱신 — companies.feature_flags.addons.{attendance, expense}
--    · 기존 함수(2027-01-01 · migration_attendance_addon.sql)와 같은 시그니처·감사 로그
--    · p_flags.addons.<키> === true 만 ON (그 외 OFF)
--    · 키별 독립: p_flags.addons 에 없는 키는 기존 값을 보존한다
--        (출퇴근 스위치를 저장해도 경비 스위치는 그대로 · 반대도 그대로)
--      p_flags 에 addons 키 자체가 없으면 둘 다 기존 값 보존
--    · 알 수 없는 addons 하위 키가 있어도 함께 보존한다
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

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────
-- 8) 적용 확인 (읽기 전용)
-- ─────────────────────────────────────────────
select 'tbl_expense_claims' as k,
       (select count(1)::text from information_schema.tables
         where table_schema = 'public' and table_name = 'expense_claims') as v,
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position)
          from information_schema.columns
         where table_schema = 'public' and table_name = 'expense_claims') as v2
union all
select 'rls_on', (select relrowsecurity::text from pg_class
                   where relnamespace = 'public'::regnamespace and relname = 'expense_claims'), null
union all
select 'policies', (select count(1)::text from pg_policies
                     where schemaname = 'public' and tablename = 'expense_claims'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'public' and tablename = 'expense_claims')
union all
select 'grants_anon', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name = 'expense_claims' and grantee = 'anon'), 'none'), null
union all
select 'grants_auth', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name = 'expense_claims' and grantee = 'authenticated'), 'none'), null
union all
select 'fn_lf_expense_enabled', (select count(1)::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_expense_enabled'), null
union all
select 'fn_lf_admin_update_company_feature_flags', (select count(1)::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags'),
       (select (prosrc like '%expense%' and prosrc like '%attendance%')::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags' limit 1)
union all
select 'bucket_expense_receipts', (select count(1)::text from storage.buckets where id = 'expense-receipts'),
       (select 'public=' || public::text || ' limit=' || coalesce(file_size_limit::text, '-')
          from storage.buckets where id = 'expense-receipts')
union all
select 'storage_policies', (select count(1)::text from pg_policies
                     where schemaname = 'storage' and tablename = 'objects' and policyname like 'expense_receipts_%'),
       (select string_agg(policyname || '[' || cmd || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'expense_receipts_%')
union all
select 'companies_flags', (select count(1)::text from public.companies),
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'expense') = 'true', false))::text || ' ON(expense) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'attendance') = 'true', false))::text || ' ON(attendance)'
union all
select 'rows_expense_claims', (select count(1)::text from public.expense_claims), null
union all
select 'audit_logs', (select count(1)::text from public.admin_audit_logs), null
union all
select 'users_sites_leave', (select count(1)::text from public.users) || ' / ' ||
       (select count(1)::text from public.sites) || ' / ' || (select count(1)::text from public.leave_requests), null
order by 1;
