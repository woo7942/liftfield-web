'use client';

/* 서비스 부품 카다로그 — /docs/parts
   자재교체 사진철 / 고장처리 보고서를 만들다가 교체주기·점검 포인트를 바로 확인한다.
   사진은 사용자가 직접 찍어 넣고, 내 PC(브라우저) 안에만 저장한다. */

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import './docs.css';
import './parts.css';
import TabBar from '@/components/TabBar';
import { PARTS as PARTS_DATA } from './parts-data';

/* ───────── 타입 ───────── */
type Part = {
  id: string; kind: 'e' | 's'; sec: string; kr: string; en: string;
  run?: string; cycle?: string; func?: string; law?: string;
  risk?: string[]; check?: string[]; repl?: string[]; case?: string[];
  fit?: string[]; pn?: string[];
};

const DATA = PARTS_DATA as { elevator: Part[]; escalator: Part[] };

const KIND: Record<string, { label: string; short: string }> = {
  elevator: { label: '엘리베이터', short: 'EL' },
  escalator: { label: '에스컬레이터·무빙워크', short: 'ES' },
};
const SEC_ORDER = ['기계실', '승강로', '승강장', '카', '의장품', '주행부'];
const SHOT_LABELS = [
  { t: '교체 전', h: '고장 난 상태 그대로' },
  { t: '명판 · 품번', h: '명판이 읽히게 가까이' },
  { t: '교체 후', h: '새 부품 장착 모습' },
];

function cycleYears(c?: string) {
  if (!c) return 999;
  const m = String(c).match(/(\d+(?:\.\d+)?)/);
  if (!m) return 500;
  return parseFloat(m[1]);
}

/* ───────── 내 사진 (이 브라우저에만) ───────── */
const PH_KEY = 'lf.parts.photos.v1';
const loadPhotos = (): Record<string, string> => {
  try { return JSON.parse(window.localStorage.getItem(PH_KEY) || '{}'); } catch (e) { return {}; }
};
const storePhotos = (o: Record<string, string>) => {
  try { window.localStorage.setItem(PH_KEY, JSON.stringify(o)); } catch (e) { /* 용량 초과 */ }
};

/* 긴 변 1400px / JPEG 0.82 — 원본 그대로 쌓이면 저장 공간이 금방 찬다 */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const max = 1400;
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s);
        c.height = Math.round(img.height * s);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

/* ───────── 사진 한 칸 ───────── */
function Shot({ id, label, hint, src, onChange, onZoom }: any) {
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const take = async (files: FileList | null) => {
    const f = Array.from(files || []).find((x) => x.type.startsWith('image/'));
    if (!f) return;
    setBusy(true);
    try { onChange(await shrink(f)); } catch (e) { /* 무시 */ }
    setBusy(false);
  };

  return (
    <div className="shot">
      <span className="cap">{label}<em>{id.slice(-2)}</em></span>
      <div className={'slot' + (drag ? ' drag' : '') + (src ? ' has' : '')}
        onClick={() => (src ? onZoom(src) : camRef.current?.click())}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); take(e.dataTransfer.files); }}>
        {src ? (
          <>
            <img src={src} alt={label} />
            <div className="veil" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => camRef.current?.click()}>다시 찍기</button>
              <button className="dim" onClick={() => onChange('')}>지우기</button>
            </div>
          </>
        ) : (
          <>
            <span className="plus">{busy ? '…' : '＋'}</span>
            <span className="lab">{busy ? '불러오는 중' : '사진 찍기 · 끌어놓기'}</span>
          </>
        )}
        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden
          onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
        <input ref={fileRef} type="file" accept="image/*" hidden
          onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      </div>
      {!src && (
        <div className="slotbtns">
          <button className="pri" onClick={() => camRef.current?.click()}>촬영</button>
          <button onClick={() => fileRef.current?.click()}>앨범</button>
        </div>
      )}
      <span className="hint">{hint}</span>
    </div>
  );
}

/* ───────── 상세 ───────── */
function PartSheet({ p, photos, setPhoto, onZoom }: any) {
  const [shown, setShown] = useState(10);
  useEffect(() => { setShown(10); }, [p && p.id]);
  if (!p) return <div className="sheet"><div className="empty">목록에서 부품을 고르세요</div></div>;
  return (
    <div className="sheet">
      <div className="sheet-h">
        <div className="kicker">
          <span>{KIND[p.kind === 'e' ? 'elevator' : 'escalator'].short}</span><i />
          <span>{p.sec || '—'}</span><i />
          <span>PART</span>
        </div>
        <h2>{p.kr}<span className="en">{p.en}</span></h2>
        <div className="badges">
          {p.cycle && <span className="bdg cyc">교체 권고 {p.cycle}</span>}
          {p.run && <span className="bdg run">{p.run}</span>}
          {p.fit && <span className="bdg">적용 {p.fit.join(' · ')}</span>}
          {(p.risk && p.risk.length > 0) && <span className="bdg danger">고장 위험 {p.risk.length}</span>}
        </div>
      </div>

      <div className="body">
        {p.func && <div className="blk full"><h3>주요 기능</h3><p>{p.func}</p></div>}

        {p.check && p.check.length > 0 && (
          <div className="blk"><h3>점검 포인트</h3>
            <ul className="blist">{p.check.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          </div>
        )}
        {p.repl && p.repl.length > 0 && (
          <div className="blk"><h3>교체 기준</h3>
            <ul className="blist">{p.repl.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          </div>
        )}
        {p.risk && p.risk.length > 0 && (
          <div className="blk full"><h3>고장 · 위험 요인</h3>
            <ul className="blist warn">{p.risk.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          </div>
        )}
        {p.law && <div className="blk full"><h3>승강기 검사기준</h3><p className="law">{p.law}</p></div>}
        {p.case && p.case.length > 0 && (
          <div className="blk full"><h3>사고 사례</h3>
            <ul className="blist case">{p.case.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          </div>
        )}
        {p.pn && p.pn.length > 0 && (
          <div className="blk full"><h3>품번 · 모델</h3>
            <div className="pnbox">
              {p.pn.slice(0, shown).map((c: string) => <code key={c}>{c}</code>)}
              {p.pn.length > shown && (
                <button className="more" onClick={() => setShown(p.pn.length)}>+{p.pn.length - shown} 더 보기</button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="shots">
        <div className="shots-h">
          <b>내 사진</b>
          <span>{p.kr} — 현장에서 찍은 사진을 붙여 두세요</span>
          <span className="sp" />
          <span className="tip">이 브라우저에만 저장 · 서버로 올라가지 않습니다</span>
        </div>
        <div className="shotgrid">
          {SHOT_LABELS.map((s, i) => {
            const key = p.id + '-' + i;
            return (
              <Shot key={key} id={key} label={s.t} hint={s.h}
                src={photos[key] || ''}
                onChange={(v: string) => setPhoto(key, v)}
                onZoom={onZoom} />
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ───────── 페이지 ───────── */
export default function PartsPage() {
  const [kind, setKind] = useState<'elevator' | 'escalator'>('elevator');
  const [sec, setSec] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'sec' | 'cycle'>('sec');
  const [sel, setSel] = useState<Part | null>(null);
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setPhotos(loadPhotos()); }, []);

  const setPhoto = useCallback((key: string, val: string) => {
    setPhotos((prev) => {
      const next = { ...prev };
      if (val) next[key] = val; else delete next[key];
      storePhotos(next);
      return next;
    });
  }, []);

  const all = kind === 'elevator' ? DATA.elevator : DATA.escalator;
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const p of all) m[p.sec || '-'] = (m[p.sec || '-'] || 0) + 1;
    return m;
  }, [all]);

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    let out = all.filter((p) => {
      if (sec && p.sec !== sec) return false;
      if (!kw) return true;
      const hay = [p.kr, p.en, p.func, p.sec, (p.pn || []).join(' '), (p.fit || []).join(' ')].join(' ').toLowerCase();
      return hay.includes(kw);
    });
    if (sort === 'cycle') out = out.slice().sort((a, b) => cycleYears(a.cycle) - cycleYears(b.cycle));
    else out = out.slice().sort((a, b) => SEC_ORDER.indexOf(a.sec) - SEC_ORDER.indexOf(b.sec));
    return out;
  }, [all, sec, q, sort]);

  const current = sel || list[0] || null;

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape') { if (zoom) setZoom(''); else if (open) setOpen(false); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, zoom]);

  const secs = SEC_ORDER.filter((s) => counts[s]);

  return (
    <div className="docsRoot partsRoot">
      <main className="main partsMain">
        <div className="phead">
          <div>
            <button className="back" onClick={() => { window.location.href = '/docs'; }}>‹ 각종서류</button>
            <h1>서비스 부품 카다로그</h1>
            <p>교체주기 · 점검 포인트 · 사고 사례를 현장에서 바로 확인하고, 내가 찍은 사진을 부품별로 붙여 둡니다.</p>
          </div>
          <div className="phead-r">
            <label className="pinp">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" />
              </svg>
              <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)}
                placeholder="부품명 · 영문 · 품번 (예: 인버터, BPC-TK11N)" />
            </label>
            <div className="pseg" role="tablist" aria-label="기종">
              {(['elevator', 'escalator'] as const).map((k) => (
                <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''}
                  onClick={() => { setKind(k); setSec(''); setSel(null); setOpen(false); }}>
                  {KIND[k].short}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={'partsGrid' + (open ? ' open' : '')}>
          <aside className="pRail">
            <h4>기종</h4>
            <div className="pKind">
              {(['elevator', 'escalator'] as const).map((k) => (
                <button key={k} className={kind === k ? 'on' : ''}
                  onClick={() => { setKind(k); setSec(''); setSel(null); setOpen(false); }}>
                  {KIND[k].label}<em>{(k === 'elevator' ? DATA.elevator : DATA.escalator).length}</em>
                </button>
              ))}
            </div>
            <h4>구분</h4>
            <div className="pSec">
              <button className={sec === '' ? 'on' : ''} onClick={() => { setSec(''); setSel(null); }}>
                전체<span>{all.length}</span>
              </button>
              {secs.map((s) => (
                <button key={s} className={sec === s ? 'on' : ''} onClick={() => { setSec(s); setSel(null); }}>
                  {s}<span>{counts[s]}</span>
                </button>
              ))}
            </div>
            <p className="pTip"><b>교체 권고</b>는 카다로그 기준값입니다. 실제 판단은 <b>교체 기준</b>과 검사기준을 함께 보세요.</p>
          </aside>

          <section className="pList">
            <div className="pListHead">
              <b>{KIND[kind].label}{sec ? ' · ' + sec : ''}</b>
              <span>{list.length}종</span>
              <span className="sp" />
              <button className="sortbtn" onClick={() => setSort(sort === 'cycle' ? 'sec' : 'cycle')}>
                {sort === 'cycle' ? '교체주기 순' : '구분 순'}
              </button>
            </div>
            {list.length === 0 ? (
              <div className="pRows"><div className="empty">찾는 부품이 없습니다</div></div>
            ) : (
              <div className="pRows">
                {list.map((p) => (
                  <button key={p.id} className={'pRow' + (current && current.id === p.id ? ' on' : '')}
                    onClick={() => { setSel(p); setOpen(true); }}>
                    <span className="pRowT">
                      <b>{p.risk && p.risk.length > 0 && <span className="warn" />}{p.kr}</b>
                      <span>{p.en || '—'}</span>
                    </span>
                    <span className="pRowR">
                      {p.cycle ? <span className="cyc">{p.cycle}</span> : <span className="pn">{p.pn ? p.pn.length + '종' : '—'}</span>}
                      {p.pn && p.cycle ? <span className="pn">품번 {p.pn.length}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="pDetail">
            <div className="mobbar"><button onClick={() => setOpen(false)}>‹ 목록</button></div>
            <PartSheet p={current} photos={photos} setPhoto={setPhoto} onZoom={setZoom} />
          </div>
        </div>
      </main>

      {zoom && (
        <div className="lightbox" onClick={() => setZoom('')}>
          <img src={zoom} alt="현장 사진" />
          <button className="close" onClick={() => setZoom('')}>✕</button>
        </div>
      )}

      <TabBar active="docs" />
    </div>
  );
}
