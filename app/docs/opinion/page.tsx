'use client';

/* 소견서 — /docs/opinion
   부품의 교체주기·점검 포인트를 현장에서 바로 확인하고,
   부품 사진 2장 + 소견을 적어 저장한 뒤 A4 PDF로 출력한다.
   사진과 소견은 내 PC(IndexedDB)에만 저장된다. */

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import '../docs.css';
import './opinion.css';
import TabBar from '@/components/TabBar';
import { PARTS as PARTS_DATA } from './opinion-data';
import { loadDocs, saveDoc, removeDoc, readImage, docTitle, uid, todayStr, type Doc } from '@/lib/docs-store';
import { exportOpinionPDF } from '@/lib/opinion-pdf';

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

/* 부품 사진은 2장만 */
const PART_ALL: Part[] = [...PARTS_DATA.elevator, ...PARTS_DATA.escalator] as Part[];

const SHOT_LABELS = [
  { t: '부품 사진 1', h: '교체 전 · 명판이 읽히게' },
  { t: '부품 사진 2', h: '교체 후 · 장착된 모습' },
];

function cycleYears(c?: string) {
  if (!c) return 999;
  const m = String(c).match(/(\d+(?:\.\d+)?)/);
  if (!m) return 500;
  return parseFloat(m[1]);
}

/* ───────── 내 사진 (이 브라우저에만) ───────── */
const PH_KEY = 'lf.parts.photos.v1';
const NOTE_KEY = 'lf.parts.notes.v1';
const HEAD_KEY = 'lf.parts.head.v1';

const loadMap = (key: string): Record<string, string> => {
  try { return JSON.parse(window.localStorage.getItem(key) || '{}'); } catch (e) { return {}; }
};
const storeMap = (key: string, o: Record<string, string>) => {
  try { window.localStorage.setItem(key, JSON.stringify(o)); } catch (e) { /* 용량 초과 */ }
};

/* 긴 변 1400px / JPEG 0.82 — 원본 그대로 쌓이면 저장 공간이 금방 찬다 */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const max = 1280;
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s);
        c.height = Math.round(img.height * s);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.78));
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

/* ───────── 사진 한 칸 ───────── */
/* [lf-opinion-photo3] 사진 한 칸 — 작은 썸네일 카드 + 촬영 / 갤러리 선택 분리
   - 칸을 누르면 '카메라로 촬영 · 갤러리에서 고르기' 선택창이 뜬다 (예전엔 카메라만 열림)
   - 촬영 버튼 = 후면 카메라, 갤러리 버튼 = 앨범/파일 선택
   - 화면 미리보기는 작은 썸네일, 누르면 크게 보기 */
function Shot({ id, label, hint, src, onChange, onZoom }: any) {
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const galRef = useRef<HTMLInputElement>(null);

  const take = async (files: FileList | null) => {
    const f = Array.from(files || []).find((x) => x.type.startsWith('image/'));
    if (!f) return;
    setBusy(true);
    try { onChange(await shrink(f)); } catch (e) { /* 무시 */ }
    setBusy(false);
  };
  const openCam = () => { setPick(false); camRef.current?.click(); };
  const openGal = () => { setPick(false); galRef.current?.click(); };
  const no = String(Number(String(id).slice(-1)) + 1);

  return (
    <div className={'ph3' + (src ? ' has' : '') + (drag ? ' drag' : '')}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); take(e.dataTransfer.files); }}>
      <button type="button" className="ph3-thumb" aria-label={label}
        onClick={() => (src ? onZoom(src) : setPick(true))}>
        {src ? <img src={src} alt={label} /> : <span className="ph3-empty">{busy ? '…' : '+'}</span>}
        <span className="ph3-no">{no}</span>
      </button>
      <div className="ph3-meta">
        <b>{label}</b>
        <span>{busy ? '사진 줄이는 중…' : src ? '사진을 누르면 크게 보입니다' : hint}</span>
        <div className="ph3-btns">
          {src ? (
            <>
              <button type="button" onClick={() => setPick(true)}>바꾸기</button>
              <button type="button" className="del" onClick={() => onChange('')}>지우기</button>
            </>
          ) : (
            <>
              <button type="button" className="pri" onClick={openCam} disabled={busy}>촬영</button>
              <button type="button" onClick={openGal} disabled={busy}>갤러리</button>
            </>
          )}
        </div>
      </div>
      <input ref={camRef} type="file" accept="image/*" capture="environment" hidden
        onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      <input ref={galRef} type="file" accept="image/*" hidden
        onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      {pick && (
        <div className="ph3-sheet" onClick={() => setPick(false)}>
          <div className="ph3-sheet-in" onClick={(e) => e.stopPropagation()}>
            <div className="ph3-sheet-t">{label}<em>사진 넣는 방법</em></div>
            <button type="button" onClick={openCam}>카메라로 촬영</button>
            <button type="button" onClick={openGal}>갤러리에서 고르기</button>
            <button type="button" className="cancel" onClick={() => setPick(false)}>취소</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────── 상세 ───────── */
function PartSheet({ p, photos, setPhoto, note, setNote, onZoom }: any) {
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
          <b>부품 사진</b>
          <span>{p.kr} — 현장에서 찍은 사진 2장</span>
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

        <label className="notewrap">
          <span className="cap">소견 메모</span>
          <textarea value={note || ''} onChange={(e) => setNote(e.target.value)}
            placeholder="측정값 · 마모 상태 · 교체 판단 근거를 적어 두세요. 소견서에 그대로 인쇄됩니다."
            rows={3} />
        </label>
      </div>
    </div>
  );
}

/* ───────── A4 소견서 (인쇄 · PDF 용) ───────── */
function OpinionSheet({ p, photos, note, head }: any) {
  const shots = SHOT_LABELS.map((s, i) => ({ label: s.t, src: photos[p.id + '-' + i] || '' }));
  return (
    <div className="doc-pagewrap" data-opinion={p.id}>
      <div className="doc-page op-page">
        <div className="doc-frame">
          <div className="op-in">
            <div className="op-hd">
              <div>
                <div className="op-kicker">부품 교체 소견서</div>
                <h1>{p.kr}</h1>
                <div className="op-en">{p.en}</div>
              </div>
              <table className="op-meta">
                <tbody>
                  <tr><th>현장</th><td>{head.site || '—'}</td></tr>
                  <tr><th>동 / 호기</th><td>{[head.dong && head.dong + '동', head.ho && head.ho + '호기'].filter(Boolean).join(' ') || '—'}</td></tr>
                  <tr><th>기종</th><td>{KIND[p.kind === 'e' ? 'elevator' : 'escalator'].label}</td></tr>
                  <tr><th>작성일</th><td>{head.date || todayStr()}</td></tr>
                </tbody>
              </table>
            </div>

            <div className="op-line">
              <span>{KIND[p.kind === 'e' ? 'elevator' : 'escalator'].short}</span><i />
              <span>{p.sec || '—'}</span><i />
              <span>교체 권고 {p.cycle || '—'}</span>
              {p.run && <><i /><span>사용 {p.run}</span></>}
            </div>

            <div className="op-shots">
              {shots.map((s, i) => (
                <figure key={i}>
                  <div className="op-ph">
                    {s.src ? <img src={s.src} alt={s.label} /> : <span>사진 없음</span>}
                  </div>
                  <figcaption>{s.label}</figcaption>
                </figure>
              ))}
            </div>

            <div className="op-blk">
              <h3>소견</h3>
              <p className="op-note">{note ? note : '—'}</p>
            </div>

            {p.check && p.check.length > 0 && (
              <div className="op-blk">
                <h3>점검 포인트</h3>
                <ul>{p.check.slice(0, 6).map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
              </div>
            )}
            {p.repl && p.repl.length > 0 && (
              <div className="op-blk">
                <h3>교체 기준</h3>
                <ul>{p.repl.slice(0, 5).map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
              </div>
            )}
            {p.law && (
              <div className="op-blk">
                <h3>승강기 검사기준</h3>
                <p className="op-law">{p.law}</p>
              </div>
            )}

            <div className="op-sign">
              <div><span>작성자</span><b>{head.author || ''}</b></div>
              <div><span>확인자</span><b /></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────── 페이지 ───────── */
export default function OpinionPage() {
  const [kind, setKind] = useState<'elevator' | 'escalator'>('elevator');
  const [sec, setSec] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'sec' | 'cycle'>('sec');
  const [sel, setSel] = useState<Part | null>(null);
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [head, setHead] = useState({ site: '', dong: '', ho: '', author: '', date: todayStr() });
  const [zoom, setZoom] = useState('');
  const [saved, setSaved] = useState<Doc[]>([]);
  const [printTarget, setPrintTarget] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPhotos(loadMap(PH_KEY));
    setNotes(loadMap(NOTE_KEY));
    try {
      const h = JSON.parse(window.localStorage.getItem(HEAD_KEY) || '{}');
      setHead((prev) => ({ ...prev, ...h, date: todayStr() }));
    } catch (e) { /* 무시 */ }
    (async () => {
      const all = await loadDocs();
      setSaved(all.filter((d) => d.type === 'opinion'));
    })();
  }, []);

  const notify = (m: string) => { setToast(m); window.setTimeout(() => setToast(''), 2600); };

  const setPhoto = useCallback((key: string, val: string) => {
    setPhotos((prev) => {
      const next = { ...prev };
      if (val) next[key] = val; else delete next[key];
      storeMap(PH_KEY, next);
      return next;
    });
  }, []);

  const setNote = useCallback((partId: string, val: string) => {
    setNotes((prev) => {
      const next = { ...prev };
      if (val) next[partId] = val; else delete next[partId];
      storeMap(NOTE_KEY, next);
      return next;
    });
  }, []);

  const setHeadField = (k: string, v: string) => {
    setHead((prev) => {
      const next = { ...prev, [k]: v };
      try { window.localStorage.setItem(HEAD_KEY, JSON.stringify(next)); } catch (e) { /* 무시 */ }
      return next;
    });
  };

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
  const note = current ? (notes[current.id] || '') : '';

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape') { if (zoom) setZoom(''); else if (open) setOpen(false); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, zoom]);

  const refreshSaved = async () => {
    const all2 = await loadDocs();
    setSaved(all2.filter((d) => d.type === 'opinion'));
  };

  /* 저장 — 부품·사진 2장·소견·현장 정보를 한 건으로 */
  const save = async () => {
    if (!current) return;
    setBusy('저장 중…');
    const shots = SHOT_LABELS.map((s, i) => ({ label: s.t, src: photos[current.id + '-' + i] || '', fit: 'cover', pos: '50% 50%' }));
    if (!shots.some((s) => s.src) && !note.trim()) {
      setBusy('');
      notify('사진이나 소견을 먼저 넣어 주세요.');
      return;
    }
    const d: Doc = {
      id: uid(),
      type: 'opinion',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      site: head.site, dong: head.dong, ho: head.ho,
      author: head.author, date: head.date || todayStr(),
      part: current.kr,
      partId: current.id,
      partEn: current.en,
      partKind: current.kind,
      partSec: current.sec,
      cycle: current.cycle || '',
      note,
      photos: shots,
    };
    const ok = await saveDoc(d);
    await refreshSaved();
    setBusy('');
    notify(ok ? '소견서를 저장했습니다 · ' + docTitle(d) : '저장하지 못했습니다.');
  };

  /* 출력 — 화면 밖 A4 1장을 렌더해 PDF로. 저장본과 지금 화면 모두 같은 모양으로 만든다 */
  const print = async (src?: Doc) => {
    let shot: any;
    if (src) {
      const part = PART_ALL.find((p) => p.id === src.partId) || null;
      if (!part) { notify('부품 정보를 찾지 못했습니다. 소견서를 다시 저장해 주세요.'); return; }
      const map: Record<string, string> = {};
      (src.photos || []).forEach((ph: any, i: number) => { if (ph.src) map[part.id + '-' + i] = ph.src; });
      shot = {
        key: part.id,
        doc: { ...src, part: src.part || part.kr },
        part,
        photos: map,
        note: src.note || '',
        head: { site: src.site, dong: src.dong, ho: src.ho, author: src.author, date: src.date },
      };
    } else {
      if (!current) return;
      shot = {
        key: current.id,
        doc: { site: head.site, dong: head.dong, ho: head.ho, author: head.author, date: head.date, part: current.kr },
        part: current,
        photos,
        note,
        head,
      };
    }
    setBusy('PDF 만드는 중…');
    setPrintTarget(shot);
    await new Promise((r) => setTimeout(r, 340));
    try {
      const name = await exportOpinionPDF(shot.doc, shot.key);
      notify('PDF 저장 완료 · ' + name);
    } catch (e) {
      console.warn(e);
      notify('PDF 생성에 실패했습니다. 브라우저 인쇄(Ctrl+P)를 이용해 주세요.');
    }
    setBusy('');
    setPrintTarget(null);
  };

  /* 저장한 소견서 다시 열기 */
  const reopen = (d: Doc) => {
    const part = PART_ALL.find((p) => p.id === d.partId);
    if (part) {
      setKind(d.partKind === 's' ? 'escalator' : 'elevator');
      setSel(part);
      setOpen(true);
    }
    setHead((prev) => ({ ...prev, site: d.site || '', dong: d.dong || '', ho: d.ho || '', author: d.author || '', date: d.date || todayStr() }));
    if (d.partId) {
      const add: Record<string, string> = {};
      (d.photos || []).forEach((s: any, i: number) => { if (s.src) add[d.partId + '-' + i] = s.src; });
      setPhotos((prev) => { const n = { ...prev, ...add }; storeMap(PH_KEY, n); return n; });
      setNotes((prev) => { const n = { ...prev, [d.partId]: d.note || '' }; storeMap(NOTE_KEY, n); return n; });
    }
    notify('저장한 소견서를 열었습니다.');
  };

  const del = async (d: Doc) => {
    if (!window.confirm('이 소견서를 삭제할까요?\n사진과 소견이 함께 지워집니다.')) return;
    await removeDoc(d.id, 'opinion');
    await refreshSaved();
    notify('삭제했습니다.');
  };

  const secs = SEC_ORDER.filter((s) => counts[s]);

  return (
    <div className="docsRoot partsRoot">
      <main className="main partsMain">
        <div className="phead">
          <div>
            <button className="back" onClick={() => { window.location.href = '/docs'; }}>‹ 각종서류</button>
            <h1>소견서</h1>
            <p>부품의 교체주기 · 점검 포인트를 확인하고, <b>부품 사진 2장</b>과 소견을 적어 저장한 뒤 A4로 출력합니다.</p>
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

        {/* 현장 · 작성 정보 — 소견서 머리말 */}
        <div className="opbar">
          <label><span>현장</span><input value={head.site} onChange={(e) => setHeadField('site', e.target.value)} placeholder="현장명" /></label>
          <label><span>동</span><input value={head.dong} onChange={(e) => setHeadField('dong', e.target.value)} placeholder="101" inputMode="numeric" /></label>
          <label><span>호기</span><input value={head.ho} onChange={(e) => setHeadField('ho', e.target.value)} placeholder="1" inputMode="numeric" /></label>
          <label><span>작성자</span><input value={head.author} onChange={(e) => setHeadField('author', e.target.value)} placeholder="이름" /></label>
          <label><span>작성일</span><input type="date" value={head.date} onChange={(e) => setHeadField('date', e.target.value)} /></label>
          <span className="sp" />
          <button className="btn ghost sm" onClick={() => print()} disabled={!current || !!busy}>PDF 출력</button>
          <button className="btn pri sm" onClick={save} disabled={!current || !!busy}>{busy || '소견서 저장'}</button>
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

            {saved.length > 0 && (
              <div className="savedbox">
                <h4>저장한 소견서 <em>{saved.length}</em></h4>
                <ul>
                  {saved.slice(0, 8).map((d) => (
                    <li key={d.id}>
                      <button className="sb-open" onClick={() => reopen(d)}>
                        <b>{d.part || '소견서'}</b>
                        <span>{[d.site, d.dong && d.dong + '동', d.ho && d.ho + '호기'].filter(Boolean).join(' ') || '현장 미입력'}</span>
                        <em>{d.date}</em>
                      </button>
                      <span className="sb-btns">
                        <button onClick={() => print(d)} title="PDF">PDF</button>
                        <button className="dim" onClick={() => del(d)} title="삭제">✕</button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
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
            <PartSheet p={current} photos={photos} setPhoto={setPhoto}
              note={note} setNote={(v: string) => current && setNote(current.id, v)}
              onZoom={setZoom} />
          </div>
        </div>
      </main>

      {zoom && (
        <div className="lightbox" onClick={() => setZoom('')}>
          <img src={zoom} alt="현장 사진" />
          <button className="close" onClick={() => setZoom('')}>✕</button>
        </div>
      )}

      {toast && <div className="optoast">{toast}</div>}

      {/* PDF 생성용 — 화면 밖에 A4 1장을 렌더 (data-opinion 으로 대상 확인) */}
      <div id="opinion-printroot" aria-hidden="true">
        {printTarget && (
          <OpinionSheet
            p={printTarget.part}
            photos={printTarget.photos}
            note={printTarget.note}
            head={printTarget.head}
          />
        )}
      </div>

      <TabBar active="docs" />
    </div>
  );
}
