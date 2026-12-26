// lib/account.ts
// ─────────────────────────────────────────────
// 개인 / 회사 계정 유형 (users.account_type) 공통 헬퍼
//
//  · Supabase 에 users.account_type 컬럼이 아직 없어도(마이그레이션 전)
//    로그인·화면이 죽지 않도록 조회를 자동으로 재시도한다.
//  · 값이 없으면 기존 계정과 동일하게 'company' 로 본다.
//  · 단, 컬럼이 없을 때 개인 가입분은 subscription_plan='personal' 로 구분된다
//    (completeOnboarding 의 개인 가입이 저장하는 값 — 회사 계정에는 없는 값).
// ─────────────────────────────────────────────
import { supabase } from "@/lib/supabase";

export type AccountType = "personal" | "company";

/** DB 값이 비어 있거나 모르는 값이면 기존과 동일하게 'company' */
export function normalizeAccountType(value: unknown): AccountType {
  return value === "personal" ? "personal" : "company";
}

/**
 * users 행 하나로 계정 유형 판별.
 *  - account_type 이 'personal' | 'company' 면 그 값 그대로
 *  - 컬럼이 아직 없을 때(값 없음): subscription_plan === 'personal' 이면 개인, 아니면 'company'
 */
export function accountTypeOf(row: any): AccountType {
  if (!row) return "company";
  if (row.account_type === "personal" || row.account_type === "company") return row.account_type;
  return row.subscription_plan === "personal" ? "personal" : "company";
}

export function isPersonalAccount(row: any): boolean {
  return accountTypeOf(row) === "personal";
}

/** account_type 컬럼이 DB에 아직 없어서 난 오류인지 (PostgREST 42703 / PGRST204) */
export function isMissingAccountTypeColumn(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const text = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`;
  if (!/account_type/i.test(text)) return false;
  return code === "42703" || code === "PGRST204" || /does not exist|column/i.test(text);
}

export type UserProfileResult<T = any> = {
  data: (T & Record<string, any>) | null;
  error: any;
  accountType: AccountType;
  /** users.account_type 컬럼이 실제 DB에 있는지 (없으면 재시도 경로로 읽었다는 뜻) */
  accountTypeSupported: boolean;
};

/**
 * 로그인 사용자(users.id) 한 행을 읽으면서 계정 유형까지 돌려준다.
 *  · columns 예: "name, role, company_id"  또는 "*"
 *  · columns 에 account_type 을 자동으로 붙여 조회하고,
 *    컬럼이 없다는 오류가 나면 account_type 만 뺀 목록으로 한 번 더 조회한다.
 */
export async function fetchUserProfile<T = any>(userId: string, columns = "*"): Promise<UserProfileResult<T>> {
  const isStar = columns.trim() === "*";
  const baseCols = columns
    .split(",")
    .map((c) => c.trim())
    .filter((c) => c && c !== "account_type");

  if (isStar) {
    const { data, error } = await supabase.from("users").select("*").eq("id", userId).single();
    const supported = !!data && Object.prototype.hasOwnProperty.call(data, "account_type");
    return { data: data as any, error, accountType: accountTypeOf(data), accountTypeSupported: supported };
  }

  const first = await supabase
    .from("users")
    .select([...baseCols, "account_type"].join(", "))
    .eq("id", userId)
    .single();

  if (first.error && isMissingAccountTypeColumn(first.error)) {
    // 컬럼 없이 재시도 — subscription_plan 도 같이 읽어야 마이그레이션 전
    // 개인 가입분(subscription_plan='personal')을 개인으로 알아본다.
    const retryCols = Array.from(new Set([...baseCols, "subscription_plan"]));
    const retry = await supabase
      .from("users")
      .select(retryCols.join(", ") || "*")
      .eq("id", userId)
      .single();
    return { data: retry.data as any, error: retry.error, accountType: accountTypeOf(retry.data), accountTypeSupported: false };
  }

  return { data: first.data as any, error: first.error, accountType: accountTypeOf(first.data), accountTypeSupported: true };
}
