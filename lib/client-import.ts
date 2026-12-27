// lib/client-import.ts
// ─────────────────────────────────────────────────────────────────────────
//  /team-sites 관리자 전용 — 거래처 엑셀·CSV 일괄 매칭 등록 (브라우저 전용, 서버 전송 0건)
//
//  · .xlsx / .xls / .csv 를 브라우저에서만 읽는다 (XLSX.read → arrayBuffer, 업로드 외 전송 없음)
//  · 헤더 행 자동 감지(상위 10행) + 열 9종 자동 인식 (상호/사업자등록번호/대표자/이메일/주소/업태/종목/종사업장번호/승강기번호)
//  · 매칭 우선순위
//      ① 승강기번호 정확 일치 (현장의 승강기번호 목록과 숫자 일치)
//      ② 현장명 정규화 정확 일치 (공백·㈜·(주)·주식회사·특수문자 제거 · 대소문자 무시)
//      ③ 주소 정규화 일치 (괄호·공백·기호 제거, 시·도 접두어 무시) 또는 사업자등록번호 일치
//      ④ 정확 일치가 없으면 유사 현장 후보 최대 3곳 추천 → '확인 필요 (비슷한 현장 있음)'
//      ⑤ 후보도 없으면 '못 찾음'
//  · '확인 필요'·'못 찾음' 행은 절대 자동 생성하지 않는다 — 기본 선택은 '건너뛰기(보류)'
//      사용자가 명시적으로 '기존 현장 연결' 또는 '신규 현장으로 등록'을 고른 행만 저장한다
// ─────────────────────────────────────────────────────────────────────────
import * as XLSX from 'xlsx';

export type ClientFieldKey =
  | 'name'
  | 'bizNo'
  | 'ceo'
  | 'email'
  | 'address'
  | 'uptae'
  | 'jongmok'
  | 'branchNo'
  | 'elevatorNo';

export interface ClientFieldDef {
  key: ClientFieldKey;
  label: string;
  /** 홈택스 59열 안내 */
  hint: string;
  required: '필수' | '권장' | '선택';
  aliases: string[];
}

/** 열 매핑 드롭다운 9종 */
export const CLIENT_FIELDS: ClientFieldDef[] = [
  {
    key: 'name', label: '상호(현장명)', hint: '공급받는자 상호 M열', required: '필수',
    aliases: ['상호', '상호명', '현장명', '현장', '현장이름', '거래처명', '거래처', '업체명', '고객명', '사업장명', '건물명', '공급받는자상호', '공급받는자', '상호(현장명)', '현장명(상호)'],
  },
  {
    key: 'bizNo', label: '사업자등록번호', hint: '공급받는자 등록번호 K열', required: '필수',
    aliases: ['사업자등록번호', '사업자번호', '사업자등록', '등록번호', '사업자넘버', '사업자no', 'bizno', 'biz_no', '사업자등록넘버', '사업번호'],
  },
  {
    key: 'ceo', label: '대표자(성명)', hint: '공급받는자 성명 N열', required: '필수',
    aliases: ['대표자', '대표자명', '대표자성명', '대표', '성명', '대표이사', 'ceo', '대표자(성명)', '이름'],
  },
  {
    key: 'email', label: '이메일', hint: '공급받는자 이메일1 R열', required: '권장',
    aliases: ['이메일', '이메일1', '이메일2', '메일', '이메일주소', '메일주소', 'e-mail', 'email', '세금계산서이메일', '세금계산서 받을 이메일', '전자세금계산서이메일'],
  },
  {
    key: 'address', label: '주소', hint: '공급받는자 사업장주소 O열', required: '선택',
    aliases: ['주소', '사업장주소', '소재지', '도로명주소', '지번주소', '사업장 소재지', '현장주소', '주소(사업장)', '사업장주소지'],
  },
  {
    key: 'uptae', label: '업태', hint: '공급받는자 업태 P열', required: '선택',
    aliases: ['업태', '업종'],
  },
  {
    key: 'jongmok', label: '종목', hint: '공급받는자 종목 Q열', required: '선택',
    aliases: ['종목', '업종상세', '업태종목'],
  },
  {
    key: 'branchNo', label: '종사업장번호', hint: '공급받는자 종사업장번호 L열', required: '선택',
    aliases: ['종사업장번호', '종사업장', '종사업자번호', 'branch_no', 'branch', '종사업장번호(4자리)'],
  },
  {
    key: 'elevatorNo', label: '승강기번호', hint: '매칭용 · 저장 안 함', required: '선택',
    aliases: ['승강기번호', '승강기 번호', '호기번호', '승강기no', '승강기_no', 'elevator_no', 'elevatorno', '승강기관리번호', '승강기고유번호', '관리번호', '승강기번호(7자리)', '호기'],
  },
];

export const FIELD_DB_COLUMN: Record<Exclude<ClientFieldKey, 'elevatorNo' | 'name'>, string> = {
  bizNo: 'biz_no',
  ceo: 'biz_ceo',
  email: 'biz_email',
  address: 'address',
  uptae: 'biz_uptae',
  jongmok: 'biz_jongmok',
  branchNo: 'biz_branch_no',
};

export const FIELD_LABEL: Record<ClientFieldKey, string> = {
  name: '상호',
  bizNo: '사업자등록번호',
  ceo: '대표자',
  email: '이메일',
  address: '주소',
  uptae: '업태',
  jongmok: '종목',
  branchNo: '종사업장번호',
  elevatorNo: '승강기번호',
};

// ── 값 정규화 ─────────────────────────────────────────────────────────────
const digitsOf = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/** 현장명 정규화 — 공백·㈜·(주)·주식회사·특수문자 제거, 소문자 */
export function normalizeSiteName(v: unknown): string {
  let s = String(v ?? '').normalize('NFKC').toLowerCase();
  s = s.replace(/\(주\)|㈜|주식회사|유한회사|\(유\)|\(합\)|합자회사|\(재\)|재단법인|사단법인/g, '');
  s = s.replace(/[^0-9a-z가-힣]/g, '');
  return s;
}

/** 사업자등록번호 정규화 — 숫자만 */
export function normalizeBizNoDigits(v: unknown): string {
  return digitsOf(v);
}

const SIDO_PREFIXES = [
  '서울특별시', '부산광역시', '대구광역시', '인천광역시', '광주광역시', '대전광역시', '울산광역시',
  '세종특별자치시', '경기도', '강원특별자치도', '강원도', '충청북도', '충청남도', '전북특별자치도',
  '전라북도', '전라남도', '경상북도', '경상남도', '제주특별자치도', '제주도',
];

/** 주소 정규화 — 괄호 안(동명 등)·공백·기호 제거, 소문자, 시·도 접두어 제거 */
export function normalizeAddress(v: unknown): string {
  let s = String(v ?? '').normalize('NFKC').toLowerCase();
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/[^0-9a-z가-힣]/g, '');
  for (const pre of SIDO_PREFIXES) {
    if (s.startsWith(pre) && s.length > pre.length + 2) {
      s = s.slice(pre.length);
      break;
    }
  }
  // '경기 파주시'처럼 시·도 약칭
  s = s.replace(/^(경기|서울|인천|부산|대구|대전|광주|울산|세종|강원|충북|충남|전북|전남|경북|경남|제주)(?=[가-힣]{2,})/, '');
  return s;
}

/** 승강기번호 목록 — 쉼표/공백으로 여러 개가 한 칸에 있을 수 있어 나눠서 숫자만 */
export function parseElevatorNos(v: unknown): string[] {
  return String(v ?? '')
    .split(/[,;/|\s]+/)
    .map((s) => digitsOf(s))
    .filter((d) => d.length >= 5);
}

// ── 헤더 자동 감지 ─────────────────────────────────────────────────────────
const normHeader = (v: unknown) => String(v ?? '').normalize('NFKC').toLowerCase().replace(/[\s_\-()[\]{}·./]/g, '');

function headerScore(headerNorm: string, alias: string): number {
  const a = normHeader(alias);
  if (!a || !headerNorm) return 0;
  if (headerNorm === a) return 3;
  if (headerNorm.includes(a) || a.includes(headerNorm)) {
    const minLen = Math.min(headerNorm.length, a.length);
    return minLen >= 2 ? 1 : 0;
  }
  return 0;
}

export function columnLetter(index: number): string {
  // 0 → A, 25 → Z, 26 → AA
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export interface AutoMappingResult {
  mapping: Partial<Record<ClientFieldKey, number>>;
  hits: number;
}

/** 한 행(헤더 후보)에서 열 9종을 자동 인식 — 점수가 높은 (열, 필드) 쌍부터 배정, 한 열·한 필드는 한 번만 */
export function autoMapRow(cells: unknown[]): AutoMappingResult {
  const normCells = cells.map((c) => normHeader(c));
  const rank = (r: string) => (r === '필수' ? 0 : r === '권장' ? 1 : 2);
  const pairs: { field: ClientFieldKey; col: number; score: number; order: number }[] = [];
  CLIENT_FIELDS.forEach((f, fi) => {
    for (let c = 0; c < normCells.length; c++) {
      let sc = 0;
      for (const alias of f.aliases) sc = Math.max(sc, headerScore(normCells[c], alias));
      if (sc > 0) pairs.push({ field: f.key, col: c, score: sc, order: fi });
    }
  });
  pairs.sort((a, b) => b.score - a.score || rank(CLIENT_FIELDS[a.order].required) - rank(CLIENT_FIELDS[b.order].required) || a.order - b.order || a.col - b.col);
  const mapping: Partial<Record<ClientFieldKey, number>> = {};
  const usedCols = new Set<number>();
  const usedFields = new Set<ClientFieldKey>();
  for (const p of pairs) {
    if (usedCols.has(p.col) || usedFields.has(p.field)) continue;
    mapping[p.field] = p.col;
    usedCols.add(p.col);
    usedFields.add(p.field);
  }
  return { mapping, hits: Object.keys(mapping).length };
}

function cellToString(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(v);
  }
  return String(v).replace(/\u00a0/g, ' ').trim();
}

export interface ImportColumn {
  index: number;
  letter: string;
  header: string;
  sample: string;
}

export interface ParsedSheet {
  fileName: string;
  sheetName: string;
  /** 0-based */
  headerRow: number;
  /** 화면 표시용 1-based 행 번호 */
  headerRowNumber: number;
  columns: ImportColumn[];
  mapping: Partial<Record<ClientFieldKey, number>>;
  /** 헤더 아래 데이터 행 (원본 문자열) */
  dataRows: string[][];
  rawRowCount: number;
}

/** 파일(ArrayBuffer)에서 첫 시트를 읽는다. 브라우저 안에서만 처리. */
export function parseImportBuffer(buffer: ArrayBuffer, fileName: string, sheetName?: string): ParsedSheet {
  const isCsv = /\.csv$/i.test(fileName);
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true, dense: false, ...(isCsv ? { raw: false } : {}) });
  const name = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : wb.SheetNames[0];
  const ws = wb.Sheets[name];
  if (!ws) throw new Error('시트를 찾지 못했어요.');
  const aoaRaw = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: true, blankrows: true });
  const aoa: string[][] = aoaRaw.map((r) => (Array.isArray(r) ? r.map(cellToString) : []));
  // 완전히 빈 선행 행은 그대로 두되, 헤더 후보는 상위 10행에서 찾는다
  let bestRow = 0;
  let bestHits = -1;
  let bestMap: Partial<Record<ClientFieldKey, number>> = {};
  const limit = Math.min(10, aoa.length);
  for (let r = 0; r < limit; r++) {
    const res = autoMapRow(aoa[r] || []);
    if (res.hits > bestHits) { bestHits = res.hits; bestRow = r; bestMap = res.mapping; }
  }
  if (bestHits < 2) {
    // 못 찾으면 0행을 헤더로 보고 자동 매핑 없음
    bestRow = 0;
    bestMap = autoMapRow(aoa[0] || []).mapping;
  }
  const headerCells = aoa[bestRow] || [];
  const width = Math.max(headerCells.length, ...aoa.slice(bestRow + 1, bestRow + 50).map((r) => r.length), 1);
  const columns: ImportColumn[] = [];
  for (let c = 0; c < width; c++) {
    const sample = (() => {
      for (let r = bestRow + 1; r < Math.min(aoa.length, bestRow + 12); r++) {
        const v = aoa[r]?.[c];
        if (v) return String(v).slice(0, 40);
      }
      return '';
    })();
    columns.push({ index: c, letter: columnLetter(c), header: (headerCells[c] || '').trim() || `(열 ${columnLetter(c)})`, sample });
  }
  const dataRows = aoa.slice(bestRow + 1).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  return {
    fileName,
    sheetName: name || 'Sheet1',
    headerRow: bestRow,
    headerRowNumber: bestRow + 1,
    columns,
    mapping: bestMap,
    dataRows,
    rawRowCount: dataRows.length,
  };
}

export async function parseImportFile(file: File): Promise<ParsedSheet> {
  const buf = await file.arrayBuffer();
  return parseImportBuffer(buf, file.name);
}

// ── 행 값 추출 ─────────────────────────────────────────────────────────────
export type ClientRawRow = Record<ClientFieldKey, string>;

export function extractRawRow(cells: string[], mapping: Partial<Record<ClientFieldKey, number>>): ClientRawRow {
  const out = {} as ClientRawRow;
  for (const f of CLIENT_FIELDS) {
    const idx = mapping[f.key];
    out[f.key] = idx == null ? '' : String(cells[idx] ?? '').trim();
  }
  out.bizNo = normalizeBizNoDigits(out.bizNo);
  out.branchNo = String(out.branchNo ?? '').trim();
  return out;
}

// ── 유사도 ────────────────────────────────────────────────────────────────
function bigrams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const am = new Map<string, number>();
  for (const g of bigrams(a)) am.set(g, (am.get(g) || 0) + 1);
  let inter = 0;
  for (const g of bigrams(b)) {
    const n = am.get(g) || 0;
    if (n > 0) { inter++; am.set(g, n - 1); }
  }
  return (2 * inter) / (a.length - 1 + b.length - 1);
}

function tokenize(s: string): string[] {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\(주\)|㈜|주식회사|유한회사|\(유\)/g, ' ')
    .split(/[\s()[\]{}·.,/\-_]+/)
    .map((t) => t.replace(/[^0-9a-z가-힣]/g, ''))
    .filter((t) => t.length >= 2);
}

export function nameSimilarity(aRaw: string, bRaw: string): number {
  const a = normalizeSiteName(aRaw);
  const b = normalizeSiteName(bRaw);
  if (!a || !b) return 0;
  if (a === b) return 1;
  let score = diceCoefficient(a, b);
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length >= 2 && long.includes(short)) {
    score = Math.max(score, 0.6 + 0.35 * (short.length / long.length));
  }
  const ta = tokenize(aRaw);
  const tb = tokenize(bRaw);
  if (ta.length && tb.length) {
    let inter = 0;
    for (const t of ta) {
      if (tb.some((u) => u === t || (t.length >= 2 && (u.includes(t) || t.includes(u))))) inter++;
    }
    if (inter > 0) score = Math.max(score, inter / Math.max(ta.length, tb.length) * 0.8);
  }
  return Math.min(1, score);
}

/** 주소에서 '도로명+건물번호' 핵심만 뽑는다 (예: 교하로1234, 문산로32) */
export function roadNumberToken(v: unknown): string {
  const n = normalizeAddress(v);
  const m = n.match(/([가-힣]*(?:대로|로|길)\d+(?:-\d+)?)/);
  return m ? m[1] : '';
}

// ── 현장 매칭 ──────────────────────────────────────────────────────────────
export interface SiteMatchTarget {
  id: string;
  name: string;
  address?: string | null;
  bizNo?: string | null;
  bizCeo?: string | null;
  bizBranchNo?: string | null;
  bizUptae?: string | null;
  bizJongmok?: string | null;
  bizEmail?: string | null;
  teamName?: string | null;
  elevatorNos?: string[] | null;
}

export type MatchBy = 'elevator' | 'name' | 'address' | 'bizNo';

export const MATCH_BY_LABEL: Record<MatchBy, string> = {
  elevator: '승강기번호 일치',
  name: '현장명 일치',
  address: '주소 일치',
  bizNo: '사업자번호 일치',
};

export interface SiteCandidate {
  siteId: string;
  name: string;
  team: string;
  address: string;
  score: number;
  reason: string;
}

export interface RowMatchResult {
  matchBy?: MatchBy;
  site?: SiteMatchTarget;
  candidates: SiteCandidate[];
}

function toCandidate(site: SiteMatchTarget, score: number, reason: string): SiteCandidate {
  return {
    siteId: site.id,
    name: site.name,
    team: site.teamName || '',
    address: site.address || '',
    score: Math.round(score * 100) / 100,
    reason,
  };
}

/** 유사 현장 후보 — 정확 일치가 없을 때만, 상위 3곳 */
export function findSimilarSites(values: ClientRawRow, sites: SiteMatchTarget[], limit = 3): SiteCandidate[] {
  const addrNorm = normalizeAddress(values.address);
  const roadTok = roadNumberToken(values.address);
  const scored: SiteCandidate[] = [];
  for (const s of sites) {
    let score = nameSimilarity(values.name, s.name);
    let reason = '이름 유사';
    const sAddr = normalizeAddress(s.address);
    if (addrNorm.length >= 6 && sAddr && (addrNorm === sAddr || addrNorm.includes(sAddr) || sAddr.includes(addrNorm))) {
      if (score < 0.7) { score = 0.7; reason = '주소 유사'; }
    } else if (roadTok && roadNumberToken(s.address) === roadTok) {
      if (score < 0.55) { score = 0.55; reason = '주소 도로명·번호 유사'; }
    }
    if (score >= 0.4) scored.push(toCandidate(s, score, reason));
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ko'));
  return scored.slice(0, limit);
}

/** 매칭 우선순위 ①승강기번호 → ②현장명 → ③주소 → ③-2 사업자번호 → ④유사 후보 */
export function matchRowToSites(values: ClientRawRow, sites: SiteMatchTarget[]): RowMatchResult {
  // ① 승강기번호 정확 일치
  const elevs = parseElevatorNos(values.elevatorNo);
  if (elevs.length) {
    const hits = sites.filter((s) => {
      const nos = (s.elevatorNos || []).flatMap((n) => parseElevatorNos(n));
      return nos.some((n) => elevs.includes(n));
    });
    if (hits.length === 1) return { matchBy: 'elevator', site: hits[0], candidates: [] };
    if (hits.length > 1) {
      return { candidates: hits.slice(0, 3).map((s) => toCandidate(s, 1, '승강기번호 일치 후보')) };
    }
  }

  // ② 현장명 정규화 정확 일치
  const nameNorm = normalizeSiteName(values.name);
  if (nameNorm.length >= 2) {
    const hits = sites.filter((s) => normalizeSiteName(s.name) === nameNorm);
    if (hits.length === 1) return { matchBy: 'name', site: hits[0], candidates: [] };
    if (hits.length > 1) {
      return { candidates: hits.slice(0, 3).map((s) => toCandidate(s, 1, '현장명 일치 후보')) };
    }
  }

  // ③ 주소 정규화 일치
  const addrNorm = normalizeAddress(values.address);
  if (addrNorm.length >= 6) {
    const hits = sites.filter((s) => {
      const a = normalizeAddress(s.address);
      return a.length >= 6 && a === addrNorm;
    });
    if (hits.length === 1) return { matchBy: 'address', site: hits[0], candidates: [] };
    if (hits.length > 1) {
      return { candidates: hits.slice(0, 3).map((s) => toCandidate(s, 1, '주소 일치 후보')) };
    }
  }

  // ③-2 사업자등록번호 일치
  const biz = normalizeBizNoDigits(values.bizNo);
  if (biz.length === 10 || biz.length === 13) {
    const hits = sites.filter((s) => normalizeBizNoDigits(s.bizNo) === biz);
    if (hits.length === 1) return { matchBy: 'bizNo', site: hits[0], candidates: [] };
    if (hits.length > 1) {
      return { candidates: hits.slice(0, 3).map((s) => toCandidate(s, 1, '사업자번호 일치 후보')) };
    }
  }

  // ④ 유사 후보
  return { candidates: findSimilarSites(values, sites) };
}

// ── 기존 값과 비교 ─────────────────────────────────────────────────────────
export interface FieldChange {
  field: Exclude<ClientFieldKey, 'elevatorNo' | 'name'>;
  dbColumn: string;
  label: string;
  from: string;
  to: string;
}

const cmpNorm = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

function sameValue(field: FieldChange['field'], a: string, b: string): boolean {
  if (field === 'bizNo') return normalizeBizNoDigits(a) === normalizeBizNoDigits(b);
  if (field === 'email') return cmpNorm(a).toLowerCase() === cmpNorm(b).toLowerCase();
  if (field === 'address') return normalizeAddress(a) === normalizeAddress(b) || cmpNorm(a) === cmpNorm(b);
  if (field === 'branchNo') return cmpNorm(a).replace(/\D/g, '') === cmpNorm(b).replace(/\D/g, '');
  return cmpNorm(a) === cmpNorm(b);
}

/**
 * 엑셀 행 값 vs 기존 현장 값
 *  · fills  : 기존 값이 비어 있어 새로 채우는 항목 (기본 반영)
 *  · diffs  : 기존 값과 달라 덮어쓰기를 체크해야 반영되는 항목 (기본 반영 안 함)
 *  · 빈 엑셀 값은 절대 기존 값을 지우지 않는다
 */
export function diffAgainstSite(values: ClientRawRow, site: SiteMatchTarget): { fills: FieldChange[]; diffs: FieldChange[]; sameCount: number } {
  const fills: FieldChange[] = [];
  const diffs: FieldChange[] = [];
  let sameCount = 0;
  const pairs: [FieldChange['field'], string | null | undefined, string][] = [
    ['bizNo', site.bizNo, normalizeBizNoDigits(values.bizNo)],
    ['ceo', site.bizCeo, cmpNorm(values.ceo)],
    ['email', site.bizEmail, cmpNorm(values.email)],
    ['address', site.address, cmpNorm(values.address)],
    ['uptae', site.bizUptae, cmpNorm(values.uptae)],
    ['jongmok', site.bizJongmok, cmpNorm(values.jongmok)],
    ['branchNo', site.bizBranchNo, cmpNorm(values.branchNo)],
  ];
  for (const [field, existingRaw, incoming] of pairs) {
    if (!incoming) continue; // 빈칸은 건드리지 않음
    const existing = cmpNorm(existingRaw);
    const ch: FieldChange = {
      field,
      dbColumn: FIELD_DB_COLUMN[field],
      label: FIELD_LABEL[field],
      from: field === 'bizNo' ? normalizeBizNoDigits(existingRaw) : existing,
      to: incoming,
    };
    if (!existing) fills.push(ch);
    else if (sameValue(field, existingRaw || '', incoming)) sameCount++;
    else diffs.push(ch);
  }
  return { fills, diffs, sameCount };
}

// ── 행 분류 ────────────────────────────────────────────────────────────────
export type ImportStatus = 'matched' | 'diff' | 'check' | 'unmatched' | 'duplicate';
export type ImportChoice = 'skip' | 'link' | 'new' | 'duplicate';

export interface ImportRow {
  /** 엑셀 파일의 실제 행 번호 (1-based) */
  rowNo: number;
  values: ClientRawRow;
  status: ImportStatus;
  matchBy?: MatchBy;
  /** 자동 매칭된 현장 id (matched/diff) */
  siteId: string | null;
  siteName: string;
  siteSub: string;
  fills: FieldChange[];
  diffs: FieldChange[];
  sameCount: number;
  /** 확인 필요·못 찾음일 때 추천 후보 (최대 3) */
  candidates: SiteCandidate[];
  duplicateOfRowNo?: number;
  /** 사용자 선택 — 확인 필요/못 찾음의 기본값은 '건너뛰기(보류)' */
  choice: ImportChoice;
  /** 기존 값 다름 항목 덮어쓰기 (기본 OFF) */
  overwrite: boolean;
  /** 기존 현장 연결 시 대상 id (자동 매칭이면 siteId) */
  linkSiteId: string | null;
}

export const STATUS_LABEL: Record<ImportStatus, string> = {
  matched: '자동 매칭됨',
  diff: '기존 값 다름',
  check: '확인 필요',
  unmatched: '못 찾음',
  duplicate: '중복',
};

function siteSubOf(site: SiteMatchTarget | undefined): string {
  if (!site) return '';
  const bits = [site.teamName, site.address].filter(Boolean) as string[];
  return bits.join(' · ');
}

/** 파싱한 시트 → 행 분류 (파일 내 중복 → 매칭 → 4분류) */
export function classifyImportRows(sheet: ParsedSheet, sites: SiteMatchTarget[]): ImportRow[] {
  const seenName = new Map<string, number>();
  const seenBiz = new Map<string, number>();
  const seenElev = new Map<string, number>();
  const out: ImportRow[] = [];

  sheet.dataRows.forEach((cells, i) => {
    const values = extractRawRow(cells, sheet.mapping);
    const rowNo = sheet.headerRowNumber + 1 + i;
    const nonEmpty = CLIENT_FIELDS.some((f) => values[f.key]);
    if (!nonEmpty) return;

    // 중복 — 같은 파일 안 동일 현장(상호 정규화 / 사업자번호 / 승강기번호)
    const nameNorm = normalizeSiteName(values.name);
    const biz = normalizeBizNoDigits(values.bizNo);
    const elevs = parseElevatorNos(values.elevatorNo);
    const dupOf = [
      nameNorm.length >= 2 ? seenName.get(nameNorm) : undefined,
      biz.length >= 10 ? seenBiz.get(biz) : undefined,
      ...elevs.map((e) => seenElev.get(e)),
    ].find((v) => v != null);

    if (dupOf != null) {
      out.push({
        rowNo, values, status: 'duplicate', siteId: null, siteName: '', siteSub: '',
        fills: [], diffs: [], sameCount: 0, candidates: [],
        duplicateOfRowNo: dupOf, choice: 'duplicate', overwrite: false, linkSiteId: null,
      });
      return;
    }
    if (nameNorm.length >= 2) seenName.set(nameNorm, rowNo);
    if (biz.length >= 10) seenBiz.set(biz, rowNo);
    elevs.forEach((e) => seenElev.set(e, rowNo));

    const res = matchRowToSites(values, sites);
    if (res.site && res.matchBy) {
      const { fills, diffs, sameCount } = diffAgainstSite(values, res.site);
      const status: ImportStatus = diffs.length > 0 ? 'diff' : 'matched';
      out.push({
        rowNo, values, status, matchBy: res.matchBy,
        siteId: res.site.id, siteName: res.site.name, siteSub: siteSubOf(res.site),
        fills, diffs, sameCount, candidates: [],
        choice: 'link', overwrite: false, linkSiteId: res.site.id,
      });
      return;
    }

    const candidates = res.candidates || [];
    out.push({
      rowNo, values, status: candidates.length > 0 ? 'check' : 'unmatched',
      siteId: null, siteName: '', siteSub: '',
      fills: [], diffs: [], sameCount: 0, candidates,
      choice: 'skip', overwrite: false, linkSiteId: null,
    });
  });
  return out;
}

/** 행의 현재 선택으로 저장할 변경 집합 — 없으면 null(저장 안 함) */
export interface RowSavePlan {
  kind: 'update' | 'insert';
  siteId?: string;
  rowNo: number;
  patch: Record<string, string>;
  changes: FieldChange[];
}

export function planRowSave(row: ImportRow): RowSavePlan | null {
  if (row.status === 'duplicate' || row.choice === 'duplicate') return null;
  if (row.status === 'check' || row.status === 'unmatched') {
    if (row.choice === 'skip') return null;
    if (row.choice === 'new') {
      const name = row.values.name.trim();
      if (!name) return null;
      const patch: Record<string, string> = {};
      if (row.values.address.trim()) patch.address = row.values.address.trim();
      if (normalizeBizNoDigits(row.values.bizNo)) patch.biz_no = normalizeBizNoDigits(row.values.bizNo);
      if (row.values.ceo.trim()) patch.biz_ceo = row.values.ceo.trim();
      if (row.values.branchNo.trim()) patch.biz_branch_no = row.values.branchNo.trim();
      if (row.values.uptae.trim()) patch.biz_uptae = row.values.uptae.trim();
      if (row.values.jongmok.trim()) patch.biz_jongmok = row.values.jongmok.trim();
      if (row.values.email.trim()) patch.biz_email = row.values.email.trim();
      return { kind: 'insert', rowNo: row.rowNo, patch, changes: [] };
    }
    // choice === 'link'
    if (!row.linkSiteId) return null;
  }
  const changes: FieldChange[] = [...row.fills, ...(row.overwrite ? row.diffs : [])];
  if (changes.length === 0) return null;
  const patch: Record<string, string> = {};
  for (const ch of changes) patch[ch.dbColumn] = ch.to;
  const siteId = row.linkSiteId || row.siteId;
  if (!siteId) return null;
  return { kind: 'update', siteId, rowNo: row.rowNo, patch, changes };
}

export interface ImportPlan {
  updates: { siteId: string; siteName: string; patch: Record<string, string>; rowNos: number[]; changes: FieldChange[] }[];
  inserts: { rowNo: number; name: string; patch: Record<string, string>; values: ClientRawRow }[];
  /** 저장 대상에서 빠진 행(건너뛰기·보류·중복·변경 없음) 수 */
  skipped: number;
}

export function buildImportPlan(rows: ImportRow[]): ImportPlan {
  const updatesMap = new Map<string, ImportPlan['updates'][number]>();
  const inserts: ImportPlan['inserts'] = [];
  let skipped = 0;
  for (const row of rows) {
    const plan = planRowSave(row);
    if (!plan) { skipped++; continue; }
    if (plan.kind === 'insert') {
      inserts.push({ rowNo: row.rowNo, name: row.values.name.trim(), patch: plan.patch, values: row.values });
      continue;
    }
    const siteId = plan.siteId!;
    const exist = updatesMap.get(siteId);
    if (exist) {
      // 같은 현장에 두 행이 연결된 경우 — 앞 행 값을 유지하고 뒤 행은 건너뛴다
      skipped++;
      continue;
    }
    updatesMap.set(siteId, {
      siteId,
      siteName: row.siteName || row.values.name || siteId,
      patch: plan.patch,
      rowNos: [row.rowNo],
      changes: plan.changes,
    });
  }
  return { updates: Array.from(updatesMap.values()), inserts, skipped };
}

/** 연결 현장을 바꿨을 때 행의 fills/diffs 를 다시 계산한 사본 — 원래 분류(확인 필요/못 찾음)는 유지 */
export function linkRowToSite(row: ImportRow, site: SiteMatchTarget): ImportRow {
  const { fills, diffs, sameCount } = diffAgainstSite(row.values, site);
  return {
    ...row,
    matchBy: undefined, // 수동 연결
    siteId: null,
    siteName: site.name,
    siteSub: siteSubOf(site),
    fills,
    diffs,
    sameCount,
    choice: 'link',
    overwrite: false,
    linkSiteId: site.id,
  };
}

/** 확인 필요/못 찾음 행을 '건너뛰기(보류)'로 되돌린 사본 */
export function skipRow(row: ImportRow): ImportRow {
  return {
    ...row,
    choice: 'skip',
    overwrite: false,
    linkSiteId: null,
    siteId: null,
    siteName: '',
    siteSub: '',
    fills: [],
    diffs: [],
    sameCount: 0,
    status: row.candidates.length > 0 ? 'check' : 'unmatched',
  };
}

/** 확인 필요/못 찾음 행을 '신규 현장으로 등록'으로 표시한 사본 */
export function markRowNew(row: ImportRow): ImportRow {
  return {
    ...row,
    choice: 'new',
    overwrite: false,
    linkSiteId: null,
    siteId: null,
    siteName: '',
    siteSub: '',
    fills: [],
    diffs: [],
    sameCount: 0,
  };
}

/** 행에 반영될 필드 수 (화면 표시용) */
export function rowApplyCount(row: ImportRow): number {
  const plan = planRowSave(row);
  if (!plan) return 0;
  if (plan.kind === 'insert') return Object.keys(plan.patch).length;
  return plan.changes.length;
}
