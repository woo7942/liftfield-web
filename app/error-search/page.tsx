'use client';

/**
 * app/error-search/page.tsx — 에러검색 v3 (4단 드릴다운 · 시안 2 '볼드 타일형')
 *  - 기준 시안: work/ui-audit/error-search-v3-drilldown (시안 2 · 볼드 타일형)
 *  - 보스 확정 UX: 회사 선택 → 기종 선택 → 자주 뜨는 에러 2~3개(또는 다중 검색) → 코드 상세
 *    · 첫 화면·기종 화면에 에러 나열 0줄 · 전 해상도 단일 컬럼(최대 820px) 화면 분할 0 · 체크박스 0
 *    · 시안의 샘플 수치(%·건수·익명 메모)는 쓰지 않고 100% 실DB/기존 로직 데이터만 표시
 *  - 1단계 홈: 심플 제목 + 통합 빠른 검색(키패드) + 2×2 대형 볼드 회사 타일(티케이·현대·오티스·삼일엘텍)
 *             + '기록만 있는 제조사' 접힘 1줄(펼치면 6개사 칩 → 과거 현장 기록 코드 검색)
 *  - 2단계 기종: 브레드크럼 ← 회사 선택 › 티케이 · 2열 기종 타일(높이 106px 내외)
 *  - 3단계 기종 에러 검색: 큰 검색창 + 키패드 + 다중 검색(공백/쉼표) · 검색어 없으면 '자주 뜨는 에러' 최대 3개
 *             (현장 기록 많은 순 · 기록 0건 기종은 안내 + 대표 코드 2개) + 맨 아래 '전체 코드 N개 목록 보기'(25행씩 + 더 보기)
 *  - 4단계 코드 상세: 큰 코드·한/영 제목·기종 배지·같은 코드 다른 기종 칩·먼저 확인·원인·처리·비고·
 *             현장 처리 비율·현장 메모 + 하단 고정 '✓ 처리 메모 남기기'(기존 error_code_comments insert 그대로)
 *  - 키패드: 기존 62px 터치 타깃 0–9 · A–F · ⌫ · 지움 · 찾기 그대로
 *  - 브라우저 뒤로가기: 화면 이동은 history 스냅샷(pushState)으로 쌓아 직전 검색어/상태 유지 · URL 은 replaceState 로 동기화
 *  - DB·스키마·API·faultAnalysis 변경 0건 — 기존 테이블 조회와 기존 insert/update/delete 만 사용
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { MAKERS, normalizeMaker } from '@/components/fault/MakerModelPicker';
import { analyze, fetchCodedFaults, normCode, parseCodes, cleanAction, topTexts, type FaultRow } from '@/components/fault/faultAnalysis';
import { useBackClose } from '@/lib/useBackClose';

interface BookRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause: string | null; action: string | null;
  severity: string | null; note: string | null; source: string | null; source_file: string | null; verified: boolean;
}
/** 목록·검색용 가벼운 행 (본문 action/note 없이 목록·검색에 필요한 컬럼만) */
interface ListRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause?: string | null; severity: string | null;
}
type Catalog = Record<string, { total: number; models: { model: string; cnt: number }[] }>;
type RowStat = { pool: number; pct: number; cause: string };
type ViewState = { maker: string; model: string; query: string; code: string; all: boolean; q1: string };
type NavSnap = { s: ViewState; seq: number };
type SearchOut = { out: { row: ListRow; sc: number; toks: string[] }[]; miss: string[] };

// 다른 제조사에 포함된 제조사 (칩에서 빼고 기록도 합쳐서 집계)
const MAKER_MERGE: Record<string, string> = { '동양': '티케이' };
const PICK_MAKERS = MAKERS.filter((m) => !MAKER_MERGE[m]);
const mergeMaker = (m?: string | null) => { const n = normalizeMaker(m); return MAKER_MERGE[n] || n; };

// 에러집 보유 제조사 순서 (티케이 · 현대 · 오티스 · 삼일엘텍) — 시안 2 타일 포인트 바 색
const MAKER_PREF: Record<string, number> = { '티케이': 0, '현대': 1, '오티스': 2, '삼일엘텍': 3 };
const MAKER_COLOR: Record<string, string> = { '티케이': '#2F6FB0', '현대': '#1F8A70', '오티스': '#C2761C', '삼일엘텍': '#6B57C9' };
const makerColor = (m: string) => MAKER_COLOR[m] || '#2F6FB0';

// 기종 표기 → { 짧은 이름, 배지 } (예: 'WBVF (Ver 0.2)' → WBVF + Ver 0.2, 'DS4 (DI180~420)' → DS4 + 180~420)
const modelParts = (model?: string | null): { name: string; badge: string } => {
  const m = model || '';
  if (/^SICON-/i.test(m)) return { name: 'SICON', badge: '2001~3000KCi' };
  const p = /^(.+?)\s*\((.+)\)$/.exec(m);
  if (p) return { name: p[1].trim(), badge: p[2].trim().replace(/^DI\s*/i, '') };
  return { name: m, badge: '' };
};
const modelDisp = (model?: string | null) => { const mp = modelParts(model); return mp.badge ? `${mp.name} ${mp.badge}` : mp.name; };
const modelKey = (m?: string | null) => (m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameModel = (a?: string | null, b?: string | null) => { const x = modelKey(a), y = modelKey(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

// 검색어 토큰 분류 — '에러/코드/번/발생' 같은 말을 빼고 남은 게 코드면 코드, 아니면 증상(한글)
const CODE_WORDS = /(에러코드|에러|오류|코드|번|발생|뜨고|뜨며|뜸|및|와|과|랑|하고)/g;
type TokInfo = { raw: string; kind: 'code' | 'symptom'; text: string };
const tokKind = (tok: string): TokInfo => {
  if (!/[\uAC00-\uD7A3]/.test(tok)) return { raw: tok, kind: 'code', text: tok.toUpperCase() };
  const rest = tok.replace(CODE_WORDS, ' ').trim();
  if (rest && !/[\uAC00-\uD7A3]/.test(rest) && /^[0-9A-Za-z_-]+$/.test(rest)) return { raw: tok, kind: 'code', text: rest.toUpperCase() };
  return { raw: tok, kind: 'symptom', text: tok };
};
const splitTokens = (q: string) => String(q || '').trim().split(/[\s,]+/).filter(Boolean);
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
const paras = (s?: string | null) => (s || '').split('‖').map((p) => p.replace(/\s*\/\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
const splitTitle = (t?: string | null): [string, string] => {
  const p = (t || '').split(/\s\/\s/);
  return p.length > 1 ? [p.slice(1).join(' / ').replace(/^-\s*/, ''), p[0]] : [t || '', ''];
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// 받침 유무에 따른 조사 (미쓰비시는 / 현대는 / 티케이는 …)
const josa = (w: string, withBatchim: string, withoutBatchim: string) => {
  const c = (w || '').trim().slice(-1).charCodeAt(0);
  return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 !== 0 ? withBatchim : withoutBatchim;
};
/** 코드 토큰 매칭 점수 — 0: 정확(변형 포함) · 1: 접두 · 2: 포함 · 3: 제목·원인에 포함 · -1: 불일치 */
const scoreCode = (row: ListRow, tok: string): number => {
  const cn = (row.code_norm || '').toUpperCase();
  const t = tok.toUpperCase();
  if (!cn || !t) return -1;
  const vs = variants(t);
  if (vs.includes(cn)) return 0;
  if (vs.some((v) => cn.startsWith(v)) || cn.startsWith(t)) return 1;
  if (t.length >= 2 && cn.includes(t)) return 2;
  const tl = tok.toLowerCase();
  if ((row.title || '').toLowerCase().includes(tl) || (row.cause || '').toLowerCase().includes(tl)) return 3;
  return -1;
};

const LIST_COLS = 'id, maker, model, code, code_norm, title, cause, severity';
const LIST_PAGE = 1000;    // Supabase 기본 max rows(1000)에 맞춰 range 페이지네이션
const LIST_CAP = 3000;
const ALL_STEP = 25;       // 전체 코드 목록 25행씩
const SEARCH_SHOW = 24;    // 다중 검색 결과 카드 최대 표시
const FREQ_MAX = 3;        // 자주 뜨는 에러 최대 3개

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

const EMPTY_S: ViewState = { maker: '', model: '', query: '', code: '', all: false, q1: '' };
const urlOf = (s: ViewState) => {
  const p = new URLSearchParams();
  if (s.maker) p.set('maker', s.maker);
  if (s.model) p.set('model', s.model);
  if (s.query) p.set('q', s.query);
  if (s.code) p.set('code', s.code);
  if (s.all) p.set('all', '1');
  if (s.q1) p.set('q1', s.q1);
  return `/error-search${p.toString() ? `?${p}` : ''}`;
};

function Sev({ r }: { r?: BookRow | ListRow | null }) {
  if (r?.severity === '운행정지') return <span className="sev stop">운행정지</span>;
  if (r?.severity === '경고') return <span className="sev warn">경고</span>;
  return null;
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
        {subtitle ? <p className="v3-sheet-sub">{subtitle}</p> : null}
        {children}
      </div>
    </div>
  );
}

/** '먼저 확인' 네이비 요약 카드 + 복사 버튼 */
function AnswerCard({ basis, cause, meta, copyText }: { basis: string; cause: string; meta: ReactNode; copyText: string }) {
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
    <section className="answer v3-answer" aria-label="먼저 확인">
      <div className="top">
        <span className="atag">먼저 확인</span>
        <span className="abasis">{basis}</span>
        <button type="button" className="acopy" onClick={copy} aria-label="먼저 확인 내용 복사">{copied ? '복사됨' : '복사'}</button>
      </div>
      <p className="acause">{cause}</p>
      <p className="ameta">{meta}</p>
    </section>
  );
}

/** 비고 — [비코드: …] · [추가/변형 항목 …] · [설명] 태그를 굵게 분리해 보여 준다 */
function NoteBlock({ text }: { text: string }) {
  const segs = text.split(/(?=\[(?:비코드|추가\/변형|설명)[^\]]*\])/).map((s) => s.trim()).filter(Boolean);
  return (
    <>
      {segs.map((s, i) => {
        const m = /^(\[[^\]]+\])\s*([\s\S]*)$/.exec(s);
        return m ? <p key={i}><b>{m[1]}</b>{m[2]}</p> : <p key={i}>{s}</p>;
      })}
    </>
  );
}

function ErrorSearchInner() {
  const router = useRouter();

  // 로그인 · 회사 · 데이터
  const [companyId, setCompanyId] = useState('');
  const [myUid, setMyUid] = useState('');
  const [superAdmin, setSuperAdmin] = useState(false);
  const [records, setRecords] = useState<FaultRow[] | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [booted, setBooted] = useState(false);

  // 화면 상태 (4단 드릴다운 + 전체 목록 + 홈 통합검색)
  const [S, setS] = useState<ViewState>(EMPTY_S);
  const SRef = useRef(S); SRef.current = S;
  const seqRef = useRef(0);
  const rootRef = useRef<ViewState>(EMPTY_S);
  const pendingNavRef = useRef<ViewState | null>(null);
  const doNavRef = useRef<(next: ViewState) => void>(() => {});

  const [recOpen, setRecOpen] = useState(false);

  // 에러집 목록(현재 기종) · 증상 검색 · 상세 · 코멘트
  const [listRows, setListRows] = useState<ListRow[] | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [sym, setSym] = useState<Record<string, { rows: ListRow[] | null; loading: boolean }>>({});
  const [detailRows, setDetailRows] = useState<BookRow[] | null>(null);
  const [q1State, setQ1State] = useState<{ q: string; rows: ListRow[] } | null>(null);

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

  // 시트 · 키패드 · 전체 목록 행 수
  const [keypad, setKeypad] = useState(false);
  const [kpTarget, setKpTarget] = useState<'q1' | 'q'>('q');
  const [memoOpen, setMemoOpen] = useState(false);
  const [listN, setListN] = useState(ALL_STEP);

  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1900);
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const inputRef = useRef<HTMLInputElement>(null);
  const q1Ref = useRef<HTMLInputElement>(null);

  const { maker, model, query, code, all, q1 } = S;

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
        const mk = MAKER_MERGE[r.maker] || r.maker;
        const m = (c[mk] ||= { total: 0, models: [] });
        m.total += r.cnt; m.models.push({ model: r.model || '', cnt: r.cnt });
      });
      Object.values(c).forEach((m) => m.models.sort((a, b) => b.cnt - a.cnt));
      setCat(c);
    })();
  }, [router]);

  // ── 첫 진입: URL 파라미터(딥링크 · 새로고침) → 화면 상태 ──
  useEffect(() => {
    let s0: ViewState = { ...EMPTY_S };
    try {
      const sp = new URLSearchParams(window.location.search);
      const mk = mergeMaker(sp.get('maker')) || '';
      const md = sp.get('model') || '';
      const q = sp.get('q') || '';
      const rawCode = sp.get('code') || '';
      const q1p = sp.get('q1') || '';
      const allp = sp.get('all') === '1';
      const codes = splitCodes(rawCode);
      let cd = ''; let qInit = q; let q1Init = q1p;
      if (codes.length === 1) cd = codes[0];
      else if (codes.length > 1) qInit = codes.join(' ');
      if (cd && !mk) { q1Init = cd; cd = ''; }   // 코드만 딥링크 → 홈 통합검색
      s0 = { maker: mk, model: mk ? md : '', query: qInit, code: cd, all: allp && !!md, q1: q1Init };
    } catch { /* noop */ }
    rootRef.current = s0; SRef.current = s0; seqRef.current = 0;
    setS(s0);
    setBooted(true);
  }, []);

  // ── 과거 고장 기록 — 항상 전 회사 공유 기준으로 불러와 비율 계산 ──
  useEffect(() => {
    if (!companyId) return;
    let alive = true; setRecords(null);
    fetchCodedFaults(companyId, 'all').then((r) => { if (alive) setRecords(r); });
    return () => { alive = false; };
  }, [companyId]);

  // 현장 모델명(TAC50K 등)이 넘어오면 에러집 모델로 맞춤
  useEffect(() => {
    if (!booted || !cat || !maker || !model) return;
    if (!cat[maker]) return;
    const list = cat[maker].models || [];
    if (list.some((m) => m.model === model)) return;
    const matched = list.find((m) => m.model && sameModel(m.model, model))?.model || '';
    if (matched !== model) setS((s) => ({ ...s, model: matched }));
  }, [booted, cat, maker, model]);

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

  /** 시트(키패드·메모)가 열려 있으면 먼저 닫고(뒤로가기 항목 정리 후) 이동 — 닫힘 popstate 에서 이어서 이동 */
  const requestNav = (next: ViewState) => {
    if (keypad || memoOpen) {
      pendingNavRef.current = next;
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
      if (pendingNavRef.current) {
        const nx = pendingNavRef.current; pendingNavRef.current = null;
        doNavRef.current(nx);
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

  const hasBook = !!cat?.[maker] && !!maker;

  // ── 에러집 목록: 현재 기종의 실제 코드 (Supabase max rows 1000 → range 페이지네이션) ──
  useEffect(() => {
    if (!maker || !model || !cat || !cat[maker]) { setListRows(null); setListLoading(false); setSym({}); return; }
    let alive = true;
    setListRows(null); setListLoading(true); setSym({});
    (async () => {
      let out: ListRow[] = [];
      try {
        for (let from = 0; from < LIST_CAP; from += LIST_PAGE) {
          const { data, error } = await supabase.from('error_code_book').select(LIST_COLS)
            .eq('maker', maker).eq('model', model)
            .order('code_norm', { ascending: true }).range(from, from + LIST_PAGE - 1);
          if (error) { console.warn('[에러집] 목록 조회 실패:', error.message); break; }
          const rows = (data || []) as unknown as ListRow[];
          out = out.concat(rows);
          if (rows.length < LIST_PAGE) break;
        }
      } catch (e) {
        console.warn('[에러집] 목록 조회 예외:', e);
      }
      if (!alive) return;
      const seen = new Set<string>();
      out = out.filter((r) => r && r.id && !isJunk(r) && !seen.has(r.id) && (seen.add(r.id), true));
      out.sort((a, b) => (a.code_norm || '').localeCompare(b.code_norm || '', 'en', { numeric: true }));
      setListRows(out);
      setListLoading(false);
    })();
    return () => { alive = false; };
  }, [maker, model, cat]);

  // ── 우리 기록: 동양→티케이, 모델명을 에러집 모델로 정규화 ──
  const recs = useMemo(() => {
    if (!records || !cat) return null;
    return records.map((r) => {
      const mk = mergeMaker(r.maker);
      const bm = cat[mk]?.models.find((m) => m.model && sameModel(m.model, r.model));
      return { ...r, maker: mk, model: bm ? bm.model : r.model };
    });
  }, [records, cat]);

  // 기록만 제조사 — 과거 현장 기록의 자주 나오는 코드(최대 20)
  const recOnlyRows = useMemo<ListRow[]>(() => {
    if (!recs || !maker || hasBook) return [];
    const cnt: Record<string, number> = {};
    recs.forEach((r) => {
      if (r.maker !== maker) return;
      (r.error_codes || []).forEach((c) => { const k = normCode(c); if (k) cnt[k] = (cnt[k] || 0) + 1; });
    });
    return Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 20)
      .map(([cd]) => ({ id: `rec-${cd}`, maker, model: null, code: cd, code_norm: cd, title: null, severity: null }));
  }, [recs, maker, hasBook]);

  // 현장 기록 버킷 — 상세 analyze() 와 같은 기준(기종 기록 2건 이상 → 기종, 아니면 제조사 전체)
  const buckets = useMemo(() => {
    if (!recs) return null;
    const mk = new Map<string, FaultRow[]>();
    const sc = new Map<string, FaultRow[]>();
    recs.forEach((r) => {
      if (maker && r.maker !== maker) return;
      const inModel = !model || r.model === model;
      (r.error_codes || []).forEach((c) => {
        const k = normCode(c); if (!k) return;
        const a = mk.get(k); if (a) a.push(r); else mk.set(k, [r]);
        if (inModel) { const b = sc.get(k); if (b) b.push(r); else sc.set(k, [r]); }
      });
    });
    return { mk, sc };
  }, [recs, maker, model]);

  const statMap = useMemo(() => {
    const out: Record<string, RowStat> = {};
    if (!buckets) return out;
    const poolFrom = (map: Map<string, FaultRow[]>, cn: string) => {
      const keys = Array.from(new Set([...parseCodes(cn), ...variants(cn).map(normCode)]));
      const seen = new Set<string>(); const pool: FaultRow[] = [];
      keys.forEach((k) => (map.get(k) || []).forEach((r) => { if (!seen.has(r.id)) { seen.add(r.id); pool.push(r); } }));
      return pool;
    };
    const codes = new Set<string>();
    (listRows || []).forEach((r) => codes.add(r.code_norm));
    recOnlyRows.forEach((r) => codes.add(r.code_norm));
    codes.forEach((cn) => {
      const pm = poolFrom(buckets.sc, cn);
      const pa = poolFrom(buckets.mk, cn);
      const pool = (model && pm.length >= 2) ? pm : (pa.length >= 2 ? pa : (pm.length ? pm : pa));
      if (!pool.length) { out[cn] = { pool: 0, pct: 0, cause: '' }; return; }
      const top = topTexts(pool, 'fault_cause', 1)[0];
      out[cn] = { pool: pool.length, pct: top ? pct(top.count, pool.length) : 0, cause: top?.text || '' };
    });
    return out;
  }, [buckets, listRows, recOnlyRows, model]);

  // ── 3단계 증상(한글) 토큰 → error_code_book ilike (기존 방식 그대로 · 현재 기종 한정) ──
  const tokens = useMemo(() => splitTokens(query), [query]);
  const tokInfos = useMemo(() => tokens.map(tokKind), [tokens]);
  const symKey = tokInfos.filter((t) => t.kind === 'symptom').map((t) => t.raw.toLowerCase()).join('\u0001');
  const symRef = useRef(sym); symRef.current = sym;
  useEffect(() => {
    if (!hasBook || !maker || !model) return;
    const need = tokInfos.filter((t) => t.kind === 'symptom' && !symRef.current[t.raw.toLowerCase()]);
    if (!need.length) return;
    let alive = true;
    const timer = setTimeout(async () => {
      for (const t of need) {
        const key = t.raw.toLowerCase();
        const w = t.text.replace(/[(),*%\\]/g, ' ').trim();
        if (!w) { if (alive) setSym((s) => ({ ...s, [key]: { rows: [], loading: false } })); continue; }
        if (alive) setSym((s) => ({ ...s, [key]: { rows: null, loading: true } }));
        let rows: ListRow[] = [];
        try {
          const { data, error } = await supabase.from('error_code_book').select(LIST_COLS)
            .eq('maker', maker).eq('model', model)
            .or(['title', 'cause', 'action', 'note'].map((c) => `${c}.ilike.*${w}*`).join(','))
            .limit(40);
          if (error) console.warn('[에러집] 증상 검색 실패:', error.message);
          rows = ((data || []) as unknown as ListRow[]).filter((r) => !isJunk(r));
        } catch (e) { console.warn('[에러집] 증상 검색 예외:', e); }
        if (!alive) return;
        setSym((s) => ({ ...s, [key]: { rows, loading: false } }));
      }
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symKey, maker, model, hasBook]);

  // ── 3단계 검색 결과 (기종 안 모든 코드 대상 · 코드/증상 토큰 합집합 · 다중 검색) ──
  const runSearch = (qStr: string, base: ListRow[] | null, useSym: boolean): { res: SearchOut; pending: boolean } => {
    const toks = splitTokens(qStr).map(tokKind);
    const res: SearchOut = { out: [], miss: [] };
    if (!base) return { res, pending: toks.length > 0 };
    const map = new Map<string, { row: ListRow; sc: number; toks: string[] }>();
    let pending = false;
    toks.forEach((ti) => {
      let hits: { row: ListRow; sc: number; idx: number }[] = [];
      if (ti.kind === 'code') {
        base.forEach((r, idx) => { const sc = scoreCode(r, ti.text); if (sc >= 0) hits.push({ row: r, sc, idx }); });
        hits.sort((a, b) => a.sc - b.sc || a.idx - b.idx);
        hits = hits.slice(0, 40);
      } else {
        const s = sym[ti.raw.toLowerCase()];
        if (!s || s.loading || !s.rows) { if (useSym) { pending = true; return; } }
        else hits = s.rows.map((r, idx) => ({ row: r, sc: 3, idx })).slice(0, 40);
      }
      if (!hits.length) { if (ti.kind === 'code' || !useSym) res.miss.push(ti.raw); return; }
      hits.forEach((h) => {
        const k = h.row.code_norm;
        const e = map.get(k);
        if (e) { if (!e.toks.includes(ti.raw)) e.toks.push(ti.raw); }
        else { const ne = { row: h.row, sc: h.sc, toks: [ti.raw] }; map.set(k, ne); res.out.push(ne); }
      });
    });
    return { res, pending };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  };

  const baseRows = hasBook ? listRows : (hasBook ? null : recOnlyRows);
  const { res: search, pending: searchPending } = useMemo(
    () => (query.trim() ? runSearch(query, baseRows, hasBook) : { res: { out: [], miss: [] }, pending: false }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, baseRows, sym, hasBook],
  );

  // 자주 뜨는 에러 — 실제 현장 기록이 많은 순 최대 3개
  const freq = useMemo(() => {
    if (!listRows) return [];
    const seen = new Set<string>();
    const arr: ListRow[] = [];
    listRows.forEach((r) => {
      if (seen.has(r.code_norm)) return;
      const st = statMap[r.code_norm];
      if (st && st.pool > 0) { seen.add(r.code_norm); arr.push(r); }
    });
    arr.sort((a, b) => (statMap[b.code_norm]?.pool || 0) - (statMap[a.code_norm]?.pool || 0));
    return arr.slice(0, FREQ_MAX);
  }, [listRows, statMap]);

  // ── 홈 통합 빠른 검색 (전 제조사·기종) ──
  useEffect(() => {
    if (!booted) return;
    const w = q1.trim();
    if (!w) { setQ1State(null); return; }
    let alive = true;
    const timer = setTimeout(async () => {
      let rows: ListRow[] = [];
      try {
        const ti = tokKind(splitTokens(w)[0] || w);
        if (ti.kind === 'code') {
          const { data, error } = await supabase.from('error_code_book').select(LIST_COLS)
            .in('code_norm', variants(ti.text)).limit(40);
          if (error) console.warn('[에러집] 통합 검색 실패:', error.message);
          rows = ((data || []) as unknown as ListRow[]).filter((r) => !isJunk(r));
          if (!rows.length && ti.text.length >= 2) {
            const pre = `${ti.text.replace(/[%_*]/g, '')}%`;
            const r2 = await supabase.from('error_code_book').select(LIST_COLS)
              .ilike('code_norm', pre).order('code_norm', { ascending: true }).limit(40);
            if (r2.error) console.warn('[에러집] 통합 검색(접두) 실패:', r2.error.message);
            rows = ((r2.data || []) as unknown as ListRow[]).filter((r) => !isJunk(r));
          }
        } else {
          const s = ti.text.replace(/[(),*%\\]/g, ' ').trim();
          if (s) {
            const { data, error } = await supabase.from('error_code_book').select(LIST_COLS)
              .or(['title', 'cause', 'action', 'note'].map((c) => `${c}.ilike.*${s}*`).join(','))
              .limit(40);
            if (error) console.warn('[에러집] 통합 검색 실패:', error.message);
            rows = ((data || []) as unknown as ListRow[]).filter((r) => !isJunk(r));
          }
        }
      } catch (e) { console.warn('[에러집] 통합 검색 예외:', e); }
      if (!alive) return;
      const order = (m: string) => (MAKER_PREF[m] ?? 50);
      rows.sort((a, b) => order(a.maker) - order(b.maker) || (a.model || '').localeCompare(b.model || '')
        || (a.code_norm || '').localeCompare(b.code_norm || '', 'en', { numeric: true }));
      setQ1State({ q: w, rows });
    }, 220);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q1, booted]);

  // ── 선택 코드 상세 (매뉴얼 원문) — 제조사 안 전체 기종에서 variants 매칭 (기존 방식 그대로) ──
  useEffect(() => {
    if (!code || !maker) { setDetailRows(null); return; }
    let alive = true;
    setDetailRows(null);
    (async () => {
      const { data, error } = await supabase.from('error_code_book').select('*')
        .eq('maker', maker).in('code_norm', variants(code)).limit(300);
      if (!alive) return;
      if (error) console.warn('[에러집] 매뉴얼 조회 실패:', error.message);
      setDetailRows(((data || []) as BookRow[]).filter((r) => !isJunk(r)));
    })();
    return () => { alive = false; };
  }, [code, maker]);

  const detail = detailRows || [];
  const picked = detail.find((r) => (r.model || '') === (model || ''))
    || detail.find((r) => sameModel(r.model, model))
    || detail[0] || null;
  const pickedModel = picked?.model || '';
  const detailModel = pickedModel || (hasBook ? model : '');

  // ── 현장 메모 (error_code_comments) ──
  useEffect(() => {
    if (!code || !maker) { setComments([]); setCmtState('loading'); return; }
    let alive = true;
    setCmtState('loading'); setCmtErr('');
    setComments([]); setEditId(null); setEditText('');
    (async () => {
      try {
        const { data, error } = await supabase.from('error_code_comments')
          .select(COMMENT_COLS).eq('maker', maker).in('code_norm', variants(code))
          .order('created_at', { ascending: false }).limit(200);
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
    if (!code || !maker) return;
    try {
      const { data, error } = await supabase.from('error_code_comments')
        .select(COMMENT_COLS).eq('maker', maker).in('code_norm', variants(code))
        .order('created_at', { ascending: false }).limit(200);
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

  // ── 상세 분석: 기존 faultAnalysis.analyze 그대로 ──
  const a = useMemo(
    () => (recs && code ? analyze(recs, { codes: variants(picked?.code_norm || code), maker, model: detailModel }) : null),
    [recs, code, picked, maker, detailModel],
  );

  const lvText = (lv: number, md: string) => (lv === 1 ? `${maker} ${modelDisp(md) || '전체 모델'}` : lv === 2 ? `${maker} 전체 모델` : '전체 제조사');

  const answer = useMemo(() => {
    if (!a || a.pool.length < 2) return null;
    const c = a.causes[0];
    if (!c) return null;
    const p = pct(c.count, a.pool.length);
    const basis = lvText(a.level, detailModel);
    const act = a.actions[0]?.text;
    const meta = (<>원인 {p}%{act && <> · 주로 <b>{cleanAction(act)}</b></>}</>);
    const title = picked ? (splitTitle(picked.title)[0] || c.text) : '';
    const copyText = `[${code}] ${title ? `${title} ` : ''}(${basis}) — 원인: ${c.text} (${p}%)${act ? ` / 처리: ${cleanAction(act)}` : ''}`;
    return { basis, cause: c.text, meta, copyText };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a, code, picked, detailModel, maker]);

  const [ko, en] = splitTitle(picked?.title);
  const cause = paras(picked?.cause);
  const action = paras(picked?.action);
  // 제목이 비어 있는 코드(현대 WBVF ER_… 등)는 실제 원인 첫 줄을 제목으로 보여 준다
  const headTitle = ko || cause[0] || '제목 없음';
  const fallback = hasBook && !!model && !!picked && (picked.model || '') !== model;

  // 같은 코드가 있는 다른 기종 (제조사 안) — 상세의 '같은 코드 · N기종' 칩
  const sibs = useMemo(() => {
    const seen = new Set<string>(); const list: BookRow[] = [];
    detail.forEach((r) => {
      const m = r.model || '';
      if (m && m !== model && !seen.has(m) && !(model && sameModel(m, model))) { seen.add(m); list.push(r); }
    });
    return list;
  }, [detail, model]);

  // ── 이동 동작 ──
  const goHome = () => requestNav({ ...SRef.current, maker: '', model: '', query: '', code: '', all: false });
  const goMaker = (m: string) => requestNav({ ...SRef.current, maker: m, model: '', query: '', code: '', all: false });
  const pickModel = (md: string) => requestNav({ ...SRef.current, model: md, query: '', code: '', all: false });
  const goModels = () => requestNav({ ...SRef.current, model: '', query: '', code: '', all: false });
  const goSearch = () => requestNav({ ...SRef.current, code: '', all: false });
  const goAll = () => requestNav({ ...SRef.current, code: '', all: true });
  const openCode = (cd: string) => requestNav({ ...SRef.current, code: cd, all: false });
  const openGlobal = (r: ListRow) => requestNav({
    ...SRef.current, maker: r.maker, model: r.model || '', code: r.code_norm, query: '', all: false,
  });
  const switchModelSame = (md: string) => requestNav({ ...SRef.current, model: md, code: SRef.current.code, all: false });

  useEffect(() => { if (all) setListN(ALL_STEP); }, [all, model]);

  const searchInput = (val: string) => setS((s) => ({ ...s, query: val }));
  const setQ1 = (val: string) => setS((s) => ({ ...s, q1: val }));
  const removeToken = (t: string) => setS((s) => ({ ...s, query: splitTokens(s.query).filter((x) => x !== t).join(' ') }));
  const clearQuery = () => { searchInput(''); inputRef.current?.focus(); };
  const clearQ1 = () => { setQ1(''); q1Ref.current?.focus(); };

  // 키보드 '/' · ⌘K/Ctrl+K → 현재 검색창 포커스
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        (maker && model ? inputRef : q1Ref).current?.focus();
        return;
      }
      if (e.key === '/' && !typing && !keypad && !memoOpen) {
        e.preventDefault();
        (maker && model ? inputRef : q1Ref).current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [maker, model, keypad, memoOpen]);

  // ── 키패드 (0–9 · A–F · ⌫ · 지움 · 찾기 · 62px) ──
  const kpBuf = kpTarget === 'q1' ? q1 : query;
  const setKpBuf = (v: string) => (kpTarget === 'q1' ? setQ1(v) : searchInput(v));
  const openKeypad = (target: 'q1' | 'q') => {
    setKpTarget(target);
    const buf = target === 'q1' ? q1 : query;
    if (buf && !/^[0-9A-F]{1,8}$/.test(buf)) setKpBuf('');
    setKeypad(true);
  };
  const kpQ1Rows = kpTarget === 'q1' && q1State && q1State.q === q1.trim() ? q1State.rows : [];
  const kpResults = useMemo(
    () => (keypad && kpTarget === 'q' && kpBuf.trim() ? runSearch(kpBuf, hasBook ? listRows : baseRows, false).res : { out: [], miss: [] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keypad, kpTarget, kpBuf, listRows, baseRows, hasBook],
  );
  const kpPress = (k: string) => {
    if (k === 'del') { setKpBuf(kpBuf.slice(0, -1)); return; }
    if (k === 'clear') { setKpBuf(''); return; }
    if (k === 'ok') {
      const buf = kpBuf.trim();
      if (!buf) return;
      if (kpTarget === 'q1') {
        if (q1State && q1State.q === buf && q1State.rows.length) openGlobal(q1State.rows[0]);
        return;
      }
      const top = kpResults.out[0];
      if (top) openCode(top.row.code_norm);
      return;
    }
    if (!/^[0-9A-F]$/.test(k)) return;
    if (kpBuf.length >= 8) return;
    setKpBuf(kpBuf + k);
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
  }, [keypad, kpTarget, kpBuf, kpResults, kpQ1Rows, q1State]);

  // ── 처리 메모 저장 (기존 error_code_comments insert API 그대로) ──
  const writeCodeNorm = picked?.code_norm || detail[0]?.code_norm || normCode(code);
  const openMemo = () => { setMemoText(''); setMemoErr(''); setMemoOpen(true); };
  const closeMemo = () => { if (memoBusy) return; setMemoOpen(false); setMemoErr(''); };

  const submitMemo = async () => {
    const body = memoText.trim();
    if (!body || memoBusy || !code || !maker) return;
    if (body.length > 2000) { setMemoErr('코멘트는 2000자까지 쓸 수 있어요.'); return; }
    setMemoBusy(true); setMemoErr(''); setCmtErr('');
    try {
      const { error } = await supabase.from('error_code_comments').insert({ maker, code_norm: writeCodeNorm, body });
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

  // ── 표시용 파생값 ──
  const bookMakers = useMemo(() => PICK_MAKERS.filter((m) => !!cat?.[m]).sort((x, y) => {
    const pa = MAKER_PREF[x] ?? 99, pb = MAKER_PREF[y] ?? 99;
    return pa - pb || (cat?.[y]?.total || 0) - (cat?.[x]?.total || 0);
  }), [cat]);
  const recordMakers = useMemo(() => PICK_MAKERS.filter((m) => !cat?.[m]), [cat]);
  const bookTotal = hasBook ? cat[maker].total : 0;
  const modelCnt = hasBook ? (cat[maker].models.find((x) => x.model === model)?.cnt ?? cat[maker].total) : 0;
  const mp = modelParts(model);
  const mLabel = mp.badge ? `${mp.name} ${mp.badge}` : mp.name;

  const view: 'boot' | 'home' | 'models' | 'reconly' | 'search' | 'all' | 'detail' = !booted
    ? 'boot'
    : code && maker ? 'detail'
      : model && hasBook ? (all ? 'all' : 'search')
        : maker ? (hasBook ? 'models' : 'reconly')
          : 'home';

  // ── 조각들 ──
  const errCard = (r: ListRow, i: number) => {
    const st = statMap[r.code_norm];
    const t = splitTitle(r.title)[0] || paras(r.cause)[0] || st?.cause || '제목 없음';
    const fb = paras(r.cause)[0];
    return (
      <button key={r.id || `${r.code_norm}-${i}`} type="button" className="v3-ecard" onClick={() => openCode(r.code_norm)}>
        <span className="v3-ec-top">
          <span className="v3-ec-code">{r.code || r.code_norm}</span>
          {st && st.pool > 0 ? <span className="v3-ec-rec">현장 기록 {st.pool}건</span> : null}
        </span>
        <span className="v3-ec-title">{t}</span>
        {st && st.pool > 0 && st.cause
          ? <span className="v3-ec-meta"><span className="v3-ec-m1">자주 나온 원인</span> {st.cause} <span className="v3-ec-p">{st.pct}%</span></span>
          : fb ? <span className="v3-ec-meta">{cut(fb, 64)}</span> : null}
      </button>
    );
  };
  const brow = (t: string, p: number, key: string) => (
    <div key={key} className="v3-brow">
      <span className="v3-bl">{t}</span>
      <span className="v3-bp">{p}%</span>
      <span className="v3-pbar" aria-hidden><i style={{ width: `${p}%` }} /></span>
    </div>
  );

  // ── 1단계 홈 ──
  const q1Toks = splitTokens(q1);
  let q1Panel: ReactNode = null;
  if (q1.trim()) {
    if (!q1State || q1State.q !== q1.trim()) {
      q1Panel = <div className="v3-qpanel"><p className="v3-qhead">통합 검색 중...</p></div>;
    } else if (!q1State.rows.length) {
      q1Panel = <div className="v3-qpanel"><p className="v3-qhead">‘{q1Toks.join(' ')}’에 해당하는 코드·증상을 찾지 못했어요.</p></div>;
    } else {
      const shown = q1State.rows.slice(0, 8);
      q1Panel = (
        <div className="v3-qpanel" aria-live="polite">
          <div className="v3-qhead">통합 검색 <b>{q1State.rows.length}</b>건{q1State.rows.length > shown.length ? ` · 상위 ${shown.length}개` : ''}</div>
          {shown.map((r, i) => (
            <button key={r.id || i} type="button" className="v3-qrow" onClick={() => openGlobal(r)}>
              <span className="v3-qcode">{r.code || r.code_norm}</span>
              <span className="v3-qmain">
                <span className="v3-qtitle">{splitTitle(r.title)[0] || paras(r.cause)[0] || '제목 없음'}</span>
                <span className="v3-qsub">{r.maker} · {modelDisp(r.model || '')}</span>
              </span>
              <span className="v3-qar" aria-hidden>›</span>
            </button>
          ))}
        </div>
      );
    }
  }
  const onQ1Enter = () => {
    const w = q1.trim();
    if (!w || q1Toks.length !== 1) return;
    if (q1State && q1State.q === w && q1State.rows.length) openGlobal(q1State.rows[0]);
  };

  const homeView = (
    <div className="v3-view" data-view="home">
      <div className="v3-qwrap">
        <div className="v3-sbox">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></svg>
          <input ref={q1Ref} className="v3-inp" type="search" autoComplete="off" spellCheck={false} enterKeyHint="search"
            aria-label="코드·증상 통합 검색" placeholder="코드·증상 검색 (예: 1007)" value={q1}
            onChange={(e) => setQ1(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') { e.preventDefault(); onQ1Enter(); }
              else if (e.key === 'Escape') { if (q1) setQ1(''); else q1Ref.current?.blur(); }
            }} />
          {q1 ? <button type="button" className="v3-clr" aria-label="검색어 지우기" onClick={clearQ1}>✕</button> : null}
          <button type="button" className="v3-keybtn" aria-haspopup="dialog" aria-label="코드 키패드 열기" onClick={() => openKeypad('q1')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h.01M11 14h.01M15 14h.01M18 14h.01" /></svg>
            <span>키패드</span>
          </button>
        </div>
        {q1Panel}
      </div>
      <div className="v3-sec-lbl"><span>제조사 선택</span><span className="v3-sec-r">에러집 {bookMakers.length}개사</span></div>
      <div className="v3-cards v3-mk-cards">
        {bookMakers.map((m) => (
          <button key={m} type="button" className="v3-mcard" style={{ '--mc': makerColor(m) } as CSSProperties} onClick={() => goMaker(m)}>
            <span className="v3-mcard-bar" aria-hidden />
            <span className="v3-mcard-main">
              <span className="v3-mcard-name"><span className="v3-mcard-nm">{m}</span></span>
              <span className="v3-mcard-sub">기종 {cat![m].models.length}개</span>
            </span>
            <span className="v3-mcard-side">
              <span className="v3-mcard-cnt">{cat![m].total.toLocaleString()}</span>
              <span className="v3-mcard-unit">건</span>
            </span>
          </button>
        ))}
      </div>
      <div className={`v3-recm${recOpen ? ' open' : ''}`}>
        <button type="button" className="v3-recm-btn" aria-expanded={recOpen} onClick={() => setRecOpen((v) => !v)}>
          <span className="v3-recm-lb">기록만 있는 제조사</span>
          <span className="v3-recm-names">{recordMakers.join(' · ')}</span>
          <span className="v3-recm-ar" aria-hidden>›</span>
        </button>
        {recOpen && (
          <div className="v3-recm-panel">
            <p className="v3-recm-note">에러집 없이 과거 현장 기록만 검색되는 제조사예요.</p>
            <div className="v3-rec-chips">
              {recordMakers.map((n) => (
                <button key={n} type="button" className="v3-rec-chip" onClick={() => goMaker(n)}>{n}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  // ── 2단계 기종 선택 ──
  const modelsView = hasBook ? (
    <div className="v3-view" data-view="models">
      <nav className="v3-crumb" aria-label="이동 경로">
        <button type="button" className="v3-cback" onClick={goHome}><span aria-hidden>←</span> 회사 선택</button>
        <span className="v3-sep" aria-hidden>›</span><span className="v3-cur">{maker}</span>
      </nav>
      <header className="v3-phead">
        <div className="v3-phead-l">
          <h1 className="v3-pname">{maker}</h1>
          <span className="v3-countbadge">에러집 <b>{bookTotal.toLocaleString()}</b>건</span>
        </div>
        <p className="v3-psub">기종을 고르면 그 기종의 에러 검색으로 이동합니다.</p>
      </header>
      <div className="v3-cards v3-md-cards">
        {cat![maker].models.map((x) => {
          const md = x.model || '';
          const m2 = modelParts(md);
          const nm = m2.name || md || '공통';
          return (
            <button key={md || 'common'} type="button" className="v3-mcard v3-mcard-model"
              style={{ '--mc': makerColor(maker) } as CSSProperties} onClick={() => pickModel(md)}>
              <span className="v3-mcard-bar" aria-hidden />
              <span className="v3-mcard-main">
                <span className={`v3-mcard-name${nm.length > 12 ? ' long' : ''}`}>
                  <span className="v3-mcard-nm">{nm}</span>
                  {m2.badge ? <span className="v3-mcard-badge">{m2.badge}</span> : null}
                </span>
                <span className="v3-mcard-sub">에러집 {x.cnt.toLocaleString()}건</span>
              </span>
              <span className="v3-mcard-side">
                <span className="v3-mcard-cnt">{x.cnt.toLocaleString()}</span>
                <span className="v3-mcard-unit">건</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  // ── 기록만 제조사 (에러집 없음 · 과거 현장 기록 코드) ──
  let recBody: ReactNode;
  const recQuery = query.trim();
  if (!recs) recBody = <p className="v3-nores">기록을 불러오는 중...</p>;
  else if (!recOnlyRows.length) {
    recBody = <p className="v3-nores"><b>{maker}{josa(maker, '은', '는')} 에러집 없이 과거 현장 기록만 검색돼요.</b><br />이 제조사로 등록된 현장 기록이 아직 없어요.</p>;
  } else if (!recQuery) {
    recBody = (
      <section className="v3-freq">
        <div className="v3-sec-h"><h2>자주 나오는 기록 코드</h2><span className="v3-sec-note">현장 기록 많은 순 · 최대 20개</span></div>
        <div className="v3-ec-list">{recOnlyRows.map((r, i) => errCard(r, i))}</div>
      </section>
    );
  } else if (searchPending) {
    recBody = <p className="v3-nores">찾는 중...</p>;
  } else if (!search.out.length) {
    recBody = <p className="v3-nores"><b>{recQuery}</b>에 맞는 코드를 찾지 못했어요.<br />표기나 검색어를 바꿔 보세요.</p>;
  } else {
    recBody = (
      <section className="v3-res">
        <div className="v3-chips" aria-label="검색한 코드">
          {tokens.map((t, i) => (
            <button key={`${t}-${i}`} type="button" className="v3-tchip" onClick={() => removeToken(t)} aria-label={`${t} 검색어 빼기`}><b>{t}</b><span aria-hidden>✕</span></button>
          ))}
        </div>
        <p className="v3-res-count"><b>{search.out.length}</b>개 코드 찾음 · 기록 코드 {recOnlyRows.length}개 중</p>
        <div className="v3-ec-list">{search.out.slice(0, SEARCH_SHOW).map((e, i) => errCard(e.row, i))}</div>
      </section>
    );
  }
  const reconlyView = maker ? (
    <div className="v3-view" data-view="reconly">
      <nav className="v3-crumb" aria-label="이동 경로">
        <button type="button" className="v3-cback" onClick={goHome}><span aria-hidden>←</span> 회사 선택</button>
        <span className="v3-sep" aria-hidden>›</span><span className="v3-cur">{maker}</span>
      </nav>
      <header className="v3-phead">
        <div className="v3-phead-l">
          <h1 className="v3-pname">{maker}</h1>
          <span className="v3-countbadge">기록만 · 에러집 없음</span>
        </div>
        <p className="v3-psub">에러집은 아직 등록 전이에요. 과거 현장 기록만 검색돼요.</p>
      </header>
      <div className="v3-sbox v3-sbox-big">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></svg>
        <input ref={inputRef} className="v3-inp" type="search" autoComplete="off" spellCheck={false} enterKeyHint="search"
          aria-label="기록 코드 검색" placeholder="코드 검색" value={query}
          onChange={(e) => searchInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') { e.preventDefault(); }
            else if (e.key === 'Escape') { if (query) searchInput(''); else inputRef.current?.blur(); }
          }} />
        {query ? <button type="button" className="v3-clr" aria-label="검색어 지우기" onClick={clearQuery}>✕</button> : null}
        <button type="button" className="v3-keybtn" aria-haspopup="dialog" aria-label="코드 키패드 열기" onClick={() => openKeypad('q')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h.01M11 14h.01M15 14h.01M18 14h.01" /></svg>
          <span>키패드</span>
        </button>
      </div>
      <p className="v3-hint">에러집이 없어 과거 현장 기록의 코드만 보여요.</p>
      <div className="v3-results" aria-live="polite">{recBody}</div>
    </div>
  ) : null;

  // ── 3단계 기종 에러 검색 ──
  let resultsBody: ReactNode;
  if (!recs && !listRows) {
    resultsBody = <p className="v3-nores">코드 목록을 불러오는 중...</p>;
  } else if (!query.trim()) {
    if (listLoading || !listRows) {
      resultsBody = <p className="v3-nores">코드 목록을 불러오는 중...</p>;
    } else if (!freq.length) {
      const top2 = listRows.slice(0, 2);
      resultsBody = (
        <section className="v3-freq">
          <div className="v3-sec-h"><h2>자주 뜨는 에러</h2></div>
          <p className="v3-nores">아직 이 기종의 현장 기록이 없어요 — 코드나 증상으로 검색해 보세요.</p>
          {top2.length > 0 && (
            <>
              <div className="v3-sec-h v3-sec-h-sub"><h3>대표 코드</h3><span className="v3-sec-note">{mp.name} · {listRows.length.toLocaleString()}개 중 2개</span></div>
              <div className="v3-ec-list">{top2.map((r, i) => errCard(r, i))}</div>
            </>
          )}
          <button type="button" className="v3-alllink" onClick={goAll}>전체 코드 {modelCnt.toLocaleString()}개 목록 보기 <span aria-hidden>›</span></button>
        </section>
      );
    } else {
      resultsBody = (
        <section className="v3-freq">
          <div className="v3-sec-h"><h2>자주 뜨는 에러</h2><span className="v3-sec-note">현장 기록 많은 순 · {freq.length}개</span></div>
          <div className="v3-ec-list">{freq.map((r, i) => errCard(r, i))}</div>
          <button type="button" className="v3-alllink" onClick={goAll}>전체 코드 {modelCnt.toLocaleString()}개 목록 보기 <span aria-hidden>›</span></button>
        </section>
      );
    }
  } else if (listLoading && hasBook) {
    resultsBody = <p className="v3-nores">코드 목록을 불러오는 중...</p>;
  } else {
    const out = search.out;
    let body: ReactNode;
    if (searchPending) body = <p className="v3-nores">‘{tokens.join(' ')}’ 찾는 중...</p>;
    else if (!out.length) {
      body = <p className="v3-nores"><b>{tokens.join(' ')}</b>에 맞는 코드를 찾지 못했어요.<br />표기(예: 0035 / 35)나 증상을 바꿔 검색해 보세요.</p>;
    } else {
      body = (
        <>
          <div className="v3-ec-list">{out.slice(0, SEARCH_SHOW).map((e, i) => errCard(e.row, i))}</div>
          {out.length > SEARCH_SHOW ? <p className="v3-res-more">코드 {out.length}개 중 상위 {SEARCH_SHOW}개만 보여요 · 검색어를 좁혀 주세요.</p> : null}
          {search.miss.length ? <p className="v3-miss">‘{search.miss.join(' ')}’에 해당하는 코드는 없어요.</p> : null}
        </>
      );
    }
    resultsBody = (
      <section className="v3-res">
        <div className="v3-chips" aria-label="검색한 코드">
          {tokens.map((t, i) => (
            <button key={`${t}-${i}`} type="button" className="v3-tchip" onClick={() => removeToken(t)} aria-label={`${t} 검색어 빼기`}><b>{t}</b><span aria-hidden>✕</span></button>
          ))}
        </div>
        <p className="v3-res-count"><b>{out.length}</b>개 코드{out.length ? ' 찾음' : ''} · {mp.name || mLabel} {modelCnt.toLocaleString()}개 중</p>
        {body}
      </section>
    );
  }

  const searchView = hasBook && model ? (
    <div className="v3-view" data-view="search">
      <nav className="v3-crumb" aria-label="이동 경로">
        <button type="button" className="v3-cback" onClick={goModels}><span aria-hidden>←</span> {maker} 기종</button>
        <span className="v3-sep" aria-hidden>›</span><span className="v3-cur v3-mono">{mp.name}</span>
      </nav>
      <header className="v3-phead">
        <div className="v3-phead-l">
          <h1 className="v3-pname">{mp.name}</h1>
          {mp.badge ? <span className="v3-mbadge">{mp.badge}</span> : null}
          <span className="v3-countbadge">에러집 <b>{modelCnt.toLocaleString()}</b>건</span>
        </div>
      </header>
      <div className="v3-sbox v3-sbox-big">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></svg>
        <input ref={inputRef} className="v3-inp" type="search" autoComplete="off" spellCheck={false} enterKeyHint="search"
          aria-label="코드·증상 검색" placeholder="코드 또는 증상 검색" value={query}
          onChange={(e) => searchInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (tokens.length === 1 && search.out[0] && search.out[0].sc === 0) openCode(search.out[0].row.code_norm);
            } else if (e.key === 'Escape') { if (query) searchInput(''); else inputRef.current?.blur(); }
          }} />
        {query ? <button type="button" className="v3-clr" aria-label="검색어 지우기" onClick={clearQuery}>✕</button> : null}
        <button type="button" className="v3-keybtn" aria-haspopup="dialog" aria-label="코드 키패드 열기" onClick={() => openKeypad('q')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h.01M11 14h.01M15 14h.01M18 14h.01" /></svg>
          <span>키패드</span>
        </button>
      </div>
      <p className="v3-hint">여러 코드 동시 검색 가능 (예: 1007 3287, 1002)</p>
      <div className="v3-results" aria-live="polite">{resultsBody}</div>
    </div>
  ) : null;

  // ── 3단계 보조: 전체 코드 목록 (25행씩 + 25개 더 보기) ──
  const allView = hasBook && model ? (() => {
    const rows = listRows || [];
    const shown = Math.min(listN, rows.length);
    const maxLen = rows.reduce((acc, r) => Math.max(acc, String(r.code || r.code_norm || '').length), 2);
    const cc = Math.max(46, Math.min(120, Math.round(maxLen * 9 + 10)));
    return (
      <div className="v3-view" data-view="all">
        <nav className="v3-crumb" aria-label="이동 경로">
          <button type="button" className="v3-cback" onClick={goSearch}><span aria-hidden>←</span> {mp.name} 검색</button>
          <span className="v3-sep" aria-hidden>›</span><span className="v3-cur">전체 코드</span>
        </nav>
        <header className="v3-phead">
          <div className="v3-phead-l">
            <h1 className="v3-pname">전체 코드</h1>
            <span className="v3-countbadge">에러집 <b>{modelCnt.toLocaleString()}</b>건</span>
          </div>
        </header>
        {listLoading || !listRows ? <p className="v3-nores">코드 목록을 불러오는 중...</p> : (
          <>
            <div className="v3-tlist" style={{ '--cc': `${cc}px` } as CSSProperties}>
              <div className="v3-trow v3-thead" aria-hidden>
                <span className="v3-tcode">코드</span><span className="v3-ttitle">내용</span><span className="v3-trec">현장 기록</span>
              </div>
              {rows.slice(0, shown).map((r) => {
                const st = statMap[r.code_norm];
                const t = splitTitle(r.title)[0] || paras(r.cause)[0] || st?.cause || '제목 없음';
                const p = st && st.pool > 0 ? st.pct : 0;
                return (
                  <button key={r.id} type="button" className="v3-trow" onClick={() => openCode(r.code_norm)}>
                    <span className="v3-tcode">{r.code || r.code_norm}</span>
                    <span className="v3-ttitle">{t}</span>
                    <span className="v3-trec">
                      {st && st.pool > 0 ? (<><b>{p}%</b><span className="v3-tbar" aria-hidden><i style={{ width: `${p}%` }} /></span></>) : '—'}
                    </span>
                  </button>
                );
              })}
            </div>
            {shown < rows.length ? (
              <button type="button" className="v3-morebtn" onClick={() => setListN((v) => v + ALL_STEP)}>
                {ALL_STEP}개 더 보기 <span>· 남은 {(rows.length - shown).toLocaleString()}개</span>
              </button>
            ) : null}
            <p className="v3-tfoot">전체 {modelCnt.toLocaleString()}건 중 {shown.toLocaleString()}건 표시</p>
          </>
        )}
      </div>
    );
  })() : null;

  // ── 4단계 코드 상세 ──
  const detailView = (
    <div className="v3-view" data-view="detail">
      <nav className="v3-crumb" aria-label="이동 경로">
        <button type="button" className="v3-cback" onClick={hasBook ? goSearch : goModels}>
          <span aria-hidden>←</span> {hasBook ? `${mp.name || mLabel} 검색` : `${maker} 기록`}
        </button>
        <span className="v3-sep" aria-hidden>›</span><span className="v3-cur v3-mono">{picked?.code || code}</span>
      </nav>
      <article className="v3-doc">
        <header className="v3-doc-hd">
          <div className="v3-doc-code">{picked?.code || code}</div>
          {detailRows === null ? <p className="v3-dim">매뉴얼 불러오는 중...</p> : picked ? (
            <>
              <h1 className="v3-doc-title">{headTitle}</h1>
              {en ? <p className="v3-doc-en">{en}</p> : null}
            </>
          ) : null}
          <div className="v3-doc-badges">
            <span className="v3-badge">{maker}</span>
            <span className="v3-badge v3-mono">{hasBook ? mLabel : '기록만 · 에러집 없음'}</span>
            {hasBook ? (a && a.pool.length > 0
              ? <span className="v3-badge v3-rec">현장 기록 {pct(a.causes[0]?.count || 0, a.pool.length)}%</span>
              : <span className="v3-badge">현장 기록 없음</span>) : null}
            <Sev r={picked} />
          </div>
          {sibs.length > 0 && (
            <div className="v3-samechips">
              <span className="v3-sc-lb">같은 코드 · {sibs.length + 1}기종</span>
              <button type="button" className="v3-sc on" aria-pressed="true">{mp.name || mLabel}</button>
              {sibs.map((s) => (
                <button key={s.model || s.id} type="button" className="v3-sc" title={s.model || ''} onClick={() => switchModelSame(s.model || '')}>
                  {modelDisp(s.model || '')}
                </button>
              ))}
            </div>
          )}
        </header>

        {fallback ? <p className="v3-dim">{mLabel} 자료가 없어 같은 제조사 다른 모델 기준이에요.</p> : null}

        {answer && <AnswerCard basis={answer.basis} cause={answer.cause} meta={answer.meta} copyText={answer.copyText} />}

        {detailRows === null ? null : !picked ? (
          <p className="v3-nores">
            {!hasBook ? `${maker} 에러집은 아직 등록 전이에요. 과거 현장 기록만 검색돼요.` : '에러집에 없는 코드예요. 표기(예: 0035 / 35)를 확인해 보세요.'}
          </p>
        ) : (
          <>
            <section className="v3-sect">
              <h3>원인</h3>
              {cause.length > 0
                ? cause.map((t, i) => <p key={`c${i}`}>{t}</p>)
                : <p className="v3-dim">매뉴얼에 별도 원인 설명은 없어요 — 처리를 참고하세요.</p>}
            </section>
            <section className="v3-sect">
              <h3>처리</h3>
              {action.length > 0
                ? <ol className="v3-steps">{action.map((t, i) => <li key={`a${i}`}><span>{t}</span></li>)}</ol>
                : <p className="v3-dim">매뉴얼에 별도 조치 항목은 없어요.</p>}
            </section>
            {picked.note ? (
              <section className="v3-sect">
                <h3>비고</h3>
                <div className="v3-notebox"><NoteBlock text={picked.note} /></div>
              </section>
            ) : null}
          </>
        )}

        {/* 현장 처리 비율 — 기존 analyze 결과 그대로, 데이터 없으면 '현장 기록 없음' */}
        <section className="v3-sect v3-stats" aria-label="현장 처리 비율">
          <div className="v3-sec-h">
            <h3>현장 처리 비율</h3>
            {a && a.pool.length > 0 && (
              <span className="v3-sec-note">{lvText(a.level, detailModel)} 기준{a.level === 3 ? ' · 같은 제조사 기록이 부족해 넓혔어요' : ''}</span>
            )}
          </div>
          {!a ? <p className="v3-dim">기록을 불러오는 중...</p>
            : a.pool.length === 0 ? <p className="v3-dim">현장 기록 없음 — 이 코드로 처리한 기록이 아직 없어요.</p>
            : (
              <>
                <div className="v3-statgrid">
                  <div className="v3-stat">
                    <h4>자주 나온 원인</h4>
                    {a.causes.slice(0, 3).map((c, i) => brow(c.text, pct(c.count, a.pool.length), `c${i}`))}
                    {a.causes.length === 0 && <p className="v3-dim">기록된 원인이 없어요.</p>}
                  </div>
                  <div className="v3-stat">
                    <h4>주로 한 처리</h4>
                    {a.actions.slice(0, 3).map((x, i) => brow(x.text, pct(x.count, a.pool.length), `a${i}`))}
                    {a.actions.length === 0 && <p className="v3-dim">기록된 처리가 없어요.</p>}
                  </div>
                </div>
                {a.pool.length < 3 && <p className="v3-dim v3-dim-small">표본이 적어 비율은 참고용이에요.</p>}
              </>
            )}
        </section>

        {/* 현장 메모 — 전체 공유 · 익명 (기존 error_code_comments 그대로). 테이블 미생성(unavailable)이면 조용히 숨김 */}
        {cmtState !== 'unavailable' && (
          <section className="v3-sect v3-memos" aria-label="현장 메모">
            <div className="v3-sec-h">
              <h3>현장 메모{cmtState === 'ok' && comments.length > 0 && <span className="v3-ccount">{comments.length}</span>}</h3>
              <span className="v3-sec-note">전체 공유 · 익명</span>
            </div>
            {cmtState === 'loading' ? <p className="cmsg">코멘트를 불러오는 중...</p>
              : cmtState === 'error' ? <p className="cmsg">코멘트를 불러오지 못했어요.</p>
              : (
                <>
                  {comments.length === 0 ? (
                    <p className="cmsg">아직 현장 메모가 없어요. 아래 ‘✓ 처리 메모 남기기’로 첫 메모를 남겨 보세요.</p>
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
                  {cmtErr && !memoOpen && <p className="cerr">{cmtErr}</p>}
                </>
              )}
          </section>
        )}

        {/* 하단 고정 ✓ 처리 메모 남기기 */}
        {cmtState !== 'unavailable' && (
          <div className="v3-memobar">
            <button type="button" className="v3-cta" onClick={openMemo}>
              <span aria-hidden>✓</span> 처리 메모 남기기
            </button>
          </div>
        )}
      </article>
    </div>
  );

  let body: ReactNode;
  if (view === 'boot' || !cat) body = <p className="v3-loading">불러오는 중...</p>;
  else if (view === 'home') body = homeView;
  else if (view === 'models') body = modelsView;
  else if (view === 'reconly') body = reconlyView;
  else if (view === 'search') body = searchView;
  else if (view === 'all') body = allView;
  else body = detailView;

  // 키패드 후보 목록 (홈 → 통합 검색 결과 / 기종 검색 → 코드 결과)
  const kpCands: { key: string; code: string; title: string; sub: string; onPick: () => void }[] = keypad
    ? (kpTarget === 'q1'
      ? kpQ1Rows.slice(0, 4).map((r) => ({
        key: r.id, code: r.code || r.code_norm,
        title: splitTitle(r.title)[0] || paras(r.cause)[0] || '제목 없음',
        sub: `${r.maker}${r.model ? ` · ${modelDisp(r.model)}` : ''}`,
        onPick: () => openGlobal(r),
      }))
      : kpResults.out.slice(0, 4).map((e) => {
        const st = statMap[e.row.code_norm];
        return {
          key: e.row.id, code: e.row.code || e.row.code_norm,
          title: splitTitle(e.row.title)[0] || paras(e.row.cause)[0] || st?.cause || '제목 없음',
          sub: `${maker}${e.row.model ? ` · ${modelDisp(e.row.model)}` : ''} · ${st && st.pool > 0 ? `현장 ${st.pct}%` : '현장 기록 없음'}`,
          onPick: () => openCode(e.row.code_norm),
        };
      }))
    : [];

  return (
    <div className="lf-err es-v3">
      <PageHeader maxWidth={820} title="에러검색" />
      <div className="v3-wrap">{body}</div>

      <TabBar active="errorsearch" />

      {/* ── 코드 키패드 시트 (0–9 · A–F · ⌫ · 지움 · 찾기 · 62px) ── */}
      {keypad && (
        <Sheet title="코드 키패드" onClose={() => setKeypad(false)}>
          <div className="v3-kdisp">
            <span className={`v3-kbuf${kpBuf.trim() ? '' : ' empty'}`}>{kpBuf.trim() || '코드 입력'}</span>
            <span className="v3-khint">{kpBuf.trim() ? `후보 ${kpTarget === 'q1' ? kpQ1Rows.length : kpResults.out.length}개` : '장갑 낀 손·어두운 기계실용 큰 키'}</span>
          </div>
          {kpBuf.trim() ? (
            kpCands.length ? (
              <div className="v3-ksug">
                {kpCands.map((c) => (
                  <button key={c.key} type="button" onClick={c.onPick}>
                    <b>{c.code}</b>
                    <span>{c.title}<i>{c.sub}</i></span>
                  </button>
                ))}
              </div>
            ) : <p className="v3-knone">‘{kpBuf.trim()}’로 시작하는 코드가 없어요. 한 글자 지워 보세요.</p>
          ) : null}
          <div className="v3-keys" role="group" aria-label="코드 키패드">
            <button type="button" className="v3-key" onClick={() => kpPress('1')}>1</button>
            <button type="button" className="v3-key" onClick={() => kpPress('2')}>2</button>
            <button type="button" className="v3-key" onClick={() => kpPress('3')}>3</button>
            <button type="button" className="v3-key fn" onClick={() => kpPress('del')} aria-label="한 글자 지우기">⌫</button>
            <button type="button" className="v3-key" onClick={() => kpPress('4')}>4</button>
            <button type="button" className="v3-key" onClick={() => kpPress('5')}>5</button>
            <button type="button" className="v3-key" onClick={() => kpPress('6')}>6</button>
            <button type="button" className="v3-key fn" onClick={() => kpPress('clear')}>지움</button>
            <button type="button" className="v3-key" onClick={() => kpPress('7')}>7</button>
            <button type="button" className="v3-key" onClick={() => kpPress('8')}>8</button>
            <button type="button" className="v3-key" onClick={() => kpPress('9')}>9</button>
            <button type="button" className="v3-key" onClick={() => kpPress('A')}>A</button>
            <button type="button" className="v3-key" onClick={() => kpPress('B')}>B</button>
            <button type="button" className="v3-key" onClick={() => kpPress('C')}>C</button>
            <button type="button" className="v3-key" onClick={() => kpPress('D')}>D</button>
            <button type="button" className="v3-key" onClick={() => kpPress('E')}>E</button>
            <button type="button" className="v3-key" onClick={() => kpPress('F')}>F</button>
            <button type="button" className="v3-key" onClick={() => kpPress('0')}>0</button>
            <button type="button" className="v3-key ok" style={{ gridColumn: 'span 2' }} onClick={() => kpPress('ok')}>↵ 찾기</button>
          </div>
        </Sheet>
      )}

      {/* ── 처리 메모 남기기 시트 (기존 error_code_comments insert 그대로) ── */}
      {memoOpen && (
        <Sheet title="처리 메모 남기기"
          subtitle={`${picked?.code || code} · ${picked ? headTitle : '매뉴얼 없는 코드'} — 전체 공유 · 익명`}
          onClose={closeMemo}>
          <textarea className="v3-mtext" aria-label="처리 메모 내용" placeholder="현장에서 어떻게 처리했는지 남겨 주세요 (예: 1층 홀도어 접점 청소 후 정상)"
            value={memoText} maxLength={2000} rows={4}
            onChange={(e) => { setMemoText(e.target.value); if (memoErr) setMemoErr(''); }} />
          <div className="v3-mfoot">
            <span className="v3-mchar">{memoText.length}/2000</span>
            <button type="button" className="cbtn ghost" onClick={closeMemo} disabled={memoBusy}>취소</button>
            <button type="button" className="cbtn v3-save" onClick={submitMemo} disabled={memoBusy || !memoText.trim()}>{memoBusy ? '저장 중...' : '저장'}</button>
          </div>
          {memoErr && <p className="cerr">{memoErr}</p>}
          <p className="v3-mhint">전체 공유 · 익명으로 저장돼요.</p>
        </Sheet>
      )}

      {toast ? <div className="v3-toast" role="status">{toast}</div> : null}
    </div>
  );
}

export default function ErrorSearchPage() {
  return <ErrorSearchInner />;
}
