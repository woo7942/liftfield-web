// lib/api-keys/respond.ts
// 외부 API 공통 JSON 응답 헬퍼 · 에러 코드
import { NextResponse } from 'next/server';

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
};

export const EXT_ERRORS = {
  invalid_json: '요청 본문이 올바른 JSON 이 아니어요.',
  invalid_body: '요청 값이 올바르지 않아요.',
  body_too_large: '요청 본문이 너무 커요(최대 16KB).',
  missing_key: 'API 키가 필요해요. Authorization: Bearer <키> 헤더를 보내 주세요.',
  invalid_key: 'API 키가 올바르지 않아요.',
  key_revoked: '회수(폐기)된 API 키예요.',
  key_expired: '만료된 API 키예요. 새 키를 발급해 주세요.',
  owner_inactive: '키 소유 관리자가 비활성 상태예요.',
  member_inactive: '이 키의 팀원이 비활성(퇴사 포함) 상태예요.',
  account_suspended: '정지된 계정이에요. 회사 관리자에게 문의해 주세요.',
  member_team_changed: '키를 발급받은 팀과 현재 소속 팀이 달라요. 새 현장 키를 발급해 주세요.',
  subscription_inactive: '구독·체험이 활성 상태가 아니어서 API 를 사용할 수 없어요.',
  subscription_inactive_readonly: '구독·체험이 만료되어 지금은 읽기만 가능해요. 재구독하면 같은 키로 자동 재개돼요.',
  scope_denied: '이 키에는 이 도구의 권한(Scope)이 없어요.',
  field_key_admin_scope: '현장 키로는 관리자 전용 도구를 사용할 수 없어요.',
  not_found: '대상을 찾을 수 없어요.',
  conflict: '그 사이 다른 변경이 있어 처리하지 못했어요. 최신 상태를 다시 확인해 주세요.',
  not_undoable: '이 작업은 되돌릴 수 없어요.',
  ambiguous_match: '후보가 2곳 이상이에요. 현장을 직접 지정해 주세요.',
  validation_failed: '값이 올바르지 않아요.',
  rate_limited: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
  internal_error: '서버 오류가 발생했어요.',
} as const;

export type ExtErrorCode = keyof typeof EXT_ERRORS;

export type ExtHeaderCtx = { masked: string; requestId: string };

export function extHeaders(ctx: ExtHeaderCtx, extra?: Record<string, string>): Record<string, string> {
  return {
    ...NO_STORE_HEADERS,
    'X-LiftField-Key': ctx.masked,
    'X-Request-Id': ctx.requestId,
    ...(extra || {}),
  };
}

export function extOk(ctx: ExtHeaderCtx, body: unknown, status = 200, extra?: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers: extHeaders(ctx, extra) });
}

export function extError(
  ctx: ExtHeaderCtx,
  status: number,
  code: ExtErrorCode,
  extra?: { message?: string; details?: unknown; headers?: Record<string, string> }
): NextResponse {
  const error: Record<string, unknown> = { code, message: extra?.message || EXT_ERRORS[code] };
  if (extra?.details !== undefined) error.details = extra.details;
  return NextResponse.json({ error }, { status, headers: extHeaders(ctx, extra?.headers) });
}

export function noStoreJson(body: unknown, status = 200, extra?: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers: { ...NO_STORE_HEADERS, ...(extra || {}) } });
}
