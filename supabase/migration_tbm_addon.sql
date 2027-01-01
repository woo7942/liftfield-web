-- ============================================================
-- supabase/migration_tbm_addon.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 안전교육 · TBM 일지 + 서명 애드온 (회사별 전용 메뉴 · 기본 OFF)
--
--  · 신규 테이블 2개:
--      public.tbm_logs        — TBM 일지 1건 (회사·작성자·팀·현장·작업일·작업 내용 한 줄(2~48자)·
--                               안전 체크리스트 5항목(JSON: ppe/loto/fall/zone/share 모두 true)·
--                               현장 사진 경로 배열(0~2장)·상태(done 서명완료 / unsig 미서명 / nophoto 사진누락)·timestamps)
--      public.tbm_signatures  — 참석자별 손글씨 서명 1행 (log_id·회사·참석자 이름/역할·순서·
--                               서명 여부·서명 PNG 스토리지 경로·서명 시각)
--      상태(tbm_logs.status)는 참석자 서명(tbm_signatures)과 현장 사진(photo_paths)에서
--      트리거가 자동으로 다시 계산한다 — 미서명 참석자가 있으면 unsig · 사진 0장이면 nophoto · 모두 충족하면 done
--  · 현장 사진·서명 이미지: 비공개 Storage 버킷 tbm-assets (public=false · 10MB · 이미지 5 MIME)
--      경로 규칙 {company_id}/{user_id}/{uuid}.{ext} · 회사/본인(관리자는 회사 전체)만 읽기 · 본인만 올리기
--      (표시는 서명 URL 600초로만 · 공개 URL 없음)
--  · RLS 엄격 적용 (tbm_logs · tbm_signatures)
--      - anon 전권 차단 (revoke all · authenticated 만 select/insert/update)
--      - 조회: 같은 회사 + (작성자 본인 또는 회사 admin) · super_admin
--      - 등록/수정: 작성자 본인 · '회사 스위치(addons.tbm)가 ON' 일 때만
--          → 플래그 OFF 회사는 DB 에서도 쓰기 차단(42501)
--      - 삭제 정책 없음 (일지 삭제 불가 · service_role 만)
--      - 대리접속 read_only RESTRICTIVE 2개 부착 (lf_imp_block_writes / lf_imp_block_delete)
--  · lf_admin_update_company_feature_flags RPC 교체 — addons.attendance · addons.expense · addons.tbm 을
--      서로 덮어쓰지 않고 보존/저장 (키별 독립: 요청에 없는 키는 기존 값 유지 · 기존 감사 로그 그대로)
--  · 기존 테이블·기존 행 변경 0 · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_tbm_addon.sql
--  · 클라이언트: lib/tbm.ts · lib/featureFlags.ts · app/tbm/page.tsx · app/tbm/admin/page.tsx ·
--                components/tbm/* · components/TabBar.tsx · components/admin/CompanyFeatureFlagsPanel.tsx
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블 — TBM 일지 1건 = tbm_logs 1행 + 참석자 수만큼 tbm_signatures
-- ─────────────────────────────────────────────
create table if not exists public.tbm_logs (
  id            uuid primary key default gen_random_uuid(),
  company_id    text not null,
  writer_id     text not null,
  writer_name   text not null default '',
  team          text not null default '',
  site_id       text,
  site_name     text,
  work_date     date not null,
  content       text not null,
  checks        jsonb not null,
  photo_paths   jsonb not null default '[]'::jsonb,
  status        text not null default 'done',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint tbm_logs_status_chk check (status in ('done', 'unsig', 'nophoto')),
  constraint tbm_logs_content_len check (char_length(btrim(content)) between 2 and 48),
  constraint tbm_logs_team_len check (char_length(team) <= 40),
  constraint tbm_logs_writer_name_len check (char_length(writer_name) <= 60),
  constraint tbm_logs_site_name_len check (site_name is null or char_length(site_name) <= 120),
  -- 안전 체크리스트 5항목 — 모두 JSON boolean true 로 제출된다 (미체크 제출 차단)
  constraint tbm_logs_checks_chk check (
    jsonb_typeof(checks) = 'object'
    and checks @> '{"ppe": true, "loto": true, "fall": true, "zone": true, "share": true}'::jsonb
  ),
  -- 현장 사진 0~2장 — 스토리지 경로 문자열 배열
  constraint tbm_logs_photo_paths_chk check (
    jsonb_typeof(photo_paths) = 'array' and jsonb_array_length(photo_paths) <= 2
  )
);

comment on table public.tbm_logs is
  '안전교육 · TBM 일지 + 서명 애드온(기본 OFF · companies.feature_flags.addons.tbm) — TBM 일지 1건. 체크 5항목(ppe/loto/fall/zone/share 모두 true) · 현장 사진 0~2장 경로 배열 · 상태 done(서명완료)/unsig(미서명)/nophoto(사진누락 — 트리거가 서명·사진에서 자동 계산). RLS: 본인·회사 admin 조회 / 본인 등록·수정(애드온 ON 회사만)';

create index if not exists tbm_logs_company_date_idx
  on public.tbm_logs (company_id, work_date desc);
create index if not exists tbm_logs_company_team_date_idx
  on public.tbm_logs (company_id, team, work_date desc);
create index if not exists tbm_logs_company_writer_date_idx
  on public.tbm_logs (company_id, writer_id, work_date desc);
create index if not exists tbm_logs_company_status_idx
  on public.tbm_logs (company_id, status);

create table if not exists public.tbm_signatures (
  id             uuid primary key default gen_random_uuid(),
  log_id         uuid not null references public.tbm_logs(id) on delete cascade,
  company_id     text not null,
  attendee_name  text not null,
  attendee_role  text not null default '',
  sort_order     integer not null default 0,
  signed         boolean not null default false,
  signature_path text,
  signed_at      timestamptz,
  created_at     timestamptz not null default now(),
  constraint tbm_signatures_name_len check (char_length(btrim(attendee_name)) between 1 and 20),
  constraint tbm_signatures_role_len check (char_length(attendee_role) <= 30),
  constraint tbm_signatures_sort_chk check (sort_order >= 0 and sort_order <= 50),
  -- 서명 완료 = 서명 PNG 경로 + 서명 시각이 반드시 있다 · 미서명 = 둘 다 없다
  constraint tbm_signatures_signed_chk check (
    (signed = false and signature_path is null and signed_at is null)
    or (signed = true and signature_path is not null
        and char_length(signature_path) between 1 and 400 and signed_at is not null)
  )
);

comment on table public.tbm_signatures is
  'TBM 일지 참석자 손글씨 서명 — 일지 1건(log_id)에 참석자 수만큼 1행. 서명 PNG 는 비공개 버킷 tbm-assets 에 저장하고 경로만 보관. RLS: 본인(작성자)·회사 admin 조회 / 작성자 본인 등록·수정(애드온 ON 회사만)';

create index if not exists tbm_signatures_log_idx
  on public.tbm_signatures (log_id, sort_order);
create index if not exists tbm_signatures_company_idx
  on public.tbm_signatures (company_id);

-- ─────────────────────────────────────────────
-- 2) updated_at 자동 갱신 · 상태 자동 계산 트리거
-- ─────────────────────────────────────────────
create or replace function public.lf_tbm_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function public.lf_tbm_touch_updated_at() from public, anon;

drop trigger if exists trg_tbm_logs_touch on public.tbm_logs;
create trigger trg_tbm_logs_touch
  before update on public.tbm_logs
  for each row execute function public.lf_tbm_touch_updated_at();

-- 상태 재계산 — 참석자 서명(tbm_signatures) + 현장 사진(photo_paths) 기준
--   · 서명 행이 없거나 미서명 참석자가 있으면  unsig   (미서명)
--   · 전원 서명했지만 현장 사진이 0장이면        nophoto (사진누락)
--   · 모두 충족하면                              done    (서명완료)
create or replace function public.lf_tbm_refresh_status(p_log_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_total  integer := 0;
  v_signed integer := 0;
  v_photos integer := 0;
  v_status text;
begin
  select count(*), count(*) filter (where s.signed)
    into v_total, v_signed
    from public.tbm_signatures s
   where s.log_id = p_log_id;
  select coalesce(jsonb_array_length(l.photo_paths), 0)
    into v_photos
    from public.tbm_logs l
   where l.id = p_log_id;
  if not found then
    return;
  end if;

  if v_total = 0 or v_signed < v_total then
    v_status := 'unsig';
  elsif v_photos = 0 then
    v_status := 'nophoto';
  else
    v_status := 'done';
  end if;

  update public.tbm_logs
     set status = v_status
   where id = p_log_id
     and status is distinct from v_status;
end;
$fn$;
revoke all on function public.lf_tbm_refresh_status(uuid) from public, anon;
grant execute on function public.lf_tbm_refresh_status(uuid) to authenticated, service_role;

-- 참석자 서명이 추가·변경·삭제되면 부모 일지의 상태를 다시 계산
create or replace function public.lf_tbm_signatures_status_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'DELETE' then
    perform public.lf_tbm_refresh_status(old.log_id);
    return old;
  end if;
  perform public.lf_tbm_refresh_status(new.log_id);
  if tg_op = 'UPDATE' and old.log_id is distinct from new.log_id then
    perform public.lf_tbm_refresh_status(old.log_id);
  end if;
  return new;
end;
$fn$;
revoke all on function public.lf_tbm_signatures_status_trg() from public, anon;

drop trigger if exists trg_tbm_signatures_status on public.tbm_signatures;
create trigger trg_tbm_signatures_status
  after insert or update or delete on public.tbm_signatures
  for each row execute function public.lf_tbm_signatures_status_trg();

-- 현장 사진(photo_paths)이 바뀌면 상태를 다시 계산
create or replace function public.lf_tbm_logs_photo_status_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform public.lf_tbm_refresh_status(new.id);
  return new;
end;
$fn$;
revoke all on function public.lf_tbm_logs_photo_status_trg() from public, anon;

drop trigger if exists trg_tbm_logs_photo_status on public.tbm_logs;
create trigger trg_tbm_logs_photo_status
  after update of photo_paths on public.tbm_logs
  for each row
  when (old.photo_paths is distinct from new.photo_paths)
  execute function public.lf_tbm_logs_photo_status_trg();

-- ─────────────────────────────────────────────
-- 3) 애드온 ON 판별 헬퍼 — RLS 정책에서 companies.feature_flags 를 안전하게 읽는다(SECURITY DEFINER)
--    · false 기본값 · addons.tbm 이 JSON true 일 때만 true
-- ─────────────────────────────────────────────
create or replace function public.lf_tbm_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select (c.feature_flags -> 'addons' ->> 'tbm') = 'true'
       from public.companies c where c.id = p_company_id),
    false
  );
$fn$;
revoke all on function public.lf_tbm_enabled(text) from public, anon;
grant execute on function public.lf_tbm_enabled(text) to authenticated, service_role;

-- ─────────────────────────────────────────────
-- 4) RLS — 엄격 정책 (tbm_logs)
-- ─────────────────────────────────────────────
alter table public.tbm_logs enable row level security;

drop policy if exists tbm_logs_select_company on public.tbm_logs;
drop policy if exists tbm_logs_insert_own     on public.tbm_logs;
drop policy if exists tbm_logs_update_own     on public.tbm_logs;
drop policy if exists lf_imp_block_writes     on public.tbm_logs;
drop policy if exists lf_imp_block_delete     on public.tbm_logs;

-- 조회: 같은 회사 + (작성자 본인 또는 회사 admin) · super_admin
create policy tbm_logs_select_company on public.tbm_logs
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and (writer_id = auth.uid()::text or public.is_company_admin())
    )
  );

-- 등록: 같은 회사 · 작성자 본인 · 애드온 ON 회사만 · 제출 상태(done)로만 · super_admin
create policy tbm_logs_insert_own on public.tbm_logs
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and writer_id = auth.uid()::text
      and public.lf_tbm_enabled(company_id)
      and status = 'done'
    )
  );

-- 수정: 작성자 본인 · 애드온 ON 회사만 (상태 값은 트리거가 서명·사진에서 다시 계산)
create policy tbm_logs_update_own on public.tbm_logs
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and writer_id = auth.uid()::text
      and public.lf_tbm_enabled(company_id)
    )
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and writer_id = auth.uid()::text
      and public.lf_tbm_enabled(company_id)
      and status in ('done', 'unsig', 'nophoto')
    )
  );

-- 대리접속('이 회사로 보기') 읽기 전용 강제 — 다른 업무 테이블과 동일하게 RESTRICTIVE 2개 부착
create policy lf_imp_block_writes on public.tbm_logs
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.tbm_logs
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 5) RLS — 엄격 정책 (tbm_signatures)
-- ─────────────────────────────────────────────
alter table public.tbm_signatures enable row level security;

drop policy if exists tbm_signatures_select_company on public.tbm_signatures;
drop policy if exists tbm_signatures_insert_own     on public.tbm_signatures;
drop policy if exists tbm_signatures_update_own     on public.tbm_signatures;
drop policy if exists lf_imp_block_writes           on public.tbm_signatures;
drop policy if exists lf_imp_block_delete           on public.tbm_signatures;

-- 조회: 같은 회사 + (부모 일지 작성자 본인 또는 회사 admin) · super_admin
create policy tbm_signatures_select_company on public.tbm_signatures
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and (
        public.is_company_admin()
        or exists (
          select 1 from public.tbm_logs l
           where l.id = tbm_signatures.log_id
             and l.company_id = tbm_signatures.company_id
             and l.writer_id = auth.uid()::text
        )
      )
    )
  );

-- 등록: 같은 회사 · 부모 일지가 내가 쓴 글 · 애드온 ON 회사만 · 서명 완료 행만
create policy tbm_signatures_insert_own on public.tbm_signatures
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_tbm_enabled(company_id)
      and signed = true
      and exists (
        select 1 from public.tbm_logs l
         where l.id = tbm_signatures.log_id
           and l.company_id = tbm_signatures.company_id
           and l.writer_id = auth.uid()::text
      )
    )
  );

-- 수정: 부모 일지 작성자 본인 · 애드온 ON 회사만
create policy tbm_signatures_update_own on public.tbm_signatures
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_tbm_enabled(company_id)
      and exists (
        select 1 from public.tbm_logs l
         where l.id = tbm_signatures.log_id
           and l.company_id = tbm_signatures.company_id
           and l.writer_id = auth.uid()::text
      )
    )
  )
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.lf_tbm_enabled(company_id)
      and exists (
        select 1 from public.tbm_logs l
         where l.id = tbm_signatures.log_id
           and l.company_id = tbm_signatures.company_id
           and l.writer_id = auth.uid()::text
      )
    )
  );

create policy lf_imp_block_writes on public.tbm_signatures
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.tbm_signatures
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 6) 권한 — anon 전권 차단 · authenticated 는 select/insert/update (RLS 가 범위 제한)
-- ─────────────────────────────────────────────
revoke all on table public.tbm_logs from public, anon, authenticated;
grant select, insert, update on table public.tbm_logs to authenticated;
grant all on table public.tbm_logs to service_role;

revoke all on table public.tbm_signatures from public, anon, authenticated;
grant select, insert, update on table public.tbm_signatures to authenticated;
grant all on table public.tbm_signatures to service_role;

-- ─────────────────────────────────────────────
-- 7) 현장 사진 · 서명 이미지 저장소 — 비공개 버킷 tbm-assets
--    · public = false (공개 URL 없음 · 서명 URL 600초로만 읽기)
--    · 경로 규칙: {company_id}/{user_id}/{uuid}.{ext}
--    · RLS(storage.objects): 같은 회사 + (본인 폴더 또는 회사 admin) 읽기 · 본인 폴더만 쓰기/지우기 · 애드온 ON 회사만
-- ─────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tbm-assets', 'tbm-assets', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

drop policy if exists "tbm_assets_select" on storage.objects;
drop policy if exists "tbm_assets_insert" on storage.objects;
drop policy if exists "tbm_assets_delete" on storage.objects;

create policy "tbm_assets_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'tbm-assets'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and ((storage.foldername(name))[2] = auth.uid()::text or public.is_company_admin())
      )
    )
  );

create policy "tbm_assets_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'tbm-assets'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and (storage.foldername(name))[2] = auth.uid()::text
        and public.lf_tbm_enabled(public.my_company_id())
      )
    )
  );

create policy "tbm_assets_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'tbm-assets'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and (storage.foldername(name))[2] = auth.uid()::text
        and public.lf_tbm_enabled(public.my_company_id())
      )
    )
  );

-- ─────────────────────────────────────────────
-- 8) 운영자 콘솔 스위치 RPC 갱신 — companies.feature_flags.addons.{attendance, expense, tbm}
--    · 기존 함수(2027-01-01 · migration_expense_addon.sql)와 같은 시그니처·감사 로그
--    · p_flags.addons.<키> === true 만 ON (그 외 OFF)
--    · 키별 독립: p_flags.addons 에 없는 키는 기존 값을 보존한다
--        (출퇴근 스위치를 저장해도 경비·TBM 스위치는 그대로 · 반대도 그대로)
--      p_flags 에 addons 키 자체가 없으면 셋 다 기존 값 보존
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

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────
-- 9) 적용 확인 (읽기 전용)
-- ─────────────────────────────────────────────
select 'tbl_tbm_logs' as k,
       (select count(1)::text from information_schema.tables
         where table_schema = 'public' and table_name = 'tbm_logs') as v,
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position)
          from information_schema.columns
         where table_schema = 'public' and table_name = 'tbm_logs') as v2
union all
select 'tbl_tbm_signatures', (select count(1)::text from information_schema.tables
         where table_schema = 'public' and table_name = 'tbm_signatures'),
       (select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position)
          from information_schema.columns
         where table_schema = 'public' and table_name = 'tbm_signatures')
union all
select 'rls_on', (select relrowsecurity::text from pg_class
                   where relnamespace = 'public'::regnamespace and relname = 'tbm_logs'), null
union all
select 'policies_tbm_logs', (select count(1)::text from pg_policies
                     where schemaname = 'public' and tablename = 'tbm_logs'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'public' and tablename = 'tbm_logs')
union all
select 'policies_tbm_signatures', (select count(1)::text from pg_policies
                     where schemaname = 'public' and tablename = 'tbm_signatures'),
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'public' and tablename = 'tbm_signatures')
union all
select 'grants_anon', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name in ('tbm_logs', 'tbm_signatures') and grantee = 'anon'), 'none'), null
union all
select 'grants_auth', coalesce((select string_agg(privilege_type, ',' order by privilege_type)
          from information_schema.role_table_grants
         where table_schema = 'public' and table_name = 'tbm_logs' and grantee = 'authenticated'), 'none'), null
union all
select 'fn_lf_tbm', (select string_agg(proname, ', ' order by proname) from pg_proc
          where pronamespace = 'public'::regnamespace
            and proname in ('lf_tbm_enabled', 'lf_tbm_refresh_status', 'lf_tbm_touch_updated_at',
                            'lf_tbm_signatures_status_trg', 'lf_tbm_logs_photo_status_trg')), null
union all
select 'fn_lf_admin_update_company_feature_flags', (select count(1)::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags'),
       (select (prosrc like '%expense%' and prosrc like '%attendance%' and prosrc like '%tbm%')::text from pg_proc
          where pronamespace = 'public'::regnamespace and proname = 'lf_admin_update_company_feature_flags' limit 1)
union all
select 'bucket_tbm_assets', (select count(1)::text from storage.buckets where id = 'tbm-assets'),
       (select 'public=' || public::text || ' limit=' || coalesce(file_size_limit::text, '-')
          from storage.buckets where id = 'tbm-assets')
union all
select 'storage_policies', (select count(1)::text from pg_policies
                     where schemaname = 'storage' and tablename = 'objects' and policyname like 'tbm_assets_%'),
       (select string_agg(policyname || '[' || cmd || ']', ', ' order by policyname)
          from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'tbm_assets_%')
union all
select 'companies_flags', (select count(1)::text from public.companies),
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'tbm') = 'true', false))::text || ' ON(tbm) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'expense') = 'true', false))::text || ' ON(expense) · ' ||
       (select count(1)::text from public.companies where coalesce((feature_flags -> 'addons' ->> 'attendance') = 'true', false))::text || ' ON(attendance)'
union all
select 'rows_tbm_logs', (select count(1)::text from public.tbm_logs), null
union all
select 'rows_tbm_signatures', (select count(1)::text from public.tbm_signatures), null
union all
select 'audit_logs', (select count(1)::text from public.admin_audit_logs), null
union all
select 'users_sites_leave', (select count(1)::text from public.users) || ' / ' ||
       (select count(1)::text from public.sites) || ' / ' || (select count(1)::text from public.leave_requests), null
order by 1;
