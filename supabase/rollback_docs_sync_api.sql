-- ============================================================
-- supabase/rollback_docs_sync_api.sql   (96단계 되돌리기)
--  · migration_docs_sync_api.sql 로 만든 것만 되돌린다(96단계 이전에 없던 것).
--  · 주의: site_documents 행과 docs-photos 버킷의 사진 파일이 지워진다 —
--          되돌리기 전에 필요하면 먼저 백업할 것(웹 화면의 PDF 저장/백업 사용).
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
-- ============================================================

-- 1) 저장소 정리(문서 사진 → 버킷)
delete from storage.objects where bucket_id = 'docs-photos';
delete from storage.buckets where id = 'docs-photos';

drop policy if exists "docs_photos_select" on storage.objects;
drop policy if exists "docs_photos_insert" on storage.objects;
drop policy if exists "docs_photos_update" on storage.objects;
drop policy if exists "docs_photos_delete" on storage.objects;

-- 2) 테이블·정책·트리거·함수 제거
drop policy if exists site_documents_select_company on public.site_documents;
drop policy if exists site_documents_insert_company on public.site_documents;
drop policy if exists site_documents_update_company on public.site_documents;
drop policy if exists lf_imp_block_writes on public.site_documents;
drop trigger if exists trg_site_documents_touch on public.site_documents;
drop table if exists public.site_documents;
drop function if exists public.lf_site_documents_touch_updated_at();

-- 3) 현장 키 scopes 에서 docs:read · docs:write 제거 (다른 키·값 유지)
update public.api_keys
   set scopes = coalesce(scopes, '{}'::jsonb) - 'docs:read' - 'docs:write'
 where role = 'field';

notify pgrst, 'reload schema';

-- 확인 (읽기 전용)
select 'table_exists' as chk, (select count(*)::text from information_schema.tables where table_schema = 'public' and table_name = 'site_documents') as v
union all select 'bucket_exists', (select count(*)::text from storage.buckets where id = 'docs-photos')
union all select 'field_keys_with_docs_scope', (select count(*)::text from public.api_keys where role = 'field' and coalesce(scopes, '{}'::jsonb) ? 'docs:read');
