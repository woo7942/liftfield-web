-- ============================================================
-- supabase/migration_docs_sync_api.sql   (96단계 · 2027-01-02 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 각종서류 3종(자재교체 사진철 · 고장처리 보고서 · 부품 교체 소견서) 서버 동기화 + 외부 API
--
--  · 신규 테이블 1개: public.site_documents
--      서류 1건 = 1행. 텍스트·메타데이터만 저장한다(이미지 base64 금지 — payload 는 64KB 제한).
--      doc_type: photo(자재교체 사진철) · report(고장처리 보고서) · opinion(부품 교체 소견서)
--      payload jsonb: { data: {글(텍스트) 필드…}, photos: [{label, fit, pos, path}] } — 사진 원본은 Storage 경로만.
--      소프트 삭제(deleted_at)만 사용 — authenticated 에게 DELETE 권한을 주지 않는다(영구 삭제 잠금 유지).
--  · 신규 비공개 Storage 버킷 docs-photos (public=false · 최대 5MB · jpeg/png/webp)
--      경로 규칙 {company_id}/{doc_id}/p{칸번호}.jpg · 같은 회사 멤버만 읽기/쓰기/지우기 · 공개 URL 없음
--  · RLS(site_documents): 같은 회사 멤버만 조회·작성·수정 · super_admin · 대리접속 읽기 전용은 쓰기 차단
--      타사·비로그인(anon)은 0행 · anon 권한 전부 회수
--  · api_keys 현장 키(lf_fld_…)의 고정 Scope 에 docs:read · docs:write 추가(7종 → 9종)
--      기존 현장 키 3개 행의 scopes jsonb 에 두 키를 더한다(다른 Scope·필드 변경 없음)
--  · 기존 테이블·기존 행 데이터 변경 없음(api_keys.scopes 키 추가만) · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_docs_sync_api.sql
--  · 클라이언트: lib/docs-sync.ts · app/docs/page.tsx · app/docs/opinion/page.tsx ·
--                components/docs/DocsSyncBanner.tsx · lib/api-keys/handlers-docs.ts · app/api/ext/v1/docs/**
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블 — 각종서류 1건 = 1행 (텍스트·메타데이터만)
-- ─────────────────────────────────────────────
create table if not exists public.site_documents (
  id           text primary key default (gen_random_uuid())::text,
  company_id   text not null,
  team_name    text not null default '',
  doc_type     text not null,
  title        text not null default '',
  site_id      text,
  site_name    text not null default '',
  dong         text not null default '',
  ho           text not null default '',
  unit_label   text not null default '',
  part         text not null default '',
  part_id      text,
  doc_date     date,
  doc_no       text not null default '',
  summary      text not null default '',
  payload      jsonb not null default '{}'::jsonb,
  photo_count  integer not null default 0,
  created_by   text,
  updated_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz
);

-- 컬럼 보강(이미 만들어져 있을 경우 대비 — idempotent)
alter table public.site_documents add column if not exists team_name   text not null default '';
alter table public.site_documents add column if not exists unit_label  text not null default '';
alter table public.site_documents add column if not exists part_id     text;
alter table public.site_documents add column if not exists doc_no      text not null default '';
alter table public.site_documents add column if not exists summary     text not null default '';
alter table public.site_documents add column if not exists payload     jsonb not null default '{}'::jsonb;
alter table public.site_documents add column if not exists photo_count integer not null default 0;
alter table public.site_documents add column if not exists deleted_at  timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_doc_type_chk') then
    alter table public.site_documents add constraint site_documents_doc_type_chk check (doc_type in ('photo', 'report', 'opinion'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_id_chk') then
    alter table public.site_documents add constraint site_documents_id_chk check (id ~ '^[A-Za-z0-9_-]{6,64}$');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_payload_obj_chk') then
    alter table public.site_documents add constraint site_documents_payload_obj_chk check (jsonb_typeof(payload) = 'object');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_payload_size_chk') then
    alter table public.site_documents add constraint site_documents_payload_size_chk check (octet_length(payload::text) <= 65536);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_photo_count_chk') then
    alter table public.site_documents add constraint site_documents_photo_count_chk check (photo_count between 0 and 60);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_summary_len_chk') then
    alter table public.site_documents add constraint site_documents_summary_len_chk check (char_length(summary) <= 1000);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_title_len_chk') then
    alter table public.site_documents add constraint site_documents_title_len_chk check (char_length(title) <= 200);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.site_documents'::regclass and conname = 'site_documents_company_chk') then
    alter table public.site_documents add constraint site_documents_company_chk check (char_length(btrim(company_id)) >= 1);
  end if;
end $$;

comment on table public.site_documents is
  '각종서류 3종(자재교체 사진철 photo · 고장처리 보고서 report · 부품 교체 소견서 opinion) 서버 동기화 — 텍스트/메타만 저장, 사진 원본은 비공개 Storage 버킷 docs-photos 경로(payload.photos[].path)만. 소프트 삭제(deleted_at). RLS: 같은 회사 멤버 조회·작성·수정. 외부 API: docs:read · docs:write Scope';

create index if not exists site_documents_company_updated_idx
  on public.site_documents (company_id, doc_type, updated_at desc)
  where deleted_at is null;
create index if not exists site_documents_company_date_idx
  on public.site_documents (company_id, doc_date desc)
  where deleted_at is null;
create index if not exists site_documents_team_idx
  on public.site_documents (company_id, team_name)
  where deleted_at is null;

-- ─────────────────────────────────────────────
-- 2) updated_at 자동 갱신 트리거
-- ─────────────────────────────────────────────
create or replace function public.lf_site_documents_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function public.lf_site_documents_touch_updated_at() from public, anon;

drop trigger if exists trg_site_documents_touch on public.site_documents;
create trigger trg_site_documents_touch
  before update on public.site_documents
  for each row execute function public.lf_site_documents_touch_updated_at();

-- ─────────────────────────────────────────────
-- 3) RLS — 같은 회사 멤버만 조회·작성·수정 (타사·비로그인 0행 · 영구 삭제 없음)
-- ─────────────────────────────────────────────
alter table public.site_documents enable row level security;

drop policy if exists site_documents_select_company on public.site_documents;
drop policy if exists site_documents_insert_company on public.site_documents;
drop policy if exists site_documents_update_company on public.site_documents;
drop policy if exists lf_imp_block_writes on public.site_documents;

-- 조회: 같은 회사(+super_admin) · 타사·비로그인은 0행
--   ※ deleted_at 조건을 SELECT 정책에 넣지 않는다 — Postgres 는 UPDATE 의 새 행에 SELECT USING 을
--      WITH CHECK 로도 적용하므로, 넣으면 소프트 삭제(deleted_at=now()) UPDATE 가 42501 로 막힌다.
--      소프트 삭제된 문서 제외는 조회 쿼리(.is('deleted_at', null) · API 핸들러)가 거른다.
create policy site_documents_select_company on public.site_documents
  for select to authenticated
  using (
    public.lf_is_super_admin()
    or company_id = public.my_company_id()
  );

-- 작성: 같은 회사 · 작성자 = 본인 · 삭제 표시 없이만 · super_admin
create policy site_documents_insert_company on public.site_documents
  for insert to authenticated
  with check (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and created_by = auth.uid()::text
      and deleted_at is null
    )
  );

-- 수정(내용 수정 · 소프트 삭제): 같은 회사 · super_admin · 회사 밖으로 옮길 수 없다
create policy site_documents_update_company on public.site_documents
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or company_id = public.my_company_id()
  )
  with check (
    public.lf_is_super_admin()
    or company_id = public.my_company_id()
  );

-- 대리접속('이 회사로 보기') 읽기 전용 강제 — 다른 업무 테이블과 동일하게 RESTRICTIVE 부착
create policy lf_imp_block_writes on public.site_documents
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

-- ─────────────────────────────────────────────
-- 4) 권한 — anon 전권 차단 · authenticated 는 select/insert/update 만 (DELETE 없음 = 영구 삭제 잠금)
-- ─────────────────────────────────────────────
revoke all on table public.site_documents from public, anon, authenticated;
grant select, insert, update on table public.site_documents to authenticated;
grant all on table public.site_documents to service_role;

-- ─────────────────────────────────────────────
-- 5) 사진 저장소 — 비공개 버킷 docs-photos
--    · public=false (공개 URL 없음) · 파일당 5MB · jpeg/png/webp
--    · 경로 규칙 {company_id}/{doc_id}/p{칸번호}.jpg
--    · RLS(storage.objects): 같은 회사 멤버만 읽기/쓰기/수정/삭제 · 대리접속 읽기 전용은 쓰기 차단
-- ─────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('docs-photos', 'docs-photos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "docs_photos_select" on storage.objects;
drop policy if exists "docs_photos_insert" on storage.objects;
drop policy if exists "docs_photos_update" on storage.objects;
drop policy if exists "docs_photos_delete" on storage.objects;

create policy "docs_photos_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'docs-photos'
    and (
      public.lf_is_super_admin()
      or (storage.foldername(name))[1] = public.my_company_id()
    )
  );

create policy "docs_photos_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'docs-photos'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and not public.lf_impersonation_is_readonly()
      )
    )
  );

create policy "docs_photos_update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'docs-photos'
    and (
      public.lf_is_super_admin()
      or (storage.foldername(name))[1] = public.my_company_id()
    )
  )
  with check (
    bucket_id = 'docs-photos'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and not public.lf_impersonation_is_readonly()
      )
    )
  );

create policy "docs_photos_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'docs-photos'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and not public.lf_impersonation_is_readonly()
      )
    )
  );

-- ─────────────────────────────────────────────
-- 6) 현장 키(lf_fld_…) 고정 Scope 에 docs:read · docs:write 추가 (7종 → 9종)
--    · 기존 현장 키 행의 scopes jsonb 에 두 키만 더한다(다른 키·값·다른 컬럼 변경 0)
--    · admin 키는 기본값에 넣지 않는다 — 관리자 키 설정 화면에서 직접 켠다(docs:read 는 신규 발급 기본 ON)
-- ─────────────────────────────────────────────
update public.api_keys
   set scopes = coalesce(scopes, '{}'::jsonb) || '{"docs:read": true, "docs:write": true}'::jsonb
 where role = 'field'
   and coalesce(scopes, '{}'::jsonb) ->> 'docs:read' is distinct from 'true';

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';

-- 적용 확인 (읽기 전용)
select 'table_ok' as chk, (select count(*)::text from information_schema.tables where table_schema = 'public' and table_name = 'site_documents') as v
union all select 'rls_policies', (select count(*)::text from pg_policies where schemaname = 'public' and tablename = 'site_documents')
union all select 'bucket_ok', (select count(*)::text from storage.buckets where id = 'docs-photos' and public = false)
union all select 'storage_policies', (select count(*)::text from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'docs_photos_%')
union all select 'field_keys_with_docs_scope', (select count(*)::text from public.api_keys where role = 'field' and coalesce(scopes, '{}'::jsonb) ->> 'docs:read' = 'true' and coalesce(scopes, '{}'::jsonb) ->> 'docs:write' = 'true')
union all select 'field_keys_total', (select count(*)::text from public.api_keys where role = 'field')
union all select 'site_documents_rows', (select count(*)::text from public.site_documents)
union all select 'db_bytes', pg_database_size(current_database())::text;
