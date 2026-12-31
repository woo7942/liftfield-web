// ─────────────────────────────────────────────
// 점검 캘린더 공용 날짜 유틸 (로컬 시간대 기준)
// ─────────────────────────────────────────────

// ── 점검 탭 전용 색 (슬레이트 네이비 #2B4257) ──
//    .lf-insp 스코프의 --lf-* 토큰과 같은 값. 기능색(완료/공사/경고)은 유지한다.
// ※ 2026-12-29 12단계 다크모드: 하드코딩 hex → CSS 변수(--insp-*) 참조로 전환.
//    라이트 값은 기존 hex 와 동일(회귀 0), 다크 값은 globals.css :root[data-theme="dark"] 에서 지정.
export const NV = {
  accent: 'var(--insp-accent)',
  accentFill: 'var(--insp-accent-fill)',
  accentTint: 'var(--insp-accent-tint)',
  onAccent: 'var(--insp-on-accent)',
  deep: 'var(--insp-deep)',
  soft: 'var(--insp-soft)',
  line: 'var(--insp-line)',
  ink: 'var(--insp-ink)',
  inkSoft: 'var(--insp-ink-soft)',
  muted: 'var(--insp-muted)',
  tabInactive: 'var(--insp-tab-inactive)',
  faint: 'var(--insp-faint)',
  border: 'var(--insp-border)',
  bg: 'var(--insp-bg)',
  surface: 'var(--insp-surface)',
  surface2: 'var(--insp-surface-2)',
  card: 'var(--insp-card)',
  chipSoft: 'var(--insp-chip-soft)',
  offDay: 'var(--insp-off-day)',
  offDayText: 'var(--insp-off-day-text)',
  redDay: 'var(--insp-red-day)',
  warnBg: 'var(--insp-warn-bg)',
  warnBorder: 'var(--insp-warn-border)',
  warnText: 'var(--insp-warn-text)',
  warnBadge: 'var(--insp-warn-badge)',
  onWarn: 'var(--insp-on-warn)',
  holidayBg: 'var(--insp-holiday-bg)',
  ok: 'var(--insp-ok)',
  warn: 'var(--insp-warn)',
  danger: 'var(--insp-danger)',
  selBg: 'var(--insp-sel-bg)',
  selRing: 'var(--insp-sel-ring)',
  selBadgeBg: 'var(--insp-sel-badge-bg)',
  selBadgeFg: 'var(--insp-sel-badge-fg)',
} as const;

export const WEEK_KO = ['일', '월', '화', '수', '목', '금', '토'];

export const pad = (n: number) => String(n).padStart(2, '0');

export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** 'YYYY-MM-DD' → 로컬 자정 Date (문자열을 new Date()에 바로 넣으면 UTC로 밀리는 문제 방지) */
export function toDate(s: string): Date {
  const [y, m, d] = String(s || '').split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

export const fromDate = (d: Date) => ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());

export const todayStr = () => fromDate(new Date());

export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setDate(d.getDate() + n);
  return fromDate(d);
}

/** n개월 뒤 — 31일처럼 없는 날짜는 그 달 마지막 날로 맞춤 (매월 반복용) */
export function addMonths(s: string, n: number): string {
  const d = toDate(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return fromDate(d);
}

/**
 * 시작일 기준 n개월 뒤 — 매월 반복에서 날짜가 밀리지 않게(1/31 → 2/28 → 3/31)
 * 반드시 '원래 시작일'을 기준으로 계산해야 함
 */
export function addMonthsAnchored(start: string, n: number): string {
  const s = toDate(start);
  const y = s.getFullYear();
  const m0 = s.getMonth() + n;
  const last = new Date(y, m0 + 1, 0).getDate();
  return fromDate(new Date(y, m0, Math.min(s.getDate(), last)));
}

export const daysBetween = (a: string, b: string) =>
  Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);

export const minS = (a: string, b: string) => (a < b ? a : b);
export const maxS = (a: string, b: string) => (a > b ? a : b);

export const monthRange = (y: number, m: number) => ({
  start: ymd(y, m, 1),
  end: ymd(y, m, new Date(y, m, 0).getDate()),
});

/** 월간 그리드 6주 (앞/뒤 달 날짜 포함) — 각 주는 7일 문자열 배열 */
export function monthWeeks(y: number, m: number): string[][] {
  const first = new Date(y, m - 1, 1);
  const pad0 = first.getDay();
  const start = addDays(ymd(y, m, 1), -pad0);
  const weeks: string[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: string[] = [];
    for (let i = 0; i < 7; i++) row.push(addDays(start, w * 7 + i));
    weeks.push(row);
    // 다음 주가 전부 다음 달이면 6주를 다 그리지 않음
    if (w >= 3 && row[6].slice(0, 7) !== `${y}-${pad(m)}` && row[0].slice(0, 7) !== `${y}-${pad(m)}`) {
      weeks.pop();
      break;
    }
  }
  return weeks;
}

export const fmtDate = (s: string) => {
  if (!s) return '';
  const [y, m, d] = s.split('-');
  return `${Number(m)}월 ${Number(d)}일`;
};

export const fmtRange = (s: string, e: string) => {
  if (!e || e === s) return fmtDate(s);
  if (s.slice(0, 7) === e.slice(0, 7)) return `${fmtDate(s)} ~ ${Number(e.slice(8, 10))}일`;
  return `${fmtDate(s)} ~ ${fmtDate(e)}`;
};

export const dowOf = (s: string) => toDate(s).getDay();

// ── 시간(선택) — 'HH:MM' (input[type=time] 값) ──
export const fmtTime = (t?: string | null) => (t ? String(t).slice(0, 5) : '');

/** 종일이 아니고 시작/종료 시간이 있을 때만 표시 */
export const hasTime = (ev: any) => !!ev && ev.all_day === false && !!(ev.start_time || ev.end_time);

export const timeLabel = (ev: any): string => {
  if (!hasTime(ev)) return '';
  const a = fmtTime(ev.start_time);
  const b = fmtTime(ev.end_time);
  if (a && b) return a === b ? a : `${a} ~ ${b}`;
  return a || b;
};

/**
 * 자동 배분 — 몫 + 나머지 균등 배분.
 *  · 예전 Math.ceil 방식은 4대/3일 → 2·2·0, 9대/4일 → 3·3·3·0 처럼 마지막 날이 빈칸이 됐다.
 *  · 지금은 몫(floor)을 깔고 앞 날짜부터 나머지를 1대씩 더한다.
 *    4대/3일 → 2·1·1 · 9대/4일 → 3·2·2·2 · 9대/3일 → 3·3·3 · 2대/3일 → 1·1·0(대수<일수일 때만 비는 날이 생김)
 */
export function splitEvenly<T>(items: T[], days: number): T[][] {
  const n = Math.max(0, Math.floor(days));
  const out: T[][] = Array.from({ length: n }, () => []);
  if (n === 0 || items.length === 0) return out;
  const base = Math.floor(items.length / n);
  const rem = items.length % n;
  let k = 0;
  for (let d = 0; d < n; d++) {
    const take = base + (d < rem ? 1 : 0);
    out[d] = items.slice(k, k + take);
    k += take;
  }
  return out;
}

/**
 * 반복 전개된 occurrence 의 특정 날짜에 해당하는 날짜별 배정(plan) 찾기.
 *  · 반복이 없으면 plan.date === day
 *  · 매주/매월 반복이면 occurrence 시작일(occStart)에서 며칠째인지로 원래 배정을 찾는다.
 */
export function planForDay(ev: any, occStart: string, day: string): any | null {
  const plans = Array.isArray(ev?.plans) ? ev.plans : [];
  if (!plans.length) return null;
  const idx = daysBetween(occStart, day);
  if (idx >= 0) {
    const key = ev.start_date ? addDays(ev.start_date, idx) : day;
    const hit = plans.find((p: any) => p.date === key);
    if (hit) return hit;
  }
  return plans.find((p: any) => p.date === day) || null;
}

export const isWeekend = (s: string) => [0, 6].includes(dowOf(s));

// ─────────────────────────────────────────────
// 메모(memo) 속 검사원 파싱 — 날짜 상세 카드 · 목록 보기에서 '검사원' 칩 표시용
//
//  실제 승강기민원24 주간 동기화 메모(2026-12-30 실서버 확인):
//    "정기검사 2026-12-31 13:00 / 승강기민원24 / 검사자 이종우·김해중 / 티센크루프엘리베이터코리아(주)"
//    "정기검사 2027-01-06 09:30 / 승강기민원24 / 검사자 - / 티케이엘리베이터코리아(주)강서지사"
//    "정기검사 2027-01-11 10:20 / 승강기민원24 / 티케이엘리베이터코리아(주)" (검사자 항목 없음)
//  손으로 적은 메모도 받는다 — "검사원: 홍길동, 김철수", "담당 검사원 홍길동(010-…) / 동성"
//
//  안전장치: 라벨(검사원·검사자)이 있을 때만, 라벨 단위로 값을 끊고, 토큰이
//  '성씨로 시작하는 한글 2~4자 + 흔한 일반 단어 제외' 일 때만 이름으로 본다.
//  이름이 없으면 빈 배열 → 칩을 숨긴다.
// ─────────────────────────────────────────────
const SURNAMES_ONE = new Set(
  ('김 이 박 최 정 강 조 윤 장 임 한 오 서 신 권 황 안 송 류 유 홍 전 고 문 양 손 배 백 허 남 심 노 하 곽 성 차 주 우 구 민 진 지 엄 채 원 천 방 공 현 함 변 엽 마 길 연 위 표 명 기 반 왕 금 옥 육 인 맹 제 모 탁 국 여 봉 사 부 태 은 편 용 예 경 석 선 설 감 견 순').split(' ')
);
const SURNAMES_TWO = ['남궁', '황보', '제갈', '선우', '사공', '서문', '독고', '동방', '어금', '사마', '공손'];
// 라벨 뒤에 와도 사람 이름이 아닌 흔한 단어 — "검사원 배정" · "검사자 미정" 같은 메모를 이름으로 오인하지 않게.
const NAME_STOP_WORDS = new Set([
  // 검사 현장 메모에 자주 붙는 말
  '배정', '연락', '변경', '변동', '신청', '접수', '확인', '완료', '예정', '요청', '처리', '정기', '점검', '일정', '시간', '날짜',
  '장소', '위치', '번호', '전화', '연락처', '이메일', '메모', '비고', '명단', '소속', '직책', '직급', '구분', '교육', '미정',
  '없음', '필요', '불가', '가능', '제외', '포함', '동반', '입회', '대기', '출발', '도착', '진행', '취소', '연기', '확정', '참고',
  '주의', '안내', '담당', '기사', '선임', '사원', '팀장', '소장', '과장', '차장', '부장', '대리', '주임', '책임', '관계자', '업체', '기관',
  '회사', '민원', '승강기', '엘리베이터', '요금', '비용', '견적', '계약', '보험', '관리', '운영', '안전', '현장', '시공', '제작', '납품',
  '설치', '교체', '수리', '보수', '정비', '조치',
  // 성씨 첫 글자로 시작하는 흔한 말
  '이상', '이하', '이번', '이전', '이후', '이동', '이탈', '이유', '이외', '이내', '이곳', '이때', '이날',
  '최대', '최소', '최근', '정도', '정상', '정리', '정비', '정지', '정면', '정문', '정전', '조명', '조정', '조절', '조립', '조기', '조건', '조사', '조작', '조합',
  '전기', '전원', '전체', '전등', '전선', '전압', '전화', '전방', '전면', '전날', '전일', '전달', '전송', '전문', '전용', '전환', '전후', '전부', '전동',
  '강의', '강제', '강선', '강도', '강화', '고장', '공사', '공구', '공간', '공지', '공용', '공동', '공급', '공정', '공유', '공인',
  '구역', '구간', '구성', '구동', '구청', '구멍', '구조', '권한', '권장', '문의', '문제', '문짝', '문열림', '문닫힘', '문앞', '문틀', '박스',
  '배관', '배수', '배터리', '배전', '배열', '배출', '배송', '배선', '백업', '백색', '서류', '서식', '서면', '서울', '서쪽', '서명', '서비스', '서버',
  '신청', '신규', '신호', '신속', '신문', '신축', '안전', '안내', '안쪽', '안경', '안됨', '양식', '양쪽', '양호', '양면', '우선', '우측', '우천',
  '유지', '유입', '유선', '유연', '유리', '유출', '유효', '유사', '유료', '유무', '윤활', '장비', '장애', '장소', '장력', '장착', '장치',
  '주차', '주문', '주기', '주말', '주변', '주요', '주간', '주소', '주택', '주방', '주입', '지급', '지하', '지정', '지역', '지연', '지도', '지붕', '지점', '지침', '지지',
  '차량', '차단', '차주', '하자', '하단', '하차', '하행', '하중', '하부', '하향', '하늘', '한번', '한도', '한쪽', '한계', '한대', '함수', '현장', '현재', '현상', '현황', '현관',
  '홍보', '확인', '확보', '확대', '화재', '화면', '화상', '화물', '화장', '후면', '후방', '후속', '남은', '남아', '남측', '남쪽', '노후', '노란', '노선',
  '다음', '다수', '다리', '도어', '동일', '동작', '동쪽', '동안', '동시', '동력', '마감', '마모', '마찰', '마을', '명령', '명칭', '모터', '모델', '모두',
  '반복', '반대', '반출', '반입', '방문', '방수', '방향', '방식', '방법', '방지', '변화', '보호', '보조', '보안', '보관', '보충', '보정', '부분', '부품', '부착', '부하', '부서',
  '사용', '사전', '사무', '사다리', '사상', '사양', '사이', '사고', '사업', '상태', '상부', '상승', '상단', '상향', '상품', '상담', '성능', '성인', '성탄',
  '설명', '설정', '설계', '설비', '소음', '소등', '소요', '소형', '소방', '소개', '소장', '소모', '수동', '수평', '수직', '수시', '수량', '수정', '수집', '수신', '수선', '수준',
  '순서', '순환', '시험', '시공', '시각', '시청', '시설', '시간', '시작', '시기', '시점', '오전', '오후', '오류', '오일', '오염', '왕복', '요청', '요일', '요금',
  '원복', '원인', '원격', '원활', '원상', '원형', '원주', '원가', '위치', '위험', '위쪽', '위탁', '은행', '인원', '인근', '인증', '인입', '인쇄', '인력',
  '임시', '임대', '임의', '임차', '작업', '작동', '작은', '작성', '제거', '제작', '제외', '제품', '제어', '제출', '천장', '천정', '표시', '표면', '표준', '표기',
  '편의', '피해', '피난', '피크', '허용', '허가', '가동', '가이드', '가스', '가열', '가공', '가변', '가압', '가로', '가능', '가정', '가격', '가설',
  '감지', '감속', '감시', '감소', '감도', '가동률', '개방', '개선', '개조', '개폐', '개입', '개인', '개소', '개별', '계단', '계통', '계량', '계기', '계획', '계산', '계측', '계속',
  '고압', '고속', '고급', '고온', '고층', '곡선', '관리자', '관련', '관측', '관찰', '광택', '광고', '기계', '기동', '기준', '기능', '기록', '기술', '기어', '기초', '기점', '기압', '기상', '기기', '기온', '기회', '기호', '기반', '기종', '기름',
  '단독', '단가', '단위', '단계', '단선', '단상', '단면', '단점', '단지', '단어', '단일', '단축', '단조', '단속', '단열', '단차', '답변', '당일', '당사', '당직', '당초', '당시', '대응', '대책', '대상', '대형', '대문', '대비', '대신', '대체', '대중', '대외', '대내', '대처', '대면', '대안',
  '도입', '도면', '도달', '도착', '도시', '도형', '도장', '도급', '도로', '도심', '동력', '동체', '등록', '등급', '등기', '면적', '목적', '목표', '목록', '목재', '무선', '무게', '무한', '무대', '무료', '무인',
  '발생', '발열', '발화', '발판', '발주', '발송', '발급', '발전', '벽면', '벽체', '벽돌', '벽지', '보상', '보건', '보행', '보증', '보강', '보급', '보류', '보정', '보관', '비상', '비율', '비교', '비품', '비계',
  '사정', '사칙', '사진', '사망', '사각', '사면', '사내', '사규', '사례', '상호', '상가', '상차', '상장', '상실', '상시', '상하', '상류', '상기', '상식', '상관', '상권', '상의', '세대', '세부', '세로', '세트', '세척', '세면', '세금', '소재', '소유', '소홀', '소원', '소수', '소급', '소계',
  '수도', '수분', '수거', '수색', '수압', '신발', '신호등', '신문', '신상', '신형', '신분', '신경', '신청서', '양면', '양상', '양중', '양생', '양정', '양호', '양변', '오접', '오차', '오버', '오링', '오늘',
  '원소', '원심', '원자', '원화', '원장', '원조', '유상', '유동', '유연', '유출', '유입',
  // 실서버 손메모(르메종)에 함께 적힌 말
  '유지관리', '유효기간',
]);
const NAME_END_BLOCK = '님씨등외';
// 이름 자리가 아닐 뿐 무시해도 되는 토큰 — "외", "1명", "-" 같은 꼬리
const NOISE_TOKEN_RE = /^(?:[-–—~_./]+|\d+명?|외|등|및)$/;
// 회사·기관 이름 꼴 ("…강서지사", "…공장") — 성씨로 시작해도 사람 이름이 아니다.
const ORG_SUFFIX_RE = /(지사|본사|지점|영업소|사업소|사업부|공장|센터|연구소|주식회사|유한회사|엘리베이터|승강기)$/;

function isInspectorName(tok: string): boolean {
  if (!/^[가-힣]{2,4}$/.test(tok)) return false;
  if (NAME_STOP_WORDS.has(tok)) return false;
  if (ORG_SUFFIX_RE.test(tok)) return false;
  const hasSurname = SURNAMES_TWO.some((s) => tok.startsWith(s) && tok.length > s.length) || SURNAMES_ONE.has(tok[0]);
  if (!hasSurname) return false;
  if (NAME_END_BLOCK.includes(tok[tok.length - 1])) return false;
  return true;
}

/**
 * 메모에서 검사원 이름 목록을 뽑는다. ("검사자 이종우·김해중" → ['이종우','김해중'])
 * · "검사자 -", "검사원 없음", "검사원 미정" → []
 * · 라벨이 없으면 [] (일반 메모 단어를 이름으로 오인하지 않는다)
 */
export function parseInspectorNames(memo?: string | null): string[] {
  const raw = String(memo ?? '');
  if (!raw.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    if (!seen.has(name)) { seen.add(name); out.push(name); }
  };
  const labelRe = /(?:담당\s*)?검사(?:원|자)(?:명)?/g;
  let m: RegExpExecArray | null;
  while ((m = labelRe.exec(raw))) {
    const before = m.index > 0 ? raw[m.index - 1] : '';
    if (before && /[가-힣A-Za-z0-9]/.test(before)) continue; // '승강기검사원' 같은 합성어 제외
    let i = m.index + m[0].length;
    const after0 = raw[i] || '';
    if (after0 && /[가-힣A-Za-z0-9]/.test(after0)) continue; // 라벨에 바로 한글이 붙으면 합성어
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (i < raw.length && /[:：=]/.test(raw[i])) i++;
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (i >= raw.length) continue;

    // 값 구간 — 괄호로 시작하면 닫힌 괄호 안까지, 아니면 구분자(/, |, ;, 줄바꿈, 여는 괄호) 전까지
    let seg = '';
    const ch = raw[i];
    if (ch === '(' || ch === '[') {
      const close = ch === '(' ? ')' : ']';
      const end = raw.indexOf(close, i + 1);
      if (end < 0) continue;
      seg = raw.slice(i + 1, end);
      labelRe.lastIndex = end + 1;
    } else {
      // 값 구간은 줄·파이프·세미콜론까지 — '/' 는 이름 구분자로도 쓰여("검사원: 홍길동 / 김철수")
      // 다음 필드를 이어서 읽되, 사람 이름이 아닌 토큰(회사명 등)은 아래 성씨 검사로 걸러진다.
      let j = i;
      while (j < raw.length && !/[\n\r|;]/.test(raw[j])) j++;
      seg = raw.slice(i, j).split(/[:：]/)[0];
      if (j > labelRe.lastIndex) labelRe.lastIndex = j;
    }
    if (!seg.trim()) continue;
    // '/' 로 나눈 필드마다 — 그 필드의 토큰이 전부 '이름 또는 무시해도 되는 꼬리'일 때만 이름으로 채택한다.
    //   "검사자 - / 유지관리 동성엘리베이터 / 102동(…) 유효기간 …" → 첫 필드는 '-', 나머지는 다른 말이 섞여
    //   한 필드도 채택되지 않는다(일반 메모 단어를 이름으로 오인하지 않음).
    for (const field of seg.split('/')) {
      // 전화번호·부가설명(괄호) 제거
      const cleaned = field
        .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(/(?:01[016789]|0[2-9]\d?)[-.\s]?\d{3,4}[-.\s]?\d{4}/g, ' ')
        .replace(/\d{3,4}[-. ]\d{4}/g, ' ');
      const tokens = cleaned.split(/[\s,，、·ㆍ•&]+/).filter(Boolean);
      const names: string[] = [];
      let other = false;
      for (let t of tokens) {
        t = t.replace(/^["'“”‘’]+|["'“”‘’.]+$/g, '').replace(/(님|씨)$/, '');
        if (!t) continue;
        if (isInspectorName(t)) { names.push(t); continue; }
        if (NOISE_TOKEN_RE.test(t)) continue;
        other = true;
      }
      if (names.length > 0 && !other) names.forEach(push);
    }
  }
  return out;
}


/** 반복 일정을 [rangeStart, rangeEnd] 안의 실제 발생일들로 펼침 */
export type Occ = { ev: any; start: string; end: string; key: string };

export function expandOccurrences(ev: any, rangeStart: string, rangeEnd: string): Occ[] {
  const start = ev.start_date;
  if (!start) return [];
  const end = ev.end_date && ev.end_date >= start ? ev.end_date : start;
  const dur = Math.max(0, daysBetween(start, end));
  const rule = ev.repeat_rule || 'none';
  const until = ev.repeat_until || '';

  if (rule !== 'weekly' && rule !== 'monthly') {
    return end >= rangeStart && start <= rangeEnd
      ? [{ ev, start, end, key: `${ev.id}|${start}` }]
      : [];
  }

  let cur = start;
  let step = 0; // 몇 번째 반복인지 (매월: 시작일 기준으로 계산해 날짜 밀림 방지)
  // 조회 범위 근처까지 빠르게 건너뛰기
  if (rule === 'monthly') {
    const months =
      (toDate(rangeStart).getFullYear() - toDate(start).getFullYear()) * 12 +
      (toDate(rangeStart).getMonth() - toDate(start).getMonth()) - 1;
    if (months > 0) step = months;
    cur = addMonthsAnchored(start, step);
  } else {
    const weeksGap = Math.floor(daysBetween(cur, addDays(rangeStart, -dur)) / 7);
    if (weeksGap > 0) { cur = addDays(cur, weeksGap * 7); step = weeksGap; }
  }

  const out: Occ[] = [];
  for (let guard = 0; guard < 500; guard++) {
    if (until && cur > until) break;
    if (cur > rangeEnd) break;
    const e = addDays(cur, dur);
    if (e >= rangeStart) out.push({ ev, start: cur, end: e, key: `${ev.id}|${cur}` });
    step += 1;
    cur = rule === 'weekly' ? addDays(start, step * 7) : addMonthsAnchored(start, step);
  }
  return out;
}
