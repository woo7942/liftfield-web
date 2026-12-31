-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 초대 플로우 P0·P1 보안·버그 수정 **되돌리기**
--  대상: supabase/migration_invite_security_p0_p1.sql
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--
--  ⚠ 되돌리면 초대코드 테이블이 다시 anon 에 열리고(RLS OFF · anon 전권),
--     anon RPC 4개가 다시 실행 가능해진다. 보안상 긴급 상황에서만 사용할 것.
--  ⚠ lf_personal_join_company 는 이 파일에서 원래 본문으로 되돌리지 않는다 —
--     이 파일 실행 후 supabase/migration_personal_join_company.sql 을 그대로 한 번 더 실행하면
--     수정 전(privileged 플래그 없음 · 좌석 검증 없음 · role='member' 고정) 본문으로 복원된다.
--  ⚠ 코드도 함께 되돌릴 것: git revert <이번 커밋> (앱이 lf_invite_preview / lf_accept_invite 를
--     더 이상 부르지 않게). DB 만 먼저 되돌리면 초대코드 확인·수락 화면이 에러가 난다.
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 1) 신규 함수·트리거 제거
-- ────────────────────────────────────────────────────────────────────────
drop trigger if exists guard_user_insert on public.users;
drop function if exists public.trg_guard_user_insert();
drop function if exists public.lf_accept_invite(text, text, text, boolean);
drop function if exists public.lf_invite_preview(text);
drop function if exists public.lf_company_seat_limit(text);


-- ────────────────────────────────────────────────────────────────────────
-- 2) invitations — role 컬럼 제거 · RLS OFF · 기존 정책/권한 복원
-- ────────────────────────────────────────────────────────────────────────
drop policy if exists invitations_select_company on public.invitations;
drop policy if exists invitations_insert_admin   on public.invitations;
drop policy if exists invitations_update_admin   on public.invitations;
drop policy if exists invitations_delete_admin   on public.invitations;
drop policy if exists lf_imp_block_writes        on public.invitations;
drop policy if exists lf_imp_block_delete        on public.invitations;

alter table public.invitations disable row level security;

drop policy if exists "auth users only" on public.invitations;
create policy "auth users only" on public.invitations
  for all
  using (auth.uid() IS NOT NULL);

drop policy if exists invitations_public_read on public.invitations;
create policy invitations_public_read on public.invitations
  for select to anon, authenticated
  using (status = 'active');

grant all on table public.invitations to anon, authenticated;

alter table public.invitations drop column if exists role;


-- ────────────────────────────────────────────────────────────────────────
-- 3) users — self-INSERT 정책 원복
-- ────────────────────────────────────────────────────────────────────────
drop policy if exists users_self_insert on public.users;
create policy users_self_insert on public.users
  for insert to anon, authenticated
  with check (true);


-- ────────────────────────────────────────────────────────────────────────
-- 4) trg_join_existing_company — 원래 본문(privileged 우회 없음)으로 복원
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
  if coalesce(new.super_admin, false) then return new; end if;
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
-- 5) [S2] RPC 4개 — 원래 본문 복원 + PUBLIC(anon) 실행 권한 복원
-- ────────────────────────────────────────────────────────────────────────
create or replace function public.increment_invitation_used_count(invitation_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.invitations set used_count = coalesce(used_count, 0) + 1 where id = invitation_id;
$$;
grant execute on function public.increment_invitation_used_count(text) to public;

drop function if exists public.get_company_subscription(text);
create function public.get_company_subscription(p_company_id text)
returns table (
  subscription_status text,
  subscription_plan text,
  subscription_end_date timestamptz,
  data_deletion_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select subscription_status, subscription_plan, subscription_end_date, data_deletion_at
  from public.users
  where company_id = p_company_id and role = 'admin'
  limit 1;
$$;
grant execute on function public.get_company_subscription(text) to public;

create or replace function public.rename_team(p_company_id uuid, p_old_name text, p_new_name text)
returns void
language plpgsql
security definer
as $$
begin
  if exists (
    select 1 from teams
    where company_id = p_company_id and name = p_new_name
  ) then
    raise exception '이미 존재하는 팀 이름이에요.';
  end if;

  update teams
  set name = p_new_name
  where company_id = p_company_id and name = p_old_name;

  update users
  set team = p_new_name
  where company_id = p_company_id and team = p_old_name;

  update sites
  set team = p_new_name
  where company_id = p_company_id and team = p_old_name;

  update invitations
  set team_name = p_new_name
  where company_id = p_company_id and team_name = p_old_name;
end;
$$;
grant execute on function public.rename_team(uuid, text, text) to public;

create or replace function public.delete_team(p_company_id uuid, p_team_name text)
returns void
language plpgsql
security definer
as $$
begin
  update users
  set team = ''
  where company_id = p_company_id and team = p_team_name;

  update sites
  set team = ''
  where company_id = p_company_id and team = p_team_name;

  update invitations
  set status = 'expired'
  where company_id = p_company_id and team_name = p_team_name;

  delete from teams
  where company_id = p_company_id and name = p_team_name;
end;
$$;
grant execute on function public.delete_team(uuid, text) to public;


-- ────────────────────────────────────────────────────────────────────────
-- 6) lf_personal_join_company — 원래 본문은 supabase/migration_personal_join_company.sql 재실행으로 복원
--    (아래는 안내용 주석 — 실제 복원은 그 파일을 그대로 실행)
--    ※ 그 파일은 create or replace + revoke all from public, anon + grant authenticated 로
--      수정 전 본문(privileged 플래그 없음 · 좌석 검증 없음 · role='member' 고정)을 그대로 되돌린다.
-- ────────────────────────────────────────────────────────────────────────


notify pgrst, 'reload schema';
