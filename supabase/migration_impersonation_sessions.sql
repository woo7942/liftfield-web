-- ============================================================
-- supabase/migration_impersonation_sessions.sql   (2026-12-31 실DB 적용 완료 · jeaxgivmcvfoungwcxau)
-- 대리접속('이 회사로 보기') 세션 스코프 안전화 — P1-2 (B안)
--
--  · 신규 테이블 1개: impersonation_sessions (세션이 진실 원본)
--  · 세션 동안에만 users.company_id 를 대상 회사로 옮기는 '파생 미러'를 서버 RPC 가 수행하고,
--    종료/만료 RPC 가 원래 회사로 되돌린다. 클라이언트는 users 를 직접 UPDATE 하지 않는다.
--  · TTL 기본 60분(5~120분) · 사유 2자 이상 필수 · 기본 읽기 전용(read_only)
--  · 읽기 전용 강제: RLS RESTRICTIVE 정책으로 모든 업무 테이블의 INSERT/UPDATE/DELETE 를 DB 가 차단
--    (일반 사용자·세션 없을 때는 lf_impersonation_is_readonly()=false → 기존 동작 100% 그대로)
--  · 자동 만료: lf_impersonation_reconcile_self() 를 앱이 페이지 로드 때 호출 + 선택 pg_cron.
--    (2026-12-30 실DB pg_extension 목록에 pg_cron 없음 — 설치 전까지 lazy 복구로 동작)
--  · 타입: users.id / companies.id = text (실DB information_schema)
--  · 되돌리기: sql/rollback_impersonation_sessions.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 0) 사전: lf_is_super_admin() / lf_client_ip() 는 migration_admin_audit_logs.sql 에서 만든다.
--    (P1-2 만 먼저 적용하려면 아래 두 함수를 그 파일 §2 에서 복사해 먼저 실행)
-- ─────────────────────────────────────────────

create table if not exists public.impersonation_sessions (
  id                            bigserial primary key,
  actor_user_id                 text not null,              -- super_admin users.id
  actor_name                    text,
  actor_email                   text,
  target_company_id             text not null,              -- 보고 있는 회사 (companies.id)
  target_company_name           text,
  original_company_id           text,                       -- 시작 직전 actor 의 users.company_id (복귀 값)
  original_company_display_name text,
  reason                        text not null check (char_length(btrim(reason)) >= 2),
  mode                          text not null default 'read_only'
                                check (mode in ('read_only', 'read_write')),
  status                        text not null default 'active'
                                check (status in ('active', 'ended', 'expired')),
  started_at                    timestamptz not null default now(),
  expires_at                    timestamptz not null default (now() + interval '60 minutes'),
  ended_at                      timestamptz,
  ended_by                      text,                       -- 'user' | 'expire' | 'admin'
  end_reason                    text,
  start_ip                      text,
  last_seen_at                  timestamptz,
  constraint impersonation_sessions_ttl_chk
    check (expires_at > started_at and expires_at <= started_at + interval '120 minutes')
);

comment on table public.impersonation_sessions is
  '대리접속 세션 — 활성 세션 동안에만 users.company_id 가 대상 회사로 옮겨진다(서버 RPC 만 변경). status=active 이면 읽기 전용 차단';

-- 한 사람당 활성 세션 1개 (만료 정리는 lf_impersonation_reconcile_self 가 먼저 한다)
create unique index if not exists impersonation_sessions_one_active
  on public.impersonation_sessions (actor_user_id) where status = 'active';
create index if not exists impersonation_sessions_actor_idx
  on public.impersonation_sessions (actor_user_id, started_at desc);
create index if not exists impersonation_sessions_company_idx
  on public.impersonation_sessions (target_company_id, started_at desc);
create index if not exists impersonation_sessions_expires_idx
  on public.impersonation_sessions (expires_at) where status = 'active';

-- ─────────────────────────────────────────────
-- 1) 헬퍼
-- ─────────────────────────────────────────────
-- 활성 대리접속이 '읽기 전용' 인가? (RLS RESTRICTIVE 정책이 모든 업무 테이블에서 호출)
--  · status='active' 인 동안에는 만료 시각이 지나도 true 를 유지한다(복구 전 쓰기 허용 사고 방지).
create or replace function public.lf_impersonation_is_readonly()
returns boolean
language sql stable security definer set search_path = public
as $fn$
  select exists (
    select 1 from public.impersonation_sessions s
     where s.actor_user_id = auth.uid()::text
       and s.status = 'active'
       and s.mode = 'read_only'
  );
$fn$;
revoke all on function public.lf_impersonation_is_readonly() from public, anon;
grant execute on function public.lf_impersonation_is_readonly() to authenticated, service_role;

-- 배너가 읽는 현재 세션 (없으면 0행)
create or replace function public.lf_impersonation_current()
returns table (
  id bigint, target_company_id text, target_company_name text, reason text, mode text,
  started_at timestamptz, expires_at timestamptz, remaining_seconds int)
language sql stable security definer set search_path = public
as $fn$
  select s.id, s.target_company_id,
         coalesce(s.target_company_name, c.company_name, c.name, s.target_company_id) as target_company_name,
         s.reason, s.mode, s.started_at, s.expires_at,
         greatest(0, floor(extract(epoch from (s.expires_at - now())))::int) as remaining_seconds
    from public.impersonation_sessions s
    left join public.companies c on c.id = s.target_company_id
   where s.actor_user_id = auth.uid()::text
     and s.status = 'active'
   order by s.started_at desc
   limit 1;
$fn$;
revoke all on function public.lf_impersonation_current() from public, anon;
grant execute on function public.lf_impersonation_current() to authenticated;

-- 만료된 '내' 세션을 닫고 users.company_id 를 원래 회사로 되돌린다. (페이지 로드 때 호출 — 멱등)
create or replace function public.lf_impersonation_reconcile_self()
returns int
language plpgsql security definer set search_path = public
as $fn$
declare r record; v_cnt int := 0; v_actor text := auth.uid()::text;
begin
  if v_actor is null or v_actor = '' then return 0; end if;
  for r in
    select * from public.impersonation_sessions
     where actor_user_id = v_actor and status = 'active' and expires_at <= now()
  loop
    perform set_config('lf.audit_actor', v_actor, true);
    perform set_config('lf.audit_reason', coalesce(r.reason, 'TTL 만료'), true);
    perform set_config('lf.audit_action', 'impersonation.expire', true);
    perform set_config('lf.audit_target_company', r.target_company_id, true);
    update public.impersonation_sessions
       set status = 'expired', ended_at = now(), ended_by = 'expire', end_reason = 'expired'
     where id = r.id;
    update public.users
       set company_id = r.original_company_id,
           company_display_name = r.original_company_display_name,
           updated_at = now()
     where id::text = v_actor and company_id = r.target_company_id;
    v_cnt := v_cnt + 1;
  end loop;
  return v_cnt;
end;
$fn$;
revoke all on function public.lf_impersonation_reconcile_self() from public, anon;
grant execute on function public.lf_impersonation_reconcile_self() to authenticated;

-- 전체 정리 (pg_cron / SQL Editor 전용 · authenticated 에게 주지 않는다)
create or replace function public.lf_impersonation_reconcile_all()
returns int
language plpgsql security definer set search_path = public
as $fn$
declare r record; v_cnt int := 0;
begin
  for r in
    select * from public.impersonation_sessions
     where status = 'active' and expires_at <= now()
  loop
    perform set_config('lf.audit_actor', r.actor_user_id, true);
    perform set_config('lf.audit_reason', coalesce(r.reason, 'TTL 만료'), true);
    perform set_config('lf.audit_action', 'impersonation.expire', true);
    perform set_config('lf.audit_target_company', r.target_company_id, true);
    update public.impersonation_sessions
       set status = 'expired', ended_at = now(), ended_by = 'expire', end_reason = 'expired'
     where id = r.id;
    update public.users
       set company_id = r.original_company_id,
           company_display_name = r.original_company_display_name,
           updated_at = now()
     where id::text = r.actor_user_id and company_id = r.target_company_id;
    v_cnt := v_cnt + 1;
  end loop;
  return v_cnt;
end;
$fn$;
revoke all on function public.lf_impersonation_reconcile_all() from public, anon, authenticated;
grant execute on function public.lf_impersonation_reconcile_all() to service_role;

-- ─────────────────────────────────────────────
-- 2) 시작 / 종료 RPC (클라이언트가 부르는 유일한 대리접속 경로)
-- ─────────────────────────────────────────────
create or replace function public.lf_impersonation_start(
  p_company_id text, p_reason text, p_minutes int default 60)
returns bigint
language plpgsql security definer set search_path = public
as $fn$
declare
  v_me      record;
  v_company record;
  v_id      bigint;
  v_min     int := greatest(5, least(coalesce(p_minutes, 60), 120));
begin
  if not public.lf_is_super_admin() then
    raise exception 'super_admin only' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 2 then
    raise exception 'reason_required: 대리접속 사유를 2자 이상 입력해 주세요.' using errcode = '22023';
  end if;

  -- 만료된 내 세션 먼저 정리(활성 1개 제약 보호)
  perform public.lf_impersonation_reconcile_self();

  select id, name, email, company_id, company_display_name into v_me
    from public.users where id::text = auth.uid()::text;
  if v_me.id is null then raise exception 'actor_not_found' using errcode = 'P0002'; end if;

  select id, coalesce(nullif(btrim(company_name), ''), nullif(btrim(name), ''), id) as nm
    into v_company from public.companies where id = p_company_id;
  if v_company.id is null then
    raise exception 'company_not_found: 회사를 찾을 수 없어요.' using errcode = 'P0002';
  end if;
  if v_me.company_id = p_company_id then
    raise exception 'already_in_company: 이미 그 회사 화면이에요.' using errcode = '22023';
  end if;
  if exists (select 1 from public.impersonation_sessions where actor_user_id = v_me.id and status = 'active') then
    raise exception 'already_impersonating: 이미 대리접속 중이에요. 먼저 종료해 주세요.' using errcode = '55000';
  end if;

  insert into public.impersonation_sessions
    (actor_user_id, actor_name, actor_email, target_company_id, target_company_name,
     original_company_id, original_company_display_name, reason, mode, expires_at, start_ip)
  values
    (v_me.id, v_me.name, v_me.email, p_company_id, v_company.nm,
     v_me.company_id, v_me.company_display_name, btrim(p_reason), 'read_only',
     now() + make_interval(mins => v_min), public.lf_client_ip())
  returning id into v_id;

  -- 세션 동안에만 users.company_id 를 대상 회사로 (RLS 는 기존대로 users.company_id 를 읽는다)
  perform set_config('lf.audit_actor', v_me.id, true);
  perform set_config('lf.audit_reason', btrim(p_reason), true);
  perform set_config('lf.audit_action', 'impersonation.start', true);
  perform set_config('lf.audit_target_company', p_company_id, true);

  update public.users
     set company_id = p_company_id,
         company_display_name = v_company.nm,
         updated_at = now()
   where id = v_me.id;

  return v_id;
end;
$fn$;
revoke all on function public.lf_impersonation_start(text, text, int) from public, anon;
grant execute on function public.lf_impersonation_start(text, text, int) to authenticated;

create or replace function public.lf_impersonation_end(p_end_reason text default null)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare r record; v_actor text := auth.uid()::text;
begin
  if not public.lf_is_super_admin() then
    raise exception 'super_admin only' using errcode = '42501';
  end if;
  select * into r from public.impersonation_sessions
   where actor_user_id = v_actor and status = 'active'
   order by started_at desc limit 1;
  if r.id is null then return; end if;

  perform set_config('lf.audit_actor', v_actor, true);
  perform set_config('lf.audit_reason',
    coalesce(nullif(btrim(coalesce(p_end_reason, '')), ''), r.reason), true);
  perform set_config('lf.audit_action', 'impersonation.end', true);
  perform set_config('lf.audit_target_company', r.target_company_id, true);

  update public.impersonation_sessions
     set status = 'ended', ended_at = now(), ended_by = 'user',
         end_reason = nullif(btrim(coalesce(p_end_reason, '')), '')
   where id = r.id;

  update public.users
     set company_id = r.original_company_id,
         company_display_name = r.original_company_display_name,
         updated_at = now()
   where id::text = v_actor and company_id = r.target_company_id;
end;
$fn$;
revoke all on function public.lf_impersonation_end(text) from public, anon;
grant execute on function public.lf_impersonation_end(text) to authenticated;

-- ─────────────────────────────────────────────
-- 3) RLS — 세션 테이블은 본인 행/슈퍼어드민 SELECT 만, 쓰기는 RPC 전용
-- ─────────────────────────────────────────────
alter table public.impersonation_sessions enable row level security;

drop policy if exists impersonation_sessions_select on public.impersonation_sessions;
create policy impersonation_sessions_select
  on public.impersonation_sessions for select to authenticated
  using (actor_user_id = auth.uid()::text or public.lf_is_super_admin());

revoke all on public.impersonation_sessions from anon, authenticated;
grant select on public.impersonation_sessions to authenticated;
grant all on public.impersonation_sessions to service_role;
grant usage, select on sequence public.impersonation_sessions_id_seq to service_role;

-- ─────────────────────────────────────────────
-- 4) 읽기 전용 강제 — RLS 켜진 모든 public 업무 테이블에 RESTRICTIVE 정책 부착
--    · 세션 없음/일반 사용자 → lf_impersonation_is_readonly() = false → 기존 정책 결과 그대로(영향 0)
--    · 읽기 전용 대리접속 중 → INSERT/UPDATE(WITH CHECK)·DELETE(USING) 모두 차단
--    · RPC(SECURITY DEFINER=테이블 소유자)는 RLS 우회 → 세션 RPC·기존 관리 RPC 는 정상 동작
-- ─────────────────────────────────────────────
do $$
declare t record;
begin
  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'r'
       and c.relrowsecurity = true
       and c.relname not in ('admin_audit_logs', 'impersonation_sessions')
  loop
    execute format('drop policy if exists lf_imp_block_writes on public.%I', t.relname);
    execute format(
      'create policy lf_imp_block_writes on public.%I as restrictive for all to authenticated using (true) with check (not public.lf_impersonation_is_readonly())',
      t.relname);
    execute format('drop policy if exists lf_imp_block_delete on public.%I', t.relname);
    execute format(
      'create policy lf_imp_block_delete on public.%I as restrictive for delete to authenticated using (not public.lf_impersonation_is_readonly())',
      t.relname);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────
-- 5) (선택) pg_cron 자동 만료 — Supabase Dashboard > Database > Extensions 에서 pg_cron 활성 후 1회 실행
--    미설치 상태(2026-12-30 확인)에서는 앱 페이지 로드 때 lf_impersonation_reconcile_self() 가 대신한다.
-- ─────────────────────────────────────────────
-- select cron.schedule('lf-impersonation-reconcile', '* * * * *',
--   $cron$ select public.lf_impersonation_reconcile_all(); $cron$);

-- 적용 확인 (읽기 전용)
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'impersonation_sessions' order by ordinal_position;
select count(*) as restrictive_policies
  from pg_policies where schemaname = 'public' and policyname in ('lf_imp_block_writes', 'lf_imp_block_delete');
-- 기존 방식 잔존 행(있으면 먼저 원복 필요): select id, name, company_id, home_company_id from public.users where home_company_id is not null;
