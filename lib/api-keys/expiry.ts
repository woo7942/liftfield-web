// lib/api-keys/expiry.ts
// ─────────────────────────────────────────────────────────────
// API 키 만료 임박(D-7) 판정 · 원버튼 연장(+90일 / +1년) 계산 · 만료 알림 문구/수신자 계획
//  · 순수 함수만 둔다(서버 라우트 · 일일 크론 · 설정 화면 카드가 함께 import).
//  · 날짜 경계는 모두 KST(Asia/Seoul) 달력 기준 — "오늘 만료 = D-0", "어제 만료 = D-1(음수, 대상 아님)".
// ─────────────────────────────────────────────────────────────

/** 만료 며칠 전부터 알림·배지를 띄울지 (D-7 ~ D-0) */
export const KEY_EXPIRY_ALERT_DAYS = 7;
/** 관리자 원버튼 연장 프리셋(일) */
export const EXTEND_DAYS_SHORT = 90;
export const EXTEND_DAYS_LONG = 365;
/** 팀원 본인 연장 고정값(일) */
export const MEMBER_EXTEND_DAYS = 90;
/** 만료일 최대 상한 — 지금부터 3,650일(약 10년) */
export const MAX_KEY_DAYS = 3650;

const DAY_MS = 86400000;
const KST_OFFSET_MS = 9 * 3600 * 1000;

/** epoch(ms) → KST 달력 날짜 'YYYY-MM-DD' */
export function kstDateOf(ms: number): string {
  const d = new Date(ms + KST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** epoch(ms) → KST 달력상 일 번호 (날짜 차이 계산용) */
export function kstDayNumber(ms: number): number {
  return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

/**
 * 만료일까지 남은 KST 달력 일수.
 *  · 오늘 만료 = 0 · 내일 만료 = 1 · 어제 만료 = -1 · 만료일 없음/잘못된 값 = null
 */
export function daysUntilExpiry(expiresAt: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (!expiresAt) return null;
  const t = new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return null;
  return kstDayNumber(t) - kstDayNumber(nowMs);
}

/** 알림·배지 대상인가: D-7 ~ D-0 (만료일 당일 포함 · 이미 지난 날은 제외) */
export function isExpiryAlertDue(expiresAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  const d = daysUntilExpiry(expiresAt, nowMs);
  return d !== null && d >= 0 && d <= KEY_EXPIRY_ALERT_DAYS;
}

export type ExtendResult = {
  /** 새 만료일 ISO */
  expiresAt: string;
  /** 지금 + 3,650일 상한에 걸려 잘렸는지 */
  capped: boolean;
  /** 기존 만료일과 실제로 달라졌는지 (false = 이미 상한과 같음 → 연장 불가) */
  changed: boolean;
};

/**
 * 원버튼 연장 계산.
 *  · 현재 만료일이 아직 남아 있으면 그 날짜 위에 누적(+extendDays)
 *  · 이미 만료됐거나 만료일이 없으면 지금부터 +extendDays
 *  · 결과는 지금부터 최대 3,650일까지만 — 넘으면 상한에서 자른다(capped=true)
 *  · 기존 만료일이 이미 상한을 넘어 있으면 줄이지 않고 그대로 둔다(changed=false)
 */
export function computeExtendedExpiry(
  curExpiresAt: string | null | undefined,
  extendDays: number,
  nowMs: number = Date.now()
): ExtendResult {
  const ext = Math.max(1, Math.floor(Number(extendDays) || 0));
  const curMs = curExpiresAt ? new Date(curExpiresAt).getTime() : NaN;
  const curIso = Number.isFinite(curMs) ? new Date(curMs).toISOString() : null;
  const capMs = nowMs + MAX_KEY_DAYS * DAY_MS;
  // 상한의 하루 안쪽(사실상 최대 만료일)이거나 이미 넘어 있으면 줄이지 않고 그대로 둔다 → 연장 불가
  if (curIso && curMs >= capMs - DAY_MS) return { expiresAt: curIso, capped: true, changed: false };
  const baseMs = curIso && curMs > nowMs ? curMs : nowMs;
  let target = baseMs + ext * DAY_MS;
  let capped = false;
  if (target > capMs) {
    target = capMs;
    capped = true;
  }
  const iso = new Date(target).toISOString();
  return { expiresAt: iso, capped, changed: iso !== curIso };
}

// ── 만료 알림(일일 크론) 문구 · 수신자 계획 ─────────────────────

export type ExpiryKeyInfo = {
  id: string;
  company_id?: string | null;
  role: 'admin' | 'field' | string;
  name?: string | null;
  key_last4?: string | null;
  owner_user_id?: string | null;
  owner_name?: string | null;
  member_user_id?: string | null;
  member_name?: string | null;
  team_name?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
};

export type ExpiryPush = { title: string; body: string; url: string; tag: string };

/** 알림 문구에 쓸 키 이름 — 현장 키는 "파주 1팀 현장 키", 관리자 키는 키 이름 */
export function keyExpiryDisplayLabel(k: Pick<ExpiryKeyInfo, 'role' | 'name' | 'team_name'>): string {
  if (k.role === 'field') {
    const team = String(k.team_name || '').trim();
    return `${team ? `${team} ` : ''}현장 키`;
  }
  const nm = String(k.name || '').trim();
  return nm || '관리자 키';
}

export function buildKeyExpiryPush(
  k: Pick<ExpiryKeyInfo, 'id' | 'role' | 'name' | 'key_last4' | 'team_name'>,
  daysLeft: number,
  opts?: { expired?: boolean }
): ExpiryPush {
  const d = Math.max(0, Math.floor(daysLeft));
  const label = keyExpiryDisplayLabel(k);
  const tail = k.key_last4 ? `(…${k.key_last4})` : '';
  const when = d === 0 ? (opts?.expired ? '오늘 만료됐어요' : '오늘 만료돼요') : `${d}일 뒤 만료돼요`;
  const canExtend = k.role === 'field' ? '+90일 연장' : '+90일 · +1년 연장';
  return {
    title: `[LiftField] API 키 만료 D-${d}`,
    body: `${label}${tail}가 ${when}. 설정에서 ${canExtend}할 수 있어요.`,
    url: '/settings',
    tag: `api-key-expiry-${k.id}`,
  };
}

export type ExpiryUser = {
  id: string;
  name?: string | null;
  role?: string | null;
  company_id?: string | null;
  is_active?: boolean | null;
  deleted_at?: string | null;
  account_type?: string | null;
  super_admin?: boolean | null;
};

export type ExpiryRecipient = { id: string; name: string; kind: 'owner' | 'member' | 'admin' };
export type ExpiryAlertPlan = {
  key: ExpiryKeyInfo;
  daysLeft: number;
  expired: boolean;
  recipients: ExpiryRecipient[];
  push: ExpiryPush;
};

function isUsableUser(u: ExpiryUser | undefined | null): u is ExpiryUser {
  if (!u || !u.id) return false;
  if (u.deleted_at != null) return false;
  if (u.is_active === false) return false;
  if (String(u.account_type || 'company') === 'personal') return false;
  return true;
}

/**
 * 만료 임박 키별 수신자 계획.
 *  · 관리자 키 : 키 소유자(owner_user_id) + 같은 회사 활성 관리자(role='admin')
 *  · 현장 키   : 팀원 본인(member_user_id) + 같은 회사 활성 관리자(role='admin') — 둘 다!
 *  · 폐기된 키 · 만료 D-7~D-0 밖의 키 · 개인 계정 · 비활성/삭제 사용자 제외 · 수신자 중복 제거
 */
export function planKeyExpiryAlerts(keys: ExpiryKeyInfo[], users: ExpiryUser[], nowMs: number = Date.now()): ExpiryAlertPlan[] {
  const byId = new Map<string, ExpiryUser>();
  for (const u of users || []) if (u && u.id) byId.set(String(u.id), u);

  const companyAdmins = new Map<string, ExpiryUser[]>();
  for (const u of users || []) {
    if (!isUsableUser(u)) continue;
    if (u.role !== 'admin') continue;
    const cid = String(u.company_id || '');
    if (!cid) continue;
    const list = companyAdmins.get(cid);
    if (list) list.push(u);
    else companyAdmins.set(cid, [u]);
  }

  const plans: ExpiryAlertPlan[] = [];
  for (const k of keys || []) {
    if (!k || !k.id) continue;
    if (k.revoked_at) continue;
    const daysLeft = daysUntilExpiry(k.expires_at, nowMs);
    if (daysLeft === null || daysLeft < 0 || daysLeft > KEY_EXPIRY_ALERT_DAYS) continue;
    const expMs = new Date(k.expires_at as string).getTime();
    const expired = Number.isFinite(expMs) && expMs <= nowMs;
    const cid = String(k.company_id || '');

    const recipients: ExpiryRecipient[] = [];
    const seen = new Set<string>();
    const add = (id: string | null | undefined, name: string | null | undefined, kind: ExpiryRecipient['kind']) => {
      const sid = String(id || '');
      if (!sid || seen.has(sid)) return;
      seen.add(sid);
      recipients.push({ id: sid, name: String(name || ''), kind });
    };

    // 1) 키 주인(본인) 먼저 — 같은 회사 소속 활성 사용자일 때만
    const primaryId = k.role === 'admin' ? k.owner_user_id : k.member_user_id;
    if (primaryId) {
      const u = byId.get(String(primaryId));
      if (isUsableUser(u) && String(u.company_id || '') === cid) {
        add(String(primaryId), u.name || (k.role === 'admin' ? k.owner_name : k.member_name), k.role === 'admin' ? 'owner' : 'member');
      }
    }

    // 2) 같은 회사 활성 관리자 전원
    for (const u of companyAdmins.get(cid) || []) {
      add(String(u.id), u.name || '', 'admin');
    }

    if (recipients.length === 0) continue;
    plans.push({
      key: k,
      daysLeft,
      expired,
      recipients,
      push: buildKeyExpiryPush(k, daysLeft, { expired }),
    });
  }

  plans.sort((a, b) => a.daysLeft - b.daysLeft || String(a.key.company_id || '').localeCompare(String(b.key.company_id || '')) || String(a.key.id).localeCompare(String(b.key.id)));
  return plans;
}
