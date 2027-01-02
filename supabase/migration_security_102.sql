-- ============================================================
-- supabase/migration_security_102.sql   (2027-01-03 · 102단계 · liftfield / jeaxgivmcvfoungwcxau)
-- 종합 진단(full-audit-20270103) P2-3 · P2-4 — 남은 보안 2건 마감
--
--  [P2-4] company-assets 버킷 업로드 검증 & 경로 격리
--    · 버킷 레벨: file_size_limit = 5MB · allowed_mime_types = image/jpeg·image/png·image/webp
--    · public 은 그대로 둔다(중요): 기존 회사 로고·직인이 companies.logo_image_url / stamp_image_url 에
--      `.../object/public/company-assets/{company_id}/logo-…png` 공개 URL 로 저장돼 있고 견적서 화면·PDF 인쇄가
--      그 URL 을 그대로 <img src> 로 불러온다. 비공개 전환 시 기존 견적서·로고·직인이 깨지므로,
--      ① 버킷 MIME/용량 제한 ② storage.objects RLS 회사 폴더({company_id}/…) 격리
--      ③ 새 업로드는 UUID 난수 파일명 + 클라이언트 매직바이트 검증·서버 경로/확장자 검증 으로 막는다.
--    · storage.objects 정책(기존 3개는 bucket_id 만 보던 무검증 정책 → 교체):
--        - select  : authenticated · 같은 회사 폴더 또는 super_admin
--        - insert  : authenticated · 같은 회사 폴더 · 대리접속 읽기전용 차단 · '..' 금지
--        - update  : authenticated · 같은 회사 폴더(USING) · 같은 회사 폴더 + 읽기전용 차단(WITH CHECK) · '..' 금지
--        - delete  : 정책 없음(기존과 동일) — 삭제는 서버 API(service_role · 회사·작성자/관리자 검증 후)만
--      ⚠ 공개 버킷 URL(/object/public/company-assets/...) 은 RLS 와 무관하게 그대로 동작 → 기존 로고·직인·사진 호환 100%.
--    · 기존 객체 2개(동성 로고·직인, 8ucQ…/logo-…png · stamp-…png)는 손대지 않는다(읽기·표시 그대로).
--
--  [P2-3] 웹푸시 스푸핑·스팸 방지(서버 원자적 레이트리밋 카운터)
--    · 표 public.push_rate_buckets — 사용자당 1행(분·일 버킷). RLS 켜짐(정책 없음) · anon/authenticated 권한 회수 ·
--      service_role 만 접근.
--    · 함수 public.lf_push_rate_hit(p_user_id uuid, p_per_min int, p_per_day int) → jsonb
--        - /api/push/send · /api/fault/notify 두 라우트가 같은 사용자 카운터를 공유한다.
--        - 한 문장 INSERT … ON CONFLICT (user_id) DO UPDATE 로 원자적 선(先)카운트 → 동시 도배 버스트도 한도 준수.
--        - 반환 { allowed, reason('minute'|'day'|null), minute_count, day_count, retry_after(초) }.
--        - 실행 권한은 service_role 만(서버 라우트가 service_role 클라이언트로 호출).
--      한도: 팀원 분 3 · 일 20 / 회사 관리자 분 20 · 일 200 (lib/pushGuard.ts).
--
--  · 데이터 변경 0 (DDL·신규 표 0행만 · 기존 storage.objects 2행 무변경) · 여러 번 실행해도 안전(idempotent)
--  · 되돌리기: supabase/rollback_security_102.sql
-- ============================================================

-- ─────────────────────────────────────────────
-- 1) [P2-4] company-assets 버킷 제한 (public 유지 — 기존 공개 URL 호환)
-- ─────────────────────────────────────────────
update storage.buckets
   set public = true,
       file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'company-assets';

-- 기존 무검증 정책 3개 제거 (bucket_id 만 확인하던 정책)
drop policy if exists "company-assets 업로드 허용" on storage.objects;
drop policy if exists "company-assets 수정 허용" on storage.objects;
drop policy if exists "company-assets 조회 허용" on storage.objects;
-- 새 정책 이름(102)으로 재실행 대비 정리
drop policy if exists "company_assets_select_102" on storage.objects;
drop policy if exists "company_assets_insert_102" on storage.objects;
drop policy if exists "company_assets_update_102" on storage.objects;

create policy "company_assets_select_102" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'company-assets'
    and (
      public.lf_is_super_admin()
      or (storage.foldername(name))[1] = public.my_company_id()
    )
  );

create policy "company_assets_insert_102" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'company-assets'
    and position('..' in name) = 0
    and position(chr(92) in name) = 0
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and not public.lf_impersonation_is_readonly()
      )
    )
  );

create policy "company_assets_update_102" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'company-assets'
    and (
      public.lf_is_super_admin()
      or (storage.foldername(name))[1] = public.my_company_id()
    )
  )
  with check (
    bucket_id = 'company-assets'
    and position('..' in name) = 0
    and position(chr(92) in name) = 0
    and (
      public.lf_is_super_admin()
      or (
        (storage.foldername(name))[1] = public.my_company_id()
        and not public.lf_impersonation_is_readonly()
      )
    )
  );

-- ─────────────────────────────────────────────
-- 2) [P2-3] 푸시 발송 레이트리밋 원자적 카운터
-- ─────────────────────────────────────────────
create table if not exists public.push_rate_buckets (
  user_id       uuid primary key,
  minute_bucket timestamptz not null,
  minute_count  integer not null default 0,
  day_bucket    date not null,
  day_count     integer not null default 0,
  updated_at    timestamptz not null default now()
);

comment on table public.push_rate_buckets is
  '102단계 P2-3 — 웹푸시 발송 레이트리밋 원자적 카운터(사용자당 1행 · 분/일 버킷). 읽고 쓰는 곳은 lf_push_rate_hit() 뿐. 2일 지난 행은 다음 새 버킷 호출 때 정리.';

alter table public.push_rate_buckets enable row level security;
revoke all on table public.push_rate_buckets from public, anon, authenticated;
grant select, insert, update, delete on table public.push_rate_buckets to service_role;

create or replace function public.lf_push_rate_hit(
  p_user_id uuid,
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
  v_row   public.push_rate_buckets%rowtype;
  v_retry integer := 0;
begin
  if p_user_id is null then
    return jsonb_build_object('allowed', true, 'reason', null, 'minute_count', 0, 'day_count', 0, 'retry_after', 0);
  end if;

  -- 원자적 선(先)카운트 — 한 문장 UPSERT. 같은 사용자에 동시 요청이 와도 행 잠금으로 직렬화된다.
  insert into public.push_rate_buckets as b
    (user_id, minute_bucket, minute_count, day_bucket, day_count, updated_at)
  values
    (p_user_id, v_min, 1, v_day, 1, v_now)
  on conflict (user_id) do update
     set minute_bucket = excluded.minute_bucket,
         minute_count  = case when b.minute_bucket = excluded.minute_bucket then b.minute_count + 1 else 1 end,
         day_bucket    = excluded.day_bucket,
         day_count     = case when b.day_bucket = excluded.day_bucket then b.day_count + 1 else 1 end,
         updated_at    = excluded.updated_at
  returning b.* into v_row;

  -- 정리(행 수 최소화) — 이 사용자가 새 분·새 일 버킷을 열 때만, 2일 넘게 안 쓰인 다른 사용자의 옛 행을 치운다
  if v_row.minute_count = 1 and v_row.day_count = 1 then
    delete from public.push_rate_buckets
     where user_id <> p_user_id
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

revoke all on function public.lf_push_rate_hit(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.lf_push_rate_hit(uuid, integer, integer) to service_role;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';

-- 적용 확인 (읽기 전용)
select 'bucket' as k,
       (select jsonb_build_object('public', public, 'file_size_limit', file_size_limit, 'allowed_mime_types', allowed_mime_types)::text
          from storage.buckets where id = 'company-assets') as v
union all
select 'storage_policies_102',
       (select jsonb_agg(jsonb_build_object('name', policyname, 'cmd', cmd, 'roles', roles) order by policyname)::text
          from pg_policies
         where schemaname = 'storage' and tablename = 'objects'
           and (qual ilike '%company-assets%' or with_check ilike '%company-assets%'))
union all
select 'company_assets_objects',
       (select jsonb_build_object('total', count(*), 'companies', (select count(distinct split_part(name, '/', 1)) from storage.objects where bucket_id = 'company-assets'))::text
          from storage.objects where bucket_id = 'company-assets')
union all
select 'push_rate_table',
       (select (relrowsecurity::text || ' · rows=' || (select count(*)::text from public.push_rate_buckets))
          from pg_class where oid = 'public.push_rate_buckets'::regclass)
union all
select 'push_rate_fn',
       (select (case when p.prosecdef then 'DEFINER' else 'invoker' end || ' · ' || coalesce(p.proacl::text, ''))
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'lf_push_rate_hit')
union all
select 'db_bytes', pg_database_size(current_database())::text;
