// lib/korean-holidays.ts
// ─────────────────────────────────────────────────────────────────────────────
// LiftField 공용 — 한국 법정공휴일(대체공휴일·선거일·임시공휴일 포함) + 연차 일수 계산
//
// · 추가 API 비용 0원: 연도별 공휴일을 정적 데이터로 갖고, 날짜만으로 계산한다.
// · /my-leave(팀원) · /leave(관리자) · components/admin/AdminPendingWidget 이
//   모두 이 파일의 calcLeaveDays() 하나만 써서 화면마다 숫자가 어긋나지 않게 한다.
// · DB 컬럼 변경 없음 — leave_requests 는 지금처럼 company_id, user_id, user_name,
//   type, start_date, end_date, reason, status 만 저장하고, 일수는 저장하지 않고
//   start_date / end_date / type 으로 그때그때 계산한다(추가 컬럼 불필요).
//
// [규칙 — 사용자 요청 "법정공휴일이 끼면 날짜계산에서 자동으로 배제"]
//   · 연차(1일 단위): 시작일~종료일 중 '평일(월~금)이면서 공휴일이 아닌 날'만 차감.
//     토요일은 공휴일명이 없는 한 제외, 일요일은 항상 제외(데이터의 일요일 공휴일도 '주말'로 셈).
//   · 반차: 0.5일 고정. 단, 고른 날이 주말·공휴일이면 차감 0일 + 경고(신청 불가).
//   · 연차에서 차감되지 않는 종류(휴가·병가·경조사·기타): 연차 차감 0일.
//     기간 달력 일수(totalDays)와 평일 수(workingDays)는 참고용으로 함께 돌려준다.
//
// [데이터 출처 · 갱신]
//   · 2025~2027: 우주항공청 월력요항(관공서의 공휴일) — 2026-05-01 시행
//     「관공서의 공휴일에 관한 규정」(대통령령 제36290호) 반영: 2026년부터 노동절(5/1),
//     제헌절(7/17)이 공휴일(대체공휴일 대상)에 추가됨.
//   · 2028: 한국천문연구원 2028년 달력자료(2026-06-30 생성 · 잠정). 우주항공청
//     2028년 월력요항은 2027년 6월 말 발표 → 그때 이 파일만 갱신하면 된다.
//   · 정부가 임시공휴일을 새로 지정하면 그 날짜를 한 줄 추가한다.
//   · 데이터에 없는 연도(2029년 이후)는 주말만 제외하고 NO_HOLIDAY_DATA 경고를 남긴다.
// ─────────────────────────────────────────────────────────────────────────────

export type HolidayKind = "공휴일" | "대체공휴일" | "선거일" | "임시공휴일";
export type KoreanHoliday = { date: string; name: string; kind: HolidayKind };

const HOLIDAY_MAP: Record<string, [string, HolidayKind]> = {
  // ── 2025 (19일) ──
  "2025-01-01": ["신정", "공휴일"],
  "2025-01-27": ["임시공휴일", "임시공휴일"],
  "2025-01-28": ["설날 연휴", "공휴일"],
  "2025-01-29": ["설날", "공휴일"],
  "2025-01-30": ["설날 연휴", "공휴일"],
  "2025-03-01": ["삼일절", "공휴일"],
  "2025-03-03": ["대체공휴일(삼일절)", "대체공휴일"],
  "2025-05-05": ["어린이날·부처님오신날", "공휴일"],
  "2025-05-06": ["대체공휴일(어린이날·부처님오신날)", "대체공휴일"],
  "2025-06-03": ["제21대 대통령선거", "선거일"],
  "2025-06-06": ["현충일", "공휴일"],
  "2025-08-15": ["광복절", "공휴일"],
  "2025-10-03": ["개천절", "공휴일"],
  "2025-10-05": ["추석 연휴", "공휴일"],
  "2025-10-06": ["추석", "공휴일"],
  "2025-10-07": ["추석 연휴", "공휴일"],
  "2025-10-08": ["대체공휴일(추석)", "대체공휴일"],
  "2025-10-09": ["한글날", "공휴일"],
  "2025-12-25": ["성탄절", "공휴일"],
  // ── 2026 (22일) ──
  "2026-01-01": ["신정", "공휴일"],
  "2026-02-16": ["설날 연휴", "공휴일"],
  "2026-02-17": ["설날", "공휴일"],
  "2026-02-18": ["설날 연휴", "공휴일"],
  "2026-03-01": ["삼일절", "공휴일"],
  "2026-03-02": ["대체공휴일(삼일절)", "대체공휴일"],
  "2026-05-01": ["노동절", "공휴일"],
  "2026-05-05": ["어린이날", "공휴일"],
  "2026-05-24": ["부처님오신날", "공휴일"],
  "2026-05-25": ["대체공휴일(부처님오신날)", "대체공휴일"],
  "2026-06-03": ["제9회 전국동시지방선거", "선거일"],
  "2026-06-06": ["현충일", "공휴일"],
  "2026-07-17": ["제헌절", "공휴일"],
  "2026-08-15": ["광복절", "공휴일"],
  "2026-08-17": ["대체공휴일(광복절)", "대체공휴일"],
  "2026-09-24": ["추석 연휴", "공휴일"],
  "2026-09-25": ["추석", "공휴일"],
  "2026-09-26": ["추석 연휴", "공휴일"],
  "2026-10-03": ["개천절", "공휴일"],
  "2026-10-05": ["대체공휴일(개천절)", "대체공휴일"],
  "2026-10-09": ["한글날", "공휴일"],
  "2026-12-25": ["성탄절", "공휴일"],
  // ── 2027 (24일) ──
  "2027-01-01": ["신정", "공휴일"],
  "2027-02-06": ["설날 연휴", "공휴일"],
  "2027-02-07": ["설날", "공휴일"],
  "2027-02-08": ["설날 연휴", "공휴일"],
  "2027-02-09": ["대체공휴일(설날)", "대체공휴일"],
  "2027-03-01": ["삼일절", "공휴일"],
  "2027-05-01": ["노동절", "공휴일"],
  "2027-05-03": ["대체공휴일(노동절)", "대체공휴일"],
  "2027-05-05": ["어린이날", "공휴일"],
  "2027-05-13": ["부처님오신날", "공휴일"],
  "2027-06-06": ["현충일", "공휴일"],
  "2027-07-17": ["제헌절", "공휴일"],
  "2027-07-19": ["대체공휴일(제헌절)", "대체공휴일"],
  "2027-08-15": ["광복절", "공휴일"],
  "2027-08-16": ["대체공휴일(광복절)", "대체공휴일"],
  "2027-09-14": ["추석 연휴", "공휴일"],
  "2027-09-15": ["추석", "공휴일"],
  "2027-09-16": ["추석 연휴", "공휴일"],
  "2027-10-03": ["개천절", "공휴일"],
  "2027-10-04": ["대체공휴일(개천절)", "대체공휴일"],
  "2027-10-09": ["한글날", "공휴일"],
  "2027-10-11": ["대체공휴일(한글날)", "대체공휴일"],
  "2027-12-25": ["성탄절", "공휴일"],
  "2027-12-27": ["대체공휴일(성탄절)", "대체공휴일"],
  // ── 2028 (18일 · KASI 2028 달력자료 잠정) ──
  "2028-01-01": ["신정", "공휴일"],
  "2028-01-26": ["설날 연휴", "공휴일"],
  "2028-01-27": ["설날", "공휴일"],
  "2028-01-28": ["설날 연휴", "공휴일"],
  "2028-03-01": ["삼일절", "공휴일"],
  "2028-04-12": ["제23대 국회의원선거", "선거일"],
  "2028-05-01": ["노동절", "공휴일"],
  "2028-05-02": ["부처님오신날", "공휴일"],
  "2028-05-05": ["어린이날", "공휴일"],
  "2028-06-06": ["현충일", "공휴일"],
  "2028-07-17": ["제헌절", "공휴일"],
  "2028-08-15": ["광복절", "공휴일"],
  "2028-10-02": ["추석 연휴", "공휴일"],
  "2028-10-03": ["추석·개천절", "공휴일"],
  "2028-10-04": ["추석 연휴", "공휴일"],
  "2028-10-05": ["대체공휴일(추석·개천절)", "대체공휴일"],
  "2028-10-09": ["한글날", "공휴일"],
  "2028-12-25": ["성탄절", "공휴일"],
};

export const HOLIDAY_YEARS: number[] = Array.from(new Set(Object.keys(HOLIDAY_MAP).map((k) => Number(k.slice(0, 4))))).sort();
export const HOLIDAY_DATA_VERSION = "2026.12.27";
export const HOLIDAY_SOURCE_NOTE: Record<number, string> = {
  2025: "우주항공청 2025 월력요항 (+1/27 임시공휴일 · 6/3 대통령선거)",
  2026: "우주항공청 2026 월력요항 + 노동절·제헌절 공휴일 지정(2026 시행)",
  2027: "우주항공청 2027 월력요항",
  2028: "한국천문연구원 2028 달력자료(잠정) — 2028 월력요항 발표 시 확정",
};

export const LEAVE_DEDUCT_TYPES = ["연차", "반차"] as const;
export const isLeaveDeductType = (type: string): boolean => (LEAVE_DEDUCT_TYPES as readonly string[]).includes(type);

// ── 날짜 키(YYYY-MM-DD)만 다룬다 — 시간대 변환 오차를 피하려 UTC 로 계산 ──
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const parse = (ds: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ds || ""));
  if (!m) return null;
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(t.getTime()) ? null : t;
};
const toKey = (t: Date) => ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
const addDays = (t: Date, n: number) => new Date(t.getTime() + n * 86400000);
export const weekdayName = (ds: string): string => {
  const t = parse(ds);
  return t ? "일월화수목금토"[t.getUTCDay()] : "";
};

export function holidayOf(ds: string): KoreanHoliday | null {
  const v = HOLIDAY_MAP[String(ds || "").slice(0, 10)];
  return v ? { date: String(ds).slice(0, 10), name: v[0], kind: v[1] } : null;
}
/** 달력 셀에 짧게 쓰는 이름 — '대체공휴일(삼일절)' → '삼일절 대체' */
export function holidayShortName(ds: string): string {
  const h = holidayOf(ds);
  if (!h) return "";
  if (h.kind === "대체공휴일" && /^대체공휴일\((.+)\)$/.test(h.name)) return h.name.replace(/^대체공휴일\((.+)\)$/, "$1 대체");
  return h.name;
}
export function isWeekend(ds: string): boolean {
  const t = parse(ds);
  if (!t) return false;
  const dow = t.getUTCDay();
  return dow === 0 || dow === 6;
}
/** 토·일 또는 법정공휴일(선거일·임시공휴일 포함) */
export function isNonWorkingDay(ds: string): boolean {
  return isWeekend(ds) || !!holidayOf(ds);
}
export function holidaysInYear(year: number): KoreanHoliday[] {
  return Object.keys(HOLIDAY_MAP).filter((k) => k.startsWith(`${year}-`)).sort().map((k) => ({ date: k, name: HOLIDAY_MAP[k][0], kind: HOLIDAY_MAP[k][1] }));
}
export function holidaysBetween(start: string, end: string): KoreanHoliday[] {
  const s = parse(start), e = parse(end || start);
  if (!s || !e || e < s) return [];
  const out: KoreanHoliday[] = [];
  for (let t = s; t <= e; t = addDays(t, 1)) {
    const h = holidayOf(toKey(t));
    if (h) out.push(h);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// calcLeaveDays — /my-leave · /leave · AdminPendingWidget 공용
// ─────────────────────────────────────────────────────────────
export type LeaveWarningCode =
  | "HALF_DAY_ON_HOLIDAY" | "HALF_DAY_ON_WEEKEND" | "HALF_DAY_RANGE"
  | "ALL_EXCLUDED" | "NO_HOLIDAY_DATA" | "INVALID_RANGE";
export type LeaveWarning = { code: LeaveWarningCode; message: string };

export type CalcLeaveDaysInput = {
  type: string;
  start_date: string;
  end_date?: string | null;
  /** 예전에 days 컬럼을 읽던 코드 호환용 — 값이 있어도 무시하고 날짜로 다시 계산한다 */
  days?: unknown;
};

export type CalcLeaveDaysResult = {
  valid: boolean;
  countsLeave: boolean;              // 연차/반차 → true, 휴가·병가 등 → false
  totalDays: number;                 // 선택한 달력 일수 (start~end 포함)
  workingDays: number;               // 월~금 & 공휴일 아님
  deductedDays: number;              // 실제 연차 차감: 연차=workingDays · 반차=0.5(평일) / 0(주말·공휴일) · 비차감=0
  excludedWeekends: string[];        // 제외한 토·일 (일요일 공휴일은 excludedHolidays 로)
  excludedHolidays: KoreanHoliday[]; // 제외한 법정공휴일
  warnings: LeaveWarning[];
  summary: string;                   // 예: '선택 4일 중 주말 1일 · 성탄절 1일 제외 → 실제 차감 2일'
  usedHolidayData: boolean;          // 그 기간의 연도가 데이터 범위(2025~2028) 안인지
  missingYears: number[];
};

export function calcLeaveDays(input: CalcLeaveDaysInput): CalcLeaveDaysResult;
export function calcLeaveDays(type: string, start_date: string, end_date?: string | null): CalcLeaveDaysResult;
export function calcLeaveDays(a: CalcLeaveDaysInput | string, b?: string, c?: string | null): CalcLeaveDaysResult {
  const type = typeof a === "string" ? a : a.type;
  const start = typeof a === "string" ? String(b || "") : String(a.start_date || "");
  const endRaw = typeof a === "string" ? c : a.end_date;
  const end = endRaw || start;
  const countsLeave = isLeaveDeductType(type);
  const empty = (msg: string, warnings: LeaveWarning[] = [], valid = true): CalcLeaveDaysResult => ({
    valid, countsLeave, totalDays: 0, workingDays: 0, deductedDays: 0, excludedWeekends: [], excludedHolidays: [],
    warnings, summary: msg, usedHolidayData: true, missingYears: [],
  });
  const s = parse(start), e = parse(end);
  if (!s || !e) return empty("날짜를 선택해 주세요", [{ code: "INVALID_RANGE", message: "날짜 형식이 올바르지 않아요" }], false);
  if (e < s) return empty("종료일이 시작일보다 빨라요", [{ code: "INVALID_RANGE", message: "종료일이 시작일보다 빨라요" }], false);

  const years: number[] = [];
  for (let t = s; t <= e; t = addDays(t, 1)) {
    const y = t.getUTCFullYear();
    if (!years.includes(y)) years.push(y);
  }
  const missingYears = years.filter((y) => !HOLIDAY_YEARS.includes(y));
  const usedHolidayData = missingYears.length === 0;
  const baseWarn: LeaveWarning[] = usedHolidayData ? [] : [{ code: "NO_HOLIDAY_DATA", message: `${missingYears.join("·")}년 공휴일 데이터가 아직 없어 주말만 제외했어요` }];

  // ── 반차: 하루 · 0.5일. 주말·공휴일이면 차감 0 + 경고 ──
  if (type === "반차") {
    const h = holidayOf(start), wk = isWeekend(start);
    const warnings: LeaveWarning[] = [...baseWarn];
    if (end !== start) warnings.push({ code: "HALF_DAY_RANGE", message: "반차는 하루만 신청할 수 있어요 — 시작일 기준으로 계산했어요" });
    if (h) {
      warnings.push({ code: "HALF_DAY_ON_HOLIDAY", message: `${h.name}은(는) 공휴일이라 반차를 쓸 수 없어요` });
      return {
        valid: true, countsLeave, totalDays: 1, workingDays: 0, deductedDays: 0, excludedWeekends: [], excludedHolidays: [h],
        warnings, summary: `반차는 공휴일(${h.name})에 쓸 수 없어요`, usedHolidayData, missingYears,
      };
    }
    if (wk) {
      warnings.push({ code: "HALF_DAY_ON_WEEKEND", message: `${weekdayName(start)}요일은 주말이라 반차를 쓸 수 없어요` });
      return {
        valid: true, countsLeave, totalDays: 1, workingDays: 0, deductedDays: 0, excludedWeekends: [start], excludedHolidays: [],
        warnings, summary: `반차는 주말(${weekdayName(start)})에 쓸 수 없어요`, usedHolidayData, missingYears,
      };
    }
    return {
      valid: true, countsLeave, totalDays: 1, workingDays: 1, deductedDays: 0.5, excludedWeekends: [], excludedHolidays: [],
      warnings, summary: "반차 0.5일", usedHolidayData, missingYears,
    };
  }

  // ── 연차(1일 단위) · 비차감(휴가·병가·경조사·기타): 날짜 순회 ──
  const exW: string[] = [];
  const exH: KoreanHoliday[] = [];
  let total = 0, work = 0;
  for (let t = s; t <= e; t = addDays(t, 1)) {
    const ds = toKey(t);
    total++;
    const h = holidayOf(ds);
    if (h) exH.push(h);                         // 일요일 공휴일도 공휴일명으로 표시(주말로 이중 계산 안 함)
    else if (t.getUTCDay() === 0 || t.getUTCDay() === 6) exW.push(ds);
    else work++;
  }
  const deducted = countsLeave ? work : 0;
  const warnings: LeaveWarning[] = [...baseWarn];
  if (countsLeave && work === 0) warnings.push({ code: "ALL_EXCLUDED", message: "선택한 기간에 차감되는 평일이 없어요 — 날짜를 다시 선택해 주세요" });

  let summary: string;
  if (!countsLeave) {
    const bits: string[] = [];
    if (exW.length) bits.push(`주말 ${exW.length}일`);
    if (exH.length) bits.push(`공휴일 ${exH.length}일`);
    summary = bits.length ? `기간 ${total}일 (${bits.join(" · ")} 제외) · 연차 미차감` : `기간 ${total}일 · 연차 미차감`;
  } else {
    const parts: string[] = [];
    if (exW.length) parts.push(`주말 ${exW.length}일`);
    const shortOf = (h: KoreanHoliday) => holidayShortName(h.date);
    const snames: string[] = [];
    exH.forEach((h) => { const sn = shortOf(h); if (!snames.includes(sn)) snames.push(sn); });
    snames.forEach((nm) => parts.push(`${nm} ${exH.filter((h) => shortOf(h) === nm).length}일`));
    summary = parts.length ? `선택 ${total}일 중 ${parts.join(" · ")} 제외 → 실제 차감 ${deducted}일` : `선택 ${total}일 → 실제 차감 ${deducted}일`;
  }
  return {
    valid: true, countsLeave, totalDays: total, workingDays: work, deductedDays: deducted,
    excludedWeekends: exW, excludedHolidays: exH, warnings, summary, usedHolidayData, missingYears,
  };
}

/** 목록·위젯용 한 줄 — '제외 성탄절(12/25) · 토(12/26)' */
export function excludedLabel(r: CalcLeaveDaysResult): string {
  const arr = [
    ...r.excludedHolidays.map((h) => `${holidayShortName(h.date)}(${Number(h.date.slice(5, 7))}/${Number(h.date.slice(8, 10))})`),
    ...r.excludedWeekends.map((ds) => `${weekdayName(ds)}(${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))})`),
  ];
  return arr.join(" · ");
}

/** AdminPendingWidget.leaveDayCount() 가 쓸 값 — 연차·반차는 실제 차감, 비차감은 기간 일수 */
export function leaveDisplayDays(l: CalcLeaveDaysInput): number | null {
  const r = calcLeaveDays(l);
  if (!r.valid) return null;
  return r.countsLeave ? r.deductedDays : r.totalDays;
}
