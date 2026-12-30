-- ============================================================
-- supabase/migration_api_keys_v2_phase2.sql
-- LiftField AI API 키 v2 — Phase 2 (추가 전용 · 기존 테이블/행/함수 변경 0)
--  · 신규 테이블 1개: api_previews (dry_run 1회용 미리보기 · TTL 10분)
--      id uuid · company_id text · key_id uuid · tool_name text · target_type/target_id text
--      payload jsonb (확정 실행에 쓸 계획) · snapshot_before jsonb (undo 용) · expires_at · committed_at
--  · RLS: SELECT 만 같은 회사 관리자(authenticated) — INSERT/UPDATE/DELETE 정책 없음(서버 service_role 전용)
--  · 신규 함수 1개: lf_api_claim_preview(uuid, text, uuid) — 1회용 원자 잠금(committed_at IS NULL AND expires_at > now())
--  · 기존 Phase 1 객체(api_keys/api_audit_logs/api_company_settings/함수/트리거)는 그대로 둔다.
-- 되돌리기: supabase/rollback_api_keys_v2_phase2.sql
-- ============================================================

create table if not exists public.api_previews (
  id              uuid primary key default gen_random_uuid(),
  company_id      text not null references public.companies(id) on delete cascade,
  key_id          uuid not null references public.api_keys(id) on delete cascade,
  tool_name       text not null,                    -- 확정 시 실행할 도구 이름 (faults.update_status 등)
  target_type     text,
  target_id       text,
  payload         jsonb not null default '{}'::jsonb, -- applyPlan 에 전달할 계획(검증 완료)
  snapshot_before jsonb,                            -- undo 용 스냅샷(민감 필드 제외 — 전화번호는 마스킹)
  expires_at      timestamptz not null,             -- 생성 + 10분
  committed_at    timestamptz,                      -- 확정 실행 시각 (1회용)
  created_at      timestamptz not null default now()
);

create index if not exists api_previews_company_created_idx on public.api_previews(company_id, created_at desc);
create index if not exists api_previews_key_created_idx     on public.api_previews(key_id, created_at desc);
create index if not exists api_previews_pending_expiry_idx  on public.api_previews(expires_at) where committed_at is null;

alter table public.api_previews enable row level security;

drop policy if exists lf_api_previews_select_admin on public.api_previews;
create policy lf_api_previews_select_admin on public.api_previews
  for select to authenticated using (public.lf_api_is_company_admin(company_id));
-- insert/update/delete 정책 없음 = authenticated 직접 쓰기 불가. 미리보기 생성·확정·해제는 서버 service_role 만 수행.

-- 1회용 원자 잠금 — 미리보기 확정의 첫 단계(service_role 전용). 같은 preview 를 두 번 확정할 수 없다.
create or replace function public.lf_api_claim_preview(p_id uuid, p_company_id text, p_key_id uuid)
returns boolean language plpgsql security definer set search_path = public as $fn$
begin
  update public.api_previews
     set committed_at = now()
   where id = p_id
     and company_id = p_company_id
     and key_id = p_key_id
     and committed_at is null
     and expires_at > now();
  return found;
end $fn$;
revoke all on function public.lf_api_claim_preview(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.lf_api_claim_preview(uuid, text, uuid) to service_role;

notify pgrst, 'reload schema';
