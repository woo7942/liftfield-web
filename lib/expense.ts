// lib/expense.ts
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 공용 순수 헬퍼 (DB·네트워크 없음)
//   · 기본 OFF 애드온(companies.feature_flags.addons.expense) — 이 파일은 아무 것도 자동 실행하지 않는다
//   · 항목 5종(주차비/주유비/소모품·자재/식대/기타) · 결제수단 3종(법인카드/개인카드/현금) · 상태 3종(대기/승인/반려)
//   · 한 건당 500만원까지 · 메모 40자 · 반려 사유 80자(반려 시 필수)
//   · 날짜·CSV 유틸은 출퇴근 애드온의 공용 헬퍼(lib/attendance.ts)를 그대로 재사용한다
// ─────────────────────────────────────────────────────────────
import { downloadCsv, kstDateStr, pad2, toCsv, ymAdd, ymLabel, ymOf } from './attendance';

export { downloadCsv, kstDateStr, pad2, toCsv, ymAdd, ymLabel, ymOf };

export const EXPENSE_MAX_AMOUNT = 5000000;
export const EXPENSE_MEMO_MAX = 40;
export const EXPENSE_REJECT_MAX = 80;
export const EXPENSE_RECEIPT_BUCKET = 'expense-receipts';
export const EXPENSE_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

export type ExpenseCategory = 'parking' | 'fuel' | 'supply' | 'meal' | 'etc';
export type ExpensePayMethod = 'corp' | 'personal' | 'cash';
export type ExpenseStatus = 'pending' | 'approved' | 'rejected';

export interface ExpenseCategoryDef {
  key: ExpenseCategory;
  label: string;
  short: string;
  /** 화면 아이콘 이름(components/expense/parts.tsx) */
  icon: 'car' | 'fuel' | 'basket' | 'meal' | 'dots';
}

export const EXPENSE_CATEGORIES: ExpenseCategoryDef[] = [
  { key: 'parking', label: '주차비', short: '주차', icon: 'car' },
  { key: 'fuel', label: '주유비', short: '주유', icon: 'fuel' },
  { key: 'supply', label: '소모품·자재', short: '자재', icon: 'basket' },
  { key: 'meal', label: '식대', short: '식대', icon: 'meal' },
  { key: 'etc', label: '기타', short: '기타', icon: 'dots' },
];

export const EXPENSE_CAT_MAP: Record<ExpenseCategory, ExpenseCategoryDef> = EXPENSE_CATEGORIES.reduce(
  (acc, c) => { acc[c.key] = c; return acc; },
  {} as Record<ExpenseCategory, ExpenseCategoryDef>,
);

export interface ExpensePayDef { key: ExpensePayMethod; label: string; short: string }

export const EXPENSE_PAY_METHODS: ExpensePayDef[] = [
  { key: 'corp', label: '법인카드', short: '법인' },
  { key: 'personal', label: '개인카드', short: '개인' },
  { key: 'cash', label: '현금', short: '현금' },
];

export const EXPENSE_PAY_MAP: Record<ExpensePayMethod, ExpensePayDef> = EXPENSE_PAY_METHODS.reduce(
  (acc, p) => { acc[p.key] = p; return acc; },
  {} as Record<ExpensePayMethod, ExpensePayDef>,
);

export interface ExpenseStatusDef { key: ExpenseStatus; label: string; cls: string }

export const EXPENSE_STATUS: Record<ExpenseStatus, ExpenseStatusDef> = {
  pending: { key: 'pending', label: '승인대기', cls: 'st-pending' },
  approved: { key: 'approved', label: '승인완료', cls: 'st-approved' },
  rejected: { key: 'rejected', label: '반려', cls: 'st-rejected' },
};

export interface ExpenseClaim {
  id: string;
  company_id: string;
  user_id: string;
  user_name: string | null;
  spent_on: string;
  category: ExpenseCategory;
  pay_method: ExpensePayMethod;
  amount: number;
  site_id: string | null;
  site_name: string | null;
  memo: string | null;
  receipt_path: string;
  status: ExpenseStatus;
  reject_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export function catOf(key: string | null | undefined): ExpenseCategoryDef {
  return EXPENSE_CAT_MAP[(key || 'etc') as ExpenseCategory] || EXPENSE_CAT_MAP.etc;
}

export function payOf(key: string | null | undefined): ExpensePayDef {
  return EXPENSE_PAY_MAP[(key || 'corp') as ExpensePayMethod] || EXPENSE_PAY_MAP.corp;
}

export function statusOf(key: string | null | undefined): ExpenseStatusDef {
  return EXPENSE_STATUS[(key || 'pending') as ExpenseStatus] || EXPENSE_STATUS.pending;
}

// ─── 금액 ───

/** 숫자 → '1,234,500' (콤마만) */
export function num(n: number | string | null | undefined): string {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 숫자 → '1,234,500원' */
export function won(n: number | string | null | undefined): string {
  return num(n) + '원';
}

/** 입력 문자열에서 숫자만 남긴다 ('005000' → '5000') */
export function digitsOf(v: string | null | undefined): string {
  return String(v || '').replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '');
}

export function amountOf(v: string | null | undefined): number {
  return Number(digitsOf(v)) || 0;
}

// ─── 날짜 표기 ───

/** '2026-12-31' → '12월 31일' */
export function dateKo(ds: string | null | undefined): string {
  const p = String(ds || '').split('-');
  if (p.length < 3) return String(ds || '');
  return `${Number(p[1])}월 ${Number(p[2])}일`;
}

/** '2026-12-31' → '12.31' */
export function dateShort(ds: string | null | undefined): string {
  const p = String(ds || '').split('-');
  if (p.length < 3) return String(ds || '');
  return `${p[1]}.${p[2]}`;
}

/** '2026-12-31' → '2026.12.31 (목)' */
const WD = ['일', '월', '화', '수', '목', '금', '토'] as const;
export function dateFull(ds: string): string {
  const p = ds.split('-').map(Number);
  const dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return `${ds.replace(/-/g, '.')} (${WD[dow]})`;
}

/** timestamptz → KST 'YYYY-MM-DD HH:mm' (값이 없으면 '') */
export function kstDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const k = new Date(t.getTime() + 9 * 60 * 60 * 1000);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())} ${pad2(k.getUTCHours())}:${pad2(k.getUTCMinutes())}`;
}

/** timestamptz → KST 'MM-DD HH:mm' (값이 없으면 '') */
export function kstDateTimeShort(iso: string | null | undefined): string {
  const s = kstDateTime(iso);
  return s ? s.slice(5) : '';
}

/** 그 달의 첫날·마지막날 'YYYY-MM-DD' */
export function monthRange(ym: string): { from: string; to: string } {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${pad2(last)}` };
}

// ─── 검증 ───

/** 청구 날짜로 고를 수 있는 범위 — 지난달 1일 ~ 오늘 (KST · 월초에 지난달 영수증을 올릴 수 있게) */
export function claimDateRange(today?: string): { min: string; max: string } {
  const t = today || kstDateStr(new Date());
  const prevYm = ymAdd(ymOf(t), -1);
  return { min: `${prevYm}-01`, max: t };
}

/** 청구 폼 검증 — 문제가 있으면 사용자 문구, 없으면 null */
export function validateClaimInput(o: {
  date: string;
  amount: number;
  hasReceipt: boolean;
  today?: string;
}): string | null {
  const today = o.today || kstDateStr(new Date());
  const range = claimDateRange(today);
  if (!o.date || !/^\d{4}-\d{2}-\d{2}$/.test(o.date) || o.date < range.min || o.date > range.max) {
    return `날짜는 ${ymLabel(ymOf(range.min))} 1일부터 오늘 안에서 골라 주세요.`;
  }
  if (!o.amount) return '금액을 입력해 주세요.';
  if (o.amount > EXPENSE_MAX_AMOUNT) {
    return '한 건당 500만원까지만 청구할 수 있어요. 큰 금액은 나눠 올려 주세요.';
  }
  if (!o.hasReceipt) {
    return '영수증 사진을 첨부해 주세요. 아래 ‘영수증 사진 첨부’를 눌러 사진을 골라 주세요.';
  }
  return null;
}

/** 영수증 파일 검사 — 문제가 있으면 문구, 없으면 null */
export function validateReceiptFile(file: { type?: string; size?: number; name?: string } | null | undefined): string | null {
  if (!file) return '영수증 사진 파일을 골라 주세요.';
  const type = String(file.type || '');
  const name = String(file.name || '');
  const looksImage = type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  if (!looksImage) return '영수증은 이미지 파일(jpg·png·webp·heic)만 첨부할 수 있어요.';
  const size = Number(file.size || 0);
  if (size > EXPENSE_RECEIPT_MAX_BYTES) return '영수증 사진은 10MB 이하만 첨부할 수 있어요.';
  if (type && !/^image\/(jpeg|png|webp|heic|heif)$/i.test(type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(name)) {
    return '영수증은 jpg·png·webp·heic 이미지만 첨부할 수 있어요.';
  }
  return null;
}

/** 파일 이름 → 확장자(소문자, 허용 목록 밖이면 jpg) */
export function receiptExt(file: { name?: string; type?: string } | null | undefined): string {
  const name = String(file?.name || '');
  const m = name.match(/\.([a-zA-Z0-9]+)$/);
  let ext = m ? m[1].toLowerCase() : '';
  if (ext === 'jpeg') ext = 'jpg';
  if (!/^(jpg|png|webp|heic|heif)$/.test(ext)) {
    const t = String(file?.type || '').toLowerCase();
    if (t === 'image/png') ext = 'png';
    else if (t === 'image/webp') ext = 'webp';
    else if (t === 'image/heic') ext = 'heic';
    else if (t === 'image/heif') ext = 'heif';
    else ext = 'jpg';
  }
  return ext;
}

/** Storage 경로 — {company_id}/{user_id}/{uuid}.{ext} (버킷 RLS 폴더 규칙과 동일) */
export function receiptStoragePath(companyId: string, userId: string, file?: { name?: string; type?: string } | null, id?: string): string {
  const uid = id || (typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  return `${companyId}/${userId}/${uid}.${receiptExt(file)}`;
}

// ─── CSV ───

export interface ExpenseCsvRow {
  spent_on: string;
  /** 직원명(청구자) — 정산은 개인별 청구이므로 앞쪽 컬럼 */
  user_name?: string | null;
  /** 팀 — 직원명 뒤의 보조 컬럼 */
  team?: string | null;
  category: string;
  pay_method: string;
  amount: number;
  site_name?: string | null;
  memo?: string | null;
  status: string;
  reject_reason?: string | null;
  created_at?: string | null;
  decided_at?: string | null;
  decided_by_name?: string | null;
}

/** 정산 CSV 행 목록(헤더 + 데이터 + 합계 행) — 화면 필터 결과 그대로 · 직원명 컬럼이 앞쪽 */
export function buildExpenseCsvRows(rows: ExpenseCsvRow[], scopeLabel: string): unknown[][] {
  const out: unknown[][] = [[
    '사용일', '직원명', '팀', '항목', '결제수단', '금액(원)', '현장', '메모', '상태', '반려사유', '제출일시', '처리일시', '처리자',
  ]];
  let total = 0;
  for (const r of rows) {
    total += Number(r.amount) || 0;
    out.push([
      r.spent_on,
      r.user_name || '',
      r.team || '',
      catOf(r.category).label,
      payOf(r.pay_method).label,
      Number(r.amount) || 0,
      r.site_name || '',
      r.memo || '',
      statusOf(r.status).label,
      r.status === 'rejected' ? (r.reject_reason || '') : '',
      kstDateTime(r.created_at),
      kstDateTime(r.decided_at),
      r.decided_by_name || '',
    ]);
  }
  out.push(['합계', '', '', '', '', total, '', `${rows.length}건 · ${scopeLabel}`, '', '', '', '', '']);
  return out;
}

export function expenseCsvFilename(ym: string, who: string): string {
  return `경비정산_${ym}_${(who || '전체 직원').replace(/[\\/:*?"<>|]/g, '')}.csv`;
}

// ─── 정산서(81단계 · PDF A안) 집계 헬퍼 ───

export interface ExpenseStatementRow {
  spent_on: string;
  user_name?: string | null;
  team?: string | null;
  category: string;
  pay_method: string;
  amount: number;
  site_name?: string | null;
  memo?: string | null;
  status: string;
}

export interface ExpenseStatementSummary {
  /** 표시 건수 */
  count: number;
  /** 합계 금액 */
  total: number;
  approvedN: number;
  approvedAmt: number;
  pendingN: number;
  pendingAmt: number;
  rejectedN: number;
  rejectedAmt: number;
  /** 결제수단별 소계 — 법인카드 / 개인카드 / 현금 */
  corp: number;
  personal: number;
  cash: number;
}

/** 정산서 집계 — 총액·건수 · 상태별(승인완료/승인대기/반려) · 결제수단별 소계(법인카드/개인카드/현금) */
export function buildExpenseStatement(rows: ExpenseStatementRow[]): ExpenseStatementSummary {
  const o: ExpenseStatementSummary = {
    count: 0, total: 0,
    approvedN: 0, approvedAmt: 0, pendingN: 0, pendingAmt: 0, rejectedN: 0, rejectedAmt: 0,
    corp: 0, personal: 0, cash: 0,
  };
  for (const r of rows) {
    const amt = Number(r.amount) || 0;
    o.count += 1;
    o.total += amt;
    if (r.status === 'approved') { o.approvedN += 1; o.approvedAmt += amt; }
    else if (r.status === 'pending') { o.pendingN += 1; o.pendingAmt += amt; }
    else if (r.status === 'rejected') { o.rejectedN += 1; o.rejectedAmt += amt; }
    if (r.pay_method === 'corp') o.corp += amt;
    else if (r.pay_method === 'personal') o.personal += amt;
    else if (r.pay_method === 'cash') o.cash += amt;
  }
  return o;
}

/** 정산서 ‘정산 범위’ 문구 — 예: 직원 전체 · 항목 전체 · 상태 승인완료 */
export function statementScopeLabel(empLabel?: string | null, catLabel?: string | null, statusLabel?: string | null): string {
  return `직원 ${empLabel || '전체'} · 항목 ${catLabel || '전체'} · 상태 ${statusLabel || '전체'}`;
}

/** 정산서 파일명(문서 제목) — 필터 요약(직원 · 항목 · 상태) 반영. 예: 경비정산_2027-01_전체직원_승인완료.pdf */
export function expenseStatementFilename(ym: string, who: string, catLabel?: string | null, statusLabel?: string | null): string {
  const clean = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, '');
  const parts = [`경비정산_${ym}_${clean(who) || '전체직원'}`];
  if (catLabel && catLabel !== '전체') parts.push(clean(catLabel));
  if (statusLabel && statusLabel !== '전체') parts.push(clean(statusLabel));
  return parts.join('_') + '.pdf';
}

/** DB 오류 → 사용자 문구 */
export function expenseDbError(error: any): string {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === '42501' || /row-level security/i.test(msg)) {
    return '이 회사는 경비 청구 애드온이 꺼져 있거나 권한이 없어 저장할 수 없어요. 관리자에게 문의해 주세요.';
  }
  if (code === '23514' || /violates check constraint/i.test(msg)) {
    if (/reject_reason/i.test(msg)) return '반려 사유를 입력해 주세요.';
    if (/amount/i.test(msg)) return '금액은 1원 ~ 500만원 사이로 입력해 주세요.';
    return '입력 값이 올바르지 않아요. 내용을 확인해 주세요.';
  }
  return '저장하지 못했어요: ' + (msg || '알 수 없는 오류');
}
