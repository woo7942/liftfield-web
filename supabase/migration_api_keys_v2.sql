-- ============================================================
-- supabase/migration_api_keys_v2.sql
-- LiftField 다중 관리자 AI 비종속 API 키 v2 — Phase 1
--  · 신규 테이블 3개(api_company_settings · api_keys · api_audit_logs) — id 전부 text(회사·사용자·팀) / uuid(키) / bigserial(감사)
--  · 신규 함수: lf_company_api_state · lf_api_claim_first_key_slot · lf_sync_company_api_entitlement
--               lf_users_subscription_sync_trigger · lf_api_is_company_admin · lf_api_set_entitlement_manual
--  · users 구독 컬럼 UPDATE 트리거 1개 추가 (기존 행/컬럼/데이터 변경 0 · 기존 트리거 무변경)
--  · 확정 결정(2026-12-30): D-1 회사별 완전 분리(타 회사 404) · D-2 구독/체험 만료 시 키 보존 + 읽기 전용(쓰기 403)
--                          D-3 결제완료(company/pro) 및 체험(trial) 허용 + 최초 관리자 1회 발급(claim-first)
-- 되돌리기: supabase/rollback_api_keys_v2.sql
-- ============================================================

-- 0) 회사 단위 API 연동 플래그 (companies 컬럼 추가 대신 별도 테이블)
create table if not exists public.api_company_settings (
  company_id            text primary key references public.companies(id) on delete cascade,
  api_enabled           boolean not null default false,
  enabled_at            timestamptz,
  enabled_by            text,                       -- 'system:subscription' | users.id
  disabled_reason       text,                       -- 'subscription_cancelled' | 'subscription_expired' | 'manual' | null
  first_key_status      text not null default 'none'
                        check (first_key_status in ('none','pending','issued')),
  first_key_admin_id    text,                       -- users.id (FK 없음: 사용자 삭제 시 제약 충돌 방지)
  first_key_issued_at   timestamptz,
  updated_at            timestamptz not null default now()
);

-- 1) api_keys — 관리자 키(role='admin', 관리자별 소유) / 현장 키(role='field', 팀원+팀 고정)
create table if not exists public.api_keys (
  id                uuid primary key default gen_random_uuid(),
  company_id        text not null references public.companies(id) on delete cascade,
  role              text not null check (role in ('admin','field')),
  name              text not null,                  -- 예: "양지은 관리자 키"
  key_prefix        text not null,                  -- 화면 표시용: lf_adm_9f3a / lf_fld_4b7e
  key_last4         text not null,                  -- 마지막 4 hex
  key_hash          text not null unique,           -- sha256(lowercase hex) — 원문 저장 금지
  scopes            jsonb not null default '{}'::jsonb,
  owner_user_id     text,                           -- 관리자 키 소유 관리자 (users.id · FK 없음)
  owner_name        text,
  owner_email       text,
  member_user_id    text,                           -- 현장 키 대상 팀원 (users.id · FK 없음)
  member_name       text,
  team_id           text references public.teams(id) on delete set null,
  team_name         text,                           -- sites.team(text) 필터와 일치하는 스냅샷
  rate_per_min      int not null default 120,
  rate_per_day      int not null default 20000,
  expires_at        timestamptz,                    -- D-2: 관리자 1년 / 현장 90일 기본 (서버가 발급 시 설정)
  created_via       text not null default 'manual'
                    check (created_via in ('subscription_auto','manual','super_admin')),
  created_by        text,
  created_by_name   text,
  created_at        timestamptz not null default now(),
  last_used_at      timestamptz,
  revoked_at        timestamptz,
  revoked_by        text,
  revoked_by_name   text,
  revoke_reason     text,
  constraint api_keys_role_shape_chk check (
    (role = 'admin' and owner_user_id is not null and member_user_id is null)
    or (role = 'field' and member_user_id is not null and team_name is not null)
  )
);
create index if not exists api_keys_company_created_idx on public.api_keys(company_id, created_at desc);
create index if not exists api_keys_owner_idx          on public.api_keys(owner_user_id) where revoked_at is null;
create index if not exists api_keys_member_idx         on public.api_keys(member_user_id) where revoked_at is null;
create index if not exists api_keys_hash_active_idx    on public.api_keys(key_hash) where revoked_at is null;

-- 2) api_audit_logs — 외부 호출 + 키 발급/회수/변경 + 차단(401/403/429) 감사
create table if not exists public.api_audit_logs (
  id                bigserial primary key,
  company_id        text not null references public.companies(id) on delete cascade,
  key_id            uuid references public.api_keys(id) on delete set null,
  key_role          text,                           -- 'admin' | 'field' | null
  key_prefix        text,
  key_last4         text,
  actor_user_id     text,                           -- 키 소유 관리자/팀원 또는 조작한 관리자
  actor_name        text,
  source            text not null default 'api'
                    check (source in ('api','admin_ui','subscription','auth_fail')),
  action            text not null,                  -- 'sites.search' | 'key.issue' | 'key.revoke' | 'key.first_issue' | 'key.update' | 'auth.401' …
  method            text,
  endpoint          text,
  team_name         text,
  dry_run           boolean not null default false,
  target_type       text,
  target_id         text,
  status_code       int not null,
  duration_ms       int,
  error_code        text,
  ip                text,
  user_agent        text,
  snapshot_before   jsonb,
  snapshot_after    jsonb,
  undoable          boolean not null default false,
  undone_at         timestamptz,
  undo_of_log_id    bigint references public.api_audit_logs(id) on delete set null,
  created_at        timestamptz not null default now()
);
create index if not exists api_audit_logs_company_created_idx on public.api_audit_logs(company_id, created_at desc);
create index if not exists api_audit_logs_key_created_idx     on public.api_audit_logs(key_id, created_at desc);
create index if not exists api_audit_logs_company_action_idx  on public.api_audit_logs(company_id, action, created_at desc);
create index if not exists api_audit_logs_target_idx          on public.api_audit_logs(company_id, target_type, target_id);

-- 3) 구독 상태 판정 함수 (다중 관리자 안전 — admin 행 중 하나라도 유료(company/pro)·체험(trial) 활성·미만료면 허용)
--    state: 'active'(허용) | 'readonly'(구독/체험 만료·해지 → 키 보존 · 읽기만) | 'none'(관리자 없음)
create or replace function public.lf_company_api_state(p_company_id text)
returns table (allowed boolean, state text, paid_active boolean, trial_active boolean, cancelled boolean, plan text, status text, end_date timestamptz, admin_count int)
language sql stable security definer set search_path = public as $fn$
  with a as (
    select subscription_plan, subscription_status, subscription_end_date, created_at
    from public.users
    where company_id = p_company_id and role = 'admin'
      and deleted_at is null and is_active is not false
    order by created_at asc nulls last
  ),
  f as (
    select
      exists (select 1 from a where subscription_plan in ('company','pro')
                and subscription_status = 'active'
                and (subscription_end_date is null or subscription_end_date > now())) as paid_active,
      exists (select 1 from a where subscription_plan = 'trial'
                and subscription_status = 'active'
                and (subscription_end_date is null or subscription_end_date > now())) as trial_active,
      exists (select 1 from a where subscription_status = 'cancelled') as cancelled,
      (select count(*)::int from a) as admin_count,
      (select a.subscription_plan   from a limit 1) as plan,
      (select a.subscription_status from a limit 1) as status,
      (select a.subscription_end_date from a limit 1) as end_date
  )
  select
    (f.paid_active or f.trial_active),
    case when (f.paid_active or f.trial_active) then 'active'
         when f.admin_count > 0 then 'readonly'
         else 'none' end,
    f.paid_active, f.trial_active, f.cancelled, f.plan, f.status, f.end_date, f.admin_count
  from f;
$fn$;
revoke all on function public.lf_company_api_state(text) from public, anon;
grant execute on function public.lf_company_api_state(text) to authenticated, service_role;

-- 4) 구독 변경 → 회사 API 플래그 동기화 (트리거 본체 · service_role/트리거 전용)
create or replace function public.lf_sync_company_api_entitlement(p_company_id text)
returns void language plpgsql security definer set search_path = public as $fn$
declare s record; v_admin text; has_key boolean;
begin
  if p_company_id is null or p_company_id = '__system__' then return; end if;
  if not exists (select 1 from public.companies where id = p_company_id) then return; end if;
  select * into s from public.lf_company_api_state(p_company_id);
  if s.allowed then
    select id into v_admin from public.users
      where company_id = p_company_id and role = 'admin' and deleted_at is null and is_active is not false
      order by created_at asc nulls last limit 1;
    select exists (select 1 from public.api_keys
      where company_id = p_company_id and role = 'admin' and revoked_at is null) into has_key;
    insert into public.api_company_settings as c
      (company_id, api_enabled, enabled_at, enabled_by, disabled_reason,
       first_key_status, first_key_admin_id, updated_at)
    values (p_company_id, true, now(), 'system:subscription', null,
       case when has_key then 'issued' when coalesce(v_admin,'') <> '' then 'pending' else 'none' end,
       v_admin, now())
    on conflict (company_id) do update set
      api_enabled = true,
      enabled_at = coalesce(c.enabled_at, now()),
      disabled_reason = null,
      first_key_admin_id = coalesce(c.first_key_admin_id, excluded.first_key_admin_id),
      first_key_status = case
        when c.first_key_status = 'issued' or has_key then 'issued'
        when coalesce(c.first_key_admin_id, excluded.first_key_admin_id) is not null then 'pending'
        else 'none' end,
      updated_at = now();
  else
    insert into public.api_company_settings as c
      (company_id, api_enabled, disabled_reason, first_key_status, updated_at)
    values (p_company_id, false,
      case when s.cancelled then 'subscription_cancelled' else 'subscription_expired' end,
      'none', now())
    on conflict (company_id) do update set
      api_enabled = false,
      disabled_reason = excluded.disabled_reason,
      updated_at = now();
  end if;
end $fn$;
revoke all on function public.lf_sync_company_api_entitlement(text) from public, anon, authenticated;
grant execute on function public.lf_sync_company_api_entitlement(text) to service_role;

create or replace function public.lf_users_subscription_sync_trigger()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if new.role = 'admin' then
    perform public.lf_sync_company_api_entitlement(new.company_id);
    if tg_op = 'UPDATE' and old.company_id is distinct from new.company_id then
      perform public.lf_sync_company_api_entitlement(old.company_id);
    end if;
  end if;
  return new;
end $fn$;

drop trigger if exists trg_users_subscription_api_sync on public.users;
create trigger trg_users_subscription_api_sync
after insert or update of subscription_plan, subscription_status, subscription_end_date, role, company_id
on public.users for each row execute function public.lf_users_subscription_sync_trigger();

-- 5) 최초 관리자 키 1회 발급 잠금 (pending → issued 원자적 전환 · service_role 전용)
create or replace function public.lf_api_claim_first_key_slot(p_company_id text, p_admin_id text)
returns boolean language plpgsql security definer set search_path = public as $fn$
begin
  update public.api_company_settings
     set first_key_status = 'issued', first_key_issued_at = now(), updated_at = now()
   where company_id = p_company_id and api_enabled = true
     and first_key_status = 'pending' and first_key_admin_id = p_admin_id;
  return found;
end $fn$;
revoke all on function public.lf_api_claim_first_key_slot(text, text) from public, anon, authenticated;
grant execute on function public.lf_api_claim_first_key_slot(text, text) to service_role;

-- 6) RLS — 클라이언트는 같은 회사 관리자 SELECT만. INSERT/UPDATE/DELETE 정책 없음(서버 service_role 전용).
create or replace function public.lf_api_is_company_admin(p_company_id text)
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (
    select 1 from public.users u
    where u.id = auth.uid()::text and u.company_id = p_company_id
      and u.role = 'admin' and u.deleted_at is null and u.is_active is not false
  );
$fn$;
revoke all on function public.lf_api_is_company_admin(text) from public, anon;
grant execute on function public.lf_api_is_company_admin(text) to authenticated;

alter table public.api_company_settings enable row level security;
alter table public.api_keys            enable row level security;
alter table public.api_audit_logs      enable row level security;

drop policy if exists lf_api_settings_select_admin on public.api_company_settings;
create policy lf_api_settings_select_admin on public.api_company_settings
  for select to authenticated using (public.lf_api_is_company_admin(company_id));
drop policy if exists lf_api_keys_select_admin on public.api_keys;
create policy lf_api_keys_select_admin on public.api_keys
  for select to authenticated using (public.lf_api_is_company_admin(company_id));
drop policy if exists lf_api_audit_select_admin on public.api_audit_logs;
create policy lf_api_audit_select_admin on public.api_audit_logs
  for select to authenticated using (public.lf_api_is_company_admin(company_id));

-- 7) (super_admin 전용) 체험/파일럿 수동 열기·닫기
create or replace function public.lf_api_set_entitlement_manual(p_company_id text, p_enabled boolean, p_reason text default 'manual')
returns void language plpgsql security definer set search_path = public as $fn$
begin
  if not exists (select 1 from public.users where id = auth.uid()::text and super_admin is true) then
    raise exception 'super_admin only';
  end if;
  insert into public.api_company_settings(company_id, api_enabled, enabled_at, enabled_by, disabled_reason, updated_at)
  values (p_company_id, p_enabled, case when p_enabled then now() end, auth.uid()::text,
          case when p_enabled then null else coalesce(p_reason,'manual') end, now())
  on conflict (company_id) do update set api_enabled = excluded.api_enabled,
    enabled_at = case when excluded.api_enabled then coalesce(api_company_settings.enabled_at, now()) end,
    disabled_reason = excluded.disabled_reason, updated_at = now();
end $fn$;
revoke all on function public.lf_api_set_entitlement_manual(text, boolean, text) from public, anon;
grant execute on function public.lf_api_set_entitlement_manual(text, boolean, text) to authenticated;

-- 8) 기존 회사 백필 — 현재 구독/체험 상태를 api_company_settings 에 반영(키는 발급하지 않음 · pending 만 세팅)
do $$
declare c record;
begin
  for c in select id from public.companies loop
    perform public.lf_sync_company_api_entitlement(c.id);
  end loop;
end $$;

notify pgrst, 'reload schema';
