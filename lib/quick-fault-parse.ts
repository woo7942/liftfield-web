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

export interface QuickParse {
  raw: string;
  state: QuickParseState;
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
]);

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
  return (sites || [])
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
      if (GENERIC_MATCH.has(matched)) continue;
      if (!best || lc.len > best.score) best = { site, score: lc.len, key: matched, keyStart: lc.aStart };
    }
    if (best) scored.push(best);
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function resolveUnit(site: QuickSite, q: UnitQuery | null): { status: 'ok'; unit: QuickUnit } | { status: 'ambiguous'; candidates: QuickUnit[] } | { status: 'missing'; candidates: QuickUnit[] } {
  if (!q) return { status: 'missing', candidates: [] };
  if (q.kind !== 'ho' && q.dong != null && q.ho != null) {
    const hit = site.units.find((u) => u.dongNo === q.dong && u.hoNo === q.ho);
    if (hit) return { status: 'ok', unit: hit };
    // 현장 호기 데이터에 동 번호가 아예 없을 때만 호기 번호 하나로 찾아 준다
    const hasDongData = site.units.some((u) => u.dongNo != null);
    const byHo = site.units.filter((u) => u.hoNo === q.ho);
    if (!hasDongData && byHo.length === 1) return { status: 'ok', unit: byHo[0] };
    return { status: 'missing', candidates: byHo };
  }
  const cands = site.units.filter((u) => u.hoNo === q.ho);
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
      raw, state: 'empty', phone: '', phoneRange: null, unitQuery: null, unitRange: null,
      site: null, siteKey: null, siteSpan: null, candidates: [], unit: null, unitCandidates: [], symptom: '',
    };
  }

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
      const b = cm.map[idx + top.key.length - 1] + 1;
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
      const r = resolveUnit(t.site, unitHit ? unitHit.q : null);
      return { site: t.site, unit: r.status === 'ok' ? r.unit : null };
    });
    if (site) {
      const r = resolveUnit(site, unitHit ? unitHit.q : null);
      unitCandidates = 'candidates' in r ? r.candidates : [];
    }
  } else {
    const r = resolveUnit(site as QuickSite, unitHit ? unitHit.q : null);
    if (r.status === 'ok') {
      state = 'ok';
      unit = r.unit;
    } else {
      state = 'unit_missing';
      unitCandidates = r.candidates;
    }
  }

  return {
    raw, state,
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
    const r = resolveUnit(s, p.unitQuery);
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
    const r = resolveUnit(site, p.unitQuery);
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
