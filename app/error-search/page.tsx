'use client';

/**
 * app/error-search/page.tsx — 에러검색 (에러집 + 과거 처리기록 비율 한 화면 · 2차 개편)
 *  - 슬레이트 네이비 리뉴얼(.lf-err, app/globals.css) — 코드 입력 1칸 · 통합 필터 알약(시트) · 자주 나는 에러 · 먼저 확인 카드 · 코드 카드
 *  - 14단계 리디자인(2026-12-29, 시안 work/ui-audit/error-search-redesign) — 검색 조건 시트(에러집 보유 4개사 카드 · 기종 배지 · 기록만 접기),
 *    최근 검색 1줄 가로 스크롤 + 지우기, 자주 나는 에러 1열 리스트, 원인/처리 라벨 배지·중립 비고 박스·5px 비율 막대
 *  - 과거 고장기록은 항상 전 회사 공유(fetchCodedFaults(_, 'all'))로 불러와 % 비율만 보여줌
 *    (원문 사례·재발 호기·회사 구분·건수는 화면에 표시하지 않음 → faultAnalysis.ts 의 반환 필드는 그대로 유지)
 *  - 에러코드를 여러 개 한 번에 입력 (스페이스·쉼표·엔터로 구분)
 *  - 코드마다: 매뉴얼(error_code_book) 뜻·원인·처리 + 현장 처리 비율(원인 %, 처리 %) + 전체 공유 익명 코멘트(error_code_comments)
 *  - 코멘트 테이블이 아직 없으면(42P01/PGRST205/schema cache) 코멘트 섹션만 조용히 숨김 — 나머지 화면은 그대로 동작
 *  - 판단 요약(먼저 확인): 코드별 한 줄 + 여러 코드가 함께 뜬 기록의 주 원인
 *  - 코드 없이: 이 제조사/모델에서 자주 나는 에러 TOP (눌러서 추가)
 *  - 한글을 치면 증상으로 에러집 검색 → 눌러서 코드 추가
 *  - 동양은 티케이에 포함 (칩에서 제외, 기록의 '동양'도 티케이로 집계)
 *  - 제조사·모델 칩은 error_code_book_catalog 뷰 기준 → 새 제조사 자료를 넣으면 자동으로 켜짐
 *  - 로직(파싱·판단·통계·기종별 매뉴얼·최근 검색 저장·URL 동기화)은 기존 그대로, 표시만 퍼센티지 전용
 */

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { LF } from '@/lib/ui-tokens';
import { MAKERS, normalizeMaker } from '@/components/fault/MakerModelPicker';
import { analyze, fetchCodedFaults, normCode, parseCodes, cleanAction, topTexts, type FaultRow } from '@/components/fault/faultAnalysis';
import { useBackClose } from '@/lib/useBackClose';

interface BookRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause: string | null; action: string | null;
  severity: string | null; note: string | null; source: string | null; source_file: string | null; verified: boolean;
}
type Catalog = Record<string, { total: number; models: { model: string; cnt: number }[] }>;

// 다른 제조사에 포함된 제조사 (칩에서 빼고 기록도 합쳐서 집계)
const MAKER_MERGE: Record<string, string> = { '동양': '티케이' };
const PICK_MAKERS = MAKERS.filter((m) => !MAKER_MERGE[m]);
const mergeMaker = (m?: string | null) => { const n = normalizeMaker(m); return MAKER_MERGE[n] || n; };

const LS_KEY = 'lf.errsearch.v2';
const TOP_LIMIT = 4;   // 1열 리스트 — 4개 보이고 '나머지 N개 더 보기'
// 에러집 보유 제조사 카드 순서 (시안: 티케이 · 현대 · 오티스 · 삼일엘텍)
const MAKER_PREF: Record<string, number> = { '티케이': 0, '현대': 1, '오티스': 2, '삼일엘텍': 3 };
// 기종 표기 → [짧은 이름, 배지, 넓은 칸 여부]  (예: 'WBVF (Ver 0.2)' → WBVF [Ver 0.2], 'DS4 (DI180~420)' → DS4 [180~420])
const modelParts = (model: string): { name: string; badge: string; wide: boolean } => {
  const m = model || '';
  if (/^SICON-/i.test(m)) return { name: 'SICON', badge: '2001~3000KCi', wide: true };
  const p = /^(.+?)\s*\((.+)\)$/.exec(m);
  if (p) {
    const name = p[1].trim();
    const badge = p[2].trim().replace(/^DI\s*/i, '');
    return { name, badge, wide: m.length >= 16 || name.length >= 14 };
  }
  return { name: m, badge: '', wide: m.length >= 16 };
};
const modelKey = (m?: string | null) => (m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameModel = (a?: string | null, b?: string | null) => { const x = modelKey(a), y = modelKey(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
// 코드 입력으로 볼지: '에러/코드/번/발생' 같은 말을 빼고 남은 게 숫자·영문·구분자뿐이면 코드
//   '71,72' '71 72' '71.72' '에러 1653.1657' '에러코드 71번 72번' → 코드 / '문닫힘 불량' → 증상 검색
const CODE_WORDS = /(에러코드|에러|에럼|오류|코드|번|발생|뜨고|뜨며|뜸|및|와|과|랑|하고)/g;
const isCodeLike = (s: string) => {
  const rest = s.replace(CODE_WORDS, ' ');
  return !/[\uAC00-\uD7A3]/.test(rest) && parseCodes(s).length > 0;
};
const splitCodes = (s: string) => parseCodes(s);
// 표기 차이 흡수: F3 ↔ F3H, 035 ↔ 35, 1 ↔ 001(SICON 3자리 선행 0), E35 ↔ 35
const variants = (c: string) => {
  const v = new Set<string>([c, c + 'H', c.replace(/^0+(?=.)/, ''), c.replace(/^E-?(?=\d)/, '')]);
  if (/^\d{1,2}$/.test(c)) v.add(c.padStart(3, '0'));   // SICON 001↔1, 010↔10 양방향
  return Array.from(v).filter(Boolean);
};
// 매뉴얼의 설명용 줄(예: "4n · 40번대 에러는...")은 검색 결과에서 제외
const isJunk = (r: BookRow) => /^\d+N$/.test(r.code_norm);
const paras = (s?: string | null) => (s || '').split('‖').map((p) => p.replace(/\s*\/\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
const splitTitle = (t?: string | null): [string, string] => {
  const p = (t || '').split(/\s\/\s/);
  return p.length > 1 ? [p.slice(1).join(' / ').replace(/^-\s*/, ''), p[0]] : [t || '', ''];
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
const numKo = (n: number) => (n === 2 ? '두' : n === 3 ? '세' : n === 4 ? '네' : String(n));

// ── 에러코드 공유 코멘트 (전체 회사 공유 · 익명 표시) ──
type CodeComment = { id: string; body: string; author_id: string; created_at: string; updated_at?: string | null };
type CmtState = 'loading' | 'ok' | 'unavailable' | 'error';
const COMMENT_COLS = 'id, body, author_id, created_at, updated_at';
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

type FirstAnswer = { text: string; action?: string; n: number; d: number; why: string; level: 1 | 2 | 3; code: string; combo: boolean };

function loadLS(): { maker?: string; model?: string; recent?: string[] } {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
}
function saveLS(p: object) { try { localStorage.setItem(LS_KEY, JSON.stringify({ ...loadLS(), ...p })); } catch {} }

function Sev({ r }: { r?: BookRow | null }) {
  if (r?.severity === '운행정지') return <span className="sev stop">운행정지</span>;
  if (r?.severity === '경고') return <span className="sev warn">경고</span>;
  return null;
}

/** 바텀시트/모달 — role="dialog", Esc·배경·닫기 버튼으로 닫힘 */
function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // 모바일 뒤로가기: 열려 있는 시트만 닫는다(검색 조건 시트 · 기종별 매뉴얼 시트 공통)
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
        {subtitle ? <p className="pnote" style={{ marginTop: 2 }}>{subtitle}</p> : null}
        {children}
      </div>
    </div>
  );
}

/** '먼저 확인' 네이비 요약 카드 + 복사 버튼 */
function AnswerCard({ basis, cause, meta, sub, copyText }: { basis: string; cause: string; meta: ReactNode; sub?: string; copyText: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(copyText); ok = true; } catch { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = copyText; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { /* 복사 실패해도 버튼 표시는 진행 */ }
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1200);
  };
  return (
    <section className="answer" aria-label="먼저 확인">
      <div className="top">
        <span className="atag">먼저 확인</span>
        <span className="abasis">{basis}</span>
        <button type="button" className="acopy" onClick={copy} aria-label="먼저 확인 내용 복사">{copied ? '복사됨' : '복사'}</button>
      </div>
      <p className="acause">{cause}</p>
      <p className="ameta">{meta}</p>
      {sub ? <p className="asub">{sub}</p> : null}
    </section>
  );
}

function ErrorSearchInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [companyId, setCompanyId] = useState('');
  const [myUid, setMyUid] = useState('');
  const [superAdmin, setSuperAdmin] = useState(false);
  const [records, setRecords] = useState<FaultRow[] | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);

  const [maker, setMaker] = useState(mergeMaker(params.get('maker')) || '');
  const [model, setModel] = useState(params.get('model') || '');
  const [codes, setCodes] = useState<string[]>(() => splitCodes(params.get('code') || ''));
  const [text, setText] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const [book, setBook] = useState<BookRow[] | null>(null);
  const [symptom, setSymptom] = useState<BookRow[] | null>(null);
  const [topBook, setTopBook] = useState<Record<string, BookRow>>({});
  const [allTop, setAllTop] = useState(false);
  const [sheet, setSheet] = useState<'filter' | null>(null);
  const [recOpen, setRecOpen] = useState(false);   // 시트 '기타 · 현장 기록 전용' 펼침

  // 로그인 · 기록 · 카탈로그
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
      (data || []).forEach((r: any) => {
        const mk = MAKER_MERGE[r.maker] || r.maker;
        const m = (c[mk] ||= { total: 0, models: [] });
        m.total += r.cnt; m.models.push({ model: r.model || '', cnt: r.cnt });
      });
      Object.values(c).forEach((m) => m.models.sort((a, b) => b.cnt - a.cnt));
      setCat(c);
    })();
    const s = loadLS();
    setRecent(s.recent || []);
    if (!params.get('maker') && s.maker) { setMaker(s.maker); setModel(s.model || ''); }
    else if (!params.get('maker')) setMaker('티케이');
  }, []);

  // 과거 고장 기록 — 항상 전 회사 공유 기준으로 불러와 비율 계산
  useEffect(() => {
    if (!companyId) return;
    let alive = true; setRecords(null);
    fetchCodedFaults(companyId, 'all').then((r) => { if (alive) setRecords(r); });
    return () => { alive = false; };
  }, [companyId]);

  // 현장 모델명(TAC50K 등)이 넘어오면 에러집 모델로 맞춤
  useEffect(() => {
    if (!cat || !model) return;
    const list = cat[maker]?.models || [];
    if (list.some((m) => m.model === model)) return;
    setModel(list.find((m) => m.model && sameModel(m.model, model))?.model || '');
  }, [cat, maker]);

  // 우리 기록: 동양→티케이, 모델명을 에러집 모델로 정규화
  const recs = useMemo(() => {
    if (!records || !cat) return null;
    return records.map((r) => {
      const mk = mergeMaker(r.maker);
      const bm = cat[mk]?.models.find((m) => m.model && sameModel(m.model, r.model));
      return { ...r, maker: mk, model: bm ? bm.model : r.model };
    });
  }, [records, cat]);

  // 주소 유지 (FaultInsight 의 "에러검색에서 자세히" 링크와 호환)
  useEffect(() => {
    const q = new URLSearchParams();
    if (maker) q.set('maker', maker);
    if (model) q.set('model', model);
    if (codes.length) q.set('code', codes.join(','));
    window.history.replaceState(null, '', `/error-search${q.toString() ? `?${q}` : ''}`);
    if (maker) saveLS({ maker, model });
  }, [maker, model, codes.join(',')]);

  // 최근 검색 저장
  useEffect(() => {
    if (!codes.length) return;
    const key = codes.join(',');
    const next = [key, ...recent.filter((x) => x !== key)].slice(0, 6);
    setRecent(next); saveLS({ recent: next });
  }, [codes.join(',')]);

  // 매뉴얼 조회 (코드들)
  useEffect(() => {
    if (!codes.length || !maker) { setBook([]); return; }
    let alive = true; setBook(null);
    (async () => {
      const { data, error } = await supabase.from('error_code_book').select('*')
        .eq('maker', maker).in('code_norm', codes.flatMap(variants)).limit(300);
      if (!alive) return;
      if (error) console.warn('[에러집] 조회 실패:', error.message);
      setBook(((data || []) as BookRow[]).filter((r) => !isJunk(r)));
    })();
    return () => { alive = false; };
  }, [codes.join('|'), maker]);

  // 증상(한글)으로 매뉴얼 검색
  const word = text.trim();
  const symptomMode = word.length >= 2 && !isCodeLike(word);
  useEffect(() => {
    if (!symptomMode) { setSymptom(null); return; }
    let alive = true;
    const t = setTimeout(async () => {
      const w = word.replace(/[(),*%\\]/g, ' ').trim();
      let qb = supabase.from('error_code_book').select('*').eq('maker', maker)
        .or(['title', 'cause', 'action', 'note'].map((c) => `${c}.ilike.*${w}*`).join(','));
      if (model) qb = qb.eq('model', model);
      const { data } = await qb.limit(40);
      if (alive) setSymptom(((data || []) as BookRow[]).filter((r) => !isJunk(r)));
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [word, symptomMode, maker, model]);

  const addCodes = (s: string) => {
    const add = splitCodes(s); if (!add.length) return;
    setCodes((p) => Array.from(new Set([...p, ...add]))); setText('');
  };
  const removeCode = (c: string) => setCodes((p) => p.filter((x) => x !== c));
  const pickMaker = (m: string) => { setMaker(m); setModel(''); if (!cat?.[m]) setRecOpen(true); };
  const clearRecent = () => { setRecent([]); saveLS({ recent: [] }); };
  const openSheet = () => { if (maker && cat && !cat[maker]) setRecOpen(true); setSheet('filter'); };

  const levelText = (lv: number) => lv === 1 ? `${maker} ${model}` : lv === 2 ? `${maker} 전체 모델` : '전체 제조사';

  // ── 코드별 분석 ──
  const perCode = useMemo(() => codes.map((c) => {
    const vs = variants(c);
    const hit = (book || []).filter((r) => vs.includes(r.code_norm));
    const exact = model ? hit.filter((r) => (r.model || '') === model) : hit;
    const fallback = !!model && !exact.length && hit.length > 0;
    // 기종 시트에는 같은 코드의 모든 기종 매뉴얼을 둔다. 모델을 골랐으면 그 기종이 기본 선택
    const manual = hit;
    let pick0 = 0;
    if (model && exact.length) {
      const i = hit.findIndex((r) => (r.model || '') === model);
      if (i >= 0) pick0 = i;
    }
    const a = recs ? analyze(recs, { codes: vs, maker, model }) : null;
    return { code: c, manual, pick0, m0: manual[pick0], fallback, a };
  }), [codes.join('|'), book, recs, maker, model]);

  // ── 함께 뜬 기록 (2개 이상 코드가 한 건에) ──
  const combo = useMemo(() => {
    if (!recs || codes.length < 2) return null;
    const sets = codes.map((c) => new Set(variants(c)));
    const both = (pool: FaultRow[]) => pool.filter((r) => {
      const rc = (r.error_codes || []).map(normCode);
      return sets.filter((s) => rc.some((x) => s.has(x))).length >= 2;
    });
    let level: 1 | 2 | 3 = model ? 1 : 2;
    let pool = both(recs.filter((r) => r.maker === maker && (!model || r.model === model)));
    if (pool.length < 2 && model) { pool = both(recs.filter((r) => r.maker === maker)); level = 2; }
    if (pool.length < 2) { pool = both(recs); level = 3; }
    return { pool, level, causes: topTexts(pool, 'fault_cause', 3), actions: topTexts(pool, 'fault_action', 3) };
  }, [recs, codes.join('|'), maker, model]);

  // ── 먼저 확인할 곳 (과거 처리기록 비율 기준 · 건수/회사 표시 없음) ──
  const first = useMemo<FirstAnswer | null>(() => {
    if (combo && combo.pool.length >= 2 && combo.causes[0])
      return { text: combo.causes[0].text, action: combo.actions[0]?.text, n: combo.causes[0].count, d: combo.pool.length, why: '함께 뜬 기록', level: combo.level, code: '', combo: true };
    let best: FirstAnswer | null = null;
    perCode.forEach(({ code, a }) => {
      const c = a?.causes[0]; if (!a || !c || a.pool.length < 2) return;
      if (!best || c.count / a.pool.length > best.n / best.d)
        best = { text: c.text, action: a.actions[0]?.text, n: c.count, d: a.pool.length, why: code, level: a.level, code, combo: false };
    });
    return best;
  }, [combo, perCode]);

  // ── '먼저 확인' 카드 문구 · 복사 문구 (퍼센티지 전용) ──
  const answer = useMemo(() => {
    if (!first) return null;
    const p = pct(first.n, first.d);
    const isCombo = first.combo;
    const basis = isCombo
      ? `함께 뜬 기록 · ${levelText(first.level)}`
      : `${codes.length > 1 ? `${first.code} · ` : ''}${levelText(first.level)}`;
    const meta = (<>원인 {p}%{first.action && <> · 주로 <b>{cleanAction(first.action)}</b></>}</>);
    const sub = isCombo ? `${numKo(codes.length)} 코드가 한 기록에 함께 뜬 경우` : undefined;
    let copyText: string;
    if (isCombo) {
      copyText = `[${codes.join(' + ')}] 함께 뜬 기록 — 먼저 확인: ${first.text} (${p}%)${first.action ? ` / 주로 ${cleanAction(first.action)}` : ''}`;
    } else {
      const fm = perCode.find((x) => x.code === first.code)?.m0;
      const title = fm ? splitTitle(fm.title)[0] : '';
      copyText = `[${first.code}] ${title ? `${title} ` : ''}(${levelText(first.level)}) — 원인: ${first.text} (${p}%)${first.action ? ` / 처리: ${cleanAction(first.action)}` : ''}`;
    }
    return { basis, cause: first.text, meta, sub, copyText };
  }, [first, codes.join('|'), perCode]);

  // ── 코드 없을 때: 자주 나는 에러 (기록 대비 % 표시) ──
  const topCodes = useMemo(() => {
    if (!recs || codes.length) return { list: [], total: 0 };
    const inScope = recs.filter((r) => (!maker || r.maker === maker) && (!model || r.model === model));
    const cnt: Record<string, { code: string; count: number; cause: Record<string, number> }> = {};
    inScope.forEach((r) => (r.error_codes || []).forEach((c) => {
      const k = normCode(c); if (!k) return;
      cnt[k] ||= { code: k, count: 0, cause: {} }; cnt[k].count++;
      const cs = (r.fault_cause || '').trim(); if (cs) cnt[k].cause[cs] = (cnt[k].cause[cs] || 0) + 1;
    }));
    const list = Object.values(cnt).sort((a, b) => b.count - a.count).slice(0, 12)
      .map((x) => ({ ...x, topCause: Object.entries(x.cause).sort((a, b) => b[1] - a[1])[0]?.[0] || '' }));
    return { list, total: inScope.length };
  }, [recs, maker, model, codes.length]);

  // 자주 나는 에러 줄의 에러집 제목 (기록 원인 문구와 다를 때 함께 보여 주려고)
  const topKey = topCodes.list.map((c) => c.code).join(',');
  useEffect(() => {
    if (codes.length || !topKey || !maker) return;
    let alive = true;
    (async () => {
      const { data, error } = await supabase.from('error_code_book').select('*')
        .eq('maker', maker).in('code_norm', topKey.split(',').flatMap(variants)).limit(300);
      if (!alive) return;
      if (error) console.warn('[에러집] 자주 나는 에러 제목 조회 실패:', error.message);
      const map: Record<string, BookRow> = {};
      ((data || []) as BookRow[]).filter((r) => !isJunk(r)).forEach((r) => {
        const cur = map[r.code_norm];
        if (!cur || (!!model && r.model === model && cur.model !== model)) map[r.code_norm] = r;
      });
      setTopBook(map);
    })();
    return () => { alive = false; };
  }, [topKey, maker, model, codes.length]);

  const hasBook = (m: string) => !!cat?.[m];
  // 에러집 보유 제조사 (시안 순서: 티케이 · 현대 · 오티스 · 삼일엘텍 · 그 밖에 자료가 생긴 제조사는 건수순)
  const bookMakers = useMemo(() => PICK_MAKERS.filter((m) => hasBook(m)).sort((a, b) => {
    const pa = MAKER_PREF[a] ?? 99, pb = MAKER_PREF[b] ?? 99;
    return pa - pb || (cat?.[b]?.total || 0) - (cat?.[a]?.total || 0);
  }), [cat]);
  // 현장 기록 전용 (에러집 없음 — 시트에서 기본 접힘)
  const recordMakers = useMemo(() => PICK_MAKERS.filter((m) => !hasBook(m)), [cat]);

  const eyebrow = `${maker || '제조사'}${model ? ` ${model}` : ''}`;

  return (
    <div className="lf-err" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      <PageHeader maxWidth={920} title="에러검색" eyebrow={eyebrow} />
      <main className="wrap">
        {/* 검색: 코드 입력 1칸 + 필터 2칩 */}
        <section className="search">
          <div className="codebox" onClick={() => inputRef.current?.focus()}>
            <span className="ic">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></svg>
            </span>
            {codes.map((c) => (
              <span key={c} className="cchip">
                {c}
                <button type="button" className="x" aria-label={`${c} 빼기`} onClick={(e) => { e.stopPropagation(); removeCode(c); }}>×</button>
              </span>
            ))}
            <input ref={inputRef} value={text} enterKeyHint="search" autoComplete="off" spellCheck={false} aria-label="에러코드 또는 증상"
              onChange={(e) => {
                const v = e.target.value;
                if (/[,\s]$/.test(v) && isCodeLike(v)) addCodes(v); else setText(v);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isCodeLike(text)) { e.preventDefault(); addCodes(text); }
                if (e.key === 'Backspace' && !text && codes.length) setCodes((p) => p.slice(0, -1));
              }}
              onBlur={() => { if (isCodeLike(text)) addCodes(text); }}
              placeholder={codes.length ? '코드 추가' : '에러코드 · 증상 (예: 1007 1620)'} />
            {(codes.length > 0 || text) && (
              <button type="button" className="clr" aria-label="전체 지우기" onClick={(e) => { e.stopPropagation(); setCodes([]); setText(''); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            )}
          </div>
          <button type="button" className="filterpill" aria-haspopup="dialog" aria-label="제조사·기종 선택" onClick={openSheet}>
            <span className="fp-ic"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg></span>
            <span className="fp-val">
              <span className="fp-maker">{maker || '제조사'}</span>
              <span className="fp-dot" aria-hidden>·</span>
              {model ? <span className="fp-model" title={model}>{model}</span> : <span className="fp-model ko">모델 전체</span>}
            </span>
            <span className="fp-act">변경 <span className="car" aria-hidden>▾</span></span>
          </button>
          {!recs ? <p className="meta">과거 처리기록 불러오는 중...</p> : null}
          {!codes.length && !text && recent.length > 0 && (
            <div className="recent">
              <span className="rl-t">최근</span>
              <div className="recent-scroll">
                {recent.map((r) => {
                  const label = r.replace(/,/g, ' + ');
                  return (
                    <button key={r} type="button" className="rchip" title={label} onClick={() => { setCodes(r.split(',')); setText(''); }}>
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              <button type="button" className="rclear" onClick={clearRecent}>지우기</button>
            </div>
          )}
        </section>

        {/* 증상 검색 결과 */}
        {symptomMode && (
          <section className="card">
            <div className="listhead">
              <h2>‘{word}’ 증상이 있는 에러{symptom !== null && <span className="n">{symptom.length}</span>}</h2>
              <span className="sub">눌러서 코드 추가</span>
            </div>
            {symptom === null ? <p className="msg">찾는 중...</p>
              : !cat?.[maker] ? <p className="msg">{maker} 에러집은 아직 등록 전이에요.</p>
              : symptom.length === 0 ? <p className="msg">일치하는 에러가 없어요.</p>
              : symptom.map((r) => (
                <button key={r.id} type="button" className="srow" onClick={() => addCodes(r.code_norm)}>
                  <span className="code">{r.code}</span>
                  <span className="ttl">{splitTitle(r.title)[0]}</span>
                  <span className="r">{!model && r.model && <span className="mbadge">{r.model}</span>}<Sev r={r} /></span>
                </button>
              ))}
          </section>
        )}

        {/* 코드 없음 → 자주 나는 에러 */}
        {!codes.length && !symptomMode && (
          <section className="card">
            <div className="listhead">
              <h2>{maker}{model ? ` ${model}` : ''} 자주 나는 에러</h2>
              <span className="sub">누르면 바로 검색</span>
            </div>
            {!recs ? <p className="msg">기록을 불러오는 중...</p>
              : topCodes.list.length === 0 ? <p className="msg">에러코드가 입력된 기록이 아직 없어요.</p>
              : (
                <>
                  <div className="toplist">
                    {topCodes.list.map((c, i) => {
                      const b = topBook[c.code] || variants(c.code).map((v) => topBook[v]).find(Boolean);
                      const title = (b ? splitTitle(b.title)[0] : '') || c.topCause || '원인 미기재';
                      const why = c.topCause && c.topCause !== title ? c.topCause : '';
                      const rate = pct(c.count, topCodes.total);
                      return (
                        <button key={c.code} type="button" className={`trow${i >= TOP_LIMIT && !allTop ? ' extra' : ''}`} onClick={() => addCodes(c.code)}>
                          <span className="code-badge">{c.code}</span>
                          <span className="tmain">
                            <span className="ttl">{title}</span>
                            {why ? <span className="why">주 원인 · {why}</span> : null}
                          </span>
                          <span className="trate">
                            <span className="pct">{rate}%</span>
                            <span className="meter" aria-hidden><i style={{ width: `${rate}%` }} /></span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {topCodes.list.length > TOP_LIMIT && (
                    <button type="button" className="morebtn" aria-expanded={allTop} onClick={() => setAllTop((v) => !v)}>
                      <span>{allTop ? '접기' : `나머지 ${topCodes.list.length - TOP_LIMIT}개 더 보기`}</span>
                      <span className="car" aria-hidden>▾</span>
                    </button>
                  )}
                </>
              )}
          </section>
        )}

        {/* ── 결과: 먼저 확인 · 함께 뜬 기록 요약 · 코드별 카드 ── */}
        {codes.length > 0 && (
          <>
            {codes.length > 1 ? (
              <div className="sumcard">
                {answer && <AnswerCard {...answer} />}
                <div className="prows">
                  {combo && combo.pool.length === 0 && <div className="prow-combo">이 코드들이 한 번에 뜬 기록은 아직 없어요.</div>}
                  {combo && combo.pool.length > 0 && !first?.combo && (
                    <div className="prow-combo">함께 뜬 기록 · {levelText(combo.level)}</div>
                  )}
                  {perCode.map(({ code, m0, a }) => {
                    const ko = m0 ? splitTitle(m0.title)[0] : '';
                    const c0 = a?.causes[0];
                    return (
                      <a key={code} href={`#code-${code}`} className="prow">
                        <b className="pcode">{code}</b>
                        <span className="pt">
                          <em>{book === null ? '…' : m0 ? ko : '에러집에 없음'}</em>
                          <i>{!a ? '기록을 불러오는 중' : c0 ? <>1위 원인 · {c0.text} <b>{pct(c0.count, a.pool.length)}%</b></> : '처리 기록 없음'}</i>
                        </span>
                        <span className="chev" aria-hidden>›</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            ) : answer ? <AnswerCard {...answer} /> : null}

            <div className={`ccards${codes.length > 1 ? ' two' : ''}`}>
              {perCode.map((p) => (
                <CodeCard key={p.code} code={p.code} manual={p.manual} pick0={p.pick0} fallback={p.fallback} a={p.a}
                  maker={maker} model={model} bookLoading={book === null} hasBookMaker={!!cat?.[maker]} levelText={levelText}
                  myUid={myUid} superAdmin={superAdmin} />
              ))}
            </div>
          </>
        )}
      </main>
      <TabBar active="errorsearch" />
      {sheet === 'filter' && (
        <Sheet title="검색 조건" onClose={() => setSheet(null)}>
          {!cat ? <p className="msg">에러집 목록을 불러오는 중...</p> : (
            <>
              <div className="pgroup pgroup-maker">
                <div className="pgl">에러집 보유<span className="pbadge">{bookMakers.length}개사</span></div>
                <div className="mgrid">
                  {bookMakers.map((m) => (
                    <button key={m} type="button" className={`mcard${maker === m ? ' on' : ''}`} aria-pressed={maker === m} onClick={() => pickMaker(m)}>
                      <span className="mc-name">{m}</span>
                      <span className="mc-cnt">{cat[m].total.toLocaleString()}</span>
                      <span className="mc-sub">기종 {cat[m].models.length}개</span>
                    </button>
                  ))}
                </div>
              </div>
              {cat[maker] ? (
                <div className="pgroup pgroup-model">
                  <div className="pgl">기종
                    <button type="button" className={`mdall${!model ? ' on' : ''}`} aria-pressed={!model} onClick={() => setModel('')}>전체 <span className="n">{cat[maker].total.toLocaleString()}</span></button>
                  </div>
                  <div className="mdgrid">
                    {cat[maker].models.map((x) => {
                      const mp = modelParts(x.model || '');
                      const label = x.model || '공통';
                      return (
                        <button key={label} type="button" className={`mdchip${mp.wide ? ' wide' : ''}${model === x.model ? ' on' : ''}`} aria-pressed={model === x.model} title={label} onClick={() => setModel(x.model)}>
                          <span className="md-name">{mp.name || label}</span>
                          {mp.badge ? <span className="md-badge">{mp.badge}</span> : null}
                          <span className="md-cnt">{x.cnt.toLocaleString()}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="pgroup pgroup-model">
                  <div className="pgl">기종</div>
                  <p className="recnote">{maker || '이 제조사'}은(는) 에러집이 없어 기종을 고를 수 없어요. 과거 현장 기록만 검색돼요.</p>
                </div>
              )}
              <div className="recbox">
                <button type="button" className="rectoggle" aria-expanded={recOpen} onClick={() => setRecOpen((v) => !v)}>
                  <b>기타 · 현장 기록 전용</b><span className="rsub">{recordMakers.length}개사</span>
                  <span className="ract">{recOpen ? '접기' : '기록만 보기'} <span className="car" aria-hidden>▾</span></span>
                </button>
                <div className="recchips" hidden={!recOpen}>
                  {recordMakers.map((m) => (
                    <button key={m} type="button" className={`rchip2${maker === m ? ' on' : ''}`} aria-pressed={maker === m} onClick={() => pickMaker(m)}>{m}</button>
                  ))}
                </div>
                {maker && !hasBook(maker) && <p className="recnote">{maker}은(는) 현장 기록 전용 제조사예요. 에러집 매뉴얼 없이 과거 기록만 검색돼요.</p>}
              </div>
              <div className="pnote">
                에러코드별 매뉴얼과 과거 처리기록의 원인·처리 비율을 보여줘요.
              </div>
            </>
          )}
        </Sheet>
      )}
    </div>
  );
}

function CodeCard({ code, manual, pick0, fallback, a, maker, model, bookLoading, hasBookMaker, levelText, myUid, superAdmin }: {
  code: string; manual: BookRow[]; pick0: number; fallback: boolean; a: ReturnType<typeof analyze> | null;
  maker: string; model: string; bookLoading: boolean; hasBookMaker: boolean; levelText: (lv: number) => string;
  myUid: string; superAdmin: boolean;
}) {
  const [pick, setPick] = useState(pick0);
  const [mSheet, setMSheet] = useState(false);
  // 매뉴얼 목록이 새로 오면(모델 필터 변경 등) 기본 기종으로 되돌림
  useEffect(() => { setPick(pick0); }, [manual, pick0]);
  const idx = manual.length ? Math.min(pick, manual.length - 1) : 0;
  const m = manual[idx];
  const [ko, en] = splitTitle(m?.title);
  const cause = paras(m?.cause), action = paras(m?.action);

  // ── 전체 공유 익명 코멘트 ──
  const [comments, setComments] = useState<CodeComment[]>([]);
  const [cmtState, setCmtState] = useState<CmtState>('loading');
  const [cmtText, setCmtText] = useState('');
  const [cmtBusy, setCmtBusy] = useState(false);
  const [cmtErr, setCmtErr] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [delBusyId, setDelBusyId] = useState<string | null>(null);

  // 쓰기 키: 매뉴얼에 같은 코드가 있으면 그 code_norm 우선(표기 변형 035/35 통일), 없으면 normCode
  const writeCodeNorm = m?.code_norm || manual[0]?.code_norm || normCode(code);

  useEffect(() => {
    if (!maker) { setCmtState('loading'); return; }
    let alive = true;
    setCmtState('loading'); setCmtErr('');
    setComments([]); setEditId(null); setEditText('');
    (async () => {
      try {
        const { data, error } = await supabase.from('error_code_comments')
          .select(COMMENT_COLS)
          .eq('maker', maker)
          .in('code_norm', variants(code))
          .order('created_at', { ascending: false })
          .limit(200);
        if (!alive) return;
        if (error) {
          if (isMissingCommentTable(error)) { setCmtState('unavailable'); return; }
          console.warn('[에러집] 코멘트 조회 실패:', error.message);
          setCmtState('error'); return;
        }
        setComments((data || []) as CodeComment[]);
        setCmtState('ok');
      } catch (e) {
        if (!alive) return;
        if (isMissingCommentTable(e)) { setCmtState('unavailable'); return; }
        setCmtState('error');
      }
    })();
    return () => { alive = false; };
  }, [code, maker]);

  const reloadComments = async () => {
    try {
      const { data, error } = await supabase.from('error_code_comments')
        .select(COMMENT_COLS)
        .eq('maker', maker)
        .in('code_norm', variants(code))
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) {
        if (isMissingCommentTable(error)) { setCmtState('unavailable'); return; }
        setCmtState('error');
        return;
      }
      setComments((data || []) as CodeComment[]);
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

  const submitComment = async () => {
    const body = cmtText.trim();
    if (!body || cmtBusy) return;
    if (body.length > 2000) { setCmtErr('코멘트는 2000자까지 쓸 수 있어요.'); return; }
    setCmtBusy(true); setCmtErr('');
    try {
      const { error } = await supabase.from('error_code_comments').insert({ maker, code_norm: writeCodeNorm, body });
      if (error) { onCommentError(error); return; }
      setCmtText('');
      await reloadComments();
    } catch (e) {
      onCommentError(e);
    } finally {
      setCmtBusy(false);
    }
  };

  const startEdit = (c: CodeComment) => {
    setEditId(c.id); setEditText(c.body); setCmtErr('');
  };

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
    if (typeof window !== 'undefined' && !window.confirm('이 코멘트를 삭제할까요?')) return;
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

  return (
    <>
      <section className="card ccard" id={`code-${code}`}>
        {/* 머리: 코드 · 상태 · 기종 시트 */}
        <div className="chead">
          <div className="crow1">
            <span className="bigcode">{m?.code || code}</span>
            <Sev r={m} />
            {manual.length > 1 && (
              <button type="button" className="msel" aria-haspopup="dialog" aria-label={`${code} 기종별 매뉴얼 고르기`} onClick={() => setMSheet(true)}>
                기종 <b>{m?.model || '공통'}</b><span className="cnt">· {manual.length}종</span><span className="car" aria-hidden>▼</span>
              </button>
            )}
          </div>
          {bookLoading ? <h2 className="ctitle">불러오는 중...</h2>
            : m ? (<><h2 className="ctitle">{ko}</h2>{en && <p className="cen">{en}</p>}</>) : null}
        </div>

        <div className="cbody">
          {/* 매뉴얼 */}
          <div className="sect manual">
            <div className="sect-t">매뉴얼<span className="sub">{m?.model || '공통'} · 제조사 매뉴얼</span></div>
            {bookLoading ? <p className="miss">불러오는 중...</p>
              : !hasBookMaker ? <p className="miss">이 제조사 에러집은 아직 등록 전이에요.</p>
              : !m ? <p className="miss">에러집에 없는 코드예요. 표기(예: 0035 / 35)를 확인해 보세요.</p>
              : (
                <>
                  {fallback && <p className="fb">{model} 자료가 없어 같은 제조사 다른 모델 기준이에요.</p>}
                  {cause.length > 0 && (
                    <div className="mblock">
                      <span className="mlabel">원인</span>
                      {cause.map((t, i) => <p key={'c' + i}>{t}</p>)}
                    </div>
                  )}
                  {action.length > 0 && (
                    <div className="mblock">
                      <span className="mlabel">처리</span>
                      {action.map((t, i) => <p key={'a' + i}>{t}</p>)}
                    </div>
                  )}
                  {!cause.length && !action.length && <p className="miss">원인·처리 내용이 없는 코드예요.</p>}
                  {m.note && <div className="note">비고 · {m.note}</div>}
                </>
              )}
          </div>

          {/* 현장 처리 비율 — 퍼센티지만 */}
          <div className="sect mrec">
            <div className="sect-t">
              현장 처리 비율
              {a && a.pool.length > 0 && (
                <span className="sub">{levelText(a.level)} 기준{a.level === 3 ? ' · 같은 제조사 기록이 부족해 넓혔어요' : ''}</span>
              )}
            </div>
            {!a ? <p className="msg">기록을 불러오는 중...</p>
              : a.pool.length === 0 ? <p className="msg">이 코드로 처리한 기록이 아직 없어요.</p>
              : (
                <>
                  <div className="stats">
                    <div className="st">
                      <h5>자주 나온 원인</h5>
                      {a.causes.slice(0, 3).map((c, i) => (
                        <div key={i}>
                          <div className="brow"><span className="tx" title={c.text}>{c.text}</span><span className="pc">{pct(c.count, a.pool.length)}%</span></div>
                          <div className="bar"><i style={{ width: `${pct(c.count, a.pool.length)}%` }} /></div>
                        </div>
                      ))}
                    </div>
                    <div className="st">
                      <h5>주로 한 처리</h5>
                      {a.actions.slice(0, 3).map((x, i) => (
                        <div key={i}>
                          <div className="brow"><span className="tx" title={x.text}>{x.text}</span><span className="pc">{pct(x.count, a.pool.length)}%</span></div>
                          <div className="bar act"><i style={{ width: `${pct(x.count, a.pool.length)}%` }} /></div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {a.pool.length < 3 && <p className="lowpool">표본이 적어 비율은 참고용이에요.</p>}
                </>
              )}
          </div>

          {/* 코멘트 — 전체 공유 · 익명. 테이블 미생성(unavailable)이면 조용히 숨김 */}
          {cmtState !== 'unavailable' && (
            <div className="sect cmt">
              <div className="sect-t">
                코멘트
                {cmtState === 'ok' && comments.length > 0 && <span className="ccount">{comments.length}</span>}
                <span className="sub">전체 공유 · 익명</span>
              </div>
              {cmtState === 'loading' ? <p className="cmsg">코멘트를 불러오는 중...</p>
                : cmtState === 'error' ? <p className="cmsg">코멘트를 불러오지 못했어요.</p>
                : (
                  <>
                    {comments.length === 0 ? (
                      <p className="cmsg">아직 코멘트가 없어요. 이 코드에 대한 메모를 남겨 보세요.</p>
                    ) : (
                      <ul className="clist">
                        {comments.map((c) => {
                          const mine = !!myUid && c.author_id === myUid;
                          const editable = mine || superAdmin;
                          const editing = editId === c.id;
                          return (
                            <li key={c.id} className="citem">
                              <div className="cmeta">
                                <b>{mine ? '익명 (나)' : '익명'}</b>
                                <span aria-hidden>·</span>
                                <span>{cmtMmdd(c.created_at)}</span>
                                {editable && !editing && (
                                  <span className="cacts">
                                    <button type="button" className="cact" onClick={() => startEdit(c)}>수정</button>
                                    <button type="button" className="cact danger" onClick={() => removeComment(c.id)} disabled={delBusyId === c.id}>삭제</button>
                                  </span>
                                )}
                              </div>
                              {editing ? (
                                <div className="cform">
                                  <textarea className="cinput" value={editText} maxLength={2000} rows={3} aria-label="코멘트 수정"
                                    onChange={(e) => setEditText(e.target.value)} />
                                  <div className="cfoot">
                                    <span className="cchar">{editText.length}/2000</span>
                                    <button type="button" className="cbtn ghost" onClick={() => { setEditId(null); setEditText(''); setCmtErr(''); }} disabled={editBusy}>취소</button>
                                    <button type="button" className="cbtn" onClick={() => saveEdit(c.id)} disabled={editBusy || !editText.trim()}>{editBusy ? '저장 중...' : '저장'}</button>
                                  </div>
                                </div>
                              ) : (
                                <p className="ctext">{c.body}</p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <div className="cform">
                      <textarea className="cinput" value={cmtText} maxLength={2000} rows={3} aria-label="코멘트 입력"
                        placeholder="이 에러코드에 대한 메모를 남겨 보세요. (익명으로 표시돼요)"
                        onChange={(e) => { setCmtText(e.target.value); if (cmtErr) setCmtErr(''); }} />
                      <div className="cfoot">
                        <span className="cchar">{cmtText.length}/2000</span>
                        <button type="button" className="cbtn" onClick={submitComment} disabled={cmtBusy || !cmtText.trim()}>{cmtBusy ? '등록 중...' : '등록'}</button>
                      </div>
                      {cmtErr && <p className="cerr">{cmtErr}</p>}
                    </div>
                  </>
                )}
            </div>
          )}
        </div>
      </section>

      {/* 기종별 매뉴얼 시트 */}
      {mSheet && manual.length > 1 && (
        <Sheet title="기종별 매뉴얼" subtitle="같은 코드라도 기종마다 원인·처리가 달라요. 기종을 고르면 그 기종 매뉴얼을 보여 줘요." onClose={() => setMSheet(false)}>
          <div className="pgroup">
            <div className="schips" style={{ marginTop: 10 }}>
              {manual.map((x, i) => (
                <button key={x.id} type="button" className={`schip${i === idx ? ' on' : ''}`} onClick={() => { setPick(i); setMSheet(false); }}>
                  <span className="mono">{x.model || '공통'}</span>
                </button>
              ))}
            </div>
          </div>
        </Sheet>
      )}
    </>
  );
}

export default function ErrorSearchPage() {
  return <Suspense fallback={null}><ErrorSearchInner /></Suspense>;
}
