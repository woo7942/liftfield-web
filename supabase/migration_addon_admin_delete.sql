-- ============================================================
-- supabase/migration_addon_admin_delete.sql   (2027-01-01 · liftfield / jeaxgivmcvfoungwcxau)
-- LiftField 애드온 4종 — 회사 관리자(role='admin') 전용 삭제 정책 보강 (65단계)
--
--  · 대상 4종: 출퇴근(attendance_records) · 경비·영수증(expense_claims + Storage expense-receipts)
--              TBM 일지(tbm_logs + tbm_signatures + Storage tbm-assets) · 근무표(duty_roster_entries + duty_swap_requests)
--  · 원칙: 같은 company_id 의 회사 관리자(public.is_company_admin()) 만 DELETE 허용 · 애드온 ON 회사만
--          super_admin 은 기존처럼 lf_is_super_admin() 로 허용하되, 대리접속 읽기 전용 중에는
--          기존 RESTRICTIVE 정책(lf_imp_block_delete)이 그대로 차단한다(변경 없음).
--          anon: 테이블 권한 없음(revoke 유지) · 일반 팀원: DELETE 정책 없음 · 타 회사 admin: company_id 불일치로 차단
--  · 이미 있던 정책은 그대로 둔다:
--      - expense_claims.expense_delete_own (본인 대기 청구 취소) · duty_roster_entries.duty_roster_entries_delete_admin
--  · Storage 정책 2개(expense_receipts_delete · tbm_assets_delete)는 '본인 폴더만' → '같은 회사 admin 포함'으로 교체
--    (회사 admin 이 다른 팀원이 올린 영수증·사진·서명을 정리할 수 있게)
--  · 여러 번 실행해도 안전(idempotent) · 기존 데이터/회사 스위치 변경 0
--  · 되돌리기: supabase/rollback_addon_admin_delete.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 출퇴근 — attendance_records: 관리자 삭제 정책 + DELETE 권한(기존에는 DELETE 권한·정책 없음)
-- ─────────────────────────────────────────────
drop policy if exists attendance_delete_admin on public.attendance_records;
create policy attendance_delete_admin on public.attendance_records
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_attendance_enabled(company_id)
    )
  );
grant delete on table public.attendance_records to authenticated;

-- ─────────────────────────────────────────────
-- 2) 경비·영수증 — expense_claims: 관리자 삭제 정책(상태 무관) · DELETE 권한은 이미 있음
-- ─────────────────────────────────────────────
drop policy if exists expense_delete_admin on public.expense_claims;
create policy expense_delete_admin on public.expense_claims
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_expense_enabled(company_id)
    )
  );
grant delete on table public.expense_claims to authenticated;

-- 2-b) Storage expense-receipts — 회사 admin 도 같은 회사 폴더(다른 팀원 영수증 포함) 삭제 가능
drop policy if exists "expense_receipts_delete" on storage.objects;
create policy "expense_receipts_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and ((storage.foldername(name))[2] = auth.uid()::text or public.is_company_admin())
        and public.lf_expense_enabled(public.my_company_id())
      )
    )
  );

-- ─────────────────────────────────────────────
-- 3) TBM 일지 — tbm_logs · tbm_signatures: 관리자 삭제 정책 + DELETE 권한
--    · tbm_signatures 는 tbm_logs(id) FK ON DELETE CASCADE — 일지만 지우면 서명 행도 함께 지워진다
--    · 정책은 서명 테이블에도 따로 둔다(앱이 명시적으로 지울 때·방어용)
-- ─────────────────────────────────────────────
drop policy if exists tbm_logs_delete_admin on public.tbm_logs;
create policy tbm_logs_delete_admin on public.tbm_logs
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_tbm_enabled(company_id)
    )
  );
grant delete on table public.tbm_logs to authenticated;

drop policy if exists tbm_signatures_delete_admin on public.tbm_signatures;
create policy tbm_signatures_delete_admin on public.tbm_signatures
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_tbm_enabled(company_id)
    )
  );
grant delete on table public.tbm_signatures to authenticated;

-- 3-b) Storage tbm-assets — 회사 admin 도 같은 회사 폴더(사진·서명 PNG) 삭제 가능
drop policy if exists "tbm_assets_delete" on storage.objects;
create policy "tbm_assets_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'tbm-assets'
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and ((storage.foldername(name))[2] = auth.uid()::text or public.is_company_admin())
        and public.lf_tbm_enabled(public.my_company_id())
      )
    )
  );

-- ─────────────────────────────────────────────
-- 4) 근무표 — duty_roster_entries
--    · duty_roster_entries_delete_admin 정책과 DELETE 권한은 migration_duty_roster_addon.sql 에서 이미 생성됨
--      (같은 회사 admin · addon ON · super_admin) — 변경 없음. 아래 확인 SELECT 로 존재를 점검한다.
-- ─────────────────────────────────────────────

-- ─────────────────────────────────────────────
-- 5) 근무표 — duty_swap_requests: 관리자 삭제 정책 + DELETE 권한(기존에는 없음)
-- ─────────────────────────────────────────────
drop policy if exists duty_swap_requests_delete_admin on public.duty_swap_requests;
create policy duty_swap_requests_delete_admin on public.duty_swap_requests
  for delete to authenticated
  using (
    public.lf_is_super_admin()
    or (
      company_id = public.my_company_id()
      and public.is_company_admin()
      and public.lf_duty_roster_enabled(company_id)
    )
  );
grant delete on table public.duty_swap_requests to authenticated;

-- ─────────────────────────────────────────────
-- 6) 확인 SELECT — 정책 · 권한 · 스위치가 기대대로인지 읽기 전용 점검
-- ─────────────────────────────────────────────
select 'policies' as k,
       (select string_agg(policyname || '[' || cmd || coalesce('/' || permissive, '') || ']', ', ' order by policyname)
          from pg_policies
         where schemaname = 'public'
           and tablename in ('attendance_records', 'expense_claims', 'tbm_logs', 'tbm_signatures',
                             'duty_roster_entries', 'duty_swap_requests')
           and (policyname like '%delete%' or cmd = 'DELETE')) as v,
       null::text as note
union all
select 'storage_delete_policies',
       (select string_agg(policyname, ', ' order by policyname)
          from pg_policies
         where schemaname = 'storage' and tablename = 'objects'
           and policyname in ('expense_receipts_delete', 'tbm_assets_delete')),
       null
union all
select 'delete_grants',
       (select string_agg(t || ':' || has_table_privilege('authenticated', 'public.' || t, 'DELETE')::text, ', ' order by t)
          from unnest(array['attendance_records', 'expense_claims', 'tbm_logs', 'tbm_signatures',
                            'duty_roster_entries', 'duty_swap_requests']) as t),
       null
union all
select 'anon_grants',
       coalesce((select string_agg(t || ':' || has_table_privilege('anon', 'public.' || t, 'SELECT')::text, ', ' order by t)
          from unnest(array['attendance_records', 'expense_claims', 'tbm_logs', 'tbm_signatures',
                            'duty_roster_entries', 'duty_swap_requests']) as t), 'none'),
       null
union all
select 'company_flags',
       (select string_agg(id || '=' || coalesce(feature_flags::text, '{}'), ' | ' order by id)
          from public.companies),
       '동성이 attendance/expense/tbm ON · dutyRoster OFF 인지 눈으로 확인(이 SQL 은 스위치를 바꾸지 않는다)';
