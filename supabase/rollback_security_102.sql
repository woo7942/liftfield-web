-- ============================================================
-- supabase/rollback_security_102.sql   (102단계 P2-3 · P2-4 되돌리기)
--  · supabase/migration_security_102.sql 적용 전 상태로 복원한다(idempotent — 여러 번 실행 안전).
--  · ⚠ 코드를 먼저 revert(git revert)한 뒤 이 SQL 을 실행할 것 — 코드가 남아 있으면 레이트리밋 RPC 가 없어
--    인메모리 폴백으로 동작하고(발송은 정상), storage RLS 가 느슨해진다.
--  · 기존 storage.objects 2행(동성 로고·직인)은 만들지도 지우지도 않는다.
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) [P2-4] storage.objects 정책 — 102 정책 제거 후 원래 정책 3개 복원
-- ─────────────────────────────────────────────
drop policy if exists "company_assets_select_102" on storage.objects;
drop policy if exists "company_assets_insert_102" on storage.objects;
drop policy if exists "company_assets_update_102" on storage.objects;
drop policy if exists "company-assets 업로드 허용" on storage.objects;
drop policy if exists "company-assets 수정 허용" on storage.objects;
drop policy if exists "company-assets 조회 허용" on storage.objects;

create policy "company-assets 조회 허용" on storage.objects
  for select to public
  using (bucket_id = 'company-assets'::text);

create policy "company-assets 업로드 허용" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'company-assets'::text);

create policy "company-assets 수정 허용" on storage.objects
  for update to authenticated
  using (bucket_id = 'company-assets'::text);

-- 버킷 원래 설정 — 공개 유지 · 용량/형식 제한 없음 (2026-08-23 생성 당시 값)
update storage.buckets
   set public = true,
       file_size_limit = null,
       allowed_mime_types = null
 where id = 'company-assets';

-- ─────────────────────────────────────────────
-- 2) [P2-3] 푸시 레이트리밋 카운터 제거
-- ─────────────────────────────────────────────
drop function if exists public.lf_push_rate_hit(uuid, integer, integer);
drop table if exists public.push_rate_buckets;

notify pgrst, 'reload schema';

-- 되돌림 확인 (읽기 전용)
select 'bucket' as k,
       (select jsonb_build_object('public', public, 'file_size_limit', file_size_limit, 'allowed_mime_types', allowed_mime_types)::text
          from storage.buckets where id = 'company-assets') as v
union all
select 'storage_policies',
       (select jsonb_agg(jsonb_build_object('name', policyname, 'cmd', cmd, 'roles', roles) order by policyname)::text
          from pg_policies
         where schemaname = 'storage' and tablename = 'objects'
           and (qual ilike '%company-assets%' or with_check ilike '%company-assets%'))
union all
select 'push_rate_table_left', (select count(*)::text from information_schema.tables where table_schema = 'public' and table_name = 'push_rate_buckets')
union all
select 'push_rate_fn_left', (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'lf_push_rate_hit')
union all
select 'company_assets_objects', (select count(*)::text from storage.objects where bucket_id = 'company-assets')
union all
select 'db_bytes', pg_database_size(current_database())::text;
