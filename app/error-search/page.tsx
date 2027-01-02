'use client';

/**
 * app/error-search/page.tsx — 에러검색 '순수 B안 업그레이드' (검색 최우선형)
 *  - 기준 시안: work/ui-audit/error-search-b-upgrade (template.html · README.md · 라이트/다크 보드)
 *  - 보스 확정 UX: 검색창 하나 → 중복 코드는 기종 선택 1단계 → 답안 카드 1장 / 단독 코드는 바로 답
 *    · 홈: '에러 코드, 그냥 검색하세요' + #03C75A 검색창 + 제조사 알약 필터 + 최근 검색(localStorage · 최대 5)
 *          + 자주 찾는 코드 + 증상 칩 + 실제 카탈로그 건수 요약. 에러 목록 나열 0줄
 *    · 중복 코드(1007 · 30 · F11 …): '기종을 선택해 주세요' 선택 행 → 고르면 그 기종 답안 카드만
 *    · 단독 코드(ER_P24V_OFF · 001 …): 기종 선택 없이 바로 답안 카드 1장
 *    · 답안 카드: 큰 코드·제목·기종 배지·현장 기록 핵심(실제 기록 있을 때만)·원인·처리·비고(접기/원문 전체)·
 *               현장 메모 + '메모 남기기'(기존 error_code_comments insert 그대로)
 *    · 증상 검색(안전라인·도어 접점 …): 매칭 목록 → 답안 카드 → '검색 결과로'
 *    · 다중 코드(1007 3287): 두 코드가 모두 있는 기종만 선택지 → 답안 카드 2장
 *    · 숫자 키패드 시트(0–9 · A–F) · 제조사 필터 빈 결과 안내('현대'에는 1007 코드가 없어요)
 *    · 브라우저 뒤로가기 = history 스냅샷 복원(직전 검색어·기종 선택 화면 그대로) · useBackClose 시트 호환 유지
 *  - DB·스키마·API·faultAnalysis 변경 0건 · 100% 실DB/기존 analyze() 데이터 · 전 해상도 단일 컬럼 · 체크박스 0
 */

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { MAKERS, normalizeMaker } from '@/components/fault/MakerModelPicker';
import { analyze, fetchCodedFaults, normCode, parseCodes, cleanAction, type FaultRow } from '@/components/fault/faultAnalysis';
import { useBackClose } from '@/lib/useBackClose';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';

interface BookRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause: string | null; action: string | null;
  severity: string | null; note: string | null; source: string | null; source_file: string | null; verified: boolean;
}
/** 목록·검색용 가벼운 행 (본문 action/note 없이 목록·검색에 필요한 컬럼만) */
interface ListRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause?: string | null; severity: string | null; note?: string | null;
}
type Catalog = Record<string, { total: number; models: { model: string; cnt: number }[] }>;
type DetailItem = { mk: string; model: string; code: string };
type PickGroup = { mk: string; model: string; codes: string[]; preview: string };
type RecentItem = DetailItem;
type Screen = 'home' | 'pick' | 'detail' | 'results' | 'empty';
type BackType = 'home' | 'pick' | 'results';
type ViewState = {
  screen: Screen;
  q: string;                       // 검색창 값(홈 입력값 · 마지막 검색어)
  mk: string;                      // 제조사 알약 필터 ('' = 전체)
  pickCodes: string[];             // 기종 선택 화면의 코드들
  pickGroups: PickGroup[];         // 기종 선택 후보
  items: DetailItem[];             // 답안 카드들(보통 1장 · 다중 코드면 여러 장)
  back: BackType;                  // 답안 카드의 뒤로가기 종류
  results: ListRow[];              // 증상·텍스트 검색 결과
  resultsQ: string;
  emptyFiltered: boolean;          // 빈 결과가 제조사 필터 때문인지
};
type NavSnap = { s: ViewState; seq: number };
type TokInfo = { raw: string; kind: 'code' | 'symptom'; text: string };
type SearchResult =
  | { kind: 'empty'; filtered: boolean }
  | { kind: 'pick'; codes: string[]; groups: PickGroup[] }
  | { kind: 'detail'; items: DetailItem[]; back: BackType }
  | { kind: 'results'; rows: ListRow[]; q: string };

// 다른 제조사에 포함된 제조사 (알약 필터에서 빼고 기록도 합쳐서 집계)
const MAKER_MERGE: Record<string, string> = { '동양': '티케이' };
const PICK_MAKERS = MAKERS.filter((m) => !MAKER_MERGE[m]);
const mergeMaker = (m?: string | null) => { const n = normalizeMaker(m); return MAKER_MERGE[n] || n; };

// 에러집 보유 제조사 순서 (티케이 · 현대 · 오티스 · 삼일엘텍 · 대성)
const MAKER_PREF: Record<string, number> = { '티케이': 0, '현대': 1, '오티스': 2, '삼일엘텍': 3, '대성': 4 };

const modelKey = (m?: string | null) => (m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameModel = (a?: string | null, b?: string | null) => { const x = modelKey(a), y = modelKey(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
/** 최근 검색 칩용 짧은 기종명 — 괄호 부가표기 제거(예: WBVF (Ver 0.2) → WBVF) */
const shortModel = (m?: string | null) => {
  const s = String(m || '');
  if (/^SICON-/i.test(s)) return 'SICON';
  return s.replace(/\s*\(.*\)\s*$/, '').trim() || s;
};

// 검색어 토큰 분류 — '에러/코드/번/발생' 같은 말을 빼고 남은 게 코드면 코드, 아니면 증상(한글)
const CODE_WORDS = /(에러코드|에러|오류|코드|번|발생|뜨고|뜨며|뜸|및|와|과|랑|하고)/g;
const tokKind = (tok: string): TokInfo | null => {
  if (!/[\uAC00-\uD7A3]/.test(tok)) return { raw: tok, kind: 'code', text: tok.toUpperCase() };
  const rest = tok.replace(CODE_WORDS, ' ').trim();
  if (!rest) return null;   // '에러' '코드' 처럼 코드/설명 단어만 있으면 검색어에서 무시
  if (!/[\uAC00-\uD7A3]/.test(rest) && /^[0-9A-Za-z_-]+$/.test(rest)) return { raw: tok, kind: 'code', text: rest.toUpperCase() };
  return { raw: tok, kind: 'symptom', text: tok };
};
const splitTokens = (q: string) => String(q || '').trim().split(/[\s,]+/).filter(Boolean);
const tokenInfos = (q: string) => splitTokens(q).map(tokKind).filter((x): x is TokInfo => !!x);
const splitCodes = (s: string) => parseCodes(s);
// 표기 차이 흡수: F3 ↔ F3H, 035 ↔ 35, 1 ↔ 001(SICON 3자리 선행 0), E35 ↔ 35
const variants = (c: string) => {
  const v = new Set<string>([c, c.replace(/^0+(?=.)/, ''), c.replace(/^E-?(?=\d)/, '')]);
  // H 붙은 표기(F3 ↔ F3H)는 짧은 16진 코드만 — ER_P24V_OFF 같은 현대 LCD 코드는 'ER_P24V_OFFH' 를 만들면 parseCodes 가
  // 공백으로 이어진 두 코드를 한 토큰으로 붙여 버려(기록 매칭 0) 호환 변형을 만들지 않는다
  if (/^[0-9A-F]{1,4}$/.test(c)) v.add(c + 'H');
  if (/^\d{1,2}$/.test(c)) v.add(c.padStart(3, '0'));   // SICON 001↔1, 010↔10 양방향
  return Array.from(v).filter(Boolean);
};
// 매뉴얼의 설명용 줄(예: "4n · 40번대 에러는...")은 검색 결과에서 제외
const isJunk = (r: { code_norm: string }) => /^\d+N$/.test(r.code_norm);
const firstPara = (s?: string | null) => {
  const p = (s || '').split('‖').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return p[0] || '';
};
const splitTitle = (t?: string | null): [string, string] => {
  const p = (t || '').split(/\s\/\s/);
  return p.length > 1 ? [p.slice(1).join(' / ').replace(/^-\s*/, ''), p[0]] : [t || '', ''];
};
// 현대 WBVF 매뉴얼 맨 앞 '고장 코드 N' — note 머리 '고장 코드 N · ...' 에서 N 만 뽑는다(다른 제조사·기종은 해당 없음)
const faultNoOf = (r: { note?: string | null }) => {
  const m = /^\s*고장 코드\s*(\d{1,3})(?=\s|·|$)/.exec(String(r?.note || ''));
  return m ? String(parseInt(m[1], 10)) : '';
};
// 숫자 검색어 → 앞자리 고장 코드 번호 후보(선행 0 허용: 001 → 1)
const faultNoQuery = (t: string) => {
  if (!/^\d{1,4}$/.test(t)) return '';
  const n = parseInt(t, 10);
  return n >= 1 && n <= 999 ? String(n) : '';
};
// 16진수 코드 표기(대성 KJD 등 note 머리 '16진수 0x0C · ...') — 답안 카드 배지·16진수 검색 판별
const hexOf = (r: { note?: string | null }) => {
  const m = /^\s*16진수\s*0[xX]([0-9A-Fa-f]{2})(?=\s|·|$)/.exec(String(r?.note || ''));
  return m ? '0x' + m[1].toUpperCase() : '';
};
// 16진수 검색어(0x00~0x7F, 2자리) → 10진수 코드 후보(0x0C → '12')
const hexToDec = (t: string) => {
  const m = /^0X([0-9A-F]{2})$/.exec(String(t || '').toUpperCase());
  return m ? String(parseInt(m[1], 16)) : '';
};
const listTitle = (r: { title?: string | null; cause?: string | null; code?: string | null; code_norm?: string | null; note?: string | null }) => {
  const base = splitTitle(r.title)[0] || firstPara(r.cause) || r.code || r.code_norm || '제목 없음';
  const fn = faultNoOf(r);
  return fn ? `고장 코드 ${fn} · ${base}` : base;
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
/** 매뉴얼 원인·처리 문자열 → 불릿 목록 ('‖' 문단, '•' 불릿 분리) */
const toBullets = (s?: string | null): string[] => {
  const out: string[] = [];
  // 매뉴얼 원문의 줄머리 기호('-.' · '- ')는 표시할 때만 떼고 글은 원문 그대로
  const clean = (t: string) => t.replace(/^-\.\s*/, '').replace(/^[-–]\s+/, '').trim();
  (s || '').split('‖').forEach((para) => {
    const p = para.replace(/\s+/g, ' ').trim();
    if (!p) return;
    if (p.includes('•')) p.split('•').forEach((x) => { const t = clean(x); if (t) out.push(t); });
    else { const t = clean(p); if (t) out.push(t); }
  });
  return out;
};
const cmpKey = (t: string) => String(t || '').replace(/\s+/g, '').toLowerCase();
/** 비고 접힘 요약 — 첫 태그([설명]·[추가/변형…]·[비코드…]) 앞의 짧은 문장 */
const noteShortOf = (raw?: string | null): string => {
  const s = String(raw || '').trim();
  if (!s) return '';
  const parts = s.split(' / ');
  const keep: string[] = [];
  for (const p of parts) { if (/^\s*\[/.test(p)) break; keep.push(p.trim()); }
  let short = keep.join(' · ').trim();
  if (!short) short = parts.map((p) => p.replace(/\[[^\]]*\]\s*/g, '').trim()).filter(Boolean).slice(0, 2).join(' · ').trim();
  return short;
};
const rawCmpKey = (raw: string) => cmpKey(raw.split(' / ').join(' · '));

const LIST_COLS = 'id, maker, model, code, code_norm, title, cause, severity, note';
const CODE_LIMIT = 300;      // 정확 코드 조회 상한
const PREFIX_LIMIT = 60;     // 코드 접두 조회 상한
const SYM_LIMIT = 60;        // 증상(ilike) 조회 상한
const RESULT_SHOW = 40;      // 검색 결과 목록 최대 표시
const RECENT_KEY = 'lf_err_recent_v1';
const RECENT_MAX = 5;
const QUICK_CODES = ['1007', '1006', 'ER_P24V_OFF'];
const QUICK_SYMS = ['안전라인', '도어 접점', '인터록'];

// ── 에러코드 공유 코멘트 (전체 회사 공유 · 익명 표시) ──
type CodeComment = { id: string; body: string; author_id: string; code_norm?: string | null; created_at: string; updated_at?: string | null };
type CmtState = 'loading' | 'ok' | 'unavailable' | 'error';
const COMMENT_COLS = 'id, body, author_id, code_norm, created_at, updated_at';
// 테이블 미생성(42P01) · PostgREST 스키마 캐시 미반영(PGRST205) → 조용히 섹션 숨김
const isMissingCommentTable = (e: unknown) => {
  const err = e as { code?: string; message?: string } | null;
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205'
    || msg.includes('schema cache')
    || (msg.includes('error_code_comments') && msg.includes('does not exist'));
};
const cmtMmdd = (v?: string | null) => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const CMT_SAVE_FAIL = '저장하지 못했어요. 잠시 후 다시 시도해 주세요.';

const EMPTY_S: ViewState = {
  screen: 'home', q: '', mk: '',
  pickCodes: [], pickGroups: [], items: [], back: 'home',
  results: [], resultsQ: '', emptyFiltered: false,
};

const urlOf = (s: ViewState) => {
  const p = new URLSearchParams();
  if (s.screen === 'detail' && s.items.length) {
    p.set('maker', s.items[0].mk);
    if (s.items[0].model) p.set('model', s.items[0].model);
    p.set('code', s.items.map((i) => i.code).join(','));
  } else {
    if (s.mk) p.set('maker', s.mk);
    if (s.screen === 'results') { if (s.resultsQ) p.set('q', s.resultsQ); }
    else if (s.screen === 'empty') { if (s.q) p.set('q', s.q); }
    else if (s.screen === 'pick') { if (s.pickCodes.length) p.set('q', s.pickCodes.join(' ')); }
    else if (s.screen === 'home') { if (s.q) p.set('q', s.q); }
  }
  return `/error-search${p.toString() ? `?${p}` : ''}`;
};

// ── 검색 (전 제조사 대상 · 실DB 조회) ──
const sortRows = (rows: ListRow[], cat: Catalog | null) => {
  const mord = (mk: string, md: string | null) => {
    const list = cat?.[mk]?.models;
    if (!list) return 99;
    const i = list.findIndex((m) => m.model === (md || ''));
    return i >= 0 ? i : 99;
  };
  return rows.slice().sort((a, b) =>
    (MAKER_PREF[a.maker] ?? 50) - (MAKER_PREF[b.maker] ?? 50)
    || (a.maker || '').localeCompare(b.maker || '')
    || mord(a.maker, a.model) - mord(b.maker, b.model)
    || (a.model || '').localeCompare(b.model || '')
    || (a.code_norm || '').localeCompare(b.code_norm || '', 'en', { numeric: true }));
};

async function searchBook(qStr: string, mkFilter: string, cat: Catalog | null): Promise<SearchResult> {
  const toks0 = tokenInfos(qStr);
  if (!toks0.length) return { kind: 'empty', filtered: false };
  // 띄어 쓴 여러 토큰을 공백만 붙이면 저장된 코드 한 개가 되는 경우(예: 현대 ELD KEYPAD 코드 "BC OC FLT" → BCOCFLT) —
  // 공백이 들어 있는 코드(저장된 code 에 공백 포함)와 통짜로 일치할 때만 그 코드 하나로 검색한다.
  // ("1007 3287" 같은 다중 코드·"71 72" 같은 나열은 저장된 공백 코드와 일치하지 않아 기존 흐름 그대로)
  let toks = toks0;
  if (toks0.length > 1 && toks0.every((t) => t.kind === 'code')) {
    const joined = qStr.toUpperCase().replace(/\s+/g, '');
    if (joined) {
      try {
        const rj = await supabase.from('error_code_book').select(LIST_COLS).in('code_norm', [joined]).limit(CODE_LIMIT);
        if (!rj.error) {
          const hit = ((rj.data || []) as unknown as ListRow[]).some((r) => !isJunk(r) && r && r.id && /\s/.test(String(r.code || '')));
          if (hit) toks = [{ raw: qStr.trim(), kind: 'code', text: joined }];
        }
      } catch (e) { console.warn('[에러집] 붙여쓴 코드 조회 예외:', e); }
    }
  }
  type TokRes = { ti: TokInfo; lookup: string; rows: ListRow[]; direct: ListRow[]; fault: ListRow[]; exact: boolean };
  const res: TokRes[] = [];
  for (const ti of toks) {
    let rows: ListRow[] = [];
    let direct: ListRow[] = [];
    let fault: ListRow[] = [];
    let exact = false;
    // 16진수 검색어(0x0C)는 10진수 코드(12)로 바꿔 조회하되, note 에 그 16진수를 가진 행만 남긴다
    const hexDec = ti.kind === 'code' ? hexToDec(ti.text) : '';
    const lookup = hexDec || ti.text;
    try {
      if (ti.kind === 'code') {
        const vs = variants(lookup);
        const r1 = await supabase.from('error_code_book').select(LIST_COLS).in('code_norm', vs).limit(CODE_LIMIT);
        if (r1.error) console.warn('[에러집] 코드 검색 실패:', r1.error.message);
        direct = ((r1.data || []) as unknown as ListRow[]).filter((r) => !isJunk(r) && r && r.id
          && (!hexDec || hexOf(r).toUpperCase() === ti.text));
        // 현대 WBVF 맨 앞 '고장 코드 N'으로도 검색 — note 머리 '고장 코드 N · ...' 조회 후 번호가 정확히 N 인 행만
        const fn = hexDec ? '' : faultNoQuery(ti.text);
        if (fn) {
          const r3 = await supabase.from('error_code_book').select(LIST_COLS)
            .ilike('note', `고장 코드 ${fn}%`).limit(PREFIX_LIMIT);
          if (r3.error) console.warn('[에러집] 앞자리 코드 검색 실패:', r3.error.message);
          fault = ((r3.data || []) as unknown as ListRow[]).filter((r) => !isJunk(r) && r && r.id && faultNoOf(r) === fn);
        }
        exact = direct.length > 0 || fault.length > 0;
        if (!exact) {
          const safe = ti.text.replace(/[%_*\\]/g, '');
          if (safe) {
            const r2 = await supabase.from('error_code_book').select(LIST_COLS)
              .ilike('code_norm', `${safe}%`).order('code_norm', { ascending: true }).limit(PREFIX_LIMIT);
            if (r2.error) console.warn('[에러집] 코드 접두 검색 실패:', r2.error.message);
            rows = ((r2.data || []) as unknown as ListRow[]).filter((r) => !isJunk(r) && r && r.id);
          }
        }
        if (exact) {
          const seen = new Set<string>();
          [...direct, ...fault].forEach((x) => { if (!seen.has(x.id)) { seen.add(x.id); rows.push(x); } });
        }
      } else {
        const w = ti.text.replace(/[(),*%\\]/g, ' ').trim();
        if (w) {
          const r = await supabase.from('error_code_book').select(LIST_COLS)
            .or(['title', 'cause', 'action', 'note'].map((c) => `${c}.ilike.*${w}*`).join(','))
            .limit(SYM_LIMIT);
          if (r.error) console.warn('[에러집] 증상 검색 실패:', r.error.message);
          rows = ((r.data || []) as unknown as ListRow[]).filter((x) => !isJunk(x) && x && x.id);
        }
      }
    } catch (e) { console.warn('[에러집] 검색 예외:', e); }
    res.push({ ti, lookup, rows, direct, fault, exact });
  }

  const allExact = res.every((r) => r.ti.kind === 'code' && r.exact);

  // ── A. 정확 코드 검색 (단독 · 중복 · 다중) ──
  if (allExact) {
    // 토큰별 후보 코드 — 일반 코드(code_norm) + 현대 WBVF 앞자리 고장 코드(note) 행의 LCD 코드(ER_…)
    type TokCand = { label: string; match: string[] };
    const cands: TokCand[] = res.map((r) => {
      const codes: string[] = [];
      if (r.direct.length) {
        const hit = r.direct.find((x) => normCode(x.code_norm) === normCode(r.lookup)) || r.direct[0];
        const c = (hit.code || hit.code_norm || r.ti.text).trim();
        if (c) codes.push(c);
      }
      r.fault.forEach((x) => {
        const c = (x.code || x.code_norm || '').trim();
        if (c && !codes.some((y) => y.toUpperCase() === c.toUpperCase())) codes.push(c);
      });
      const match = Array.from(new Set(codes.flatMap((c) => variants(normCode(c)))));
      return { label: codes[0] || r.ti.text, match };
    });
    const entriesAll: ListRow[] = [];
    const seen = new Set<string>();
    res.forEach((r) => [...r.direct, ...r.fault].forEach((row) => { if (!seen.has(row.id)) { seen.add(row.id); entriesAll.push(row); } }));
    const sortedAll = sortRows(entriesAll, cat);
    const entries = mkFilter ? sortedAll.filter((r) => r.maker === mkFilter) : sortedAll;
    if (!entries.length) return { kind: 'empty', filtered: !!mkFilter };

    // 기종별 묶음
    const groups: { mk: string; model: string; rows: ListRow[] }[] = [];
    entries.forEach((r) => {
      const k = `${r.maker}|${r.model || ''}`;
      let g = groups.find((x) => `${x.mk}|${x.model}` === k);
      if (!g) { g = { mk: r.maker, model: r.model || '', rows: [] }; groups.push(g); }
      g.rows.push(r);
    });
    const rowFor = (g: { rows: ListRow[] }, cd: TokCand) => g.rows.find((r) => cd.match.includes(normCode(r.code_norm)));
    const complete = groups.filter((g) => cands.every((cd) => !!rowFor(g, cd)));

    if (complete.length > 1) {
      const pickGroups: PickGroup[] = complete.map((g) => {
        const rs = cands.map((cd) => rowFor(g, cd) || null);
        const codes = rs.map((r, i) => (r ? r.code_norm : cands[i].label));
        const preview = rs.length === 1
          ? (rs[0] ? listTitle(rs[0]) : '')
          : rs.map((r, i) => `${r?.code || codes[i]} ${r ? listTitle(r) : ''}`.trim()).join(' · ');
        return { mk: g.mk, model: g.model, codes, preview };
      });
      return { kind: 'pick', codes: cands.map((c) => c.label), groups: pickGroups };
    }
    if (complete.length === 1) {
      const g = complete[0];
      const items: DetailItem[] = cands.map((cd) => {
        const row = rowFor(g, cd);
        return { mk: g.mk, model: g.model, code: row ? row.code_norm : normCode(cd.label) };
      });
      return { kind: 'detail', items, back: 'home' };
    }
    // 한 기종에 함께 있지 않은 다중 코드 → 검색 결과 목록
    return { kind: 'results', rows: entries, q: qStr };
  }

  // ── B. 증상·텍스트·혼합 검색 (토큰 모두 만족 = 교집합) ──
  let inter: ListRow[] | null = null;
  res.forEach((r) => {
    const set = new Map(r.rows.map((x) => [x.id, x] as const));
    if (inter === null) inter = Array.from(set.values());
    else inter = (inter as ListRow[]).filter((x) => set.has(x.id));
  });
  let rows = (inter as ListRow[] | null) || [];
  if (mkFilter) rows = rows.filter((r) => r.maker === mkFilter);
  if (!rows.length) return { kind: 'empty', filtered: !!mkFilter };
  rows = sortRows(rows, cat).slice(0, 200);
  if (rows.length === 1) {
    return { kind: 'detail', items: [{ mk: rows[0].maker, model: rows[0].model || '', code: rows[0].code_norm }], back: 'home' };
  }
  return { kind: 'results', rows, q: qStr };
}

// ── 아이콘 ──
function IcMag(s = 22) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></svg>);
}
function IcChev(s = 20) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>);
}
function IcBack(s = 22) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>);
}
function IcKeypad(s = 22) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M8 9h.01M12 9h.01M16 9h.01M8 14h.01M12 14h.01M16 14h.01" /></svg>);
}
function IcClock(s = 14) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 1.8" /></svg>);
}
function IcPencil(s = 15) {
  return (<svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" /><path d="M14.5 7.5l3 3" /></svg>);
}

/** 비고 원문 — ' / ' 를 줄바꿈으로, [태그] 는 굵게 (원문 보존) */
function RawNote({ text }: { text: string }) {
  return (
    <>
      {text.split(' / ').map((line, i) => {
        const m = /^(\[[^\]]+\])\s*([\s\S]*)$/.exec(line.trim());
        return <p key={i}>{m ? <><b>{m[1]}</b> {m[2]}</> : line}</p>;
      })}
    </>
  );
}

/** 바텀시트/모달 — role="dialog", Esc·배경·닫기 버튼으로 닫힘 (모바일 뒤로가기는 useBackClose 가 닫는다) */
function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useBackClose(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const prevFocus = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
    };
  }, []);
  return (
    <div className="sheet open" role="dialog" aria-modal="true" aria-label={title}>
      <div className="dim" onClick={onClose} />
      <div className="panel" ref={panelRef} tabIndex={-1}>
        <div className="grab" />
        <div className="phead"><h3>{title}</h3><button type="button" className="pclose" onClick={onClose}>닫기</button></div>
        {subtitle ? <p className="esb-sheet-sub">{subtitle}</p> : null}
        {children}
      </div>
    </div>
  );
}

function ErrorSearchInner() {
  const router = useRouter();
  const confirm = useConfirm();

  // 로그인 · 회사 · 데이터
  const [companyId, setCompanyId] = useState('');
  const [myUid, setMyUid] = useState('');
  const [superAdmin, setSuperAdmin] = useState(false);
  const [records, setRecords] = useState<FaultRow[] | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [booted, setBooted] = useState(false);

  // 화면 상태 (history 스냅샷)
  const [S, setS] = useState<ViewState>(EMPTY_S);
  const SRef = useRef(S); SRef.current = S;
  const seqRef = useRef(0);
  const rootRef = useRef<ViewState>(EMPTY_S);
  const pendingRef = useRef<null | (() => void)>(null);
  const doNavRef = useRef<(next: ViewState) => void>(() => {});
  const catRef = useRef<Catalog | null>(null); catRef.current = cat;

  const bootSearchRef = useRef<{ q: string; mk: string } | null>(null);
  const [bootSearching, setBootSearching] = useState(false);
  const searchSeqRef = useRef(0);
  const [searchBusy, setSearchBusy] = useState(false);

  // 최근 검색 (localStorage · 최대 5)
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const recentRef = useRef<RecentItem[]>([]);

  // 상세 · 코멘트
  const [detailRows, setDetailRows] = useState<BookRow[] | null>(null);
  const [comments, setComments] = useState<CodeComment[]>([]);
  const [cmtState, setCmtState] = useState<CmtState>('loading');
  const [cmtErr, setCmtErr] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [delBusyId, setDelBusyId] = useState<string | null>(null);
  const [memoText, setMemoText] = useState('');
  const [memoBusy, setMemoBusy] = useState(false);
  const [memoErr, setMemoErr] = useState('');
  const [memoOpen, setMemoOpen] = useState(false);
  const [memoIdx, setMemoIdx] = useState(0);
  const [rawOpen, setRawOpen] = useState<Record<string, boolean>>({});

  // 키패드
  const [keypad, setKeypad] = useState(false);
  const [kpBuf, setKpBuf] = useState('');

  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1900);
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const inputRef = useRef<HTMLInputElement>(null);

  const { screen, q, mk } = S;
  const detailKey = S.items.map((i) => `${i.mk}|${i.model}|${i.code}`).join('||');

  // ── 로그인 · 카탈로그 ──
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }
      setMyUid(session.user.id);
      const { data: me } = await supabase.from('users').select('company_id, super_admin').eq('id', session.user.id).single();
      if (!me?.company_id) { router.push('/'); return; }
      setCompanyId(me.company_id);
      setSuperAdmin(!!(me as { super_admin?: boolean }).super_admin);
    })();
    (async () => {
      const { data, error } = await supabase.from('error_code_book_catalog').select('maker, model, cnt');
      if (error) console.warn('[에러집] 카탈로그 실패:', error.message);
      const c: Catalog = {};
      (data || []).forEach((r: { maker: string; model: string | null; cnt: number }) => {
        const m = MAKER_MERGE[r.maker] || r.maker;
        const mm = (c[m] ||= { total: 0, models: [] });
        mm.total += r.cnt; mm.models.push({ model: r.model || '', cnt: r.cnt });
      });
      Object.values(c).forEach((m) => m.models.sort((a, b) => b.cnt - a.cnt));
      setCat(c);
    })();
  }, [router]);

  // ── 과거 고장 기록 — 항상 전 회사 공유 기준으로 불러와 비율 계산 ──
  useEffect(() => {
    if (!companyId) return;
    let alive = true; setRecords(null);
    fetchCodedFaults(companyId, 'all').then((r) => { if (alive) setRecords(r); });
    return () => { alive = false; };
  }, [companyId]);

  // ── 첫 진입: URL 파라미터(딥링크 · 새로고침) → 화면 상태 ──
  useEffect(() => {
    let s0: ViewState = { ...EMPTY_S };
    try {
      const sp = new URLSearchParams(window.location.search);
      const mk0 = mergeMaker(sp.get('maker')) || '';
      const md = sp.get('model') || '';
      const rawCode = sp.get('code') || '';
      const qp = (sp.get('q') || sp.get('q1') || '').trim();
      const codes = splitCodes(rawCode);
      if (mk0 && codes.length) {
        s0 = {
          ...EMPTY_S, screen: 'detail', mk: '', back: 'home',
          items: codes.map((c) => ({ mk: mk0, model: md, code: c })),
        };
      } else if (qp) {
        s0 = { ...EMPTY_S, screen: 'home', mk: mk0, q: qp };
        bootSearchRef.current = { q: qp, mk: mk0 };
      } else {
        s0 = { ...EMPTY_S, screen: 'home', mk: mk0 };
      }
    } catch { /* noop */ }
    rootRef.current = s0; SRef.current = s0; seqRef.current = 0;
    setS(s0);
    setBooted(true);
  }, []);

  // ── URL 동기화 (replaceState — Next 16 라우터와 호환 · 현재 히스토리 항목에 스냅샷 저장) ──
  const syncUrl = (s: ViewState, seq: number) => {
    try { window.history.replaceState({ __esNav: { s, seq } }, '', urlOf(s)); } catch { /* noop */ }
  };
  useEffect(() => {
    if (!booted) return;
    // 시트(키패드·메모)가 열려 있으면 현재 히스토리 항목이 useBackClose 더미(__lfBack)다 —
    // 그 상태를 덮어쓰면 시트 닫힘(history.go(-1))이 무력화되므로 시트가 닫힌 뒤에 동기화한다
    if (keypad || memoOpen) return;
    syncUrl(S, seqRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S, booted, keypad, memoOpen]);

  // ── 화면 이동: 히스토리 스냅샷 pushState(URL 인자 생략 — Next 라우터 무간섭) + replaceState 로 URL ──
  const doNav = (next: ViewState) => {
    seqRef.current += 1;
    const seq = seqRef.current;
    SRef.current = next;
    try { window.history.pushState({ __esNav: { s: next, seq } }, ''); } catch { /* noop */ }
    setS(next);
    syncUrl(next, seq);
    try { window.scrollTo(0, 0); } catch { /* noop */ }
  };
  doNavRef.current = doNav;

  /** 시트(키패드·메모)가 열려 있으면 먼저 닫고(뒤로가기 항목 정리 후) 이동 — 닫힘 popstate 에서 이어서 실행 */
  const requestNav = (next: ViewState) => {
    if (keypad || memoOpen) {
      pendingRef.current = () => doNav(next);
      if (keypad) setKeypad(false);
      if (memoOpen) setMemoOpen(false);
      return;
    }
    doNav(next);
  };

  // 브라우저 뒤로/앞으로 가기 → 스냅샷 복원 (같은 seq 면 시트 닫힘 착지 → 상태 유지)
  useEffect(() => {
    if (!booted) return;
    const onPop = (e: PopStateEvent) => {
      if (pendingRef.current) {
        const fn = pendingRef.current; pendingRef.current = null;
        fn();
        return;
      }
      const st = (e.state || null) as { __esNav?: NavSnap; __lfBack?: number } | null;
      if (st && st.__esNav) {
        if (st.__esNav.seq === seqRef.current) { syncUrl(SRef.current, seqRef.current); return; }
        seqRef.current = st.__esNav.seq;
        SRef.current = st.__esNav.s;
        setS(st.__esNav.s);
        syncUrl(st.__esNav.s, seqRef.current);
        return;
      }
      if (st && st.__lfBack != null) return;
      if (seqRef.current !== 0) {
        seqRef.current = 0;
        SRef.current = rootRef.current;
        setS(rootRef.current);
        syncUrl(rootRef.current, 0);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted]);

  // ── 최근 검색 불러오기 ──
  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      const ok: RecentItem[] = arr
        .filter((x) => x && typeof x.mk === 'string' && typeof x.code === 'string')
        .slice(0, RECENT_MAX)
        .map((x) => ({ mk: x.mk, model: typeof x.model === 'string' ? x.model : '', code: x.code }));
      recentRef.current = ok; setRecent(ok);
    } catch { /* noop */ }
  }, []);
  const addRecent = (it: DetailItem) => {
    const next = [{ mk: it.mk, model: it.model || '', code: it.code },
      ...recentRef.current.filter((x) => !(x.mk === it.mk && x.model === (it.model || '') && x.code === it.code))]
      .slice(0, RECENT_MAX);
    recentRef.current = next; setRecent(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* noop */ }
  };

  // ── 딥링크로 들어온 기종명 보정 (현장 표기 TAC50K 등 → 에러집 모델명) ──
  useEffect(() => {
    if (!booted || !cat || S.screen !== 'detail' || !S.items.length) return;
    let changed = false;
    const items = S.items.map((it) => {
      const list = cat[it.mk]?.models;
      if (!list || list.some((m) => m.model === it.model)) return it;
      const matched = list.find((m) => m.model && sameModel(m.model, it.model))?.model || '';
      if (matched && matched !== it.model) { changed = true; return { ...it, model: matched }; }
      return it;
    });
    if (changed) setS((s) => ({ ...s, items }));
  }, [booted, cat, S.screen, S.items]);

  // ── 상세: 선택 코드 매뉴얼 원문 (제조사 안 기종별 행) ──
  useEffect(() => {
    if (S.screen !== 'detail' || !SRef.current.items.length) { setDetailRows(null); return; }
    const its = SRef.current.items;
    let alive = true;
    setDetailRows(null);
    (async () => {
      try {
        const makers = Array.from(new Set(its.map((i) => i.mk)));
        const allVars = Array.from(new Set(its.flatMap((i) => variants(normCode(i.code)))));
        const out: BookRow[] = [];
        for (const m of makers) {
          const { data, error } = await supabase.from('error_code_book').select('*')
            .eq('maker', m).in('code_norm', allVars).limit(300);
          if (error) console.warn('[에러집] 매뉴얼 조회 실패:', error.message);
          out.push(...((data || []) as BookRow[]).filter((r) => !isJunk(r) && r && r.id));
        }
        if (alive) setDetailRows(out);
      } catch (e) {
        console.warn('[에러집] 매뉴얼 조회 예외:', e);
        if (alive) setDetailRows([]);
      }
    })();
    return () => { alive = false; };
  }, [detailKey, S.screen]);

  // ── 현장 메모 (error_code_comments) ──
  useEffect(() => {
    if (S.screen !== 'detail' || !SRef.current.items.length) { setComments([]); setCmtState('loading'); return; }
    const its = SRef.current.items;
    let alive = true;
    setCmtState('loading'); setCmtErr(''); setComments([]); setEditId(null); setEditText('');
    (async () => {
      try {
        const makers = Array.from(new Set(its.map((i) => i.mk)));
        const allVars = Array.from(new Set(its.flatMap((i) => variants(normCode(i.code)))));
        const out: CodeComment[] = [];
        for (const m of makers) {
          const { data, error } = await supabase.from('error_code_comments')
            .select(COMMENT_COLS).eq('maker', m).in('code_norm', allVars)
            .order('created_at', { ascending: false }).limit(200);
          if (error) {
            if (isMissingCommentTable(error)) { if (alive) setCmtState('unavailable'); return; }
            console.warn('[에러집] 코멘트 조회 실패:', error.message);
            if (alive) setCmtState('error');
            return;
          }
          out.push(...((data || []) as CodeComment[]));
        }
        if (!alive) return;
        out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        setComments(out);
        setCmtState('ok');
      } catch (e) {
        if (!alive) return;
        if (isMissingCommentTable(e)) { setCmtState('unavailable'); return; }
        setCmtState('error');
      }
    })();
    return () => { alive = false; };
  }, [detailKey, S.screen]);

  const reloadComments = async () => {
    const its = SRef.current.items;
    if (!its.length) return;
    try {
      const makers = Array.from(new Set(its.map((i) => i.mk)));
      const allVars = Array.from(new Set(its.flatMap((i) => variants(normCode(i.code)))));
      const out: CodeComment[] = [];
      for (const m of makers) {
        const { data, error } = await supabase.from('error_code_comments')
          .select(COMMENT_COLS).eq('maker', m).in('code_norm', allVars)
          .order('created_at', { ascending: false }).limit(200);
        if (error) {
          if (isMissingCommentTable(error)) { setCmtState('unavailable'); return; }
          setCmtState('error');
          return;
        }
        out.push(...((data || []) as CodeComment[]));
      }
      out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      setComments(out);
      setCmtState('ok');
    } catch {
      setCmtState('error');
    }
  };
  const onCommentError = (error: unknown) => {
    if (isMissingCommentTable(error)) { setCmtState('unavailable'); return; }
    console.warn('[에러집] 코멘트 저장 실패:', (error as { message?: string })?.message);
    setCmtErr(CMT_SAVE_FAIL);
  };

  // ── 검색 실행 → 결과 화면으로 이동 ──
  const startSearch = async (rawQ: string, mkFilter: string, fromHome: boolean) => {
    const qStr = rawQ.trim();
    if (!qStr) { if (fromHome) inputRef.current?.focus(); return; }
    if (fromHome && SRef.current.screen === 'home') {
      const cur = { ...SRef.current, q: qStr };
      SRef.current = cur; setS(cur); syncUrl(cur, seqRef.current);
    }
    const mySeq = ++searchSeqRef.current;
    setSearchBusy(true);
    try {
      const res = await searchBook(qStr, mkFilter, catRef.current);
      if (mySeq !== searchSeqRef.current) return;
      const base: ViewState = { ...SRef.current, q: qStr, mk: mkFilter };
      if (res.kind === 'empty') {
        doNav({ ...base, screen: 'empty', emptyFiltered: res.filtered, pickCodes: [], pickGroups: [], items: [], back: 'home', results: [], resultsQ: '' });
      } else if (res.kind === 'pick') {
        doNav({ ...base, screen: 'pick', pickCodes: res.codes, pickGroups: res.groups, items: [], back: 'home', results: [], resultsQ: '', emptyFiltered: false });
      } else if (res.kind === 'detail') {
        addRecent(res.items[0]);
        doNav({ ...base, screen: 'detail', items: res.items, back: res.back, pickCodes: [], pickGroups: [], results: [], resultsQ: '', emptyFiltered: false });
      } else {
        doNav({ ...base, screen: 'results', results: res.rows, resultsQ: res.q, pickCodes: [], pickGroups: [], items: [], back: 'home', emptyFiltered: false });
      }
    } catch (e) {
      console.warn('[에러집] 검색 예외:', e);
      if (mySeq === searchSeqRef.current) {
        doNav({ ...SRef.current, q: qStr, mk: mkFilter, screen: 'empty', emptyFiltered: false, pickCodes: [], pickGroups: [], items: [], results: [], resultsQ: '' });
      }
    } finally {
      if (mySeq === searchSeqRef.current) setSearchBusy(false);
    }
  };

  // 딥링크 ?q=… → 첫 검색 1회
  useEffect(() => {
    if (!booted) return;
    const bs = bootSearchRef.current;
    if (!bs) return;
    bootSearchRef.current = null;
    setBootSearching(true);
    (async () => {
      await startSearch(bs.q, bs.mk, false);
      setBootSearching(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted]);

  // ── 화면 이동 헬퍼 ──
  const navBack = (fallback: ViewState) => {
    if (keypad || memoOpen) { requestNav(fallback); return; }
    if (seqRef.current > 0) { try { window.history.back(); return; } catch { /* fallthrough */ } }
    requestNav(fallback);
  };
  const homeState = (): ViewState => ({ ...SRef.current, screen: 'home', items: [], results: [], resultsQ: '', emptyFiltered: false });
  const detailBack = (): ViewState => {
    const s = SRef.current;
    if (s.back === 'pick') return { ...s, screen: 'pick', items: [] };
    if (s.back === 'results') return { ...s, screen: 'results', items: [] };
    return { ...s, screen: 'home', items: [], results: [], resultsQ: '' };
  };
  const selectPick = (g: PickGroup) => {
    const items: DetailItem[] = g.codes.map((c) => ({ mk: g.mk, model: g.model, code: c }));
    addRecent(items[0]);
    doNav({ ...SRef.current, screen: 'detail', items, back: 'pick', results: [], resultsQ: '' });
  };
  const openResultRow = (r: ListRow) => {
    const it: DetailItem = { mk: r.maker, model: r.model || '', code: r.code_norm };
    addRecent(it);
    doNav({ ...SRef.current, screen: 'detail', items: [it], back: 'results' });
  };
  const openRecent = (r: RecentItem) => {
    addRecent(r);
    doNav({ ...SRef.current, screen: 'detail', items: [{ ...r }], back: 'home', q: '', results: [], resultsQ: '', pickCodes: [], pickGroups: [] });
  };
  const resetFilterAndSearch = () => { void startSearch(SRef.current.q, '', false); };

  // ── 키패드 (0–9 · A–F · ⌫ · 지움 · 찾기) ──
  const kpPress = (k: string) => {
    if (k === 'del') { setKpBuf((b) => b.slice(0, -1)); return; }
    if (k === 'clear') { setKpBuf(''); return; }
    if (k === 'ok') {
      const v = kpBuf.trim();
      if (!v) return;
      pendingRef.current = () => { void startSearch(v, SRef.current.mk, true); };
      setKeypad(false);
      return;
    }
    if (!/^[0-9A-F]$/.test(k)) return;
    setKpBuf((b) => (b.length >= 10 ? b : b + k));
  };
  // 키패드 열림 중 물리 키보드 0–9 A–F · ⌫ · Enter
  useEffect(() => {
    if (!keypad) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.tagName === 'TEXTAREA') return;
      if (e.key === 'Escape') return;   // Sheet 가 닫음
      if (/^[0-9a-fA-F]$/.test(e.key)) { e.preventDefault(); kpPress(e.key.toUpperCase()); return; }
      if (e.key === 'Backspace') { e.preventDefault(); kpPress('del'); return; }
      if (e.key === 'Enter') { e.preventDefault(); kpPress('ok'); return; }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keypad, kpBuf]);

  // 키보드 '/' · ⌘K/Ctrl+K → 홈 검색창 포커스
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (SRef.current.screen === 'home') inputRef.current?.focus();
        return;
      }
      if (e.key === '/' && !typing && !keypad && !memoOpen && SRef.current.screen === 'home') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [keypad, memoOpen]);

  // ── 처리 메모 저장 (기존 error_code_comments insert API 그대로) ──
  const memoItem = S.items[memoIdx] || null;
  const memoRow = memoItem ? (detailRows || []).find((r) => variants(normCode(memoItem.code)).includes(normCode(r.code_norm)) && r.maker === memoItem.mk
    && ((r.model || '') === (memoItem.model || '') || sameModel(r.model, memoItem.model))) || null : null;
  const memoCodeNorm = memoRow?.code_norm || (memoItem ? normCode(memoItem.code) : '');
  const openMemo = (idx: number) => { setMemoIdx(idx); setMemoText(''); setMemoErr(''); setMemoErr(''); setMemoOpen(true); };
  const closeMemo = () => { if (memoBusy) return; setMemoOpen(false); setMemoErr(''); };

  const submitMemo = async () => {
    const body = memoText.trim();
    if (!body || memoBusy || !memoItem) return;
    if (body.length > 2000) { setMemoErr('코멘트는 2000자까지 쓸 수 있어요.'); return; }
    setMemoBusy(true); setMemoErr(''); setCmtErr('');
    try {
      const { error } = await supabase.from('error_code_comments').insert({ maker: memoItem.mk, code_norm: memoCodeNorm, body });
      if (error) {
        if (isMissingCommentTable(error)) { setCmtState('unavailable'); setMemoOpen(false); return; }
        console.warn('[에러집] 코멘트 저장 실패:', error.message);
        setMemoErr(CMT_SAVE_FAIL);
        return;
      }
      setMemoText('');
      setMemoOpen(false);
      await reloadComments();
      showToast('현장 메모에 추가했어요');
    } catch (e) {
      if (isMissingCommentTable(e)) { setCmtState('unavailable'); setMemoOpen(false); return; }
      setMemoErr(CMT_SAVE_FAIL);
    } finally {
      setMemoBusy(false);
    }
  };

  // 기존 코멘트 수정 · 삭제
  const startEdit = (c: CodeComment) => { setEditId(c.id); setEditText(c.body); setCmtErr(''); };
  const saveEdit = async (id: string) => {
    const body = editText.trim();
    if (!body || editBusy) return;
    if (body.length > 2000) { setCmtErr('코멘트는 2000자까지 쓸 수 있어요.'); return; }
    setEditBusy(true); setCmtErr('');
    try {
      const { error } = await supabase.from('error_code_comments').update({ body }).eq('id', id);
      if (error) { onCommentError(error); return; }
      setEditId(null); setEditText('');
      await reloadComments();
    } catch (e) {
      onCommentError(e);
    } finally {
      setEditBusy(false);
    }
  };
  const removeComment = async (id: string) => {
    if (delBusyId) return;
    if (!(await confirm({
      title: '코멘트를 삭제할까요?',
      body: '삭제한 코멘트는 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    setDelBusyId(id); setCmtErr('');
    try {
      const { error } = await supabase.from('error_code_comments').delete().eq('id', id);
      if (error) { onCommentError(error); return; }
      if (editId === id) { setEditId(null); setEditText(''); }
      await reloadComments();
    } catch (e) {
      onCommentError(e);
    } finally {
      setDelBusyId(null);
    }
  };

  // ── 파생값 ──
  const bookMakers = useMemo(() => PICK_MAKERS.filter((m) => !!cat?.[m]).sort((x, y) => {
    const pa = MAKER_PREF[x] ?? 99, pb = MAKER_PREF[y] ?? 99;
    return pa - pb || (cat?.[y]?.total || 0) - (cat?.[x]?.total || 0);
  }), [cat]);
  const bookTotal = useMemo(() => bookMakers.reduce((n, m) => n + (cat?.[m]?.total || 0), 0), [bookMakers, cat]);

  // ── 우리 기록: 동양→티케이, 모델명을 에러집 모델로 정규화 ──
  const recs = useMemo(() => {
    if (!records || !cat) return null;
    return records.map((r) => {
      const mk = mergeMaker(r.maker);
      const bm = cat[mk]?.models.find((m) => m.model && sameModel(m.model, r.model));
      return { ...r, maker: mk, model: bm ? bm.model : r.model };
    });
  }, [records, cat]);

  // 기존 analyze() 그대로 — 답안 카드별 현장 기록 핵심
  const analyses = useMemo(() => {
    const out: Record<string, ReturnType<typeof analyze> | null> = {};
    if (!recs) return out;
    S.items.forEach((it) => {
      const vs = variants(normCode(it.code));
      const same = (detailRows || []).filter((r) => vs.includes(normCode(r.code_norm)) && r.maker === it.mk);
      const row = same.find((r) => (r.model || '') === (it.model || '')) || same.find((r) => sameModel(r.model, it.model)) || same[0] || null;
      const md = row?.model || it.model || '';
      const codeVars = variants(normCode(row?.code_norm || it.code));
      // 현장 기록(fault_reports.error_codes)은 parseCodes 로 비교한다 — 기록 비교가 불가능한 코드(예: 현대 ELD KEYPAD 영문 약어 "BC OC FLT")는
      // 기록 전체가 다른 코드와 섞여 통계가 엉뚱하게 붙지 않도록 현장 기록 통계를 붙이지 않는다
      if (!parseCodes(codeVars).length) { out[`${it.mk}|${it.model}|${it.code}`] = null; return; }
      out[`${it.mk}|${it.model}|${it.code}`] = analyze(recs, { codes: codeVars, maker: it.mk, model: md });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recs, detailKey, detailRows]);

  const bookRowFor = (it: DetailItem): BookRow | null => {
    const vs = variants(normCode(it.code));
    const same = (detailRows || []).filter((r) => vs.includes(normCode(r.code_norm)) && r.maker === it.mk);
    return same.find((r) => (r.model || '') === (it.model || '')) || same.find((r) => sameModel(r.model, it.model)) || same[0] || null;
  };
  const commentsFor = (it: DetailItem): CodeComment[] => {
    const vs = variants(normCode(it.code));
    return comments.filter((c) => vs.includes(normCode(c.code_norm || '')));
  };

  // 원인 · 처리 목록 — 시안 규칙: 매뉴얼 cause 가 없으면(MC2-BE 등) action 불릿을 원인으로, 처리는 현장 기록의 처리
  const buildLists = (row: BookRow | null, stats: ReturnType<typeof analyze> | null, title: string) => {
    const manualCause = toBullets(row?.cause);
    const manualAction = toBullets(row?.action);
    let causeList: string[] = manualCause.length ? manualCause.slice() : manualAction.slice();
    let actionList: string[] = manualCause.length ? manualAction.slice() : [];
    const tk = cmpKey(title);
    const uniq = (arr: string[]) => arr.filter((x, i, a) => cmpKey(x) !== tk && a.findIndex((y) => cmpKey(y) === cmpKey(x)) === i);
    causeList = uniq(causeList);
    actionList = uniq(actionList);
    if (stats) {
      if (!causeList.length) causeList = stats.causes.map((c) => `${c.text} ${pct(c.count, stats.pool.length)}%`);
      stats.actions.forEach((x) => {
        const t = cleanAction(x.text);
        if (t && cmpKey(t) !== tk && !actionList.some((y) => cmpKey(y) === cmpKey(t))) actionList.push(t);
      });
    }
    return { causeList, actionList };
  };

  const onSubmitSearch = (e: FormEvent) => {
    e.preventDefault();
    if (searchBusy || bootSearching) return;
    void startSearch(SRef.current.q, SRef.current.mk, true);
  };
  const onQuick = (term: string) => { if (!searchBusy) void startSearch(term, SRef.current.mk, true); };
  const setMk = (m: string) => setS((s) => (s.screen === 'home' ? { ...s, mk: m } : s));

  const view: 'boot' | Screen = !booted ? 'boot' : screen;

  // ── 답안 카드 1장 ──
  const renderAnswer = (it: DetailItem, idx: number) => {
    const key = `${it.mk}|${it.model}|${it.code}`;
    const row = bookRowFor(it);
    const a = analyses[key] || null;
    const [koTitle, enTitle] = splitTitle(row?.title);
    const title = koTitle || firstPara(row?.cause) || '';
    const displayCode = row?.code || it.code;
    const badgeModel = row?.model || it.model || '';
    const pool = a ? a.pool.length : 0;
    const stats = a && pool > 0 ? a : null;
    const topCause = stats?.causes[0] || null;
    const topAction = stats?.actions[0] || null;
    const { causeList, actionList } = buildLists(row, stats, title);
    const rawNote = String(row?.note || '');
    const noteShort = noteShortOf(rawNote);
    const canRaw = !!rawNote && rawCmpKey(rawNote) !== cmpKey(noteShort);
    const rawIsOpen = !!rawOpen[key];
    const cms = commentsFor(it);
    const cmtLoading = cmtState === 'loading';
    const fallbackNote = row && it.model && row.model && row.model !== it.model && !sameModel(row.model, it.model);
    return (
      <div key={key} className="esb-item">
        <div className="esb-badges">
          <span className="esb-selbadge"><span className="esb-dotm" aria-hidden />{it.mk} · {badgeModel}</span>
          {row && faultNoOf(row) ? <span className="esb-fault">고장 코드 {faultNoOf(row)}</span> : null}
          {row && hexOf(row) ? <span className="esb-fault">16진수 {hexOf(row)}</span> : null}
          {row?.severity === '운행정지' ? <span className="esb-sev stop">운행정지</span>
            : row?.severity === '경고' ? <span className="esb-sev warn">경고</span> : null}
          {a ? (pool > 0 ? <span className="esb-pool">현장 {pool}건</span> : <span className="esb-pool none">현장 기록 없음</span>) : null}
        </div>
        <article className="esb-acard" aria-label={`${displayCode} 답안 카드`}>
          <div className="esb-acode">{displayCode}</div>
          {detailRows === null ? <p className="esb-dim">매뉴얼 불러오는 중...</p> : !row ? (
            <p className="esb-nores">에러집에 없는 코드예요. 표기(예: 0035 / 35)를 확인해 보세요.</p>
          ) : (
            <>
              <h1 className="esb-atitle">{title || '제목 없음'}</h1>
              {enTitle ? <div className="esb-aen">{enTitle}</div> : null}
              {topCause ? (
                <div className="esb-hit">
                  <div className="esb-hitlab">현장 기록 핵심</div>
                  <div className="esb-hittop">{topCause.text}<b>{pct(topCause.count, pool)}%</b></div>
                  {topAction ? <div className="esb-hitsub">→ {cleanAction(topAction.text)}</div> : null}
                </div>
              ) : null}
              {causeList.length > 0 ? (
                <div className="esb-asec">
                  <div className="esb-alab">원인</div>
                  <ul className="esb-alist">{causeList.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </div>
              ) : null}
              {actionList.length > 0 ? (
                <div className="esb-asec">
                  <div className="esb-alab">처리</div>
                  <ul className="esb-alist">{actionList.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </div>
              ) : null}
              {noteShort ? (
                <div className="esb-asec">
                  <div className="esb-alab">비고</div>
                  <div className="esb-note">
                    {noteShort}
                    {canRaw ? (
                      <button type="button" className="esb-rawbtn" aria-expanded={rawIsOpen}
                        onClick={() => setRawOpen((m) => ({ ...m, [key]: !m[key] }))}>
                        {rawIsOpen ? '접기' : '원문 전체'}
                      </button>
                    ) : null}
                  </div>
                  {rawIsOpen && canRaw ? <div className="esb-rawnote"><RawNote text={rawNote} /></div> : null}
                </div>
              ) : null}
            </>
          )}
          {cmtState !== 'unavailable' && (
            <>
              <div className="esb-adiv" />
              <div className="esb-memohd">현장 메모{cmtState === 'ok' ? <b>{cms.length}</b> : null}</div>
              {cmtLoading ? <p className="esb-cmsg">코멘트를 불러오는 중...</p>
                : cmtState === 'error' ? <p className="esb-cmsg">코멘트를 불러오지 못했어요.</p>
                : cms.length === 0 ? <p className="esb-none">아직 현장 메모가 없어요. 첫 메모를 남겨보세요.</p>
                : (
                  <ul className="esb-memolist">
                    {cms.map((c) => {
                      const mine = !!myUid && c.author_id === myUid;
                      const editable = mine || superAdmin;
                      const editing = editId === c.id;
                      return (
                        <li key={c.id} className="esb-memo">
                          <div className="esb-memo-hd">
                            <span className="esb-memo-date">{cmtMmdd(c.created_at)}</span>
                            {mine ? <span className="esb-memo-me">나</span> : null}
                            {editable && !editing ? (
                              <span className="esb-memo-acts">
                                <button type="button" className="esb-mact" onClick={() => startEdit(c)}>수정</button>
                                <button type="button" className="esb-mact danger" onClick={() => removeComment(c.id)} disabled={delBusyId === c.id}>삭제</button>
                              </span>
                            ) : null}
                          </div>
                          {editing ? (
                            <div className="esb-mform">
                              <textarea className="esb-minput" value={editText} maxLength={2000} rows={3} aria-label="메모 수정"
                                onChange={(e) => setEditText(e.target.value)} />
                              <div className="esb-mfoot">
                                <span className="esb-mchar">{editText.length}/2000</span>
                                <button type="button" className="esb-btn ghost" onClick={() => { setEditId(null); setEditText(''); setCmtErr(''); }} disabled={editBusy}>취소</button>
                                <button type="button" className="esb-btn" onClick={() => saveEdit(c.id)} disabled={editBusy || !editText.trim()}>{editBusy ? '저장 중...' : '저장'}</button>
                              </div>
                            </div>
                          ) : (
                            <p className="esb-memo-body">{c.body}</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              {cmtErr && !memoOpen ? <p className="esb-cerr">{cmtErr}</p> : null}
              <button type="button" className="esb-memobtn" onClick={() => openMemo(idx)}>{IcPencil(15)}메모 남기기</button>
            </>
          )}
          {fallbackNote ? <p className="esb-dim esb-fallback">{it.model} 자료가 없어 같은 제조사 다른 모델 기준이에요.</p> : null}
        </article>
      </div>
    );
  };

  // ── 1단계 홈 ──
  const homeView = (
    <div className="esb-view" data-view="home">
      <div className="esb-home">
        <div className="esb-hero">
          <h1>에러 코드,<br />그냥 검색하세요</h1>
          <p>회사·기종을 안 골라도 1007만 치면 답이 나와요</p>
          <form className="esb-sbox" role="search" onSubmit={onSubmitSearch}>
            <input ref={inputRef} className="esb-inp" type="search" autoComplete="off" spellCheck={false} enterKeyHint="search"
              aria-label="에러 코드·증상 검색" placeholder="에러 코드 · 증상 검색" value={q}
              onChange={(e) => setS((s) => ({ ...s, q: e.target.value }))}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape') { if (q) setS((s) => ({ ...s, q: '' })); else inputRef.current?.blur(); }
              }} />
            <button type="button" className="esb-padbtn" aria-haspopup="dialog" aria-label="숫자 키패드로 입력"
              onClick={() => { setKpBuf(''); setKeypad(true); }}>{IcKeypad(22)}</button>
            <button type="submit" className="esb-sbtn" aria-label="검색" aria-busy={searchBusy}>{IcMag(22)}</button>
          </form>
          {searchBusy && q.trim() ? <p className="esb-busy" role="status">‘{q.trim()}’ 찾는 중...</p> : null}
        </div>
        <div className="esb-pills" role="group" aria-label="제조사 필터">
          {['전체', ...bookMakers].map((m) => {
            const on = (mk || '전체') === m;
            return (
              <button key={m} type="button" className={`esb-pill${on ? ' on' : ''}`} aria-pressed={on}
                onClick={() => setMk(m === '전체' ? '' : m)}>{m}</button>
            );
          })}
        </div>
        <div className="esb-sec">최근 검색</div>
        <div className="esb-recent">
          {recent.length ? recent.map((r, i) => (
            <button key={`${r.mk}|${r.model}|${r.code}|${i}`} type="button" className="esb-rec" onClick={() => openRecent(r)}>
              <span className="esb-rec-ic">{IcClock(14)}</span>
              <span className="esb-rec-tx">{shortModel(r.model)} <b>{r.code}</b></span>
            </button>
          )) : <span className="esb-recnone">아직 검색한 코드가 없어요</span>}
        </div>
        <div className="esb-sec">자주 찾는 코드</div>
        <div className="esb-chips">
          {QUICK_CODES.map((c) => (
            <button key={c} type="button" className="esb-chip" onClick={() => onQuick(c)}>{c}</button>
          ))}
        </div>
        <div className="esb-sec">증상으로 찾기</div>
        <div className="esb-chips">
          {QUICK_SYMS.map((c) => (
            <button key={c} type="button" className="esb-chip gr" onClick={() => onQuick(c)}>{c}</button>
          ))}
        </div>
        <div className="esb-foot">
          {bookMakers.map((m) => `${m} ${(cat?.[m]?.total || 0).toLocaleString()}`).join(' · ')}<br />
          실제 에러 코드 {bookTotal.toLocaleString()}개
        </div>
      </div>
    </div>
  );

  // ── 2단계 기종 선택 (중복 코드) ──
  const pickView = (
    <div className="esb-view" data-view="pick">
      <div className="esb-top">
        <button type="button" className="esb-back" aria-label="뒤로" onClick={() => navBack(homeState())}>{IcBack(22)}</button>
        <div className="esb-topttl">기종 선택</div>
      </div>
      <div className="esb-pickwrap">
        <div className="esb-pickhero">
          <h1><span className="esb-hlcode">{S.pickCodes.join(' · ')}</span> 코드가 {S.pickGroups.length}개 기종에 있어요.</h1>
          <p>기종을 선택해 주세요</p>
        </div>
        <div className="esb-picklist">
          {S.pickGroups.map((g) => (
            <button key={`${g.mk}|${g.model}`} type="button" className="esb-pickrow" onClick={() => selectPick(g)}>
              <span className="esb-pickmain">
                <span className="esb-pickname"><i className="esb-mk">{g.mk}</i><span className="esb-pickdot">·</span><b>{g.model}</b></span>
                <span className="esb-pickprev">{g.preview}</span>
              </span>
              <span className="esb-pickchev">{IcChev(20)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  // ── 3단계 답안 카드 ──
  const backLabel = S.back === 'pick'
    ? (S.items.length === 1 ? `${S.items[0].code} 기종 다시 고르기` : '기종 다시 고르기')
    : S.back === 'results' ? '검색 결과로' : '다시 검색';
  const detailView = (
    <div className="esb-view" data-view="detail">
      <div className="esb-top">
        <button type="button" className="esb-backlbl" onClick={() => navBack(detailBack())}>
          {IcBack(22)}<span>{backLabel}</span>
        </button>
      </div>
      <div className="esb-dwrap">
        {S.items.map((it, idx) => renderAnswer(it, idx))}
      </div>
    </div>
  );

  // ── 증상·텍스트 검색 결과 목록 ──
  const resMakers = useMemo(() => {
    const out: string[] = [];
    S.results.forEach((r) => { if (!out.includes(r.maker)) out.push(r.maker); });
    return out;
  }, [S.results]);
  const resultsView = (
    <div className="esb-view" data-view="results">
      <div className="esb-top">
        <button type="button" className="esb-back" aria-label="뒤로" onClick={() => navBack(homeState())}>{IcBack(22)}</button>
        <div className="esb-topttl">‘{S.resultsQ}’ 검색 결과</div>
      </div>
      <div className="esb-resmeta">‘{S.resultsQ}’ 검색 결과 <b>{S.results.length}건</b>{resMakers.length ? ` · ${resMakers.join(' · ')}` : ''}</div>
      <div className="esb-reslist">
        <div className="esb-rescard">
          {S.results.slice(0, RESULT_SHOW).map((r) => (
            <button key={r.id} type="button" className="esb-resrow" onClick={() => openResultRow(r)}>
              <div className="esb-res-top">
                <span className="esb-res-code">{r.code || r.code_norm}</span>
                <span className="esb-res-mo">{r.maker} · {r.model || ''}</span>
              </div>
              <div className="esb-res-title">{listTitle(r)}</div>
            </button>
          ))}
        </div>
        {S.results.length > RESULT_SHOW ? (
          <p className="esb-resmore">코드 {S.results.length}개 중 상위 {RESULT_SHOW}개만 보여요 · 검색어를 좁혀 주세요.</p>
        ) : null}
      </div>
    </div>
  );

  // ── 빈 결과 ──
  const emptyView = (
    <div className="esb-view" data-view="empty">
      <div className="esb-top">
        <button type="button" className="esb-back" aria-label="뒤로" onClick={() => navBack(homeState())}>{IcBack(22)}</button>
        <div className="esb-topttl">검색</div>
      </div>
      <div className="esb-empty">
        <div className="esb-emptyicon">{IcMag(24)}</div>
        <h2>{S.emptyFiltered ? `‘${mk}’에는 ${S.q} 코드가 없어요.` : `‘${S.q}’에 맞는 코드가 없어요.`}</h2>
        <p>{S.emptyFiltered ? '제조사 필터를 ‘전체’로 바꾸면 다른 기종에서 찾을 수 있어요.' : '숫자 코드나 증상 단어로 다시 검색해 보세요.'}</p>
        {S.emptyFiltered
          ? <button type="button" className="esb-emptybtn" onClick={resetFilterAndSearch}>전체에서 다시 찾기</button>
          : <button type="button" className="esb-emptybtn" onClick={() => requestNav(homeState())}>다시 검색</button>}
      </div>
    </div>
  );

  let body: ReactNode;
  if (view === 'boot' || !cat || bootSearching) body = <p className="esb-loading">불러오는 중...</p>;
  else if (view === 'home') body = homeView;
  else if (view === 'pick') body = pickView;
  else if (view === 'detail') body = detailView;
  else if (view === 'results') body = resultsView;
  else body = emptyView;

  return (
    <div className="lf-err es-b">
      <PageHeader maxWidth={820} title="에러검색" />
      <div className="esb-wrap">{body}</div>

      <TabBar active="errorsearch" />

      {/* ── 숫자 코드 키패드 시트 (0–9 · A–F · ⌫ · 지움 · 찾기) ── */}
      {keypad && (
        <Sheet title="숫자 코드 입력" onClose={() => setKeypad(false)}>
          <div className="esb-kdisp" aria-live="polite">
            {kpBuf ? <span>{kpBuf}</span> : <span className="ph">숫자를 눌러주세요</span>}
          </div>
          <div className="esb-pad" role="group" aria-label="숫자 코드 키패드">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'].map((k) => (
              <button key={k} type="button" className="esb-key" onClick={() => kpPress(k)}>{k}</button>
            ))}
            <button type="button" className="esb-key fn" onClick={() => kpPress('clear')}>지움</button>
            <button type="button" className="esb-key" onClick={() => kpPress('0')}>0</button>
            <button type="button" className="esb-key fn" onClick={() => kpPress('del')} aria-label="한 글자 지우기">⌫</button>
            <button type="button" className="esb-key go" onClick={() => kpPress('ok')}>찾기</button>
          </div>
        </Sheet>
      )}

      {/* ── 메모 남기기 시트 (기존 error_code_comments insert 그대로) ── */}
      {memoOpen && (
        <Sheet title="메모 남기기"
          subtitle={memoItem ? `${memoItem.mk} · ${memoItem.model || ''} · ${memoItem.code}` : ''}
          onClose={closeMemo}>
          <textarea className="esb-mtext" aria-label="현장 메모 내용" placeholder="예) 1층 도어 접점 청소·조정 후 정상"
            value={memoText} maxLength={2000} rows={4}
            onChange={(e) => { setMemoText(e.target.value); if (memoErr) setMemoErr(''); }} />
          {memoErr ? <p className="esb-cerr">{memoErr}</p> : null}
          <button type="button" className="esb-savebtn" onClick={submitMemo} disabled={memoBusy || !memoText.trim()}>
            {memoBusy ? '저장 중...' : '저장'}
          </button>
          <p className="esb-mhint">전체 공유 · 익명으로 저장돼요.</p>
        </Sheet>
      )}

      {toast ? <div className="esb-toast" role="status">{toast}</div> : null}
    </div>
  );
}

export default function ErrorSearchPage() {
  return <ErrorSearchInner />;
}
