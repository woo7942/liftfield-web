// lib/html-entities.ts
// ─────────────────────────────────────────────────────────────
// 화면 표시용 HTML 엔티티 디코딩 헬퍼 (escapeHtml 의 반대 방향)
//  · 공단(승강기 정보)에서 들어온 elevators.dong · installation_place 값이
//    'R&amp;D동' · 'R&amp;D-9' 처럼 엔티티로 이스케이프된 문자열 그대로 저장돼 있고(2027-01-01 확인 · 17대),
//    검사일정 라벨(day_plans.labels)도 그 값을 이어받아 'R&amp;D동 9호기' 가 된다.
//    React 텍스트로 그리면 '&amp;' 가 글자 그대로 보이므로 표시 직전에 기본 엔티티만 되돌린다.
//  · 한 번만 푼다('&amp;lt;' → '&lt;' 에서 멈춤 — 이중 디코딩 금지). 저장 값은 건드리지 않는다(렌더링 전용).
// ─────────────────────────────────────────────────────────────

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** 'R&amp;D동' → 'R&D동' · '&lt;b&gt;' → '<b>' · '&#39;' · '&#x27;' 같은 기본 엔티티만 한 번에 되돌린다. */
export function decodeHtmlEntities(v: unknown): string {
  if (v == null) return '';
  return String(v).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    const hit = NAMED[body.toLowerCase()];
    return hit !== undefined ? hit : m;
  });
}
