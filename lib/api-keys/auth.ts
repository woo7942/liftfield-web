// lib/api-keys/auth.ts
// ─────────────────────────────────────────────────────────────
// 외부 API(/api/ext/v1/*) Bearer 키 인증 — 공통 6단계
//   1) 키 추출(Authorization: Bearer lf_adm_… | lf_fld_…)
//   2) sha256 해시 조회 → 회수 401 key_revoked · 만료 401 key_expired
//   3) 소유자(관리자)·대상 팀원/팀 스냅샷 유효성 (403)
//   4) 구독·체험 상태(lf_company_api_state) — active / readonly(읽기 허용·쓰기 403) / none(403)
//      + Scope 검사 (403 scope_denied · field_key_admin_scope)
//   5) 레이트리밋(분/일) → 429 + Retry-After
//      · 100단계 P2-2: DB 원자적 카운터 lf_api_rate_hit() 를 요청 시작 때 미리 1 증가(선(先)카운트)해 판정한다.
//        한 문장 UPSERT 라 동시 버스트에도 한도 초과 통과가 없다. RPC 오류 시에만 기존 api_audit_logs 카운트로 대체.
//   6) 실행 후 queueAudit() 가 응답 반환 **뒤**(after) 감사 로그·last_used_at 기록(성공·실패·차단 모두)
//  · 속도(95단계): 3)~5) 의 독립 조회 4개(팀원·구독 RPC·수동 차단 설정·레이트리밋 카운터)를 Promise.all 로 병렬 1왕복에 모은다(캐시 없음 — 폐기·권한 축소·만료 즉시 반영).
//  · P2-1(100단계): 소유자·팀원이 status='suspended' 면 403 account_suspended 로 차단한다.
//  · 다중 관리자(D-1): 키의 company_id 로만 격리 — 타 회사 키·대상은 전부 404.
//  · D-2: 구독/체험 만료·해지 시 키는 보존되고 읽기 도구는 허용, 쓰기 도구는 403 subscription_inactive_readonly.
// ─────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { extractBearerKey, keyRoleOfFormat, sha256Hex, timingSafeEqualHex, maskKey } from './crypto';
import { TOOL_SCOPES, ROLE_RATE, type KeyRole, type ToolDef } from './scopes';
import { getServiceClient } from './db';
import { writeAudit, clientMeta } from './audit';
import { extError, type ExtHeaderCtx } from './respond';

export type ApiKeyRow = {
  id: string;
  company_id: string;
  role: KeyRole;
  name: string;
  key_prefix: string;
  key_last4: string;
  key_hash: string;
  scopes: Record<string, boolean> | null;
  owner_user_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  member_user_id: string | null;
  member_name: string | null;
  team_id: string | null;
  team_name: string | null;
  rate_per_min: number;
  rate_per_day: number;
  expires_at: string | null;
  created_via: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_by_name: string | null;
  revoke_reason: string | null;
};

export type ExtCtx = {
  key: ApiKeyRow;
  companyId: string;
  role: KeyRole;
  actorUserId: string;
  actorName: string;
  teamName: string | null;
  teamId: string | null;
  scopes: Record<string, boolean>;
  tool: ToolDef;
  /** active = 쓰기 포함 전체 허용 · readonly = 읽기 도구만 허용 */
  mode: 'active' | 'readonly';
  supabase: SupabaseClient;
  masked: string;
  requestId: string;
  startedAt: number;
  method: string;
  endpoint: string;
  ip: string | null;
  userAgent: string | null;
};

export type ExtAuthResult = { ok: true; ctx: ExtCtx } | { ok: false; response: Response };

// 도구 표(TOOL_SCOPES) 밖의 특수 진입점 — 같은 인증·권한·레이트리밋·감사를 그대로 타되 Scope 검사만 없다.
//  · __me__            : GET /me (유효한 키면 누구나 · 읽기)
//  · __mcp__           : POST /mcp 의 initialize·ping·tools/list (MCP 어댑터 메타 호출)
//  · __webhooks_test__ : POST /webhooks/test (관리자 키 전용 · 쓰기 → readonly 403)
const META_TOOLS: Record<string, ToolDef> = {
  '__me__': { name: 'me', method: 'GET', path: '/me', scope: '', write: false, fieldAllowed: true, description: '키 정보', phase: 1 },
  '__mcp__': { name: 'mcp', method: 'POST', path: '/mcp', scope: '', write: false, fieldAllowed: true, description: 'MCP 어댑터 메타 호출', phase: 3 },
  '__webhooks_test__': { name: 'webhooks.test', method: 'POST', path: '/webhooks/test', scope: '', write: true, fieldAllowed: false, description: 'Webhook 테스트 발송', phase: 3 },
};

type UserRow = {
  id: string;
  company_id: string | null;
  role: string | null;
  team: string | null;
  is_active: boolean | null;
  deleted_at: string | null;
  name: string | null;
  status: string | null;
};

export async function authenticateExt(
  req: NextRequest,
  toolName: string,
  /** 테스트용 주입(선택) — 기본은 service_role 클라이언트(getServiceClient) */
  opts?: { supabase?: SupabaseClient }
): Promise<ExtAuthResult> {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const supabase = opts?.supabase || getServiceClient();
  const meta = clientMeta(req);
  const endpoint = new URL(req.url).pathname;
  const method = req.method;

  let keyRow: ApiKeyRow | null = null;
  let headerCtx: ExtHeaderCtx = { masked: 'none', requestId };

  const reject = async (
    status: number,
    code: Parameters<typeof extError>[2],
    opts?: { headers?: Record<string, string>; message?: string }
  ): Promise<ExtAuthResult> => {
    if (keyRow) {
      await writeAudit(supabase, {
        company_id: keyRow.company_id,
        key_id: keyRow.id,
        key_role: keyRow.role,
        key_prefix: keyRow.key_prefix,
        key_last4: keyRow.key_last4,
        actor_user_id: keyRow.role === 'admin' ? keyRow.owner_user_id : keyRow.member_user_id,
        actor_name: keyRow.role === 'admin' ? keyRow.owner_name : keyRow.member_name,
        source: status === 401 ? 'auth_fail' : 'api',
        action: status === 401 ? 'auth.401' : toolName,
        method,
        endpoint,
        team_name: keyRow.team_name,
        status_code: status,
        duration_ms: Date.now() - startedAt,
        error_code: code,
        ip: meta.ip,
        user_agent: meta.userAgent,
      });
    }
    return { ok: false, response: extError(headerCtx, status, code, { headers: opts?.headers, message: opts?.message }) };
  };

  // 1) 키 추출
  const token = extractBearerKey(req.headers.get('authorization'));
  if (!token) return reject(401, 'missing_key');
  const fmtRole = keyRoleOfFormat(token);
  if (!fmtRole) return reject(401, 'invalid_key');

  // 2) 해시 조회
  const hash = sha256Hex(token);
  try {
    const { data, error } = await supabase.from('api_keys').select('*').eq('key_hash', hash).maybeSingle();
    if (error) {
      console.error('[api-keys] api_keys 조회 실패:', error.message);
      return { ok: false, response: extError(headerCtx, 500, 'internal_error') };
    }
    keyRow = (data as ApiKeyRow) || null;
  } catch (e: any) {
    console.error('[api-keys] api_keys 조회 예외:', e?.message || e);
    return { ok: false, response: extError(headerCtx, 500, 'internal_error') };
  }
  if (!keyRow || !timingSafeEqualHex(hash, keyRow.key_hash)) return reject(401, 'invalid_key');
  if (keyRow.role !== fmtRole) return reject(401, 'invalid_key');

  // HTTP 헤더는 ASCII 만 허용 → 응답 헤더용 마스킹은 '*' 사용 (JSON 본문의 masked 는 '••••••••' 그대로)
  headerCtx = { masked: `${keyRow.key_prefix}****${keyRow.key_last4}`, requestId };

  if (keyRow.revoked_at) return reject(401, 'key_revoked');
  if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() <= Date.now()) return reject(401, 'key_expired');

  // 도구 정의 확인(라우트가 넘긴 이름이 표에 없으면 404)
  //  · META_TOOLS(__me__ · __mcp__ · __webhooks_test__)는 도구 표 밖의 특수 경로 — 공통 6단계를 그대로 탄다
  const tool: ToolDef | undefined = META_TOOLS[toolName] || TOOL_SCOPES[toolName];
  if (!tool) return reject(404, 'not_found');

  // 3) 소유자·팀원 유효성 + 4) 구독 상태 + 5) 레이트리밋(원자적 카운터)
  //  · 서로 독립인 조회 4개(팀원·구독 RPC·수동 차단 설정·레이트리밋 카운터 RPC)를 Promise.all 로 **병렬 1왕복**에 모은다.
  //  · 판정 순서와 응답 코드는 기존 그대로: 소유자 → 구독/체험 → Scope → 레이트리밋.
  //  · 캐시 없음 — 매 요청 DB 를 새로 읽으므로 폐기·권한 축소·팀 변경·구독 만료가 즉시 반영된다.
  //  · 레이트리밋 카운터는 이 요청을 이미 1 증가시킨 뒤의 값이다(선(先)카운트 — 동시 버스트 우회 차단).
  const holderId = keyRow.role === 'admin' ? keyRow.owner_user_id : keyRow.member_user_id;
  const rate = ROLE_RATE[keyRow.role];
  const perMin = keyRow.rate_per_min && keyRow.rate_per_min > 0 ? keyRow.rate_per_min : rate.perMin;
  const perDay = keyRow.rate_per_day && keyRow.rate_per_day > 0 ? keyRow.rate_per_day : rate.perDay;
  const nowMs = Date.now();
  const minuteAgoIso = new Date(nowMs - 60000).toISOString();
  const kst = nowMs + 9 * 3600 * 1000;
  const dayStartIso = new Date(Math.floor(kst / 86400000) * 86400000 - 9 * 3600 * 1000).toISOString();

  type HolderRes = { data: UserRow | null };
  type StateRes = { data: any; error: { message?: string } | null };
  type SettingsRes = { data: { api_enabled?: boolean | null; disabled_reason?: string | null } | null };
  type MinRes = { data: { created_at: string; status_code: number }[] | null };
  type DayRes = { count: number | null };
  type RateRes = { data: any; error: { message?: string } | null };

  const holderP: Promise<HolderRes> = holderId
    ? Promise.resolve(
        supabase
          .from('users')
          .select('id, company_id, role, team, is_active, deleted_at, name, status')
          .eq('id', holderId)
          .maybeSingle() as unknown as PromiseLike<HolderRes>
      ).catch(() => ({ data: null }))
    : Promise.resolve({ data: null });
  const stateP: Promise<StateRes> = Promise.resolve(
    supabase.rpc('lf_company_api_state', { p_company_id: keyRow.company_id }) as unknown as PromiseLike<StateRes>
  ).catch((e: any) => ({ data: null, error: { message: e?.message || String(e) } }));
  const settingsP: Promise<SettingsRes> = Promise.resolve(
    supabase
      .from('api_company_settings')
      .select('api_enabled, disabled_reason')
      .eq('company_id', keyRow.company_id)
      .maybeSingle() as unknown as PromiseLike<SettingsRes>
  ).catch(() => ({ data: null }));
  const rateP: Promise<RateRes> = Promise.resolve(
    supabase.rpc('lf_api_rate_hit', { p_key_id: keyRow.id, p_per_min: perMin, p_per_day: perDay }) as unknown as PromiseLike<RateRes>
  ).catch((e: any) => ({ data: null, error: { message: e?.message || String(e) } }));

  const [holderRes, stateRes, settingsRes, rateRes] = await Promise.all([holderP, stateP, settingsP, rateP]);

  // 3) 소유자·팀원 유효성
  const holder: UserRow | null = holderRes?.data || null;
  if (!holder || holder.company_id !== keyRow.company_id || holder.deleted_at || holder.is_active === false) {
    return reject(403, keyRow.role === 'admin' ? 'owner_inactive' : 'member_inactive');
  }
  // P2-1(100단계): 정지된 계정(status='suspended')은 키 소유자·팀원 어느 쪽이든 차단
  if (String(holder.status ?? '').trim().toLowerCase() === 'suspended') {
    return reject(403, 'account_suspended');
  }
  if (keyRow.role === 'admin' && holder.role !== 'admin') return reject(403, 'owner_inactive');
  if (keyRow.role === 'field') {
    const currentTeam = String(holder.team ?? '').trim();
    const snapshotTeam = String(keyRow.team_name ?? '').trim();
    if (!currentTeam || currentTeam !== snapshotTeam) return reject(403, 'member_team_changed');
  }

  // 4) 구독·체험 상태 (매 요청 재확인 — 시간 만료도 여기서 잡힌다)
  if (stateRes?.error) {
    console.error('[api-keys] lf_company_api_state 실패:', stateRes.error.message);
    return { ok: false, response: extError(headerCtx, 500, 'internal_error') };
  }
  let mode: 'active' | 'readonly' | 'none' = 'none';
  const stRaw = stateRes?.data;
  const st = Array.isArray(stRaw) ? stRaw[0] : stRaw;
  if (st?.state === 'active') mode = 'active';
  else if (st?.state === 'readonly') mode = 'readonly';
  // super_admin 이 수동으로 닫은 경우(manual) — 구독이 있어도 차단
  if (mode === 'active') {
    const settings = settingsRes?.data;
    if (settings && settings.api_enabled === false && settings.disabled_reason === 'manual') mode = 'none';
  }
  if (mode === 'none') return reject(403, 'subscription_inactive');
  if (mode === 'readonly' && tool.write) {
    return reject(403, 'subscription_inactive_readonly', {
      message: '구독·체험이 만료되어 지금은 읽기만 가능해요. 재구독하면 같은 키로 자동 재개돼요.',
    });
  }

  // Scope 검사
  //  · tool.scope === '' 인 특수 도구(me · mcp 메타 · previews.commit · audit.* · webhooks.test)는 도구 Scope 검사 생략
  //    — fieldAllowed=false 인 특수 도구는 현장 키를 막고, previews.commit 은 원래 도구의 Scope 를 핸들러가 재확인한다.
  const scopes = (keyRow.scopes || {}) as Record<string, boolean>;
  if (keyRow.role === 'field' && !tool.fieldAllowed) {
    return reject(403, 'field_key_admin_scope');
  }
  if (tool.scope && scopes[tool.scope] !== true) return reject(403, 'scope_denied');

  // 5) 레이트리밋 — 병렬 조회에서 이미 받아 둔 원자적 카운터(lf_api_rate_hit) 결과로 판정한다
  //    · 카운터는 이 요청을 포함해 이미 1 증가돼 있다 → 카운트 > 한도 이면 429.
  //    · RPC 오류(함수 없음 · 일시 장애 등)일 때만 기존 api_audit_logs 카운트 방식으로 안전하게 대체한다.
  try {
    const rr = rateRes?.data;
    const r = Array.isArray(rr) ? rr[0] : rr;
    if (!rateRes?.error && r && typeof r === 'object' && typeof r.allowed === 'boolean') {
      if (r.allowed === false) {
        const fallbackWait = r.reason === 'day' ? 3600 : 60;
        const wait = Math.max(1, Math.round(Number(r.retry_after) || fallbackWait));
        return reject(429, 'rate_limited', { headers: { 'Retry-After': String(wait) } });
      }
    } else {
      // ── fallback: 기존 감사 로그 카운트(요청 1회 추가 조회) ──
      console.warn('[api-keys] lf_api_rate_hit 사용 불가 — 감사 로그 카운트로 대체:', rateRes?.error?.message || 'no data');
      const [minRes, dayRes] = await Promise.all([
        Promise.resolve(
          supabase
            .from('api_audit_logs')
            .select('created_at, status_code')
            .eq('key_id', keyRow.id)
            .eq('source', 'api')
            .gte('created_at', minuteAgoIso)
            .order('created_at', { ascending: true })
            .limit(perMin + 1) as unknown as PromiseLike<MinRes>
        ).catch(() => ({ data: null })),
        Promise.resolve(
          supabase
            .from('api_audit_logs')
            .select('id', { count: 'exact', head: true })
            .eq('key_id', keyRow.id)
            .eq('source', 'api')
            .gte('created_at', dayStartIso) as unknown as PromiseLike<DayRes>
        ).catch(() => ({ count: null })),
      ]);
      const minList = (minRes?.data || []) as { created_at: string; status_code: number }[];
      if (minList.length >= perMin) {
        const oldest = new Date(minList[0].created_at).getTime();
        const wait = Math.max(1, Math.ceil((oldest + 60000 - nowMs) / 1000));
        return reject(429, 'rate_limited', { headers: { 'Retry-After': String(wait) } });
      }
      const dayCount = dayRes?.count;
      if ((dayCount || 0) >= perDay) {
        const kstNow = nowMs + 9 * 3600 * 1000;
        const nextMidnight = (Math.floor(kstNow / 86400000) + 1) * 86400000;
        const wait = Math.max(1, Math.ceil((nextMidnight - kstNow) / 1000));
        return reject(429, 'rate_limited', { headers: { 'Retry-After': String(wait) } });
      }
    }
  } catch (e: any) {
    console.warn('[api-keys] 레이트리밋 계산 예외(통과):', e?.message || e);
  }

  const ctx: ExtCtx = {
    key: keyRow,
    companyId: keyRow.company_id,
    role: keyRow.role,
    actorUserId: String(holder.id),
    actorName: String(holder.name || (keyRow.role === 'admin' ? keyRow.owner_name : keyRow.member_name) || ''),
    teamName: keyRow.role === 'field' ? keyRow.team_name : null,
    teamId: keyRow.role === 'field' ? keyRow.team_id : null,
    scopes,
    tool,
    mode,
    supabase,
    masked: headerCtx.masked,
    requestId,
    startedAt,
    method,
    endpoint,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
  return { ok: true, ctx };
}
