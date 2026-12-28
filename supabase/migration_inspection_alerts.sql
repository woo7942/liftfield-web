-- ─────────────────────────────────────────────
-- 검사일정 알림(B안) 저장소 — 여러 번 실행해도 안전(idempotent)
--
--  1) inspection_alert_logs : 발송 성공/실패 로그 + 앱 [확인](read_at) + 중복 방지 unique
--  2) exam_alert_settings   : 사용자별 "검사일정 알림 받기" ON/OFF (기본 ON · 행 없음 = ON)
--
--  · users / schedule_events / push_subscriptions 스키마 변경 없음
--  · RLS: 본인 행만 읽기·쓰기(authenticated). cron 은 service_role 로 RLS 우회.
--  · Free 500MB 보호: occurrence_date < 오늘-30 로그는 cron 이 매일 자동 삭제.
-- ─────────────────────────────────────────────

-- 1) 발송·확인 로그 ─────────────────────────
create table if not exists public.inspection_alert_logs (
  id              bigserial primary key,
  company_id      text not null,
  user_id         uuid not null,
  event_id        text not null,
  occurrence_date date not null,
  milestone       text not null,
  push_sent_at    timestamptz,
  read_at         timestamptz,
  error           text,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);

alter table public.inspection_alert_logs add column if not exists push_sent_at timestamptz;
alter table public.inspection_alert_logs add column if not exists read_at      timestamptz;
alter table public.inspection_alert_logs add column if not exists error        text;
alter table public.inspection_alert_logs add column if not exists updated_at   timestamptz default now();

-- milestone 값 제한 (D-3 / D-2 / D-1 / D-0) — 없을 때만 추가
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.inspection_alert_logs'::regclass
      and conname  = 'inspection_alert_logs_milestone_check'
  ) then
    alter table public.inspection_alert_logs
      add constraint inspection_alert_logs_milestone_check
      check (milestone in ('D-3', 'D-2', 'D-1', 'D-0'));
  end if;
end $$;

-- 중복 방지: 사용자·일정·검사일·단계 당 1행
create unique index if not exists inspection_alert_logs_uniq
  on public.inspection_alert_logs (user_id, event_id, occurrence_date, milestone);

create index if not exists inspection_alert_logs_company_date
  on public.inspection_alert_logs (company_id, occurrence_date desc);
create index if not exists inspection_alert_logs_user
  on public.inspection_alert_logs (user_id);

alter table public.inspection_alert_logs enable row level security;

drop policy if exists "inspection_alert_logs select own" on public.inspection_alert_logs;
drop policy if exists "inspection_alert_logs insert own" on public.inspection_alert_logs;
drop policy if exists "inspection_alert_logs update own" on public.inspection_alert_logs;

create policy "inspection_alert_logs select own"
  on public.inspection_alert_logs for select to authenticated
  using (user_id = auth.uid());

create policy "inspection_alert_logs insert own"
  on public.inspection_alert_logs for insert to authenticated
  with check (user_id = auth.uid());

create policy "inspection_alert_logs update own"
  on public.inspection_alert_logs for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 2) 사용자별 검사 알림 ON/OFF ─────────────────
create table if not exists public.exam_alert_settings (
  user_id    uuid primary key,
  company_id text,
  enabled    boolean not null default true,
  updated_at timestamptz default now()
);

alter table public.exam_alert_settings add column if not exists company_id text;
alter table public.exam_alert_settings add column if not exists enabled    boolean not null default true;
alter table public.exam_alert_settings add column if not exists updated_at timestamptz default now();

alter table public.exam_alert_settings enable row level security;

drop policy if exists "exam_alert_settings select own" on public.exam_alert_settings;
drop policy if exists "exam_alert_settings insert own" on public.exam_alert_settings;
drop policy if exists "exam_alert_settings update own" on public.exam_alert_settings;

create policy "exam_alert_settings select own"
  on public.exam_alert_settings for select to authenticated
  using (user_id = auth.uid());

create policy "exam_alert_settings insert own"
  on public.exam_alert_settings for insert to authenticated
  with check (user_id = auth.uid());

create policy "exam_alert_settings update own"
  on public.exam_alert_settings for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 3) 권한 (Supabase 기본 grant 가 비어 있어도 동작하게)
grant select, insert, update on public.inspection_alert_logs to authenticated;
grant select, insert, update on public.exam_alert_settings   to authenticated;
grant usage, select on sequence public.inspection_alert_logs_id_seq to authenticated;

-- 4) PostgREST 스키마 캐시 새로고침
notify pgrst, 'reload schema';

-- 확인용(따로 실행):
--   select column_name, data_type from information_schema.columns where table_name='inspection_alert_logs' order by ordinal_position;
--   select policyname, cmd from pg_policies where tablename in ('inspection_alert_logs','exam_alert_settings');
