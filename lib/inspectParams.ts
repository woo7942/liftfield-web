// lib/inspectParams.ts
// ─────────────────────────────────────────────────────────────
// /api/inspect 공공데이터(한국승강기안전공단 검사이력) 업스트림 파라미터 검증·조립 (P3-1)
//  · elevator_no: 숫자 7자리(하이픈 표기 1234-567 허용) → 숫자만 남겨 반환
//  · fail_cd: 영문·숫자·. _ - 만 1~40자 (화이트리스트) — & = ? # 공백 등 주입 문자 차단
//  · 업스트림 URL 에 넣기 전 encodeURIComponent 적용
//  · serviceKey 는 기존 동작 그대로 그대로 붙인다(환경변수에 이미 인코딩된 키가 들어 있음 — 이중 인코딩 금지)
// ─────────────────────────────────────────────────────────────

export const INSPECT_BASE_URL = 'https://apis.data.go.kr/B553664/ElevatorInspectsafeService';

export type InspectType = 'history' | 'fail';

export type InspectUrlBuild =
  | { ok: true; url: string }
  | { ok: false; error: string };

/** elevator_no 검증 — 7자리 숫자 또는 4-3 하이픈 표기만 허용, 숫자 7자리로 정규화 */
export function normalizeElevatorNo(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (/^\d{7}$/.test(s)) return s;
  if (/^\d{4}-\d{3}$/.test(s)) return s.replace('-', '');
  return null;
}

/** fail_cd 검증 — 영문·숫자·점·밑줄·하이픈만(1~40자) 화이트리스트 */
export function normalizeFailCd(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!/^[0-9A-Za-z._-]{1,40}$/.test(s)) return null;
  return s;
}

export function buildInspectUrl(args: {
  serviceKey: string;
  type: string | null | undefined;
  elevatorNo?: string | null;
  failCd?: string | null;
  baseUrl?: string;
}): InspectUrlBuild {
  const base = String(args.baseUrl || INSPECT_BASE_URL).replace(/\/+$/, '');
  const type = args.type;
  if (type === 'history') {
    if (!args.elevatorNo) return { ok: false, error: 'elevator_no is required' };
    const no = normalizeElevatorNo(args.elevatorNo);
    if (!no) return { ok: false, error: 'elevator_no 형식이 올바르지 않아요. (숫자 7자리)' };
    return {
      ok: true,
      url: `${base}/getInspectsafeList?serviceKey=${args.serviceKey}&elevator_no=${encodeURIComponent(no)}&numOfRows=50&pageNo=1`,
    };
  }
  if (type === 'fail') {
    if (!args.failCd) return { ok: false, error: 'fail_cd is required' };
    const cd = normalizeFailCd(args.failCd);
    if (!cd) return { ok: false, error: 'fail_cd 형식이 올바르지 않아요.' };
    return {
      ok: true,
      url: `${base}/getInspectFailList?serviceKey=${args.serviceKey}&fail_cd=${encodeURIComponent(cd)}&numOfRows=50&pageNo=1`,
    };
  }
  return { ok: false, error: 'invalid type' };
}
