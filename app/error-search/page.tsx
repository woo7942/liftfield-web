'use client';

/**
 * app/error-search/page.tsx — 에러검색 v2 (B안 현장 워크벤치/스플릿 + 62px 코드 키패드 + 하단 고정 ✓ 처리 메모)
 *  - 기준 시안: work/ui-audit/error-search-v2-concepts (B안 골격 + C안 흡수 ①큰 코드 키패드 ②하단 고정 처리 메모)
 *    · 체크박스(0/3 진행 UI)는 넣지 않는다 — 에러 원인은 현장마다 다르기 때문(보스 지시)
 *    · 시안의 샘플 수치(%·익명 메모·심각도 예시값)는 쓰지 않고 100% 실DB/기존 로직 데이터만 표시
 *  - 좌측 목록: 제조사/기종 드롭다운(실제 error_code_book_catalog 건수) + 코드·증상 즉시 검색 + 실제 에러집 스크롤 목록
 *    · 코드 검색: 기존 표기 변형(variants) 그대로 — ER_… 보존 · 선행 0 패딩(1→001) · F3↔F3H · E35↔35
 *    · 증상(한글) 검색: error_code_book title/cause/action/note ilike (기존 방식 그대로)
 *    · 기록만 제조사: 에러집 없이 과거 현장 기록의 자주 나는 코드만 목록에 표시
 *  - 우측 상세: 코드·제목(한/영)·제조사/기종 배지·심각도·현장 기록 비율(데이터 있을 때만 / 없으면 '현장 기록 없음')
 *    · 먼저 확인(있을 때) · 원인 · 처리 · 비고([비코드…]·[추가/변형…]·[설명] 태그 보존) · 현장 처리 비율(faultAnalysis.analyze 그대로)
 *    · 현장 메모: 기존 error_code_comments 저장 API 그대로(전체 공유·익명 · 수정/삭제는 내 글/슈퍼관리자)
 *  - 키패드: 62px 터치 타깃 0–9 · A–F · ⌫ · 지움 · 찾기. 검색창(query)과 양방향 연동 → 치는 즉시 후보 코드 표시
 *  - 하단 고정 '✓ 처리 메모 남기기' → 바텀시트에서 저장(빈 메모 저장 방지 · 성공 시 현장 메모 목록 즉시 갱신)
 *  - 폴드7 펼침(≥680px)·PC: 목록↔상세 동시 노출(행 클릭 시 페이지 이동 0회) / 폰(390px): 목록↔상세 1탭 전환(← 목록)
 *  - DB·스키마·API·faultAnalysis 변경 0건 — 기존 테이블 조회와 기존 insert/update/delete 만 사용
 */

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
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
/** 목록용 가벼운 행 (본문 cause/action/note 없이 목록·검색에 필요한 컬럼만) */
interface ListRow {
  id: string; maker: string; model: string | null; code: string; code_norm: string;
  title: string | null; cause?: string | null; severity: string | null;
}
type Catalog = Record<string, { total: number; models: { model: string; cnt: number }[] }>;
type RowStat = { pool: number; pct: number; cause: string };

// 다른 제조사에 포함된 제조사 (칩에서 빼고 기록도 합쳐서 집계)
const MAKER_MERGE: Record<string, string> = { '동양': '티케이' };
const PICK_MAKERS = MAKERS.filter((m) => !MAKER_MERGE[m]);
const mergeMaker = (m?: string | null) => { const n = normalizeMaker(m); return MAKER_MERGE[n] || n; };

const LS_KEY = 'lf.errsearch.v2';
// 에러집 보유 제조사 순서 (티케이 · 현대 · 오티스 · 삼일엘텍)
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
const isJunk = (r: { code_norm: string }) => /^\d+N$/.test(r.code_norm);
const paras = (s?: string | null) => (s || '').split('‖').map((p) => p.replace(/\s*\/\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
const splitTitle = (t?: string | null): [string, string] => {
  const p = (t || '').split(/\s\/\s/);
  return p.length > 1 ? [p.slice(1).join(' / ').replace(/^-\s*/, ''), p[0]] : [t || '', ''];
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
// 받침 유무에 따른 조사 (미쓰비시는 / 현대는 / 티케이는 …)
const josa = (w: string, withBatchim: string, withoutBatchim: string) => {
  const c = (w || '').trim().slice(-1).charCodeAt(0);
  return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 !== 0 ? withBatchim : withoutBatchim;
};

/** 목록 코드 매칭 점수 — 0: 정확(변형 포함) · 1: 접두 · 2: 포함 · -1: 불일치 */
const matchCode = (codeNorm: string, tok: string): number => {
  const cn = (codeNorm || '').toUpperCase();
  const t = tok.toUpperCase();
  if (!cn || !t) return -1;
  const vs = variants(t);
  if (vs.includes(cn)) return 0;
  if (vs.some((v) => cn.startsWith(v)) || cn.startsWith(t)) return 1;
  if (t.length >= 2 && cn.includes(t)) return 2;
  return -1;
};

const LIST_COLS = 'id, maker, model, code, code_norm, title, cause, severity';
const LIST_PAGE = 1000;    // Supabase 기본 max rows(1000)에 맞춰 range 페이지네이션
const LIST_CAP = 3000;
const ROW_CHUNK = 150;     // 목록은 150행씩 그리고 '더 보기'로 이어서 표시 (1,194행 DOM 부담 방지)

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

function loadLS(): { maker?: string; model?: string } {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
}
function saveLS(p: object) { try { localStorage.setItem(LS_KEY, JSON.stringify({ ...loadLS(), ...p })); } catch {} }

function Sev({ r }: { r?: BookRow | ListRow | null }) {
  if (r?.severity === '운행정지') return <span className="sev stop">운행정지</span>;
  if (r?.severity === '경고') return <span className="sev warn">경고</span>;
  return null;
}

/** 바텀시트/모달 — role="dialog", Esc·배경·닫기 버튼으로 닫힘 */
function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // 모바일 뒤로가기: 열려 있는 시트만 닫는다(키패드 · 처리 메모 시트 공통)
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

/** 비고 — [비코드: …] · [추가/변형 항목 …] · [설명] 태그를 굵게 분리해 보여 준다 */
function NoteBlock({ text }: { text: string }) {
  const segs = text.split(/(?=\[(?:비코드|추가\/변형|설명)[^\]]*\])/).map((s) => s.trim()).filter(Boolean);
  return (
    <div className="es-note" aria-label="비고">
      {segs.map((s, i) => {
        const m = /^(\[[^\]]+\])\s*([\s\S]*)$/.exec(s);
        return m
          ? <p key={i}><b>{m[1]}</b>{m[2]}</p>
          : <p key={i}>{s}</p>;
      })}
    </div>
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
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(() => splitCodes(params.get('code') || '')[0] || '');
  const [selModel, setSelModel] = useState(params.get('model') || '');
  const [pickModel, setPickModel] = useState(params.get('model') || '');
  const [detailOpen, setDetailOpen] = useState(false);   // 폰 목록↔상세 1탭 전환
  const [menu, setMenu] = useState<'maker' | 'model' | null>(null);
  const [keypad, setKeypad] = useState(false);
  const [memoOpen, setMemoOpen] = useState(false);

  const [listRows, setListRows] = useState<ListRow[] | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [chunk, setChunk] = useState(ROW_CHUNK);
  const [symptomRows, setSymptomRows] = useState<ListRow[] | null>(null);
  const [symptomLoading, setSymptomLoading] = useState(false);
  const [detailRows, setDetailRows] = useState<BookRow[] | null>(null);

  // 코멘트/메모 상태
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

  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1900);
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const inputRef = useRef<HTMLInputElement>(null);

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
    if (sel) q.set('code', sel);
    window.history.replaceState(null, '', `/error-search${q.toString() ? `?${q}` : ''}`);
    if (maker) saveLS({ maker, model });
  }, [maker, model, sel]);

  // ── 에러집 목록: 현재 제조사·기종의 실제 코드 (Supabase max rows 1000 → range 페이지네이션) ──
  useEffect(() => {
    if (!maker || !cat) return;
    if (!cat[maker]) { setListRows([]); setListLoading(false); return; }
    let alive = true;
    setListRows(null); setListLoading(true);
    (async () => {
      let out: ListRow[] = [];
      try {
        for (let from = 0; from < LIST_CAP; from += LIST_PAGE) {
          let base = supabase.from('error_code_book').select(LIST_COLS).eq('maker', maker);
          if (model) base = base.eq('model', model);
          const { data, error } = await base.order('code_norm', { ascending: true }).range(from, from + LIST_PAGE - 1);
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
      // 기종 순서(카탈로그 순) → 코드 자연 정렬
      const order: Record<string, number> = {};
      (cat[maker]?.models || []).forEach((x, i) => { order[x.model || ''] = i; });
      out.sort((a, b) => {
        const oa = order[a.model || ''] ?? 99, ob = order[b.model || ''] ?? 99;
        if (oa !== ob) return oa - ob;
        return (a.code_norm || '').localeCompare(b.code_norm || '', 'en', { numeric: true });
      });
      setListRows(out);
      setListLoading(false);
    })();
    return () => { alive = false; };
  }, [maker, model, cat]);

  const hasBook = !!cat?.[maker];

  // ── 검색어 분류 ──
  //  · 코드 검색: 기존 isCodeLike(에러/코드/번 등 제거 후 코드만) + 키패드 입력(0–9 A–F 최대 8자)
  //  · 증상 검색: 2자 이상 + 코드가 아닌 말 → error_code_book title/cause/action/note ilike
  const word = query.trim();
  const hasHangul = /[\uAC00-\uD7A3]/.test(word);
  const codeLike = !!word && (isCodeLike(word) || (!hasHangul && /^[0-9A-F]{1,8}$/i.test(word)));
  const symptomMode = word.length >= 2 && !codeLike;
  const upper = word.toUpperCase();

  // 증상(한글)으로 매뉴얼 검색 — 기존 방식 그대로
  useEffect(() => {
    if (!symptomMode || !maker || !hasBook) { setSymptomRows(null); setSymptomLoading(false); return; }
    let alive = true;
    setSymptomLoading(true);
    const t = setTimeout(async () => {
      const w = word.replace(/[(),*%\\]/g, ' ').trim();
      if (!w) { if (alive) { setSymptomRows([]); setSymptomLoading(false); } return; }
      let base = supabase.from('error_code_book').select(LIST_COLS).eq('maker', maker)
        .or(['title', 'cause', 'action', 'note'].map((c) => `${c}.ilike.*${w}*`).join(','));
      if (model) base = base.eq('model', model);
      const { data, error } = await base.limit(40);
      if (!alive) return;
      if (error) console.warn('[에러집] 증상 검색 실패:', error.message);
      setSymptomRows(((data || []) as unknown as ListRow[]).filter((r) => !isJunk(r)));
      setSymptomLoading(false);
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [word, symptomMode, maker, model, hasBook]);

  // 기록만 제조사 — 과거 현장 기록의 자주 나는 코드(최대 20)
  const recOnlyRows = useMemo<ListRow[]>(() => {
    if (!recs || !maker || hasBook) return [];
    const cnt: Record<string, number> = {};
    recs.forEach((r) => {
      if (r.maker !== maker) return;
      (r.error_codes || []).forEach((c) => { const k = normCode(c); if (k) cnt[k] = (cnt[k] || 0) + 1; });
    });
    return Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 20)
      .map(([code]) => ({ id: `rec-${code}`, maker, model: null, code, code_norm: code, title: null, severity: null }));
  }, [recs, maker, hasBook]);

  // 목록 행별 현장 기록 비율 — 상세 analyze() 와 같은 기준(기종 2건 이상 → 기종, 아니면 제조사 전체)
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
      const keys = parseCodes(variants(cn));
      const seen = new Set<string>(); const pool: FaultRow[] = [];
      keys.forEach((k) => (map.get(k) || []).forEach((r) => { if (!seen.has(r.id)) { seen.add(r.id); pool.push(r); } }));
      return pool;
    };
    const codes = new Set<string>();
    (listRows || []).forEach((r) => codes.add(r.code_norm));
    (symptomRows || []).forEach((r) => codes.add(r.code_norm));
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
  }, [buckets, listRows, symptomRows, recOnlyRows, model]);

  // ── 목록에 표시할 코드 (검색 필터 적용) ──
  const displayed = useMemo<ListRow[]>(() => {
    if (!hasBook) {
      if (!word) return recOnlyRows;
      if (codeLike) {
        const toks = splitCodes(word).length ? splitCodes(word) : [upper];
        const scored: { r: ListRow; s: number; i: number }[] = [];
        recOnlyRows.forEach((r, i) => {
          let best = -1;
          toks.forEach((t) => { const sc = matchCode(r.code_norm, t); if (sc >= 0 && (best < 0 || sc < best)) best = sc; });
          if (best >= 0) scored.push({ r, s: best, i });
        });
        scored.sort((a, b) => a.s - b.s || a.i - b.i);
        return scored.map((x) => x.r);
      }
      const lw = word.toLowerCase();
      return recOnlyRows.filter((r) => r.code_norm.includes(upper) || (r.title || '').toLowerCase().includes(lw) || ((statMap[r.code_norm]?.cause || '').toLowerCase().includes(lw)));
    }
    if (symptomMode) return symptomRows || [];
    if (!listRows) return [];
    if (!word) return listRows;
    if (codeLike) {
      const parsed = splitCodes(word);
      const toks = parsed.length ? parsed : [upper];
      const scored: { r: ListRow; s: number; i: number }[] = [];
      listRows.forEach((r, i) => {
        let best = -1;
        toks.forEach((t) => { const sc = matchCode(r.code_norm, t); if (sc >= 0 && (best < 0 || sc < best)) best = sc; });
        if (best >= 0) scored.push({ r, s: best, i });
      });
      scored.sort((a, b) => a.s - b.s || a.i - b.i);
      return scored.map((x) => x.r);
    }
    const lw = word.toLowerCase();
    return listRows.filter((r) => r.code_norm.includes(upper) || (r.title || '').toLowerCase().includes(lw));
  }, [hasBook, word, codeLike, symptomMode, symptomRows, listRows, recOnlyRows, upper, statMap]);

  useEffect(() => { setChunk(ROW_CHUNK); }, [maker, model, word, symptomMode]);
  const shownRows = displayed.slice(0, chunk);

  // ── 선택 코드 상세 (매뉴얼 원문) — 제조사 안 전체 기종에서 variants 매칭 (기존 방식 그대로) ──
  useEffect(() => {
    if (!sel || !maker) { setDetailRows(null); return; }
    let alive = true;
    setDetailRows(null);
    (async () => {
      const { data, error } = await supabase.from('error_code_book').select('*')
        .eq('maker', maker).in('code_norm', variants(sel)).limit(300);
      if (!alive) return;
      if (error) console.warn('[에러집] 매뉴얼 조회 실패:', error.message);
      setDetailRows(((data || []) as BookRow[]).filter((r) => !isJunk(r)));
    })();
    return () => { alive = false; };
  }, [sel, maker]);

  const detail = detailRows || [];
  const picked = detail.find((r) => (r.model || '') === (pickModel || ''))
    || detail.find((r) => (r.model || '') === (selModel || ''))
    || detail[0] || null;
  const pickedModel = picked?.model || '';
  const detailModel = pickedModel || selModel || '';

  // 선택이 바뀌면 코멘트 다시 불러오기
  useEffect(() => {
    if (!sel || !maker) { setComments([]); setCmtState('loading'); return; }
    let alive = true;
    setCmtState('loading'); setCmtErr('');
    setComments([]); setEditId(null); setEditText('');
    (async () => {
      try {
        const { data, error } = await supabase.from('error_code_comments')
          .select(COMMENT_COLS)
          .eq('maker', maker)
          .in('code_norm', variants(sel))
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
  }, [sel, maker]);

  const reloadComments = async () => {
    if (!sel || !maker) return;
    try {
      const { data, error } = await supabase.from('error_code_comments')
        .select(COMMENT_COLS)
        .eq('maker', maker)
        .in('code_norm', variants(sel))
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

  // ── 상세 분석: 기존 faultAnalysis.analyze 그대로 ──
  const a = useMemo(
    () => (recs && sel ? analyze(recs, { codes: variants(sel), maker, model: detailModel }) : null),
    [recs, sel, maker, detailModel],
  );

  const lvText = (lv: number, md: string) => (lv === 1 ? `${maker} ${md || '전체 모델'}` : lv === 2 ? `${maker} 전체 모델` : '전체 제조사');

  const answer = useMemo(() => {
    if (!a || a.pool.length < 2) return null;
    const c = a.causes[0];
    if (!c) return null;
    const p = pct(c.count, a.pool.length);
    const basis = lvText(a.level, detailModel);
    const act = a.actions[0]?.text;
    const meta = (<>원인 {p}%{act && <> · 주로 <b>{cleanAction(act)}</b></>}</>);
    const title = picked ? (splitTitle(picked.title)[0] || c.text) : '';
    const copyText = `[${sel}] ${title ? `${title} ` : ''}(${basis}) — 원인: ${c.text} (${p}%)${act ? ` / 처리: ${cleanAction(act)}` : ''}`;
    return { basis, cause: c.text, meta, copyText };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a, sel, picked, detailModel, maker]);

  const [ko, en] = splitTitle(picked?.title);
  const cause = paras(picked?.cause);
  const action = paras(picked?.action);
  // 제목이 비어 있는 코드(현대 WBVF ER_… 등)는 실제 원인 첫 줄을 제목으로 보여 준다
  const headTitle = ko || cause[0] || '제목 없음';
  const fallback = !!model && !!picked && (picked.model || '') !== model;

  // ── 선택 / 이동 ──
  const selectCode = (code: string, md: string, open = true) => {
    setSel(code); setSelModel(md || ''); setPickModel(md || '');
    setCmtErr('');
    if (open) setDetailOpen(true);
    setMenu(null);
  };
  // 목록 첫 행 자동 선택 (PC·폴드 스플릿에서 우측 상세가 비지 않게 · 폰은 목록 유지)
  useEffect(() => {
    if (sel || listLoading || symptomMode || !hasBook || !displayed.length) return;
    const first = displayed[0];
    setSel(first.code_norm); setSelModel(first.model || ''); setPickModel(first.model || '');
  }, [displayed, sel, listLoading, symptomMode, hasBook]);

  // 제조사/기종을 바꾸면 이전 목록을 즉시 비운다 — 새 목록이 오기 전 옛 목록의 첫 코드가 자동 선택되는 경쟁 방지
  const resetListForFilter = () => { setListRows(null); setListLoading(true); setSymptomRows(null); };
  const pickMaker2 = (m: string) => {
    setMaker(m); setModel(''); setQuery(''); setSel(''); setSelModel(''); setPickModel('');
    resetListForFilter();
    setDetailOpen(false); setMenu(null);
  };
  const pickModel2 = (m: string) => {
    setModel(m); setQuery(''); setSel(''); setSelModel(''); setPickModel('');
    resetListForFilter();
    setDetailOpen(false); setMenu(null);
  };
  const clearQuery = () => { setQuery(''); inputRef.current?.focus(); };

  // 현재 목록에서 첫 후보 선택 (찾기 · Enter 공용). 목록 밖이면 코드 토큰으로 제조사 전체 조회
  const findTop = () => {
    const w = query.trim();
    if (!w) return false;
    const first = displayed[0];
    if (first) { selectCode(first.code_norm, first.model || ''); return true; }
    const parsed = splitCodes(w);
    const toks = parsed.length ? parsed : (isCodeLike(w) || (/^[0-9A-F]{1,8}$/i.test(w)) ? [w.toUpperCase()] : []);
    if (toks.length) { selectCode(toks[0], ''); return true; }
    return false;
  };

  // 키패드 키 입력 — 검색창(query)과 같은 상태를 양방향으로 공유
  const keyPress = (k: string) => {
    if (k === 'del') { setQuery((q) => q.slice(0, -1)); return; }
    if (k === 'clear') { setQuery(''); return; }
    if (k === 'ok') {
      const w = query.trim();
      if (!w) return;
      if (displayed[0]) { selectCode(displayed[0].code_norm, displayed[0].model || ''); setKeypad(false); return; }
      const parsed = splitCodes(w);
      const toks = parsed.length ? parsed : [w.toUpperCase()];
      if (isCodeLike(w) || /^[0-9A-F]{1,8}$/i.test(w)) { selectCode(toks[0], ''); setKeypad(false); }
      return;
    }
    if (!/^[0-9A-F]$/.test(k)) return;
    setQuery((q) => (q.length >= 8 ? q : q + k));
  };
  const openKeypad = () => {
    const w = query.trim();
    if (w && !codeLike) setQuery('');   // 한글 증상 검색어는 키패드용 입력이 아님
    setMenu(null); setKeypad(true);
  };

  // 키패드 열림 중 물리 키보드 0–9 A–F · ⌫ · Enter
  useEffect(() => {
    if (!keypad) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.tagName === 'TEXTAREA') return;
      if (e.key === 'Escape') return;   // Sheet 가 닫음
      if (/^[0-9a-fA-F]$/.test(e.key)) { e.preventDefault(); keyPress(e.key.toUpperCase()); return; }
      if (e.key === 'Backspace') { e.preventDefault(); keyPress('del'); return; }
      if (e.key === 'Enter') { e.preventDefault(); keyPress('ok'); return; }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keypad, query, displayed, hasBook, maker]);

  // '/' · ⌘K/Ctrl+K 검색 포커스 · Esc 메뉴 닫기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); inputRef.current?.focus(); return; }
      if (e.key === '/' && !typing && !keypad && !memoOpen) { e.preventDefault(); inputRef.current?.focus(); return; }
      if (e.key === 'Escape' && menu) { setMenu(null); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu, keypad, memoOpen]);

  // ── 처리 메모 저장 (기존 error_code_comments insert API 그대로) ──
  const writeCodeNorm = picked?.code_norm || detail[0]?.code_norm || normCode(sel);
  const openMemo = () => { setMemoText(''); setMemoErr(''); setMemoOpen(true); };
  const closeMemo = () => { if (memoBusy) return; setMemoOpen(false); setMemoErr(''); };

  const submitMemo = async () => {
    const body = memoText.trim();
    if (!body || memoBusy || !sel || !maker) return;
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

  // ── 표시용 값 ──
  const bookMakers = useMemo(() => PICK_MAKERS.filter((m) => !!cat?.[m]).sort((a, b) => {
    const pa = MAKER_PREF[a] ?? 99, pb = MAKER_PREF[b] ?? 99;
    return pa - pb || (cat?.[b]?.total || 0) - (cat?.[a]?.total || 0);
  }), [cat]);
  const recordMakers = useMemo(() => PICK_MAKERS.filter((m) => !cat?.[m]), [cat]);
  const bookCount = cat?.[maker]
    ? (model ? (cat[maker].models.find((x) => x.model === model)?.cnt ?? cat[maker].total) : cat[maker].total)
    : 0;
  const modelBtnLabel = model ? (() => { const mp = modelParts(model); return mp.badge ? `${mp.name} ${mp.badge}` : mp.name; })() : '전체 모델';
  const eyebrow = `${maker || '제조사'} · ${model || '전체 모델'}`;

  // 키보드 포커스용: 컴포저블
  const kCands = keypad ? displayed.slice(0, 4) : [];
  const rowPctText = (st?: RowStat) => (st && st.pool > 0 ? `${st.pct}%` : '기록 없음');

  const rowButton = (r: ListRow, i?: number) => {
    const on = (r.code_norm === sel) && (!r.model || !pickedModel ? true : (r.model || '') === pickedModel || detail.length < 2);
    const st = statMap[r.code_norm];
    // 제목이 비어 있는 코드(현대 WBVF ER_…)는 매뉴얼 원인 첫 줄을 제목 자리에 보여 준다
    const t = splitTitle(r.title)[0] || paras(r.cause)[0] || st?.cause || (hasBook ? '제목 없음' : '원인 미기재');
    return (
      <button key={r.id || `${r.code_norm}-${i}`} type="button" role="option" aria-selected={on}
        className={`es-row${on ? ' on' : ''}`}
        onClick={() => selectCode(r.code_norm, r.model || '')}>
        <span className="es-rtop">
          <span className="es-rcode">{r.code || r.code_norm}</span>
          <span className="es-rpct">{rowPctText(st)}</span>
        </span>
        <span className="es-rtitle">{t}</span>
        {!model && r.model ? <span className="es-rmodel">{r.model}</span> : null}
        {st && st.pool > 0 ? <span className="es-rbar" aria-hidden><i style={{ width: `${st.pct}%` }} /></span> : null}
      </button>
    );
  };

  const emptyBlock = (
    <div className="es-empty">
      <b>‘{word}’ 검색 결과가 없어요</b>
      코드는 숫자·영문, 증상은 한글로 검색할 수 있어요.
      {codeLike && word.length >= 3 && !symptomMode ? <><br />다른 기종에 있을 수 있어요 — 기종을 ‘전체 모델’로 바꿔 보세요.</> : null}
      <br /><button type="button" className="es-reset" onClick={clearQuery}>검색어 지우기</button>
    </div>
  );

  let listBody: ReactNode;
  if (!hasBook) {
    if (!cat || !recs) listBody = <p className="es-empty">기록을 불러오는 중...</p>;
    else if (!recOnlyRows.length) {
      listBody = (
        <div className="es-empty">
          <b>{maker} 에러집은 아직 등록 전이에요</b>
          {maker}{josa(maker, '은', '는')} 에러집 없이 과거 현장 기록만 검색돼요. 이 제조사로 등록된 현장 기록이 아직 없어요.
        </div>
      );
    } else if (!displayed.length) listBody = emptyBlock;
    else listBody = <>{shownRows.map((r, i) => rowButton(r, i))}{displayed.length > chunk ? <button type="button" className="es-more" onClick={() => setChunk((v) => v + ROW_CHUNK)}>더 보기 · 남은 {displayed.length - chunk}건</button> : null}</>;
  } else if (symptomMode) {
    if (symptomLoading) listBody = <p className="es-empty">‘{word}’ 증상을 찾는 중...</p>;
    else if (!displayed.length) listBody = emptyBlock;
    else listBody = <>{shownRows.map((r, i) => rowButton(r, i))}{displayed.length > chunk ? <button type="button" className="es-more" onClick={() => setChunk((v) => v + ROW_CHUNK)}>더 보기 · 남은 {displayed.length - chunk}건</button> : null}</>;
  } else if (listLoading || !listRows) {
    listBody = <p className="es-empty">코드 목록을 불러오는 중...</p>;
  } else if (!displayed.length) {
    listBody = emptyBlock;
  } else {
    listBody = <>{shownRows.map((r, i) => rowButton(r, i))}{displayed.length > chunk ? <button type="button" className="es-more" onClick={() => setChunk((v) => v + ROW_CHUNK)}>더 보기 · 남은 {displayed.length - chunk}건</button> : null}</>;
  }

  const listCountLabel = !hasBook ? '코드' : symptomMode ? '증상 결과' : word ? '검색 결과' : '코드';
  const listCount = (hasBook && symptomMode && symptomLoading) ? '…' : displayed.length.toLocaleString();

  return (
    <div className="lf-err es-v2">
      <PageHeader maxWidth={1360} title="에러검색" eyebrow={eyebrow} />
      <div className={`es-shell${detailOpen ? ' detail-open' : ''}`}>
        {/* 상단 툴바 — 제조사/기종 드롭다운 2개 + 에러집 건수 */}
        <div className="es-bar">
          <div className="es-selbtns">
            <button type="button" className="es-selbtn" aria-haspopup="menu" aria-expanded={menu === 'maker'} aria-label="제조사 선택"
              onClick={() => setMenu((m) => (m === 'maker' ? null : 'maker'))}>
              <span className="es-sel-lb">{maker || '제조사'}</span><i className="es-car" aria-hidden>▾</i>
            </button>
            <button type="button" className="es-selbtn es-modelbtn" aria-haspopup="menu" aria-expanded={menu === 'model'} aria-label="기종 선택" title={hasBook ? modelBtnLabel : undefined}
              disabled={!hasBook} onClick={() => setMenu((m) => (m === 'model' ? null : 'model'))}>
              <span className="es-sel-lb">{hasBook ? modelBtnLabel : '기종 없음'}</span><i className="es-car" aria-hidden>▾</i>
            </button>
          </div>
          <span className="es-cnt">
            {hasBook ? <>에러집 <b>{bookCount.toLocaleString()}</b>건</> : <>에러집 <b>없음</b> · 기록만</>}
          </span>
          {menu && <div className="es-mask" onClick={() => setMenu(null)} />}
          {menu === 'maker' && cat && (
            <div className="es-menu" role="menu" aria-label="제조사 목록">
              <div className="es-mt2">에러집 보유 · {bookMakers.length}개사</div>
              {bookMakers.map((m) => (
                <button key={m} type="button" role="menuitemradio" aria-checked={maker === m}
                  className={`es-mopt${maker === m ? ' on' : ''}`} onClick={() => pickMaker2(m)}>
                  <span>{m}</span><b>{cat[m].total.toLocaleString()}</b>
                </button>
              ))}
              {recordMakers.length > 0 && <div className="es-mt2">기타 · 현장 기록 전용</div>}
              {recordMakers.map((m) => (
                <button key={m} type="button" role="menuitemradio" aria-checked={maker === m}
                  className={`es-mopt rec${maker === m ? ' on' : ''}`} onClick={() => pickMaker2(m)}>
                  <span>{m}</span><b>기록만</b>
                </button>
              ))}
            </div>
          )}
          {menu === 'model' && cat?.[maker] && (
            <div className="es-menu" role="menu" aria-label="기종 목록">
              <div className="es-mt2">기종 — {maker}</div>
              <button type="button" role="menuitemradio" aria-checked={!model}
                className={`es-mopt${!model ? ' on' : ''}`} onClick={() => pickModel2('')}>
                <span>전체 모델</span><b>{cat[maker].total.toLocaleString()}</b>
              </button>
              {cat[maker].models.map((x) => {
                const mp = modelParts(x.model || '');
                const label = x.model || '공통';
                const shown = mp.badge ? `${mp.name} ${mp.badge}` : mp.name;
                return (
                  <button key={label} type="button" role="menuitemradio" aria-checked={model === x.model}
                    className={`es-mopt${model === x.model ? ' on' : ''}`} onClick={() => pickModel2(x.model)} title={label}>
                    <span>{shown || label}</span><b>{x.cnt.toLocaleString()}</b>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="es-body">
          {/* ── 좌측: 코드 목록 ── */}
          <aside className="es-list" aria-label="코드 목록">
            <div className="es-searchwrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></svg>
              <input ref={inputRef} className="es-input" value={query} enterKeyHint="search" autoComplete="off" spellCheck={false}
                aria-label="코드·증상 검색" placeholder="코드·증상 검색"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') { e.preventDefault(); findTop(); }
                  else if (e.key === 'Escape') { if (query) setQuery(''); else inputRef.current?.blur(); }
                }} />
              {query ? (
                <button type="button" className="es-clr" aria-label="검색어 지우기" onClick={clearQuery}>✕</button>
              ) : <kbd className="es-kbd" aria-hidden>/</kbd>}
              <button type="button" className="es-keybtn" aria-haspopup="dialog" aria-label="코드 키패드 열기" onClick={openKeypad}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h.01M11 14h.01M15 14h.01M18 14h.01" /></svg>
                키패드
              </button>
            </div>
            <div className="es-listmeta">
              <span>{listCountLabel} <b>{listCount}</b>건 표시</span>
              <span>{hasBook ? <>에러집 <b>{bookCount.toLocaleString()}</b>건</> : <>에러집 <b>없음</b></>}</span>
            </div>
            <div className="es-rows" role="listbox" aria-label="에러 코드">
              {listBody}
            </div>
          </aside>

          {/* ── 우측: 선택 코드 상세 ── */}
          <main className="es-detail" aria-label="코드 상세">
            <button type="button" className="es-back" onClick={() => setDetailOpen(false)}><span aria-hidden>←</span> 목록</button>
            {!sel ? (
              <p className="es-ptless">왼쪽 목록에서 코드를 고르면 여기에 원인·처리가 바로 보여요.<br />코드를 검색하거나 키패드로 입력해도 돼요.</p>
            ) : (
              <article className="es-doc">
                <div className="es-dhead">
                  <div className="es-dtop">
                    <span className="es-dcode">{picked?.code || sel}</span>
                    <Sev r={picked} />
                  </div>
                  {detailRows === null ? <p className="es-loading">매뉴얼 불러오는 중...</p>
                    : picked ? (<><h2 className="es-dtitle">{headTitle}</h2>{en ? <p className="es-den">{en}</p> : null}</>) : null}
                  <div className="es-tags">
                    <span className="es-tag">{maker}</span>
                    <span className="es-tag mono">{pickedModel || '기종 공통'}</span>
                    {a && a.pool.length > 0
                      ? <span className="es-tag">현장 기록 {pct(a.causes[0]?.count || 0, a.pool.length)}%</span>
                      : <span className="es-tag">현장 기록 없음</span>}
                  </div>
                </div>

                {fallback && <p className="es-fb">{model} 자료가 없어 같은 제조사 다른 모델 기준이에요.</p>}

                {detail.length > 1 && (
                  <div className="es-mms" role="group" aria-label="기종별 매뉴얼">
                    <span className="es-mms-t">기종별 매뉴얼 · {detail.length}종</span>
                    {detail.map((r) => {
                      const label = r.model || '공통';
                      const on = (r.model || '') === (picked?.model || '');
                      return (
                        <button key={r.id} type="button" className={`es-mchip${on ? ' on' : ''}`} aria-pressed={on}
                          title={label} onClick={() => setPickModel(r.model || '')}>{label}</button>
                      );
                    })}
                  </div>
                )}

                {answer && <AnswerCard basis={answer.basis} cause={answer.cause} meta={answer.meta} copyText={answer.copyText} />}

                {detailRows === null ? null : !picked ? (
                  <p className="es-miss">
                    {!hasBook ? `${maker} 에러집은 아직 등록 전이에요. 과거 현장 기록만 검색돼요.` : '에러집에 없는 코드예요. 표기(예: 0035 / 35)를 확인해 보세요.'}
                  </p>
                ) : (
                  <>
                    <div className="es-cols">
                      <section className="es-sect">
                        <h3>원인</h3>
                        {cause.length > 0
                          ? cause.map((t, i) => <p key={'c' + i}>{t}</p>)
                          : <p className="es-muted">매뉴얼에 별도 원인 설명은 없어요 — 처리를 참고하세요.</p>}
                      </section>
                      <section className="es-sect">
                        <h3>처리</h3>
                        {action.length > 0
                          ? <ol className="es-ol">{action.map((t, i) => <li key={'a' + i}><span>{t}</span></li>)}</ol>
                          : <p className="es-muted">매뉴얼에 별도 조치 항목은 없어요.</p>}
                      </section>
                    </div>
                    {picked.note ? <NoteBlock text={picked.note} /> : null}
                  </>
                )}

                {/* 현장 처리 비율 — 기존 analyze 결과 그대로, 데이터 없으면 '현장 기록 없음' */}
                <section className="es-stats" aria-label="현장 처리 비율">
                  <div className="es-secthead">
                    <h3>현장 처리 비율</h3>
                    {a && a.pool.length > 0 && (
                      <span className="es-ssub">{lvText(a.level, detailModel)} 기준{a.level === 3 ? ' · 같은 제조사 기록이 부족해 넓혔어요' : ''}</span>
                    )}
                  </div>
                  {!a ? <p className="es-muted">기록을 불러오는 중...</p>
                    : a.pool.length === 0 ? <p className="es-muted">현장 기록 없음 — 이 코드로 처리한 기록이 아직 없어요.</p>
                    : (
                      <>
                        <div className="es-statgrid">
                          <div className="es-stat">
                            <h4>자주 나온 원인</h4>
                            {a.causes.slice(0, 3).map((c, i) => {
                              const p = pct(c.count, a.pool.length);
                              return (
                                <div key={i} className="es-brow">
                                  <span className="es-bl">{c.text}</span>
                                  <span className="es-bp">{p}%</span>
                                  <span className="es-pbar" aria-hidden><i style={{ width: `${p}%` }} /></span>
                                </div>
                              );
                            })}
                            {a.causes.length === 0 && <p className="es-muted">기록된 원인이 없어요.</p>}
                          </div>
                          <div className="es-stat">
                            <h4>주로 한 처리</h4>
                            {a.actions.slice(0, 3).map((x, i) => {
                              const p = pct(x.count, a.pool.length);
                              return (
                                <div key={i} className="es-brow">
                                  <span className="es-bl">{x.text}</span>
                                  <span className="es-bp">{p}%</span>
                                  <span className="es-pbar" aria-hidden><i style={{ width: `${p}%` }} /></span>
                                </div>
                              );
                            })}
                            {a.actions.length === 0 && <p className="es-muted">기록된 처리가 없어요.</p>}
                          </div>
                        </div>
                        {a.pool.length < 3 && <p className="es-muted">표본이 적어 비율은 참고용이에요.</p>}
                      </>
                    )}
                </section>

                {/* 현장 메모 — 전체 공유 · 익명 (기존 error_code_comments 그대로). 테이블 미생성(unavailable)이면 조용히 숨김 */}
                {cmtState !== 'unavailable' && (
                  <section className="es-memo" aria-label="현장 메모">
                    <div className="es-secthead">
                      <h3>현장 메모 {cmtState === 'ok' && comments.length > 0 && <span className="es-ccount">{comments.length}</span>}</h3>
                      <span className="es-ssub">전체 공유 · 익명</span>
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
                  <div className="es-memobar">
                    <button type="button" className="es-cta" onClick={openMemo}>
                      <span aria-hidden>✓</span> 처리 메모 남기기
                    </button>
                  </div>
                )}
              </article>
            )}
          </main>
        </div>
      </div>

      <TabBar active="errorsearch" />

      {/* ── 코드 키패드 시트 (0–9 · A–F · ⌫ · 지움 · 찾기 · 62px) ── */}
      {keypad && (
        <Sheet title="코드 키패드" onClose={() => setKeypad(false)}>
          <div className="es-kdisp">
            <span className={`es-kbuf${query.trim() ? '' : ' empty'}`}>{query.trim() || '코드 입력'}</span>
            <span className="es-khint">{query.trim() ? `후보 ${displayed.length}개` : '장갑 낀 손·어두운 기계실용 큰 키'}</span>
          </div>
          {query.trim() ? (
            kCands.length ? (
              <div className="es-ksug">
                {kCands.map((r) => {
                  const st = statMap[r.code_norm];
                  return (
                    <button key={r.id} type="button" data-ksug={r.code_norm}
                      onClick={() => { selectCode(r.code_norm, r.model || ''); setKeypad(false); }}>
                      <b>{r.code}</b>
                      <span>{splitTitle(r.title)[0] || paras(r.cause)[0] || st?.cause || '제목 없음'}
                        <i>{maker}{r.model ? ` · ${r.model}` : ''} · {st && st.pool > 0 ? `현장 ${st.pct}%` : '현장 기록 없음'}</i></span>
                    </button>
                  );
                })}
              </div>
            ) : <p className="es-knone">‘{query.trim()}’로 시작하는 코드가 없어요. 한 글자 지워 보세요.</p>
          ) : null}
          <div className="es-keys" role="group" aria-label="코드 키패드">
            <button type="button" className="es-key" onClick={() => keyPress('1')}>1</button>
            <button type="button" className="es-key" onClick={() => keyPress('2')}>2</button>
            <button type="button" className="es-key" onClick={() => keyPress('3')}>3</button>
            <button type="button" className="es-key fn" onClick={() => keyPress('del')} aria-label="한 글자 지우기">⌫</button>
            <button type="button" className="es-key" onClick={() => keyPress('4')}>4</button>
            <button type="button" className="es-key" onClick={() => keyPress('5')}>5</button>
            <button type="button" className="es-key" onClick={() => keyPress('6')}>6</button>
            <button type="button" className="es-key fn" onClick={() => keyPress('clear')}>지움</button>
            <button type="button" className="es-key" onClick={() => keyPress('7')}>7</button>
            <button type="button" className="es-key" onClick={() => keyPress('8')}>8</button>
            <button type="button" className="es-key" onClick={() => keyPress('9')}>9</button>
            <button type="button" className="es-key" onClick={() => keyPress('A')}>A</button>
            <button type="button" className="es-key" onClick={() => keyPress('B')}>B</button>
            <button type="button" className="es-key" onClick={() => keyPress('C')}>C</button>
            <button type="button" className="es-key" onClick={() => keyPress('D')}>D</button>
            <button type="button" className="es-key" onClick={() => keyPress('E')}>E</button>
            <button type="button" className="es-key" onClick={() => keyPress('F')}>F</button>
            <button type="button" className="es-key" onClick={() => keyPress('0')}>0</button>
            <button type="button" className="es-key ok" style={{ gridColumn: 'span 2' }} onClick={() => keyPress('ok')}>↵ 찾기</button>
          </div>
        </Sheet>
      )}

      {/* ── 처리 메모 남기기 시트 (기존 error_code_comments insert 그대로) ── */}
      {memoOpen && (
        <Sheet title="처리 메모 남기기"
          subtitle={`${picked?.code || sel} · ${picked ? headTitle : '매뉴얼 없는 코드'}`}
          onClose={closeMemo}>
          <textarea className="es-mtext" aria-label="처리 메모 내용" placeholder="예: 1층 홀도어 접점 청소 후 정상 운행"
            value={memoText} maxLength={2000} rows={4}
            onChange={(e) => { setMemoText(e.target.value); if (memoErr) setMemoErr(''); }} />
          <div className="es-mfoot">
            <span className="es-mchar">{memoText.length}/2000</span>
            <button type="button" className="cbtn ghost" onClick={closeMemo} disabled={memoBusy}>취소</button>
            <button type="button" className="cbtn es-save" onClick={submitMemo} disabled={memoBusy || !memoText.trim()}>{memoBusy ? '저장 중...' : '저장'}</button>
          </div>
          {memoErr && <p className="cerr">{memoErr}</p>}
          <p className="es-mhint">전체 공유 · 익명으로 저장돼요.</p>
        </Sheet>
      )}

      {toast ? <div className="es-toast" role="status">{toast}</div> : null}
    </div>
  );
}

export default function ErrorSearchPage() {
  return <Suspense fallback={null}><ErrorSearchInner /></Suspense>;
}
