-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 초대 플로우 P0·P1 보안·버그 일괄 수정 마이그레이션
--  (2026-12-31 · 실DB Supabase liftfield `jeaxgivmcvfoungwcxau`)
--
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--  ※ 여러 번 실행해도 안전합니다 (if not exists / create or replace / drop policy if exists).
--  ※ 되돌리기: supabase/rollback_invite_security_p0_p1.sql
--
--  다루는 항목
--   [S1] invitations RLS 켜기 + 정책 교체(같은 회사 조회·관리자만 쓰기) + anon 권한 전부 회수
--        + 가입 미리보기 lf_invite_preview(p_code) SECURITY DEFINER RPC (최소 필드)
--   [S2] anon 실행 가능 RPC 회수 + 권한 체크 보강
--        (increment_invitation_used_count · get_company_subscription · rename_team · delete_team)
--        + get_company_subscription: 대표 관리자(created_at ASC) 기준 고정 · max_members 반환 추가
--   [S3] users self-INSERT 보안 보강 — BEFORE INSERT 트리거(trg_guard_user_insert) + users_self_insert 정책 제거
--   [B1] lf_personal_join_company 최종 UPDATE 직전 privileged 플래그
--   [B2] max_members 좌석 수 실제 강제 (lf_accept_invite · lf_personal_join_company · lf_invite_preview)
--   [B3] invitations.role 컬럼 추가 + 초대 수락 RPC(lf_accept_invite)에서 role 부여
--   [B5] 초대 수락을 원자적 RPC(lf_accept_invite)로 통합 (used_count 레이스 해소)
--
--  선행 조건: 2026-12-31 현재 실DB 상태 (impersonation_sessions · admin_audit_logs ·
--             feature_flags 적용 후, 기준 커밋 2aff9b7)
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 0) invitations.role 컬럼 — 'member' | 'admin' (기본값 member, 기존 행은 member)
-- ────────────────────────────────────────────────────────────────────────
alter table public.invitations
  add column if not exists role text not null default 'member';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_role_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    alter table public.invitations
      add constraint invitations_role_check check (role in ('member', 'admin'));
  end if;
end $$;

comment on column public.invitations.role is
  '초대 수락 시 부여할 역할: member(팀원) | admin(추가 관리자). 기본 member';


-- ────────────────────────────────────────────────────────────────────────
-- 1) 좌석 기준 헬퍼 — 회사 대표 관리자(role=admin 중 가장 먼저 만든 사람)의 max_members
--    · 내부 전용(익명/로그인 사용자에게 직접 EXECUTE 를 주지 않는다)
--    · 관리자 행이 없거나 max_members 가 null 이면 무제한(2147483647)으로 본다
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.lf_company_seat_limit(p_company_id text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select coalesce(u.max_members, 2147483647)
       from public.users u
      where u.company_id::text = p_company_id
        and u.role = 'admin'
      order by u.created_at asc nulls last, u.id asc
      limit 1),
    2147483647
  );
$$;

revoke all on function public.lf_company_seat_limit(text) from public, anon, authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 2) [S1] 가입 미리보기 — lf_invite_preview(p_code text)
--    · 로그인 전(signup?code=) · 개인 계정(join?code=) 에서 초대코드 유효성만 확인
--    · 반환 최소 필드: state · company_display_name · team_name · role · remaining · expire_at
--      (owner_name · company_id · code 등 민감/불필요 정보 미노출)
--    · state: ok | not_found | inactive | expired | full | seats_full
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.lf_invite_preview(p_code text)
returns table (
  state text,
  company_display_name text,
  team_name text,
  role text,
  remaining integer,
  expire_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_code       text := upper(btrim(coalesce(p_code, '')));
  v_inv        public.invitations%rowtype;
  v_seat_limit integer;
  v_seat_used  integer;
  v_remaining  integer;
begin
  if v_code = '' then
    return query select 'not_found'::text, null::text, null::text, null::text, 0, null::timestamptz;
    return;
  end if;

  select * into v_inv
    from public.invitations i
   where upper(btrim(i.code)) = v_code
   order by (i.status = 'active') desc, i.created_at desc nulls last, i.id desc
   limit 1;

  if not found then
    return query select 'not_found'::text, null::text, null::text, null::text, 0, null::timestamptz;
    return;
  end if;

  v_seat_limit := public.lf_company_seat_limit(v_inv.company_id);
  select count(*)::int into v_seat_used
    from public.users u
   where u.company_id = v_inv.company_id;

  v_remaining := least(
    greatest(coalesce(v_inv.max_members, 0) - coalesce(v_inv.used_count, 0), 0),
    greatest(v_seat_limit - v_seat_used, 0)
  );

  if coalesce(v_inv.status, '') <> 'active' then
    return query select 'inactive'::text, v_inv.company_display_name, v_inv.team_name,
                        coalesce(v_inv.role, 'member'), 0, v_inv.expire_at;
  elsif v_inv.expire_at is not null and v_inv.expire_at < now() then
    return query select 'expired'::text, v_inv.company_display_name, v_inv.team_name,
                        coalesce(v_inv.role, 'member'), v_remaining, v_inv.expire_at;
  elsif coalesce(v_inv.used_count, 0) >= coalesce(v_inv.max_members, 0) then
    return query select 'full'::text, v_inv.company_display_name, v_inv.team_name,
                        coalesce(v_inv.role, 'member'), 0, v_inv.expire_at;
  elsif v_remaining <= 0 then
    return query select 'seats_full'::text, v_inv.company_display_name, v_inv.team_name,
                        coalesce(v_inv.role, 'member'), 0, v_inv.expire_at;
  else
    return query select 'ok'::text, v_inv.company_display_name, v_inv.team_name,
                        coalesce(v_inv.role, 'member'), v_remaining, v_inv.expire_at;
  end if;
end $$;

revoke all on function public.lf_invite_preview(text) from public;
grant execute on function public.lf_invite_preview(text) to anon, authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 3) [S1] invitations RLS 켜기 + 정책 교체 + 권한 회수
--    · 기존: RLS OFF · invitations_auth(ALL, auth.uid() IS NOT NULL) · invitations_public_read(SELECT, anon)
--    · 교체: 같은 회사 조회 / 같은 회사 관리자만 쓰기 / super_admin 허용
--    · 대리접속 읽기전용 강제(RESTRICTIVE) 2개도 다른 업무 테이블과 동일하게 부착
-- ────────────────────────────────────────────────────────────────────────
alter table public.invitations enable row level security;

drop policy if exists "auth users only"        on public.invitations;
drop policy if exists "invitations_public_read" on public.invitations;
drop policy if exists invitations_select_company on public.invitations;
drop policy if exists invitations_insert_admin   on public.invitations;
drop policy if exists invitations_update_admin   on public.invitations;
drop policy if exists invitations_delete_admin   on public.invitations;
drop policy if exists lf_imp_block_writes        on public.invitations;
drop policy if exists lf_imp_block_delete        on public.invitations;

create policy invitations_select_company on public.invitations
  for select to authenticated
  using (company_id = public.my_company_id() or public.lf_is_super_admin());

create policy invitations_insert_admin on public.invitations
  for insert to authenticated
  with check (public.lf_is_super_admin()
              or (company_id = public.my_company_id() and public.is_company_admin()));

create policy invitations_update_admin on public.invitations
  for update to authenticated
  using (public.lf_is_super_admin()
         or (company_id = public.my_company_id() and public.is_company_admin()))
  with check (public.lf_is_super_admin()
              or company_id = public.my_company_id());

create policy invitations_delete_admin on public.invitations
  for delete to authenticated
  using (public.lf_is_super_admin()
         or (company_id = public.my_company_id() and public.is_company_admin()));

create policy lf_imp_block_writes on public.invitations
  as restrictive for all to authenticated
  using (true)
  with check (not public.lf_impersonation_is_readonly());

create policy lf_imp_block_delete on public.invitations
  as restrictive for delete to authenticated
  using (not public.lf_impersonation_is_readonly());

-- anon: 초대코드 테이블에 대한 모든 권한 회수 (SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER)
revoke all on table public.invitations from anon, authenticated;
grant select, insert, update, delete on table public.invitations to authenticated;
grant all on table public.invitations to service_role;


-- ────────────────────────────────────────────────────────────────────────
-- 4) [S2] anon 실행 허용 RPC 4개 — anon·PUBLIC 회수 + 본문 권한 체크 보강
-- ────────────────────────────────────────────────────────────────────────

-- 4-1) increment_invitation_used_count — 같은 회사 관리자만 (기존: 누구나 아무 초대나 +1 가능)
create or replace function public.increment_invitation_used_count(invitation_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company text;
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  select i.company_id::text into v_company
    from public.invitations i
   where i.id = $1;

  if v_company is null then
    raise exception '초대코드를 찾을 수 없어요.' using errcode = 'P0001';
  end if;

  if not (public.lf_is_super_admin()
          or (v_company = public.my_company_id() and public.is_company_admin())) then
    raise exception '권한 없음: 같은 회사 관리자만 초대 인원을 변경할 수 있어요.'
      using errcode = '42501';
  end if;

  update public.invitations i
     set used_count = coalesce(i.used_count, 0) + 1
   where i.id = $1;
end $$;

revoke all on function public.increment_invitation_used_count(text) from public, anon;
grant execute on function public.increment_invitation_used_count(text) to authenticated;


-- 4-2) get_company_subscription — 반환 타입 변경(max_members 추가)이라 drop 후 재생성
--      · 대표 관리자 기준 고정: ORDER BY created_at ASC (추가 관리자 초대 시 꼬임 방지)
--      · 로그인 + 자기 회사(또는 super_admin)만 조회 가능
drop function if exists public.get_company_subscription(text);

create function public.get_company_subscription(p_company_id text)
returns table (
  subscription_status text,
  subscription_plan text,
  subscription_end_date timestamptz,
  data_deletion_at timestamptz,
  max_members integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  if not (public.lf_is_super_admin() or p_company_id = public.my_company_id()) then
    raise exception '권한 없음: 다른 회사의 구독 정보는 볼 수 없어요.'
      using errcode = '42501';
  end if;

  return query
    select u.subscription_status,
           u.subscription_plan,
           u.subscription_end_date,
           u.data_deletion_at,
           u.max_members
      from public.users u
     where u.company_id = p_company_id
       and u.role = 'admin'
     order by u.created_at asc nulls last, u.id asc
     limit 1;
end $$;

revoke all on function public.get_company_subscription(text) from public, anon;
grant execute on function public.get_company_subscription(text) to authenticated;


-- 4-3) rename_team — 같은 회사 관리자만 (기존: 누구나 남의 회사 팀 이름 변경 가능)
create or replace function public.rename_team(p_company_id uuid, p_old_name text, p_new_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  if not (public.lf_is_super_admin()
          or (p_company_id::text = public.my_company_id() and public.is_company_admin())) then
    raise exception '권한 없음: 같은 회사 관리자만 팀 이름을 바꿀 수 있어요.'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.teams
    where company_id::text = p_company_id::text and name = p_new_name
  ) then
    raise exception '이미 존재하는 팀 이름이에요.';
  end if;

  update public.teams
  set name = p_new_name
  where company_id::text = p_company_id::text and name = p_old_name;

  update public.users
  set team = p_new_name
  where company_id::text = p_company_id::text and team = p_old_name;

  update public.sites
  set team = p_new_name
  where company_id::text = p_company_id::text and team = p_old_name;

  update public.invitations
  set team_name = p_new_name
  where company_id::text = p_company_id::text and team_name = p_old_name;
end $$;

revoke all on function public.rename_team(uuid, text, text) from public, anon;
grant execute on function public.rename_team(uuid, text, text) to authenticated;


-- 4-4) delete_team — 같은 회사 관리자만 (기존: 권한 체크 0)
create or replace function public.delete_team(p_company_id uuid, p_team_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  if not (public.lf_is_super_admin()
          or (p_company_id::text = public.my_company_id() and public.is_company_admin())) then
    raise exception '권한 없음: 같은 회사 관리자만 팀을 삭제할 수 있어요.'
      using errcode = '42501';
  end if;

  update public.users
  set team = ''
  where company_id::text = p_company_id::text and team = p_team_name;

  update public.sites
  set team = ''
  where company_id::text = p_company_id::text and team = p_team_name;

  update public.invitations
  set status = 'expired'
  where company_id::text = p_company_id::text and team_name = p_team_name;

  delete from public.teams
  where company_id::text = p_company_id::text and name = p_team_name;
end $$;

revoke all on function public.delete_team(uuid, text) from public, anon;
grant execute on function public.delete_team(uuid, text) to authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 5) [S3] users self-INSERT 보강
--    · 기존: users_self_insert (INSERT WITH CHECK true, anon 포함) →
--            인증만 하면 누구나 super_admin=true / 남의 회사 company_id 로 행을 넣을 수 있었음
--    · 조치: users_self_insert 정책 제거(본인 id 만 허용하는 "Users can insert their own row" 만 남김)
--            + BEFORE INSERT 트리거 trg_guard_user_insert 로 값 검증
--    · 정상 가입(lib/onboarding.ts)의 두 경로는 그대로 통과:
--        - 개인 워크스페이스: role=admin · account_type=personal · plan=personal · max_members=1
--        - 새 회사(체험):     role=admin · plan=trial · status=active · max_members<=5 · end_date<=now+16d
--    · 초대 합류는 lf_accept_invite (SECURITY DEFINER, privileged='on') 경로로만
-- ────────────────────────────────────────────────────────────────────────
drop policy if exists users_self_insert on public.users;

create or replace function public.trg_guard_user_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_uid text := auth.uid()::text;
begin
  -- SQL Editor · service_role : auth.uid() 없음 → 그대로 통과
  if caller_uid is null or caller_uid = '' then
    return new;
  end if;

  -- 신뢰된 서버 함수(lf_accept_invite 등)가 켠 플래그 → 통과
  if coalesce(current_setting('liftfield.privileged', true), 'off') = 'on' then
    return new;
  end if;

  -- 개발자는 그대로 통과
  if exists (select 1 from public.users u where u.id::text = caller_uid and u.super_admin is true) then
    return new;
  end if;

  -- ① 본인 행만 만들 수 있다
  if new.id::text is distinct from caller_uid then
    raise exception '권한 없음: 본인 계정만 만들 수 있어요' using errcode = '42501';
  end if;

  -- ② super_admin 승격 차단
  if coalesce(new.super_admin, false) is true then
    raise exception '권한 없음: 개발자 권한은 직접 부여할 수 없어요' using errcode = '42501';
  end if;

  -- ③ 회사 정보 필수
  if new.company_id is null or btrim(new.company_id::text) = '' then
    raise exception '회사 정보가 필요해요. 초대코드 또는 새 회사·개인 가입으로 시작해주세요.' using errcode = '23514';
  end if;

  -- ④ 이미 있는 회사(다른 사용자가 쓰는 company_id)로 임의 합류 차단 — 초대 RPC 로만
  if exists (select 1 from public.users u where u.company_id::text = new.company_id::text) then
    raise exception '이미 있는 회사에는 초대코드로만 합류할 수 있어요' using errcode = '42501';
  end if;

  -- ⑤ 같은 이름의 기존 회사로 이름 기반 재매핑(trg_join_existing_company) 유도 차단
  if new.company_display_name is not null and _norm_company(new.company_display_name) <> '' then
    if exists (
      select 1 from public.users u
       where u.company_id is not null
         and u.id::text <> new.id::text
         and _norm_company(u.company_display_name) = _norm_company(new.company_display_name)
    ) then
      raise exception '이미 가입된 회사 이름이에요. 같은 회사에 합류하려면 관리자에게 초대코드를 요청해주세요.'
        using errcode = '42501';
    end if;
  end if;

  -- ⑥ 새 워크스페이스는 관리자로만
  if new.role is distinct from 'admin' then
    raise exception '권한 없음: 새 워크스페이스는 관리자 계정으로만 만들 수 있어요' using errcode = '42501';
  end if;

  -- ⑦ 구독·좌석 값 제한 (개인 1명 / 새 회사는 체험 5명·15일)
  if coalesce(new.account_type, 'company') = 'personal' or new.subscription_plan = 'personal' then
    if new.subscription_plan is distinct from 'personal'
       or new.subscription_status is distinct from 'active'
       or coalesce(new.max_members, 1) > 1 then
      raise exception '권한 없음: 개인 계정 설정이 올바르지 않아요' using errcode = '42501';
    end if;
    new.account_type := 'personal';
  else
    if new.subscription_plan is distinct from 'trial'
       or new.subscription_status is distinct from 'active'
       or coalesce(new.max_members, 5) > 5
       or new.subscription_end_date is null
       or new.subscription_end_date > now() + interval '16 days' then
      raise exception '권한 없음: 새 회사 계정은 무료 체험으로만 시작할 수 있어요' using errcode = '42501';
    end if;
  end if;

  -- ⑧ 세부 권한은 비워 둔다
  new.permissions := '{}'::jsonb;
  new.super_admin := false;
  return new;
end $$;

drop trigger if exists guard_user_insert on public.users;
create trigger guard_user_insert
  before insert on public.users
  for each row execute function public.trg_guard_user_insert();


-- ────────────────────────────────────────────────────────────────────────
-- 6) [B4 연동] trg_join_existing_company — 신뢰된 함수(privileged='on')는 이름 기반 재매핑을 건너뛴다
--    (lf_accept_invite 가 초대의 company_id 를 그대로 넣을 수 있도록)
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.trg_join_existing_company()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_id text;
begin
  if coalesce(new.super_admin, false) then return new; end if;   -- 개발자는 제외
  if coalesce(current_setting('liftfield.privileged', true), 'off') = 'on' then
    return new;                                                  -- 신뢰된 서버 함수(초대 수락 등)는 건너뜀
  end if;
  if new.company_display_name is null or _norm_company(new.company_display_name) = '' then
    return new;
  end if;

  select u.company_id into existing_id
  from public.users u
  where u.company_id is not null
    and u.id::text <> new.id::text
    and _norm_company(u.company_display_name) = _norm_company(new.company_display_name)
  group by u.company_id
  order by count(*) desc
  limit 1;

  if existing_id is not null and existing_id is distinct from new.company_id then
    new.company_id           := existing_id;
    new.company_display_name := (select company_display_name from public.users
                                 where company_id = existing_id and company_display_name is not null
                                 limit 1);
    new.role                 := 'member';
    new.status               := 'pending';
    new.subscription_plan    := 'company';
  end if;
  return new;
end $$;


-- ────────────────────────────────────────────────────────────────────────
-- 7) [B3 · B2 · B5] 초대 수락 원자적 RPC — lf_accept_invite
--    · 신규 가입자가 첫 로그인 때(또는 세션이 있을 때) 호출하는 유일한 초대 합류 경로
--    · 한 트랜잭션에서: 초대 잠금(for update) → 상태/만료/인원/좌석 검증 →
--      users INSERT(role = invitations.role) → used_count + 1
--    · 좌석: 현재 회사 멤버 수 >= 대표 관리자 max_members 면 거부
--    · 이미 users 행이 있으면 아무 것도 하지 않고 성공 반환 (멱등)
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.lf_accept_invite(
  p_code text,
  p_name text default '',
  p_phone text default '',
  p_agree_marketing boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid         text := auth.uid()::text;
  v_email       text;
  v_code        text := upper(btrim(coalesce(p_code, '')));
  v_inv         public.invitations%rowtype;
  v_existing    public.users%rowtype;
  v_now         timestamptz := now();
  v_seat_limit  integer;
  v_seat_used   integer;
  v_role        text;
begin
  if v_uid is null or v_uid = '' then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  -- 이미 프로필이 있으면 멱등 성공
  select * into v_existing from public.users u where u.id::text = v_uid;
  if found then
    return jsonb_build_object(
      'ok', true, 'already_member', true,
      'company_id', v_existing.company_id,
      'company_display_name', coalesce(v_existing.company_display_name, ''),
      'team', coalesce(v_existing.team, ''),
      'role', coalesce(v_existing.role, 'member')
    );
  end if;

  if v_code = '' then
    raise exception '초대코드를 입력해주세요.' using errcode = 'P0001';
  end if;

  -- 초대 잠금 + 검증
  select * into v_inv
    from public.invitations i
   where upper(btrim(i.code)) = v_code
     and i.status = 'active'
   order by i.created_at desc nulls last, i.id desc
   limit 1
     for update;

  if not found then
    raise exception '유효하지 않거나 만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.' using errcode = 'P0001';
  end if;
  if v_inv.expire_at is not null and v_inv.expire_at < v_now then
    raise exception '만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.' using errcode = 'P0001';
  end if;
  if coalesce(v_inv.used_count, 0) >= coalesce(v_inv.max_members, 0) then
    raise exception '초대 가능 인원이 초과됐어요. 관리자에게 문의해주세요.' using errcode = 'P0001';
  end if;

  -- 좌석(회사 최대 인원) 검증
  v_seat_limit := public.lf_company_seat_limit(v_inv.company_id);
  select count(*)::int into v_seat_used
    from public.users u
   where u.company_id = v_inv.company_id;
  if v_seat_used >= v_seat_limit then
    raise exception '회사 최대 인원(%명)을 초과해 합류할 수 없어요. 관리자에게 문의해주세요.', v_seat_limit
      using errcode = 'P0001';
  end if;

  v_role := case when coalesce(v_inv.role, 'member') = 'admin' then 'admin' else 'member' end;

  v_email := coalesce(
    (select au.email from auth.users au where au.id::text = v_uid),
    auth.jwt() ->> 'email',
    ''
  );

  -- 아래 INSERT 는 신뢰된 서버 동작 — 값 검증 트리거(guard_user_insert · join_existing_company)를 통과시킨다
  perform set_config('liftfield.privileged', 'on', true);

  insert into public.users (
    id, email, name, phone, role, team, status, permissions,
    company_id, company_display_name, super_admin, account_type,
    subscription_plan, subscription_status, subscription,
    max_members, joined_at, created_at, updated_at,
    agree_marketing, created_from
  ) values (
    v_uid, v_email, coalesce(p_name, ''), coalesce(p_phone, ''),
    v_role, coalesce(v_inv.team_name, ''), 'approved', '{}'::jsonb,
    v_inv.company_id, coalesce(v_inv.company_display_name, ''), false, 'company',
    'company', 'active', 'company',
    1, v_now, v_now, v_now,
    coalesce(p_agree_marketing, false), 'web_signup'
  );

  update public.invitations i
     set used_count = coalesce(i.used_count, 0) + 1
   where i.id = v_inv.id;

  return jsonb_build_object(
    'ok', true, 'already_member', false,
    'company_id', v_inv.company_id,
    'company_display_name', coalesce(v_inv.company_display_name, ''),
    'team', coalesce(v_inv.team_name, ''),
    'role', v_role
  );
end $$;

revoke all on function public.lf_accept_invite(text, text, text, boolean) from public, anon;
grant execute on function public.lf_accept_invite(text, text, text, boolean) to authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 8) [B1 · B2 · B3] lf_personal_join_company — 개인 → 회사 합류
--    · 최종 UPDATE users 직전에 set_config('liftfield.privileged','on', true) — B1 (트리거 차단 해소)
--    · 좌석(회사 최대 인원) 검증 추가 — B2
--    · role = invitations.role (팀원 / 추가 관리자) — B3
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.lf_personal_join_company(
  p_code text,
  p_move_data boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        text;
  v_user       public.users%rowtype;
  v_inv        public.invitations%rowtype;
  v_code       text;
  v_team       text;
  v_old        text;
  v_new        text;
  v_now        timestamptz := now();
  v_move       boolean := coalesce(p_move_data, true);
  v_moved      jsonb := '{}'::jsonb;
  v_cnt        bigint;
  v_dup_safety bigint := 0;
  v_sub_type   text;
  v_sub_sql    text := '';
  v_seat_limit integer;
  v_seat_used  integer;
  v_role       text;
begin
  -- ① 로그인 확인
  v_uid := auth.uid()::text;
  if v_uid is null or v_uid = '' then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  -- ② 본인 users 행 잠금
  select * into v_user
    from public.users
   where id::text = v_uid
     for update;
  if not found then
    raise exception '사용자 정보를 찾을 수 없어요.' using errcode = 'P0002';
  end if;

  -- ③ 개인 계정(또는 기존 Pro 1인 워크스페이스)만 합류 가능
  if coalesce(v_user.account_type, 'company') <> 'personal'
     and coalesce(v_user.subscription_plan, '') not in ('personal', 'pro') then
    raise exception '이미 회사 계정이에요. 초대코드로 회사 합류는 개인 계정에서만 할 수 있어요.'
      using errcode = 'P0001';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code = '' then
    raise exception '초대코드를 입력해주세요.' using errcode = 'P0001';
  end if;

  -- ④ 초대코드 잠금 + 검증
  select * into v_inv
    from public.invitations
   where upper(btrim(code)) = v_code
     and status = 'active'
   order by id
   limit 1
     for update;

  if not found then
    raise exception '유효하지 않거나 만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.'
      using errcode = 'P0001';
  end if;
  if v_inv.expire_at is not null and v_inv.expire_at < v_now then
    raise exception '만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.'
      using errcode = 'P0001';
  end if;
  if coalesce(v_inv.used_count, 0) >= coalesce(v_inv.max_members, 0) then
    raise exception '초대 가능 인원이 초과됐어요. 관리자에게 문의해주세요.'
      using errcode = 'P0001';
  end if;

  -- ④-b 좌석(회사 최대 인원) 검증 — 대표 관리자 max_members 기준
  v_seat_limit := public.lf_company_seat_limit(v_inv.company_id::text);
  select count(*)::int into v_seat_used
    from public.users u
   where u.company_id = v_inv.company_id;
  if v_seat_used >= v_seat_limit then
    raise exception '회사 최대 인원(%명)을 초과해 합류할 수 없어요. 관리자에게 문의해주세요.', v_seat_limit
      using errcode = 'P0001';
  end if;

  v_new  := v_inv.company_id::text;
  v_old  := coalesce(v_user.company_id::text, '');
  v_team := coalesce(v_inv.team_name, '');
  v_role := case when coalesce(v_inv.role, 'member') = 'admin' then 'admin' else 'member' end;

  -- ⑤ 이미 같은 회사 소속이면 아무 것도 바꾸지 않고 성공 반환 (no-op)
  if v_old = v_new then
    return jsonb_build_object(
      'ok', true,
      'already_member', true,
      'company_id', v_new,
      'company_display_name', coalesce(v_inv.company_display_name, ''),
      'team', v_team,
      'moved', v_moved,
      'safety_duplicates_skipped', 0
    );
  end if;

  -- ⑥ p_move_data = true → 개인 워크스페이스 9개 테이블을 새 회사/팀으로 이관
  if v_move and v_old <> '' then

    -- quotes — 이 DB의 public.quotes 에는 company_id 컬럼이 없다 (site_id → sites.company_id 경유)
    execute format(
      'update public.quotes set team_id = %L
        where created_by::text = %L
           or site_id in (select id from public.sites where company_id::text = %L)',
      v_team, v_uid, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{quotes}', to_jsonb(v_cnt));

    -- sites — team 을 초대 팀명으로 보정
    execute format(
      'update public.sites set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{sites}', to_jsonb(v_cnt));

    -- elevators — id 유지
    execute format(
      'update public.elevators set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{elevators}', to_jsonb(v_cnt));

    -- fault_reports — team 보정
    execute format(
      'update public.fault_reports set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{fault_reports}', to_jsonb(v_cnt));

    -- material_requests — team 보정
    execute format(
      'update public.material_requests set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{material_requests}', to_jsonb(v_cnt));

    -- site_inspections — site_id 유지
    execute format(
      'update public.site_inspections set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{site_inspections}', to_jsonb(v_cnt));

    -- site_inspection_units — elevator_id / site_id 유지
    execute format(
      'update public.site_inspection_units set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{site_inspection_units}', to_jsonb(v_cnt));

    -- schedule_events — team 보정
    execute format(
      'update public.schedule_events set company_id = %L, team = %L where company_id::text = %L',
      v_new, v_team, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{schedule_events}', to_jsonb(v_cnt));

    -- safety_inspections — 중복 안전 처리
    execute format(
      'delete from public.safety_inspections s
        where s.company_id::text = %L
          and exists (
            select 1
              from public.safety_inspections t
             where t.company_id::text = %L
               and t.elevator_id is not distinct from s.elevator_id
               and t.inspct_de   is not distinct from s.inspct_de
               and t.id          is distinct from s.id
          )',
      v_old, v_new);
    get diagnostics v_dup_safety = row_count;

    execute format(
      'update public.safety_inspections set company_id = %L where company_id::text = %L',
      v_new, v_old);
    get diagnostics v_cnt = row_count;
    v_moved := jsonb_set(v_moved, '{safety_inspections}', to_jsonb(v_cnt));
  end if;

  -- ⑦ invitations.used_count + 1
  update public.invitations
     set used_count = coalesce(used_count, 0) + 1
   where id = v_inv.id;

  -- ⑧ 마지막에 users 행 전환
  select c.data_type into v_sub_type
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = 'users'
     and c.column_name = 'subscription';

  if v_sub_type = 'jsonb' then
    v_sub_sql := format(', subscription = %L::jsonb',
      jsonb_build_object('plan', 'company', 'status', 'active', 'start_date', v_now)::text);
  elsif v_sub_type = 'json' then
    v_sub_sql := format(', subscription = %L::json',
      json_build_object('plan', 'company', 'status', 'active', 'start_date', v_now)::text);
  elsif v_sub_type in ('text', 'character varying') then
    v_sub_sql := ', subscription = ''company''';
  end if;

  -- [B1] company_id·subscription_*·role 변경은 trg_block_privilege_escalation 이 막는다 →
  --      신뢰된 이 함수의 마지막 UPDATE 에서만 privileged 플래그를 켠다
  perform set_config('liftfield.privileged', 'on', true);

  execute format(
    'update public.users set
       account_type         = ''company'',
       subscription_plan    = ''company'',
       subscription_status  = ''active'',
       company_id           = %L,
       company_display_name = %L,
       team                 = %L,
       role                 = %L,
       joined_at            = %L::timestamptz,
       updated_at           = %L::timestamptz%s
     where id::text = %L',
    v_new, coalesce(v_inv.company_display_name, ''), v_team, v_role, v_now, v_now, v_sub_sql, v_uid);

  return jsonb_build_object(
    'ok', true,
    'already_member', false,
    'company_id', v_new,
    'company_display_name', coalesce(v_inv.company_display_name, ''),
    'team', v_team,
    'role', v_role,
    'move_data', v_move,
    'moved', v_moved,
    'safety_duplicates_skipped', v_dup_safety
  );
end;
$$;

revoke all on function public.lf_personal_join_company(text, boolean) from public, anon;
grant execute on function public.lf_personal_join_company(text, boolean) to authenticated;


-- ────────────────────────────────────────────────────────────────────────
-- 9) PostgREST 스키마 캐시 새로고침
-- ────────────────────────────────────────────────────────────────────────
notify pgrst, 'reload schema';
