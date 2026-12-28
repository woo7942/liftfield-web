// lib/hometax-issued-list.ts
// ─────────────────────────────────────────────────────────────────────────
//  홈택스 전자(세금)계산서 「발급목록 엑셀내려받기」 원본 파서 (브라우저 전용, 서버 전송 0건)
//
//  · 원본 양식: 시트 「세금계산서」, 상위 15행 안에서 머리글(작성일자 + 승인번호 + 공급자/공급받는자
//    사업자등록번호)을 찾는다. 33열(A~AG, 품목 포함) 또는 25열(A~Y, 품목 없음) 모두 흡수.
//  · 방향(매출/매입): 우리 회사 사업자번호(companies.biz_no)로 행을 세어 판별
//      E(공급자) == 회사 → 매출 (거래처 = 공급받는자 J~N · 이메일 X/Y)
//      J(공급받는자) == 회사 → 매입 (거래처 = 공급자 E~I · 이메일 W)
//    제목/파일명은 보조(불일치 시 사업자번호 기준 + 경고), 회사번호가 있는데 양쪽 0행 → 타사 파일 차단.
//  · 개인 주민등록번호는 홈택스가 뒷자리를 가림(720828-1******) → parseTaxId가 구분하고
//    가림 번호는 digits를 비워 biz_no에 절대 저장하지 않는다.
//  · 승인번호 중복(품목 여러 줄)은 1건으로 집계, 거래처는 방향+등록번호+종사업장번호로 통합
//    (최신 작성일자/전송일자 행 우선, 빈칸은 이전 행의 비어있지 않은 값으로 보충).
// ─────────────────────────────────────────────────────────────────────────
import * as XLSX from 'xlsx';

export type HometaxDirection = 'sales' | 'purchase';
export type TaxIdKind = 'biz' | 'person' | 'personMasked' | 'empty' | 'invalid';

// ── 값 정규화 ─────────────────────────────────────────────────────────────
const compact = (v: unknown) => String(v ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const digitsOf = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const normH = (v: unknown) => String(v ?? '').normalize('NFKC').toLowerCase().replace(/[\s_\-()[\]{}·./]/g, '');
const normName = (v: unknown) => String(v ?? '').normalize('NFKC').toLowerCase()
  .replace(/\(주\)|㈜|주식회사|유한회사|\(유\)|\(합\)|합자회사|\(재\)|재단법인|사단법인/g, '')
  .replace(/[^0-9a-z가-힣]/g, '');

export function hometaxColumnLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** 사업자 10자리 → 123-45-67890 · 주민 13자리 → 720828-1234567 (표시용) */
export function formatBizNo10(v: unknown): string {
  const d = digitsOf(v);
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
  if (d.length === 13) return `${d.slice(0, 6)}-${d.slice(6)}`;
  return String(v ?? '').trim();
}

// ── 등록번호(사업자/주민/가림) 판별 ───────────────────────────────────────
export interface ParsedTaxId {
  kind: TaxIdKind;
  raw: string;
  /** 전체 숫자 — 가림이면 '' (biz_no에 절대 저장 금지) */
  digits: string;
  /** 보이는 앞자리 — 전체 번호는 전체 digits, 가림은 6~7자리 */
  visible: string;
  display: string;
  masked: boolean;
}

export function parseTaxId(raw: unknown): ParsedTaxId {
  const s = compact(raw);
  if (!s) return { kind: 'empty', raw: '', digits: '', visible: '', display: '', masked: false };
  const masked = /[*Xx]/.test(s);
  const d = digitsOf(s);
  const starCount = (s.match(/[*Xx]/g) || []).length;
  // 사업자 10자리 (가림 없음)
  if (!masked && d.length === 10) {
    return { kind: 'biz', raw: s, digits: d, visible: d, display: formatBizNo10(d), masked: false };
  }
  // 주민/외국인 13자리 (전체)
  if (!masked && d.length === 13) {
    return { kind: 'person', raw: s, digits: d, visible: d, display: `${d.slice(0, 6)}-${d.slice(6)}`, masked: false };
  }
  // 가림: 생년월일 6자리 + '-' + 7자리(첫 자리는 성별 숫자거나 별표), 별표 포함
  //   예: 720828-1****** / 720828-******* / 7208281******
  const m = s.match(/^(\d{6})[-\s]?([0-9*Xx]{7})$/);
  if (m && starCount > 0) {
    const prefix = m[1] + (/\d/.test(m[2][0]) ? m[2][0] : '');
    return {
      kind: 'personMasked', raw: s, digits: '', visible: prefix,
      display: `${m[1]}-${m[2]}`, masked: true,
    };
  }
  return { kind: 'invalid', raw: s, digits: d, visible: d, display: s, masked };
}

// ── 머리글 탐지 ───────────────────────────────────────────────────────────
export interface HometaxHeader {
  /** 0-based 머리글 행 */
  row: number;
  date: number;
  appr: number;
  issueDate: number;
  sendDate: number;
  total: number;
  supply: number;
  vat: number;
  supBiz: number;
  supBranch: number;
  supName: number;
  supCeo: number;
  supAddr: number;
  buyBiz: number;
  buyBranch: number;
  buyName: number;
  buyCeo: number;
  buyAddr: number;
  supEmail: number;
  buyEmail1: number;
  buyEmail2: number;
  itemName: number;
  columnCount: number;
  labels: string[];
}

const HDR = {
  date: normH('작성일자'),
  appr: normH('승인번호'),
  issueDate: normH('발급일자'),
  sendDate: normH('전송일자'),
  supBiz: normH('공급자사업자등록번호'),
  buyBiz: normH('공급받는자사업자등록번호'),
  total: normH('합계금액'),
  supply: normH('공급가액'),
  vat: normH('세액'),
  supEmail: normH('공급자 이메일'),
  buyEmail1: normH('공급받는자 이메일1'),
  buyEmail2: normH('공급받는자 이메일2'),
  itemName: normH('품목명'),
};

/** 상위 15행 안에서 홈택스 발급목록 머리글 서명을 찾는다. 없으면 null */
export function detectHometaxIssuedList(aoa: unknown[][]): HometaxHeader | null {
  const limit = Math.min(15, aoa.length);
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(aoa[r]) ? aoa[r] : [];
    const cells = row.map(normH);
    const has = (t: string) => cells.includes(t);
    if (!(has(HDR.date) && has(HDR.appr) && (has(HDR.supBiz) || has(HDR.buyBiz)))) continue;

    const firstIdx = (t: string) => cells.indexOf(t);
    const findAfter = (t: string, from: number, to: number) => {
      const end = Math.min(to, cells.length);
      for (let i = Math.max(0, from); i < end; i++) if (cells[i] === t) return i;
      return -1;
    };
    const supStart = firstIdx(HDR.supBiz);
    const buyStart = firstIdx(HDR.buyBiz);
    const supEnd = supStart >= 0 && buyStart > supStart ? buyStart : cells.length;
    const supFrom = supStart >= 0 ? supStart + 1 : 0;
    const buyFrom = buyStart >= 0 ? buyStart + 1 : 0;

    // 머리글 행에서 이름이 있는 마지막 열 + 1 (25열/33열 판별·표시용)
    let lastLabeled = 0;
    for (let i = 0; i < row.length; i++) if (compact(row[i]) !== '') lastLabeled = i + 1;
    const labels = row.slice(0, lastLabeled).map((v) => compact(v));

    return {
      row: r,
      date: firstIdx(HDR.date),
      appr: firstIdx(HDR.appr),
      issueDate: firstIdx(HDR.issueDate),
      sendDate: firstIdx(HDR.sendDate),
      total: firstIdx(HDR.total),
      supply: firstIdx(HDR.supply),
      vat: firstIdx(HDR.vat),
      supBiz: supStart,
      supBranch: findAfter(normH('종사업장번호'), supFrom, supEnd),
      supName: findAfter(normH('상호'), supFrom, supEnd),
      supCeo: findAfter(normH('대표자명'), supFrom, supEnd),
      supAddr: findAfter(normH('주소'), supFrom, supEnd),
      buyBiz: buyStart,
      buyBranch: findAfter(normH('종사업장번호'), buyFrom, cells.length),
      buyName: findAfter(normH('상호'), buyFrom, cells.length),
      buyCeo: findAfter(normH('대표자명'), buyFrom, cells.length),
      buyAddr: findAfter(normH('주소'), buyFrom, cells.length),
      supEmail: findAfter(HDR.supEmail, 0, cells.length),
      buyEmail1: findAfter(HDR.buyEmail1, 0, cells.length),
      buyEmail2: findAfter(HDR.buyEmail2, 0, cells.length),
      itemName: findAfter(HDR.itemName, 0, cells.length),
      columnCount: lastLabeled,
      labels,
    };
  }
  return null;
}

// ── 날짜·금액 ─────────────────────────────────────────────────────────────
/** YYYYMMDD(8자리) 또는 '' */
function ymd(v: unknown): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 20000 && v < 80000) {
    // 엑셀 날짜 일련번호
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`;
  }
  const d = digitsOf(v);
  if (d.length >= 8) return d.slice(0, 8);
  return '';
}
function fmtYmd(y: string): string {
  return y && y.length === 8 ? `${y.slice(0, 4)}-${y.slice(4, 6)}-${y.slice(6, 8)}` : y;
}
function amount(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
  const s = String(v ?? '');
  const neg = /^\s*[-△]/.test(s);
  const d = digitsOf(s);
  return d ? (neg ? -1 : 1) * Number(d) : 0;
}

// ── 레코드 추출 ───────────────────────────────────────────────────────────
export interface IssuedRecord {
  rowNo: number;
  date: string;
  issueDate: string;
  sendDate: string;
  appr: string;
  supBizRaw: string;
  buyBizRaw: string;
  supBranch: string;
  buyBranch: string;
  supName: string;
  supCeo: string;
  supAddr: string;
  buyName: string;
  buyCeo: string;
  buyAddr: string;
  supEmail: string;
  buyEmail1: string;
  buyEmail2: string;
  itemName: string;
  supply: number;
  vat: number;
  total: number;
}

const cellAt = (row: unknown[], idx: number) => (idx >= 0 && idx < row.length ? row[idx] : '');

export function extractIssuedRecords(
  aoa: unknown[][],
  hdr: HometaxHeader,
): { rows: IssuedRecord[]; skipped: number; sumBad: number } {
  const rows: IssuedRecord[] = [];
  let skipped = 0;
  let sumBad = 0;
  for (let r = hdr.row + 1; r < aoa.length; r++) {
    const c = Array.isArray(aoa[r]) ? aoa[r] : [];
    const date = ymd(cellAt(c, hdr.date));
    const appr = digitsOf(cellAt(c, hdr.appr));
    const hasParty = compact(cellAt(c, hdr.buyBiz)) || compact(cellAt(c, hdr.supBiz));
    if (!date || (!appr && !hasParty)) {
      if (c.some((v) => compact(v) !== '')) skipped++;
      continue;
    }
    const supply = amount(cellAt(c, hdr.supply));
    const vat = amount(cellAt(c, hdr.vat));
    const total = amount(cellAt(c, hdr.total));
    if (total && supply + vat !== total) sumBad++;
    rows.push({
      rowNo: r + 1,
      date,
      issueDate: ymd(cellAt(c, hdr.issueDate)),
      sendDate: ymd(cellAt(c, hdr.sendDate)),
      appr,
      supBizRaw: compact(cellAt(c, hdr.supBiz)),
      buyBizRaw: compact(cellAt(c, hdr.buyBiz)),
      supBranch: compact(cellAt(c, hdr.supBranch)),
      buyBranch: compact(cellAt(c, hdr.buyBranch)),
      supName: compact(cellAt(c, hdr.supName)),
      supCeo: compact(cellAt(c, hdr.supCeo)),
      supAddr: compact(cellAt(c, hdr.supAddr)),
      buyName: compact(cellAt(c, hdr.buyName)),
      buyCeo: compact(cellAt(c, hdr.buyCeo)),
      buyAddr: compact(cellAt(c, hdr.buyAddr)),
      supEmail: compact(cellAt(c, hdr.supEmail)),
      buyEmail1: compact(cellAt(c, hdr.buyEmail1)),
      buyEmail2: compact(cellAt(c, hdr.buyEmail2)),
      itemName: hdr.itemName >= 0 ? compact(cellAt(c, hdr.itemName)) : '',
      supply,
      vat,
      total,
    });
  }
  return { rows, skipped, sumBad };
}

// ── 방향 판별 ─────────────────────────────────────────────────────────────
export interface DirectionResult {
  direction: HometaxDirection | null;
  basis: string;
  fromTitle: HometaxDirection | null;
  fromName: HometaxDirection | null;
  titleConflict: boolean;
  companyMismatch: boolean;
  salesRows: number;
  purchaseRows: number;
}

export function directionFromText(text: string): HometaxDirection | null {
  if (/매출/.test(text)) return 'sales';
  if (/매입/.test(text)) return 'purchase';
  return null;
}

export function detectDirection(
  title: string,
  fileName: string,
  recs: Pick<IssuedRecord, 'supBizRaw' | 'buyBizRaw'>[],
  companyBizNo: string,
): DirectionResult {
  const fromTitle = directionFromText(title);
  const fromName = directionFromText(fileName);
  const co = digitsOf(companyBizNo);
  let salesRows = 0;
  let purchaseRows = 0;
  if (co) {
    for (const r of recs) {
      if (digitsOf(r.supBizRaw) === co) salesRows++;
      if (digitsOf(r.buyBizRaw) === co) purchaseRows++;
    }
  }
  const hasCompanyHit = !!co && (salesRows > 0 || purchaseRows > 0);
  let direction: HometaxDirection | null = null;
  let basis = '';
  if (hasCompanyHit) {
    direction = salesRows >= purchaseRows ? 'sales' : 'purchase';
    basis = `company-bizno (공급자 ${salesRows}행 / 공급받는자 ${purchaseRows}행)`;
  } else if (!co || (salesRows === 0 && purchaseRows === 0)) {
    direction = fromTitle || fromName;
    basis = direction
      ? `title/filename fallback (${fromTitle ? '제목' : '파일명'})`
      : 'unknown';
  }
  const textDir = fromTitle || fromName;
  const titleConflict = !!(hasCompanyHit && direction && textDir && textDir !== direction);
  const companyMismatch = !!(co && salesRows === 0 && purchaseRows === 0);
  return { direction, basis, fromTitle, fromName, titleConflict, companyMismatch, salesRows, purchaseRows };
}

// ── 파일 결과 타입 ────────────────────────────────────────────────────────
export interface HometaxTraderCols {
  name: string;
  bizNo: string;
  ceo: string;
  address: string;
  branchNo: string;
  email: string;
}

export interface HometaxFileInfo {
  fileName: string;
  sheetName: string;
  title: string;
  /** 1-based 머리글 행 */
  headerRowNumber: number;
  /** 머리글 열 수 (25 또는 33 등) */
  columnCount: number;
  rowCount: number;
  skipped: number;
  sumBad: number;
  direction: HometaxDirection | null;
  basis: string;
  salesRows: number;
  purchaseRows: number;
  titleConflict: boolean;
  companyMismatch: boolean;
  /** 처리하지 않고 차단한 파일 (타사 사업자번호 / 방향 판별 불가) */
  blocked: boolean;
  blockReason: string;
  traderCols: HometaxTraderCols | null;
}

export interface ConsolidatedClient {
  key: string;
  direction: HometaxDirection;
  /** 고유 승인번호 수 = 세금계산서 장 수 */
  invoices: number;
  /** 원본 행 수(품목 여러 줄 포함) */
  sourceRowCount: number;
  firstDate: string;
  lastDate: string;
  name: string;
  ceo: string;
  address: string;
  email: string;
  emailFilledFrom: string | null;
  branchNo: string;
  taxKind: TaxIdKind;
  /** 사업자 10자리 / 주민 13자리 전체 — 가림이면 '' */
  bizNo: string;
  idDisplay: string;
  idVisible: string;
  idMasked: boolean;
  supplyTotal: number;
  vatTotal: number;
  totalAmount: number;
  items: string[];
  sourceRows: string[];
}

export interface HometaxIssueStats {
  rawRows: number;
  invoices: number;
  dupItemRows: number;
  clients: number;
  biz: number;
  person: number;
  masked: number;
  supplyTotal: number;
  vatTotal: number;
  totalAmount: number;
  salesInvoices: number;
  purchaseInvoices: number;
  firstDate: string;
  lastDate: string;
}

export interface HometaxWarning {
  type: 'nonHometax' | 'companyMismatch' | 'titleConflict' | 'unknownDirection';
  file?: string;
  message: string;
}

export interface HometaxParseResult {
  isHometax: true;
  files: HometaxFileInfo[];
  blockedFiles: HometaxFileInfo[];
  nonHometaxFiles: string[];
  clients: ConsolidatedClient[];
  stats: HometaxIssueStats;
  warnings: HometaxWarning[];
}

// ── 내부: 워크북 1개 파싱 ────────────────────────────────────────────────
interface ParsedFileInternal {
  info: HometaxFileInfo;
  records: IssuedRecord[];
  direction: HometaxDirection | null;
}

function traderColsOf(hdr: HometaxHeader, direction: HometaxDirection | null): HometaxTraderCols | null {
  if (!direction) return null;
  const isSales = direction === 'sales';
  const lab = (idx: number) => (idx >= 0 ? `${hometaxColumnLetter(idx)} · ${hdr.labels[idx] || ''}`.trim() : '');
  if (isSales) {
    const e1 = lab(hdr.buyEmail1);
    const e2 = lab(hdr.buyEmail2);
    return {
      name: lab(hdr.buyName),
      bizNo: lab(hdr.buyBiz),
      ceo: lab(hdr.buyCeo),
      address: lab(hdr.buyAddr),
      branchNo: lab(hdr.buyBranch),
      email: e1 ? `${e1}${e2 ? ` → 없으면 ${e2}` : ''}` : e2,
    };
  }
  return {
    name: lab(hdr.supName),
    bizNo: lab(hdr.supBiz),
    ceo: lab(hdr.supCeo),
    address: lab(hdr.supAddr),
    branchNo: lab(hdr.supBranch),
    email: lab(hdr.supEmail),
  };
}

function parseWorkbookIssued(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string,
  companyBizNo: string,
  companyName: string,
): ParsedFileInternal | null {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  } catch {
    return null;
  }
  for (const sn of wb.SheetNames) {
    const ws = wb.Sheets[sn];
    if (!ws) continue;
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true, blankrows: true });
    const hdr = detectHometaxIssuedList(aoa);
    if (!hdr) continue;

    const titleRow = aoa.slice(0, hdr.row)
      .map((r) => (Array.isArray(r) ? r.map(compact).filter(Boolean).join(' ') : ''))
      .find((s) => /목록\s*조회/.test(s) || /매출|매입/.test(s)) || '';
    const { rows, skipped, sumBad } = extractIssuedRecords(aoa, hdr);
    const dir = detectDirection(titleRow, fileName, rows, companyBizNo);
    const co = digitsOf(companyBizNo);
    let blocked = false;
    let blockReason = '';
    if (dir.companyMismatch) {
      blocked = true;
      const who = companyName ? `${companyName}(${formatBizNo10(co)})` : `${formatBizNo10(co)}`;
      blockReason = `이 파일의 공급자/공급받는자 번호가 ${who}와 달라요 — 다른 회사(타사) 파일이에요`;
    } else if (!dir.direction) {
      blocked = true;
      blockReason = '매출/매입 방향을 판별할 수 없어요 — 회사 사업자등록번호가 비어 있어요';
    }
    const info: HometaxFileInfo = {
      fileName,
      sheetName: sn,
      title: titleRow,
      headerRowNumber: hdr.row + 1,
      columnCount: hdr.columnCount,
      rowCount: rows.length,
      skipped,
      sumBad,
      direction: dir.direction,
      basis: dir.basis,
      salesRows: dir.salesRows,
      purchaseRows: dir.purchaseRows,
      titleConflict: dir.titleConflict,
      companyMismatch: dir.companyMismatch,
      blocked,
      blockReason,
      traderCols: blocked ? null : traderColsOf(hdr, dir.direction),
    };
    return { info, records: rows, direction: blocked ? null : dir.direction };
  }
  return null;
}

// ── 승인번호 중복 제거 + 거래처 통합 ────────────────────────────────────
interface TraderRecord extends IssuedRecord {
  direction: HometaxDirection;
  file: string;
  trader: {
    taxRaw: string;
    branch: string;
    name: string;
    ceo: string;
    addr: string;
    email1: string;
    email2: string;
  };
  tax: ParsedTaxId;
  /** 같은 승인번호로 합쳐진 품목 줄 수(원본 행 수 - 1) */
  extraItemRows: number;
  /** 원본 행 위치들 (첫 행 + 합쳐진 품목 행들) */
  sourceRefs: string[];
}

function consolidateParsedFiles(parsedFiles: ParsedFileInternal[]): {
  clients: ConsolidatedClient[];
  stats: HometaxIssueStats;
} {
  const recs: TraderRecord[] = [];
  let dupApprovals = 0;
  const seenAppr = new Map<string, TraderRecord>();
  let rawRows = 0;
  let salesInvoices = 0;
  let purchaseInvoices = 0;

  for (const f of parsedFiles) {
    if (!f.direction) continue;
    rawRows += f.records.length;
    const isSales = f.direction === 'sales';
    for (const r of f.records) {
      const apprKey = `${f.direction}|${r.appr}`;
      const ref = `${f.info.fileName}#${r.rowNo}`;
      const prev = r.appr ? seenAppr.get(apprKey) : undefined;
      if (prev) {
        // 품목이 여러 줄이면 같은 승인번호로 여러 행 — 1건으로 합치고 행 수만 센다
        dupApprovals++;
        prev.extraItemRows++;
        prev.sourceRefs.push(ref);
        continue;
      }
      if (r.appr) {
        if (isSales) salesInvoices++; else purchaseInvoices++;
      } else if (isSales) salesInvoices++; else purchaseInvoices++;
      const taxRaw = isSales ? r.buyBizRaw : r.supBizRaw;
      const rec: TraderRecord = {
        ...r,
        direction: f.direction,
        file: f.info.fileName,
        trader: isSales
          ? {
              taxRaw, branch: r.buyBranch, name: r.buyName, ceo: r.buyCeo, addr: r.buyAddr,
              email1: r.buyEmail1, email2: r.buyEmail2,
            }
          : {
              taxRaw, branch: r.supBranch, name: r.supName, ceo: r.supCeo, addr: r.supAddr,
              email1: r.supEmail, email2: '',
            },
        tax: parseTaxId(taxRaw),
        extraItemRows: 0,
        sourceRefs: [ref],
      };
      recs.push(rec);
      if (r.appr) seenAppr.set(apprKey, rec);
    }
  }

  const groups = new Map<string, TraderRecord[]>();
  for (const rec of recs) {
    const t = rec.tax;
    let idKey: string;
    if (t.kind === 'biz') idKey = `b:${t.digits}`;
    else if (t.kind === 'person') idKey = `p:${t.digits}`;
    else if (t.kind === 'personMasked') {
      idKey = `m:${t.visible}:${normName(rec.trader.name) || normName(rec.trader.ceo)}`;
    } else {
      idKey = `x:${normName(rec.trader.name)}:${normName(rec.trader.ceo)}:${normName(rec.trader.addr)}`;
    }
    const key = `${rec.direction}|${idKey}|${digitsOf(rec.trader.branch) || '0'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(rec);
  }

  const clients: ConsolidatedClient[] = [];
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) =>
      (b.date + b.sendDate + String(b.rowNo).padStart(6, '0'))
        .localeCompare(a.date + a.sendDate + String(a.rowNo).padStart(6, '0')),
    );
    const latest = sorted[0];
    const pick = (fn: (r: TraderRecord) => string) => {
      for (const r of sorted) { const v = fn(r); if (v) return v; }
      return '';
    };
    const t = latest.tax;
    const latestEmailFilled = latest.trader.email1 || latest.trader.email2;
    let email = '';
    for (const r of sorted) {
      const v = r.trader.email1 || r.trader.email2;
      if (v) { email = v; break; }
    }
    const latestRowHasEmail = !!latestEmailFilled;
    const emailFilledFrom = email && !latestRowHasEmail ? '이전 행 값으로 보충' : null;
    clients.push({
      key,
      direction: latest.direction,
      invoices: list.length,
      sourceRowCount: list.reduce((a, r) => a + r.sourceRefs.length, 0),
      sourceRows: list.flatMap((r) => r.sourceRefs),
      firstDate: fmtYmd(list.map((r) => r.date).sort()[0] || ''),
      lastDate: fmtYmd(latest.date),
      name: pick((r) => r.trader.name),
      ceo: pick((r) => r.trader.ceo),
      address: pick((r) => r.trader.addr),
      email,
      emailFilledFrom,
      branchNo: digitsOf(latest.trader.branch) || '',
      taxKind: t.kind,
      bizNo: t.kind === 'biz' || t.kind === 'person' ? t.digits : '',
      idDisplay: t.display,
      idVisible: t.visible,
      idMasked: t.masked,
      supplyTotal: list.reduce((a, r) => a + r.supply, 0),
      vatTotal: list.reduce((a, r) => a + r.vat, 0),
      totalAmount: list.reduce((a, r) => a + r.total, 0),
      items: [...new Set(list.map((r) => r.itemName).filter(Boolean))],
    });
  }

  const dates = clients.flatMap((c) => [c.firstDate, c.lastDate]).filter(Boolean).sort();
  const stats: HometaxIssueStats = {
    rawRows,
    invoices: recs.length,
    dupItemRows: dupApprovals,
    clients: clients.length,
    biz: clients.filter((c) => c.taxKind === 'biz').length,
    person: clients.filter((c) => c.taxKind === 'person').length,
    masked: clients.filter((c) => c.taxKind === 'personMasked').length,
    supplyTotal: clients.reduce((a, c) => a + c.supplyTotal, 0),
    vatTotal: clients.reduce((a, c) => a + c.vatTotal, 0),
    totalAmount: clients.reduce((a, c) => a + c.totalAmount, 0),
    salesInvoices,
    purchaseInvoices,
    firstDate: dates[0] || '',
    lastDate: dates[dates.length - 1] || '',
  };
  return { clients, stats };
}

const EMPTY_STATS: HometaxIssueStats = {
  rawRows: 0, invoices: 0, dupItemRows: 0, clients: 0, biz: 0, person: 0, masked: 0,
  supplyTotal: 0, vatTotal: 0, totalAmount: 0, salesInvoices: 0, purchaseInvoices: 0,
  firstDate: '', lastDate: '',
};

// ── 다중 파일 → 통합 결과 ────────────────────────────────────────────────
export interface HometaxFileInput {
  fileName: string;
  buffer: ArrayBuffer | Uint8Array;
}

/**
 * 여러 파일(분할 .xls/.xlsx)을 한 번에 읽어 홈택스 발급목록인지 판정하고 통합한다.
 * 홈택스 발급목록이 하나도 없으면 null (호출부는 기존 일반 엑셀 파싱으로 폴백).
 */
export function parseHometaxIssuedBuffers(
  inputs: HometaxFileInput[],
  companyBizNo: string,
  companyName = '',
): HometaxParseResult | null {
  const parsedFiles: ParsedFileInternal[] = [];
  const files: HometaxFileInfo[] = [];
  const nonHometaxFiles: string[] = [];
  const warnings: HometaxWarning[] = [];

  for (const inp of inputs) {
    const pf = parseWorkbookIssued(inp.buffer, inp.fileName, companyBizNo, companyName);
    if (!pf) { nonHometaxFiles.push(inp.fileName); continue; }
    parsedFiles.push(pf);
    files.push(pf.info);
  }
  if (parsedFiles.length === 0) return null;

  if (nonHometaxFiles.length > 0) {
    warnings.push({
      type: 'nonHometax',
      message: `홈택스 발급목록이 아닌 파일 ${nonHometaxFiles.length}개는 제외했어요 (${nonHometaxFiles.join(', ')})`,
    });
  }

  const blockedFiles = files.filter((f) => f.blocked);
  for (const b of blockedFiles) {
    warnings.push({
      type: b.companyMismatch ? 'companyMismatch' : 'unknownDirection',
      file: b.fileName,
      message: b.blockReason,
    });
  }

  const good = parsedFiles.filter((p) => !p.info.blocked);
  for (const g of good) {
    if (g.info.titleConflict) {
      const textDir = directionFromText(g.info.title) || directionFromText(g.info.fileName);
      const label = (d: HometaxDirection | null) => (d === 'sales' ? '매출' : d === 'purchase' ? '매입' : '?');
      warnings.push({
        type: 'titleConflict',
        file: g.info.fileName,
        message: `${g.info.fileName}: 제목·파일명은 ${label(textDir)}인데 우리 회사 사업자번호 기준으로는 ${label(g.direction)} 파일이에요 — 사업자번호 기준으로 처리했어요`,
      });
    }
  }

  const { clients, stats } = good.length > 0 ? consolidateParsedFiles(good) : { clients: [], stats: { ...EMPTY_STATS } };

  return {
    isHometax: true,
    files,
    blockedFiles,
    nonHometaxFiles,
    clients,
    stats,
    warnings,
  };
}

export async function parseHometaxIssuedFiles(
  files: { name: string; arrayBuffer: () => Promise<ArrayBuffer> }[],
  companyBizNo: string,
  companyName = '',
): Promise<HometaxParseResult | null> {
  const inputs: HometaxFileInput[] = [];
  for (const f of files) {
    inputs.push({ fileName: f.name, buffer: await f.arrayBuffer() });
  }
  return parseHometaxIssuedBuffers(inputs, companyBizNo, companyName);
}

// ── 통합 거래처 → 화면/매칭용 원시 행 ───────────────────────────────────
export interface HometaxRawRow {
  name: string;
  bizNo: string;
  ceo: string;
  email: string;
  address: string;
  uptae: string;
  jongmok: string;
  branchNo: string;
  elevatorNo: string;
}

/** 가림 주민번호는 bizNo='' (biz_no에 절대 저장하지 않음) · 업태/종목/승강기번호는 원본에 없음 */
export function consolidatedToRawRow(c: ConsolidatedClient): HometaxRawRow {
  return {
    name: c.name,
    bizNo: c.taxKind === 'biz' || c.taxKind === 'person' ? c.bizNo : '',
    ceo: c.ceo,
    email: c.email,
    address: c.address,
    uptae: '',
    jongmok: '',
    branchNo: c.branchNo,
    elevatorNo: '',
  };
}
