-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 개인 / 회사 계정 분리 (1·2단계) 마이그레이션
--
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--  ※ 이 파일은 "검수용 초안"입니다. 실제 DB에는 사용자가 검토한 뒤 실행하세요.
--  ※ 여러 번 실행해도 안전합니다 (if not exists / drop policy if exists).
--
--  하는 일
--   1) public.users 에 account_type 컬럼 추가  ('personal' | 'company', 기본값 'company')
--        → 기존 행(동성엘리베이터 등)은 전부 'company' 로 남는다. 데이터 이관 없음.
--   2) schedule_events RLS 보수 — 지금은 4개 정책이 모두 using (true) 라
--        로그인한 누구나(사실상 anon 까지) 다른 회사 일정을 조회·수정·삭제할 수 있다.
--        → company_id = public.lf_my_company() 로 교체 (개인 워크스페이스 격리의 핵심).
--   3) pg_policies 전수 감사 SELECT — 실행하면 공개 스키마의 모든 정책이 나온다.
--        company_id 기준이 아닌 정책이 남아 있는지 이 결과로 눈으로 확인할 것.
--
--  선행 조건
--   · public.lf_my_company() 함수가 먼저 있어야 한다.
--     (work/ui-audit/phase2_docs_supabase.sql 0번 블록 또는 기존 RLS 에서 이미 생성됨.
--      없으면 이 파일 맨 아래 [부록 A] 를 먼저 실행)
--   · 앱은 users.account_type 컬럼이 없어도 로그인·가입이 죽지 않게 fallback 이 들어가 있다.
--     (조회 시 재시도, 미지원 시 account_type ?? 'company' / 개인 가입분은 subscription_plan='personal' 로 판별)
--   · ⚠️ 이 파일을 실행한 뒤에는 supabase/schedule_events.sql 을 다시 실행하지 말 것.
--     그 파일 4) RLS 정책 블록은 예전 using (true) 를 다시 만든다.
--     (이 파일 2)가 같은 4개 정책("schedule read/insert/update/delete")을 회사 격리로 교체함)
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 1) users.account_type — 개인 / 회사 구분 컬럼 1개
-- ────────────────────────────────────────────────────────────────────────
alter table public.users
  add column if not exists account_type text not null default 'company';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'users_account_type_chk'
      and conrelid = 'public.users'::regclass
  ) then
    alter table public.users
      add constraint users_account_type_chk check (account_type in ('personal', 'company'));
  end if;
end $$;

comment on column public.users.account_type is
  '계정 유형: personal(1인 개인 워크스페이스) | company(회사·팀 협업). 기존 계정은 전부 company.';

-- 기존 행 확인 (전부 company 여야 정상)
-- select account_type, count(*) from public.users group by account_type;


-- ────────────────────────────────────────────────────────────────────────
-- 2) schedule_events RLS 교체 — using (true) 제거 → 내 회사(company_id)만
--    · supabase/schedule_events.sql 4)의 기존 정책 이름은
--      "schedule read" / "schedule insert" / "schedule update" / "schedule delete"
--      이며 전부 using (true) / with check (true) 다.
--      → 이름에 기대지 않고 이 표에 붙은 정책을 전부 지운 뒤(아래 a),
--        회사 격리 정책 4개(select/insert/update/delete)를 새로 만든다(아래 b).
--    · 개인 계정도 company_id 가 자기 워크스페이스 UUID 하나뿐이라
--      같은 정책으로 "본인 일정만" 격리된다.
--    · schedule_events 테이블이 아직 없으면 이 블록은 아무 것도 하지 않는다.
-- ────────────────────────────────────────────────────────────────────────
do $$
declare
  r record;
begin
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'schedule_events'
  ) then
    raise notice 'schedule_events 테이블이 없어 RLS 교체를 건너뜁니다. (테이블 생성 후 이 블록만 다시 실행)';
    return;
  end if;

  -- (a) 기존 정책 전부 제거 (using (true) / with check (true) 포함)
  for r in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'schedule_events'
  loop
    execute format('drop policy if exists %I on public.schedule_events', r.policyname);
  end loop;

  -- (b) RLS 켜고 회사 격리 정책 4개 생성
  execute 'alter table public.schedule_events enable row level security';

  execute 'create policy schedule_events_select_company on public.schedule_events
             for select to authenticated
             using (company_id::text = public.lf_my_company())';

  execute 'create policy schedule_events_insert_company on public.schedule_events
             for insert to authenticated
             with check (company_id::text = public.lf_my_company())';

  execute 'create policy schedule_events_update_company on public.schedule_events
             for update to authenticated
             using (company_id::text = public.lf_my_company())
             with check (company_id::text = public.lf_my_company())';

  execute 'create policy schedule_events_delete_company on public.schedule_events
             for delete to authenticated
             using (company_id::text = public.lf_my_company())';
end $$;

-- 확인: schedule_events 에는 아래 4개 정책만 남아 있어야 한다
-- (qual 칸에 using (true) 가 보이면 실패)
-- select policyname, cmd, roles, qual, with_check
--   from pg_policies where schemaname = 'public' and tablename = 'schedule_events'
--   order by policyname;


-- ────────────────────────────────────────────────────────────────────────
-- 3) pg_policies 전수 감사 SELECT
--    실행 결과에서 아래 항목을 확인한다.
--     · qual / with_check 가 true(또는 null)인 정책  → 사실상 공개. 반드시 회사 격리로 교체
--     · anon / public 역할에 열린 정책             → 로그인 전(anon)에도 읽히는지 확인
--     · company_id 가 있어야 하는 테이블 목록:
--         sites, elevators, fault_reports, material_requests, quotes, schedule_events,
--         site_inspection_units, site_inspections, safety_inspections, leave_requests,
--         qna, push_subscriptions, announcements, teams, invitations, users
--     · 개인 워크스페이스 격리 공식: company_id = public.lf_my_company()
--       (users 본인 행은 id = auth.uid() 로 추가 허용)
-- ────────────────────────────────────────────────────────────────────────
select
  c.relname            as table_name,
  c.relrowsecurity     as rls_enabled,
  p.policyname,
  p.permissive,
  p.roles,
  p.cmd,
  p.qual,
  p.with_check
from pg_class c
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
left join pg_policies p on p.schemaname = 'public' and p.tablename = c.relname
where c.relkind = 'r'
order by
  (p.qual::text = 'true') desc nulls last,
  c.relname, p.cmd, p.policyname;


-- ────────────────────────────────────────────────────────────────────────
-- 4) fault_records_shared() — 개인 기록 포함 여부 안내 (자동 변경 안 함)
--
--    · 이 함수(supabase/fault_records_shared.sql)는 SECURITY DEFINER 로 "전 회사" 고장기록
--      (원인·조치·에러코드·md5 키)을 익명으로 돌려주는 함수다. company_id 만 있으면
--      누구나 호출할 수 있어서 개인 계정의 고장기록도 "전사 익명 풀"에 섞일 수 있다.
--    · 정책 결정 (추천: 개인 기록은 전사 풀에서 제외):
--        (A) 제외 — 아래 [선택 A] 를 실행. fault_reports 를 읽을 때
--            "그 회사에 account_type='company' 사용자가 있는 행"만 공유 대상으로 남긴다.
--            회사 계정(동성엘리베이터 등, 기존 행은 전부 company)에는 영향이 없다.
--            ⚠️ 반드시 1)의 account_type 컬럼을 먼저 추가한 뒤 실행할 것.
--        (B) 포함 — 그대로 둔다. 개인 기록도 익명(현장명·호기·담당자·팀은 가려짐)으로
--            전사 통계에는 도움이 된다.
--
--    · 함수 정의 확인:
--      select p.proname, pg_get_functiondef(p.oid)
--      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--      where n.nspname = 'public' and p.proname = 'fault_records_shared';
--
--    [선택 A] 개인 기록 제외 — supabase/fault_records_shared.sql 의 함수를 아래처럼 다시 생성.
--    (원본과 다른 곳은 ※ 표시한 1줄뿐: "company 계정이 있는 회사만 공유" 조건 추가)
--
--    create or replace function public.fault_records_shared(p_codes text[] default null, p_limit int default 6000)
--    returns table (
--      id text, created_at timestamptz, completed_at timestamptz,
--      site_id text, site_name text, hogi_no text,
--      maker text, model text, error_codes text[],
--      fault_cause text, fault_action text, assigned_name text, team text,
--      mine boolean, company_key text
--    )
--    language plpgsql stable security definer set search_path = public as $$
--    declare
--      my_company text;
--      wanted text[];
--    begin
--      select u.company_id::text into my_company
--      from public.users u where u.id::text = auth.uid()::text;
--      if my_company is null then
--        raise exception '회사에 소속된 로그인 사용자만 조회할 수 있어요';
--      end if;
--
--      wanted := case when p_codes is null or cardinality(p_codes) = 0 then null
--                     else public._norm_codes(p_codes) end;
--
--      return query
--      select
--        case when x.is_mine then x.id::text else md5('r|' || x.id::text) end,
--        x.created_at::timestamptz,
--        x.completed_at::timestamptz,
--        case when x.is_mine then x.site_id::text
--             else md5('u|' || x.company_id::text || '|' || coalesce(x.site_id::text, '') || '|' || coalesce(x.hogi_no::text, '')) end,
--        case when x.is_mine then x.site_name::text else null end,
--        case when x.is_mine then x.hogi_no::text   else null end,
--        x.maker::text, x.model::text, x.error_codes::text[],
--        x.fault_cause::text, x.fault_action::text,
--        case when x.is_mine then x.assigned_name::text else null end,
--        case when x.is_mine then x.team::text          else null end,
--        x.is_mine,
--        md5('c|' || x.company_id::text)
--      from (
--        select f.*, (f.company_id::text = my_company) as is_mine
--        from public.fault_reports f
--        where f.fault_cause is not null
--          and coalesce(cardinality(f.error_codes), 0) > 0
--          -- ※ 개인 워크스페이스(company 계정이 없는 회사)의 기록은 전사 풀에서 제외
--          and exists (select 1 from public.users u where u.company_id::text = f.company_id::text and u.account_type = 'company')
--          and (wanted is null or public._norm_codes(f.error_codes) && wanted)
--        order by f.created_at desc
--        limit greatest(1, least(coalesce(p_limit, 6000), 20000))
--      ) x;
--    end; $$;
--
--    revoke all on function public.fault_records_shared(text[], int) from public, anon;
--    grant execute on function public.fault_records_shared(text[], int) to authenticated;
-- ────────────────────────────────────────────────────────────────────────


-- ────────────────────────────────────────────────────────────────────────
-- 5) (참고) companies — 개인 계정의 견적 정보 저장
--    · 개인 가입은 companies 행을 만들지 않는다. 앱의 견적서 '견적 정보 설정' 저장은
--      upsert(id = 내 company_id) 로 동작한다.
--    · companies 의 anon SELECT(가입 화면 회사명 중복확인) 는 개인 사업정보(사업자번호·직인)를
--      들여다볼 수 있으므로, 여유가 되면 아래처럼 좁힌다.
--      (회사명 중복확인은 RPC 로 대체하는 별도 작업이 필요함 — 3단계)
--
--    alter table public.companies enable row level security;
--    -- 기존 select 정책 제거 후:
--    create policy companies_select_mine on public.companies
--      for select to authenticated
--      using (id::text = public.lf_my_company());
--    create policy companies_insert_mine on public.companies
--      for insert to authenticated
--      with check (id::text = public.lf_my_company());
--    create policy companies_update_mine on public.companies
--      for update to authenticated
--      using (id::text = public.lf_my_company())
--      with check (id::text = public.lf_my_company());
-- ────────────────────────────────────────────────────────────────────────


-- ────────────────────────────────────────────────────────────────────────
-- [부록 A] lf_my_company() 가 없을 때만 실행
-- ────────────────────────────────────────────────────────────────────────
-- create or replace function public.lf_my_company()
-- returns text
-- language sql
-- stable
-- security definer
-- set search_path = public
-- as $$
--   select nullif(u.company_id::text, '')
--   from public.users u
--   where u.id::text = auth.uid()::text
--   limit 1
-- $$;
-- revoke all on function public.lf_my_company() from public, anon;
-- grant execute on function public.lf_my_company() to authenticated;
