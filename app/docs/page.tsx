'use client';

/* 각종서류 — 자재교체 사진철 / 고장처리 보고서
   저장은 서버가 아니라 "내 PC"(브라우저 IndexedDB) 로만 합니다.
   저장함도 사진철 / 보고서 두 개로 분리되어 있습니다. */

import React, { useState, useRef, useEffect } from 'react';
import DocsSheet, { pageCount } from '@/components/docs/DocsSheet';
import {
  loadDocs, saveDoc, removeDoc, loadProfile, saveProfile, readImage,
  autoFileName, docTitle, DOC_TYPES, emptyDoc, todayStr, docNoOf,
  DEF_LABELS, uid, type Doc, type Photo,
} from '@/lib/docs-store';
import { exportDocPDF } from '@/lib/docs-pdf';
import { compactPhotoList } from '@/lib/docs-image';
import DocsSyncBanner from '@/components/docs/DocsSyncBanner';
import {
  getDocsSyncUser, loadServerDocs, mergeDocs, saveDocToServer, deleteDocOnServer,
  hydrateDocPhotos, migrateLocalDocsToServer, type DocsSyncUser,
} from '@/lib/docs-sync';
import './docs.css';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import SearchBar from '@/components/ui/SearchBar';
import UiButton from '@/components/ui/UiButton';
import UiCard from '@/components/ui/UiCard';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';
import { kstToday } from '@/lib/examAlerts';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';

/** ISO 시각 → Asia/Seoul 기준 'YYYY-MM' — 저장(updatedAt)은 UTC ISO 라 월초 00~09시(KST) 건이 전월로 묶이지 않게 */
const kstMonthOf = (iso?: string | null): string => {
  const s = String(iso ?? '').trim();
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : kstToday(d).slice(0, 7);
};

const isFilled = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';

/* ───────── 공통 입력 ───────── */
function Field({ label, value, onChange, placeholder, type = 'text', span }: any) {
  return (
    <label className="fd" style={span ? { gridColumn: 'span ' + span } : undefined}>
      <span className="fd-l">{label}</span>
      <input className="fd-i" type={type} value={value || ''} placeholder={placeholder || ''}
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
function Area({ label, value, onChange, placeholder, rows = 3 }: any) {
  return (
    <label className="fd">
      <span className="fd-l">{label}</span>
      <textarea className="fd-i fd-t" rows={rows} value={value || ''} placeholder={placeholder || ''}
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const FIT_LABEL: Record<string, string> = { cover: '칸 채우기', contain: '전체 보기' };
const POS_MAP: Record<string, string> = { top: '50% 0%', mid: '50% 50%', bottom: '50% 100%' };
const POS_ORDER = ['top', 'mid', 'bottom'];
const POS_KR: Record<string, string> = { top: '위', mid: '가운데', bottom: '아래' };
const posKey = (pos?: string) => (pos && pos.includes('0%') ? 'top' : pos && pos.includes('100%') ? 'bottom' : 'mid');

/* ───────── 사진 칸 ───────── */
function PhotoCell({ p, onPick, onChange, onClear, compact }: any) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const pk = posKey(p.pos);
  return (
    <figure className={'pc' + (compact ? ' compact' : '') + (drag ? ' drag' : '')}>
      <figcaption>
        <input className="pc-l" value={p.label || ''} placeholder="칸 이름"
          onChange={(e) => onChange({ label: e.target.value })} />
      </figcaption>
      <div className="pc-ph"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault(); setDrag(false);
          if (e.dataTransfer.files?.length) onPick(e.dataTransfer.files);
        }}>
        {p.src ? (
          <>
            <img src={p.src} alt="" draggable={false}
              style={{ objectFit: p.fit || 'cover', objectPosition: p.pos || '50% 50%' }} />
            <div className="pc-ov" onClick={(e) => e.stopPropagation()}>
              <button type="button" onClick={() => onChange({ fit: (p.fit || 'cover') === 'cover' ? 'contain' : 'cover' })}>
                {FIT_LABEL[p.fit || 'cover']}
              </button>
              <button type="button" onClick={() => onChange({ pos: POS_MAP[POS_ORDER[(POS_ORDER.indexOf(pk) + 1) % 3]] })}>
                위치 {POS_KR[pk]}
              </button>
              <button type="button" className="x" onClick={onClear} title="사진 지우기">✕</button>
            </div>
          </>
        ) : (
          <div className="pc-empty">
            <span className="plus">+</span>
            <span className="t">사진 넣기</span>
            <span className="s">클릭 · 끌어놓기</span>
          </div>
        )}
      </div>
      <input ref={inputRef} type="file" accept="image/*" multiple hidden
        onChange={(e) => { if (e.target.files?.length) onPick(e.target.files); e.target.value = ''; }} />
    </figure>
  );
}

/* ───────── 미리보기 ───────── */
function Preview({ doc }: { doc: Doc }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(430);
  useEffect(() => {
    if (!boxRef.current) return;
    const ro = new ResizeObserver(() => setW(Math.min(560, boxRef.current!.clientWidth)));
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, []);
  const scale = Math.max(0.2, (w - 2) / 794);
  return (
    <div className="pv" ref={boxRef}>
      <div className="pv-inner"><DocsSheet doc={doc} scale={scale} /></div>
    </div>
  );
}

/* ───────── 에디터 ───────── */
function Editor({ doc, onChange, onSave, saving, savedAt, onPrint, busy, syncOn }: any) {
  const isReport = doc.type === 'report';
  const photos: Photo[] = doc.photos || [];
  const bulkRef = useRef<HTMLInputElement>(null);
  const [mobileTab, setMobileTab] = useState<'form' | 'preview'>('form');

  const set = (k: string, v: any) => onChange({ ...doc, [k]: v, docNo: '' });

  const pickInto = async (idx: number, files: FileList) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    const next = photos.slice();
    let cursor = idx;
    for (const f of list) {
      try {
        const src = String(await readImage(f));
        if (cursor < next.length) next[cursor] = { ...next[cursor], src };
        else next.push({ label: DEF_LABELS[next.length % 4] || '사진', src, fit: 'cover', pos: '50% 50%' });
        cursor++;
      } catch (e) {}
    }
    onChange({ ...doc, photos: next });
  };

  const bulkAdd = async (files: FileList) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    const next = photos.slice();
    for (const f of list) {
      try {
        const src = String(await readImage(f));
        const empty = next.findIndex((p) => !p.src);
        if (empty >= 0) next[empty] = { ...next[empty], src };
        else next.push({ label: '추가 사진', src, fit: 'cover', pos: '50% 50%' });
      } catch (e) {}
    }
    onChange({ ...doc, photos: next });
  };

  const addPage = () => {
    const next = photos.slice();
    for (let i = 0; i < 4; i++) next.push({ label: DEF_LABELS[i], src: '', fit: 'cover', pos: '50% 50%' });
    onChange({ ...doc, photos: next });
  };
  const removePage = () => {
    if (photos.length <= 4) return;
    onChange({ ...doc, photos: photos.slice(0, photos.length - 4) });
  };

  const pages = pageCount(doc);
  const fileName = autoFileName(doc, 'pdf');

  return (
    <div className="ed">
      <div className={'ed-form' + (mobileTab === 'preview' ? ' hide-m' : '')}>
        {savedAt && <div className="ed-saved">{DOC_TYPES[doc.type as 'photo' | 'report'].saveLabel}에 저장됨 · {savedAt}{syncOn ? ' · 서버 동기화' : ''}</div>}

        <section className="card">
          <div className="card-h"><h3>기본 정보</h3><div className="sp" /><span className="hint">앞장에 인쇄되는 항목</span></div>
          <div className="card-b">
            <div className="fg">
              <Field label="현장명" value={doc.site} onChange={(v: string) => set('site', v)} placeholder="예: ○○아파트" span={2} />
              <Field label="동" value={doc.dong} onChange={(v: string) => set('dong', v)} placeholder="101" />
              <Field label="호기" value={doc.ho} onChange={(v: string) => set('ho', v)} placeholder="1" />
              <Field label="교체 자재" value={doc.part} onChange={(v: string) => set('part', v)} placeholder="예: 도어머신" span={2} />
              <Field label={isReport ? '처리 날짜' : '교체 날짜'} value={doc.date} onChange={(v: string) => set('date', v)} type="date" span={2} />
              {isReport && <Field label="접수 일시" value={doc.receivedAt} onChange={(v: string) => set('receivedAt', v)} placeholder="예: 2026-09-12 09:40" span={2} />}
              {isReport && <Field label="처리 일시" value={doc.doneAt} onChange={(v: string) => set('doneAt', v)} placeholder="예: 2026-09-12 12:10" />}
            </div>
            {!isReport && (
              <div style={{ marginTop: 12 }}>
                <Area label="교체 사유" value={doc.reason} onChange={(v: string) => set('reason', v)} rows={2} placeholder="예: 마모로 인한 구동 불량" />
              </div>
            )}
            <div className="docno-line">
              문서번호 <b>{docNoOf(doc)}</b> <span>· 날짜와 동/호기로 자동 생성</span>
            </div>
          </div>
        </section>

        {isReport && (
          <section className="card">
            <div className="card-h"><h3>고장 처리 내용</h3><div className="sp" /><span className="hint">보고서 본문</span></div>
            <div className="card-b fg-col">
              <Area label="1. 고장 증상" value={doc.symptom} onChange={(v: string) => set('symptom', v)} rows={3} />
              <Area label="2. 원인 분석" value={doc.cause} onChange={(v: string) => set('cause', v)} rows={3} />
              <Area label="3. 조치 내용" value={doc.action} onChange={(v: string) => set('action', v)} rows={4} />
              <Area label="4. 소요 자재" value={doc.parts} onChange={(v: string) => set('parts', v)} rows={2} placeholder="예: 도어머신 1SET" />
            </div>
          </section>
        )}

        <section className="card">
          <div className="card-h">
            <h3>사진</h3><div className="sp" />
            <span className="hint">{photos.filter((p: any) => p.src || p.path).length}장 · {pages - (isReport ? 0 : 1)}면</span>
            <button className="btn ghost sm" onClick={() => bulkRef.current?.click()}>여러 장 넣기</button>
            {!isReport && <button className="btn ghost sm" onClick={addPage}>+ 면 추가</button>}
            {!isReport && photos.length > 4 && <button className="btn ghost sm" onClick={removePage}>마지막 면 삭제</button>}
          </div>
          <div className="card-b">
            <div className={'photo-grid' + (isReport ? ' r2' : '')}>
              {photos.slice(0, isReport ? 2 : photos.length).map((p, i) => (
                <PhotoCell key={i} p={p} compact={isReport}
                  onPick={(files: FileList) => pickInto(i, files)}
                  onChange={(patch: any) => {
                    const next = photos.slice();
                    next[i] = { ...next[i], ...patch };
                    onChange({ ...doc, photos: next });
                  }}
                  onClear={() => {
                    const next = photos.slice();
                    next[i] = { ...next[i], src: '' };
                    onChange({ ...doc, photos: next });
                  }} />
              ))}
            </div>
            <p className="photo-tip">
              사진은 칸 크기에 맞춰 자동으로 조정됩니다. 잘리는 부분이 어색하면 사진에 마우스를 올려 <b>칸 채우기 / 전체 보기</b>와 <b>위치</b>를 바꿔보세요.
              {!isReport && ' 한 면에 4장씩 들어가고, 5장부터는 다음 면으로 넘어갑니다.'}
            </p>
            <input ref={bulkRef} type="file" accept="image/*" multiple hidden
              onChange={(e) => { if (e.target.files?.length) bulkAdd(e.target.files); e.target.value = ''; }} />
          </div>
        </section>

        <section className="card">
          <div className="card-h"><h3>서명 · 저장 정보</h3><div className="sp" /><span className="hint">파일명은 자동</span></div>
          <div className="card-b">
            <div className="fg">
              <Field label="작성자" value={doc.author} onChange={(v: string) => set('author', v)} placeholder="예: 홍길동" />
              <Field label="직책" value={doc.authorTitle} onChange={(v: string) => set('authorTitle', v)} placeholder="예: 대리" />
              {isReport && <Field label="확인자" value={doc.checker} onChange={(v: string) => set('checker', v)} placeholder="예: 김철수 과장" />}
              <Field label="회사명(상단 표기)" value={doc.company} onChange={(v: string) => set('company', v)} placeholder="예: ○○엘리베이터" span={2} />
            </div>
            <div className="fname">
              <span className="fname-k">저장 파일명</span>
              <code className="fname-v">{fileName}</code>
            </div>
          </div>
        </section>

        <div className="ed-bottom">
          <UiButton variant="tonal" onClick={onPrint}>PDF로 저장</UiButton>
          <UiButton variant="primary" onClick={onSave} disabled={saving}>{saving ? '저장 중…' : `${DOC_TYPES[doc.type as 'photo' | 'report'].saveLabel}에 저장`}</UiButton>
        </div>
      </div>

      <aside className={'ed-pv' + (mobileTab === 'form' ? ' hide-m' : '')}>
        <div className="pv-bar">
          <span className="pv-t">A4 미리보기</span>
          <span className="pv-n">{pages}장</span>
        </div>
        <Preview doc={doc} />
        <div className="pv-note">PDF 저장 결과와 동일한 배치입니다.</div>
      </aside>

      <div className="ed-mtab">
        <button className={mobileTab === 'form' ? 'on' : ''} onClick={() => setMobileTab('form')}>입력</button>
        <button className={mobileTab === 'preview' ? 'on' : ''} onClick={() => setMobileTab('preview')}>미리보기</button>
      </div>
    </div>
  );
}

/* ───────── 일괄 작성 ───────── */
function Batch({ profile, initialType, onCancel, onDone, notify }: any) {
  const [base, setBase] = useState<any>({
    type: initialType || 'photo', site: '', date: todayStr(),
    company: profile.company, author: profile.author, authorTitle: profile.authorTitle,
  });
  const [rows, setRows] = useState([
    { dong: '', ho: '', part: '', reason: '' },
    { dong: '', ho: '', part: '', reason: '' },
  ]);
  const [shared, setShared] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const upRef = useRef<HTMLInputElement>(null);

  const isReport = base.type === 'report';
  const meta = DOC_TYPES[base.type as 'photo' | 'report'];
  const sharedLabels = isReport ? ['고장 부위', '조치 후'] : DEF_LABELS;

  const setRow = (i: number, k: string, v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const valid = rows.filter((r) => r.dong || r.ho || r.part);

  const addPhotos = async (files: FileList) => {
    const out = shared.slice();
    for (const f of Array.from(files).filter((x) => x.type.startsWith('image/'))) {
      try { out.push(String(await readImage(f))); } catch (e) {}
    }
    setShared(out);
  };

  const run = async () => {
    if (!valid.length) { notify('동/호기나 자재를 한 줄 이상 입력해 주세요.'); return; }
    setSaving(true);
    const made: Doc[] = [];
    for (const r of valid) {
      const d = emptyDoc(base.type, profile);
      Object.assign(d, {
        site: base.site, company: base.company, author: base.author, authorTitle: base.authorTitle,
        dong: r.dong, ho: r.ho, part: r.part, reason: r.reason, date: base.date,
      });
      d.docNo = docNoOf(d);
      if (base.type === 'photo') {
        d.photos = DEF_LABELS.map((l: string, k: number) => ({ label: l, src: shared[k] || '', fit: 'cover', pos: '50% 50%' })) as Photo[];
      } else {
        d.photos = [
          { label: '고장 부위', src: shared[0] || '', fit: 'cover', pos: '50% 50%' },
          { label: '조치 후', src: shared[1] || '', fit: 'cover', pos: '50% 50%' },
        ] as Photo[];
        d.symptom = r.reason;
      }
      await saveDoc(d);
      /* 96단계 — 로그인 상태면 서버에도 올린다(실패해도 로컬 저장은 유지) */
      try {
        const syncUser = await getDocsSyncUser();
        if (syncUser) {
          const r = await saveDocToServer(d, syncUser);
          if (r.ok && r.doc) { Object.assign(d, r.doc); await saveDoc(d); }
        }
      } catch (e) { /* 서버 실패는 로컬 저장을 막지 않는다 */ }
      made.push(d);
    }
    setSaving(false);
    notify(`${meta.short} ${made.length}건을 저장했습니다.`);
    onDone(made);
  };

  return (
    <>
      <PageHeader
        className="docs-hdr"
        onBack={onCancel}
        backLabel="목록"
        maxWidth={1080}
        eyebrow={isReport ? '같은 현장 여러 호기 → 줄마다 보고서 하나' : '같은 현장 여러 호기 → 줄마다 사진철 하나'}
        title={`${meta.short} 여러 건`}
        right={
          <>
            <HeaderButton variant="secondary" onClick={onCancel}>취소</HeaderButton>
            <HeaderButton variant="primary" onClick={run} disabled={saving}>{saving ? '만드는 중…' : `${valid.length}건 만들기`}</HeaderButton>
          </>
        }
      />

      <section className="card">
        <div className="card-h"><h3>공통 정보</h3><div className="sp" /><span className="hint">모든 줄에 똑같이 들어갑니다</span></div>
        <div className="card-b">
          <div className="fg">
            <div className="fd fd-full">
              <span className="fd-l">서류 종류</span>
              <div className="typesw">
                {(['photo', 'report'] as const).map((k) => (
                  <button key={k} type="button" className={'tsw' + (base.type === k ? ' on' : '')}
                    onClick={() => setBase({ ...base, type: k })}>
                    <b>{DOC_TYPES[k].short}</b>
                    <span>{k === 'photo' ? '표지 + 사진 4칸' : '증상 · 원인 · 조치'}</span>
                  </button>
                ))}
              </div>
            </div>
            <Field label="현장명" value={base.site} onChange={(v: string) => setBase({ ...base, site: v })} placeholder="예: ○○아파트" span={2} />
            <Field label="날짜" value={base.date} onChange={(v: string) => setBase({ ...base, date: v })} type="date" />
            <Field label="작성자" value={base.author} onChange={(v: string) => setBase({ ...base, author: v })} placeholder="예: 홍길동" />
            <Field label="직책" value={base.authorTitle} onChange={(v: string) => setBase({ ...base, authorTitle: v })} placeholder="예: 대리" />
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-h">
          <h3>{isReport ? '호기별 고장' : '호기 목록'}</h3><div className="sp" />
          <span className="hint">{valid.length}건</span>
          <button className="btn ghost sm" onClick={() => setRows([...rows, { dong: '', ho: '', part: '', reason: '' }])}>+ 줄 추가</button>
        </div>
        <div className="card-b">
          <div className="batch-head"><span>동</span><span>호기</span><span>{isReport ? '고장 부위' : '교체 자재'}</span><span>{isReport ? '증상' : '교체 사유'}</span><span /></div>
          {rows.map((r, i) => (
            <div className="batch-row" key={i}>
              <input className="fd-i" value={r.dong} onChange={(e) => setRow(i, 'dong', e.target.value)} placeholder="101" />
              <input className="fd-i" value={r.ho} onChange={(e) => setRow(i, 'ho', e.target.value)} placeholder="1" />
              <input className="fd-i" value={r.part} onChange={(e) => setRow(i, 'part', e.target.value)} placeholder={isReport ? '도어머신 · 도어롤러' : '도어머신'} />
              <input className="fd-i" value={r.reason} onChange={(e) => setRow(i, 'reason', e.target.value)} placeholder={isReport ? '예: 문이 닫히지 않음' : '예: 개폐 불량'} />
              <button className="rm" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)} title="줄 삭제">✕</button>
            </div>
          ))}
          <p className="photo-tip">
            {isReport
              ? <>줄마다 문서번호가 <b>날짜-동</b> 형식으로 자동 생성되고, 파일명은 <b>현장_동호기_고장처리보고서_날짜.pdf</b>로 저장됩니다.</>
              : <>줄마다 문서번호가 <b>날짜-동</b> 형식으로 자동 생성되고, 파일명은 <b>현장_동호기_자재_날짜.pdf</b>로 저장됩니다.</>}
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-h">
          <h3>공통 사진</h3><div className="sp" />
          <span className="hint">{Math.min(shared.length, sharedLabels.length)}장 · 모든 문서에 같은 사진이 들어갑니다</span>
          <button className="btn ghost sm" onClick={() => upRef.current?.click()}>사진 넣기</button>
        </div>
        <div className="card-b">
          <div className={'shared-strip' + (isReport ? ' two' : '')}>
            {sharedLabels.map((l: string, i: number) => (
              <div className="sh" key={l}>
                <span className="sh-l">{l}</span>
                <div className="sh-ph" onClick={() => upRef.current?.click()}>
                  {shared[i] ? <img src={shared[i]} alt="" /> : <span>+</span>}
                </div>
              </div>
            ))}
          </div>
          <input ref={upRef} type="file" accept="image/*" multiple hidden
            onChange={(e) => { if (e.target.files?.length) addPhotos(e.target.files); e.target.value = ''; }} />
          <p className="photo-tip">
            {isReport
              ? <>고장 부위와 조치 후 사진이 모든 보고서에 같은 순서로 들어갑니다. 사진 없이도 보고서는 만들어집니다.</>
              : <>사진 없이도 서류는 만들어지고, 나중에 각 문서를 열어 사진만 채워 넣을 수 있습니다.</>}
          </p>
        </div>
      </section>
    </>
  );
}

/* ───────── 페이지 ───────── */
/* [lf-docs-bin-menu] 도구 메뉴 (가져오기 · 백업 · 여러 건 한 번에) */
/* [lf-docs-batch-split] '여러 건 한 번에'를 자재교체 사진철 / 고장처리 보고서 두 줄로 나눈다
   [lf-docs-tools-sheet] 폭 860px 이하에서는 오른쪽 정렬 드롭다운 대신
   화면 아래에서 올라오는 시트로 바꾼다. 좁은 요소를 기준으로 잡아
   왼쪽으로 잘리던 문제가 구조적으로 사라진다. */
function DocsTools({ open, setOpen, onImport, onBackup, onBatch, syncOn }: any) {
  const ICONS: Record<string, React.ReactNode> = {
    in: <><path d="M12 3.6v9.6m0 0 3.3-3.3M12 13.2 8.7 9.9" /><path d="M4.8 15.4v3.2a1.6 1.6 0 0 0 1.6 1.6h11.2a1.6 1.6 0 0 0 1.6-1.6v-3.2" /></>,
    out: <><path d="M12 13.2V3.6m0 0 3.3 3.3M12 3.6 8.7 6.9" /><path d="M4.8 15.4v3.2a1.6 1.6 0 0 0 1.6 1.6h11.2a1.6 1.6 0 0 0 1.6-1.6v-3.2" /></>,
    photo: <><rect x="3.4" y="5.6" width="17.2" height="12.8" rx="2.2" /><circle cx="9" cy="10.4" r="1.5" /><path d="M4.6 16.6l4.5-4.1 3.3 3 3-2.6 3.9 3.3" /></>,
    report: <><path d="M6.4 3.4h7.6l4.6 4.6v12.6H6.4z" /><path d="M13.8 3.6v4.6h4.6" /><path d="M9.2 12.4h5.6M9.2 15.8h4" /></>,
    parts: <><path d="M4.2 7.4 12 3.4l7.8 4v9.2L12 20.6 4.2 16.6z" /><path d="M4.2 7.4 12 11.4l7.8-4M12 11.4v9.2" /></>,
  };
  const fileItems = [
    { k: 'in', t: '가져오기', d: '백업 파일(.json)에서 서류 불러오기', run: onImport },
    { k: 'out', t: '백업', d: '내 서류 전부를 파일 하나로 내려받기', run: onBackup },
  ];
  const batchItems = [
    { k: 'photo', t: '자재교체 사진철 여러 건', d: '표지 + 사진 4칸 · 여러 호기를 한 번에', run: () => onBatch('photo') },
    { k: 'report', t: '고장처리 보고서 여러 건', d: '증상·원인·조치 · 여러 호기를 한 번에', run: () => onBatch('report') },
  ];
  const row = (it: any) => (
    <button key={it.k} role="menuitem" className="tm-item" onClick={() => { setOpen(false); it.run(); }}>
      <span className="tm-ic">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          {ICONS[it.k]}
        </svg>
      </span>
      <span className="tm-tx"><b>{it.t}</b><span>{it.d}</span></span>
      <svg className="tm-go" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );
  return (
    <>
      <HeaderButton
        variant="secondary"
        className={'tools-btn' + (open ? ' on' : '')}
        onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        icon="tools"
        caret
      >
        도구
      </HeaderButton>
      {open && (
        <>
          {/* 시트 뒤를 덮는 막 — 바깥을 누르면 닫힌다 */}
          <div className="toolsheet-bg" onClick={() => setOpen(false)} />
          <div className="tools-menu" role="menu">
            <div className="toolsheet-h">
              <b>도구</b>
              <button className="ts-x" onClick={() => setOpen(false)} aria-label="닫기">✕</button>
            </div>
            <div className="tm-h">파일</div>
            {fileItems.map(row)}
            <div className="tm-h">작성</div>
            {batchItems.map(row)}
            <div className="tm-f">저장 위치 · {syncOn ? '이 PC + 회사 서버 (자동 동기화)' : '이 PC(브라우저) 안'}</div>
          </div>
        </>
      )}
    </>
  );
}

export default function DocsPage() {
  const confirm = useConfirm();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'list' | 'edit' | 'batch'>('list');
  const [doc, setDoc] = useState<Doc | null>(null);
  const [tab, setTab] = useState<'photo' | 'report' | 'opinion'>('photo');
  const [batchType, setBatchType] = useState<'photo' | 'report'>('photo');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [q, setQ] = useState('');
  const [month, setMonth] = useState('');
  const [printTarget, setPrintTarget] = useState<Doc | null>(null);
  const [profile] = useState(() => (typeof window === 'undefined' ? { company: '', author: '', authorTitle: '' } : loadProfile()));
  const fileRef = useRef<HTMLInputElement>(null);

  /* 96단계 — 서버 동기화 상태 (로그인 계정 · 회사 전용 site_documents · 사진 docs-photos)
     · 로그인 안 했거나 서버 실패 → 기존처럼 이 PC(IndexedDB)에만 저장 (로컬 캐시는 항상 유지) */
  const [syncUser, setSyncUser] = useState<DocsSyncUser | null>(null);
  const [serverReady, setServerReady] = useState(false);
  const [localOnly, setLocalOnly] = useState<Doc[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  /* [lf-docs-bin-menu] 도구 메뉴 열림 상태 · 바깥 클릭 / Esc 로 닫힘 */
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setToolsOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [toolsOpen]);

  const notify = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(''), 2800);
  };

  /* 이 PC 캐시(IndexedDB) + 서버(site_documents) 병합 — id 기준, 서버에 없는 로컬 문서는 localOnly 로 안내 */
  const mergeWithServer = async (local: Doc[], user: DocsSyncUser | null): Promise<{ docs: Doc[]; localOnly: Doc[] }> => {
    if (!user) { setServerReady(false); setLocalOnly([]); return { docs: local, localOnly: [] }; }
    const srv = await loadServerDocs(user);
    if (!srv.ok) { setServerReady(false); setLocalOnly([]); return { docs: local, localOnly: [] }; }
    const merged = mergeDocs(local, srv.docs);
    setServerReady(true);
    setLocalOnly(merged.localOnly);
    return merged;
  };

  useEffect(() => {
    (async () => {
      const local = await loadDocs();
      setDocs(local);
      setLoading(false);
      const user = await getDocsSyncUser();
      setSyncUser(user);
      if (!user) return;
      const merged = await mergeWithServer(local, user);
      setDocs(merged.docs);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = async () => {
    const local = await loadDocs();
    const user = syncUser ?? (await getDocsSyncUser());
    const merged = await mergeWithServer(local, user);
    setDocs(merged.docs);
  };

  const ofType = (t: string) => docs.filter((d) => d.type === t);
  /* 소견서는 문서가 아니라 참고 자료라 목록 건수를 따로 세지 않는다 */
  const isOpinion = tab === 'opinion';
  const thisMonth = kstToday().slice(0, 7);   // KST 이번 달 — UTC toISOString 은 KST 매월 1일 00:00~08:59 에 전월이 된다

  const newDoc = (t: 'photo' | 'report') => {
    setTab(t);
    setDoc(emptyDoc(t, profile));
    setSavedAt('');
    setView('edit');
  };

  const save = async () => {
    if (!doc) return;
    setSaving(true);
    /* 97단계 — 저장 직전 사진 자동 압축(긴 변 1280px · WebP 우선 0.78). 새 사진은 고를 때 이미 압축되고,
       예전 저장본·가져오기처럼 큰 원본 data URL 이 남아 있을 때만 여기서 줄인다 */
    let stamped: Doc = { ...doc, updatedAt: new Date().toISOString(), docNo: docNoOf(doc) };
    try {
      const comp = await compactPhotoList(Array.isArray(doc.photos) ? doc.photos : []);
      if (comp.changed) stamped = { ...stamped, photos: comp.photos };
    } catch (e) { /* 압축 실패 시 원본 그대로 저장 */ }
    await saveDoc(stamped);
    let next: Doc = stamped;
    let syncNote = '';
    const user = syncUser ?? (await getDocsSyncUser());
    if (user) {
      try {
        const r = await saveDocToServer(stamped, user);
        if (r.ok && r.doc) { next = r.doc; await saveDoc(next); }
        else syncNote = ' (서버 동기화 실패 — 이 PC에만 저장됨)';
      } catch (e) {
        syncNote = ' (서버 동기화 실패 — 이 PC에만 저장됨)';
      }
    }
    setDoc(next);
    await refresh();
    setSaving(false);
    setTab(next.type);
    setSavedAt(new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }));
    notify(`${DOC_TYPES[next.type as 'photo' | 'report'].saveLabel}에 저장했습니다${syncNote} · ` + autoFileName(next, 'pdf'));
  };

  const del = async (d: Doc) => {
    if (!(await confirm({
      title: '서류를 삭제할까요?',
      body: `"${docTitle(d)}" 서류를 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    /* 로그인 상태면 서버(소프트 삭제)를 먼저 — 서버 삭제가 실패하면 문서를 남긴다(다음에 되살아나는 것 방지) */
    const user = syncUser ?? (await getDocsSyncUser());
    if (user) {
      try {
        const r = await deleteDocOnServer(d.id, user);
        if (!r.ok) { notify('서버에서 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'); return; }
      } catch (e) {
        notify('서버에서 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
        return;
      }
    }
    await removeDoc(d.id, d.type);
    await refresh();
    if (doc && doc.id === d.id) { setDoc(null); setView('list'); }
    notify('삭제했습니다.');
  };

  /* 목록에서 열기 — 서버에서 받은 문서는 사진 원본을 Storage 에서 내려받아 채운다(작업 중 덮어쓰지 않게 안전 확인) */
  const openDoc = (d: Doc) => {
    setDoc(d); setSavedAt(''); setView('edit');
    if ((d.photos || []).some((p: any) => p.path && !p.src)) {
      hydrateDocPhotos(d).then((full) => {
        setDoc((cur) => {
          if (!cur || cur.id !== full.id) return cur;
          const before = (d.photos || []).map((p: any) => p.src || '').join('|');
          const now = (cur.photos || []).map((p: any) => p.src || '').join('|');
          return now === before ? { ...cur, photos: full.photos } : cur;
        });
      }).catch(() => {});
    }
  };

  /* 내 PC 저장본 → 서버로 올리기 (id 중복 방지 · 로컬 저장본은 지우지 않는다) */
  const migrate = async () => {
    const user = syncUser ?? (await getDocsSyncUser());
    if (!user) return;
    const local = await loadDocs();
    const srv = await loadServerDocs(user);
    const have = new Set((srv.ok ? srv.docs : []).map((x) => String(x.id)));
    const targets = local.filter((x) => !have.has(String(x.id)));
    if (!targets.length) { await refresh(); notify('이미 모든 저장본이 서버에 있어요.'); return; }
    setSyncBusy(true);
    try {
      const res = await migrateLocalDocsToServer(targets, user, (done, total) => setSyncMsg(`올리는 중… ${done}/${total}`));
      /* 올라간 문서의 사진 경로를 로컬에도 기록(다음 저장 때 재업로드 방지) — 로컬 문서는 그대로 남긴다 */
      for (const up of res.docs) { try { await saveDoc(up); } catch (e) { /* 무시 */ } }
      await refresh();
      if (res.failed === 0) notify(`서버로 ${res.uploaded}건을 올렸어요.` + (res.skipped ? ` (이미 있던 ${res.skipped}건 건너뜀)` : ''));
      else notify(`${res.uploaded}건 올림 · ${res.failed}건 실패` + (res.errors[0] ? ' — ' + res.errors[0] : ''));
    } catch (e) {
      notify('서버로 올리지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    setSyncBusy(false);
    setSyncMsg('');
  };

  const print = async (d?: Doc) => {
    let target = d || doc;
    if (!target) return;
    setBusy('PDF 만드는 중…');
    try { target = await hydrateDocPhotos(target); } catch (e) { /* 사진 없이 진행 */ }
    setPrintTarget(target);
    await new Promise((r) => setTimeout(r, 280));
    try {
      const name = await exportDocPDF(target);
      notify('PDF 저장 완료 · ' + name);
    } catch (e) {
      console.warn(e);
      notify('PDF 생성에 실패했습니다. 브라우저 인쇄(Ctrl+P)를 이용해 주세요.');
    }
    setBusy('');
  };

  const exportBackup = () => {
    const blob = new Blob([JSON.stringify({ v: 2, exportedAt: new Date().toISOString(), docs }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `각종서류_백업_${todayStr()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    notify('백업 파일을 내려받았습니다.');
  };

  const importBackup = async (files: FileList) => {
    const f = files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : data.docs || [];
      if (!list.length) { notify('가져올 서류가 없습니다.'); return; }
      for (const d of list) {
        d.id = d.id || uid();
        /* 97단계 — 백업 JSON 의 큰 사진도 저장 전에 압축(작은 사진·실패는 그대로 통과) */
        try {
          if (Array.isArray(d.photos)) {
            const comp = await compactPhotoList(d.photos);
            if (comp.changed) d.photos = comp.photos;
          }
        } catch (e) { /* 원본 유지 */ }
        await saveDoc(d);
      }
      await refresh();
      notify(`${list.length}건을 가져왔습니다.`);
    } catch (e) {
      notify('백업 파일을 읽지 못했습니다.');
    }
  };

  const shown = ofType(tab).filter((d) => {
    if (month && kstMonthOf(d.updatedAt) !== month) return false;
    if (q) {
      const hay = [d.site, d.dong, d.ho, d.part, d.reason, d.author, d.symptom].join(' ');
      if (!hay.includes(q.trim())) return false;
    }
    return true;
  }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  /* 소견서는 서류 종류가 아니므로 목록 메타는 항상 사진철 기준으로 잡는다 */
  const meta = DOC_TYPES[isOpinion ? 'photo' : (tab as 'photo' | 'report')];
  const printing = printTarget || doc;

  return (
    <div className="docsRoot">
      {loading ? (
        <div className="loading">불러오는 중…</div>
      ) : view === 'list' ? (
        <>
        <PageHeader
          maxWidth={1080}
          style={{ zIndex: 60 }}
          eyebrow="자재교체 사진철 · 고장처리 보고서"
          title="각종서류"
          right={
            /* [lf-docs-bin-menu] 가져오기 / 백업 / 여러 건 → 한 개의 '도구' 메뉴 */
            <div className="tools" ref={toolsRef}>
              <DocsTools open={toolsOpen} setOpen={setToolsOpen} syncOn={!!syncUser && serverReady}
                onImport={() => fileRef.current?.click()}
                onBackup={exportBackup}
                onBatch={(t: 'photo' | 'report') => { setBatchType(t); setView('batch'); }}
                />
            </div>
          }
        />
        <main className="main">
          <DocsSyncBanner count={syncUser ? localOnly.length : 0} busy={syncBusy} progress={syncMsg} onMigrate={migrate} />
          <p style={{ fontSize: 12.5, color: LF.muted, margin: '0 0 14px', lineHeight: 1.55 }}>
            자재교체 사진철과 고장처리 보고서를 <b>저장함을 나누어</b>{' '}
            {syncUser
              ? (serverReady
                ? '내 PC와 회사 서버에 함께 보관합니다. 폰·PC 어디서 로그인해도 같은 서류를 봅니다.'
                : '내 PC에 보관합니다. 서버에 연결하지 못해 지금은 이 기기에만 저장됩니다.')
              : '내 PC에 보관합니다. 로그인하면 서버에 함께 저장되어 폰·PC에서 같이 볼 수 있어요.'}
          </p>

          {/* [lf-docs-bin-menu] 저장함은 '고르는 카드' — 지금 보는 곳 / 눌러서 전환을 글자로 표시 */}
          <div className="binsw-h">
            <b>각종서류 저장함 2개 · 소견서 · 점검 일정 · 견적서</b>
            <span>앞의 두 카드는 서류 저장함 · 나머지는 각 화면으로 이동합니다</span>
          </div>

          <div className="binsw" role="tablist" aria-label="저장함 선택">
            {(['photo', 'report'] as const).map((k) => {
              const on = tab === k;
              const n = ofType(k).length;
              const monthN = ofType(k).filter((d) => kstMonthOf(d.updatedAt) === thisMonth).length;
              const recent = ofType(k).slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
              return (
                <button key={k} role="tab" aria-selected={on} onClick={() => setTab(k)}
                  className={'bin2 ' + (k === 'report' ? 'b' : 'a') + (on ? ' on' : '')}>
                  <span className="b2-top">
                    <span className="b2-ic" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        {k === 'photo'
                          ? <><rect x="3.4" y="5.6" width="17.2" height="12.8" rx="2.2" /><circle cx="9" cy="10.4" r="1.5" /><path d="M4.6 16.6l4.5-4.1 3.3 3 3-2.6 3.9 3.3" /></>
                          : <><path d="M6.4 3.4h7.6l4.6 4.6v12.6H6.4z" /><path d="M13.8 3.6v4.6h4.6" /><path d="M9.2 12.4h5.6M9.2 15.8h4" /></>}
                      </svg>
                    </span>
                    <b className="b2-tt">{DOC_TYPES[k].saveLabel}</b>
                    <span className="b2-n">{n}<em>건</em></span>
                  </span>
                  <span className="b2-d">{DOC_TYPES[k].desc}</span>
                  <span className="b2-ft">
                    <span className="b2-s">{on ? '지금 보는 중' : '눌러서 전환'}</span>
                    <span className="b2-m">이번 달 {monthN}건 · 최근 {recent ? String(recent.updatedAt || '').slice(5, 10).replace('-', '/') : '—'}</span>
                  </span>
                </button>
              );
            })}

            {/* [lf-docs-opinion] 소견서 — 서류가 아니라 참고 자료. 카드를 누르면 소견서 화면으로 간다 */}
            <button role="tab" aria-selected={isOpinion} onClick={() => { window.location.href = '/docs/opinion'; }}
              className={'bin2 c' + (isOpinion ? ' on' : '')}>
              <span className="b2-top">
                <span className="b2-ic" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.4 3.4h7.6l4.6 4.6v12.6H6.4z" /><path d="M13.8 3.6v4.6h4.6" />
                    <path d="M9.2 12.2h5.6M9.2 15.4h3.6" />
                  </svg>
                </span>
                <b className="b2-tt">소견서</b>
                <span className="b2-n">68<em>종</em></span>
              </span>
              <span className="b2-d">부품 교체주기 · 점검 포인트 · 내 사진</span>
              <span className="b2-ft">
                <span className="b2-s">{isOpinion ? '지금 보는 중' : '눌러서 열기'}</span>
                <span className="b2-m">엘리베이터 49 · 에스컬레이터 19</span>
              </span>
            </button>
            {/* [lf-docs-schedule] 승강기 점검 일정 — 회사 로고가 들어간 A4 안내문. 누르면 일정 화면으로 간다 */}
            <button role="tab" aria-selected={false} onClick={() => { window.location.href = '/docs/schedule'; }}
              className="bin2 d">
              <span className="b2-top">
                <span className="b2-ic" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.6" y="5" width="16.8" height="15" rx="2.2" /><path d="M3.6 9.6h16.8M8 3.4v3.2M16 3.4v3.2" /><path d="M12 12.6v2.6l1.8 1.1" />
                  </svg>
                </span>
                <b className="b2-tt">승강기 점검 일정</b>
                <span className="b2-n">A4</span>
              </span>
              <span className="b2-d">점검 날짜 · 시작/종료 시간 · 회사 로고 안내문</span>
              <span className="b2-ft">
                <span className="b2-s">눌러서 열기</span>
                <span className="b2-m">자동 저장 · PDF</span>
              </span>
            </button>
            {/* [Phase 2] 견적서 — 현장 견적 화면으로 가는 빠른 링크 카드 (조회·저장 없음) */}
            <button role="tab" aria-selected={false} onClick={() => { window.location.href = '/quote'; }}
              className="bin2 e">
              <span className="b2-top">
                <span className="b2-ic" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.4 3.4h7.6l4.6 4.6v12.6H6.4z" /><path d="M13.8 3.6v4.6h4.6" />
                    <path d="M9.2 12.4h4.2M9.2 15.6h4.2" /><path d="M15.6 17.6h.01" />
                  </svg>
                </span>
                <b className="b2-tt">견적서</b>
                <span className="b2-n">A4</span>
              </span>
              <span className="b2-d">현장 견적 작성·승인·PDF</span>
              <span className="b2-ft">
                <span className="b2-s">눌러서 열기</span>
                <span className="b2-m">승인 · 인쇄</span>
              </span>
            </button>
          </div>

          {isOpinion ? (
            <div className="emptybox">
              <b>소견서는 서류가 아닙니다</b>
              <p>부품 68종의 교체주기 · 점검 포인트 · 교체 기준과, 현장에서 찍은 사진을 모아 둡니다. 아래 버튼으로 여세요.</p>
              <div className="eb-btns">
                <UiButton variant="primary" onClick={() => { window.location.href = '/docs/opinion'; }}>소견서 열기</UiButton>
              </div>
            </div>
          ) : (
          <>
          <div className="sectionhead">
            <h2>{meta.label} <span>{ofType(tab).length}건</span></h2>
            <div className="sp" />
            <select className="lf-select" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="월 선택"
              style={{ ...lfSelectStyle, height: 40 }}>
              <option value="">전체 기간</option>
              {Array.from(new Set([thisMonth, ...docs.map((d) => kstMonthOf(d.updatedAt))].filter(Boolean)))
                .sort().reverse().map((ym) => (
                  <option key={ym} value={ym}>{ym.slice(0, 4)}년 {Number(ym.slice(5, 7))}월</option>
                ))}
            </select>
            <div className="docs-search">
              <SearchBar value={q} onChange={setQ} placeholder="현장명·동·호기·자재 검색"
                inputStyle={{ height: 40, borderRadius: 10, fontSize: 13.5, padding: '0 40px 0 38px' }} />
            </div>
            <UiButton variant="primary" height={40} onClick={() => newDoc(tab)}>{meta.short} 만들기</UiButton>
          </div>

          {ofType(tab).length === 0 ? (
            <div className="emptybox">
              <b>{meta.saveLabel}이 비어 있습니다</b>
              <p>{meta.desc}</p>
              <div className="eb-btns">
                <UiButton variant="primary" onClick={() => newDoc(tab)}>{meta.short} 만들기</UiButton>
                <UiButton variant="secondary" onClick={() => { setBatchType(tab); setView('batch'); }}>{meta.short} 여러 건</UiButton>
              </div>
            </div>
          ) : shown.length === 0 ? (
            <div className="emptybox sm"><b>조건에 맞는 서류가 없습니다</b></div>
          ) : (
            <>
              <div className="tablewrap desk-only">
                <table>
                  <thead>
                    <tr>
                      <th>서류</th><th>현장</th><th>동/호기</th><th>자재 · 사유</th><th>날짜</th><th className="r">사진</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((d) => (
                      <tr key={d.id} onClick={() => openDoc(d)}>
                        <td>
                          <span className={'tag ' + (d.type === 'report' ? 't-b' : 't-a')}>{DOC_TYPES[d.type as 'photo' | 'report'].badge}</span>
                          <div className="cellsub">{String(d.updatedAt || '').slice(0, 10)} 저장</div>
                        </td>
                        <td className="strong">{d.site || '—'}</td>
                        <td>{[d.dong && d.dong + '동', d.ho && d.ho + '호기'].filter(Boolean).join(' ') || '—'}</td>
                        <td className="wrap">
                          <b>{d.part || '—'}</b>
                          {d.reason && <span>{d.reason}</span>}
                          {d.type === 'report' && d.symptom && <span>{d.symptom}</span>}
                        </td>
                        <td className="mono">{d.date || '—'}</td>
                        <td className="r mono">{(d.photos || []).filter((p: any) => p.src || p.path).length}</td>
                        <td className="r" onClick={(e) => e.stopPropagation()}>
                          <button className="btn tiny" onClick={() => print(d)}>PDF</button>
                          <button className="btn tiny danger" onClick={() => del(d)}>삭제</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="cardlist mob-only">
                {shown.map((d) => (
                  <UiCard key={d.id} accent={d.type === 'report' ? LF.warn : LF.accent} padding={14}
                    style={{ marginBottom: 8 }}
                    onClick={() => openDoc(d)}>
                    <div className="dcard-top">
                      <span className={'tag ' + (d.type === 'report' ? 't-b' : 't-a')}>{DOC_TYPES[d.type as 'photo' | 'report'].badge}</span>
                      <b>{d.site || '—'}</b>
                      <span className="mono dim">{[d.dong && d.dong + '동', d.ho && d.ho + '호기'].filter(Boolean).join(' ')}</span>
                    </div>
                    <div className="dcard-mid">{d.part || '—'}{d.reason ? ' · ' + d.reason : ''}</div>
                    <div className="dcard-bot">
                      <span className="mono">{d.date}</span>
                      <span>{autoFileName(d, 'pdf')}</span>
                    </div>
                  </UiCard>
                ))}
              </div>
            </>
          )}

          </>
          )}

          <div className="store-note">
            <b>저장 위치</b>{' '}
            {syncUser
              ? (serverReady
                ? '이 브라우저(내 PC) 캐시 + 회사 전용 서버(로그인 계정). 사진은 비공개 저장소에 올라가고 같은 회사 팀원만 봅니다.'
                : '이 브라우저(내 PC) · IndexedDB. 서버 연결에 실패해 지금은 이 기기에만 저장됩니다.')
              : '이 브라우저(내 PC)의 로컬 저장소 · IndexedDB. 로그인하면 서버에 함께 저장되어 폰·PC에서 자동으로 동기화됩니다.'}
            <br />
            자재교체 사진철과 고장처리 보고서는 <b>서로 다른 저장함</b>에 들어가고,{syncUser && serverReady ? ' 같은 회사 로그인 계정이면 폰·PC에 같이 보입니다.' : ' 로그인 전에는 다른 PC·브라우저와 자동으로 공유되지 않습니다.'} 보관용은 목록의 <b>PDF</b>로 내려받아 두세요.
          </div>
        </main>
        </>
      ) : view === 'batch' ? (
        <main className="main">
          <Batch profile={profile} initialType={batchType} notify={notify}
            onCancel={() => setView('list')}
            onDone={async (made: Doc[]) => {
              await refresh();
              if (made.length === 1) { setDoc(made[0]); setSavedAt(''); setView('edit'); }
              else { setTab((made[0]?.type || 'photo') as any); setView('list'); }
            }} />
        </main>
      ) : (
        <>
          <PageHeader
            maxWidth={1440}
            onBack={() => setView('list')}
            backLabel="목록"
            eyebrow={doc ? DOC_TYPES[doc.type as 'photo' | 'report'].label : '각종서류'}
            title={doc
              ? `${doc.site || '현장명'} · ${[doc.dong && doc.dong + '동', doc.ho && doc.ho + '호기'].filter(Boolean).join(' ') || '동/호기'}`
              : '각종서류'}
            right={doc ? (
              <>
                <HeaderButton variant="secondary" onClick={() => print()} disabled={!!busy}>PDF로 저장</HeaderButton>
                <HeaderButton variant="primary" onClick={save} disabled={saving}
                  aria-label={`${DOC_TYPES[doc.type as 'photo' | 'report'].saveLabel}에 저장`}>
                  {saving ? '저장 중…' : '저장'}
                </HeaderButton>
              </>
            ) : undefined}
          />
          <main className="main editor-main">
            {doc && (
              <Editor doc={doc} onChange={setDoc} onSave={save} saving={saving} savedAt={savedAt} syncOn={!!syncUser && serverReady}
                onPrint={() => print()} busy={busy} />
            )}
          </main>
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
      {busy && <div className="pdfbusy">{busy}</div>}

      <TabBar active="docs" />

      <input ref={fileRef} type="file" accept=".json,application/json" hidden
        onChange={(e) => { if (e.target.files?.length) importBackup(e.target.files); e.target.value = ''; }} />

      {/* PDF/인쇄 전용 (화면 밖) */}
      <div id="docs-printroot" aria-hidden="true" data-doc={printing ? printing.id || 'tmp' : ''}>
        {printing && <DocsSheet doc={printing} scale={1} />}
      </div>
    </div>
  );
}
