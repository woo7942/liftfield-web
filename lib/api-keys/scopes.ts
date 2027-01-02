// lib/api-keys/scopes.ts
// ─────────────────────────────────────────────────────────────
// API 키 v2 — Scope 카탈로그 · 도구 레지스트리(단일 출처)
//  · REST 라우트( /api/ext/v1/* )·OpenAPI 생성·관리 UI 가 이 표를 함께 읽는다.
//  · delete:permanent 는 "잠금 고정" — 어떤 키에도 저장·발급할 수 없다(이중 차단).
//  · Phase 1 공개 도구 11개(D-4) — 쓰기 도구 = faults.create · faults.update_status ·
//    inspections.complete · materials.request (구독/체험 만료 시 403 subscription_inactive_readonly).
//  · Phase 2: 현장 키 격리 완결 · 관리자 운영 도구(검사일정·지적·견적·연차·자재조회·현장메모·주간요약)
//    · dry_run=true 미리보기(api_previews · TTL 10분) → POST /previews/{id}/commit
//    · 감사 이력(GET /audit) · 되돌리기(POST /audit/{logId}/undo)
//  · Phase 3(96단계): 각종서류 3종(자재교체 사진철·고장처리 보고서·부품 교체 소견서) — docs:read · docs:write
//    (현장 키 고정 Scope 9종 = 기존 7종 + docs:read · docs:write · 관리자 키는 docs:read 신규 기본 ON · docs:write 직접 켜기)
//  · delete:permanent 는 TOOL_SCOPES 에 없고 서버 허용 목록에도 없다(영구 삭제 도구 없음 · site_documents 도 DELETE 도구 없음).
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

export const SCOPE_GROUPS = ['현장·호기', '고장', '점검', '검사·지적', '견적', '자재·연차', '요약', '각종서류', '파괴적 작업'] as const;

export const ADMIN_SCOPES: ScopeDef[] = [
  { key: 'sites:read', group: '현장·호기', label: '현장 검색·조회', desc: '현장 검색과 상세(호기·최근 고장·현관 비밀번호) 조회', adminDefault: true, field: true, phase: 1 },
  { key: 'sites:write', group: '현장·호기', label: '현장 메모 수정', desc: '현장 메모·특이사항 수정', adminDefault: false, field: false, phase: 2 },
  { key: 'units:read', group: '현장·호기', label: '호기 조회', desc: '호기 상세·점검 이력 조회', adminDefault: true, field: true, phase: 1 },
  { key: 'faults:read', group: '고장', label: '고장 조회·파싱', desc: '고장 목록과 한 줄 파싱', adminDefault: true, field: true, phase: 1 },
  { key: 'faults:write', group: '고장', label: '고장 접수·상태 변경', desc: '고장 접수와 접수→처리중→완료 상태 변경', adminDefault: false, field: true, phase: 1 },
  { key: 'inspections:read', group: '점검', label: '점검 대기 조회', desc: '이번 달 미완료 점검 목록', adminDefault: false, field: true, phase: 1 },
  { key: 'inspections:write', group: '점검', label: '점검 완료 처리', desc: '호기 점검 완료 처리', adminDefault: false, field: true, phase: 1 },
  { key: 'exams:read', group: '검사·지적', label: '검사일정·지적 조회', desc: '검사일정(schedule_events)과 지적사항 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'exams:write', group: '검사·지적', label: '검사일정 등록·변경', desc: '검사일정 등록·변경', adminDefault: false, field: false, phase: 2 },
  { key: 'defects:write', group: '검사·지적', label: '지적사항 상태 변경', desc: '지적사항 항목 조치 체크·상태 변경(미대응→대응중→완료)', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:read', group: '견적', label: '견적 조회', desc: '견적 목록·상태 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:draft', group: '견적', label: '견적 초안 생성', desc: '견적 초안 생성(승인대기 상태)', adminDefault: false, field: false, phase: 2 },
  { key: 'quotes:publish', group: '견적', label: '견적 승인·발행', desc: '견적 승인·발행(별도 Scope · 기본 잠금)', adminDefault: false, field: false, phase: 2 },
  { key: 'materials:read', group: '자재·연차', label: '자재 조회', desc: '자재 신청 내역 조회(관리자 키 전용)', adminDefault: false, field: false, phase: 2 },
  { key: 'materials:write', group: '자재·연차', label: '자재 신청', desc: '자재 신청 등록', adminDefault: false, field: true, phase: 1 },
  { key: 'leave:read', group: '자재·연차', label: '연차 조회', desc: '연차 신청·사용 내역 조회', adminDefault: false, field: false, phase: 2 },
  { key: 'leave:write', group: '자재·연차', label: '연차 신청', desc: '연차 신청 등록', adminDefault: false, field: false, phase: 2 },
  { key: 'summary:read', group: '요약', label: '아침·주간 요약', desc: '아침 요약(오늘 점검·미처리 고장·검사 D-3) · 주간 운영 요약', adminDefault: true, field: false, phase: 1 },
  { key: 'docs:read', group: '각종서류', label: '각종서류 조회', desc: '자재교체 사진철 · 고장처리 보고서 · 부품 교체 소견서 목록·상세 조회', adminDefault: true, field: true, phase: 3 },
  { key: 'docs:write', group: '각종서류', label: '각종서류 초안·수정', desc: '사진철·보고서·소견서 생성·수정(텍스트만 · 사진은 웹에서 · dry_run 미리보기 · 영구 삭제 없음)', adminDefault: false, field: true, phase: 3 },
  { key: 'delete:permanent', group: '파괴적 작업', label: '영구 삭제 (잠금)', desc: '어떤 키에도 열 수 없음', adminDefault: false, field: false, locked: true, phase: 3 },
];

export const ADMIN_SCOPE_KEYS: string[] = ADMIN_SCOPES.map((s) => s.key);
export const LOCKED_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.locked).map((s) => s.key);
/** 관리자 키 기본 4종(시안 유지) */
export const ADMIN_DEFAULT_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.adminDefault).map((s) => s.key);
/** 현장 키 고정 9종 — 이 목록 밖 Scope 는 현장 키에 저장·발급할 수 없다 */
export const FIELD_SCOPES: string[] = ADMIN_SCOPES.filter((s) => s.field).map((s) => s.key);

/** 공개 도구( /api/ext/v1/* ) + Phase 2 커밋·감사 도구 */
export type ToolDef = {
  name: string;
  method: 'GET' | 'POST' | 'PATCH';
  /** /api/ext/v1 이후 경로 */
  path: string;
  /** 필요 Scope — '' 이면 별도 Scope 없음(유효한 키이면 허용 · previews.commit 은 원래 도구 Scope 를 핸들러가 재확인) */
  scope: string;
  /** DB 쓰기 도구 여부 — 구독/체험 만료(readonly) 시 true 면 403 */
  write: boolean;
  /** 현장 키 허용 여부(본인 팀 범위로 서버 강제) */
  fieldAllowed: boolean;
  description: string;
  phase: 1 | 2 | 3;
  /** body 의 dry_run:true 로 미리보기(api_previews) 지원 */
  dryRun?: boolean;
  /** snapshot_before 로 되돌리기 가능 */
  undoable?: boolean;
};

export const TOOL_SCOPES: Record<string, ToolDef> = {
  // ── Phase 1 ───────────────────────────────────────────────
  'sites.search': {
    name: 'sites.search', method: 'GET', path: '/sites', scope: 'sites:read', write: false, fieldAllowed: true,
    description: '현장 이름·주소로 검색 (현장 키는 본인 팀만 · 현관 비밀번호 access_code 포함)', phase: 1,
  },
  'sites.get': {
    name: 'sites.get', method: 'GET', path: '/sites/{siteId}', scope: 'sites:read', write: false, fieldAllowed: true,
    description: '현장 상세 + 호기 목록 + 최근 고장 10건 (현관 비밀번호 access_code 포함 · password·email 제외)', phase: 1,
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
    name: 'faults.create', method: 'POST', path: '/faults', scope: 'faults:write', write: true, fieldAllowed: true, dryRun: true,
    description: '고장 접수 + 담당 팀 알림 (현장 키는 본인 팀 현장만 · dry_run=true 미리보기)', phase: 1,
  },
  'faults.update_status': {
    name: 'faults.update_status', method: 'PATCH', path: '/faults/{id}', scope: 'faults:write', write: true, fieldAllowed: true, dryRun: true, undoable: true,
    description: '고장 상태 변경: 접수대기→접수/처리중→완료 + 원인·조치·메모 (되돌리기 가능)', phase: 1,
  },
  'inspections.pending_list': {
    name: 'inspections.pending_list', method: 'GET', path: '/inspections/pending', scope: 'inspections:read', write: false, fieldAllowed: true,
    description: '그 달 미완료 점검 목록 (기본값 = KST 이번 달)', phase: 1,
  },
  'inspections.complete': {
    name: 'inspections.complete', method: 'POST', path: '/inspections/complete', scope: 'inspections:write', write: true, fieldAllowed: true, dryRun: true, undoable: true,
    description: '호기 점검 완료 처리 (완료일·비고 · 되돌리기 가능)', phase: 1,
  },
  'materials.request': {
    name: 'materials.request', method: 'POST', path: '/materials', scope: 'materials:write', write: true, fieldAllowed: true, dryRun: true,
    description: '자재 신청 등록 (현장·호기·품목·수량)', phase: 1,
  },
  'summary.morning_briefing': {
    name: 'summary.morning_briefing', method: 'GET', path: '/summary/morning', scope: 'summary:read', write: false, fieldAllowed: false,
    description: '아침 요약 — 오늘 점검·미처리 고장·검사 D-3', phase: 1,
  },

  // ── Phase 2 ───────────────────────────────────────────────
  'sites.update_memo': {
    name: 'sites.update_memo', method: 'PATCH', path: '/sites/{siteId}/memo', scope: 'sites:write', write: true, fieldAllowed: false, dryRun: true, undoable: true,
    description: '현장 메모·특이사항 수정 (관리자 키 전용 · 되돌리기 가능)', phase: 2,
  },
  'exams.list': {
    name: 'exams.list', method: 'GET', path: '/schedules', scope: 'exams:read', write: false, fieldAllowed: false,
    description: '검사일정·일정 목록 (from~to 기간 · schedule_events)', phase: 2,
  },
  'schedules.upsert': {
    name: 'schedules.upsert', method: 'POST', path: '/schedules', scope: 'exams:write', write: true, fieldAllowed: false, dryRun: true, undoable: true,
    description: '검사일정 등록(id 없음) · 변경(id 있음 → 되돌리기 가능)', phase: 2,
  },
  'defects.list': {
    name: 'defects.list', method: 'GET', path: '/defects', scope: 'exams:read', write: false, fieldAllowed: false,
    description: '미대응 검사 지적사항 목록 (호기별 최신 검사 기준)', phase: 2,
  },
  'defects.update_status': {
    name: 'defects.update_status', method: 'PATCH', path: '/defects/{id}', scope: 'defects:write', write: true, fieldAllowed: false, dryRun: true, undoable: true,
    description: '지적사항 항목 조치 체크·상태 변경 (미대응→대응중→완료 · 되돌리기 가능)', phase: 2,
  },
  'quotes.list': {
    name: 'quotes.list', method: 'GET', path: '/quotes', scope: 'quotes:read', write: false, fieldAllowed: false,
    description: '견적 목록·상태 조회 (sites.company_id 경유 격리)', phase: 2,
  },
  'quotes.create_draft': {
    name: 'quotes.create_draft', method: 'POST', path: '/quotes', scope: 'quotes:draft', write: true, fieldAllowed: false, dryRun: true,
    description: '견적 초안 생성 (승인대기 상태 · created_by=키 소유자)', phase: 2,
  },
  'quotes.approve': {
    name: 'quotes.approve', method: 'POST', path: '/quotes/{id}/approve', scope: 'quotes:publish', write: true, fieldAllowed: false, dryRun: true,
    description: '견적 승인 (quotes:publish 를 명시적으로 켠 관리자 키만 · 되돌리기 불가)', phase: 2,
  },
  'materials.list': {
    name: 'materials.list', method: 'GET', path: '/materials', scope: 'materials:read', write: false, fieldAllowed: false,
    description: '자재 신청 내역 조회 (관리자 키 전용)', phase: 2,
  },
  'leave.list': {
    name: 'leave.list', method: 'GET', path: '/leave', scope: 'leave:read', write: false, fieldAllowed: false,
    description: '연차·휴가 신청 내역 조회', phase: 2,
  },
  'leave.request': {
    name: 'leave.request', method: 'POST', path: '/leave', scope: 'leave:write', write: true, fieldAllowed: false, dryRun: true,
    description: '연차·휴가 신청 등록 (status=pending · 대상 기본값 = 키 소유자)', phase: 2,
  },
  'summary.weekly_overview': {
    name: 'summary.weekly_overview', method: 'GET', path: '/summary/weekly', scope: 'summary:read', write: false, fieldAllowed: false,
    description: '주간 운영 요약 — 계약 만료·미결제 견적·미착수 현장·미대응 지적', phase: 2,
  },
  'previews.commit': {
    name: 'previews.commit', method: 'POST', path: '/previews/{id}/commit', scope: '', write: true, fieldAllowed: true,
    description: 'dry_run 미리보기 확정 실행 (1회용 · TTL 10분 · 원래 도구의 Scope·현장 키 허용을 재확인)', phase: 2,
  },
  'audit.list': {
    name: 'audit.list', method: 'GET', path: '/audit', scope: '', write: false, fieldAllowed: false,
    description: '이 키의 감사 이력 (호출·변경·되돌림 · 마스킹)', phase: 2,
  },
  'audit.undo': {
    name: 'audit.undo', method: 'POST', path: '/audit/{logId}/undo', scope: '', write: true, fieldAllowed: false,
    description: '되돌리기 — snapshot_before 복원 (그 뒤 변경이 있으면 409 충돌)', phase: 2,
  },

  // ── Phase 3 (96단계) ────────────────────────────────────
  'docs.list': {
    name: 'docs.list', method: 'GET', path: '/docs', scope: 'docs:read', write: false, fieldAllowed: true,
    description: '각종서류 목록 — 자재교체 사진철·고장처리 보고서·부품 교체 소견서 (type·site_id·q·from·to·limit · 현장 키는 본인 팀 문서만)', phase: 3,
  },
  'docs.get': {
    name: 'docs.get', method: 'GET', path: '/docs/{id}', scope: 'docs:read', write: false, fieldAllowed: true,
    description: '각종서류 상세 — 텍스트(data)와 사진 칸 메타데이터(photos: label·fit·pos·has_photo) · 사진 원본은 비공개 Storage(웹 화면)', phase: 3,
  },
  'docs.create': {
    name: 'docs.create', method: 'POST', path: '/docs', scope: 'docs:write', write: true, fieldAllowed: true, dryRun: true,
    description: '각종서류 생성 — 사진철/보고서/소견서 텍스트 초안 저장 (사진 파일은 API 로 올리지 않음 · dry_run=true 미리보기)', phase: 3,
  },
  'docs.update': {
    name: 'docs.update', method: 'PATCH', path: '/docs/{id}', scope: 'docs:write', write: true, fieldAllowed: true, dryRun: true, undoable: true,
    description: '각종서류 수정 — 텍스트·현장 정보 (dry_run=true 미리보기 · 되돌리기 가능 · 삭제 도구 없음)', phase: 3,
  },
};

export const PHASE1_TOOL_NAMES: string[] = Object.keys(TOOL_SCOPES).filter((n) => TOOL_SCOPES[n].phase === 1);
export const PHASE2_TOOL_NAMES: string[] = Object.keys(TOOL_SCOPES).filter((n) => TOOL_SCOPES[n].phase === 2);
export const ALL_TOOL_NAMES: string[] = Object.keys(TOOL_SCOPES);
/** body dry_run 미리보기를 지원하는 쓰기 도구 */
export const DRY_RUN_TOOL_NAMES: string[] = Object.keys(TOOL_SCOPES).filter((n) => TOOL_SCOPES[n].dryRun === true);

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

/** Scope 요약 문자열 (예: "4/18개 · 현장·호기, 고장, 요약") */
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
