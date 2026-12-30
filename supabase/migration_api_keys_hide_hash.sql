-- supabase/migration_api_keys_hide_hash.sql
-- P3-9 · public.api_keys.key_hash 컬럼 SELECT 회수 (2026-12-31)
--
--  · RLS 정책 lf_api_keys_select_admin(SELECT, authenticated)은 같은 회사 관리자에게
--    api_keys 의 모든 컬럼(key_hash 포함 sha256 해시)을 SELECT 할 수 있게 둔다.
--  · 앱 클라이언트(.tsx)는 api_keys 를 직접 조회하지 않고 서버 API(service_role)만 읽으므로,
--    authenticated 역할에서 key_hash 컬럼 SELECT 권한만 회수해도 앱 기능 영향은 0이다.
--  · 적용: 테이블 전체 SELECT 회수 → key_hash 만 뺀 실제 컬럼(26개)에 SELECT 재부여.
--    (anon 은 RLS 정책이 없어 0행이지만, 테이블 SELECT 권한 자체도 함께 회수한다.)
--  · service_role(서버)은 그대로 전체 조회 가능. 행 데이터 변경 0.
--  · 되돌리기: supabase/rollback_api_keys_hide_hash.sql
--
-- 실DB 사전확인(2026-12-31, jeaxgivmcvfoungwcxau):
--   컬럼 27개: id, company_id, role, name, key_prefix, key_last4, key_hash, scopes, ...
--   authenticated SELECT 27컬럼(key_hash 포함) · anon SELECT 27컬럼 · RLS on
--   정책 1개: lf_api_keys_select_admin | SELECT | authenticated

begin;

-- 1) 테이블 전체 SELECT 회수
revoke select on public.api_keys from anon, authenticated;

-- 2) key_hash 만 제외한 컬럼에만 SELECT 재부여 (authenticated · 실제 컬럼 기준 26개)
grant select (
  id,
  company_id,
  role,
  name,
  key_prefix,
  key_last4,
  scopes,
  owner_user_id,
  owner_name,
  owner_email,
  member_user_id,
  member_name,
  team_id,
  team_name,
  rate_per_min,
  rate_per_day,
  expires_at,
  created_via,
  created_by,
  created_by_name,
  created_at,
  last_used_at,
  revoked_at,
  revoked_by,
  revoked_by_name,
  revoke_reason
) on public.api_keys to authenticated;

notify pgrst, 'reload schema';

commit;
