// lib/pushGuard.ts
// ─────────────────────────────────────────────────────────────
// 102단계 P2-3 — 웹푸시 스푸핑·스팸 방지 공용 규칙(순수 함수 · 서버 라우트 2곳이 함께 쓴다)
//  · 모든 푸시 발송 라우트(/api/push/send · /api/fault/notify)가 같은 규칙을 쓴다.
//  · 링크는 같은 오리진 상대경로(/fault · /material · /quote · /my-leave …)만 허용 — 외부 스킴·프로토콜 상대 URL 차단.
//  · 제목·링크 조합으로 "업무 템플릿"을 판별한다.
//      - fault    : 🚨 {siteName} 고장 접수  → /fault        (팀원 누구나 — 고장 접수는 현장 팀원 업무)
//      - material : [자재] 접수·수령·교체완료·반려·수령으로 되돌림 → /material
//                   · 관리자: 전부 / 팀원: 수령·교체완료만 (현장 수령·교체완료 처리는 담당 팀원 업무)
//      - quote    : [견적] 승인됨·반려됨 → /quote            (승인·반려는 관리자 업무 → 관리자만)
//      - leave    : [휴가] 승인됨·거절됨 → /my-leave         (승인·거절은 관리자 업무 → 관리자만)
//      - 그 밖의 임의 제목·본문(공지·전체 발송 포함)은 관리자(role='admin' 또는 super_admin)만.
//  · 실제 UI 호출 흐름(lib/statusPush.ts · app/fault/page.tsx)과 대조해 팀원 흐름은 그대로 통과한다.
// ─────────────────────────────────────────────────────────────

export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 300;
export const PUSH_TAG_MAX = 120;
export const PUSH_URL_MAX = 300;

/** 같은 오리진 상대경로만 허용 — 외부 URL(http(s)://, //host, javascript:, data: …) · 백슬래시 · 공백 차단 */
const INTERNAL_URL_RE = /^\/[A-Za-z0-9/_\-.?=&%#]*$/;

export function isInternalPushUrl(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  // 공백·줄바꿈·제어문자가 섞인 링크는 잘라서 통과시키지 않고 그대로 거부한다
  if (/\s/.test(v)) return false;
  const s = v.trim();
  if (!s || s.length > PUSH_URL_MAX) return false;
  if (!s.startsWith('/') || s.startsWith('//')) return false;
  if (s.includes('\\') || s.includes('://')) return false;
  // '..' 경로 세그먼트로 상위 경로를 오가는 링크 차단(정상 경로에는 쓰이지 않는다)
  if (/(^|\/)\.\.(\/|\?|#|$)/.test(s)) return false;
  return INTERNAL_URL_RE.test(s);
}

/** 제어문자(줄바꿈·탭·NUL 등)를 공백으로 바꿔 푸시 제목/본문 줄바꿈 위조를 막는다 */
export function sanitizePushText(v: unknown): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export type PushCaller = { role?: string | null; isSuperAdmin?: boolean | null };

export function isCompanyAdmin(caller: PushCaller | null | undefined): boolean {
  if (!caller) return false;
  if (caller.isSuperAdmin === true) return true;
  return String(caller.role ?? '').trim().toLowerCase() === 'admin';
}

export type PushTemplate = 'fault' | 'material' | 'quote' | 'leave';

export const MATERIAL_TITLES_ADMIN = [
  '[자재] 접수',
  '[자재] 수령',
  '[자재] 교체완료',
  '[자재] 반려',
  '[자재] 수령으로 되돌림',
] as const;
/** 담당 팀원이 현장에서 직접 처리할 수 있는 단계 (app/material/page.tsx canReceive) */
export const MATERIAL_TITLES_MEMBER = ['[자재] 수령', '[자재] 교체완료'] as const;
export const QUOTE_TITLES = ['[견적] 승인됨', '[견적] 반려됨'] as const;
export const LEAVE_TITLES = ['[휴가] 승인됨', '[휴가] 거절됨'] as const;
export const FAULT_TITLE_PREFIX = '🚨 ';
export const FAULT_TITLE_SUFFIX = ' 고장 접수';

const has = (list: readonly string[], v: string) => list.includes(v);

/** 고장 템플릿 제목인지 — `🚨 {siteName} 고장 접수` (사이트명 1~80자) */
export function isFaultPushTitle(title: string): boolean {
  if (typeof title !== 'string') return false;
  if (title.length > PUSH_TITLE_MAX) return false;
  if (!title.startsWith(FAULT_TITLE_PREFIX) || !title.endsWith(FAULT_TITLE_SUFFIX)) return false;
  const site = title.slice(FAULT_TITLE_PREFIX.length, title.length - FAULT_TITLE_SUFFIX.length).trim();
  return site.length > 0;
}

/** 제목+링크로 업무 템플릿 판별 (임의 문구면 null) */
export function classifyPushTemplate(title: string, url: string): PushTemplate | null {
  if (url === '/fault' && isFaultPushTitle(title)) return 'fault';
  if (url === '/material' && has(MATERIAL_TITLES_ADMIN, title)) return 'material';
  if (url === '/quote' && has(QUOTE_TITLES, title)) return 'quote';
  if (url === '/my-leave' && has(LEAVE_TITLES, title)) return 'leave';
  return null;
}

export type PushSendPolicy = {
  allowed: boolean;
  template: PushTemplate | null;
  reason?: 'template_forbidden';
};

/**
 * /api/push/send 발송 권한 — 실제 UI 호출 흐름을 깨지 않으면서 팀원의 임의 제목·전체 공지 위조를 막는다.
 *  · 관리자(회사 admin · super_admin): 공지 포함 모든 제목 허용(같은 회사 · 내부 링크 · 레이트리밋은 그대로 적용)
 *  · 팀원: 고장 접수 템플릿 · 자재 수령/교체완료 템플릿만 허용
 */
export function authorizePushSend(caller: PushCaller, title: string, url: string): PushSendPolicy {
  const template = classifyPushTemplate(title, url);
  if (isCompanyAdmin(caller)) return { allowed: true, template };
  if (template === 'fault') return { allowed: true, template };
  if (template === 'material' && has(MATERIAL_TITLES_MEMBER, title)) return { allowed: true, template };
  return { allowed: false, template, reason: 'template_forbidden' };
}

export type PushRateLimits = { perMin: number; perDay: number };

/** 사용자당 발송 한도 — 팀원 도배 방지(분 3 · 일 20) / 회사 관리자는 정상 업무 여유(분 20 · 일 200) */
export const PUSH_RATE_MEMBER: PushRateLimits = { perMin: 3, perDay: 20 };
export const PUSH_RATE_ADMIN: PushRateLimits = { perMin: 20, perDay: 200 };

export function pushRateLimitsFor(caller: PushCaller): PushRateLimits {
  return isCompanyAdmin(caller) ? PUSH_RATE_ADMIN : PUSH_RATE_MEMBER;
}
