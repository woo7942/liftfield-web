-- ─────────────────────────────────────────────
-- 홈 화면(/work · /dashboard) 독립 기능 「자재교체 이력 및 고장 이력」
--  · B안: 예비품 직접 교체(현장 교체기록) 저장용 경량 테이블 part_replacements (추가 전용)
--  · 기존 material_requests · fault_reports · elevators 는 스키마·데이터 변경 0 (읽기만 연동)
--  · 실DB 타입 확인(2026-12-30 information_schema.columns):
--      companies.id / sites.id / elevators.id / users.id / material_requests.id = text
--      → company_id · site_id · elevator_id · created_by 모두 text 로 맞춤
--  · 여러 번 실행해도 안전(idempotent)
--  · 실행: Supabase Dashboard > SQL Editor 에 붙여넣고 RUN
--  · 되돌리기: supabase/rollback_part_replacements.sql
-- ─────────────────────────────────────────────

create table if not exists public.part_replacements (
  id               text primary key default (gen_random_uuid())::text,
  company_id       text not null,
  site_id          text,
  elevator_id      text not null,
  hogi_no          text,
  elevator_no      text,
  replaced_on      date not null,
  part_name        text not null,
  quantity         integer not null default 1,
  unit             text not null default 'EA',
  memo             text not null default '',
  photo_path       text,
  created_by       text,
  created_by_name  text not null default '',
  created_at       timestamptz not null default now()
);

-- 컬럼 보강(이미 만들어져 있을 경우 대비 — idempotent)
alter table public.part_replacements add column if not exists hogi_no         text;
alter table public.part_replacements add column if not exists elevator_no     text;
alter table public.part_replacements add column if not exists memo            text not null default '';
alter table public.part_replacements add column if not exists photo_path      text;
alter table public.part_replacements add column if not exists created_by      text;
alter table public.part_replacements add column if not exists created_by_name text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.part_replacements'::regclass
      and conname = 'part_replacements_quantity_check'
  ) then
    alter table public.part_replacements
      add constraint part_replacements_quantity_check check (quantity between 1 and 999);
  end if;
end $$;

create index if not exists part_replacements_elevator_idx
  on public.part_replacements (elevator_id, replaced_on desc);
create index if not exists part_replacements_company_idx
  on public.part_replacements (company_id, replaced_on desc);

-- 회사 격리 RLS — 기존 elevators / fault_reports / material_requests 와 같은 기준
--   company_id = (내 users.company_id) 또는 super_admin
alter table public.part_replacements enable row level security;

drop policy if exists "part_replacements_select_company" on public.part_replacements;
create policy "part_replacements_select_company" on public.part_replacements
  for select to authenticated
  using (
    company_id = (select u.company_id from public.users u where u.id::text = auth.uid()::text limit 1)
    or coalesce((select u.super_admin from public.users u where u.id::text = auth.uid()::text limit 1), false) = true
  );

drop policy if exists "part_replacements_insert_company" on public.part_replacements;
create policy "part_replacements_insert_company" on public.part_replacements
  for insert to authenticated
  with check (
    company_id = (select u.company_id from public.users u where u.id::text = auth.uid()::text limit 1)
    or coalesce((select u.super_admin from public.users u where u.id::text = auth.uid()::text limit 1), false) = true
  );

-- 삭제: 같은 회사 + (작성자 본인 또는 관리자) · super_admin
drop policy if exists "part_replacements_delete_company" on public.part_replacements;
create policy "part_replacements_delete_company" on public.part_replacements
  for delete to authenticated
  using (
    (
      company_id = (select u.company_id from public.users u where u.id::text = auth.uid()::text limit 1)
      and (
        created_by = auth.uid()::text
        or exists (
          select 1 from public.users u
          where u.id::text = auth.uid()::text and (u.role = 'admin' or u.super_admin = true)
        )
      )
    )
    or coalesce((select u.super_admin from public.users u where u.id::text = auth.uid()::text limit 1), false) = true
  );

grant select, insert, delete on public.part_replacements to authenticated;
grant all on public.part_replacements to service_role;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';

-- 적용 확인 (읽기 전용)
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'part_replacements'
 order by ordinal_position;
