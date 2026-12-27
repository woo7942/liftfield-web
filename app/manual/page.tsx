'use client';

/**
 * app/manual/page.tsx — 안전라인 점퍼 매뉴얼 (9개 제조사 · 124개 기종)
 *  - 슬레이트 네이비 리뉴얼(.lf-man, app/globals.css) — 다른 메뉴 규칙은 건드리지 않음
 *  - 첫 화면: 전체 검색칸 + 제조사 카드 9개(2열 / ≥620px 4열)
 *  - 전체 검색: 124개 기종 통합 검색(기종명·제조사명) → 누르면 그 사진 라이트박스가 바로 열림
 *  - 제조사 상세: 그 제조사 안 검색(19개 중 N개) + 썸네일 카드 그리드(1 / 2 / 3열)
 *                + 빈 결과 → '전체 제조사에서 찾기'
 *  - 라이트박스: Esc · ←/→ · 바깥 클릭 · 목록 순환, URL ?maker=&q=&open= 동기화(history.replaceState)
 *  - 데이터(lib/manualsData.ts)와 /manuals 이미지는 그대로 사용(읽기 전용)
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { MANUALS_DATA } from '@/lib/manualsData';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { LF } from '@/lib/ui-tokens';
import { useBackClose } from '@/lib/useBackClose';

type Hit = { key: string; maker: string; file: string; label: string; idx: number };
type Item = { file: string; label: string; idx: number };

const TOTAL = MANUALS_DATA.reduce((n, m) => n + m.photos.length, 0);
const ALL: Hit[] = MANUALS_DATA.flatMap((m) =>
  m.photos.map((p, i) => ({ key: m.key, maker: m.label, file: p.file, label: p.label, idx: i }))
);
const MAKER_KEYS = new Set(MANUALS_DATA.map((m) => m.key));
const norm = (s: string) => (s || '').toLowerCase().replace(/\s+/g, '');
const imgSrc = (key: string, file: string) => `/manuals/${key}/${encodeURIComponent(file)}`;

function SearchGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M20 20l-4.6-4.6" />
    </svg>
  );
}

function ManualInner() {
  const params = useSearchParams();
  const [makerKey, setMakerKey] = useState<string | null>(() => {
    const k = params.get('maker');
    return k && MAKER_KEYS.has(k) ? k : null;
  });
  const [q, setQ] = useState(() => params.get('q') || '');
  const [openIdx, setOpenIdx] = useState<number | null>(() => {
    const o = params.get('open');
    return o !== null && /^\d+$/.test(o) ? Number(o) : null;
  });

  const searchRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);

  const maker = useMemo(() => MANUALS_DATA.find((m) => m.key === makerKey) || null, [makerKey]);
  const nq = norm(q.trim());

  // 제조사 상세: 그 제조사 안에서만 검색(원본 인덱스 idx 유지)
  const view = useMemo<Item[]>(() => {
    if (!maker) return [];
    return maker.photos
      .map((p, i) => ({ file: p.file, label: p.label, idx: i }))
      .filter((x) => !nq || norm(x.label).includes(nq));
  }, [maker, nq]);

  // 전체 검색: 9개 제조사 124개 기종에서 기종명·제조사명으로 찾기
  const hits = useMemo<Hit[]>(
    () => (nq ? ALL.filter((x) => norm(x.label).includes(nq) || norm(x.maker).includes(nq)) : []),
    [nq]
  );
  const hitMakers = useMemo(() => new Set(hits.map((h) => h.key)).size, [hits]);

  const lbPos = maker && openIdx !== null ? view.findIndex((x) => x.idx === openIdx) : -1;
  const lbOpen = lbPos >= 0;
  const lbItem = lbOpen ? view[lbPos] : null;

  // URL 동기화 (?maker=&q=&open=) — 새로고침·공유해도 같은 제조사·검색어·라이트박스 유지
  useEffect(() => {
    const sp = new URLSearchParams();
    if (makerKey) sp.set('maker', makerKey);
    const t = q.trim();
    if (t) sp.set('q', t);
    if (makerKey && lbOpen && openIdx !== null) sp.set('open', String(openIdx));
    const s = sp.toString();
    window.history.replaceState(null, '', `/manual${s ? `?${s}` : ''}`);
  }, [makerKey, q, lbOpen, openIdx]);

  // 라이트박스 열림 동안 배경 스크롤 잠금
  useEffect(() => {
    if (!lbOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [lbOpen]);

  // 라이트박스 열리면 닫기 버튼으로 포커스
  useEffect(() => {
    if (lbOpen) closeRef.current?.focus({ preventScroll: true });
  }, [lbOpen]);

  const closeLb = useCallback(() => {
    setOpenIdx(null);
    const el = lastFocusRef.current;
    if (el && el.isConnected) el.focus({ preventScroll: true });
    else searchRef.current?.focus({ preventScroll: true });
  }, []);

  const stepLb = useCallback((dir: number) => {
    if (lbPos < 0 || view.length === 0) return;
    const next = (lbPos + dir + view.length) % view.length;
    setOpenIdx(view[next].idx);
  }, [lbPos, view]);

  // 키보드: Esc 닫기 · ← 이전 · → 다음
  useEffect(() => {
    if (!lbOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); closeLb(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepLb(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepLb(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lbOpen, closeLb, stepLb]);

  // 모바일 뒤로가기: 라이트박스만 닫기 (URL ?open= replaceState 는 태그가 지워져도 위 레이어 닫기로 동작)
  useBackClose(lbOpen, closeLb);

  const clearQ = useCallback(() => {
    setQ('');
    requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  const openMaker = useCallback((key: string) => {
    setMakerKey(key);
    setQ('');
    setOpenIdx(null);
    window.scrollTo(0, 0);
  }, []);

  const backToList = useCallback(() => {
    setMakerKey(null);
    setQ('');
    setOpenIdx(null);
    window.scrollTo(0, 0);
  }, []);

  // 전체 검색 결과 → 목록을 건너뛰고 그 제조사·기종 사진 라이트박스를 바로 연다
  const openHit = useCallback((h: Hit) => {
    lastFocusRef.current = null;
    setMakerKey(h.key);
    setQ('');
    setOpenIdx(h.idx);
    window.scrollTo(0, 0);
  }, []);

  // 제조사 상세 빈 결과 → 전체 제조사에서 같은 검색어로 찾기
  const goAllMakers = useCallback(() => {
    setMakerKey(null);
    setOpenIdx(null);
    window.scrollTo(0, 0);
  }, []);

  const searchClearBtn = q.trim() ? (
    <button type="button" className="qclr on" aria-label="검색어 지우기" onClick={clearQ}>✕</button>
  ) : null;

  return (
    <div className="lf-man" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {!maker ? (
        <>
          <PageHeader
            maxWidth={920}
            eyebrow={`${MANUALS_DATA.length}개 제조사 · ${TOTAL}개 기종`}
            title="안전라인 점퍼 매뉴얼"
          />
          <main className="wrap">
            <section className="search">
              <div className="qbox">
                <span className="ic" aria-hidden="true"><SearchGlyph /></span>
                <input
                  ref={searchRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="전체 기종 검색 (예: STVF, DY30)"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  aria-label="전체 기종명 검색"
                />
                {searchClearBtn}
              </div>
              <p className="meta">
                {nq
                  ? (<>전체 <b>{MANUALS_DATA.length}</b>개 제조사 <b>{TOTAL}</b>개 기종에서 찾음</>)
                  : (<>제조사를 고르거나, 위에서 <b>기종명</b>을 바로 검색하세요</>)}
              </p>
            </section>

            {!nq ? (
              <section>
                <div className="sechead">
                  <h2>제조사</h2>
                  <span className="sub">{MANUALS_DATA.length}개 제조사 · 누르면 기종 목록</span>
                </div>
                <div className="mgrid">
                  {MANUALS_DATA.map((m) => (
                    <button key={m.key} type="button" className="mcard" onClick={() => openMaker(m.key)}>
                      <span className="mname">{m.label}</span>
                      <span className="mfoot">
                        <span className="mcount"><b>{m.photos.length}</b>종</span>
                        <span className="mgo" aria-hidden="true">›</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              <section>
                <div className="sechead">
                  <h2>검색 결과 {hits.length}개</h2>
                  <span className="sub">
                    {hits.length > 0 ? `${hitMakers}개 제조사에서 찾음 · 누르면 바로 열림` : ''}
                  </span>
                </div>
                {hits.length > 0 && (
                  <div className="dgrid">
                    {hits.map((h) => (
                      <button key={`${h.key}-${h.file}`} type="button" className="mrow" onClick={() => openHit(h)}>
                        <span className="mthumb">
                          <img src={imgSrc(h.key, h.file)} alt="" loading="lazy" />
                        </span>
                        <span className="mtext">
                          <span className="mlabel">{h.label}</span>
                          <span className="mmaker">{h.maker}</span>
                        </span>
                        <span className="mgo" aria-hidden="true">›</span>
                      </button>
                    ))}
                  </div>
                )}
                {hits.length === 0 && (
                  <div className="empty">
                    <span className="eic" aria-hidden="true">⌕</span>
                    <b>검색 결과가 없습니다</b>
                    <p>기종명의 일부만 넣어 보세요. 예: <b>STVF</b>, <b>DY30</b>, <b>VVVF</b></p>
                    <button type="button" className="ebtn" onClick={clearQ}>검색어 지우기</button>
                  </div>
                )}
              </section>
            )}
          </main>
        </>
      ) : (
        <>
          <PageHeader
            maxWidth={920}
            eyebrow="안전라인 점퍼 매뉴얼"
            title={maker.label}
            onBack={backToList}
            backLabel="제조사 목록"
            right={<span className="hcnt">{nq ? `${view.length} / ${maker.photos.length}종` : `${maker.photos.length}종`}</span>}
          />
          <main className="wrap">
            <section className="search">
              <div className="qbox">
                <span className="ic" aria-hidden="true"><SearchGlyph /></span>
                <input
                  ref={searchRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={`${maker.label} 검색 (예: ${maker.photos[0]?.label || ''})`}
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  aria-label="기종명 검색"
                />
                {searchClearBtn}
              </div>
              <p className="meta">
                {!nq
                  ? (<><b>{maker.photos.length}</b>개 기종 · 사진을 누르면 크게 열립니다</>)
                  : view.length > 0
                    ? (<><b>{maker.photos.length}</b>개 중 <b>{view.length}</b>개 · 사진을 누르면 크게 열립니다</>)
                    : (<><b>{maker.photos.length}</b>개 중 <b>0</b>개 · 전체 제조사에서 찾아보세요</>)}
              </p>
            </section>

            <section>
              {view.length > 0 ? (
                <div className="dgrid">
                  {view.map((x) => (
                    <button
                      key={x.file}
                      type="button"
                      className="mrow"
                      onClick={(e) => {
                        lastFocusRef.current = e.currentTarget;
                        setOpenIdx(x.idx);
                      }}
                    >
                      <span className="mthumb">
                        <img src={imgSrc(maker.key, x.file)} alt="" loading="lazy" />
                      </span>
                      <span className="mtext">
                        <span className="mlabel">{x.label}</span>
                      </span>
                      <span className="mgo" aria-hidden="true">›</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty">
                  <span className="eic" aria-hidden="true">⌕</span>
                  <b>&apos;{q.trim()}&apos; — {maker.label}에는 없습니다</b>
                  <p>다른 제조사에 있을 수 있어요. 전체 {MANUALS_DATA.length}개 제조사에서 찾아보세요.</p>
                  <button type="button" className="ebtn" onClick={goAllMakers}>전체 제조사에서 찾기</button>
                </div>
              )}
            </section>
          </main>
        </>
      )}

      {/* 확대보기 (라이트박스) */}
      {maker && lbItem && (
        <div
          className="lb"
          role="dialog"
          aria-modal="true"
          aria-label="매뉴얼 크게 보기"
          onClick={(e) => { if (e.target === e.currentTarget) closeLb(); }}
        >
          <div className="lb-top">
            <button ref={closeRef} type="button" className="lb-x" aria-label="닫기" onClick={closeLb}>✕</button>
            <div className="lb-t">
              <span className="lb-maker">{maker.label} · 안전라인 점퍼</span>
              <span className="lb-name">{lbItem.label}</span>
            </div>
            <span className="lb-count">{lbPos + 1} / {view.length}</span>
          </div>
          <div
            className="lb-stage"
            onClick={(e) => { if (e.target === e.currentTarget) closeLb(); }}
          >
            <img src={imgSrc(maker.key, lbItem.file)} alt={lbItem.label} />
          </div>
          <div className="lb-bot">
            <button type="button" className="lb-nav" onClick={() => stepLb(-1)}>‹ 이전</button>
            <button type="button" className="lb-nav" onClick={() => stepLb(1)}>다음 ›</button>
          </div>
        </div>
      )}

      <TabBar active="manual" />
    </div>
  );
}

export default function ManualPage() {
  return <Suspense fallback={null}><ManualInner /></Suspense>;
}
