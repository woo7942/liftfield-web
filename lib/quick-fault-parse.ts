// lib/quick-fault-parse.ts
// /fault 접수 모달 '⚡ 한 줄 빠른 접수' — 0원 로컬 규칙 파서 (외부 API 호출 0)
// 기준 시안: work/ui-audit/fault-quick-parse-a/index.html · smart-fault-mockup/app.js 의 parseFault 이식 + 실DB(sites · elevators) 연동
//
// 입력 예: "도어 안닫힘 912동 2호기 대원효성 957-9172"
//   → 연락처(010-…, 957-9172) · 동/호기(912동 2호기 · 912-2 · 101동 1호기 · 999호기) · 현장명(현재 회사 sites 만) · 남은 텍스트 = 증상
// 순서는 무관하다. 지금 로그인한 계정의 sites · elevators 배열만 받아 100% 브라우저 안에서 동작한다.

import { displaySiteName } from './site-name';

export interface QuickSiteInput {
  id: string;
  name?: string | null;
  site_name?: string | null;
  address?: string | null;
  team?: string | null;
  aliases?: string[] | null;
  alias?: string | null;
}

export interface QuickElevatorInput {
  id: string;
  site_id: string;
  dong?: string | null;
  hogi_no?: string | null;
  elevator_no?: string | null;
  installation_place?: string | null;
  type?: string | null;
  equip_type?: string | null;
}

export interface QuickUnit {
  id: string;
  siteId: string;
  /** 표시용 코드 — '912-2' (동번호-호기번호), 없으면 호기/등록번호 */
  code: string;
  /** 표시용 이름 — '912동 2호기' */
  label: string;
  /** 기존 수동 선택과 100% 동일하게 form.hogiNo 에 넣는 값 (installation_place || hogi_no) */
  hogiNo: string;
  elevatorNo: string;
  equipType: string;
  dong: string;
  dongNo: number | null;
  hoNo: number | null;
}

export interface QuickSite {
  id: string;
  name: string;
  address: string;
  team: string;
  keys: string[];
  /** 94단계 — 회사 sites 주소에서 뽑은 ‘이 현장에만 유일한’ 동/시/군/구 지명 (동적 지명 키) */
  placeKeys?: string[];
  units: QuickUnit[];
}

export interface UnitQuery {
  kind: 'dongho' | 'code' | 'ho';
  raw: string;
  dong: number | null;
  ho: number | null;
  code: string | null;
}

export interface QuickParseCandidate {
  site: QuickSite;
  unit: QuickUnit | null;
}

export type QuickParseState = 'empty' | 'ok' | 'ambiguous' | 'unit_missing' | 'site_missing';

/** 기종 구분 — elevator(엘리베이터) / escalator(에스컬레이터·무빙워크). 둘 다거나 없으면 null */
export type DeviceKind = 'elevator' | 'escalator';

export interface QuickParse {
  raw: string;
  state: QuickParseState;
  deviceKind: DeviceKind | null;
  phone: string;
  phoneRange: [number, number] | null;
  unitQuery: UnitQuery | null;
  unitRange: [number, number] | null;
  site: QuickSite | null;
  /** 화면 표시용 매칭 현장 키 (입력에 실제로 들어 있던 글자) */
  siteKey: string | null;
  siteSpan: [number, number] | null;
  candidates: QuickParseCandidate[];
  unit: QuickUnit | null;
  /** unit_missing 일 때 같은 호기번호가 여러 대인지 구분하기 위한 후보 */
  unitCandidates: QuickUnit[];
  symptom: string;
}

/** 사용자가 고른 항목(후보 현장 · 등록 호기 · 직접 입력 호기). forRaw 가 현재 입력과 다르면 무시한다. */
export type QuickChoice =
  | { forRaw: string; kind: 'site'; siteId: string }
  | { forRaw: string; kind: 'unit'; siteId: string; unitId: string }
  | { forRaw: string; kind: 'manual'; siteId: string; hogiNo: string; elevatorNo: string; equipType: string };

export type QuickEffective =
  | { kind: 'empty'; p: QuickParse }
  | { kind: 'ok'; p: QuickParse; site: QuickSite; unit: QuickUnit; symptom: string; phone: string }
  | { kind: 'ambiguous'; p: QuickParse; candidates: QuickParseCandidate[] }
  | { kind: 'unit_missing'; p: QuickParse; site: QuickSite; unitQuery: UnitQuery | null; unitCandidates: QuickUnit[] }
  | { kind: 'site_missing'; p: QuickParse };

/* ── 유틸 ── */
const COMPACT_RE = /[0-9a-z가-힣]/;

export function compactMap(text: string): { s: string; map: number[] } {
  let s = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i].toLowerCase();
    if (COMPACT_RE.test(ch)) {
      s += ch;
      map.push(i);
    }
  }
  return { s, map };
}

function maskRanges(text: string, ranges: [number, number][]): string {
  if (!ranges.length) return text;
  const arr = text.split('');
  for (const [a, b] of ranges) {
    for (let i = Math.max(0, a); i < Math.min(arr.length, b); i++) arr[i] = ' ';
  }
  return arr.join('');
}

/* ── 기종 감지 (92단계) — 타사 공통 일반 규칙 ── */
// 입력 글에 E/L·엘리베이터·화물용… 이 있으면 elevator, E/S·에스컬레이터·무빙워크… 가 있으면 escalator.
// 둘 다 언급되거나 둘 다 없으면 null — 모호할 땐 섣불리 한 기종만 고르지 않는다.
const ELEVATOR_KIND_RES: RegExp[] = [
  /E\s*\/\s*L/i,
  /(?<![A-Za-z])EL(?![A-Za-z])/i,
  /엘리베이터|엘레베이터|승강기|화물용|승객용|인화용|비상용|전망용|장애인용|덤웨이터/,
];
const ESCALATOR_KIND_RES: RegExp[] = [
  /E\s*\/\s*S/i,
  /(?<![A-Za-z])ES(?![A-Za-z])/i,
  /에스컬레이터|에스칼레이터|무빙워크|무빙|M\s*\/\s*W/i,
];

export function detectDeviceKind(text: string): DeviceKind | null {
  const t = String(text == null ? '' : text);
  if (!t.trim()) return null;
  const isElevator = ELEVATOR_KIND_RES.some((re) => re.test(t));
  const isEscalator = ESCALATOR_KIND_RES.some((re) => re.test(t));
  if (isElevator && isEscalator) return null;
  if (isElevator) return 'elevator';
  if (isEscalator) return 'escalator';
  return null;
}

/** 등록 호기의 설비 종류 문자열 → 기종. 알 수 없는 값('' 등)은 null (어느 기종으로도 좁히지 않는다) */
function unitDeviceKind(u: QuickUnit): DeviceKind | null {
  const t = String(u.equipType || '').toLowerCase();
  if (!t.trim()) return null;
  if (/에스컬레이터|에스칼레이터|무빙워크|무빙|escalator|moving\s*walk/.test(t)) return 'escalator';
  if (/엘리베이터|엘레베이터|elevator|승강기|덤웨이터|리프트|lift/.test(t)) return 'elevator';
  return null;
}

/** 같은 호기 번호 후보들을 감지 기종으로 한 번 더 좁힌다. 맞는 게 없으면 원래 후보 유지(사용자가 고르게) */
function narrowUnitsByKind(cands: QuickUnit[], kind: DeviceKind | null): QuickUnit[] {
  if (!kind || cands.length <= 1) return cands;
  const exact = cands.filter((u) => unitDeviceKind(u) === kind);
  if (exact.length) return exact;
  const unknown = cands.filter((u) => unitDeviceKind(u) === null);
  return unknown.length ? unknown : cands;
}

/* ── 현장 이름 키(별칭 포함) ── */
// 이름 끝의 흔한 일반 접미사 — 이걸 떼어 낸 키도 함께 만든다 ("교하대원효성아파트" → "교하대원효성")
const SUFFIX_WORDS = [
  '아파트', '주상복합', '오피스텔', '빌라', '빌딩', '타운', '센터', '플레이스', '해링턴',
  '단지', '상가', '관리단', '맨션', '하이츠', '파크', '시티', '캐슬', '타워', '팰리스',
];
// 이런 글자만 겹친 것은 현장 매칭으로 치지 않는다 ("아파트 101동 1호기" 가 모든 아파트 현장에 걸리지 않게)
const GENERIC_MATCH = new Set<string>([
  ...SUFFIX_WORDS,
  '파주', '교하', '운정', '금촌', '탄현', '야당', '동패', '문발', '일산',
  '승강기', '엘리베이터', '에스컬레이터', '무빙워크', '고장', '수리', '점검', '정지', '도어',
  '안열림', '안닫힘', '문열림', '문닫힘', '소음', '이상', '갇힘', '사람', '전원', '오류',
  '아울렛', '프리미엄', '신세계', '사이먼',
]);

/* ── 전국 행정구역 지명 사전 (94단계 · 타사 공통 일반 규칙) ── */
// 예전에는 경기 서북부 지명(파주·교하·운정·금촌·탄현·야당·동패·문발·일산)만 ‘지명’ 으로 봤다 → 타 지역 회사에서는
// ‘해운대 3호기’ 같은 지명만 겹친 입력이 현장에 걸리거나, 반대로 지명으로 현장을 못 찾았다.
// ① 전국 광역시·도·시·군·구 이름을 지명 사전에 더한다(지명만 겹친 매칭은 하지 않는다 — 기존 파주 규칙과 동일).
// ② 회사 sites 주소에서 뽑은 동/시/군/구 토큰은 회사 안에서 ‘한 현장에만’ 나오면 그 현장의 지명 키가 된다
//    (예: 부산 해운대구에 이 회사 현장이 하나뿐이면 ‘해운대 101동 1호기’ → 그 현장).
//    여러 현장 주소에 걸친 지명(예: 파주 — 모든 현장)은 지역 이름일 뿐이라 키로 더하지 않는다.
const NATIONWIDE_PLACES: string[] = (
  '서울 부산 대구 인천 광주 대전 울산 세종 경기 강원 충북 충남 전북 전남 경북 경남 제주 ' +
  '중구 동구 서구 남구 북구 ' +
  '종로 용산 성동 광진 동대문 중랑 성북 강북 도봉 노원 은평 서대문 마포 양천 강서 구로 금천 영등포 동작 관악 서초 강남 송파 강동 ' +
  '영도 부산진 동래 해운대 사하 금정 연제 수영 사상 기장 ' +
  '수성 달서 달성 군위 미추홀 연수 남동 부평 계양 강화 옹진 유성 대덕 광산 울주 ' +
  '수원 성남 의정부 안양 부천 광명 평택 동두천 안산 고양 과천 구리 남양주 오산 시흥 군포 의왕 하남 용인 파주 이천 안성 김포 화성 양주 포천 여주 연천 가평 양평 ' +
  '장안 권선 팔달 영통 수정 중원 분당 만안 동안 상록 단원 덕양 일산동 일산서 처인 기흥 수지 원미 소사 오정 ' +
  '춘천 원주 강릉 동해 태백 속초 삼척 홍천 횡성 영월 평창 정선 철원 화천 양구 인제 양양 ' +
  '청주 충주 제천 보은 옥천 영동 증평 진천 음성 단양 괴산 상당 서원 흥덕 청원 ' +
  '천안 공주 보령 아산 서산 논산 계룡 당진 금산 부여 서천 청양 홍성 예산 태안 ' +
  '전주 군산 익산 정읍 남원 김제 완주 진안 무주 장수 임실 순창 고창 부안 완산 덕진 ' +
  '목포 여수 순천 나주 광양 담양 곡성 구례 고흥 보성 화순 장흥 강진 해남 영암 무안 함평 영광 장성 완도 진도 신안 ' +
  '포항 경주 김천 안동 구미 영주 영천 상주 문경 경산 의성 청송 영양 영덕 청도 고령 성주 칠곡 예천 봉화 울진 울릉 ' +
  '창원 진주 통영 사천 김해 밀양 거제 양산 의령 함안 창녕 남해 하동 산청 함양 거창 합천 의창 성산 마산합포 마산회원 진해 ' +
  '제주 서귀포'
).split(/\s+/).filter(Boolean);
const PLACE_STEMS = new Set<string>(NATIONWIDE_PLACES);
const CITY_SUFFIX_RE = /(특별자치시|특별자치도|특별시|광역시|시|군|구|도)$/;

/** 시·도·시·군·구 이름(접미사 포함 형태도) 인지 — 예: '해운대', '해운대구', '경기도', '부산광역시' */
export function isPlaceName(word: string): boolean {
  const w = String(word || '');
  if (w.length < 2) return false;
  if (PLACE_STEMS.has(w)) return true;
  const stem = w.replace(CITY_SUFFIX_RE, '');
  return stem !== w && stem.length >= 2 && PLACE_STEMS.has(stem);
}

/** 두 현장 주소의 공통부분이 행정구역 이름만으로 이뤄졌는지 (예: '경기도파주시' · '부산광역시해운대구') — 주소 근거로 치지 않는다 */
function isPlaceOnlyText(text: string): boolean {
  const t = String(text || '');
  if (!t) return false;
  let i = 0;
  while (i < t.length) {
    let step = 0;
    for (let len = Math.min(7, t.length - i); len >= 2; len--) {
      if (isPlaceName(t.slice(i, i + len))) { step = len; break; }
    }
    if (!step) {
      // 사전에 없는 ‘OO동/읍/면/리’ 형태 (예: '탄현면' · '와동동' · '법흥리')
      const m = /^[가-힣]{2,5}(동|읍|면|리)/.exec(t.slice(i));
      if (m) step = m[0].length;
    }
    if (!step) return false;
    i += step;
  }
  return true;
}

/** 주소 한 줄 → 동/시/군/구 지명 토큰 (접미사 뗀 형태 · 2글자 이상만) — '서울특별시 강남구 역삼동 12' → ['서울','강남','역삼'] */
export function addressPlaceTokens(address: string | null | undefined): string[] {
  const out: string[] = [];
  const raw = String(address == null ? '' : address).trim();
  if (!raw) return out;
  for (const piece of raw.split(/[\s,()\[\]{}·/\\|~]+/)) {
    const m = /^([가-힣]{2,6}?)(특별자치시|특별자치도|특별시|광역시|북도|남도|도|시|군|구|동|읍|면)$/.exec(piece);
    if (!m) continue;
    const stem = m[1];
    if (stem.length < 2) continue;
    if (!out.includes(stem)) out.push(stem);
  }
  return out;
}

/** 매칭된 글자가 ‘지명뿐’ 인지 — 기존 일반 문구(GENERIC_MATCH) + 전국 행정구역 지명 사전 */
function isGenericMatched(matched: string): boolean {
  if (!matched) return false;
  if (GENERIC_MATCH.has(matched)) return true;
  return isPlaceName(matched);
}

function normalizeSiteKeys(site: QuickSiteInput): string[] {
  const rawNames: string[] = [];
  const pushName = (v?: string | null) => {
    if (!v) return;
    const t = String(v).trim();
    if (t) rawNames.push(t);
  };
  pushName(site.name);
  pushName(site.site_name);
  if (Array.isArray(site.aliases)) site.aliases.forEach(pushName);
  if (site.alias) String(site.alias).split(/[,;|/]/).forEach(pushName);

  const keys = new Set<string>();
  for (const raw of rawNames) {
    // 괄호 안 부가 설명은 키에서 제외
    const base = raw.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim() || raw;
    const add = (v: string) => {
      const k = compactMap(v).s;
      if (k.length >= 2) keys.add(k);
    };
    add(base);
    let cur = base;
    for (let i = 0; i < 3; i++) {
      let stripped = false;
      for (const suf of SUFFIX_WORDS) {
        if (cur.endsWith(suf) && cur.length - suf.length >= 2) {
          cur = cur.slice(0, cur.length - suf.length).trim();
          add(cur);
          stripped = true;
          break;
        }
      }
      if (!stripped) break;
    }
  }
  return Array.from(keys);
}

/* ── elevators 행 → QuickUnit ── */
function parseDongNo(text: string): number | null {
  const m = /(\d{1,4})\s*동/.exec(text);
  if (m) return Number(m[1]);
  const only = /^\s*(\d{1,4})\s*$/.exec(text);
  return only ? Number(only[1]) : null;
}

function parseHoNo(text: string): number | null {
  const m = /(\d{1,4})\s*호기?/.exec(text);
  if (m) return Number(m[1]);
  const only = /^\s*(\d{1,4})\s*$/.exec(text);
  if (only) return Number(only[1]);
  const tail = /[-_ ]\s*(\d{1,4})\s*$/.exec(text);
  return tail ? Number(tail[1]) : null;
}

function toUnit(e: QuickElevatorInput, siteId: string): QuickUnit {
  const install = (e.installation_place || '').trim();
  const hogiNo = (e.hogi_no || '').trim();
  const dongRaw = (e.dong || '').trim();
  const hogiNoForm = (install || hogiNo).trim();
  const dongLabel = /^\d+$/.test(dongRaw) ? `${dongRaw}동` : dongRaw;

  const dongNo = parseDongNo(`${dongRaw} ${hogiNoForm}`);
  const hoNo = parseHoNo(hogiNo) ?? parseHoNo(hogiNoForm) ?? parseHoNo(e.elevator_no || '');
  const hasDongInLabel = /동/.test(hogiNoForm);
  const label = hasDongInLabel || !dongLabel
    ? (hogiNoForm || dongLabel || '호기')
    : `${dongLabel} ${hogiNoForm || '호기'}`;
  const code = dongNo != null && hoNo != null
    ? `${dongNo}-${hoNo}`
    : (hoNo != null ? `${hoNo}호기` : (hogiNoForm || dongLabel || e.id));

  return {
    id: e.id,
    siteId,
    code,
    label,
    hogiNo: hogiNoForm,
    elevatorNo: (e.elevator_no || '').trim(),
    equipType: e.type || e.equip_type || '승강기',
    dong: dongLabel,
    dongNo,
    hoNo,
  };
}

export function buildQuickSites(sites: QuickSiteInput[], elevators: QuickElevatorInput[]): QuickSite[] {
  const unitsBySite = new Map<string, QuickUnit[]>();
  for (const e of elevators) {
    if (!e || !e.site_id) continue;
    const arr = unitsBySite.get(e.site_id) || [];
    arr.push(toUnit(e, e.site_id));
    unitsBySite.set(e.site_id, arr);
  }
  const base = (sites || [])
    .filter((s) => s && s.id)
    .map((s) => {
      const units = unitsBySite.get(s.id) || [];
      // 동 → 호기 순 정렬 (수동 목록과 같은 순서감)
      units.sort((a, b) => (a.dongNo ?? 0) - (b.dongNo ?? 0) || (a.hoNo ?? 0) - (b.hoNo ?? 0) || a.label.localeCompare(b.label, 'ko', { numeric: true }));
      return {
        id: s.id,
        name: displaySiteName(s),   // 표시명 공통 규칙 — 빈 현장도 (현장명 없음 · ID XXXXXX) 로 방어 (매칭 키는 normalizeSiteKeys 가 원본으로 따로 만듦)
        address: (s.address || '').trim(),
        team: (s.team || '').trim(),
        keys: normalizeSiteKeys(s),
        units,
      };
    });
  // 94단계 — 회사 sites 주소에서 동/시/군/구 토큰을 모아 ‘한 현장에만 나오는 지명’ 을 그 현장의 지명 키로 삼는다
  //          (여러 현장 주소에 걸친 지명은 지역 이름일 뿐 — 키로 더하지 않는다)
  const tokenCount = new Map<string, number>();
  const perSiteTokens = base.map((s) => addressPlaceTokens(s.address));
  for (const toks of perSiteTokens) for (const t of toks) tokenCount.set(t, (tokenCount.get(t) || 0) + 1);
  return base.map((s, i) => ({
    ...s,
    placeKeys: perSiteTokens[i].filter((t) => tokenCount.get(t) === 1),
  }));
}

/* ── 0원 규칙 파서 ── */
const PHONE_PATTERNS: RegExp[] = [
  /(?<![\d-])(?:01[016789]|0[2-9]\d?)[-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)/,
  /(?<![\d-])\d{3,4}[-. ]\d{4}(?!\d)/,
];
const UNIT_PATTERNS: { re: RegExp; kind: UnitQuery['kind'] }[] = [
  { re: /(\d{1,4})\s*동\s*(\d{1,3})\s*호기?/, kind: 'dongho' },
  { re: /(?<![\d-])(\d{1,4})\s*[-–—]\s*(\d{1,3})\s*호기?(?![\d-])/, kind: 'code' },
  { re: /(?<![\d-])(\d{1,3})\s*호기?/, kind: 'ho' },
];

function findPhone(text: string): { raw: string; start: number; end: number } | null {
  for (const re of PHONE_PATTERNS) {
    const m = re.exec(text);
    if (m) return { raw: m[0].replace(/\s+/g, ' ').trim(), start: m.index, end: m.index + m[0].length };
  }
  return null;
}

function findUnit(text: string, exclude: [number, number][]): { start: number; end: number; q: UnitQuery } | null {
  const masked = maskRanges(text, exclude);
  for (const p of UNIT_PATTERNS) {
    const m = p.re.exec(masked);
    if (!m) continue;
    const start = m.index;
    const end = m.index + m[0].length;
    const raw = m[0].trim();
    if (p.kind === 'dongho' || p.kind === 'code') {
      const dong = Number(m[1]);
      const ho = Number(m[2]);
      return { start, end, q: { kind: p.kind, raw, dong, ho, code: `${dong}-${ho}` } };
    }
    return { start, end, q: { kind: 'ho', raw, dong: null, ho: Number(m[1]), code: null } };
  }
  return null;
}

/** 가장 긴 공통 부분문자열 (연속된 글자만) */
function longestCommon(a: string, b: string): { len: number; aStart: number } {
  if (!a || !b) return { len: 0, aStart: 0 };
  const n = a.length;
  const m = b.length;
  let prev = new Int32Array(m + 1);
  let cur = new Int32Array(m + 1);
  let best = 0;
  let bestEnd = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) {
          best = cur[j];
          bestEnd = i;
        }
      } else {
        cur[j] = 0;
      }
    }
    const t = prev;
    prev = cur;
    cur = t;
    cur.fill(0);
  }
  return { len: best, aStart: bestEnd - best };
}

interface SiteScore {
  site: QuickSite;
  score: number;
  key: string;
  keyStart: number;
}

function scoreSites(maskedText: string, sites: QuickSite[]): SiteScore[] {
  const { s } = compactMap(maskedText);
  if (!s) return [];
  const scored: SiteScore[] = [];
  for (const site of sites) {
    let best: SiteScore | null = null;
    for (const key of site.keys) {
      if (key.length < 2) continue;
      const lc = longestCommon(s, key);
      if (lc.len < 2) continue;
      const matched = s.slice(lc.aStart, lc.aStart + lc.len);
      if (isGenericMatched(matched)) continue;
      if (!best || lc.len > best.score) best = { site, score: lc.len, key: matched, keyStart: lc.aStart };
    }
    // 94단계 — 이 회사에서 이 현장 주소에만 나오는 동/시/군/구 지명이면 그 지명으로도 찾을 수 있다
    //          (예: 부산 해운대구에 이 회사 현장이 하나뿐이면 ‘해운대 101동 1호기’ → 그 현장)
    for (const key of site.placeKeys || []) {
      if (key.length < 2) continue;
      const lc = longestCommon(s, key);
      if (lc.len < 2) continue;
      if (!best || lc.len > best.score) best = { site, score: lc.len, key: s.slice(lc.aStart, lc.aStart + lc.len), keyStart: lc.aStart };
    }
    if (best) scored.push(best);
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/* ── 구조화 문자(▶ 필드) 파서 — 티케이엘리베이터 콜센터 · MAX 알림 양식 ── */
// 예: "▶ 현장명/호기 : 파주신세계싸이먼(첼시)아울렛(신세계 사이먼 파주점)/#03", "▶ 접수내용 : …", "▶ 신고자전화번호 : 010-4725-6740"
//     "▶ 현장명 : 운정와이즈병원", "▶ 호기 : #04", "▶ 고장 발생 층 : 6층 정지", "▶ 고장코드 : 2013"
// 줄바꿈으로 이어지는 다중 행 값도 한 필드로 묶고, 증상과 무관한 필드(계약상품·주소·최근30일고장정보·담당자 전화 등)는 증상에서 뺀다.

interface StructuredField {
  label: string;
  norm: string;
  value: string;
  lineStart: number;
  spanEnd: number;
}

interface StructuredSms {
  fields: StructuredField[];
  deviceKind: DeviceKind | null;
  nameText: string;
  addressText: string;
  unitQuery: UnitQuery | null;
  unitRange: [number, number] | null;
  phone: string;
  phoneRange: [number, number] | null;
  symptom: string;
}

function normFieldLabel(label: string): string {
  return label.replace(/[\s:：]+/g, '').toLowerCase();
}

function splitLinesWithOffset(raw: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let pos = 0;
  for (const p of raw.split('\n')) {
    out.push({ text: p.replace(/\r$/, ''), start: pos });
    pos += p.length + 1;
  }
  return out;
}

function extractStructuredFields(raw: string): StructuredField[] {
  const lines = splitLinesWithOffset(raw);
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].text.trim().startsWith('▶')) starts.push(i);
  }
  const fields: StructuredField[] = [];
  for (let k = 0; k < starts.length; k++) {
    const i = starts[k];
    const nextIdx = k + 1 < starts.length ? starts[k + 1] : lines.length;
    const head = lines[i].text.trim().replace(/^▶\s*/, '');
    const m = /[:：]/.exec(head);
    let label = head;
    let firstVal = '';
    if (m) {
      label = head.slice(0, m.index);
      firstVal = head.slice(m.index + 1);
    }
    const valLines: string[] = [];
    if (firstVal.trim()) valLines.push(firstVal.trim());
    for (let j = i + 1; j < nextIdx; j++) {
      const t = lines[j].text.trim();
      if (!t) continue;
      // 푸터(안내 문구·인사말)는 필드 값에 넣지 않는다
      if (/^(※|감사합니다|\[Web발신\])/.test(t)) continue;
      valLines.push(t);
    }
    const labelT = label.trim();
    fields.push({
      label: labelT,
      norm: normFieldLabel(labelT),
      value: valLines.join('\n').replace(/[ \t]+/g, ' ').trim(),
      lineStart: lines[i].start,
      spanEnd: nextIdx < lines.length ? lines[nextIdx].start : raw.length,
    });
  }
  return fields;
}

/** 구조화 호기 토큰 → UnitQuery (#03 · #3 · 03호기 · 3호기 · 3 · 1-4 · 101동 2호기) */
export function parseUnitToken(tok: string): UnitQuery | null {
  const t = String(tok || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  let m = /^#?\s*(\d{1,4})\s*동\s*(\d{1,3})\s*(?:호기?)?$/.exec(t);
  if (m) {
    const dong = Number(m[1]);
    const ho = Number(m[2]);
    return { kind: 'dongho', raw: m[0].trim(), dong, ho, code: `${dong}-${ho}` };
  }
  m = /^#?\s*(\d{1,4})\s*[-–—]\s*(\d{1,3})\s*(?:호기?)?$/.exec(t);
  if (m) {
    const dong = Number(m[1]);
    const ho = Number(m[2]);
    return { kind: 'code', raw: m[0].trim(), dong, ho, code: `${dong}-${ho}` };
  }
  m = /^#?\s*(\d{1,3})\s*(?:호기?)?$/.exec(t);
  if (m) return { kind: 'ho', raw: m[0].trim(), dong: null, ho: Number(m[1]), code: null };
  return null;
}

function cleanStructuredValue(v: string): string {
  return v.replace(/\s+/g, ' ').trim();
}

function tidyStructuredSymptom(s: string): string {
  return String(s)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s,;:·/+\-]+|[\s,;:·/+\-]+$/g, '');
}

function buildStructuredSymptom(fields: StructuredField[]): string {
  const pick = (test: (norm: string) => boolean): StructuredField | null => fields.find((f) => test(f.norm)) || null;
  const acc = pick((n) => n.includes('접수내용') || n.includes('접수사항'));
  const req = pick((n) => n.includes('요청내용') || n.includes('요청사항'));
  const extra = pick((n) => n.includes('고장내용') || n.includes('고장상세'));
  const floor = pick((n) => n.includes('발생층') || (n.includes('고장') && n.includes('층')));
  const code = pick((n) => n.includes('고장코드'));

  const parts: string[] = [];
  for (const f of [acc, req, extra]) {
    if (!f) continue;
    const t = cleanStructuredValue(f.value);
    if (t) parts.push(t);
  }
  let out = parts.join(' — ');
  if (floor) {
    const t = cleanStructuredValue(floor.value);
    if (t) out = out ? `${out} — ${t}` : t;
  }
  if (code) {
    const m = /[0-9A-Za-z]+/.exec(cleanStructuredValue(code.value));
    const c = m ? m[0] : cleanStructuredValue(code.value);
    if (c) out = out ? `${out} (고장코드 ${c})` : `고장코드 ${c}`;
  }
  return tidyStructuredSymptom(out);
}

function parseStructuredSms(raw: string): StructuredSms | null {
  if (!raw.includes('▶')) return null;
  const fields = extractStructuredFields(raw);
  if (fields.length < 2) return null;
  const known = fields.some((f) => /현장명|호기|접수내용|요청내용|고장내용|고장코드|고장발생층|신고자/.test(f.norm));
  if (!known) return null;

  const find = (test: (f: StructuredField) => boolean): StructuredField | null => fields.find(test) || null;

  // ① 현장명 / 호기 — '현장명/호기' 한 필드에 '현장명/호기단위' 로 오거나, 현장명·호기 필드가 따로 온다
  let nameText = '';
  let unitToken = '';
  const nameUnitField = find((f) => f.norm.includes('현장명') && f.norm.includes('호기'));
  if (nameUnitField) {
    const v = cleanStructuredValue(nameUnitField.value);
    const segs = v.split(/[\/|]/);
    const last = segs.length > 1 ? segs[segs.length - 1].trim() : '';
    if (last && parseUnitToken(last)) {
      unitToken = last;
      nameText = segs.slice(0, -1).join('/').trim();
    } else {
      nameText = v;
    }
  }
  if (!nameText) {
    const nf = find((f) => f.norm.startsWith('현장명') && !f.norm.includes('호기'));
    if (nf) nameText = cleanStructuredValue(nf.value);
  }
  const addrField = find((f) => f.norm === '주소' || f.norm === '현장주소');
  const addressText = addrField ? cleanStructuredValue(addrField.value) : '';
  if (!unitToken) {
    const uf = find((f) => f.norm === '호기' || f.norm === '호기번호' || f.norm === '설비호기');
    if (uf) unitToken = cleanStructuredValue(uf.value);
  }

  // ② 신고자 연락처 — '신고자…' 라벨 우선, 없으면 본문 일반 번호(단, '현장 담당자' 줄 제외)
  const reporterField = find((f) => f.norm.includes('신고자')) || null;
  let phoneRaw = '';
  let phoneRange: [number, number] | null = null;
  if (reporterField) {
    const p = findPhone(reporterField.value);
    if (p) {
      phoneRaw = p.raw;
      const idx = raw.indexOf(phoneRaw, reporterField.lineStart);
      if (idx >= 0) phoneRange = [idx, idx + phoneRaw.length];
    }
  }
  if (!phoneRaw) {
    const managerRanges: [number, number][] = fields
      .filter((f) => f.norm.includes('담당자'))
      .map((f) => [f.lineStart, f.spanEnd] as [number, number]);
    const masked = maskRanges(raw, managerRanges);
    const p = findPhone(masked);
    if (p) {
      phoneRaw = p.raw;
      phoneRange = [p.start, p.end];
    }
  }

  // ③ 호기 — 구조화 토큰 우선, 없으면 본문(접수·요청 내용)의 UNIT_PATTERNS 폴백
  let unitQuery: UnitQuery | null = null;
  let unitRange: [number, number] | null = null;
  if (unitToken) {
    unitQuery = parseUnitToken(unitToken);
    if (unitQuery) {
      const from = nameUnitField ? nameUnitField.lineStart : 0;
      const idx = raw.indexOf(unitToken, from);
      if (idx >= 0) unitRange = [idx, idx + unitToken.length];
    }
  }
  if (!unitQuery) {
    const fbText = fields
      .filter((f) => /접수내용|요청내용|고장내용|접수사항|요청사항/.test(f.norm))
      .map((f) => cleanStructuredValue(f.value))
      .join(' ');
    if (fbText) {
      const hit = findUnit(fbText, []);
      if (hit) unitQuery = hit.q;
    }
  }

  // ④ 기종 — 계약상품·주소·최근30일·담당자·신고자 같은 부가 필드는 빼고 나머지 필드 값에서만 감지
  const kindText = fields
    .filter((f) => !/계약|주소|최근|담당|신고자|전화/.test(f.norm))
    .map((f) => f.value)
    .join('\n');

  return {
    fields,
    deviceKind: detectDeviceKind(kindText),
    nameText,
    addressText,
    unitQuery,
    unitRange,
    phone: phoneRaw,
    phoneRange,
    symptom: buildStructuredSymptom(fields),
  };
}

interface StructuredKeyScore {
  score: number;
  key: string;
}

const FULL_KEY_BASE = 200;

function scoreKeyText(text: string, site: QuickSite): StructuredKeyScore {
  if (!text) return { score: 0, key: '' };
  const { s } = compactMap(text);
  if (!s) return { score: 0, key: '' };
  let best: StructuredKeyScore = { score: 0, key: '' };
  for (const key of site.keys) {
    if (key.length < 2) continue;
    if (s.includes(key)) {
      const sc = FULL_KEY_BASE + key.length;
      if (sc > best.score) best = { score: sc, key };
      continue;
    }
    const lc = longestCommon(s, key);
    if (lc.len < 2) continue;
    const matched = s.slice(lc.aStart, lc.aStart + lc.len);
    if (isGenericMatched(matched)) continue;
    if (lc.len > best.score) best = { score: lc.len, key: matched };
  }
  // 94단계 — 이 현장 주소에만 있는 동/시/군/구 지명 (약한 부분 일치 점수 — 현장명 전체 키에는 쓰지 않는다)
  for (const key of site.placeKeys || []) {
    if (key.length < 2) continue;
    const lc = longestCommon(s, key);
    if (lc.len >= 2 && lc.len > best.score) best = { score: lc.len, key: s.slice(lc.aStart, lc.aStart + lc.len) };
  }
  return best;
}

function scoreAddressText(text: string, site: QuickSite): StructuredKeyScore {
  if (!text) return { score: 0, key: '' };
  let best = scoreKeyText(text, site);
  const { s } = compactMap(text);
  const sa = compactMap(site.address || '').s;
  if (s.length >= 6 && sa.length >= 6) {
    const lc = longestCommon(s, sa);
    if (lc.len >= 6) {
      const matched = s.slice(lc.aStart, lc.aStart + lc.len);
      // 행정구역 이름만 겹친 주소(예: '경기도파주시' · '부산광역시해운대구')는 주소 근거로 치지 않는다 — 전국 지명 공통 규칙
      if (!isPlaceOnlyText(matched)) {
        const sc = Math.min(lc.len, 60);
        if (sc > best.score) best = { score: sc, key: matched };
      }
    }
  }
  return best;
}

function buildStructuredParse(raw: string, sms: StructuredSms, sites: QuickSite[]): QuickParse {
  const deviceKind = sms.deviceKind;
  const ranked = sites.map((site) => {
    const n = scoreKeyText(sms.nameText, site);
    const a = scoreAddressText(sms.addressText, site);
    return { site, name: n.score, nameKey: n.key, addr: a.score, addrKey: a.key };
  });

  // ① 현장명으로 먼저 — 현장명 전체 키가 들어 있으면 그 후보들
  // ② 현장명이 안 되면 주소(건물명·도로명·주소)로 — 주소 전체 키가 들어 있는 후보들
  // ③ 둘 다 전체 키는 아니면 부분 일치 점수 합으로 (약한 1~3글자 일치는 무시)
  const nameFull = ranked.filter((r) => r.name >= FULL_KEY_BASE);
  const addrFull = ranked.filter((r) => r.addr >= FULL_KEY_BASE);
  let pool: typeof ranked = [];
  let field: 'name' | 'address' | 'partial' = 'name';
  if (nameFull.length) {
    pool = nameFull;
    field = 'name';
  } else if (addrFull.length) {
    pool = addrFull;
    field = 'address';
  } else {
    const maxName = ranked.reduce((m, r) => Math.max(m, r.name), 0);
    const maxAddr = ranked.reduce((m, r) => Math.max(m, r.addr), 0);
    if (maxName >= 4 || maxAddr >= 4) {
      const partial = ranked
        .map((r) => ({ ...r, total: (r.name >= 4 ? r.name : 0) + (r.addr >= 4 ? r.addr : 0) }))
        .filter((r) => r.total >= 4);
      const top = partial.reduce((m, r) => Math.max(m, r.total), 0);
      pool = partial.filter((r) => r.total === top);
      field = 'partial';
    }
  }

  // 동점이면 주소를 타이브레이커로
  if (pool.length > 1) {
    const maxA = pool.reduce((m, r) => Math.max(m, r.addr), 0);
    if (maxA > 0) {
      const narrowed = pool.filter((r) => r.addr === maxA);
      if (narrowed.length >= 1 && narrowed.length < pool.length) pool = narrowed;
    }
  }
  pool = pool.slice().sort((a, b) => b.name - a.name || b.addr - a.addr || a.site.name.localeCompare(b.site.name, 'ko'));

  let state: QuickParseState;
  let site: QuickSite | null = null;
  let siteKey: string | null = null;
  let unit: QuickUnit | null = null;
  let candidates: QuickParseCandidate[] = [];
  let unitCandidates: QuickUnit[] = [];

  if (!pool.length) {
    state = 'site_missing';
  } else if (pool.length > 1) {
    state = 'ambiguous';
    const top = pool[0];
    siteKey = field === 'address' ? (top.addrKey || top.nameKey) : (top.nameKey || top.addrKey);
    candidates = pool.slice(0, 3).map((t) => {
      const r = resolveUnit(t.site, sms.unitQuery, deviceKind);
      return { site: t.site, unit: r.status === 'ok' ? r.unit : null };
    });
  } else {
    site = pool[0].site;
    const top = pool[0];
    siteKey = field === 'address' ? (top.addrKey || top.nameKey) : (top.nameKey || top.addrKey);
    const r = resolveUnit(site, sms.unitQuery, deviceKind);
    if (r.status === 'ok') {
      state = 'ok';
      unit = r.unit;
    } else {
      state = 'unit_missing';
      unitCandidates = r.candidates;
    }
  }

  return {
    raw,
    state,
    deviceKind,
    phone: sms.phone,
    phoneRange: sms.phoneRange,
    unitQuery: sms.unitQuery,
    unitRange: sms.unitRange,
    site,
    siteKey,
    siteSpan: null,
    candidates,
    unit,
    unitCandidates,
    symptom: sms.symptom,
  };
}

function resolveUnit(site: QuickSite, q: UnitQuery | null, deviceKind: DeviceKind | null = null): { status: 'ok'; unit: QuickUnit } | { status: 'ambiguous'; candidates: QuickUnit[] } | { status: 'missing'; candidates: QuickUnit[] } {
  if (!q) return { status: 'missing', candidates: [] };
  if (q.kind !== 'ho' && q.dong != null && q.ho != null) {
    const hit = site.units.find((u) => u.dongNo === q.dong && u.hoNo === q.ho);
    if (hit) return { status: 'ok', unit: hit };
    // 현장 호기 데이터에 동 번호가 아예 없을 때만 호기 번호 하나로 찾아 준다
    const hasDongData = site.units.some((u) => u.dongNo != null);
    const byHo = narrowUnitsByKind(site.units.filter((u) => u.hoNo === q.ho), deviceKind);
    if (!hasDongData && byHo.length === 1) return { status: 'ok', unit: byHo[0] };
    return { status: 'missing', candidates: byHo };
  }
  // 호기 번호만 있을 때: 같은 번호 후보들 → 입력에 기종(E/L·E/S…)이 있으면 기종까지 맞는 것만
  const cands = narrowUnitsByKind(site.units.filter((u) => u.hoNo === q.ho), deviceKind);
  if (cands.length === 1) return { status: 'ok', unit: cands[0] };
  if (cands.length > 1) return { status: 'ambiguous', candidates: cands };
  return { status: 'missing', candidates: [] };
}

function tidySymptom(s: string): string {
  return String(s)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s,;:·/+\-]+|[\s,;:·/+\-]+$/g, '')
    .replace(/([가-힣])([A-Za-z])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([가-힣])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function unitQueryText(q: UnitQuery | null | undefined): string {
  if (!q) return '';
  if (q.kind !== 'ho' && q.code) return q.code;
  return q.ho != null ? `${q.ho}호기` : q.raw;
}

export function parseQuickFault(input: string, sites: QuickSite[]): QuickParse {
  const raw = String(input == null ? '' : input);
  if (!raw.trim()) {
    return {
      raw, state: 'empty', deviceKind: null, phone: '', phoneRange: null, unitQuery: null, unitRange: null,
      site: null, siteKey: null, siteSpan: null, candidates: [], unit: null, unitCandidates: [], symptom: '',
    };
  }

  // 구조화 문자(▶ 필드 · 콜센터/MAX 알림) 전용 경로 — 기존 한 줄 입력은 아래 100% 그대로
  const structured = parseStructuredSms(raw);
  if (structured) return buildStructuredParse(raw, structured, sites);

  const deviceKind = detectDeviceKind(raw);
  const phone = findPhone(raw);
  const phoneRange: [number, number] | null = phone ? [phone.start, phone.end] : null;
  const unitHit = findUnit(raw, phoneRange ? [phoneRange] : []);
  const unitRange: [number, number] | null = unitHit ? [unitHit.start, unitHit.end] : null;

  const excluded: [number, number][] = [];
  if (phoneRange) excluded.push(phoneRange);
  if (unitRange) excluded.push(unitRange);
  const maskedForSite = maskRanges(raw, excluded);
  const scored = scoreSites(maskedForSite, sites);
  const topScore = scored.length ? scored[0].score : 0;
  const tied = topScore >= 2 ? scored.filter((x) => x.score === topScore) : [];

  let site: QuickSite | null = null;
  let siteKey: string | null = null;
  let siteSpan: [number, number] | null = null;
  if (tied.length >= 1) {
    const top = tied[0];
    siteKey = top.key;
    const cm = compactMap(maskedForSite);
    const idx = cm.s.indexOf(top.key);
    if (idx >= 0) {
      const a = cm.map[idx];
      let b = cm.map[idx + top.key.length - 1] + 1;
      // 94단계 — 주소 지명 키가 ‘탄현’ 처럼 접미사 없이 매칭되면 바로 뒤의 동/읍/면/시/군/구/도까지 현장 이름으로 본다
      //          (‘탄현면 3호기’ → 증상에 ‘면’ 이 남지 않게)
      if (/^[동읍면시군구도]/.test(maskedForSite.slice(b))) b += 1;
      siteSpan = [a, b];
    }
    if (tied.length === 1) site = top.site;
  }

  const consumed = new Array<boolean>(raw.length).fill(false);
  for (const r of excluded) for (let i = r[0]; i < r[1]; i++) consumed[i] = true;
  if (siteSpan) for (let i = siteSpan[0]; i < siteSpan[1]; i++) consumed[i] = true;
  let rest = '';
  for (let i = 0; i < raw.length; i++) if (!consumed[i]) rest += raw[i];
  const symptom = tidySymptom(rest);

  let state: QuickParseState;
  let unit: QuickUnit | null = null;
  let candidates: QuickParseCandidate[] = [];
  let unitCandidates: QuickUnit[] = [];
  if (!tied.length) {
    state = 'site_missing';
  } else if (tied.length > 1) {
    state = 'ambiguous';
    candidates = tied.slice(0, 3).map((t) => {
      const r = resolveUnit(t.site, unitHit ? unitHit.q : null, deviceKind);
      return { site: t.site, unit: r.status === 'ok' ? r.unit : null };
    });
    if (site) {
      const r = resolveUnit(site, unitHit ? unitHit.q : null, deviceKind);
      unitCandidates = 'candidates' in r ? r.candidates : [];
    }
  } else {
    const r = resolveUnit(site as QuickSite, unitHit ? unitHit.q : null, deviceKind);
    if (r.status === 'ok') {
      state = 'ok';
      unit = r.unit;
    } else {
      state = 'unit_missing';
      unitCandidates = r.candidates;
    }
  }

  return {
    raw, state, deviceKind,
    phone: phone ? phone.raw : '',
    phoneRange,
    unitQuery: unitHit ? unitHit.q : null,
    unitRange,
    site, siteKey, siteSpan, candidates, unit, unitCandidates, symptom,
  };
}

function okEff(site: QuickSite, unit: QuickUnit, p: QuickParse): QuickEffective {
  return { kind: 'ok', p, site, unit, symptom: p.symptom || '', phone: p.phone || '' };
}

function manualUnit(siteId: string, ch: Extract<QuickChoice, { kind: 'manual' }>): QuickUnit {
  return {
    id: '__manual__',
    siteId,
    code: ch.hogiNo,
    label: ch.hogiNo,
    hogiNo: ch.hogiNo,
    elevatorNo: ch.elevatorNo || '',
    equipType: ch.equipType || '승강기',
    dong: '',
    dongNo: null,
    hoNo: null,
  };
}

export function resolveQuickEffective(p: QuickParse, choice: QuickChoice | null, sites: QuickSite[]): QuickEffective {
  if (!p.raw.trim() || p.state === 'empty') return { kind: 'empty', p };
  const ch = choice && choice.forRaw === p.raw ? choice : null;
  const siteById = (id: string) => sites.find((s) => s.id === id) || null;

  const fromSite = (s: QuickSite): QuickEffective => {
    if (ch && ch.kind === 'unit' && ch.siteId === s.id) {
      const u = s.units.find((x) => x.id === ch.unitId);
      if (u) return okEff(s, u, p);
    }
    if (ch && ch.kind === 'manual' && ch.siteId === s.id && ch.hogiNo) {
      return okEff(s, manualUnit(s.id, ch), p);
    }
    const r = resolveUnit(s, p.unitQuery, p.deviceKind);
    if (r.status === 'ok') return okEff(s, r.unit, p);
    return { kind: 'unit_missing', p, site: s, unitQuery: p.unitQuery, unitCandidates: r.candidates };
  };

  if (p.state === 'ambiguous') {
    // 후보 현장 선택(kind 'site') 뒤 그 현장의 호기 칩/직접 입력을 골라도 현장 선택이 유지되도록
    if (ch && (ch.kind === 'site' || ch.kind === 'unit' || ch.kind === 'manual')) {
      const s = siteById(ch.siteId);
      if (s) return fromSite(s);
    }
    return { kind: 'ambiguous', p, candidates: p.candidates };
  }
  if (p.state === 'unit_missing') {
    let site = p.site as QuickSite;
    if (ch && ch.kind === 'site') {
      const s2 = siteById(ch.siteId);
      if (s2) site = s2;
    } else if (ch && ch.kind === 'manual' && ch.hogiNo) {
      const s2 = siteById(ch.siteId) || site;
      return okEff(s2, manualUnit(s2.id, ch), p);
    } else if (ch && ch.kind === 'unit') {
      const s2 = siteById(ch.siteId) || site;
      return fromSite(s2);
    }
    const r = resolveUnit(site, p.unitQuery, p.deviceKind);
    if (r.status === 'ok') return okEff(site, r.unit, p);
    return { kind: 'unit_missing', p, site, unitQuery: p.unitQuery, unitCandidates: r.candidates };
  }
  if (p.state === 'site_missing') {
    if (ch && ch.kind === 'site') {
      const s = siteById(ch.siteId);
      if (s) return fromSite(s);
    }
    return { kind: 'site_missing', p };
  }
  // p.state === 'ok'
  const baseSite = p.site as QuickSite;
  const baseUnit = p.unit as QuickUnit;
  if (ch && ch.kind === 'site' && ch.siteId !== baseSite.id) {
    const s2 = siteById(ch.siteId);
    if (s2) return fromSite(s2);
  }
  if (ch && ch.kind === 'unit') {
    const s2 = siteById(ch.siteId) || baseSite;
    return fromSite(s2);
  }
  if (ch && ch.kind === 'manual' && ch.hogiNo) {
    const s2 = siteById(ch.siteId) || baseSite;
    return okEff(s2, manualUnit(s2.id, ch), p);
  }
  return okEff(baseSite, baseUnit, p);
}

/** 화면 상태 문구 — 시안 그대로 */
export function quickStatusOf(eff: QuickEffective): { cls: 'empty' | 'ok' | 'warn' | 'bad'; text: string } {
  switch (eff.kind) {
    case 'ok': return { cls: 'ok', text: '자동 매칭 완료' };
    case 'ambiguous': return { cls: 'warn', text: `후보 ${eff.candidates.length}곳 · 확인 필요` };
    case 'unit_missing': return { cls: 'warn', text: '호기 선택 필요' };
    case 'site_missing': return { cls: 'bad', text: '현장 미매칭' };
    default: return { cls: 'empty', text: '입력 대기' };
  }
}
