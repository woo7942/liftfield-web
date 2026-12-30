// lib/api-keys/scopes.ts
// ─────────────────────────────────────────────────────────────
// API 키 v2 Phase 1 — Scope 카탈로그 · 도구 레지스트리(단일 출처)
//  · REST 라우트( /api/ext/v1/* )·OpenAPI 생성·관리 UI 가 이 표를 함께 읽는다.
//  · delete:permanent 는 "잠금 고정" — 어떤 키에도 저장·발급할 수 없다(이중 차단).
//  · Phase 1 공개 도구 11개(D-4) — 쓰기 도구 = faults.create · faults.update_status ·
//    inspections.complete · materials.request (구독/체험 만료 시 403 subscription_inactive_readonly).
// ─────────────────────────────────────────────────────────────

export type KeyRole = 'admin' | 'field';

export type ScopeDef = {
  key: string;
  group: string;
  label: string;
  desc: string;
  /** 관리자 키 기본값 */
  adminDefault: boolean;
  /** 현장 키 고정 허용 */
  field: boolean;
  /** 어떤 키에도 열 수 없는 잠금 Scope */
  locked?: boolean;
  phase: 1 | 2 | 3;
};

export const SCOPE_GROUPS = ['현장·호기', '고장', '점검', '검사·지적', '견적', '자재·연차', '요약', '파괴적 작업'] as const;

export const ADMIN_SCOPES: ScopeDef[] = [
  { key: 'sites:read', group: '현장·호기', label: '현장 검색·조회', desc: '현장 검색과 상세(호기·최근 고장) 조회', adminDefault: true, field: true, phase: 1 },
  { key: 'sites:write', group: '현장·호기', label: '현장 메모 수정', desc: '현장 메모·특이사항 수정', adminDefault: false, field: false, phase: 2 },
  { key: 'units:read', group: '현장·호기', label: '호기 조회', desc: '호기 상세·점검 이력 조회', adminDefault: true, field: true, phase: 1 },
  { key: 'faults:read', group: '고장', label: '고장 조회·파싱', desc: '고장 목록과 한 줄 파싱', adminDefault: true, field: true, phase: 1 },
  { key: 'faults:write', group: '고장', label: '고장 접수·상태 변경', desc: '고장 접수와 접수→처리중→완료 상태 변경', adminDefault: false, field: true, phase: 1 },
  { key: 'inspections:read', group: '점검', label: '점검 대기 조회', desc: '이번 달 미완료 점검 목록', adminDefault: false, field: true, phase: 1 },
  { key: 'inspections:write', group: '점검', label: '점검 완료 처리', desc: '호기 점검 완료 처리', adminDefault: false, field: true, phase: 1 },
  { key: 'exams:read', group: '검사·지적', label: '검사일정·지적 조회', desc: '검사일정과 지적사항 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'exams:write', group: '검사·지적', label: '검사일정 등록·변경', desc: '검사일정 등록·시각 변경', adminDefault: false, field: false, phase: 2 },
  { key: 'defects:write', group: '검사·지적', label: '지적사항 상태 변경', desc: '지적사항 상태 변경', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:read', group: '견적', label: '견적 조회', desc: '견적 목록·상태 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:draft', group: '견적', label: '견적 초안 생성', desc: '견적 초안 생성', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:publish', group: '견적', label: '견적 승인·발행', desc: '견적 승인·발행(별도 Scope · 기본 잠금)', adminDefault: false, field: false, phase: 2 },
  { key: 'materials:write', group: '자재·연차', label: '자재 신청', desc: '자재 신청 등록', adminDefault: false, field: true, phase: 1 },
  { key: 'leave:read', group: '자재·연차', label: '연차 조회', desc: '연차 신청·사용 내역 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'leave:write', group: '자재·연차', label: '연차 신청', desc: '연차 신청 등록', adminDefault: false, field: false, phase: 2 },
  { key: 'summary:read', group: '요약', label: '아침·주간 요약', desc: '아침 요약(오늘 점검·미처리 고장·검사 D-3)', adminDefault: true, field: false, phase: 1 },
  { key: 'delete:permanent', group: '파괴적 작업', label: '영구 삭제 (잠금)', desc: '어떤 키에도 열 수 없음', adminDefault: false, field: false, locked: true, phase: 3 },
];

export const ADMIN_SCOPE_KEYS: string[] = ADMIN_SCOPES.map((s) => s.key);
export const LOCKED_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.locked).map((s) => s.key);
/** 관리자 키 기본 4종(시안 유지) */
export const ADMIN_DEFAULT_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.adminDefault).map((s) => s.key);
/** 현장 키 고정 7종 */
export const FIELD_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.field).map((s) => s.key);

/** Phase 1 공개 도구 11개 + /me + /openapi.json */
export type ToolDef = {
  name: string;
  method: 'GET' | 'POST' | 'PATCH';
  /** /api/ext/v1 이후 경로 */
  path: string;
  scope: string;
  /** DB 쓰기 도구 여부 — 구독/체험 만료(readonly) 시 true 면 403 */
  write: boolean;
  /** 현장 키 허용 여부(본인 팀 범위로 서버 강제) */
  fieldAllowed: boolean;
  description: string;
  phase: 1;
};

export const TOOL_SCOPES: Record<string, ToolDef> = {
  'sites.search': {
    name: 'sites.search', method: 'GET', path: '/sites', scope: 'sites:read', write: false, fieldAllowed: true,
    description: '현장 이름·주소로 검색 (현장 키는 본인 팀만)', phase: 1,
  },
  'sites.get': {
    name: 'sites.get', method: 'GET', path: '/sites/{siteId}', scope: 'sites:read', write: false, fieldAllowed: true,
    description: '현장 상세 + 호기 목록 + 최근 고장 10건 (password·access_code·email 제외)', phase: 1,
  },
  'units.get': {
    name: 'units.get', method: 'GET', path: '/units/{elevatorId}', scope: 'units:read', write: false, fieldAllowed: true,
    description: '호기 상세 + 최근 검사·점검 이력 요약', phase: 1,
  },
  'faults.parse': {
    name: 'faults.parse', method: 'POST', path: '/faults/parse', scope: 'faults:read', write: false, fieldAllowed: true,
    description: '한 줄 텍스트 → 현장·호기·증상 (0원 규칙 파서 · DB 쓰기 0)', phase: 1,
  },
  'faults.list': {
    name: 'faults.list', method: 'GET', path: '/faults', scope: 'faults:read', write: false, fieldAllowed: true,
    description: '고장 목록 (상태·기간 필터 · 현장 키는 본인 팀만)', phase: 1,
  },
  'faults.create': {
    name: 'faults.create', method: 'POST', path: '/faults', scope: 'faults:write', write: true, fieldAllowed: true,
    description: '고장 접수 + 담당 팀 알림 (현장 키는 본인 팀 현장만)', phase: 1,
  },
  'faults.update_status': {
    name: 'faults.update_status', method: 'PATCH', path: '/faults/{id}', scope: 'faults:write', write: true, fieldAllowed: true,
    description: '고장 상태 변경: 접수대기→접수/처리중→완료 + 원인·조치·메모', phase: 1,
  },
  'inspections.pending_list': {
    name: 'inspections.pending_list', method: 'GET', path: '/inspections/pending', scope: 'inspections:read', write: false, fieldAllowed: true,
    description: '그 달 미완료 점검 목록 (기본값 = KST 이번 달)', phase: 1,
  },
  'inspections.complete': {
    name: 'inspections.complete', method: 'POST', path: '/inspections/complete', scope: 'inspections:write', write: true, fieldAllowed: true,
    description: '호기 점검 완료 처리 (완료일·비고)', phase: 1,
  },
  'materials.request': {
    name: 'materials.request', method: 'POST', path: '/materials', scope: 'materials:write', write: true, fieldAllowed: true,
    description: '자재 신청 등록 (현장·호기·품목·수량)', phase: 1,
  },
  'summary.morning_briefing': {
    name: 'summary.morning_briefing', method: 'GET', path: '/summary/morning', scope: 'summary:read', write: false, fieldAllowed: false,
    description: '아침 요약 — 오늘 점검·미처리 고장·검사 D-3', phase: 1,
  },
};

export const PHASE1_TOOL_NAMES: string[] = Object.keys(TOOL_SCOPES);

export function isScopeAllowedForRole(role: KeyRole, scope: string): boolean {
  if (LOCKED_SCOPES.includes(scope)) return false;
  if (role === 'field') return FIELD_SCOPES.includes(scope);
  return ADMIN_SCOPE_KEYS.includes(scope);
}

/** 요청 scopes(문자열 배열 또는 객체) → 역할에 맞는 저장용 객체(잠금 Scope 제외) */
export function normalizeScopes(role: KeyRole, input: unknown, fallbackDefaults: boolean): Record<string, boolean> {
  const allowed = role === 'field' ? FIELD_SCOPES : ADMIN_SCOPE_KEYS.filter((k) => !LOCKED_SCOPES.includes(k));
  const out: Record<string, boolean> = {};
  for (const k of allowed) out[k] = false;
  if (role === 'field') {
    for (const k of FIELD_SCOPES) out[k] = true;
    return out;
  }
  let keys: string[] = [];
  let provided = false;
  if (Array.isArray(input)) {
    provided = true;
    keys = input.filter((v): v is string => typeof v === 'string').map((v) => v.trim());
  } else if (input && typeof input === 'object') {
    provided = true;
    keys = Object.entries(input as Record<string, unknown>)
      .filter(([, v]) => v === true)
      .map(([k]) => k);
  }
  if (!provided) {
    if (fallbackDefaults) for (const k of ADMIN_DEFAULT_SCOPES) out[k] = true;
    return out;
  }
  for (const k of keys) {
    if (allowed.includes(k)) out[k] = true; // 잠금·미지 Scope 는 조용히 무시
  }
  return out;
}

/** Scope 요약 문자열 (예: "4/17개 · 현장·호기, 고장, 요약") */
export function summarizeScopes(role: KeyRole, scopes: Record<string, boolean> | null | undefined): { on: number; total: number; labels: string[] } {
  const list = role === 'field' ? ADMIN_SCOPES.filter((s) => FIELD_SCOPES.includes(s.key)) : ADMIN_SCOPES.filter((s) => !s.locked);
  const labels = list.filter((s) => scopes && scopes[s.key] === true).map((s) => s.label);
  return { on: labels.length, total: list.length, labels };
}

export type RateTier = { perMin: number; perDay: number };
export const ROLE_RATE: Record<KeyRole, RateTier> = {
  admin: { perMin: 120, perDay: 20000 },
  field: { perMin: 30, perDay: 1000 },
};

export const DEFAULT_EXPIRES_DAYS: Record<KeyRole, number> = { admin: 365, field: 90 };
