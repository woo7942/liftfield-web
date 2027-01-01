-- ============================================================
-- supabase/rollback_addon_admin_delete.sql — 애드온 4종 관리자 삭제 정책 되돌리기
--   (migration_addon_admin_delete.sql 의 반대)
--  · 이번에 새로 만든 정책만 제거: attendance_delete_admin · expense_delete_admin ·
--      tbm_logs_delete_admin · tbm_signatures_delete_admin · duty_swap_requests_delete_admin
--  · 이번에 새로 준 DELETE 권한 회수: attendance_records · tbm_logs · tbm_signatures · duty_swap_requests
--      (expense_claims · duty_roster_entries 의 DELETE 권한은 원래 있던 것이라 유지)
--  · Storage 삭제 정책 2개를 원래 정의('본인 폴더만')로 복원:
--      migration_expense_addon.sql / migration_tbm_addon.sql 원문 그대로
--  · 기존 데이터·회사 스위치 변경 0 · 여러 번 실행해도 안전
--  · 앱 코드를 되돌리기(revert) 한 뒤 실행한다 — 코드가 새 삭제 버튼을 계속 보여 주면 삭제가 RLS 로 막힌다
-- ============================================================

-- 1) 출퇴근 — attendance_records
drop policy if exists attendance_delete_admin on public.attendance_records;
revoke delete on table public.attendance_records from authenticated;

-- 2) 경비·영수증 — expense_claims (expense_delete_own 은 원래 정책이라 유지)
drop policy if exists expense_delete_admin on public.expense_claims;
drop policy if exists "expense_receipts_delete" on storage.objects;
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

-- 3) TBM — tbm_logs · tbm_signatures
drop policy if exists tbm_logs_delete_admin on public.tbm_logs;
drop policy if exists tbm_signatures_delete_admin on public.tbm_signatures;
revoke delete on table public.tbm_logs from authenticated;
revoke delete on table public.tbm_signatures from authenticated;
drop policy if exists "tbm_assets_delete" on storage.objects;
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

-- 4) 근무표 — duty_swap_requests (duty_roster_entries_delete_admin 은 원래 정책이라 유지)
drop policy if exists duty_swap_requests_delete_admin on public.duty_swap_requests;
revoke delete on table public.duty_swap_requests from authenticated;

-- 5) 확인 SELECT — 되돌린 뒤 상태
select 'policies' as k,
       coalesce((select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies
         where schemaname = 'public'
           and tablename in ('attendance_records', 'expense_claims', 'tbm_logs', 'tbm_signatures',
                             'duty_roster_entries', 'duty_swap_requests')
           and (policyname like '%delete%' or cmd = 'DELETE')), '(none)') as v,
       null::text as note
union all
select 'storage_delete_policies',
       coalesce((select string_agg(policyname, ', ' order by policyname)
          from pg_policies
         where schemaname = 'storage' and tablename = 'objects'
           and policyname in ('expense_receipts_delete', 'tbm_assets_delete')), '(none)'),
       null
union all
select 'delete_grants',
       (select string_agg(t || ':' || has_table_privilege('authenticated', 'public.' || t, 'DELETE')::text, ', ' order by t)
          from unnest(array['attendance_records', 'expense_claims', 'tbm_logs', 'tbm_signatures',
                            'duty_roster_entries', 'duty_swap_requests']) as t),
       null
union all
select 'company_flags',
       (select string_agg(id || '=' || coalesce(feature_flags::text, '{}'), ' | ' order by id)
          from public.companies),
       null;
