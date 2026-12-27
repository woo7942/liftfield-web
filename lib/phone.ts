// ─── 전화번호 표시·tel: 공용 유틸 ───
// 팀별현장(/team-sites) 카드·상세 모달에서 한 칸에 이어 붙은 전화번호·비통번호를
// 번호별 칩으로 나누는 "표시 전용" 헬퍼. DB에 저장된 원본 값은 바꾸지 않는다.
//
// 규칙
// - 단일 하이픈(-)은 절대 구분자로 쓰지 않는다:
//   012-2087-4307 · 031-952-5454 · 010-1234-5678 · 02-123-4567 · 070-1234-5678 → 1개 칩
// - 숫자 묶음이 공백·점으로 나뉘어도 한 번호를 이루면(012 2087 4307 · 031 - 957 - 4477) 합쳐서 1개 칩
// - 번호 구분자: 줄바꿈, 쉼표(,), 슬래시(/), 세미콜론(;), 파이프(|), 연속 대시(-- 이상),
//   점(.)으로 이어진 번호, 그리고 "완성된 번호" 사이의 공백 (010-1111-2222 010-3333-4444 → 2개 칩)
// - "A동 010-9139-4204"·"010-2369-8627(키움빌딩관리)"처럼 번호에 붙은 글자는 한 칩으로 붙여 둔다

export interface PhoneChip {
  /** 화면에 보여 줄 번호(또는 번호에 붙은 라벨) */
  text: string;
  /** tel: 링크용 — 숫자와 맨 앞 + 만 */
  tel: string;
}

const DASH_CHARS = '\\u2010-\\u2015\\u2212\\uFE58\\uFE63\\uFF0D-';
const DASH_RUN_RE = new RegExp(`[${DASH_CHARS}]{2,}`, 'g');
const SPACED_SINGLE_DASH_RE = new RegExp(`(\\d)\\s*[${DASH_CHARS}]\\s*(?=\\d)`, 'g');
const DASH_SINGLE_RE = new RegExp(`[${DASH_CHARS}]`, 'g');

/** tel: 링크 값 — 숫자와 맨 앞 + 만 남긴다. (예: "012-2087-4307" → "01220874307") */
export function phoneTel(raw: string): string {
  const s = String(raw ?? '').normalize('NFKC').trim();
  const digits = s.replace(/\D/g, '');
  return s.startsWith('+') && digits ? `+${digits}` : digits;
}

// 번호 한 개로 볼 수 있는 '숫자 묶음 길이' 패턴 (한국 전화번호 형식)
const PHONE_PATTERNS = new Set([
  '3-4-4', // 010-1234-5678 · 012-2087-4307 · 070-1234-5678
  '3-3-4', // 031-952-5454
  '2-4-4', // 02-1234-5678
  '2-3-4', // 02-123-4567
  '4-3-4', // 0505-123-4567
]);

function isValidGroups(groups: string[]): boolean {
  if (groups.length === 2) {
    // 대표번호 1899-8997 · 1588-1234 · 1533-0723
    return groups[0].length === 4 && groups[1].length === 4 && /^1\d{3}$/.test(groups[0]);
  }
  return PHONE_PATTERNS.has(groups.map(g => g.length).join('-'));
}

/** 하이픈 없는 숫자열(7~11자리)을 표준 형식으로 (예: 01057514325 → 010-5751-4325) */
function formatDigits(d: string): string | null {
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) {
    return d.startsWith('02')
      ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6)}`
      : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  }
  if (d.length === 9 && d.startsWith('02')) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
  if (d.length === 8 && /^1\d{3}/.test(d)) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return null;
}

const NUMERIC_TOKEN_RE = /^\+?\d[\d-]*$/;

/** 숫자·하이픈만 있는 토큰을 숫자 묶음으로 (예: "031-952-5454" → ["031","952","5454"]) */
function numeralGroups(tok: string): string[] | null {
  if (!NUMERIC_TOKEN_RE.test(tok)) return null;
  const body = tok.replace(/^\+/, '').replace(/^-+|-+$/g, '');
  const groups = body.split(/-+/).filter(Boolean);
  if (!groups.length || groups.some(g => !/^\d+$/.test(g))) return null;
  return groups;
}

interface PhoneMatch {
  text: string;
  tel: string;
  next: number;
}

/** tokens[i]부터 번호 한 개로 읽히면 그 결과를 돌려준다 */
function matchPhoneAt(tokens: string[], i: number): PhoneMatch | null {
  const first = numeralGroups(tokens[i]);
  if (!first) return null;
  const plus = tokens[i].startsWith('+') ? '+' : '';

  // 공백으로 나뉜 숫자 묶음을 합쳐 번호 형식이 되는 가장 긴 묶음 (최대 3토큰)
  let groups: string[] = [];
  let best: { groups: string[]; next: number } | null = null;
  for (let k = i; k < tokens.length && k < i + 3; k++) {
    const g = numeralGroups(tokens[k]);
    if (!g) break;
    groups = [...groups, ...g];
    if (groups.some(x => x.length > 4)) break;
    if (isValidGroups(groups)) best = { groups, next: k + 1 };
  }
  if (best) {
    const digits = best.groups.join('');
    return { text: plus + best.groups.join('-'), tel: plus + digits, next: best.next };
  }

  const digits = first.join('');
  // 형식이 조금 어긋나도 이미 하이픈으로 이어진 번호(010-23647-1962 · +82-10-…)는 그대로 한 칩
  if (first.length >= 2 && digits.length >= 7 && digits.length <= 12) {
    return { text: plus + first.join('-'), tel: plus + digits, next: i + 1 };
  }
  if (first.length === 1) {
    const formatted = formatDigits(digits);
    if (formatted) return { text: plus + formatted, tel: plus + digits, next: i + 1 };
  }
  return null;
}

/** 한 줄을 토큰으로 읽어 번호별 칩으로 나눈다 */
function scanLine(line: string): PhoneChip[] {
  const tokens = line.split(/\s+/).filter(Boolean);
  const chips: PhoneChip[] = [];
  let cur: string[] = [];
  let curTel = '';
  let hasPhone = false;

  const flush = () => {
    const text = cur.join(' ').replace(/^[\s.,/|·~\-:]+|[\s.,/|·~\-:]+$/g, '').trim();
    // 숫자가 하나도 없는 칸(예: "(키움빌딩관리)")은 전화번호가 아니라서 칩으로 만들지 않는다
    if (text && /\d/.test(text)) chips.push({ text, tel: curTel || phoneTel(text) });
    cur = [];
    curTel = '';
    hasPhone = false;
  };
  const phoneAhead = (from: number) => {
    for (let j = from; j < tokens.length; j++) {
      if (matchPhoneAt(tokens, j)) return true;
    }
    return false;
  };

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (/^[.·\-~/,;:]+$/.test(tok)) { // 구분 기호만 남은 토큰
      if (hasPhone) flush();
      i++;
      continue;
    }
    const m = matchPhoneAt(tokens, i);
    if (m) {
      if (hasPhone) flush();
      cur.push(m.text);
      curTel = m.tel;
      hasPhone = true;
      i = m.next;
      continue;
    }
    // 번호가 아닌 글자 토큰: 뒤에 다른 번호가 이어지면 지금 칩을 닫고 다음 번호 라벨로 붙인다
    if (hasPhone && phoneAhead(i + 1)) flush();
    cur.push(tok);
    i++;
  }
  flush();
  return chips;
}

/** 한 칸의 원문을 줄 단위로 정리 (구분자를 줄바꿈으로 통일) */
function normalizeLines(raw: string): string[] {
  let s = String(raw ?? '').normalize('NFKC');
  s = s.replace(DASH_RUN_RE, '\n');              // '----------' 연속 대시 = 구분자
  s = s.replace(SPACED_SINGLE_DASH_RE, '$1-');   // '031 - 957 - 4477' → '031-957-4477'
  s = s.replace(DASH_SINGLE_RE, '-');            // 나머지 유사 대시는 일반 하이픈으로
  s = s.replace(/[,;/|]+/g, '\n');               // 쉼표·슬래시·세미콜론·파이프 = 구분자
  s = s.replace(/(\d)\s*[.·]\s*(?=\d)/g, '$1 '); // '7758.012' · '0248 . 012' → 공백과 같은 구분
  return s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

/** phones·emergency_phones 배열 → 화면용 번호 칩 목록 */
export function phoneChips(list?: string[]): PhoneChip[] {
  const out: PhoneChip[] = [];
  (list || []).forEach(raw => {
    normalizeLines(String(raw ?? '')).forEach(line => {
      scanLine(line).forEach(chip => out.push(chip));
    });
  });
  return out;
}

/** phones·emergency_phones 배열 → 번호 문자열 목록 (표시용) */
export function splitPhoneList(list?: string[]): string[] {
  return phoneChips(list).map(c => c.text);
}
