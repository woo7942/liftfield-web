// lib/escapeHtml.ts
// ─────────────────────────────────────────────────────────────
// 인쇄 팝업(document.write)·innerHTML 에 동적 값을 넣기 전 공용 HTML escape 헬퍼
//  · & < > " ' 다섯 글자를 엔티티로 바꾼다.
//  · escapeHtmlMultiline 은 escape 후 개행(\n)만 <br/> 로 바꾼다.
//    (escape 전에 <br/> 를 넣으면 함께 escape 되므로 순서 주의 — 항상 escape 먼저)
// ─────────────────────────────────────────────────────────────

export function escapeHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeHtmlMultiline(v: unknown): string {
  return escapeHtml(v).replace(/\r?\n/g, '<br/>');
}
