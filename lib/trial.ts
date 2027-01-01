// lib/trial.ts
// ─────────────────────────────────────────────────────────────
// 신규 가입 무료 체험 기간 정책 (2027-01-02 · 77단계)
//  · 개인 계정: PERSONAL_TRIAL_DAYS = 14일
//  · 회사 계정: COMPANY_TRIAL_DAYS  = 30일 (공개 문구 '1개월(30일)' 과 동일)
//  · 체험 종료 후 데이터 보존 유예: GRACE_DAYS = 90일 (회사 체험 — 관리자 수동 확인 전까지 삭제하지 않음)
//  · 순수 함수만 둔다(DB·네트워크 없음) — 가입(onboarding) · 단위 테스트 공용
// ─────────────────────────────────────────────────────────────

export type TrialAccountType = 'personal' | 'company';

export const PERSONAL_TRIAL_DAYS = 14;
export const COMPANY_TRIAL_DAYS = 30;
export const TRIAL_GRACE_DAYS = 90;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 계정 유형별 신규 가입 체험 일수 (개인 14 · 회사 30) */
export function trialDaysFor(accountType: TrialAccountType): number {
  return accountType === 'personal' ? PERSONAL_TRIAL_DAYS : COMPANY_TRIAL_DAYS;
}

/** 신규 가입 체험 종료 시각 = 가입 시각 + 개인 14일 / 회사 30일 */
export function newTrialEnd(accountType: TrialAccountType, nowMs: number = Date.now()): Date {
  return new Date(nowMs + trialDaysFor(accountType) * DAY_MS);
}

/** 회사 체험 종료 후 데이터 보존 유예 종료 시각 = 체험 종료 + 90일 */
export function newDataDeletionAt(trialEnd: Date, graceDays: number = TRIAL_GRACE_DAYS): Date {
  return new Date(trialEnd.getTime() + graceDays * DAY_MS);
}
