-- ════════════════════════════════════════════════════════════════
--  LiftField · 에러검색 공유 코멘트 (전체 회사 공유 · 익명 표시)
--  Supabase 대시보드 → SQL Editor 에 통째로 붙여넣고 [Run] 한 번만 실행하세요.
--  여러 번 실행해도 안전합니다 (if not exists / drop policy if exists / create or replace).
--
--  동작 요약
--   · 코멘트는 (maker, code_norm) 에러코드 단위로 붙습니다.
--   · 앱을 쓰는 모든 회사(로그인·회사 소속 사용자)가 읽을 수 있고, 슈퍼어드민도 읽습니다.
--   · 수정·삭제는 작성자 본인(author_id = auth.uid()) 또는 슈퍼어드민만 가능합니다.
--   · 화면에는 "익명"으로만 표시합니다. 작성자 실명·회사명은 저장하지 않으며,
--     company_id 는 운영 확인용일 뿐 앱(SELECT)에서 읽지 않습니다.
--   · 이 SQL 을 실행하지 않아도 앱은 그대로 동작합니다(코멘트 섹션만 조용히 숨김).
--   · 실행 직후 코멘트가 안 보이면 PostgREST 스키마 캐시 문제일 수 있습니다.
--     마지막 줄의 notify pgrst, 'reload schema' 가 자동으로 처리합니다.
-- ════════════════════════════════════════════════════════════════

-- ────────────────────────────────────────────────────────────────
-- 0) 슈퍼어드민 헬퍼 — users.super_admin = true
--    (public.users 를 SECURITY DEFINER 로 읽어 RLS 재귀를 피한다)
-- ────────────────────────────────────────────────────────────────
create or replace function public.lf_is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select u.super_admin
    from public.users u
    where u.id::text = auth.uid()::text
    limit 1
  ), false)
$$;
revoke all on function public.lf_is_super_admin() from public, anon;
grant execute on function public.lf_is_super_admin() to authenticated;

-- ────────────────────────────────────────────────────────────────
-- 1) 코멘트 테이블
--    · author_id / company_id 는 아래 BEFORE 트리거가 서버에서 강제로 채운다
--    · author_name 컬럼은 두지 않는다 (익명 표시 · 실명 미저장)
-- ────────────────────────────────────────────────────────────────
create table if not exists public.error_code_comments (
  id          uuid        primary key default gen_random_uuid(),
  maker       text        not null,                          -- 정규화 제조사 ('티케이', '현대' … 동양→티케이 병합값)
  code_norm   text        not null,                          -- 정규화 에러코드 ('1007', 'F3H' …)
  body        text        not null
                check (char_length(btrim(body)) between 1 and 2000),
  author_id   uuid        not null default auth.uid()
                references auth.users(id) on delete cascade,
  company_id  text        default public.lf_my_company(),    -- 운영 확인용 · 화면/SELECT 미노출
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists error_code_comments_code_idx
  on public.error_code_comments (maker, code_norm, created_at desc);
create index if not exists error_code_comments_author_idx
  on public.error_code_comments (author_id);
create index if not exists error_code_comments_company_idx
  on public.error_code_comments (company_id);

-- ────────────────────────────────────────────────────────────────
-- 2) 서버 강제 트리거 — 클라이언트 입력을 믿지 않는다
--    · INSERT: author_id = auth.uid(), company_id = lf_my_company(), created_at/updated_at = now()
--    · UPDATE: 작성자·회사·코드 키·작성시각은 고정, updated_at 만 갱신
-- ────────────────────────────────────────────────────────────────
create or replace function public.error_code_comments_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.author_id := auth.uid();
    if new.author_id is null then
      raise exception '로그인한 사용자만 코멘트를 쓸 수 있어요';
    end if;
    new.company_id := public.lf_my_company();
    new.created_at := now();
    new.updated_at := now();
  else
    new.id := old.id;
    new.maker := old.maker;
    new.code_norm := old.code_norm;
    new.author_id := old.author_id;
    new.company_id := old.company_id;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;
  return new;
end $$;
revoke all on function public.error_code_comments_before_write() from public, anon;

drop trigger if exists trg_error_code_comments_write on public.error_code_comments;
create trigger trg_error_code_comments_write
  before insert or update on public.error_code_comments
  for each row execute function public.error_code_comments_before_write();

-- ────────────────────────────────────────────────────────────────
-- 3) RLS — 전체 인증 사용자 읽기 · 쓰기는 본인/슈퍼어드민
-- ────────────────────────────────────────────────────────────────
alter table public.error_code_comments enable row level security;

drop policy if exists "ecc select all" on public.error_code_comments;
create policy "ecc select all" on public.error_code_comments
  for select to authenticated
  using (public.lf_my_company() is not null or public.lf_is_super_admin());

drop policy if exists "ecc insert own" on public.error_code_comments;
create policy "ecc insert own" on public.error_code_comments
  for insert to authenticated
  with check (author_id = auth.uid());

drop policy if exists "ecc update own" on public.error_code_comments;
create policy "ecc update own" on public.error_code_comments
  for update to authenticated
  using (author_id = auth.uid() or public.lf_is_super_admin())
  with check (author_id = auth.uid() or public.lf_is_super_admin());

drop policy if exists "ecc delete own" on public.error_code_comments;
create policy "ecc delete own" on public.error_code_comments
  for delete to authenticated
  using (author_id = auth.uid() or public.lf_is_super_admin());

-- 4) 권한 — anon 차단, 로그인 사용자만
revoke all on public.error_code_comments from public, anon;
grant select, insert, update, delete on public.error_code_comments to authenticated;

-- 5) PostgREST 스키마 캐시 새로고침 (실행 직후 앱에서 바로 보이도록)
notify pgrst, 'reload schema';
