// lib/subscription.ts
// ─────────────────────────────────────────────────────────────
// 운영자 콘솔(/admin · /admin/companies) 구독·만료·가입경로 공용 헬퍼 (순수 함수 · 클라이언트 전용)
//  · 만료 기준: **만료일 당일 23:59:59 KST 까지 유효**
//    - 저장이 `new Date('YYYY-MM-DD').toISOString()`(UTC 자정 = 09:00 KST)인 기존 행도
//      "그 날은 만료 아님" 으로 흡수하고, 새 저장은 `YYYY-MM-DDT23:59:59+09:00` 로 정규화한다.
//  · 가입경로: `web` · `web_signup` → 'web' / 그 외(app·null·레거시) → 'app'
//    (가입은 전부 created_from:'web_signup' 로 저장되는데 예전 통계는 'web'만 세서 50% 버그가 났다)
//  · max_members 선택지·저장 규칙
// ─────────────────────────────────────────────────────────────

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }); // 'YYYY-MM-DD'

/** KST 날짜 문자열(YYYY-MM-DD) */
export function kstDateStr(d: Date): string {
  return KST_DAY.format(d);
}

/** 만료일은 '그 날의 끝(KST 23:59:59)'까지 유효 — date-only 저장(UTC 자정)도 그날은 만료 아님 */
export function isSubscriptionExpired(end?: string | null, now: Date = new Date()): boolean {
  if (!end) return false;
  const d = new Date(end);
  if (isNaN(d.getTime())) return false;
  return kstDateStr(d) < kstDateStr(now);
}

/** 만료일(KST 그날 끝)까지 남은 일수 — 지났으면 0 이하 */
export function daysUntil(end?: string | null, now: Date = new Date()): number | null {
  if (!end) return null;
  const d = new Date(end);
  if (isNaN(d.getTime())) return null;
  const ms = new Date(`${kstDateStr(d)}T23:59:59+09:00`).getTime() - now.getTime();
  return Math.ceil(ms / 86400000);
}

/** 가입경로: web·web_signup → 'web', 그 외(app·null·레거시) → 'app' */
export function createdFromKind(v?: string | null): 'web' | 'app' {
  return v === 'web' || v === 'web_signup' ? 'web' : 'app';
}

/** `<input type="date">` 값(YYYY-MM-DD) → KST 그날 끝 ISO(23:59:59+09:00). 빈 값이면 null */
export function endOfKstDayIso(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T23:59:59+09:00`);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** 최대 인원 선택지 — 기본 7종 + 현재 값(1~100, 예: 1명)이 있으면 함께 보여준다 */
export function maxMemberOptions(current?: number | null): number[] {
  const set = new Set<number>([5, 10, 15, 20, 30, 50, 100]);
  if (current != null && current >= 1 && current <= 100) set.add(current);
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * 저장할 max_members — 관리자 플랜(company)일 때만 새 선택값, 아니면 기존 값 유지.
 * (예전에는 company 가 아니면 1 로 덮어써서 '최대 1명' 이 됐다)
 */
export function nextMaxMembers(plan: string, selected: number, prev?: number | null): number {
  if (plan === 'company') return selected && selected >= 1 ? selected : 5;
  return prev && prev >= 1 ? prev : (selected && selected >= 1 ? selected : 5);
}

// ─────────────────────────────────────────────────────────────
// 회사 소속 멤버의 구독 = 회사 구독 통일 (2027-01-01 · 보스: "전호준도 회사소속이니까 회사 구독날짜를 따라가야하잖아")
//   · 회사 소속 일반 멤버(account_type='company' · company_id 있음 · role='admin' 아님 · super_admin 아님)는
//     자기 users.subscription_* 행 대신 그 회사 대표 관리자(admin) 행의 구독 플랜·상태·만료일을 따른다.
//   · '대표 관리자' 기준은 DB RPC get_company_subscription 과 같은 규칙:
//     company_id 같은 role='admin' 중 created_at 오름차순(없는 행은 뒤) · id 오름차순 첫 행.
//   · 이 파일은 순수 함수만 둔다(DB·네트워크 없음) — 운영자 콘솔 표시·판정에만 쓴다.
// ─────────────────────────────────────────────────────────────

export interface SubCarrierFields {
  id: string;
  name?: string | null;
  role?: string | null;
  company_id?: string | null;
  created_at?: string | null;
  super_admin?: boolean | null;
  account_type?: string | null;
  subscription_plan?: string | null;
  subscription_status?: string | null;
  subscription_end_date?: string | null;
  max_members?: number | null;
  data_deletion_at?: string | null;
}

/** 회사 대표 관리자 — get_company_subscription RPC 와 같은 규칙 (created_at 오름차순 · nulls last · id 오름차순) */
export function representativeAdmin<T extends SubCarrierFields>(users: T[], companyId?: string | null): T | null {
  if (!companyId || companyId === '__system__') return null;
  const admins = users.filter((u) => u && u.company_id === companyId && u.role === 'admin' && !u.super_admin);
  if (!admins.length) return null;
  admins.sort((a, b) => {
    const ca = String(a.created_at || '');
    const cb = String(b.created_at || '');
    if (ca !== cb) { if (!ca) return 1; if (!cb) return -1; return ca < cb ? -1 : 1; }
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
  return admins[0];
}

/** 회사 소속 일반 멤버인가 (계정 유형 company · company_id 있음 · 관리자/super_admin 아님) */
export function isCompanyMember(u: SubCarrierFields): boolean {
  if (u.super_admin) return false;
  if (u.role === 'admin') return false;
  if (!u.company_id || u.company_id === '__system__') return false;
  if (u.account_type && u.account_type !== 'company') return false;
  return true;
}

export interface EffectiveSubscription {
  /** self = 본인 행 기준 · company = 회사 대표 관리자 행 기준(회사 소속 일반 멤버) */
  source: 'self' | 'company';
  /** 기준이 되는 행의 id (본인 또는 회사 대표 관리자) */
  carrierId: string;
  carrierName: string;
  subscription_plan?: string | null;
  subscription_status?: string | null;
  subscription_end_date?: string | null;
  max_members?: number | null;
  data_deletion_at?: string | null;
}

/** 운영자 콘솔 표시·판정용 '실제 적용 구독' — 회사 소속 일반 멤버는 회사(대표 관리자) 구독을 따른다 */
export function effectiveSubscription<T extends SubCarrierFields>(u: T, all: T[]): EffectiveSubscription {
  const self: EffectiveSubscription = {
    source: 'self', carrierId: u.id, carrierName: String(u.name || ''),
    subscription_plan: u.subscription_plan ?? null, subscription_status: u.subscription_status ?? null,
    subscription_end_date: u.subscription_end_date ?? null, max_members: u.max_members ?? null,
    data_deletion_at: u.data_deletion_at ?? null,
  };
  if (!isCompanyMember(u)) return self;
  const rep = representativeAdmin(all, u.company_id);
  if (!rep) return self; // 대표 관리자 행이 없으면 기존처럼 본인 행으로 (안전 폴백)
  return {
    source: 'company', carrierId: rep.id, carrierName: String(rep.name || ''),
    subscription_plan: rep.subscription_plan ?? null, subscription_status: rep.subscription_status ?? null,
    subscription_end_date: rep.subscription_end_date ?? null, max_members: rep.max_members ?? null,
    data_deletion_at: rep.data_deletion_at ?? null,
  };
}
