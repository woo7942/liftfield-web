// lib/hiddenTeams.ts
// ─────────────────────────────────────────────────────────────
// 회사별 '홈·연차 현황에서 숨길 팀' 설정 해석 헬퍼 (91단계)
//
//  · 저장 위치: public.companies.hidden_teams (text[], not null default '{}')
//      예) 동성엘리베이터 = ['운영팀']  → 예전 HIDDEN_TEAMS 하드코딩과 똑같이 동작
//          다른 회사    = []            → '운영팀' 이라는 이름의 팀이 있어도 그대로 보인다
//  · 예전(app/dashboard/page.tsx · components/leave/LeaveAdminView.tsx)에는
//    HIDDEN_TEAMS = ['운영팀'] 이 하드코딩되어 있어 타사 '운영팀'까지 숨겨졌다.
//    그 값을 회사 설정으로 옮긴 것이 이 파일 — 숨김 규칙은 '회사가 저장한 팀 이름만' 이다.
//  · 값이 없거나(null) 잘못돼도 안전: 비배열 → 숨김 0 · 공백/빈 문자열 무시 · 중복 제거 · 최대 30개·각 40자.
//  · 읽기 전용 설정 — 쓰기 UI 없음(운영 SQL 로만 변경). DB: supabase/migration_company_hidden_teams.sql
// ─────────────────────────────────────────────────────────────

export const MAX_HIDDEN_TEAMS = 30;
export const MAX_HIDDEN_TEAM_LEN = 40;

function parseMaybeJson(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** companies.hidden_teams(또는 비슷한 모양) → 정제된 팀 이름 목록 (없으면 []) */
export function normalizeHiddenTeams(raw: unknown): string[] {
  const out: string[] = [];
  for (const v of parseMaybeJson(raw)) {
    if (typeof v !== 'string') continue;
    const t = v.trim().slice(0, MAX_HIDDEN_TEAM_LEN);
    if (!t || out.includes(t)) continue;
    out.push(t);
    if (out.length >= MAX_HIDDEN_TEAMS) break;
  }
  return out;
}

/** 이 팀 이름이 이 회사에서 숨김으로 설정돼 있는지 */
export function isTeamHidden(team: string | null | undefined, hidden: unknown): boolean {
  if (!team) return false;
  return normalizeHiddenTeams(hidden).includes(team);
}

/** 팀 목록에서 회사가 숨김으로 설정한 팀만 제거 (설정 없음 → 원본 그대로) */
export function filterVisibleTeams<T extends string>(teams: readonly T[], hidden: unknown): T[] {
  const h = normalizeHiddenTeams(hidden);
  if (h.length === 0) return [...teams];
  return teams.filter((t) => !h.includes(String(t).trim()));
}
