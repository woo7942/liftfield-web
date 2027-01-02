-- ============================================================
-- supabase/migration_security_100.sql   (2027-01-03 · 100단계 · liftfield / jeaxgivmcvfoungwcxau)
-- 종합 진단(full-audit-20270103) P0-1 · P1-1 · P2-2 — DB 보안 패치
--
--  [P0-1] public.users 권한 상승 차단
--    · BEFORE UPDATE 가드 트리거 a_users_guard_update (함수 trg_guard_user_update_100 · SECURITY INVOKER)
--        - 실행 문맥이 authenticated/anon 일 때만 검사한다.
--          service_role · postgres(SQL Editor) · SECURITY DEFINER 함수(RPC) 내부 UPDATE 는
--          current_user 가 함수 소유자(postgres)라 그대로 통과한다
--          (lf_admin_* · lf_impersonation_* · lf_personal_join_company · lf_accept_invite · admin_update_user_flags 등 회귀 0).
--        - super_admin(lf_is_super_admin()) 은 모든 변경 허용(기존과 동일).
--        - 개발자 전용 컬럼 : super_admin · is_super_admin · subscription_plan · subscription_status ·
--          subscription_end_date · subscription · max_members · trial_ends_at · data_deletion_at ·
--          company_id · company_display_name · home_company_id · home_company_display_name ·
--          account_type · deleted_at · id   → 그 외에는 42501
--        - 회사 관리자 전용 컬럼 : role · status · annual_leave · team
--          → 같은 회사(company_id = my_company_id())의 관리자(is_company_admin())만, 그 외에는 42501
--        - 프로필 컬럼(name · phone · email · agree_marketing · is_active · deactivated_at · updated_at …)은 그대로 허용
--          (본인 설정 저장 · 탈퇴 is_active=false · 관리자 팀원 수정은 정상 동작).
--    · 트리거 이름을 `a_users_guard_update` 로 둔 이유: 같은 BEFORE UPDATE 의 기존
--      `block_privilege_escalation`(trg_block_privilege_escalation, 예외 코드 P0001) 보다 알파벳 순으로 먼저 실행돼
--      위 컬럼들은 항상 42501 로 일관되게 차단된다(기존 트리거·기존 함수는 하나도 건드리지 않는다).
--    · RLS users_update_company 축소 — 일반 멤버는 본인 행(id = auth.uid())만, 같은 회사 admin 은 같은 회사 행만,
--      super_admin 은 전체 허용.
--
--  [P1-1] public.companies 유료 애드온 · 숨김팀 우회 차단
--    · BEFORE UPDATE 가드 트리거 a_companies_guard_update (함수 trg_guard_company_update_100 · SECURITY INVOKER)
--        - authenticated/anon 이며 super_admin 이 아니면 아래 컬럼 변경 시 42501 :
--          feature_flags · hidden_teams · plan · status · subscription_status · trial_ends_at ·
--          data_deletion_at · deleted_at · owner_uid · owner_id · created_at · id
--        - /quote 회사정보 저장(company_name·ceo_name·biz_no·license_no·address·phone·fax·email·uptae·jongmok·branch_no·
--          logo_image_url·stamp_image_url·*_rate·updated_at)은 그대로 허용.
--        - lf_admin_update_company_feature_flags(RPC · DEFINER · owner postgres) 의 UPDATE 는 문맥 통과 → 운영자 콘솔 그대로 동작.
--        - super_admin 의 운영 SQL(SQL Editor) 도 그대로 동작.
--    · BEFORE INSERT 가드 트리거 a_companies_guard_insert (함수 trg_guard_company_insert_100)
--        - 로그인 회원이 companies 행을 새로 INSERT(또는 upsert 의 INSERT 분기)할 때 feature_flags·hidden_teams·plan·status·
--          subscription_status·trial_ends_at·data_deletion_at·deleted_at 는 항상 안전한 기본값으로 강제(owner_uid = auth.uid()).
--          (가입 시 companies 자동 생성 insert · /quote upsert INSERT 분기 회귀 0 — 두 경로 모두 이 컬럼들을 보내지 않는다)
--
--  [P2-2] API 레이트리밋 원자적 카운터
--    · 표 public.api_rate_buckets — API 키당 1행(분·일 버킷). RLS 켜짐(정책 없음) · anon/authenticated 권한 회수 ·
--      service_role 만 접근.
--    · 함수 public.lf_api_rate_hit(p_key_id uuid, p_per_min int, p_per_day int) → jsonb
--        - 한 문장 `INSERT … ON CONFLICT (key_id) DO UPDATE` 로 카운트를 원자적으로 1 증가(선(先)카운트).
--          동시 버스트에도 같은 키는 행 잠금으로 직렬화돼 한도 초과 통과가 없다.
--        - 반환 { allowed, reason('minute'|'day'|null), minute_count, day_count, retry_after(초) }.
--        - 실행 권한은 service_role 만(서버 API 인증이 service_role 클라이언트로 호출).
--
--  · 데이터 변경 0 (DDL·신규 표 0행만) · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_security_100.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) [P0-1] users UPDATE 가드
-- ─────────────────────────────────────────────
create or replace function public.trg_guard_user_update_100()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid      text := auth.uid()::text;
  v_same_co  boolean := false;
  v_is_admin boolean := false;
begin
  -- ① 신뢰된 실행 문맥 : service_role · postgres(SQL Editor) · SECURITY DEFINER 함수(RPC) 내부 → 통과
  --    PostgREST 로그인 사용자 요청만 current_user 가 'authenticated' 로 들어온다.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  --    기존 트리거와 같은 신뢰 플래그(정의자 함수가 켠 경우)도 그대로 존중
  if coalesce(current_setting('liftfield.privileged', true), 'off') = 'on' then
    return new;
  end if;
  if v_uid is null or v_uid = '' then
    raise exception '권한 없음: 로그인이 필요해요.' using errcode = '42501';
  end if;

  -- ② super_admin 은 모든 컬럼 변경 허용 (기존 트리거와 동일 — 본인 super_admin 변경 금지 등은 기존 트리거가 계속 담당)
  if coalesce(public.lf_is_super_admin(), false) then
    return new;
  end if;

  -- ③ 개발자 전용 컬럼 — 회사 소속 · 구독 · 개발자 권한 · 계정 유형
  if new.super_admin is distinct from old.super_admin
     or new.is_super_admin is distinct from old.is_super_admin
     or new.subscription_plan is distinct from old.subscription_plan
     or new.subscription_status is distinct from old.subscription_status
     or new.subscription_end_date is distinct from old.subscription_end_date
     or new.subscription is distinct from old.subscription
     or new.max_members is distinct from old.max_members
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.data_deletion_at is distinct from old.data_deletion_at
     or new.company_id is distinct from old.company_id
     or new.company_display_name is distinct from old.company_display_name
     or new.home_company_id is distinct from old.home_company_id
     or new.home_company_display_name is distinct from old.home_company_display_name
     or new.account_type is distinct from old.account_type
     or new.deleted_at is distinct from old.deleted_at
     or new.id is distinct from old.id then
    raise exception '권한 없음: 회사 소속·구독·개발자 권한은 변경할 수 없어요.' using errcode = '42501';
  end if;

  -- ④ 회사 관리자 전용 컬럼 — 역할 · 계정 상태 · 연차 · 팀 (같은 회사 사람에 한해)
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.annual_leave is distinct from old.annual_leave
     or new.team is distinct from old.team then
    v_same_co  := (old.company_id is not null and old.company_id = public.my_company_id());
    v_is_admin := v_same_co and coalesce(public.is_company_admin(), false);
    if not v_is_admin then
      raise exception '권한 없음: 역할·계정 상태·연차·팀은 같은 회사 관리자만 변경할 수 있어요.' using errcode = '42501';
    end if;
  end if;

  -- 그 밖의 프로필 컬럼(name · phone · email · agree_marketing · is_active · deactivated_at · updated_at …)은 허용
  return new;
end $fn$;

comment on function public.trg_guard_user_update_100() is
  '100단계 P0-1 — public.users BEFORE UPDATE 가드. authenticated 직접 UPDATE 에서 개발자 전용 컬럼(구독·회사·super_admin·account_type…)은 42501, 회사 관리자 전용 컬럼(role·status·annual_leave·team)은 같은 회사 관리자만. service_role·DEFINER RPC·SQL Editor 는 통과.';

drop trigger if exists a_users_guard_update on public.users;
create trigger a_users_guard_update
  before update on public.users
  for each row execute function public.trg_guard_user_update_100();

-- RLS users_update_company 축소 — 본인 행 / 같은 회사 관리자 / super_admin
drop policy if exists users_update_company on public.users;
create policy users_update_company on public.users
  for update to authenticated
  using (
    public.lf_is_super_admin()
    or id::text = auth.uid()::text
    or (company_id = public.my_company_id() and public.is_company_admin())
  )
  with check (
    public.lf_is_super_admin()
    or id::text = auth.uid()::text
    or (company_id = public.my_company_id() and public.is_company_admin())
  );

-- ─────────────────────────────────────────────
-- 2) [P1-1] companies UPDATE / INSERT 가드
-- ─────────────────────────────────────────────
create or replace function public.trg_guard_company_update_100()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid text := auth.uid()::text;
begin
  -- service_role · postgres(SQL Editor) · SECURITY DEFINER 함수(lf_admin_update_company_feature_flags 등) 내부 → 통과
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if coalesce(current_setting('liftfield.privileged', true), 'off') = 'on' then
    return new;
  end if;
  if v_uid is null or v_uid = '' then
    raise exception '권한 없음: 로그인이 필요해요.' using errcode = '42501';
  end if;
  -- super_admin 은 모든 컬럼 변경 허용
  if coalesce(public.lf_is_super_admin(), false) then
    return new;
  end if;

  -- 요금제 · 유료 애드온 스위치 · 숨김 팀 · 소유자 · 상태 — 운영자(super_admin)만
  if new.feature_flags is distinct from old.feature_flags
     or new.hidden_teams is distinct from old.hidden_teams
     or new.plan is distinct from old.plan
     or new.status is distinct from old.status
     or new.subscription_status is distinct from old.subscription_status
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.data_deletion_at is distinct from old.data_deletion_at
     or new.deleted_at is distinct from old.deleted_at
     or new.owner_uid is distinct from old.owner_uid
     or new.owner_id is distinct from old.owner_id
     or new.created_at is distinct from old.created_at
     or new.id is distinct from old.id then
    raise exception '권한 없음: 요금제·애드온·숨김 팀 설정은 운영자만 변경할 수 있어요.' using errcode = '42501';
  end if;
  -- 그 밖의 회사 정보(company_name · ceo_name · biz_no · address · 계좌 · 로고/직인 URL · 세율 · 홈택스 항목 …)는 허용
  return new;
end $fn$;

comment on function public.trg_guard_company_update_100() is
  '100단계 P1-1 — public.companies BEFORE UPDATE 가드. authenticated 직접 UPDATE 에서 feature_flags·hidden_teams·plan·status·subscription_status·owner_* 등은 super_admin 만. /quote 회사정보 저장·운영자 콘솔 RPC·SQL Editor 는 그대로 허용.';

drop trigger if exists a_companies_guard_update on public.companies;
create trigger a_companies_guard_update
  before update on public.companies
  for each row execute function public.trg_guard_company_update_100();

create or replace function public.trg_guard_company_insert_100()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid text := auth.uid()::text;
begin
  -- service_role · postgres(SQL Editor) · DEFINER RPC → 통과
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if coalesce(public.lf_is_super_admin(), false) then
    return new;
  end if;
  -- 로그인 회원이 직접 만드는 companies 행은 항상 안전한 기본값으로 시작한다
  -- (가입 시 자동 생성 · /quote upsert 의 INSERT 분기는 아래 값을 보내지 않아 변화 0)
  new.feature_flags     := '{}'::jsonb;
  new.hidden_teams      := '{}'::text[];
  new.plan              := 'free';
  new.status            := 'active';
  new.subscription_status := 'trial';
  new.trial_ends_at     := null;
  new.data_deletion_at  := null;
  new.deleted_at        := null;
  if v_uid is not null and v_uid <> '' then
    new.owner_uid := v_uid;
  end if;
  return new;
end $fn$;

comment on function public.trg_guard_company_insert_100() is
  '100단계 P1-1 — public.companies BEFORE INSERT 가드. 로그인 회원이 새 행을 만들 때 feature_flags·hidden_teams·plan·status·subscription_status 등은 기본값으로 강제(운영자 콘솔 우회·행 없는 회사에서의 INSERT 우회 차단).';

drop trigger if exists a_companies_guard_insert on public.companies;
create trigger a_companies_guard_insert
  before insert on public.companies
  for each row execute function public.trg_guard_company_insert_100();

-- ─────────────────────────────────────────────
-- 3) [P2-2] API 레이트리밋 원자적 카운터
-- ─────────────────────────────────────────────
create table if not exists public.api_rate_buckets (
  key_id        uuid primary key,
  minute_bucket timestamptz not null,
  minute_count  integer not null default 0,
  day_bucket    date not null,
  day_count     integer not null default 0,
  updated_at    timestamptz not null default now()
);

comment on table public.api_rate_buckets is
  '100단계 P2-2 — API 키 레이트리밋 원자적 카운터(키당 1행 · 분/일 버킷). 읽고 쓰는 곳은 lf_api_rate_hit() 뿐. 2일 지난 행은 다음 새 버킷 호출 때 정리.';

alter table public.api_rate_buckets enable row level security;
revoke all on table public.api_rate_buckets from public, anon, authenticated;
grant select, insert, update, delete on table public.api_rate_buckets to service_role;

create or replace function public.lf_api_rate_hit(
  p_key_id uuid,
  p_per_min integer,
  p_per_day integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_now   timestamptz := now();
  v_min   timestamptz := date_trunc('minute', now());
  v_day   date := (now() at time zone 'Asia/Seoul')::date;
  v_row   public.api_rate_buckets%rowtype;
  v_retry integer := 0;
begin
  if p_key_id is null then
    return jsonb_build_object('allowed', true, 'reason', null, 'minute_count', 0, 'day_count', 0, 'retry_after', 0);
  end if;

  -- 원자적 선(先)카운트 — 한 문장 UPSERT. 같은 키에 동시 요청이 와도 행 잠금으로 직렬화된다.
  insert into public.api_rate_buckets as b
    (key_id, minute_bucket, minute_count, day_bucket, day_count, updated_at)
  values
    (p_key_id, v_min, 1, v_day, 1, v_now)
  on conflict (key_id) do update
     set minute_bucket = excluded.minute_bucket,
         minute_count  = case when b.minute_bucket = excluded.minute_bucket then b.minute_count + 1 else 1 end,
         day_bucket    = excluded.day_bucket,
         day_count     = case when b.day_bucket = excluded.day_bucket then b.day_count + 1 else 1 end,
         updated_at    = excluded.updated_at
  returning b.* into v_row;

  -- 정리(행 수 최소화) — 이 키가 새 분·새 일 버킷을 열 때만, 2일 넘게 안 쓰인 다른 키의 옛 행을 치운다
  if v_row.minute_count = 1 and v_row.day_count = 1 then
    delete from public.api_rate_buckets
     where key_id <> p_key_id
       and updated_at < v_now - interval '2 days';
  end if;

  -- 분 한도 — 이번 요청을 포함한 이번 분 카운트가 한도를 넘으면 거절
  if coalesce(p_per_min, 0) > 0 and v_row.minute_count > p_per_min then
    v_retry := greatest(1, ceil(extract(epoch from ((v_min + interval '1 minute') - v_now))))::int;
    return jsonb_build_object('allowed', false, 'reason', 'minute',
                              'minute_count', v_row.minute_count, 'day_count', v_row.day_count, 'retry_after', v_retry);
  end if;

  -- 일 한도(한국시간 자정 기준)
  if coalesce(p_per_day, 0) > 0 and v_row.day_count > p_per_day then
    v_retry := greatest(1, ceil(extract(epoch from (((v_day + 1)::timestamp at time zone 'Asia/Seoul') - v_now))))::int;
    return jsonb_build_object('allowed', false, 'reason', 'day',
                              'minute_count', v_row.minute_count, 'day_count', v_row.day_count, 'retry_after', v_retry);
  end if;

  return jsonb_build_object('allowed', true, 'reason', null,
                            'minute_count', v_row.minute_count, 'day_count', v_row.day_count, 'retry_after', 0);
end $fn$;

revoke all on function public.lf_api_rate_hit(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.lf_api_rate_hit(uuid, integer, integer) to service_role;

notify pgrst, 'reload schema';

-- 확인 SELECT — 트리거·정책·함수가 기대대로인지 읽기 전용 점검
select 'trg' as k, c.relname as tbl, t.tgname as name, pg_get_triggerdef(t.oid) as def
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where c.relname in ('users', 'companies') and t.tgname in ('a_users_guard_update', 'a_companies_guard_update', 'a_companies_guard_insert')
union all
select 'pol', 'users', policyname, coalesce(qual, '') || ' / ' || coalesce(with_check, '')
  from pg_policies where schemaname = 'public' and tablename = 'users' and policyname = 'users_update_company'
union all
select 'fn', 'rate', p.proname, case when p.prosecdef then 'DEFINER' else 'invoker' end || ' · ' || coalesce(p.proacl::text, '')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'lf_api_rate_hit'
union all
select 'tbl', 'api_rate_buckets', (select relrowsecurity::text from pg_class where oid = 'public.api_rate_buckets'::regclass), (select count(*)::text from public.api_rate_buckets);
