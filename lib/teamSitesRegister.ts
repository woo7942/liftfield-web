// /team-sites 현장 등록 화면의 순수 헬퍼 모음
//  · 법정 QR 문자열 → 7자리 승강기 번호 파서
//  · 도로명주소 → 도로명 + 건물번호 분리 (「~번길」 포함)
//  · 관리업체명 정규화 비교 ((주) · ㈜ · 주식회사 · 공백 무시)
// 화면(page.tsx)과 검수 스크립트가 같은 함수를 쓰도록 별도 파일로 둔다.

export const SIDO_PREFIXES = [
  '서울특별시', '서울',
  '부산광역시', '부산',
  '대구광역시', '대구',
  '인천광역시', '인천',
  '광주광역시', '광주',
  '대전광역시', '대전',
  '울산광역시', '울산',
  '세종특별자치시', '세종',
  '경기도', '경기',
  '강원특별자치도', '강원도', '강원',
  '충청북도', '충북',
  '충청남도', '충남',
  '전북특별자치도', '전라북도', '전북',
  '전라남도', '전남',
  '경상북도', '경북',
  '경상남도', '경남',
  '제주특별자치도', '제주도', '제주',
];

/** '(우리집)' 같은 괄호 메모 제거 */
export function cleanAddressInput(raw: string): string {
  return String(raw ?? '').replace(/\([^)]*\)/g, '').trim();
}

/** 맨 앞의 시·도 이름 제거 ("경기도 파주시 …" → "파주시 …") */
export function stripSidoPrefix(raw: string): string {
  const q = String(raw ?? '').trim();
  for (const prefix of SIDO_PREFIXES) {
    if (q.startsWith(prefix)) {
      return q.slice(prefix.length).trim();
    }
  }
  return q;
}

/** 승강기 번호 정규화 — 숫자만 남겨 정확히 7자리(1234567 / 1234-567 둘 다 허용) */
export function normalizeElevatorNo(raw: string): { plain: string; formatted: string } | null {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  if (digits.length !== 7) return null;
  return {
    plain: digits,
    formatted: `${digits.slice(0, 4)}-${digits.slice(4)}`,
  };
}

/**
 * 법정 승강기 QR 문자열에서 7자리 승강기 번호를 꺼낸다.
 *  ① https://www.elevator.go.kr/qrcode.do?no_plaq=6021975
 *  ② https://m.elevator.go.kr/opn/qr/qrElvtrDtlInfo.do?elvtrMgtNo1=6021&elvtrMgtNo2=975
 *  ③ 하이픈 번호(6021-975)
 *  ④ 문자열 안의 7자리 연속 숫자(6021975)
 * 못 찾으면 null.
 */
export function parseQrElevatorNo(raw: string): string | null {
  if (!raw) return null;
  let text = String(raw).trim();
  if (!text) return null;
  try { text = decodeURIComponent(text); } catch { /* 인코딩이 깨진 문자열은 그대로 본다 */ }

  // ① no_plaq=7자리
  const p1 = text.match(/no_plaq\s*=\s*(\d{7})(?!\d)/i);
  if (p1) return p1[1];

  // ② elvtrMgtNo1(4자리) + elvtrMgtNo2(3자리)
  const q1 = text.match(/elvtrMgtNo1\s*=\s*(\d{4})(?!\d)/i);
  const q2 = text.match(/elvtrMgtNo2\s*=\s*(\d{3})(?!\d)/i);
  if (q1 && q2) return q1[1] + q2[1];

  // ②' elvtrMgtNo=7자리 형태
  const p2 = text.match(/elvtrMgtNo\s*=\s*(\d{7})(?!\d)/i);
  if (p2) return p2[1];

  // ③ 하이픈 번호 1234-567
  const p3 = text.match(/(?:^|\D)(\d{4})-(\d{3})(?!\d)/);
  if (p3) return p3[1] + p3[2];

  // ④ 7자리 연속 숫자 (앞뒤로 숫자가 더 붙어 있으면 제외)
  const p4 = text.match(/(?:^|\D)(\d{7})(?!\d)/);
  if (p4) return p4[1];

  // ⑤ 문자열 전체가 숫자·하이픈뿐인 경우
  const norm = normalizeElevatorNo(text);
  if (norm && /^[0-9\s-]+$/.test(text)) return norm.plain;

  return null;
}

/**
 * 주소 문자열에서 도로명과 건물번호를 분리한다.
 *  "소라지로 195번길 47-20"  → { road: '소라지로195번길', number: '47-20' }
 *  "소라지로195번길 47-20"   → { road: '소라지로195번길', number: '47-20' }
 *  "경기도 파주시 교하로 500" → { road: '교하로', number: '500' }
 *  "금촌동 45-2"            → null (지번주소는 도로명 파싱 대상이 아님)
 */
export function extractRoadAndNumber(q: string): { road: string; number: string } | null {
  const text = String(q ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const m = text.match(/([가-힣A-Za-z]+(?:로|길))(?:\s?(\d+)번길)?\s*(\d+(?:-\d+)?)(?![0-9-]|번길)/);
  if (!m) return null;
  const road = m[1] + (m[2] ? `${m[2]}번길` : '');
  return { road, number: m[3] };
}

/**
 * 카카오 장소검색의 road_address_name("경기도 파주시 소라지로195번길 47-20")을
 * 도로명/번지로 분리한다. 시·도 접두어가 있어도 동작한다.
 */
export function splitRoadAddress(roadAddress: string): { road: string; number: string } | null {
  const cleaned = cleanAddressInput(stripSidoPrefix(roadAddress || ''));
  return extractRoadAndNumber(cleaned);
}

/**
 * 관리업체명 정규화 — 공백 · (주) · ㈜ · 주식회사 등을 제거하고 비교용 문자열로 만든다.
 *  "(주)동성엘리베이터" == "동성 엘리베이터" == "주식회사 동성엘리베이터"
 */
export function normalizeCompanyName(name?: string | null): string {
  return String(name ?? '')
    .replace(/\(주\)|\(유\)|\(사\)|㈜|㈲|주식회사|유한회사|유한책임회사|합자회사|합명회사/g, '')
    .replace(/[\s\-_.]/g, '')
    .toLowerCase();
}

/** 공공데이터 관리업체명(mnt_cpny_nm)이 우리 회사인지 — 정규화 후 부분일치 */
export function companyNamesMatch(mntCpnyNm?: string | null, companyDisplayName?: string | null): boolean {
  const row = normalizeCompanyName(mntCpnyNm);
  const mine = normalizeCompanyName(companyDisplayName);
  if (!row || !mine) return false;
  return row.includes(mine);
}
