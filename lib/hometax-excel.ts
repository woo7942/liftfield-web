// lib/hometax-excel.ts
// ─────────────────────────────────────────────────────────────────────────
//  홈택스 전자세금계산서 일괄발급 엑셀(엑셀업로드양식) 생성 — 브라우저 전용, 서버 전송 0건
//
//  · 국세청 홈택스 「전자세금계산서 일괄발급」 업로드 양식 그대로 59열(A~BG)
//      - 시트명: 엑셀업로드양식
//      - 1~4행 안내문 · 5행 머리글 · 6행 공백 · 7행부터 데이터(한 줄에 한 장)
//      - 수식 없이 값만 기록
//  · 사업자등록번호: 하이픈 제거 후 숫자만 (공급자 10자리 / 공급받는자 10자리 또는 13자리)
//  · 금액 기본값(합계금액 기준): 공급가액 = Math.round(합계 / 1.1), 세액 = 합계 - 공급가액
//      → 공급가액 + 세액 === 견적 합계(1,000원 미만 절사) 항상 일치
//  · 품목 기본값(상세 최대 4줄): 자재 각 줄 + 마지막 줄 "직접인건비 및 제경비"
//      → 4줄 초과 시 앞 3줄 유지 + 4번째 줄 "외 N건" 합산(수량 1, 단가 = 합산 공급가액)
//      → 품목별 공급가액·세액의 합이 T열·U열과 항상 일치
// ─────────────────────────────────────────────────────────────────────────
import * as XLSX from 'xlsx';

export const HOMETAX_SHEET_NAME = '엑셀업로드양식';
export const HOMETAX_HEADER_ROW = 5;
export const HOMETAX_DATA_START_ROW = 7;
export const HOMETAX_COLUMN_COUNT = 59; // A ~ BG
export const HOMETAX_MAX_ROWS_PER_FILE = 100;

export type HometaxAmountBasis = 'total' | 'supply';
export type HometaxItemStyle = 'detail' | 'summary';
export type HometaxDateBasis = 'today' | 'quote' | 'monthend';
export type HometaxReceiptMode = 'auto' | '01' | '02';

export interface HometaxOptions {
  /** total = 합계금액 기준(기본) · supply = 견적 공급가액 그대로 */
  amountBasis: HometaxAmountBasis;
  /** detail = 상세 최대 4줄(기본) · summary = 1줄 요약 */
  itemStyle: HometaxItemStyle;
  /** today = 오늘(KST, 기본) · quote = 견적일 · monthend = 이번 달 말일 */
  dateBasis: HometaxDateBasis;
  /** auto = payment_confirmed ? '01' 영수 : '02' 청구 (기본) */
  receiptMode: HometaxReceiptMode;
}

export const HOMETAX_DEFAULT_OPTIONS: HometaxOptions = {
  amountBasis: 'total',
  itemStyle: 'detail',
  dateBasis: 'today',
  receiptMode: 'auto',
};

// ── 5행 머리글 (59열 A~BG) ───────────────────────────────────────────────
const ITEM_LABELS = ['일자', '품목', '규격', '수량', '단가', '공급가액', '세액', '비고'];
const ITEM_HEADERS: string[] = [];
for (let i = 1; i <= 4; i++) {
  for (const l of ITEM_LABELS) ITEM_HEADERS.push(`품목${i} ${l}`);
}

export const HOMETAX_HEADERS: string[] = [
  '종류',
  '작성일자',
  '공급자 등록번호',
  '공급자 종사업장번호',
  '공급자 상호',
  '공급자 성명',
  '공급자 사업장주소',
  '공급자 업태',
  '공급자 종목',
  '공급자 이메일',
  '공급받는자 등록번호',
  '공급받는자 종사업장번호',
  '공급받는자 상호',
  '공급받는자 성명',
  '공급받는자 사업장주소',
  '공급받는자 업태',
  '공급받는자 종목',
  '공급받는자 이메일1',
  '공급받는자 이메일2',
  '공급가액',
  '세액',
  '비고',
  ...ITEM_HEADERS, // 32칸 (W~BB)
  '현금',
  '수표',
  '어음',
  '외상미수금',
  '영수/청구',
];

if (HOMETAX_HEADERS.length !== HOMETAX_COLUMN_COUNT) {
  // 개발 중 스키마가 어긋나면 빌드/런타임에서 바로 드러나게 한다
  throw new Error(`홈택스 양식 머리글 수가 ${HOMETAX_HEADERS.length}개입니다 (59개여야 함)`);
}

// 1~4행 안내문 (수식 금지 · 값만)
export const HOMETAX_GUIDE_ROWS: string[] = [
  '전자세금계산서 일괄발급 엑셀업로드양식 (국세청 홈택스)',
  '※ 이 시트의 서식을 바꾸지 마세요. 5행 머리글, 7행부터 데이터를 입력합니다. 행 추가·삭제, 열 이동·삭제 금지, 수식 대신 값만 기록합니다.',
  '※ 종류: 01 일반 / 02 영세율 · 작성일자: YYYYMMDD · 등록번호: 하이픈 없이 숫자만(사업자 10자리, 개인은 주민번호 13자리) · 영수/청구: 01 영수 / 02 청구',
  '※ 한 행(한 장)에 품목은 최대 4줄까지 입력할 수 있고 품목별 공급가액·세액의 합은 T열(공급가액)·U열(세액)과 같아야 합니다. 한 파일에 최대 100건까지 올릴 수 있습니다.',
];

// ── 열 인덱스 (0부터) ────────────────────────────────────────────────────
export const HFX = {
  TYPE: 0,
  WRITE_DATE: 1,
  SUP_BIZ: 2,
  SUP_BRANCH: 3,
  SUP_NAME: 4,
  SUP_CEO: 5,
  SUP_ADDR: 6,
  SUP_UPTAE: 7,
  SUP_JONGMOK: 8,
  SUP_EMAIL: 9,
  BUY_BIZ: 10,
  BUY_BRANCH: 11,
  BUY_NAME: 12,
  BUY_CEO: 13,
  BUY_ADDR: 14,
  BUY_UPTAE: 15,
  BUY_JONGMOK: 16,
  BUY_EMAIL1: 17,
  BUY_EMAIL2: 18,
  SUPPLY: 19,
  VAT: 20,
  NOTE: 21,
  ITEM1: 22, // W
  CASH: 54, // BC
  CHECK: 55, // BD
  NOTE_PAY: 56, // BE
  RECEIVABLE: 57, // BF
  RECEIPT: 58, // BG
} as const;

// ── 숫자·사업자번호 정규화/검증 ──────────────────────────────────────────
export function normalizeBizNo(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

export function isValidSupplierBizNo(value: unknown): boolean {
  return /^\d{10}$/.test(normalizeBizNo(value));
}

/** 공급받는자: 사업자등록번호 10자리 또는 주민등록번호 13자리(외국인 9999999999999 포함) */
export function isValidBuyerTaxId(value: unknown): boolean {
  const d = normalizeBizNo(value);
  return /^\d{10}$/.test(d) || /^\d{13}$/.test(d);
}

export function isValidEmail(value: unknown): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? '').trim());
}

/** 표시용 하이픈 포맷 (10자리 사업자번호만) */
export function formatBizNo(value: unknown): string {
  const d = normalizeBizNo(value);
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
  if (d.length === 13) return `${d.slice(0, 6)}-${d.slice(6)}`;
  return String(value ?? '');
}

// ── 날짜 (KST 기준 YYYYMMDD) ─────────────────────────────────────────────
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 지금(UTC instant)을 한국시간 기준 YYYYMMDD로 */
export function kstTodayYmd(now: Date = new Date()): string {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}${pad2(k.getUTCMonth() + 1)}${pad2(k.getUTCDate())}`;
}

/** ISO 시각(timestamptz)을 한국시간 기준 YYYYMMDD로. 시간대 없는 문자열은 앞 8자리 날짜를 그대로 쓴다 */
export function isoToKstYmd(iso?: string | null): string {
  if (!iso) return kstTodayYmd();
  const s = String(iso).trim();
  if (!s) return kstTodayYmd();
  const hasTz = /(?:z|[+-]\d{2}:?\d{2})$/i.test(s);
  if (!hasTz) {
    const m = s.match(/^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})/);
    if (m) return `${m[1]}${m[2]}${m[3]}`;
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return kstTodayYmd();
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}${pad2(k.getUTCMonth() + 1)}${pad2(k.getUTCDate())}`;
}

/** 이번 달(KST) 말일 YYYYMMDD */
export function monthEndYmd(now: Date = new Date()): string {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  const y = k.getUTCFullYear();
  const m = k.getUTCMonth(); // 0-based
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}${pad2(m + 1)}${pad2(lastDay)}`;
}

export function resolveWriteDate(mode: HometaxDateBasis, quote: any, now: Date = new Date()): string {
  if (mode === 'quote') {
    const y = isoToKstYmd(quote?.created_at ?? null);
    return y || kstTodayYmd(now);
  }
  if (mode === 'monthend') return monthEndYmd(now);
  return kstTodayYmd(now);
}

// ── 금액 나누기 ──────────────────────────────────────────────────────────
/**
 * 견적 합계(1,000원 미만 절사)를 공급가액·세액으로 나눈다.
 *  · total  : 공급가액 = round(합계 / 1.1), 세액 = 합계 - 공급가액  → 합이 항상 합계와 같음
 *  · supply : 견적서의 공급가액·부가세를 그대로 사용 (합계와 몇 원 어긋날 수 있음)
 */
export function splitHometaxAmount(
  totalRaw: number,
  basis: HometaxAmountBasis,
  breakdown?: any,
): { supply: number; vat: number } {
  const total = Math.max(0, Math.round(Number(totalRaw) || 0));
  if (basis === 'supply') {
    const sRaw = Number(breakdown?.supplyAmount);
    if (Number.isFinite(sRaw) && sRaw > 0) {
      const supply = Math.round(sRaw);
      const vRaw = Number(breakdown?.vat);
      const vat = Number.isFinite(vRaw) && vRaw >= 0 ? Math.round(vRaw) : Math.round(supply * 0.1);
      return { supply, vat };
    }
  }
  const supply = Math.round(total / 1.1);
  return { supply, vat: total - supply };
}

// ── 품목 줄 ──────────────────────────────────────────────────────────────
export interface HometaxItemLine {
  date: string;
  name: string;
  spec: string;
  qty: number;
  unitPrice: number;
  amount: number;
  tax: number;
  note: string;
}

interface RawLine {
  name: string;
  spec: string;
  qty: number;
  unitPrice: number;
  amount: number;
}

const ETC_ITEM_NAME = '직접인건비 및 제경비';

function buildDetailedRawLines(quote: any, supply: number): RawLine[] {
  const items = quote?.items || {};
  const mats: any[] = Array.isArray(items.materials) ? items.materials : [];
  const lines: RawLine[] = [];
  for (const m of mats) {
    const name = String(m?.name ?? '').trim();
    const qty = Number(m?.qty) || 0;
    const unitPrice = Number(m?.unit_price) || 0;
    const amount = Math.round(qty * unitPrice);
    if (!name && amount === 0) continue;
    lines.push({ name: name || '자재', spec: String(m?.unit ?? '').trim() || '-', qty, unitPrice, amount });
  }
  const matsSum = lines.reduce((a, l) => a + l.amount, 0);
  let etc = supply - matsSum;
  if (etc < 0) {
    // 자재 합계가 공급가액을 넘는 예외 — 큰 줄부터 깎아서 합계를 맞춘다
    let excess = -etc;
    const sorted = [...lines].sort((a, b) => b.amount - a.amount);
    for (const l of sorted) {
      if (excess <= 0) break;
      const cut = Math.min(Math.max(l.amount, 0), excess);
      l.amount -= cut;
      excess -= cut;
    }
    etc = 0;
  }
  const kept = lines.filter((l) => l.amount > 0 || l.name);
  if (etc > 0 || kept.length === 0) {
    kept.push({ name: ETC_ITEM_NAME, spec: '-', qty: 1, unitPrice: etc, amount: etc });
  }
  return kept;
}

function buildSummaryRawLines(quote: any, supply: number): RawLine[] {
  const items = quote?.items || {};
  const rawTitle = String(items.title || quote?.title || '').trim();
  const title = rawTitle.replace(/^\[.+?\]\s*/, '').trim() || '공사비 일체';
  return [{ name: title, spec: '-', qty: 1, unitPrice: supply, amount: supply }];
}

/**
 * 품목 줄 생성 (최대 4줄로 접고 세액을 배분해 합이 T·U와 항상 일치)
 */
export function buildHometaxItemLines(
  quote: any,
  supply: number,
  vat: number,
  writeDate: string,
  style: HometaxItemStyle,
): { items: HometaxItemLine[]; rawCount: number; mergedCount: number } {
  const items = quote?.items || {};
  const vatRateRaw = Number(items?.rates?.vat);
  const vatRate = Number.isFinite(vatRateRaw) && vatRateRaw >= 0 ? vatRateRaw : 0.1;

  const raw = style === 'summary' ? buildSummaryRawLines(quote, supply) : buildDetailedRawLines(quote, supply);
  const rawCount = raw.length;

  let packed: RawLine[];
  let mergedCount = 0;
  if (raw.length <= 4) {
    packed = raw;
  } else {
    const head = raw.slice(0, 3);
    const rest = raw.slice(3);
    mergedCount = rest.length;
    const restAmount = rest.reduce((a, l) => a + l.amount, 0);
    packed = [...head, { name: `외 ${rest.length}건`, spec: '-', qty: 1, unitPrice: restAmount, amount: restAmount }];
  }

  const out: HometaxItemLine[] = packed.map((p) => ({
    date: writeDate,
    name: p.name,
    spec: p.spec || '-',
    qty: p.qty,
    unitPrice: p.unitPrice,
    amount: p.amount,
    tax: 0,
    note: '',
  }));

  // 줄별 세액 = round(공급가액 × 부가세율), 마지막 줄은 잔액 보정 → 세액 합 === vat
  let acc = 0;
  for (let i = 0; i < out.length - 1; i++) {
    const t = Math.round(out[i].amount * vatRate);
    out[i].tax = t;
    acc += t;
  }
  if (out.length) out[out.length - 1].tax = vat - acc;

  return { items: out, rawCount, mergedCount };
}

// ── 누락 항목 점검 ───────────────────────────────────────────────────────
export interface BuyerDraft {
  key: string; // sites.id 또는 quote:<id>
  siteId: string | null;
  name: string;
  bizNo: string;
  branchNo: string;
  ceo: string;
  address: string;
  uptae: string;
  jongmok: string;
  email: string;
  quoteIds: string[];
  quoteCount: number;
  requiredMissing: string[];
  recommendedMissing: string[];
}

export interface SupplierDraft {
  companyId: string | null;
  name: string;
  bizNo: string;
  branchNo: string;
  ceo: string;
  address: string;
  uptae: string;
  jongmok: string;
  email: string;
  requiredMissing: string[];
  recommendedMissing: string[];
}

export interface HometaxMissingSummary {
  buyers: BuyerDraft[];
  supplier: SupplierDraft;
  hasRequired: boolean;
  hasRecommended: boolean;
  hasMissing: boolean;
}

export function buyerRequiredMissing(b: Pick<BuyerDraft, 'name' | 'bizNo' | 'ceo'>): string[] {
  const out: string[] = [];
  if (!b.name.trim()) out.push('상호');
  if (!isValidBuyerTaxId(b.bizNo)) out.push('사업자등록번호');
  if (!b.ceo.trim()) out.push('대표자 성명');
  return out;
}

export function buyerRecommendedMissing(b: Pick<BuyerDraft, 'email'>): string[] {
  const out: string[] = [];
  if (!isValidEmail(b.email)) out.push('이메일');
  return out;
}

export function supplierRequiredMissing(s: Pick<SupplierDraft, 'name' | 'bizNo' | 'ceo'>): string[] {
  const out: string[] = [];
  if (!s.name.trim()) out.push('상호');
  if (!isValidSupplierBizNo(s.bizNo)) out.push('사업자등록번호');
  if (!s.ceo.trim()) out.push('대표자 성명');
  return out;
}

export function supplierRecommendedMissing(s: Pick<SupplierDraft, 'uptae' | 'jongmok' | 'email'>): string[] {
  const out: string[] = [];
  if (!s.uptae.trim()) out.push('업태');
  if (!s.jongmok.trim()) out.push('종목');
  if (!isValidEmail(s.email)) out.push('이메일');
  return out;
}

/** 선택한 견적들의 공급자·공급받는자 정보를 모아 누락 항목을 점검한다 */
export function collectHometaxMissing(
  quotes: any[],
  sitesById: Record<string, any>,
  company: any,
): HometaxMissingSummary {
  const groups = new Map<string, { key: string; siteId: string | null; quoteIds: string[]; site: any; items: any }>();
  for (const q of quotes) {
    const key = q?.site_id ? String(q.site_id) : `quote:${q?.id}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        siteId: q?.site_id ? String(q.site_id) : null,
        quoteIds: [],
        site: sitesById[key] || sitesById[q?.site_id] || null,
        items: q?.items || {},
      });
    }
    groups.get(key)!.quoteIds.push(q.id);
  }

  const buyers: BuyerDraft[] = [];
  for (const g of groups.values()) {
    const s = g.site || {};
    // 홈택스 세금계산서 '상호' 칸은 표시 라벨이 아니라 필수 법정 항목 — displaySiteName 방어 문구를 넣지 않고
    // 비면 빈 값으로 두어 buyerRequiredMissing('상호') 경고 → 사용자가 수정 입력하게 한다.
    const name = String(s.site_name || s.name || g.items.site_name || '').trim();
    const draft: BuyerDraft = {
      key: g.key,
      siteId: g.siteId,
      name,
      bizNo: normalizeBizNo(s.biz_no),
      branchNo: String(s.biz_branch_no ?? '').trim(),
      ceo: String(s.biz_ceo ?? '').trim(),
      address: String(s.address || g.items.site_address || '').trim(),
      uptae: String(s.biz_uptae ?? '').trim(),
      jongmok: String(s.biz_jongmok ?? '').trim(),
      email: String(s.biz_email ?? '').trim(),
      quoteIds: g.quoteIds,
      quoteCount: g.quoteIds.length,
      requiredMissing: [],
      recommendedMissing: [],
    };
    draft.requiredMissing = buyerRequiredMissing(draft);
    draft.recommendedMissing = buyerRecommendedMissing(draft);
    buyers.push(draft);
  }

  const supplier: SupplierDraft = {
    companyId: company?.id ? String(company.id) : null,
    name: String(company?.company_name ?? '').trim(),
    bizNo: normalizeBizNo(company?.biz_no),
    branchNo: String(company?.branch_no ?? '').trim(),
    ceo: String(company?.ceo_name ?? '').trim(),
    address: String(company?.address ?? '').trim(),
    uptae: String(company?.uptae ?? '').trim(),
    jongmok: String(company?.jongmok ?? '').trim(),
    email: String(company?.email ?? '').trim(),
    requiredMissing: [],
    recommendedMissing: [],
  };
  supplier.requiredMissing = supplierRequiredMissing(supplier);
  supplier.recommendedMissing = supplierRecommendedMissing(supplier);

  const hasRequired = buyers.some((b) => b.requiredMissing.length > 0) || supplier.requiredMissing.length > 0;
  const hasRecommended = buyers.some((b) => b.recommendedMissing.length > 0) || supplier.recommendedMissing.length > 0;
  return { buyers, supplier, hasRequired, hasRecommended, hasMissing: hasRequired || hasRecommended };
}

// ── 행 만들기 ────────────────────────────────────────────────────────────
export interface HometaxRowMeta {
  quoteId: string;
  title: string;
  siteName: string;
  writeDate: string;
  receipt: '01' | '02';
  total: number;
  supply: number;
  vat: number;
  itemCount: number;
  mergedCount: number;
  items: HometaxItemLine[];
  blockers: string[];
  warnings: string[];
}

export interface HometaxRowBuild {
  row: (string | number)[];
  meta: HometaxRowMeta;
}

export interface HometaxRowInput {
  company: any;
  site: any;
  options: HometaxOptions;
  now?: Date;
}

function str(v: unknown): string {
  return String(v ?? '').trim();
}

export function buildHometaxRow(quote: any, input: HometaxRowInput): HometaxRowBuild {
  const { company, site, options } = input;
  const now = input.now || new Date();
  const items = quote?.items || {};
  const blockers: string[] = [];
  const warnings: string[] = [];

  const supplier = {
    bizNo: normalizeBizNo(company?.biz_no),
    branchNo: str(company?.branch_no),
    name: str(company?.company_name),
    ceo: str(company?.ceo_name),
    address: str(company?.address),
    uptae: str(company?.uptae),
    jongmok: str(company?.jongmok),
    email: str(company?.email),
  };
  // 홈택스 엑셀 공급받는자 상호 — 위 collectHometaxMissing 과 같은 이유로 방어 문구 없이 원본만(비면 blocker)
  const siteName = str(site?.site_name || site?.name || items.site_name).replace(/\s*귀중$/, '');
  const buyer = {
    bizNo: normalizeBizNo(site?.biz_no),
    branchNo: str(site?.biz_branch_no),
    name: siteName,
    ceo: str(site?.biz_ceo),
    address: str(site?.address || items.site_address),
    uptae: str(site?.biz_uptae),
    jongmok: str(site?.biz_jongmok),
    email1: str(site?.biz_email || site?.email),
    email2: site?.biz_email && site?.email && str(site.biz_email) !== str(site.email) ? str(site.email) : '',
  };

  if (!isValidSupplierBizNo(supplier.bizNo)) blockers.push('공급자 사업자등록번호(10자리)');
  if (!supplier.name) blockers.push('공급자 상호');
  if (!supplier.ceo) blockers.push('공급자 대표자 성명');
  if (!isValidBuyerTaxId(buyer.bizNo)) blockers.push('공급받는자 사업자등록번호');
  if (!buyer.name) blockers.push('공급받는자 상호');
  if (!buyer.ceo) blockers.push('공급받는자 대표자 성명');

  if (!supplier.uptae || !supplier.jongmok || !isValidEmail(supplier.email)) {
    warnings.push('공급자 업태·종목·이메일 중 비어 있는 항목이 있어요 (권장)');
  }
  if (!isValidEmail(buyer.email1)) warnings.push('공급받는자 이메일이 비어 있어요 (권장)');

  const totalRaw = Math.round(Number(quote?.amount) || Number(items?.breakdown?.total) || 0);
  const total = Math.max(0, totalRaw);
  const { supply, vat } = splitHometaxAmount(total, options.amountBasis, items?.breakdown);
  if (options.amountBasis === 'supply') {
    const diff = supply + vat - total;
    if (diff !== 0) warnings.push(`견적 공급가액 기준: 공급가액+세액(${(supply + vat).toLocaleString('ko-KR')})이 견적 합계(${total.toLocaleString('ko-KR')})와 ${Math.abs(diff).toLocaleString('ko-KR')}원 달라요`);
  }

  const writeDate = resolveWriteDate(options.dateBasis, quote, now);
  const receipt: '01' | '02' =
    options.receiptMode === 'auto' ? (quote?.payment_confirmed ? '01' : '02') : options.receiptMode;

  const built = buildHometaxItemLines(quote, supply, vat, writeDate, options.itemStyle);
  if (built.mergedCount > 0) {
    warnings.push(`품목 ${built.rawCount}줄 → 앞 3줄 유지 + 4번째 줄 "외 ${built.mergedCount}건" 합산`);
  }

  const cells: (string | number)[] = new Array(HOMETAX_COLUMN_COUNT).fill('');
  cells[HFX.TYPE] = '01'; // 일반
  cells[HFX.WRITE_DATE] = writeDate;
  cells[HFX.SUP_BIZ] = supplier.bizNo;
  cells[HFX.SUP_BRANCH] = supplier.branchNo;
  cells[HFX.SUP_NAME] = supplier.name;
  cells[HFX.SUP_CEO] = supplier.ceo;
  cells[HFX.SUP_ADDR] = supplier.address;
  cells[HFX.SUP_UPTAE] = supplier.uptae;
  cells[HFX.SUP_JONGMOK] = supplier.jongmok;
  cells[HFX.SUP_EMAIL] = supplier.email;
  cells[HFX.BUY_BIZ] = buyer.bizNo;
  cells[HFX.BUY_BRANCH] = buyer.branchNo;
  cells[HFX.BUY_NAME] = buyer.name;
  cells[HFX.BUY_CEO] = buyer.ceo;
  cells[HFX.BUY_ADDR] = buyer.address;
  cells[HFX.BUY_UPTAE] = buyer.uptae;
  cells[HFX.BUY_JONGMOK] = buyer.jongmok;
  cells[HFX.BUY_EMAIL1] = buyer.email1;
  cells[HFX.BUY_EMAIL2] = buyer.email2;
  cells[HFX.SUPPLY] = supply;
  cells[HFX.VAT] = vat;
  cells[HFX.NOTE] = String(items?.remarks ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

  for (let i = 0; i < 4; i++) {
    const it = built.items[i];
    if (!it) break;
    const b = HFX.ITEM1 + i * 8;
    cells[b] = it.date;
    cells[b + 1] = it.name;
    cells[b + 2] = it.spec;
    cells[b + 3] = it.qty;
    cells[b + 4] = it.unitPrice;
    cells[b + 5] = it.amount;
    cells[b + 6] = it.tax;
    cells[b + 7] = it.note;
  }
  // BC~BF (현금/수표/어음/외상미수금)는 비워 둔다
  cells[HFX.RECEIPT] = receipt;

  return {
    row: cells,
    meta: {
      quoteId: String(quote?.id ?? ''),
      title: str(items?.title || quote?.title),
      siteName,
      writeDate,
      receipt,
      total,
      supply,
      vat,
      itemCount: built.rawCount,
      mergedCount: built.mergedCount,
      items: built.items,
      blockers,
      warnings,
    },
  };
}

export interface HometaxBuildResult {
  results: HometaxRowBuild[];
  rows: (string | number)[][];
  count: number;
  supplyTotal: number;
  vatTotal: number;
  writeDate: string;
  warnings: string[];
  blockers: string[];
}

export interface HometaxBuildInput {
  quotes: any[];
  sitesById: Record<string, any>;
  company: any;
  options: HometaxOptions;
  now?: Date;
}

export function buildHometaxRows(input: HometaxBuildInput): HometaxBuildResult {
  const now = input.now || new Date();
  const results = input.quotes.map((q) => {
    const site = input.sitesById[q?.site_id] || input.sitesById[`quote:${q?.id}`] || null;
    return buildHometaxRow(q, { company: input.company, site, options: input.options, now });
  });
  const warnings: string[] = [];
  if (results.length > HOMETAX_MAX_ROWS_PER_FILE) {
    warnings.push(
      `선택한 ${results.length}건은 한 파일 기준(${HOMETAX_MAX_ROWS_PER_FILE}건)을 넘어요. 홈택스 100건 초과 대량 양식은 별도 메뉴·양식을 쓰거나 나눠서 받으세요.`,
    );
  }
  const blockers = Array.from(new Set(results.flatMap((r) => r.meta.blockers)));
  return {
    results,
    rows: results.map((r) => r.row),
    count: results.length,
    supplyTotal: results.reduce((a, r) => a + r.meta.supply, 0),
    vatTotal: results.reduce((a, r) => a + r.meta.vat, 0),
    writeDate: results[0]?.meta.writeDate || kstTodayYmd(now),
    warnings,
    blockers,
  };
}

// ── 시트·통합문서 ────────────────────────────────────────────────────────
export function buildHometaxSheetAoa(rows: (string | number)[][]): (string | number)[][] {
  const aoa: (string | number)[][] = [];
  for (const g of HOMETAX_GUIDE_ROWS) aoa.push([g]); // 1~4행
  aoa.push(HOMETAX_HEADERS.slice()); // 5행 머리글
  aoa.push([]); // 6행 공백
  for (const r of rows) aoa.push(r.slice()); // 7행부터 데이터
  return aoa;
}

export function buildHometaxWorkbook(rows: (string | number)[][]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(buildHometaxSheetAoa(rows));
  ws['!cols'] = HOMETAX_HEADERS.map((_, i) => ({ wch: i < 2 ? 12 : i >= 19 && i <= 20 ? 14 : 16 }));
  XLSX.utils.book_append_sheet(wb, ws, HOMETAX_SHEET_NAME);
  return wb;
}

export function hometaxFileName(writeDateYmd: string): string {
  return `홈택스_일괄발급_${writeDateYmd || kstTodayYmd()}.xlsx`;
}

/** 브라우저에서 .xlsx 파일을 만들어 바로 내려받는다 (서버 전송 없음) */
export function downloadHometaxExcel(input: HometaxBuildInput): HometaxBuildResult & { filename: string } {
  const built = buildHometaxRows(input);
  if (built.count === 0) throw new Error('다운로드할 견적이 없습니다.');
  if (built.blockers.length > 0) {
    throw new Error(`필수 항목이 비어 있어 엑셀을 만들 수 없습니다: ${built.blockers.join(', ')}`);
  }
  const wb = buildHometaxWorkbook(built.rows);
  const filename = hometaxFileName(built.writeDate);
  XLSX.writeFile(wb, filename, { compression: true });
  return { ...built, filename };
}

// ── DB 컬럼 미적용(42703) 안전 감지 ──────────────────────────────────────
/** PostgREST/Postgres "컬럼 없음" 오류인지 (42703 · PGRST204 · schema cache) */
export function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const text = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  if (code === '42703' || code === 'PGRST204') return true;
  return /could not find .*column|column .* does not exist|schema cache/i.test(text);
}

// ══════════════════════════════════════════════════════════════════════════
//  월보수료 일괄 작성 — /team-sites 관리자 전용 (홈택스 59열 양식 그대로)
//  · 기본값 VAT 포함: 월보수료 = 합계금액 → 공급가액 = round(합계 / 1.1), 세액 = 합계 − 공급가액
//  · VAT 별도: 월보수료 = 공급가액, 세액 = round(공급가액 × 0.1), 합계 = 공급가액 + 세액
//  · 품목 1줄: "YYYY년 M월 승강기 유지보수료" (수량 1 · 단가 = 공급가액)
//  · 100건 단위 자동 분할 (1ofN ~ NofN)
// ══════════════════════════════════════════════════════════════════════════
export type MonthlyVatMode = 'included' | 'excluded';

export interface MonthlyFeeOptions {
  /** 대상 연도 (예: 2026) */
  year: number;
  /** 대상 월 1~12 */
  month: number;
  /** 작성일자 YYYYMMDD */
  writeDate: string;
  /** 01 영수 · 02 청구 */
  receipt: '01' | '02';
  /** included = 월보수료를 부가세 포함 합계로 봄(기본) · excluded = 월보수료가 공급가액, 세액 별도 */
  vatMode: MonthlyVatMode;
  /** 품목명 (기본: YYYY년 M월 승강기 유지보수료) */
  itemName?: string;
}

export interface MonthlyFeeSiteLike {
  id: string;
  name?: string | null;
  site_name?: string | null;
  address?: string | null;
  biz_no?: string | null;
  biz_ceo?: string | null;
  biz_branch_no?: string | null;
  biz_uptae?: string | null;
  biz_jongmok?: string | null;
  biz_email?: string | null;
  email?: string | null;
  maintenance_fee?: number | string | null;
  contract_end?: string | null;
}

export function defaultMonthlyItemName(year: number, month: number): string {
  return `${year}년 ${month}월 승강기 유지보수료`;
}

/** 대상 연·월의 말일 (YYYYMMDD) */
export function monthEndYmdFor(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}${pad2(month)}${pad2(lastDay)}`;
}

/** 월보수료 → 공급가액·세액·합계 (항상 공급가액 + 세액 === 합계) */
export function monthlyFeeAmounts(feeRaw: number, vatMode: MonthlyVatMode): { supply: number; vat: number; total: number } {
  const fee = Math.max(0, Math.round(Number(feeRaw) || 0));
  if (vatMode === 'excluded') {
    const supply = fee;
    const vat = Math.round(supply * 0.1);
    return { supply, vat, total: supply + vat };
  }
  const { supply, vat } = splitHometaxAmount(fee, 'total');
  return { supply, vat, total: fee };
}

export interface MonthlyFeeRowMeta {
  siteId: string;
  siteName: string;
  fee: number;
  supply: number;
  vat: number;
  total: number;
  writeDate: string;
  receipt: '01' | '02';
  blockers: string[];
  warnings: string[];
}

export interface MonthlyFeeRowBuild {
  row: (string | number)[];
  meta: MonthlyFeeRowMeta;
}

/** 현장 1곳 → 홈택스 59열 한 줄 (월보수료 1건 = 1행) */
export function buildMonthlyFeeRow(
  site: MonthlyFeeSiteLike,
  company: any,
  options: MonthlyFeeOptions,
): MonthlyFeeRowBuild {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const supplier = {
    bizNo: normalizeBizNo(company?.biz_no),
    branchNo: str(company?.branch_no),
    name: str(company?.company_name ?? company?.name),
    ceo: str(company?.ceo_name ?? company?.ceo),
    address: str(company?.address),
    uptae: str(company?.uptae),
    jongmok: str(company?.jongmok),
    email: str(company?.email),
  };
  const siteName = str(site?.name ?? site?.site_name).replace(/\s*귀중$/, '');
  const buyer = {
    bizNo: normalizeBizNo(site?.biz_no),
    branchNo: str(site?.biz_branch_no),
    name: siteName,
    ceo: str(site?.biz_ceo),
    address: str(site?.address),
    uptae: str(site?.biz_uptae),
    jongmok: str(site?.biz_jongmok),
    email1: str(site?.biz_email || site?.email),
    email2: site?.biz_email && site?.email && str(site.biz_email) !== str(site.email) ? str(site.email) : '',
  };

  if (!isValidSupplierBizNo(supplier.bizNo)) blockers.push('공급자 사업자등록번호(10자리)');
  if (!supplier.name) blockers.push('공급자 상호');
  if (!supplier.ceo) blockers.push('공급자 대표자 성명');
  if (!isValidBuyerTaxId(buyer.bizNo)) blockers.push('사업자등록번호');
  if (!buyer.ceo) blockers.push('대표자');
  if (!buyer.name) blockers.push('상호');
  if (!isValidEmail(buyer.email1)) warnings.push('이메일');

  const fee = Math.max(0, Math.round(Number(site?.maintenance_fee) || 0));
  const { supply, vat, total } = monthlyFeeAmounts(fee, options.vatMode);
  const itemName = str(options.itemName) || defaultMonthlyItemName(options.year, options.month);
  const writeDate = str(options.writeDate) || kstTodayYmd();
  const receipt: '01' | '02' = options.receipt === '01' ? '01' : '02';

  const cells: (string | number)[] = new Array(HOMETAX_COLUMN_COUNT).fill('');
  cells[HFX.TYPE] = '01'; // 일반
  cells[HFX.WRITE_DATE] = writeDate;
  cells[HFX.SUP_BIZ] = supplier.bizNo;
  cells[HFX.SUP_BRANCH] = supplier.branchNo;
  cells[HFX.SUP_NAME] = supplier.name;
  cells[HFX.SUP_CEO] = supplier.ceo;
  cells[HFX.SUP_ADDR] = supplier.address;
  cells[HFX.SUP_UPTAE] = supplier.uptae;
  cells[HFX.SUP_JONGMOK] = supplier.jongmok;
  cells[HFX.SUP_EMAIL] = supplier.email;
  cells[HFX.BUY_BIZ] = buyer.bizNo;
  cells[HFX.BUY_BRANCH] = buyer.branchNo;
  cells[HFX.BUY_NAME] = buyer.name;
  cells[HFX.BUY_CEO] = buyer.ceo;
  cells[HFX.BUY_ADDR] = buyer.address;
  cells[HFX.BUY_UPTAE] = buyer.uptae;
  cells[HFX.BUY_JONGMOK] = buyer.jongmok;
  cells[HFX.BUY_EMAIL1] = buyer.email1;
  cells[HFX.BUY_EMAIL2] = buyer.email2;
  cells[HFX.SUPPLY] = supply;
  cells[HFX.VAT] = vat;
  cells[HFX.NOTE] = '';
  // 품목1 1줄 (W~AD): 일자 · 품목 · 규격 · 수량 · 단가 · 공급가액 · 세액 · 비고
  cells[HFX.ITEM1] = writeDate;
  cells[HFX.ITEM1 + 1] = itemName;
  cells[HFX.ITEM1 + 2] = '-';
  cells[HFX.ITEM1 + 3] = 1;
  cells[HFX.ITEM1 + 4] = supply;
  cells[HFX.ITEM1 + 5] = supply;
  cells[HFX.ITEM1 + 6] = vat;
  cells[HFX.ITEM1 + 7] = '';
  // BC~BF (현금/수표/어음/외상미수금) 비움
  cells[HFX.RECEIPT] = receipt;

  return {
    row: cells,
    meta: {
      siteId: String(site?.id ?? ''),
      siteName,
      fee,
      supply,
      vat,
      total,
      writeDate,
      receipt,
      blockers,
      warnings,
    },
  };
}

export interface MonthlyFeeFile {
  filename: string;
  part: number;
  totalParts: number;
  count: number;
  rows: (string | number)[][];
  results: MonthlyFeeRowBuild[];
  supplyTotal: number;
  vatTotal: number;
  totalTotal: number;
}

export interface MonthlyFeeBuildInput {
  sites: MonthlyFeeSiteLike[];
  company: any;
  options: MonthlyFeeOptions;
  /** 파일당 최대 행 (기본 100) */
  maxRowsPerFile?: number;
}

export interface MonthlyFeeBuildResult {
  files: MonthlyFeeFile[];
  count: number;
  supplyTotal: number;
  vatTotal: number;
  totalTotal: number;
  blockers: string[];
  warnings: string[];
}

/** 100건 단위 자동 분할 파일명 — 홈택스_월보수료_YYYY-MM_1ofN.xlsx (1개면 접미사 없음) */
export function monthlyFeeFileName(year: number, month: number, part: number, totalParts: number): string {
  const base = `홈택스_월보수료_${year}-${pad2(month)}`;
  return totalParts > 1 ? `${base}_${part}of${totalParts}.xlsx` : `${base}.xlsx`;
}

/** 선택한 현장들을 월보수료 59열 행으로 만들고 maxRowsPerFile(기본 100) 단위로 나눈다 */
export function buildMonthlyFeeFiles(input: MonthlyFeeBuildInput): MonthlyFeeBuildResult {
  const max = Math.max(1, Math.floor(Number(input.maxRowsPerFile) || HOMETAX_MAX_ROWS_PER_FILE));
  const results = input.sites.map((s) => buildMonthlyFeeRow(s, input.company, input.options));
  const totalParts = Math.max(1, Math.ceil(results.length / max));
  const files: MonthlyFeeFile[] = [];
  for (let p = 0; p < totalParts; p++) {
    const slice = results.slice(p * max, p * max + max);
    if (slice.length === 0) continue;
    files.push({
      filename: monthlyFeeFileName(input.options.year, input.options.month, p + 1, totalParts),
      part: p + 1,
      totalParts,
      count: slice.length,
      rows: slice.map((r) => r.row),
      results: slice,
      supplyTotal: slice.reduce((a, r) => a + r.meta.supply, 0),
      vatTotal: slice.reduce((a, r) => a + r.meta.vat, 0),
      totalTotal: slice.reduce((a, r) => a + r.meta.total, 0),
    });
  }
  const blockers = Array.from(new Set(results.flatMap((r) => r.meta.blockers)));
  const warnings = Array.from(new Set(results.flatMap((r) => r.meta.warnings)));
  return {
    files,
    count: results.length,
    supplyTotal: results.reduce((a, r) => a + r.meta.supply, 0),
    vatTotal: results.reduce((a, r) => a + r.meta.vat, 0),
    totalTotal: results.reduce((a, r) => a + r.meta.total, 0),
    blockers,
    warnings,
  };
}

/** 브라우저에서 월보수료 홈택스 59열 엑셀(분할 파일 포함)을 만들어 바로 내려받는다 (서버 전송 없음) */
export function downloadMonthlyFeeExcel(input: MonthlyFeeBuildInput): MonthlyFeeBuildResult {
  const built = buildMonthlyFeeFiles(input);
  if (built.count === 0) throw new Error('다운로드할 현장이 없습니다.');
  if (built.blockers.length > 0) {
    throw new Error(`필수 항목이 비어 있어 엑셀을 만들 수 없습니다: ${built.blockers.join(', ')}`);
  }
  for (const f of built.files) {
    const wb = buildHometaxWorkbook(f.rows);
    XLSX.writeFile(wb, f.filename, { compression: true });
  }
  return built;
}

