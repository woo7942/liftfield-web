-- ============================================================
-- supabase/migration_admin_audit_logs.sql   (2026-12-31 실DB 적용 완료 · jeaxgivmcvfoungwcxau)
-- LiftField 운영자(super_admin) 행위 감사 로그 — P1-1
--
--  · 신규 테이블 1개: admin_audit_logs (append-only)
--  · 신규 함수
--      lf_is_super_admin()            — auth.uid() 가 super_admin 인지
--      lf_client_ip()                 — PostgREST 요청 헤더에서 클라이언트 IP
--      lf_admin_audit_pick()          — before/after 화이트리스트·변경분만 추출
--      lf_admin_audit_change()        — AFTER 트리거 본체 (users/announcements/qna/companies)
--      lf_admin_audit_insert()        — 행 변경이 없는 조작(고아 일괄 정리 등) 수동 기록
--      lf_admin_begin_audit()         — 래퍼 RPC 가 부르는 내부 헬퍼(사유·행동·행위자 GUC)
--      래퍼 RPC 13개 (아래 §6)
--  · 기존 테이블·기존 행 변경 0 — 트리거는 AFTER(읽기만) 이고 원래 변경은 그대로 통과
--  · 타입 규칙: users.id / companies.id / qna.id / announcements.id = text,
--               admin_audit_logs.id = bigserial
--    (실DB information_schema 확인: supabase/migration_part_replacements.sql 머리말 ·
--     work/ui-audit/api-keys-v2-plan/PLAN.md 부록 C 2026-12-30)
--  · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: sql/rollback_admin_audit_logs.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) 테이블
-- ─────────────────────────────────────────────
create table if not exists public.admin_audit_logs (
  id                bigserial primary key,
  created_at        timestamptz not null default now(),
  actor_id          text not null,               -- who: auth.uid()::text (users.id)
  actor_email       text,
  actor_name        text,
  action            text not null,               -- 'subscription.update' | 'user.super_admin_grant' | ...
  source            text not null default 'rpc'
                    check (source in ('rpc', 'trigger', 'api', 'system')),
  function_name     text,                        -- 호출된 래퍼/트리거 이름
  target_company_id text,                        -- 대상 회사 (companies.id · text)
  target_user_id    text,                        -- 대상 사용자 (users.id · text)
  target_label      text,                        -- 표시용 스냅샷 "양지은 (dselevator@…)"
  before            jsonb,                       -- 변경 전 값 (화이트리스트 컬럼만)
  after             jsonb,                       -- 변경 후 값
  reason            text,                        -- 운영자 입력 사유 (파괴적 조작은 필수)
  ip                text,
  user_agent        text,
  ok                boolean not null default true,
  error_message     text
);

comment on table  public.admin_audit_logs is '운영자(super_admin) 행위 감사 로그 — append-only. SELECT 는 super_admin 만(RLS), 쓰기는 SECURITY DEFINER 함수/트리거만';
comment on column public.admin_audit_logs.actor_id is '행위자 users.id (text). 서버/시스템 동작은 ''system''';
comment on column public.admin_audit_logs.reason is '운영자가 입력한 사유. 파괴적 조작은 래퍼 RPC가 2자 이상을 강제';

create index if not exists admin_audit_logs_created_idx
  on public.admin_audit_logs (created_at desc);
create index if not exists admin_audit_logs_actor_idx
  on public.admin_audit_logs (actor_id, created_at desc);
create index if not exists admin_audit_logs_company_idx
  on public.admin_audit_logs (target_company_id, created_at desc);
create index if not exists admin_audit_logs_action_idx
  on public.admin_audit_logs (action, created_at desc);

-- ─────────────────────────────────────────────
-- 2) 헬퍼 함수
-- ─────────────────────────────────────────────
create or replace function public.lf_is_super_admin()
returns boolean
language sql stable security definer set search_path = public
as $fn$
  select exists (
    select 1 from public.users u
     where u.id::text = auth.uid()::text
       and u.super_admin is true
  );
$fn$;
revoke all on function public.lf_is_super_admin() from public, anon;
grant execute on function public.lf_is_super_admin() to authenticated, service_role;

-- PostgREST 요청 헤더(request.headers GUC)에서 클라이언트 IP 만 꺼낸다.
-- SQL Editor/psql 처럼 헤더가 없는 문맥에서는 null.
create or replace function public.lf_client_ip()
returns text
language plpgsql stable security definer set search_path = public
as $fn$
declare
  h jsonb;
begin
  begin
    h := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  exception when others then
    return null;
  end;
  return nullif(btrim(split_part(
    coalesce(h->>'x-forwarded-for', h->>'cf-connecting-ip', h->>'x-real-ip', ''), ',', 1)), '');
end;
$fn$;
revoke all on function public.lf_client_ip() from public, anon;
grant execute on function public.lf_client_ip() to authenticated, service_role;

-- p_row 에서 p_cols 중 'p_other 와 달라진 컬럼만'(p_other 가 null 이면 전체) jsonb 로.
create or replace function public.lf_admin_audit_pick(p_row jsonb, p_cols text[], p_other jsonb default null)
returns jsonb
language sql immutable
as $fn$
  select case
    when p_row is null then null
    else nullif((
      select jsonb_object_agg(k, p_row -> k)
        from unnest(p_cols) as k
       where p_row ? k
         and (p_other is null or (p_row -> k) is distinct from (p_other -> k))
    ), '{}'::jsonb)
  end;
$fn$;

-- 변경 1건을 감사 행 1개로 (트리거·수동 기록 공용 내부 함수)
create or replace function public.lf_admin_audit_write(
  p_actor_id text, p_action text, p_source text, p_function_name text,
  p_target_company text, p_target_user text, p_target_label text,
  p_before jsonb, p_after jsonb, p_reason text, p_ok boolean default true, p_error text default null)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare
  a record;
  h jsonb;
begin
  select id, name, email into a from public.users where id::text = p_actor_id;
  begin
    h := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  exception when others then
    h := '{}'::jsonb;
  end;
  insert into public.admin_audit_logs
    (actor_id, actor_email, actor_name, action, source, function_name,
     target_company_id, target_user_id, target_label, before, after, reason, ip, user_agent, ok, error_message)
  values
    (coalesce(p_actor_id, 'system'), a.email, a.name, p_action, coalesce(p_source, 'rpc'), p_function_name,
     p_target_company, p_target_user, p_target_label, p_before, p_after,
     nullif(btrim(coalesce(p_reason, '')), ''), public.lf_client_ip(),
     left(nullif(h->>'user-agent', ''), 300), coalesce(p_ok, true), p_error);
end;
$fn$;
revoke all on function public.lf_admin_audit_write(text, text, text, text, text, text, text, jsonb, jsonb, text, boolean, text)
  from public, anon, authenticated;

-- 행 변경 없는 조작(고아 계정 일괄 정리 등)을 래퍼가 직접 기록할 때
create or replace function public.lf_admin_audit_insert(
  p_action text, p_target_company text default null, p_target_user text default null,
  p_target_label text default null, p_before jsonb default null, p_after jsonb default null,
  p_reason text default null)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  if not public.lf_is_super_admin() then
    raise exception 'super_admin only' using errcode = '42501';
  end if;
  perform public.lf_admin_audit_write(auth.uid()::text, p_action, 'rpc', p_action,
    p_target_company, p_target_user, p_target_label, p_before, p_after, p_reason);
end;
$fn$;
revoke all on function public.lf_admin_audit_insert(text, text, text, text, jsonb, jsonb, text)
  from public, anon;
grant execute on function public.lf_admin_audit_insert(text, text, text, text, jsonb, jsonb, text) to authenticated;

-- ─────────────────────────────────────────────
-- 3) AFTER 트리거 본체 — 행이 바뀌는 모든 슈퍼어드민 조작을 자동 기록(백스톱)
--    래퍼 RPC 가 lf.audit_* GUC 를 세팅하면 그 action/reason/target 을 우선 사용한다.
-- ─────────────────────────────────────────────
create or replace function public.lf_admin_audit_change()
returns trigger
language plpgsql security definer set search_path = public
as $fn$
declare
  v_actor_id    text;
  v_reason      text;
  v_action      text;
  v_tgt_company_override text;
  v_actor       record;
  v_old         jsonb;
  v_new         jsonb;
  v_cols        text[];
  v_before      jsonb;
  v_after       jsonb;
  v_tgt_company text;
  v_tgt_user    text;
  v_label       text;
  v_super_old   boolean;
begin
  -- OLD/NEW 는 BEGIN 이후에만 읽는다(PL/pgSQL 트리거 안전)
  v_old := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else null end;
  v_new := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else null end;
  v_super_old := coalesce((case when tg_op in ('UPDATE', 'DELETE') then (v_old ->> 'super_admin')::boolean end), false);
  v_actor_id := nullif(current_setting('lf.audit_actor', true), '');
  v_reason := nullif(btrim(coalesce(current_setting('lf.audit_reason', true), '')), '');
  v_action := nullif(current_setting('lf.audit_action', true), '');
  v_tgt_company_override := nullif(current_setting('lf.audit_target_company', true), '');

  -- 다른 내부 함수(예: Phase 3 구독 미러 트리거)가 자기 변경을 감사에서 제외할 때
  if coalesce(current_setting('lf.audit_skip', true), '') = '1' then
    return coalesce(new, old);
  end if;
  v_actor_id := coalesce(v_actor_id, auth.uid()::text);
  if v_actor_id is null or v_actor_id = '' then
    return coalesce(new, old);
  end if;

  select id, name, email, super_admin into v_actor from public.users where id::text = v_actor_id;

  -- 행위자가 super_admin 이 아니면 기록하지 않는다 (일반 사용자·서비스 동작 무영향).
  -- 예외: super_admin 이 스스로 super_admin 을 해제하는 UPDATE 는 AFTER 시점에 super_admin=false 이므로 OLD 로 판정.
  if (v_actor.id is null or v_actor.super_admin is not true)
     and not (tg_table_name = 'users' and v_super_old and (v_old ->> 'id') = v_actor_id) then
    return coalesce(new, old);
  end if;

  begin
    if tg_table_name = 'users' then
      v_cols := array['name', 'email', 'role', 'team', 'company_id', 'company_display_name',
                     'super_admin', 'status', 'subscription_plan', 'subscription_status',
                     'subscription_end_date', 'max_members', 'data_deletion_at', 'account_type'];
      v_tgt_user := coalesce(v_new ->> 'id', v_old ->> 'id');
      v_tgt_company := coalesce(v_new ->> 'company_id', v_old ->> 'company_id');
      v_label := nullif(btrim(concat_ws(' ',
                   coalesce(v_new ->> 'name', v_old ->> 'name'),
                   '(' || coalesce(v_new ->> 'email', v_old ->> 'email') || ')')), '');
    elsif tg_table_name = 'announcements' then
      v_cols := array['title', 'body', 'level', 'target_company_id', 'starts_at', 'ends_at', 'active'];
      v_tgt_company := nullif(coalesce(v_new ->> 'target_company_id', v_old ->> 'target_company_id'), '');
      v_label := left(coalesce(v_new ->> 'title', v_old ->> 'title'), 120);
    elsif tg_table_name = 'qna' then
      v_cols := array['title', 'author_name', 'company_name', 'is_public', 'answer_count', 'brand_label'];
      v_tgt_company := nullif(coalesce(v_new ->> 'company_name', v_old ->> 'company_name'), '');
      v_label := left(coalesce(v_new ->> 'title', v_old ->> 'title'), 120);
    elsif tg_table_name = 'companies' then
      v_cols := array['company_name', 'name', 'plan', 'subscription_status', 'status',
                     'deleted_at', 'data_deletion_at',
                     'sub_plan', 'sub_status', 'sub_end_date', 'sub_max_members', 'sub_deletion_at'];
      v_tgt_company := coalesce(v_new ->> 'id', v_old ->> 'id');
      v_label := left(coalesce(v_new ->> 'company_name', v_new ->> 'name', v_old ->> 'company_name', v_old ->> 'name'), 120);
      -- 위 sub_* 컬럼은 Phase 3 전에는 존재하지 않으므로 jsonb ? 연산자로 안전하게 무시된다.
    else
      v_cols := array[]::text[];
    end if;

    v_before := public.lf_admin_audit_pick(v_old, v_cols, v_new);
    v_after  := public.lf_admin_audit_pick(v_new, v_cols, v_old);

    -- action: 래퍼가 지정한 GUC 우선, 없으면 컬럼 변화로 추정
    if v_action is null then
      if tg_table_name = 'users' then
        if tg_op = 'INSERT' then v_action := 'user.create';
        elsif tg_op = 'DELETE' then v_action := 'user.delete';
        elsif (v_old ->> 'super_admin') is distinct from (v_new ->> 'super_admin') then
          v_action := case when coalesce((v_new ->> 'super_admin')::boolean, false)
                           then 'user.super_admin_grant' else 'user.super_admin_revoke' end;
        elsif (v_old ->> 'status') is distinct from (v_new ->> 'status') then
          v_action := case when v_new ->> 'status' = 'suspended' then 'user.suspend' else 'user.restore' end;
        elsif (v_old ->> 'company_id') is distinct from (v_new ->> 'company_id') then
          v_action := 'user.company_move';
        elsif (v_old ->> 'subscription_plan') is distinct from (v_new ->> 'subscription_plan')
           or (v_old ->> 'subscription_status') is distinct from (v_new ->> 'subscription_status')
           or (v_old ->> 'subscription_end_date') is distinct from (v_new ->> 'subscription_end_date')
           or (v_old ->> 'max_members') is distinct from (v_new ->> 'max_members') then
          v_action := 'subscription.update';
        else
          v_action := 'user.update';
        end if;
      elsif tg_table_name = 'announcements' then
        v_action := case tg_op when 'INSERT' then 'notice.create'
                               when 'UPDATE' then 'notice.update'
                               else 'notice.delete' end;
      elsif tg_table_name = 'qna' then
        v_action := case tg_op when 'INSERT' then 'qna.create'
                               when 'UPDATE' then 'qna.update'
                               else 'qna.delete' end;
      elsif tg_table_name = 'companies' then
        v_action := case tg_op when 'INSERT' then 'company.create'
                               when 'UPDATE' then 'company.update'
                               else 'company.delete' end;
      else
        v_action := lower(tg_table_name) || '.' || lower(tg_op);
      end if;
    end if;

    if v_tgt_company_override is not null then
      v_tgt_company := v_tgt_company_override;
    end if;

    -- 같은 트랜잭션의 마지막 동작만 남기지 않도록 트리거는 매번 기록한다(한 RPC 가 여러 행을 바꾸면 행마다 1건).
    perform public.lf_admin_audit_write(v_actor_id, v_action, 'trigger', tg_name,
      v_tgt_company, v_tgt_user, v_label, v_before, v_after, v_reason);
  exception when others then
    -- 감사 기록 실패가 원래 운영자 조작을 깨뜨리지 않는다(기존 lib/api-keys/audit.ts 와 같은 원칙).
    raise warning '[admin_audit] 기록 실패: % (%)', sqlerrm, sqlstate;
  end;

  return coalesce(new, old);
end;
$fn$;
revoke all on function public.lf_admin_audit_change() from public, anon, authenticated;

drop trigger if exists trg_admin_audit_users on public.users;
create trigger trg_admin_audit_users
  after insert or update or delete on public.users
  for each row execute function public.lf_admin_audit_change();

drop trigger if exists trg_admin_audit_announcements on public.announcements;
create trigger trg_admin_audit_announcements
  after insert or update or delete on public.announcements
  for each row execute function public.lf_admin_audit_change();

drop trigger if exists trg_admin_audit_qna on public.qna;
create trigger trg_admin_audit_qna
  after insert or update or delete on public.qna
  for each row execute function public.lf_admin_audit_change();

drop trigger if exists trg_admin_audit_companies on public.companies;
create trigger trg_admin_audit_companies
  after insert or update or delete on public.companies
  for each row execute function public.lf_admin_audit_change();

-- ─────────────────────────────────────────────
-- 4) RLS · 권한 — super_admin SELECT 전용, 클라이언트 INSERT/UPDATE/DELETE 전면 차단
-- ─────────────────────────────────────────────
alter table public.admin_audit_logs enable row level security;

drop policy if exists admin_audit_logs_select_super_admin on public.admin_audit_logs;
create policy admin_audit_logs_select_super_admin
  on public.admin_audit_logs for select to authenticated
  using (public.lf_is_super_admin());

-- 정책이 없어도 Supabase 기본 grant 가 남아 있으므로 명시적으로 회수한다.
revoke all on public.admin_audit_logs from anon, authenticated;
grant select on public.admin_audit_logs to authenticated;
grant all on public.admin_audit_logs to service_role;
grant usage, select on sequence public.admin_audit_logs_id_seq to service_role;

-- (선택 강화) UPDATE/DELETE 자체를 DB 가 거부 — postgres/SQL Editor 만 예외
create or replace function public.lf_admin_audit_immutable()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if current_user not in ('postgres', 'supabase_admin') then
    raise exception 'admin_audit_logs is append-only' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$fn$;
drop trigger if exists trg_admin_audit_immutable on public.admin_audit_logs;
create trigger trg_admin_audit_immutable
  before update or delete on public.admin_audit_logs
  for each row execute function public.lf_admin_audit_immutable();

-- ─────────────────────────────────────────────
-- 5) 래퍼 내부 헬퍼 — super_admin 확인 + 사유 필수 + GUC 세팅 (트랜잭션 로컬)
-- ─────────────────────────────────────────────
create or replace function public.lf_admin_begin_audit(
  p_action text, p_reason text, p_require_reason boolean default true, p_target_company text default null)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  if not public.lf_is_super_admin() then
    raise exception 'super_admin only' using errcode = '42501';
  end if;
  if coalesce(p_require_reason, true) and char_length(btrim(coalesce(p_reason, ''))) < 2 then
    raise exception 'reason_required: 사유를 2자 이상 입력해 주세요.' using errcode = '22023';
  end if;
  perform set_config('lf.audit_actor', auth.uid()::text, true);
  perform set_config('lf.audit_reason', btrim(coalesce(p_reason, '')), true);
  perform set_config('lf.audit_action', p_action, true);
  if p_target_company is not null then
    perform set_config('lf.audit_target_company', p_target_company, true);
  end if;
end;
$fn$;
revoke all on function public.lf_admin_begin_audit(text, text, boolean, text) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 6) 래퍼 RPC — 클라이언트는 이 함수들만 호출한다 (사유 필수 · super_admin 확인 · SECURITY DEFINER)
--    기존 RPC(update_company_subscription 등)는 그대로 호출 — 본체 무수정.
-- ─────────────────────────────────────────────

-- 6-1) 구독(사용자 행) 수정 — /admin › 구독 관리 탭의 '수정' 저장
--      ※ max_members 는 plan='company' 일 때만 변경한다(다른 플랜으로 바꿀 때 1 로 덮어쓰던 버그 제거).
create or replace function public.lf_admin_update_subscription(
  p_user_id text, p_plan text, p_status text, p_end_date timestamptz, p_max_members int, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare v_old jsonb;
begin
  perform public.lf_admin_begin_audit('subscription.update', p_reason, true);
  if p_plan not in ('trial', 'pro', 'company', 'expired') then
    raise exception 'invalid plan: %', p_plan using errcode = '22023';
  end if;
  if p_status not in ('active', 'expired', 'cancelled') then
    raise exception 'invalid status: %', p_status using errcode = '22023';
  end if;
  if p_user_id = auth.uid()::text and p_plan <> coalesce((select subscription_plan from public.users where id = p_user_id), 'trial') then
    raise exception 'self_change_blocked: 본인 구독은 바꿀 수 없어요.' using errcode = '42501';
  end if;
  update public.users
     set subscription_plan = p_plan,
         subscription_status = p_status,
         subscription_end_date = p_end_date,
         max_members = case when p_plan = 'company' then coalesce(p_max_members, max_members, 5) else max_members end,
         updated_at = now()
   where id::text = p_user_id;
  if not found then raise exception 'user_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_update_subscription(text, text, text, timestamptz, int, text) from public, anon;
grant execute on function public.lf_admin_update_subscription(text, text, text, timestamptz, int, text) to authenticated;

-- 6-2) SuperAdmin 부여/해제 — 본인·마지막 1명 해제 금지
create or replace function public.lf_admin_set_super_admin(
  p_user_id text, p_grant boolean, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare v_cnt int;
begin
  perform public.lf_admin_begin_audit(case when p_grant then 'user.super_admin_grant' else 'user.super_admin_revoke' end, p_reason, true);
  if p_user_id = auth.uid()::text then
    raise exception 'self_change_blocked: 본인 SuperAdmin 권한은 바꿀 수 없어요.' using errcode = '42501';
  end if;
  if not p_grant then
    select count(*) into v_cnt from public.users where super_admin is true;
    if v_cnt <= 1 then
      raise exception 'last_super_admin: 마지막 SuperAdmin 은 해제할 수 없어요.' using errcode = '42501';
    end if;
  end if;
  update public.users set super_admin = p_grant, updated_at = now() where id::text = p_user_id;
  if not found then raise exception 'user_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_set_super_admin(text, boolean, text) from public, anon;
grant execute on function public.lf_admin_set_super_admin(text, boolean, text) to authenticated;

-- 6-3) 계정 정지/복구 — 본인 계정 금지
create or replace function public.lf_admin_set_user_status(
  p_user_id text, p_status text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  if p_status not in ('approved', 'suspended') then
    raise exception 'invalid status: %', p_status using errcode = '22023';
  end if;
  perform public.lf_admin_begin_audit(case when p_status = 'suspended' then 'user.suspend' else 'user.restore' end, p_reason, true);
  if p_user_id = auth.uid()::text then
    raise exception 'self_change_blocked: 본인 계정 상태는 바꿀 수 없어요.' using errcode = '42501';
  end if;
  update public.users set status = p_status, updated_at = now() where id::text = p_user_id;
  if not found then raise exception 'user_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_set_user_status(text, text, text) from public, anon;
grant execute on function public.lf_admin_set_user_status(text, text, text) to authenticated;

-- 6-4) 강제 탈퇴(계정 삭제) — 기존 admin_delete_user 그대로 호출
create or replace function public.lf_admin_delete_user(p_uid text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('user.delete', p_reason, true);
  if p_uid = auth.uid()::text then
    raise exception 'self_change_blocked: 본인 계정은 삭제할 수 없어요.' using errcode = '42501';
  end if;
  perform * from public.admin_delete_user(p_uid => p_uid);
end;
$fn$;
revoke all on function public.lf_admin_delete_user(text, text) from public, anon;
grant execute on function public.lf_admin_delete_user(text, text) to authenticated;

-- 6-5) 목록에 없는 가입 계정 일괄 정리 — auth.users 만 지워 public.users 트리거가 안 걸리므로 수동 기록
create or replace function public.lf_admin_purge_orphan_auth_users(p_reason text)
returns int
language plpgsql security definer set search_path = public
as $fn$
declare v_cnt int := null;
begin
  perform public.lf_admin_begin_audit('user.purge_orphans', p_reason, true);
  -- 기존 함수의 반환형(건수 int 인지 void 인지)은 sql/00_precheck_readonly.sql [7] 로 먼저 확인한다.
  -- 건수(int/numeric)면 받아서 감사 after 에 남기고, 아니면 실행만 한다.
  begin
    execute 'select public.admin_purge_orphan_auth_users()::int' into v_cnt;
  exception when others then
    perform * from public.admin_purge_orphan_auth_users();
  end;
  perform public.lf_admin_audit_insert('user.purge_orphans', null, null,
    case when v_cnt is null then '목록에 없는 가입 계정 일괄 정리' else format('목록에 없는 가입 계정 %s개', v_cnt) end,
    null, jsonb_build_object('purged_count', v_cnt), p_reason);
  return coalesce(v_cnt, 0);
end;
$fn$;
revoke all on function public.lf_admin_purge_orphan_auth_users(text) from public, anon;
grant execute on function public.lf_admin_purge_orphan_auth_users(text) to authenticated;

-- 6-6) Q&A 질문 삭제 (운영자)
create or replace function public.lf_admin_delete_qna(p_qna_id text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('qna.delete', p_reason, true);
  delete from public.qna where id::text = p_qna_id;
  if not found then raise exception 'qna_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_delete_qna(text, text) from public, anon;
grant execute on function public.lf_admin_delete_qna(text, text) to authenticated;

-- 6-7) 공지 등록 / 표시 토글 / 삭제
create or replace function public.lf_admin_notice_save(
  p_id text, p_title text, p_body text, p_level text,
  p_target_company_id text, p_starts_at timestamptz, p_ends_at timestamptz, p_reason text default null)
returns text
language plpgsql security definer set search_path = public
as $fn$
declare v_id text;
begin
  perform public.lf_admin_begin_audit(case when p_id is null then 'notice.create' else 'notice.update' end, p_reason, false);
  if coalesce(btrim(p_title), '') = '' then
    raise exception 'title_required' using errcode = '22023';
  end if;
  if p_level not in ('info', 'warn', 'urgent') then
    raise exception 'invalid level: %', p_level using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.announcements (title, body, level, target_company_id, starts_at, ends_at, active)
    values (btrim(p_title), nullif(btrim(coalesce(p_body, '')), ''), p_level,
            nullif(p_target_company_id, ''), coalesce(p_starts_at, now()), p_ends_at, true)
    returning id::text into v_id;
    return v_id;
  else
    update public.announcements
       set title = btrim(p_title), body = nullif(btrim(coalesce(p_body, '')), ''), level = p_level,
           target_company_id = nullif(p_target_company_id, ''), starts_at = coalesce(p_starts_at, starts_at),
           ends_at = p_ends_at
     where id::text = p_id;
    if not found then raise exception 'notice_not_found' using errcode = 'P0002'; end if;
    return p_id;
  end if;
end;
$fn$;
revoke all on function public.lf_admin_notice_save(text, text, text, text, text, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.lf_admin_notice_save(text, text, text, text, text, timestamptz, timestamptz, text) to authenticated;

create or replace function public.lf_admin_notice_toggle(p_id text, p_active boolean, p_reason text default null)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('notice.update', p_reason, false);
  update public.announcements set active = p_active where id::text = p_id;
  if not found then raise exception 'notice_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_notice_toggle(text, boolean, text) from public, anon;
grant execute on function public.lf_admin_notice_toggle(text, boolean, text) to authenticated;

create or replace function public.lf_admin_notice_delete(p_id text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('notice.delete', p_reason, true);
  delete from public.announcements where id::text = p_id;
  if not found then raise exception 'notice_not_found' using errcode = 'P0002'; end if;
end;
$fn$;
revoke all on function public.lf_admin_notice_delete(text, text) from public, anon;
grant execute on function public.lf_admin_notice_delete(text, text) to authenticated;

-- 6-8) 회사 관리 RPC 래퍼 4종 (기존 RPC 본체는 그대로 호출)
create or replace function public.lf_admin_update_company_subscription(
  p_admin_id text, p_plan text, p_status text, p_end_date timestamptz, p_max_members int, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare v_action text;
begin
  v_action := case when p_status = 'cancelled' then 'company.suspend'
                   when p_plan = 'company' and p_status = 'active' then 'company.subscription_activate'
                   when p_plan = 'trial' then 'company.trial_extend'
                   else 'company.subscription_update' end;
  perform public.lf_admin_begin_audit(v_action, p_reason, true);
  perform public.update_company_subscription(
    p_admin_id => p_admin_id, p_plan => p_plan, p_status => p_status,
    p_end_date => p_end_date, p_max_members => p_max_members);
end;
$fn$;
revoke all on function public.lf_admin_update_company_subscription(text, text, text, timestamptz, int, text) from public, anon;
grant execute on function public.lf_admin_update_company_subscription(text, text, text, timestamptz, int, text) to authenticated;

create or replace function public.lf_admin_schedule_company_deletion(p_admin_id text, p_days int, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('company.deletion_schedule', p_reason, true);
  perform public.schedule_company_deletion(p_admin_id => p_admin_id, p_days => p_days);
end;
$fn$;
revoke all on function public.lf_admin_schedule_company_deletion(text, int, text) from public, anon;
grant execute on function public.lf_admin_schedule_company_deletion(text, int, text) to authenticated;

create or replace function public.lf_admin_cancel_company_deletion(p_admin_id text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
begin
  perform public.lf_admin_begin_audit('company.deletion_cancel', p_reason, true);
  perform public.cancel_company_deletion(p_admin_id => p_admin_id);
end;
$fn$;
revoke all on function public.lf_admin_cancel_company_deletion(text, text) from public, anon;
grant execute on function public.lf_admin_cancel_company_deletion(text, text) to authenticated;

create or replace function public.lf_admin_delete_company_permanently(
  p_company_id text, p_confirm_name text, p_reason text)
returns void
language plpgsql security definer set search_path = public
as $fn$
declare v_name text;
begin
  perform public.lf_admin_begin_audit('company.delete', p_reason, true, p_company_id);
  select coalesce(company_name, name) into v_name from public.companies where id = p_company_id;
  if v_name is null then raise exception 'company_not_found' using errcode = 'P0002'; end if;
  if btrim(coalesce(p_confirm_name, '')) <> v_name then
    raise exception 'confirm_mismatch: 회사명이 일치하지 않아요.' using errcode = '22023';
  end if;
  perform public.delete_company_permanently(p_company_id => p_company_id);
end;
$fn$;
revoke all on function public.lf_admin_delete_company_permanently(text, text, text) from public, anon;
grant execute on function public.lf_admin_delete_company_permanently(text, text, text) to authenticated;

-- ─────────────────────────────────────────────
-- 7) 관리자 감사 로그 목록 조회 RPC (선택 — 직접 select 로 충분하면 안 만들어도 됨)
--    지금은 RLS SELECT 정책만으로 supabase.from('admin_audit_logs').select(...) 가능.
-- ─────────────────────────────────────────────
notify pgrst, 'reload schema';

-- 적용 확인 (읽기 전용)
select table_name from information_schema.tables
 where table_schema = 'public' and table_name = 'admin_audit_logs';
select tgname from pg_trigger
 where tgrelid in ('public.users'::regclass, 'public.announcements'::regclass,
                   'public.qna'::regclass, 'public.companies'::regclass)
   and not tgisinternal;
select proname from pg_proc
 where pronamespace = 'public'::regnamespace and (proname like 'lf_admin_%' or proname in ('lf_is_super_admin', 'lf_client_ip'));
