'use client';

/**
 * app/error-search/page.tsx — 에러검색 (에러집 + 현장 처리기록 한 화면)
 *  - 슬레이트 네이비 리뉴얼(.lf-err, app/globals.css) — 코드 입력 1칸 · 필터 3칩(시트) · 자주 나는 에러 · 먼저 확인 카드 · 코드 카드
 *  - 현장 기록 범위: [전체 회사] 앱을 쓰는 모든 회사 고장기록(다른 회사는 현장명·호기·담당자 가림) / [우리 회사]
 *    → supabase/fault_records_shared.sql 실행 필요 (없으면 자동으로 우리 회사만)
 *  - 에러코드를 여러 개 한 번에 입력 (스페이스·쉼표·엔터로 구분)
 *  - 코드마다: 매뉴얼(error_code_book) 뜻·원인·처리 + 우리 회사 고장처리 기록(원인 %, 처리, 재발 호기, 사례)
 *  - 판단 요약(먼저 확인): 코드별 한 줄 + 여러 코드가 함께 뜬 기록의 주 원인
 *  - 코드 없이: 이 제조사/모델에서 자주 나는 에러 TOP (눌러서 추가)
 *  - 한글을 치면 증상으로 에러집 검색 → 눌러서 코드 추가
 *  - 동양은 티케이에 포함 (칩에서 제외, 기록의 '동양'도 티케이로 집계)
 *  - 제조사·모델 칩은 error_code_book_catalog 뷰 기준 → 새 제조사 자료를 넣으면 자동으로 켜짐
 *  - 로직(파싱·판단·통계·기종별 매뉴얼·최근 검색 저장·URL 동기화)은 기존 그대로, 배치만 변경
 */

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { LF } from '@/lib/ui-tokens';
import { MAKERS, normalizeMaker } from '@/components/fault/MakerModelPicker';
import { analyze, fetchCodedFaults, normCode, parseCodes, shortDate, cleanAction, topTexts, sourceMix, type FaultRow, type FaultScope } from '@/components/fault/faultAnalysis';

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
const TOP_LIMIT = 8;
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
// 표기 차이 흡수: F3 ↔ F3H, 035 ↔ 35, E35 ↔ 35
const variants = (c: string) => Array.from(new Set([c, c + 'H', c.replace(/^0+(?=.)/, ''), c.replace(/^E-?/, '')])).filter(Boolean);
// 매뉴얼의 설명용 줄(예: "4n · 40번대 에러는...")은 검색 결과에서 제외
const isJunk = (r: BookRow) => /^\d+N$/.test(r.code_norm);
const paras = (s?: string | null) => (s || '').split('‖').map((p) => p.replace(/\s*\/\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
const splitTitle = (t?: string | null): [string, string] => {
  const p = (t || '').split(/\s\/\s/);
  return p.length > 1 ? [p.slice(1).join(' / ').replace(/^-\s*/, ''), p[0]] : [t || '', ''];
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
// 기록 묶음 출처 짧게: '우리 13 · 다른 회사 23곳 25'
const mixText = (rows: FaultRow[]) => {
  const s = sourceMix(rows);
  return s.others ? `우리 ${s.mine} · 다른 회사 ${s.companies}곳 ${s.others}` : `우리 ${s.mine}`;
};
const numKo = (n: number) => (n === 2 ? '두' : n === 3 ? '세' : n === 4 ? '네' : String(n));

type FirstAnswer = { text: string; action?: string; n: number; d: number; why: string; src: string; level: 1 | 2 | 3; code: string; combo: boolean };

function loadLS(): { maker?: string; model?: string; recent?: string[]; scope?: FaultScope } {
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
function AnswerCard({ basis, cause, meta, sub, copyText }: { basis: string; cause: string; meta: ReactNode; sub: string; copyText: string }) {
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
      <p className="asub">{sub}</p>
    </section>
  );
}

function ErrorSearchInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [companyId, setCompanyId] = useState('');
  const [records, setRecords] = useState<FaultRow[] | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [scope, setScope] = useState<FaultScope>(() => (params.get('scope') === 'mine' ? 'mine' : 'all'));
  const [sharedOk, setSharedOk] = useState(true); // 공유 함수 설치 여부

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

  // 로그인 · 기록 · 카탈로그
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }
      const { data: me } = await supabase.from('users').select('company_id').eq('id', session.user.id).single();
      if (!me?.company_id) { router.push('/'); return; }
      setCompanyId(me.company_id);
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
    if (!params.get('scope') && s.scope) setScope(s.scope);
    if (!params.get('maker') && s.maker) { setMaker(s.maker); setModel(s.model || ''); }
    else if (!params.get('maker')) setMaker('티케이');
  }, []);

  // 현장 기록 (범위 바뀌면 다시)
  useEffect(() => {
    if (!companyId) return;
    let alive = true; setRecords(null);
    fetchCodedFaults(companyId, scope).then((r) => {
      if (!alive) return;
      setRecords(r);
      if (scope === 'all') setSharedOk(r.some((x) => x.mine === false) || r.every((x) => x.company_key !== 'mine'));
    });
    saveLS({ scope });
    return () => { alive = false; };
  }, [companyId, scope]);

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
    if (scope === 'mine') q.set('scope', 'mine');
    window.history.replaceState(null, '', `/error-search${q.toString() ? `?${q}` : ''}`);
    if (maker) saveLS({ maker, model });
  }, [maker, model, codes.join(','), scope]);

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
  const pickMaker = (m: string) => { setMaker(m); setModel(''); };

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
    return { pool, level, causes: topTexts(pool, 'fault_cause', 3), actions: topTexts(pool, 'fault_action', 3), mix: sourceMix(pool) };
  }, [recs, codes.join('|'), maker, model]);

  // ── 먼저 확인할 곳 (우리 기록 기준) ──
  const first = useMemo<FirstAnswer | null>(() => {
    if (combo && combo.pool.length >= 2 && combo.causes[0])
      return { text: combo.causes[0].text, action: combo.actions[0]?.text, n: combo.causes[0].count, d: combo.pool.length, why: '함께 뜬 기록', src: mixText(combo.pool), level: combo.level, code: '', combo: true };
    let best: FirstAnswer | null = null;
    perCode.forEach(({ code, a }) => {
      const c = a?.causes[0]; if (!a || !c || a.pool.length < 2) return;
      if (!best || c.count / a.pool.length > best.n / best.d)
        best = { text: c.text, action: a.actions[0]?.text, n: c.count, d: a.pool.length, why: code, src: mixText(a.pool), level: a.level, code, combo: false };
    });
    return best;
  }, [combo, perCode]);

  // ── '먼저 확인' 카드 문구 · 복사 문구 ──
  const answer = useMemo(() => {
    if (!first) return null;
    const p = pct(first.n, first.d);
    const isCombo = first.combo;
    const basis = isCombo
      ? `함께 뜬 기록 ${first.d}건 · ${levelText(first.level)}`
      : `${codes.length > 1 ? `${first.code} · ` : ''}${levelText(first.level)} · ${first.d}건 기준`;
    const meta = (<>{first.d}건 중 {first.n}건 ({p}%){first.action && <> · 주로 <b>{cleanAction(first.action)}</b></>}</>);
    const sub = isCombo ? `${first.src} · ${numKo(codes.length)} 코드가 한 기록에 함께 뜬 경우` : first.src;
    let copyText: string;
    if (isCombo) {
      copyText = `[${codes.join(' + ')}] 함께 뜬 기록 ${first.d}건 — 먼저 확인: ${first.text} (${p}%)${first.action ? ` / 주로 ${cleanAction(first.action)}` : ''}`;
    } else {
      const fm = perCode.find((x) => x.code === first.code)?.m0;
      const title = fm ? splitTitle(fm.title)[0] : '';
      copyText = `[${first.code}] ${title ? `${title} ` : ''}(${levelText(first.level)}) — 원인: ${first.text} (${p}%)${first.action ? ` / 처리: ${cleanAction(first.action)}` : ''} · ${first.d}건 중 ${first.n}건`;
    }
    return { basis, cause: first.text, meta, sub, copyText };
  }, [first, codes.join('|'), perCode]);

  // ── 코드 없을 때: 자주 나는 에러 ──
  const topCodes = useMemo(() => {
    if (!recs || codes.length) return [];
    const inScope = recs.filter((r) => (!maker || r.maker === maker) && (!model || r.model === model));
    const cnt: Record<string, { code: string; count: number; cause: Record<string, number> }> = {};
    inScope.forEach((r) => (r.error_codes || []).forEach((c) => {
      const k = normCode(c); if (!k) return;
      cnt[k] ||= { code: k, count: 0, cause: {} }; cnt[k].count++;
      const cs = (r.fault_cause || '').trim(); if (cs) cnt[k].cause[cs] = (cnt[k].cause[cs] || 0) + 1;
    }));
    return Object.values(cnt).sort((a, b) => b.count - a.count).slice(0, 12)
      .map((x) => ({ ...x, topCause: Object.entries(x.cause).sort((a, b) => b[1] - a[1])[0]?.[0] || '' }));
  }, [recs, maker, model, codes.length]);

  // 자주 나는 에러 줄의 에러집 제목 (기록 원인 문구와 다를 때 함께 보여 주려고)
  const topKey = topCodes.map((c) => c.code).join(',');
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

  const recMix = useMemo(() => recs ? sourceMix(recs) : null, [recs]);
  const hasBook = (m: string) => !!cat?.[m];
  const makerOrder = useMemo(() => [...PICK_MAKERS].sort((a, b) => Number(hasBook(b)) - Number(hasBook(a))), [cat]);

  const eyebrow = `${maker || '제조사'}${model ? ` ${model}` : ''} · ${scope === 'all' ? '전체 회사' : '우리 회사'} 기록 ${recs ? recs.length.toLocaleString() : '…'}건`;

  return (
    <div className="lf-err" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      <PageHeader maxWidth={920} title="에러검색" eyebrow={eyebrow} />
      <main className="wrap">
        {/* 검색: 코드 입력 1칸 + 필터 3칩 */}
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
          <div className="pills">
            <button type="button" className="pill" aria-haspopup="dialog" onClick={() => setSheet('filter')}><span className="v ko">{maker || '제조사'}</span><span className="car">▼</span></button>
            <button type="button" className="pill" aria-haspopup="dialog" onClick={() => setSheet('filter')}><span className="v">{model || '모델 전체'}</span><span className="car">▼</span></button>
            <button type="button" className="pill" aria-haspopup="dialog" onClick={() => setSheet('filter')}><span className="v ko">{scope === 'all' ? '전체 회사' : '우리 회사'}</span><span className="car">▼</span></button>
          </div>
          {!recs ? <p className="meta">기록을 불러오는 중...</p>
            : scope === 'all' && !sharedOk ? <p className="meta warn">전체 회사 기록을 못 불러와 우리 회사 기록만 보여줘요 (관리자: fault_records_shared.sql 실행)</p>
            : scope === 'all' && recMix ? <p className="meta">기록 {recs.length.toLocaleString()}건 · 우리 {recMix.mine.toLocaleString()} + 다른 회사 {recMix.companies}곳 {recMix.others.toLocaleString()}</p>
            : <p className="meta">기록 {recs.length.toLocaleString()}건 · 우리 회사만</p>}
          {!codes.length && !text && recent.length > 0 && (
            <div className="recent">
              <span className="rl-t">최근</span>
              {recent.map((r) => (
                <button key={r} type="button" className="rchip" onClick={() => { setCodes(r.split(',')); setText(''); }}>{r.replace(/,/g, ' + ')}</button>
              ))}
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
              : topCodes.length === 0 ? <p className="msg">에러코드가 입력된 기록이 아직 없어요.</p>
              : (
                <>
                  <div className="toplist">
                    {topCodes.map((c, i) => {
                      const b = topBook[c.code] || variants(c.code).map((v) => topBook[v]).find(Boolean);
                      const title = (b ? splitTitle(b.title)[0] : '') || c.topCause || '원인 미기재';
                      const why = c.topCause && c.topCause !== title ? c.topCause : '';
                      return (
                        <button key={c.code} type="button" className={`trow${i >= TOP_LIMIT && !allTop ? ' extra' : ''}`} onClick={() => addCodes(c.code)}>
                          <span className="code">{c.code}</span>
                          <span className="ttl">{title}</span>
                          {why && <span className="why">{why}</span>}
                          <span className="cnt">{c.count}건</span>
                        </button>
                      );
                    })}
                  </div>
                  {topCodes.length > TOP_LIMIT && (
                    <button type="button" className="morebtn" aria-expanded={allTop} onClick={() => setAllTop((v) => !v)}>
                      <span>{allTop ? '접기' : `나머지 ${topCodes.length - TOP_LIMIT}개 더 보기`}</span>
                      <span className="car" aria-hidden>▼</span>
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
                    <div className="prow-combo">함께 뜬 기록 {combo.pool.length}건 · {levelText(combo.level)} · {mixText(combo.pool)}</div>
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
                  scope={scope} model={model} bookLoading={book === null} hasBookMaker={!!cat?.[maker]} levelText={levelText} />
              ))}
            </div>
          </>
        )}
      </main>
      <TabBar active="errorsearch" />
      {sheet === 'filter' && (
        <Sheet title="검색 조건" onClose={() => setSheet(null)}>
          <div className="pgroup">
            <div className="pgl">기록 범위</div>
            <div className="schips">
              <button type="button" className={`schip${scope === 'all' ? ' on' : ''}`} onClick={() => setScope('all')}>전체 회사 기록</button>
              <button type="button" className={`schip${scope === 'mine' ? ' on' : ''}`} onClick={() => setScope('mine')}>우리 회사만</button>
            </div>
          </div>
          <div className="pgroup">
            <div className="pgl">제조사 {cat && <span>에러집 {Object.keys(cat).length}개사</span>}</div>
            <div className="schips">
              {makerOrder.map((m) => (
                <button key={m} type="button" className={`schip${maker === m ? ' on' : ''}`} onClick={() => pickMaker(m)}>
                  {m}{cat && <span className="cnt">{hasBook(m) ? cat[m].total.toLocaleString() : '기록만'}</span>}
                </button>
              ))}
            </div>
          </div>
          {cat?.[maker] && (
            <div className="pgroup">
              <div className="pgl">모델 <span>모르면 전체</span></div>
              <div className="schips">
                <button type="button" className={`schip${!model ? ' on' : ''}`} onClick={() => setModel('')}>전체<span className="cnt">{cat[maker].total}</span></button>
                {cat[maker].models.map((x) => (
                  <button key={x.model || '공통'} type="button" className={`schip${model === x.model ? ' on' : ''}`} onClick={() => setModel(x.model)}>
                    {x.model ? <span className="mono">{x.model}</span> : '전체'}<span className="cnt">{x.cnt}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="pnote">
            {!recs ? '기록을 불러오는 중...'
              : scope === 'all' && !sharedOk ? <span className="warn">전체 회사 기록을 못 불러와 우리 회사 기록만 보여줘요. (관리자: fault_records_shared.sql 실행)</span>
              : scope === 'all' && recMix ? <>에러코드 기록 {recs.length.toLocaleString()}건 · 우리 {recMix.mine.toLocaleString()}건 + 다른 회사 {recMix.companies}곳 {recMix.others.toLocaleString()}건.<br />다른 회사 기록은 현장명·호기·담당자가 가려져요.</>
              : <>우리 회사 에러코드 기록 {recs.length.toLocaleString()}건.</>}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function CodeCard({ code, manual, pick0, fallback, a, scope, model, bookLoading, hasBookMaker, levelText }: {
  code: string; manual: BookRow[]; pick0: number; fallback: boolean; a: ReturnType<typeof analyze> | null;
  scope: FaultScope; model: string; bookLoading: boolean; hasBookMaker: boolean; levelText: (lv: number) => string;
}) {
  const [pick, setPick] = useState(pick0);
  const [allCases, setAllCases] = useState(false);
  const [mSheet, setMSheet] = useState(false);
  // 매뉴얼 목록이 새로 오면(모델 필터 변경 등) 기본 기종으로 되돌림
  useEffect(() => { setPick(pick0); }, [manual, pick0]);
  const idx = manual.length ? Math.min(pick, manual.length - 1) : 0;
  const m = manual[idx];
  const [ko, en] = splitTitle(m?.title);
  const cause = paras(m?.cause), action = paras(m?.action);
  // 우리 회사 사례를 먼저 (담당자에게 물어볼 수 있음), 그 다음 다른 회사 — 각각 최신순
  const sorted = useMemo(() => a ? [...a.pool].sort((x, y) => Number(y.mine !== false) - Number(x.mine !== false) || (y.created_at > x.created_at ? 1 : -1)) : [], [a]);
  const cases = allCases ? sorted : sorted.slice(0, 3);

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
            {bookLoading ? <p className="txt">불러오는 중...</p>
              : !hasBookMaker ? <p className="txt">이 제조사 에러집은 아직 등록 전이에요.</p>
              : !m ? <p className="txt">에러집에 없는 코드예요. 표기(예: 0035 / 35)를 확인해 보세요.</p>
              : (
                <>
                  {fallback && <p className="fb">{model} 자료가 없어 같은 제조사 다른 모델 기준이에요.</p>}
                  {cause.map((t, i) => <p key={'c' + i} className="txt"><b>원인</b>{t}</p>)}
                  {action.map((t, i) => <p key={'a' + i} className="txt"><b>처리</b>{t}</p>)}
                  {!cause.length && !action.length && <p className="txt">원인·처리 내용이 없는 코드예요.</p>}
                  {m.note && <div className="note">비고 · {m.note}</div>}
                </>
              )}
          </div>

          {/* 현장 처리기록 */}
          <div className="sect mrec">
            <div className="sect-t">
              {scope === 'all' ? '현장 처리기록' : '우리 회사 처리기록'}
              {a && a.pool.length > 0 && (
                <span className="sub">{levelText(a.level)} {a.pool.length}건 · {mixText(a.pool)}{a.level === 3 ? ' · 같은 제조사 기록이 부족해 넓혔어요' : ''}</span>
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
                          <div className="brow"><span className="tx" title={c.text}>{c.text}</span><span className="pc">{pct(c.count, a.pool.length)}% · {c.count}</span></div>
                          <div className="bar"><i style={{ width: `${pct(c.count, a.pool.length)}%` }} /></div>
                        </div>
                      ))}
                    </div>
                    <div className="st">
                      <h5>주로 한 처리</h5>
                      {a.actions.slice(0, 3).map((x, i) => (
                        <div key={i}>
                          <div className="brow"><span className="tx" title={x.text}>{x.text}</span><span className="pc">{pct(x.count, a.pool.length)}% · {x.count}</span></div>
                          <div className="bar act"><i style={{ width: `${pct(x.count, a.pool.length)}%` }} /></div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {a.repeatUnits.length > 0 && (
                    <div className="repeat">
                      <b>재발 호기</b> · 같은 호기 2회 이상
                      <div className="rl">
                        {a.repeatUnits.slice(0, 3).map((u, i) => (
                          u.mine
                            ? <span key={i}><span className="nm">{u.site} {u.hogi}</span> {u.count}회</span>
                            : <span key={i}>다른 회사 {u.count}회</span>
                        ))}
                        {a.repeatUnits.length > 3 && <span>외 {a.repeatUnits.length - 3}대</span>}
                      </div>
                    </div>
                  )}

                  <details className="cases">
                    <summary><span>최근 사례 {a.pool.length}건 보기</span><span className="car" aria-hidden>▼</span></summary>
                    {cases.map((r) => (
                      <div key={r.id} className="case">
                        <div className="cm">
                          <span>{shortDate(r.created_at)}</span><span>·</span>
                          <span className={`tagm${r.mine === false ? ' other' : ''}`}>{r.mine === false ? '다른 회사' : '우리 회사'}</span>
                          <span className="mm">{[r.maker, r.model].filter(Boolean).join(' ')}</span>
                        </div>
                        <p className="cl"><b>원인</b>{r.fault_cause}</p>
                        <p className="cl"><b>처리</b>{cleanAction(r.fault_action)}</p>
                        {(r.error_codes || []).length > 1 && <p className="ccodes">함께 뜬 에러 {(r.error_codes || []).join(', ')}</p>}
                      </div>
                    ))}
                    {a.pool.length > 3 && (
                      <button type="button" className="casemore" onClick={() => setAllCases((v) => !v)}>
                        {allCases ? '접기' : `사례 ${a.pool.length - 3}건 더 보기`}
                      </button>
                    )}
                  </details>
                </>
              )}
          </div>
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
