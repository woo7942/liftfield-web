-- ============================================================
-- supabase/migration_api_keys_v2_phase3.sql
-- LiftField AI API 키 v2 — Phase 3 (추가 전용 · 기존 테이블/행/함수 변경 0)
--  · 신규 테이블 2개:
--      1) webhook_endpoints  — 회사별 HTTPS Webhook 수신 URL · 이벤트 배열 · 활성 여부 · 서명 시크릿(암호문+해시+힌트)
--      2) webhook_deliveries — 발송 1건당 기록(이벤트·payload·상태·시도 횟수·재시도 예약·마지막 오류·응답 코드)
--  · RLS: 두 테이블 모두 SELECT 만 같은 회사 관리자(authenticated · lf_api_is_company_admin(company_id)).
--         INSERT/UPDATE/DELETE 정책 없음 = 클라이언트 직접 쓰기 불가(서버 service_role 전용).
--  · 기존 Phase 1·2 객체(api_keys/api_audit_logs/api_company_settings/api_previews/함수·트리거)와
--    기존 업무 테이블·행은 변경·삭제하지 않는다.
--  · 시크릿 원문은 저장하지 않는다: secret_enc(AES-256-GCM 암호문) · secret_hash(SHA-256) · secret_hint(앞6+뒤4)만 저장.
-- 되돌리기: supabase/rollback_api_keys_v2_phase3.sql
-- ============================================================

create table if not exists public.webhook_endpoints (
  id              uuid primary key default gen_random_uuid(),
  company_id      text not null references public.companies(id) on delete cascade,
  url             text not null check (url ~ '^https://'),
  description     text,
  events          jsonb not null default '["fault.created"]'::jsonb,
  secret_enc      text not null,                    -- v1.<iv>.<tag>.<cipher> (AES-256-GCM · 서버 키로 암호화)
  secret_hash     text not null,                    -- sha256(secret) — 원문 저장 금지
  secret_hint     text not null,                    -- whsec_ab12…cd34
  active          boolean not null default true,
  created_by      text,
  created_by_name text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  last_delivery_at timestamptz,
  last_status     int
);

create index if not exists webhook_endpoints_company_idx on public.webhook_endpoints(company_id, created_at desc);
create index if not exists webhook_endpoints_active_idx  on public.webhook_endpoints(company_id) where active = true;

create table if not exists public.webhook_deliveries (
  id              bigserial primary key,
  endpoint_id     uuid not null references public.webhook_endpoints(id) on delete cascade,
  company_id      text not null references public.companies(id) on delete cascade,
  event           text not null,
  payload         jsonb not null default '{}'::jsonb,
  status          text not null default 'pending'
                  check (status in ('pending','delivered','retrying','failed')),
  attempts        int not null default 0,
  next_retry_at   timestamptz,
  last_error      text,
  response_status int,
  delivered_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists webhook_deliveries_retry_idx           on public.webhook_deliveries(next_retry_at) where status in ('pending','retrying');
create index if not exists webhook_deliveries_endpoint_created_idx on public.webhook_deliveries(endpoint_id, created_at desc);
create index if not exists webhook_deliveries_company_created_idx  on public.webhook_deliveries(company_id, created_at desc);

alter table public.webhook_endpoints  enable row level security;
alter table public.webhook_deliveries enable row level security;

drop policy if exists lf_webhook_endpoints_select_admin on public.webhook_endpoints;
create policy lf_webhook_endpoints_select_admin on public.webhook_endpoints
  for select to authenticated using (public.lf_api_is_company_admin(company_id));

drop policy if exists lf_webhook_deliveries_select_admin on public.webhook_deliveries;
create policy lf_webhook_deliveries_select_admin on public.webhook_deliveries
  for select to authenticated using (public.lf_api_is_company_admin(company_id));
-- insert/update/delete 정책 없음 = authenticated 직접 쓰기 불가.
-- Webhook 등록·수정·삭제·발송 기록·재시도는 서버 라우트(service_role · company_id 검증)만 수행.

notify pgrst, 'reload schema';
