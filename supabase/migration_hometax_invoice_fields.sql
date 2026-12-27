-- ════════════════════════════════════════════════════════════════════════
--  LiftField · 홈택스 전자세금계산서 일괄발급 엑셀 다운로드 — 컬럼 추가 마이그레이션
--
--  실행 위치: Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
--  ※ 여러 번 실행해도 안전합니다 (add column if not exists).
--  ※ 기존 데이터는 그대로 유지됩니다. 새 컬럼만 추가합니다.
--  ※ 이 SQL을 실행하기 전에도 /quote 화면의 조회·저장·엑셀 다운로드는 동작합니다.
--     (앱이 42703 "컬럼 없음" 오류를 감지해 새 컬럼을 빼고 다시 시도 + 안내 문구 표시)
--     단, 입력한 거래처 이메일·업태·종목 등 새 항목은 이 SQL 실행 후부터 DB에 저장됩니다.
-- ════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────
-- 1) companies — 공급자(우리 회사) 세금계산서 정보 4개
--    · company_name · ceo_name · biz_no · address 는 기존 컬럼을 그대로 사용
-- ────────────────────────────────────────────────────────────────────────
alter table public.companies add column if not exists email     text;  -- 공급자 이메일 (세금계산서 발송)
alter table public.companies add column if not exists uptae     text;  -- 업태
alter table public.companies add column if not exists jongmok   text;  -- 종목
alter table public.companies add column if not exists branch_no text;  -- 종사업장번호 (없으면 비움)

comment on column public.companies.email     is '홈택스 세금계산서 공급자 이메일 (J열)';
comment on column public.companies.uptae     is '홈택스 세금계산서 공급자 업태 (H열)';
comment on column public.companies.jongmok   is '홈택스 세금계산서 공급자 종목 (I열)';
comment on column public.companies.branch_no is '홈택스 세금계산서 공급자 종사업장번호 (D열)';


-- ────────────────────────────────────────────────────────────────────────
-- 2) sites — 공급받는자(현장·거래처) 세금계산서 정보 6개
--    · 상호는 기존 name · site_name, 주소는 기존 address 를 사용
-- ────────────────────────────────────────────────────────────────────────
alter table public.sites add column if not exists biz_no         text;  -- 사업자등록번호(숫자 10자리, 개인은 주민번호 13자리)
alter table public.sites add column if not exists biz_ceo        text;  -- 대표자 성명
alter table public.sites add column if not exists biz_branch_no  text;  -- 종사업장번호
alter table public.sites add column if not exists biz_uptae      text;  -- 업태
alter table public.sites add column if not exists biz_jongmok    text;  -- 종목
alter table public.sites add column if not exists biz_email      text;  -- 세금계산서 받을 이메일

comment on column public.sites.biz_no        is '홈택스 세금계산서 공급받는자 등록번호 (K열, 하이픈 없는 숫자)';
comment on column public.sites.biz_ceo       is '홈택스 세금계산서 공급받는자 대표자 성명 (N열)';
comment on column public.sites.biz_branch_no is '홈택스 세금계산서 공급받는자 종사업장번호 (L열)';
comment on column public.sites.biz_uptae     is '홈택스 세금계산서 공급받는자 업태 (P열)';
comment on column public.sites.biz_jongmok   is '홈택스 세금계산서 공급받는자 종목 (Q열)';
comment on column public.sites.biz_email     is '홈택스 세금계산서 공급받는자 이메일 (R열)';


-- ────────────────────────────────────────────────────────────────────────
-- 3) quotes — 엑셀 내려받음(발행대기) 기록 2개
--    · invoice_issued / invoice_issued_at : 실제 홈택스 발급 완료 표시 (기존 컬럼, 변경 없음)
--    · invoice_exported_at : 엑셀 파일을 내려받은 시각 (다운로드만으로 발행 완료가 아님)
--    · invoice_approval_no : 홈택스 발급 승인번호(선택 입력용, 지금은 비워 둠)
-- ────────────────────────────────────────────────────────────────────────
alter table public.quotes add column if not exists invoice_exported_at timestamptz;
alter table public.quotes add column if not exists invoice_approval_no text;

comment on column public.quotes.invoice_exported_at is '홈택스 엑셀 내려받음 시각 — 발행대기 상태 (invoice_issued 와 별개)';
comment on column public.quotes.invoice_approval_no is '홈택스 전자세금계산서 발급 승인번호 (선택)';


-- ────────────────────────────────────────────────────────────────────────
-- 4) PostgREST 스키마 캐시 새로고침 — 앱이 새 컬럼을 바로 인식하도록
-- ────────────────────────────────────────────────────────────────────────
notify pgrst, 'reload schema';


-- ────────────────────────────────────────────────────────────────────────
-- 5) 확인용 (읽기 전용) — 아래 12개 컬럼이 보이면 정상
-- ────────────────────────────────────────────────────────────────────────
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'companies' and column_name in ('email', 'uptae', 'jongmok', 'branch_no')) or
    (table_name = 'sites'     and column_name in ('biz_no', 'biz_ceo', 'biz_branch_no', 'biz_uptae', 'biz_jongmok', 'biz_email')) or
    (table_name = 'quotes'    and column_name in ('invoice_exported_at', 'invoice_approval_no'))
  )
order by table_name, column_name;
