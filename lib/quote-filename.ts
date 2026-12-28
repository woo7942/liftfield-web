/* 견적서 인쇄/PDF 저장 파일명 — 현장명_호기_견적서이름
 *
 * 견적서 데이터(quotes.items)에는 현장명·제목이 있고, 호기는 별도 컬럼이 없다.
 *  · items.hogi / items.ho / items.hogi_no 가 있으면 그 값을 최우선으로 쓰고,
 *  · 없으면 제목에서 "909동 1호기", "1호기", "920-1" 같은 호기 표기를 찾아 분리하고,
 *  · 제목에 없으면 자재 비고 → 특이사항 순으로 호기 표기가 한 가지로만 나올 때만 쓴다.
 * 값이 없거나 여러 호기가 섞여 하나로 정할 수 없으면 호기는 생략한다.
 */

type AnyQuote = Record<string, any> | null | undefined;

export const QUOTE_FILENAME_MAX = 120;
export const QUOTE_FILENAME_FALLBACK = '견적서';

const FORBIDDEN_CHARS = /[\\/:*?"<>|]/g;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;

/** 파일명 한 조각 정리: 금지 문자·제어문자→_, 연속 공백/언더바 축약, 앞뒤 공백·점·언더바 제거 */
export function sanitizeFileNamePart(value: unknown): string {
  let s = String(value ?? '').normalize('NFC');
  s = s.replace(FORBIDDEN_CHARS, '_');
  s = s.replace(CONTROL_CHARS, ' ');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/_+/g, '_');
  s = s.replace(/\s*_\s*/g, '_');
  s = s.replace(/^[ ._]+|[ ._]+$/g, '');
  return s;
}

export type HogiHit = { token: string; start: number; end: number };

// "909동 1호기" / "1호기" / "101동2호기" | "920-1" / "920-1호기"
const HOGI_RE = /(?:(\d{1,3})\s*동\s*)?(\d{1,3})\s*호기|(\d{2,4})\s*-\s*(\d{1,2})(?:\s*호기)?/g;

/** 문자열 안에서 호기 표기를 모두 찾는다 (앞뒤가 숫자·하이픈에 붙어 있는 오탐은 제외) */
export function findHogiHits(text: string): HogiHit[] {
  const src = String(text || '');
  const hits: HogiHit[] = [];
  HOGI_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HOGI_RE.exec(src))) {
    const start = m.index;
    const end = start + m[0].length;
    const before = start > 0 ? src[start - 1] : '';
    const after = end < src.length ? src[end] : '';
    // "920-1" 형태가 "1920-1" 처럼 더 긴 숫자의 일부로 잡히지 않게
    if (before && /[\d-]/.test(before)) continue;
    if (after && /[\d-]/.test(after)) continue;

    let token = '';
    if (m[1] != null || m[2] != null) {
      token = m[1] ? `${m[1]}동${m[2]}호기` : `${m[2]}호기`;
    } else {
      const dong = m[3];
      const ho = m[4];
      token = m[0].includes('호기') ? `${dong}-${ho}호기` : `${dong}-${ho}`;
    }
    hits.push({ token, start, end });
  }
  return hits;
}

function uniqueTokens(hits: HogiHit[]): string[] {
  return Array.from(new Set(hits.map((h) => h.token)));
}

/** 문자열에서 호기 표기를 제거한 나머지 (호기 토큰이 한 가지만 확인됐을 때만 사용) */
function stripRanges(text: string, hits: HogiHit[]): string {
  let out = '';
  let cursor = 0;
  for (const h of hits) {
    out += text.slice(cursor, h.start) + ' ';
    cursor = h.end;
  }
  out += text.slice(cursor);
  return out;
}

function cleanNameTail(s: string): string {
  return s
    .replace(/\[\s*\]/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-_:,·/]+|[\s\-_:,·/]+$/g, '')
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripClientSuffix(v: unknown): string {
  return String(v || '').replace(/\s*귀중\s*$/, '').trim();
}

/** 견적서 한 건에서 현장명·호기·견적서이름을 뽑아 파일명으로 조합한다 */
export function buildQuoteFileName(quote: AnyQuote): string {
  const items: Record<string, any> = quote?.items || {};
  const rawQuoteTitle = String(quote?.title || '');
  const m = rawQuoteTitle.match(/^\[(.+?)\]\s*(.*)$/);
  const prefixSite = m ? m[1].trim() : '';
  const titleFromQuoteRow = m ? m[2] : rawQuoteTitle;

  const site = String(
    items.site_name || prefixSite || stripClientSuffix(items.client_name) || ''
  ).trim();
  const rawTitle = String(items.title || titleFromQuoteRow || '').trim();

  // 1) 호기: 명시 필드 → 제목 → 자재 비고 → 특이사항 (한 가지로만 정해질 때)
  const explicitHogi = items.hogi ?? items.ho ?? items.hogi_no ?? quote?.hogi ?? quote?.ho;
  let hogi = '';
  let titleForName = rawTitle;

  if (explicitHogi != null && String(explicitHogi).trim()) {
    const h = String(explicitHogi).replace(/\s+/g, '');
    hogi = /^\d+$/.test(h) ? `${h}호기` : h;
  } else {
    const titleHits = findHogiHits(rawTitle);
    const titleTokens = uniqueTokens(titleHits);
    if (titleTokens.length === 1) {
      hogi = titleTokens[0];
      titleForName = stripRanges(rawTitle, titleHits);
    } else if (titleTokens.length === 0) {
      const noteTokens = uniqueTokens(
        (Array.isArray(items.materials) ? items.materials : [])
          .map((mat: any) => findHogiHits(String(mat?.note || '')))
          .flat()
      );
      if (noteTokens.length === 1) {
        hogi = noteTokens[0];
      } else if (noteTokens.length === 0) {
        const remarkTokens = uniqueTokens(findHogiHits(String(items.remarks || '')));
        if (remarkTokens.length === 1) hogi = remarkTokens[0];
      }
    }
  }

  // 2) 견적서이름: 제목에 이미 들어 있는 현장명·호기는 중복으로 넣지 않는다
  let name = titleForName;
  if (site) {
    const siteClean = site.replace(/\s+/g, ' ').trim();
    if (siteClean) {
      name = name.replace(new RegExp(escapeRegExp(siteClean), 'gi'), ' ');
      const compactSite = siteClean.replace(/\s+/g, '');
      if (compactSite && compactSite !== siteClean) {
        name = name.replace(new RegExp(escapeRegExp(compactSite), 'gi'), ' ');
      }
    }
  }
  if (hogi) {
    for (const variant of new Set([hogi, hogi.replace(/\s+/g, '')])) {
      name = name.split(variant).join(' ');
    }
    // "920-1" 로 뽑았는데 제목에는 "920 - 1" 처럼 띄워져 있을 수 있음
    const spacedHogi = hogi.replace(/-/g, '\\s*-\\s*');
    if (spacedHogi !== hogi) name = name.replace(new RegExp(spacedHogi, 'g'), ' ');
  }
  name = cleanNameTail(name);

  const parts = [site, hogi, name].map(sanitizeFileNamePart).filter(Boolean);
  let out = parts.join('_') || QUOTE_FILENAME_FALLBACK;
  if (out.length > QUOTE_FILENAME_MAX) {
    out = out.slice(0, QUOTE_FILENAME_MAX).replace(/[\s_.]+$/g, '') || QUOTE_FILENAME_FALLBACK;
  }
  return out;
}
