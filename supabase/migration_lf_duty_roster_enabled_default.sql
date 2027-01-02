-- ============================================================
-- supabase/migration_lf_duty_roster_enabled_default.sql   (2027-01-02 · 91단계 · jeaxgivmcvfoungwcxau)
-- P0 — public.lf_duty_roster_enabled(p_company_id) 를 기본 메뉴 「근무·휴가」 기준으로 교체
--
-- 왜 필요한가:
--   · 2027-01-02 「근무·휴가」 통합 메뉴(85단계 d86985b)로 숙직표는 모든 회사의 기본 메뉴가 됐지만,
--     DB 함수 lf_duty_roster_enabled 는 아직 companies.feature_flags.addons.dutyRoster = true 만 읽는다.
--   · 이 함수가 duty_roster_entries / duty_roster_settings / duty_swap_requests / duty_roster_logs 의
--     RLS 정책들 + lf_resolve_duty_swap RPC(+ lf_resolve_fault_recipients)를 게이트하므로,
--     addons.dutyRoster 가 없는 다른 회사(신규 회사)는 화면에서 숙직표 조회가 0행(에러 없음)·저장은 RLS 오류로 막힌다.
--   · 함수 하나만 교체하면 위 정책들 + RPC 가 모두 함께 풀린다(정책·테이블·데이터 변경 없음 · 데이터 변경 0).
--
-- 판정(앱 lib/faultNotify.ts 90단계와 같은 규칙):
--   1) companies.feature_flags.hiddenMenus 에 'members' 가 없으면 ON (feature_flags 없음/미설정 · hiddenMenus 없음 = 기본 메뉴 전부 ON)
--   2) 예전 addons.dutyRoster === true 값도 호환으로 인정(동성엘리베이터 등 · 값은 보존)
--   3) companies 행이 없는 신규 회사(가입 직후) → ON (기본 메뉴 전부 ON 과 동일)
--
-- 적용 전 백업: 기존 함수 정의는 supabase/rollback_lf_duty_roster_enabled_default.sql (원문 그대로) 에 보관.
-- 되돌리기: supabase/rollback_lf_duty_roster_enabled_default.sql 실행.
-- 적용 후 확인(읽기 전용):
--   select c.id, public.lf_duty_roster_enabled(c.id) from public.companies c;   -- 동성 true 유지 · 숙직표 메뉴 ON 회사 true
--   select public.lf_duty_roster_enabled('nonexistent-company') ;                -- 신규 회사 true
-- ============================================================

create or replace function public.lf_duty_roster_enabled(p_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (select
       -- 1) 기본 메뉴 스위치(hiddenMenus)에 'members' 가 없으면 ON — 근무·휴가 메뉴 안에 숙직표
       (
         case
           when c.feature_flags is null then true
           when jsonb_typeof(c.feature_flags -> 'hiddenMenus') <> 'array' then true
           else not ((c.feature_flags -> 'hiddenMenus') ? 'members')
         end
       )
       -- 2) 예전 애드온 스위치 값 호환(값은 보존)
       or coalesce(c.feature_flags -> 'addons' ->> 'dutyRoster', '') = 'true'
     from public.companies c where c.id = p_company_id),
    -- 3) companies 행이 없는 신규 회사 → 기본 메뉴 전부 ON 과 같은 의미로 ON
    --    (행이 없으면 근무표도 비어 있어 아무 것도 읽히지 않는다)
    true
  );
$fn$;
revoke all on function public.lf_duty_roster_enabled(text) from public, anon;
grant execute on function public.lf_duty_roster_enabled(text) to authenticated, service_role;

notify pgrst, 'reload schema';
