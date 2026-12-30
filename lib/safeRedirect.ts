// lib/safeRedirect.ts
// ─────────────────────────────────────────────────────────────
// 로그인 후 돌아갈 경로(redirect 파라미터) 검증 헬퍼 — 오픈 리다이렉트 차단
//  · '/' 로 시작하는 내부 경로만 허용한다.
//  · '//'(프로토콜 상대 URL), '\'(브라우저가 '/'로 정규화), '://'(외부 스킴),
//    공백·제어문자, 허용 문자집합 밖의 값은 전부 거부하고 fallback 으로 돌려보낸다.
//  · 한 번 더 디코딩(%2f%2f 등)했을 때 위험한 형태가 드러나는 경우도 거부한다.
// ─────────────────────────────────────────────────────────────

const SAFE_INTERNAL_RE = /^\/[A-Za-z0-9/_\-.?=&%#]*$/;

export function safeRedirectPath(raw: string | null | undefined, fallback: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return fallback;
  if (s.length > 512) return fallback;
  if (!s.startsWith('/') || s.startsWith('//')) return fallback;
  if (s.includes('\\') || s.includes('://')) return fallback;
  // 공백·제어문자 금지
  if (/[\u0000-\u001f\u007f\s]/.test(s)) return fallback;
  if (!SAFE_INTERNAL_RE.test(s)) return fallback;
  // 이중 인코딩(%2f%2f, %5c 등)으로 위험 형태가 숨는 경우 차단
  let decoded = s;
  try {
    decoded = decodeURIComponent(s);
  } catch {
    return fallback;
  }
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return fallback;
  if (decoded.includes('\\') || decoded.includes('://')) return fallback;
  if (/[\u0000-\u001f\u007f\s]/.test(decoded)) return fallback;
  return s;
}
