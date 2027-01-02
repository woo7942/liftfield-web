// lib/expenseOcr.ts
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 — 무료 OCR 자동 스캔 (Tesseract.js · 브라우저 안에서만 동작)
//   · 서버비 0원 · 영수증 사진은 외부로 전송되지 않는다 (엔진·한글 데이터도 우리 도메인 /tesseract 에서만 받는다)
//   · 엔진은 `runReceiptOcr` 가 처음 불릴 때만 `import('tesseract.js')` 로 동적 로드 → /expense 초기 번들 영향 0
//   · `parseReceipt(text)` 는 순수 함수 — OCR 원문(텍스트)에서 초안(날짜·시간·금액·카드번호·가게명·항목 추천)만 뽑는다
//   · 인식 결과는 어디까지나 '초안' — 사용자가 확인·수정하는 것을 전제로 한다 (실패해도 제출을 막지 않음)
//   · 메모(memo)는 절대 자동으로 채우지 않는다 (항상 null) — 메모는 사용자가 필요할 때 직접 쓴다
// ─────────────────────────────────────────────────────────────
import {
  EXPENSE_MAX_AMOUNT, EXPENSE_MEMO_MAX, claimDateRange, kstDateStr, pad2,
} from './expense';
import type { ExpenseCategory } from './expense';

/** 우리 도메인에 함께 배포하는 Tesseract 자산 (public/tesseract/*) — 외부 CDN 을 부르지 않는다 */
export const OCR_ASSET_BASE = '/tesseract';
export const OCR_WORKER_PATH = `${OCR_ASSET_BASE}/worker.min.js`;
export const OCR_CORE_PATH = `${OCR_ASSET_BASE}/core`;
export const OCR_LANG_PATH = `${OCR_ASSET_BASE}/lang`;
export const OCR_LANG = 'kor';
/** 휴대폰 원본 사진(4000px+)은 오래 걸려서 긴 변을 이 크기로 줄여서 읽는다 */
export const OCR_MAX_IMAGE_SIDE = 2000;

export interface ReceiptDraft {
  /** 'YYYY-MM-DD' — 허용 범위(지난달 1일~오늘) 안에서 고른 날짜, 못 찾으면 null */
  date: string | null;
  /** 결제 시각 'HH:MM' (24시간제) — 못 찾으면 null */
  time: string | null;
  /** 총 금액(원) — 1 ~ 500만원, 못 찾으면 null */
  amount: number | null;
  /** 카드번호 (가린 형태 '5585-26**-****-9839' · '****-9839') — 못 찾으면 null */
  cardNumber: string | null;
  /** 깔끔한 가게명 (라벨 또는 상단 상호 줄) — 확실치 않으면 null */
  shop: string | null;
  /** 메모 — 절대 자동으로 채우지 않는다 (항상 null) */
  memo: string | null;
  /** 항목 자동 추천 — 확실한 단서가 없으면 null(항목은 그대로 두라) */
  category: ExpenseCategory | null;
}

export function emptyDraft(): ReceiptDraft {
  return { date: null, time: null, amount: null, cardNumber: null, shop: null, memo: null, category: null };
}

export function hasDraftValue(d: ReceiptDraft | null | undefined): boolean {
  return !!d && !!(d.date || d.time || d.amount || d.cardNumber || d.shop || d.category);
}

// ─── 텍스트 정리 ─────────────────────────────────────────────

/** 전각 문자(０-９·：·，·／ 등)와 자주 섞이는 대시·공백을 반각으로 */
export function halfWidthText(s: string): string {
  return String(s || '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\uFFE6/g, '₩')
    .replace(/[\u2212\u2013\u2014\u2015]/g, '-')
    .replace(/\u3000/g, ' ');
}

/** OCR 이 숫자 사이의 O·o·○ 를 0 으로 잘못 읽은 것 보정 ('3,OOO' → '3,000') */
function fixDigitLetters(s: string): string {
  let out = s;
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(/([\d,])[Oo○]/g, (_m, a: string) => a + '0');
    if (next === out) break;
    out = next;
  }
  return out;
}

/** OCR 원문 → 정리된 줄 목록 (빈 줄 제거 · 공백 정리 · 전각/숫자 보정) */
export function normalizeOcrLines(raw: string | null | undefined): string[] {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .split('\n')
    .map((line) => fixDigitLetters(halfWidthText(line)).replace(/\t/g, ' ').replace(/ {2,}/g, ' ').trim())
    .filter(Boolean);
}

// ─── 날짜 ────────────────────────────────────────────────────

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function validYmd(y: number, m: number, d: number): boolean {
  return y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function fmtDate(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** 실제 사용일을 가리키는 강한 라벨 */
const DATE_LABEL_STRONG_RE = /(거래|결제|승인|매출|구매|사용|이용|일시|일자|날짜|입차|출차)/;
/** 발행일처럼 실제 사용일과 다를 수 있는 약한 라벨 */
const DATE_LABEL_WEAK_RE = /(발행|방문|date)/i;

interface RawDateCand { y: number; m: number; d: number; idx: number; labelScore: number }

/** OCR 원문에서 날짜 후보를 모두 모은다 (다양한 표기 · 2자리 연도 · 8자리 숫자) */
function collectDateCands(lines: string[]): RawDateCand[] {
  const out: RawDateCand[] = [];
  const reA = /(^|[^\d])((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?(?!\d)/g;
  const reB = /(^|[^\d])(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})(?!\d)/g;
  const reC = /(^|[^\d])((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/g;
  let offset = 0;
  for (const line of lines) {
    const labelScore = DATE_LABEL_STRONG_RE.test(line) ? 3 : (DATE_LABEL_WEAK_RE.test(line) ? 1 : 0);
    const push = (m: RegExpExecArray, y: number, mo: number, d: number) => {
      out.push({ y, m: mo, d, idx: offset + m.index + (m[1] ? m[1].length : 0), labelScore });
    };
    let m: RegExpExecArray | null;
    reA.lastIndex = 0;
    while ((m = reA.exec(line))) push(m, Number(m[2]), Number(m[3]), Number(m[4]));
    reB.lastIndex = 0;
    while ((m = reB.exec(line))) {
      const yy = Number(m[2]);
      push(m, yy <= 60 ? 2000 + yy : 1900 + yy, Number(m[3]), Number(m[4]));
    }
    reC.lastIndex = 0;
    while ((m = reC.exec(line))) push(m, Number(m[2]), Number(m[3]), Number(m[4]));
    offset += line.length + 1;
  }
  return out;
}

/**
 * 날짜 하나를 허용 범위 안으로 '보정'해 본다.
 *   ① 표기 그대로가 허용 범위면 그대로
 *   ② 월·일이 바뀌어 들어온 경우 자리 맞바꿈
 *   ③ 연도를 잘못 읽은 경우 — 같은 월·일이 허용 범위에 들어오는 연도가 있으면 그 해로
 * 허용 범위 밖으로는 절대 밀어 넣지 않는다(오래된 영수증을 오늘로 끌어오지 않음).
 */
export function resolveDateInRange(y: number, m: number, d: number, range: { min: string; max: string }): string | null {
  const inRange = (s: string) => s >= range.min && s <= range.max;
  if (validYmd(y, m, d)) {
    const s = fmtDate(y, m, d);
    if (inRange(s)) return s;
  }
  if (validYmd(y, d, m)) {
    const s = fmtDate(y, d, m);
    if (inRange(s)) return s;
  }
  const y0 = Number(range.min.slice(0, 4));
  const y1 = Number(range.max.slice(0, 4));
  for (let yy = y0; yy <= y1; yy += 1) {
    if (validYmd(yy, m, d)) {
      const s = fmtDate(yy, m, d);
      if (inRange(s)) return s;
    }
    if (validYmd(yy, d, m)) {
      const s = fmtDate(yy, d, m);
      if (inRange(s)) return s;
    }
  }
  return null;
}

/** 결제 날짜 — 라벨이 붙은 줄 · 표기 그대로 허용 범위인 후보를 우선 */
function extractDate(lines: string[], today: string): string | null {
  const range = claimDateRange(today);
  const cands = collectDateCands(lines);
  const scored: { out: string; score: number; idx: number }[] = [];
  for (const c of cands) {
    const out = resolveDateInRange(c.y, c.m, c.d, range);
    if (!out) continue;
    const raw = validYmd(c.y, c.m, c.d) ? fmtDate(c.y, c.m, c.d) : '';
    const direct = !!raw && raw === out;
    scored.push({ out, score: (direct ? 4 : 0) + c.labelScore, idx: c.idx });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  return scored[0].out;
}

// ─── 시간 (결제 시각) ─────────────────────────────────────────

/** 시간 후보로 보면 안 되는 줄 (주차 경과 시간·영업시간·번호 줄 등) */
const TIME_EXCLUDE_LINE_RE = /(주차\s*시간|주차\s*요금|이용\s*시간|체류|경과|소요\s*시간|운행\s*시간|통화\s*시간|영업\s*시간|영업|오픈|마감|휴무|브레이크\s*타임|유효\s*기간|예약\s*시간|전화|TEL|FAX|사업자|승인\s*No|승인\s*번호|가맹점\s*No|카드\s*번호)/i;
/** 결제(거래) 시각 라벨 — 이런 줄의 시간을 우선한다 */
const TIME_LABEL_RE = /(거래\s*일?시|결제\s*일?시|매출\s*일?시|승인\s*일?시|구매\s*일?시|사용\s*일?시|이용\s*일?시|일시|등록|계산\s*시각|시간)/;
/** 같은 줄에 날짜가 함께 있으면 결제 일시일 가능성이 높다 */
const TIME_DATE_RE = /(?:19|20)\d{2}\s*[.\-/년]|\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*일?/;

interface TimeCand { h: number; m: number; score: number; idx: number }

function pushTimeCand(out: TimeCand[], h: number, m: number, meridiem: string | null, score: number, idx: number): void {
  let hh = h;
  if (meridiem) {
    const pm = /^(오후|PM)$/i.test(meridiem);
    if (hh < 1 || hh > 12) return;
    if (pm) hh = hh === 12 ? 12 : hh + 12;
    else hh = hh === 12 ? 0 : hh;
  }
  if (hh < 0 || hh > 23 || m < 0 || m > 59) return;
  out.push({ h: hh, m, score, idx });
}

function collectTimeCands(lines: string[]): TimeCand[] {
  const out: TimeCand[] = [];
  let offset = 0;
  for (const line of lines) {
    if (!TIME_EXCLUDE_LINE_RE.test(line)) {
      const base = (TIME_LABEL_RE.test(line) ? 3 : 0) + (TIME_DATE_RE.test(line) ? 2 : 0);
      let m: RegExpExecArray | null;
      // ① '13:33' · '13:33:12' · '오후 1:33' · '오전 9:05' · 'PM 1:33' (: 대신 ; 로 읽힌 것도)
      const reFront = /(?:^|[^\d:])(오전|오후|AM|PM)?\s*(\d{1,2})\s*[:;]\s*(\d{2})(?:\s*[:;]\s*\d{2})?(?!\d)/gi;
      while ((m = reFront.exec(line))) {
        pushTimeCand(out, Number(m[2]), Number(m[3]), m[1] || null, base, offset + m.index);
      }
      // ② '1:33 PM' — 오전/오후가 뒤에 오는 표기
      const reBack = /(?:^|[^\d:])(\d{1,2})\s*[:;]\s*(\d{2})(?:\s*[:;]\s*\d{2})?\s*(AM|PM)(?![A-Za-z])/gi;
      while ((m = reBack.exec(line))) {
        pushTimeCand(out, Number(m[1]), Number(m[2]), m[3], base + 1, offset + m.index);
      }
      // ③ '13시 33분'
      const reKo = /(?:^|[^\d:])(\d{1,2})\s*시\s*(\d{1,2})\s*분/g;
      while ((m = reKo.exec(line))) {
        pushTimeCand(out, Number(m[1]), Number(m[2]), null, base - 1, offset + m.index);
      }
      // ④ OCR 이 ':' 을 '1' 로 읽은 시각 ('13:33' → '13133') — 날짜가 있는 줄의 5자리 토큰만
      if (TIME_DATE_RE.test(line) && !/(승인|번호|사업자)/.test(line)) {
        const reColonOne = /(?:^|\s)([01]\d|2[0-3])1([0-5]\d)(?=\s|$)/g;
        while ((m = reColonOne.exec(line))) {
          pushTimeCand(out, Number(m[1]), Number(m[2]), null, base - 2, offset + m.index);
        }
      }
    }
    offset += line.length + 1;
  }
  return out;
}

/** 결제 시각 'HH:MM' — 라벨·날짜가 붙은 줄을 우선, 없으면 첫 시각. 주차시간·전화·승인번호 등은 제외 */
export function extractTime(lines: string[]): string | null {
  if (!lines.length) return null;
  const cands = collectTimeCands(lines);
  if (!cands.length) return null;
  cands.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  const best = cands[0];
  return `${pad2(best.h)}:${pad2(best.m)}`;
}

// ─── 카드번호 ────────────────────────────────────────────────

const CARD_LABEL_RE = /(?:카드\s*(?:번호|넘버|No\.?)|CARD\s*(?:NO\.?|NUMBER))\s*[:：]?\s*(.*)$/i;

/** OCR 이 마스킹 글자(＊·#·%·×)를 섞어 읽은 것을 '*' 로 · 대시 종류 통일 */
function normalizeCardMask(s: string): string {
  return String(s || '')
    .replace(/[＃#%％※×✕✖xX＊*]/g, '*')
    .replace(/[‐‑‒–—―]/g, '-');
}

/** 구분자를 뺀 숫자·* 덩어리(15~17자)를 표준 가린 카드 형태로 — OCR 이 마스크를 하나 더 읽은 경우도 ('26***') 보정 */
function canonicalMaskedCard(seq: string): string | null {
  if (seq.length < 15 || seq.length > 17) return null;
  if (!seq.includes('*')) return null;
  const last = seq.slice(-4);
  if (!/^\d{4}$/.test(last)) return null;
  const g1 = seq.slice(0, 4);
  const g2 = seq.slice(4, 6);
  if (!/^[0-9*]{4}$/.test(g1) || !/^[0-9*]{2}$/.test(g2)) return null;
  return `${g1}-${g2}**-****-${last}`;
}

/** 한 줄에서 카드번호를 뽑는다 — 4-4-4-4(마스킹 포함) 우선, 다음 '****-1234' */
function cardFromToken(raw: string, allowPlain: boolean): string | null {
  const s = normalizeCardMask(raw);
  const re4 = /(?:^|[^0-9*])([0-9*]{4})[\s-]?([0-9*]{4})[\s-]?([0-9*]{4})[\s-]?([0-9*]{4})(?![0-9*])/g;
  let m: RegExpExecArray | null;
  while ((m = re4.exec(s))) {
    const g = [m[1], m[2], m[3], m[4]];
    const masked = g.some((x) => x.includes('*'));
    if (!masked && !allowPlain) continue;
    if (g.join('').replace(/\*/g, '').length < 4) continue;
    if (masked) {
      // 영수증에 이미 가려진 카드 — 보이는 숫자 그대로 (앞 6자리 · 끝 4자리)
      return g.join('-');
    }
    // 가려지지 않은 카드가 찍힌 영수증 — 앞 12자리는 가리고 끝 4자리만 남긴다
    return `****-****-****-${g[3]}`;
  }
  // OCR 이 마스크를 하나 더 읽어 길이가 어긋난 가린 카드 ('9585-26***-****-9839' → '9585-26**-****-9839')
  const reRun = /(?:^|[^0-9*])([0-9*][0-9*\- ]{12,26}[0-9*])(?![0-9*])/g;
  while ((m = reRun.exec(s))) {
    const c = canonicalMaskedCard(m[1].replace(/[\s-]/g, ''));
    if (c) return c;
  }
  // '****-1234' · '****1234' 처럼 끝 4자리만 보이는 형태
  const re2 = /(?:^|[^0-9*])(\*{2,4})[\s-]?(\d{4})(?![0-9*])/g;
  while ((m = re2.exec(s))) {
    return `****-${m[2]}`;
  }
  return null;
}

/** 카드번호 — '카드번호' 라벨 줄을 우선, 없으면 마스킹된 카드번호가 보이는 줄에서만 (가린 형태로) */
export function extractCardNumber(lines: string[]): string | null {
  if (!lines.length) return null;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(CARD_LABEL_RE);
    if (!m) continue;
    const vals = [String(m[1] || '').trim()];
    if (i + 1 < lines.length) vals.push(lines[i + 1]);
    for (const v of vals) {
      const c = cardFromToken(v, true);
      if (c) return c;
    }
  }
  for (const line of lines) {
    const c = cardFromToken(line, false);
    if (c) return c;
  }
  return null;
}

// ─── 금액 ────────────────────────────────────────────────────

/** 금액으로 보면 안 되는 줄 (사업자번호·전화·승인번호·차량·시간 등) */
const AMT_EXCLUDE_LINE_RE = /(사업자|승인\s*번호|전화|TEL|FAX|카드\s*번호|계좌|주차\s*시간|차량|포스|POS|가맹\s*번호|단말|유효\s*기간|비밀\s*번호|잔여|적립|포인트|거래\s*일시|승인\s*일시|발행\s*일시|주유\s*량|유량|시간)/i;
/** 합계가 아닌 줄 (공급가액·부가세·할인·소계·단가 …) */
const NOT_TOTAL_RE = /(공급\s*가\s*액|공급가|부가\s*세|세액|과세|면세|할인|거스름|잔액|소\s*계|단가|수량|봉사료|적립|포인트|선결제|예치|위약|vat|tax)/i;

const TOTAL_RULES: { re: RegExp; rank: number }[] = [
  { re: /(결제\s*금\s*액|승인\s*금\s*액|청구\s*금\s*액|받을\s*금\s*액|납부\s*(?:할\s*)?금\s*액|영수\s*금\s*액|정산\s*금\s*액|총\s*결제|결제\s*대상\s*금액|판매\s*금액|매출\s*금액)/, rank: 50 },
  { re: /(합계\s*금\s*액|총\s*합\s*계|합\s*계\s*금\s*액|합\s*계|총\s*액|총액|합\s*산)/, rank: 40 },
  { re: /(카드\s*결제|신용\s*카드|체크\s*카드|직불\s*카드|카드|현금\s*결제|현금|일시불|할부|승인|결제)/, rank: 20 },
];

interface AmtTok { value: number; hasWon: boolean }

/** 한 줄에서 금액 토큰을 뽑는다 — 날짜·시각·전화·사업자번호·카드번호 덩어리는 먼저 지운다 */
function scanAmounts(line: string): AmtTok[] {
  const masked = line
    .replace(/\d{4}\s*[.\-/]\s*\d{1,2}\s*[.\-/]\s*\d{1,2}(?!\d)/g, ' ')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ')
    .replace(/0\d{1,2}[-)\s]?\d{3,4}-\d{4}(?!\d)/g, ' ')
    .replace(/\d{3}-\d{2}-\d{5}(?!\d)/g, ' ')
    .replace(/\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}(?!\d)/g, ' ')
    .replace(/\d{4}[-\s]?\*{2,4}[-\s]?\*{2,4}[-\s]?\d{4}/g, ' ')
    .replace(/\d{4}[-\s]?[0-9*]{2,4}[-\s]?[0-9*]{4}[-\s]?[0-9*]{4}(?![0-9*])/g, ' ')
    .replace(/\d{2}[-\s]?\*{4,6}[-\s]?\d{2,4}/g, ' ')
    // OCR 이 '60 ,000' · '1, 755' 처럼 쉼표 주변에 공백을 넣은 것 보정
    .replace(/(\d)\s+([,.])\s*(\d{3})(?!\d)/g, '$1$2$3');
  const out: AmtTok[] = [];
  const re = /(₩\s*)?(\d{1,3}(?:[.,·]\d{3})+|\d{2,7})(\s*원)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const raw = m[2];
    const start = m.index;
    const end = re.lastIndex;
    const prevCh = start > 0 ? masked[start - 1] : '';
    const prevTrim = masked.slice(0, start).trimEnd().slice(-1);
    const nextStr = masked.slice(end);
    const nextTrim = nextStr.trimStart();
    const nextCh = nextTrim[0] || '';
    const nextRaw = masked[end] || '';
    // 앞이 숫자·하이픈이면 다른 숫자 덩어리의 일부
    if (prevCh === '-' || prevCh === ':' || /\d/.test(prevCh)) continue;
    // 소수점 ('40.0') 이나 단위가 붙은 수량 ('40 L', '200ml', '5개', '30%', '45분') 은 금액이 아니다
    if (nextRaw === '.' && /\d/.test(nextTrim.charAt(1))) continue;
    if (nextRaw === ',' && /\d/.test(nextTrim.charAt(1)) && raw.indexOf(',') < 0) continue;
    const hasWon = !!(m[1] || m[3]) || prevTrim === '₩' || nextCh === '원';
    if (!hasWon) {
      if (/^[LlmM%개시분초층호대명매점박]/.test(nextCh)) continue;
      if (nextRaw === '.' || nextRaw === ',') continue;
    }
    const value = Number(raw.replace(/[.,·]/g, ''));
    if (!Number.isFinite(value) || value < 10 || value > EXPENSE_MAX_AMOUNT) continue;
    out.push({ value, hasWon });
  }
  return out;
}

/** 총 금액 — 합계/결제금액/승인금액/청구금액 주변의 가장 큰 금액을 우선, 없으면 가장 큰 '원' 금액 */
export function extractAmount(lines: string[]): number | null {
  const kw: { value: number; score: number; order: number }[] = [];
  const generic: { value: number; hasWon: boolean; order: number }[] = [];
  let order = 0;
  for (const line of lines) {
    if (!line || AMT_EXCLUDE_LINE_RE.test(line)) continue;
    const toks = scanAmounts(line);
    if (!toks.length) continue;
    let rank = 0;
    for (const r of TOTAL_RULES) {
      if (r.re.test(line)) { rank = r.rank; break; }
    }
    if (rank > 0 && rank < 40 && NOT_TOTAL_RE.test(line)) rank = 0;
    if (rank >= 40) {
      const best = toks.reduce((a, b) => (b.value > a.value ? b : a));
      kw.push({ value: best.value, score: rank * 1000 + (best.hasWon ? 200 : 0), order: order++ });
    }
    if (!NOT_TOTAL_RE.test(line)) {
      for (const t of toks) {
        if (t.value >= 100) generic.push({ value: t.value, hasWon: t.hasWon, order: order++ });
      }
    }
  }
  if (kw.length) {
    kw.sort((a, b) => (b.score - a.score) || (b.value - a.value) || (a.order - b.order));
    return kw[0].value;
  }
  const won = generic.filter((g) => g.hasWon);
  const pool = won.length ? won : generic;
  if (!pool.length) return null;
  return pool.reduce((a, b) => (b.value > a.value ? b : a)).value;
}

// ─── 가게명 ──────────────────────────────────────────────────

/** 가게명 라벨 — '가맹점명·상호명·업체명·매장명·점포명' 만 ('가맹점No'·'승인No'·'사업자NO' 같은 번호 줄은 걸리지 않는다) */
const SHOP_LABEL_RE = /(?:가맹점\s*명|가맹점\s*이름|상호\s*명|업체\s*명|업체\s*이름|매장\s*명|매장\s*이름|점포\s*명|가게\s*이름|가게\s*명|판매자\s*명?|상점\s*명|상호|가맹점)\s*[:：]?\s*(.*)$/;
/** 라벨처럼 보여도 번호·전화·승인 줄이면 가게명 라벨로 보지 않는다 */
const SHOP_LABEL_SKIP_RE = /(가맹점\s*(?:No\.?|번호|넘버)|승인\s*(?:No\.?|번호)|사업자\s*(?:No\.?|번호|등록)|카드\s*(?:No\.?|번호))/i;
const SHOP_GENERIC_RE = /(영수증|매출\s*전표|매출전표|세금\s*계산서|계산서|고객\s*용|구매\s*전표|가맹점|사업자|대표\s*자?|주소|전화|TEL|FAX|승인|카드|현금|합계|금액|부가세|공급\s*가|매출|포스|POS|NO\b|번호|일시|일자|날짜|시간|감사|교환|환불|www\.|https?:|@|\.com|\.co\.kr|약관|캐셔|계산원|영수|전표|쿠폰|할인|등록|발행|거래|상품\s*명|단가|수량|유종|주유기|알림|카운터|바코드|일련\s*번호|고유\s*번호|매입사|발급사|할부)/i;
/** 주소 줄 (읍·면·동·리 + 번지, 도로명 + 번호) */
const SHOP_ADDRESS_RE = /[가-힣]{2,}(?:읍|면|동|리)\s*\d|(?:로|길)\s*\d+(?:-\d+)?(?:\s|$)/;
const SHOP_PHONE_RE = /\d{2,3}\s*[-)]?\s*\d{3,4}\s*-\s*\d{4}/;
const SHOP_BIZNO_RE = /\d{3}\s*-\s*\d{2}\s*-\s*\d{5}/;
const SHOP_AMOUNT_RE = /\d{1,3}(?:,\d{3})+|\d+\s*원/;
/** 상호로 쓸 수 있는 글자만 — OCR 깨진 기호(| = > + [ ] 등)가 섞이면 버린다 */
const SHOP_CHAR_RE = /^[가-힣a-zA-Z0-9()&.,\-·\s]+$/;

function cleanShop(raw: string): string | null {
  const s0 = String(raw || '')
    .replace(/\s*(TEL|전화|☎|사업자)\b.*$/i, '')
    .replace(/\s*\(\s*[가-힣]{2,4}\s*\)\s*$/, '') // 오른쪽 대표자명 '(박정석)' 제거
    .replace(/^[\s\-*•·=:>~_|]+/, '')
    .replace(/[\s\-*•·=:>~_|]+$/, '')
    .replace(/\s*\d{2,3}-\d{3,4}(?:-\d{4})?\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const s = s0.length > EXPENSE_MEMO_MAX ? s0.slice(0, EXPENSE_MEMO_MAX).trim() : s0;
  if (s.replace(/[^가-힣a-zA-Z]/g, '').length < 2) return null;
  if (!SHOP_CHAR_RE.test(s)) return null;
  // OCR 이 괄호를 반쪽만 읽은 깨진 상호('성동1(주유소')는 버린다
  if ((s.match(/\(/g) || []).length !== (s.match(/\)/g) || []).length) return null;
  return s;
}

/** 상단 줄 폴백 — 깔끔한 상호 형태만 채택 (주소·전화·금액·영수증 문구·깨진 글자는 버린다) */
function isShopLine(line: string): boolean {
  const compact = line.replace(/\s+/g, '');
  if (SHOP_GENERIC_RE.test(line) || SHOP_GENERIC_RE.test(compact)) return false;
  if (/^[\d\s.,:()\-[\]]+$/.test(line)) return false;
  if (/[:：]/.test(line)) return false;
  if (SHOP_PHONE_RE.test(line) || SHOP_BIZNO_RE.test(line) || SHOP_AMOUNT_RE.test(line)) return false;
  if (SHOP_ADDRESS_RE.test(line)) return false;
  if (!SHOP_CHAR_RE.test(line)) return false;
  const letters = (line.match(/[가-힣a-zA-Z]/g) || []).length;
  const digits = (line.match(/\d/g) || []).length;
  if (letters < 2 || digits > letters) return false;
  if (line.length > EXPENSE_MEMO_MAX) return false;
  return true;
}

/** 가게명 — '가맹점명·상호명' 라벨 값 우선, 없으면 상단의 깔끔한 상호 줄. 확실치 않으면 null */
export function extractShop(lines: string[]): string | null {
  if (!lines.length) return null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (SHOP_LABEL_SKIP_RE.test(line)) continue;
    const m = line.match(SHOP_LABEL_RE);
    if (!m) continue;
    let val = String(m[1] || '').trim();
    if (!val && i + 1 < lines.length) val = lines[i + 1];
    if (val) {
      const c = cleanShop(val);
      if (c) return c;
    }
  }
  const topN = Math.min(lines.length, 8);
  for (let i = 0; i < topN; i += 1) {
    // 오른쪽 대표자명 '(박정석)' · 꼬리 TEL 먼저 떼어 보고 깔끔한 상호인지 판단
    const pre = lines[i]
      .replace(/\s*(TEL|전화|☎)\b.*$/i, '')
      .replace(/\s*\(\s*[가-힣]{2,4}\s*\)\s*$/, '')
      .trim();
    if (!pre || !isShopLine(pre)) continue;
    const c = cleanShop(pre);
    if (c) return c;
  }
  return null;
}

// ─── 항목 자동 추천 ──────────────────────────────────────────

/** 편의점 브랜드 — 'GS25' 가 주유(GS) 로 오인되지 않게 먼저 식대로 처리한다 */
const CONV_BRAND_RE = /(?:GS\s*25|지에스\s*25|씨유|세븐\s*일레븐|7\s*-\s*ELEVEN|이마트\s*24|미니\s*스톱|(?:^|[^A-Za-z])CU(?![A-Za-z]))/gi;
const PARKING_RE = /(주차장|주차비|주차요금|주차\s*료|공영\s*주차|주차\s*타워|정기\s*주차|월\s*주차|파킹|PARKING|주차)/gi;
const FUEL_RE = /(주유소|주유비|주유|휘발유|경유|등유|LPG|충전소|SK\s*칼텍스|GS\s*칼텍스|현대\s*오일|오일\s*뱅크|에쓰\s*오일|S\s*-?\s*OIL|알뜰\s*주유|셀프\s*주유|석유|유종)/gi;
const FUEL_LAT_RE = /(?:^|[^A-Za-z0-9])(?:SK|GS)(?![A-Za-z0-9])/g;
const SUPPLY_RE = /(다이소|철물|볼트|너트|부품|공구|소모품|자재|전선|케이블|테이프|배터리|건전지|조명|전구|실리콘|접착제|윤활|공업사|하드웨어|전기\s*재료|용접|절삭|타카|호이스트|베어링|앙카|픽스)/gi;
const MEAL_RE = /(식당|카페|김밥|국밥|편의점|스타벅스|커피|분식|식사|식대|한식|중식|일식|치킨|피자|제과|베이커리|빵집|떡볶이|푸드|레스토랑|호프|주점|정육|반찬|도시락|버거|맥도날드|롯데리아|백반|국수|냉면|돈까스|초밥|스시|샌드위치|토스트|아메리카노|라떼|음료|마트|슈퍼)/gi;

function countMatches(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

/** 영수증 글자 전체에서 항목을 추천 — 단서가 없으면 null(항목은 그대로 둔다) */
export function detectCategory(text: string): ExpenseCategory | null {
  const t = String(text || '');
  if (!t.trim()) return null;
  const conv = countMatches(t, CONV_BRAND_RE);
  const masked = t.replace(CONV_BRAND_RE, ' ');
  const scores: Record<ExpenseCategory, number> = {
    parking: countMatches(t, PARKING_RE) * 2,
    fuel: countMatches(masked, FUEL_RE) * 2 + countMatches(masked, FUEL_LAT_RE) * 2,
    supply: countMatches(t, SUPPLY_RE) * 2,
    meal: conv * 3 + countMatches(masked, MEAL_RE),
    etc: 0,
  };
  const order: ExpenseCategory[] = ['parking', 'fuel', 'supply', 'meal'];
  let best: ExpenseCategory | null = null;
  let bestScore = 0;
  for (const k of order) {
    if (scores[k] > bestScore) { best = k; bestScore = scores[k]; }
  }
  return best;
}

// ─── OCR 원문 → 초안 ─────────────────────────────────────────

/** OCR 원문에서 경비 초안(날짜·시간·금액·카드번호·가게명·항목 추천)을 뽑는다 — 순수 함수 · 메모는 항상 null */
export function parseReceipt(rawText: string | null | undefined, opts?: { today?: string }): ReceiptDraft {
  const today = opts?.today || kstDateStr(new Date());
  const lines = normalizeOcrLines(rawText || '');
  if (!lines.length) return emptyDraft();
  return {
    date: extractDate(lines, today),
    time: extractTime(lines),
    amount: extractAmount(lines),
    cardNumber: extractCardNumber(lines),
    shop: extractShop(lines),
    memo: null, // 메모 칸은 절대 자동으로 채우지 않는다 (사용자가 필요할 때 직접)
    category: detectCategory(lines.join('\n')),
  };
}

// ─── 브라우저 OCR 엔진 (Tesseract.js · 동적 import) ──────────

export interface OcrProgressInfo { status: string; progress: number }
export interface ReceiptOcrResult { text: string; confidence: number }

let _ocrWorker: any = null;
let _ocrWorkerPromise: Promise<any> | null = null;
let _ocrLogger: ((info: OcrProgressInfo) => void) | null = null;
let _ocrGen = 0;

/** Tesseract 진행 상태(영문) → 화면에 보여 줄 짧은 한국어 */
export function ocrStageLabel(status: string | null | undefined): string {
  const s = String(status || '').toLowerCase();
  if (s.includes('core')) return '인식 엔진 불러오는 중';
  if (s.includes('language') || s.includes('traineddata')) return '한글 인식 데이터 불러오는 중';
  if (s.includes('initializ')) return '인식 준비 중';
  if (s.includes('recogniz')) return '글자 읽는 중';
  return '영수증 준비 중';
}

async function getOcrWorker(): Promise<any> {
  if (_ocrWorker) return _ocrWorker;
  if (!_ocrWorkerPromise) {
    const gen = _ocrGen;
    _ocrWorkerPromise = (async () => {
      const mod: any = await import('tesseract.js');
      const T: any = mod && typeof mod.createWorker === 'function' ? mod : (mod && mod.default ? mod.default : mod);
      const w = await T.createWorker(OCR_LANG, 1, {
        workerPath: OCR_WORKER_PATH,
        corePath: OCR_CORE_PATH,
        langPath: OCR_LANG_PATH,
        workerBlobURL: true,
        gzip: true,
        logger: (m: any) => {
          try {
            if (_ocrLogger) _ocrLogger({ status: String(m?.status || ''), progress: Number(m?.progress) || 0 });
          } catch { /* noop */ }
        },
        errorHandler: (e: any) => { console.warn('[expenseOcr] worker', e); },
      });
      try { await w.setParameters({ preserve_interword_spaces: '1' }); } catch { /* noop */ }
      if (gen !== _ocrGen) {
        try { await w.terminate(); } catch { /* noop */ }
        throw new Error('cancelled');
      }
      _ocrWorker = w;
      return w;
    })().catch((e) => {
      _ocrWorkerPromise = null;
      _ocrWorker = null;
      throw e;
    });
  }
  return _ocrWorkerPromise;
}

/** 사진을 읽기 좋게 줄여 캔버스로 (긴 변 2000px 초과 시 축소 · 배경 흰색) */
async function prepareOcrImage(file: Blob): Promise<HTMLCanvasElement | Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  const bmp = await createImageBitmap(file);
  try {
    const w = bmp.width;
    const h = bmp.height;
    if (!w || !h) return file;
    const maxSide = Math.max(w, h);
    const scale = maxSide > OCR_MAX_IMAGE_SIDE ? OCR_MAX_IMAGE_SIDE / maxSide : 1;
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(bmp, 0, 0, cw, ch);
    return canvas;
  } finally {
    try { if (typeof (bmp as any).close === 'function') (bmp as any).close(); } catch { /* noop */ }
  }
}

/**
 * 영수증 사진을 브라우저 안에서 읽는다 (서버 전송 0).
 * 처음 호출될 때만 tesseract.js 청크와 /tesseract 자산을 내려받는다.
 */
export async function runReceiptOcr(
  image: Blob | File | string | HTMLCanvasElement,
  opts?: { onProgress?: (p: OcrProgressInfo) => void },
): Promise<ReceiptOcrResult> {
  _ocrLogger = opts?.onProgress || null;
  try {
    const input = (typeof Blob !== 'undefined' && image instanceof Blob) ? await prepareOcrImage(image) : image;
    const worker = await getOcrWorker();
    const res = await worker.recognize(input);
    return {
      text: String(res?.data?.text || ''),
      confidence: Number(res?.data?.confidence) || 0,
    };
  } finally {
    _ocrLogger = null;
  }
}

/** 진행 중인 인식을 버리고 엔진을 내린다 (취소·페이지 이탈) — 다음 스캔 때 다시 만든다 */
export async function terminateReceiptOcr(): Promise<void> {
  _ocrGen += 1;
  const w = _ocrWorker;
  _ocrWorker = null;
  _ocrWorkerPromise = null;
  _ocrLogger = null;
  if (w) {
    try { await w.terminate(); } catch { /* noop */ }
  }
}
