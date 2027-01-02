'use client';

/* 소견서 — /docs/opinion
   부품의 교체주기·점검 포인트를 현장에서 바로 확인하고,
   부품 사진 2장 + 소견을 적어 저장한 뒤 A4 PDF로 출력한다.
   사진과 소견은 내 PC(IndexedDB)에 저장되고, 로그인 상태면 회사 서버(site_documents)에도 함께 저장된다. */

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import '../docs.css';
import './opinion.css';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import SearchBar from '@/components/ui/SearchBar';
import FilterChips from '@/components/ui/FilterChips';
import HeaderButton from '@/components/ui/HeaderButton';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';
import { LFH } from '@/lib/ui-tokens';
import { PARTS as PARTS_DATA } from './opinion-data';
import { loadDocs, saveDoc, removeDoc, readImage, docTitle, uid, todayStr, type Doc } from '@/lib/docs-store';
import { exportOpinionPDF } from '@/lib/opinion-pdf';
import { lookupInstallDate, type InstallCandidate } from '@/lib/opinion-install-date';
import DocsSyncBanner from '@/components/docs/DocsSyncBanner';
import {
  getDocsSyncUser, loadServerDocs, mergeDocs, saveDocToServer, deleteDocOnServer,
  hydrateDocPhotos, migrateLocalDocsToServer, type DocsSyncUser,
} from '@/lib/docs-sync';

/* ───────── 타입 ───────── */
type Part = {
  id: string; kind: 'e' | 's'; sec: string; kr: string; en: string;
  run?: string; cycle?: string; func?: string; law?: string;
  risk?: string[]; check?: string[]; repl?: string[]; case?: string[];
  fit?: string[]; pn?: string[];
  aliases?: string[];
  refPn?: string[]; refModel?: string[]; refSpec?: string[];
};

/* 저장된 소견서는 partId 로 현재 표준 명칭을 찾는다 (예전 저장본의 'MNCU 기판' 같은 옛 이름 대신) */
function partNameOf(d: Doc) {
  const p = PART_ALL.find((x) => x.id === d.partId);
  return (p && p.kr) || d.part || '부품';
}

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
/* ───────── [lf-opinion-pro] 소견서 작성 데이터 — 판정 · 점검 결과 · 교체 기준 · 부품 정보 ─────────
   부품별로 이 브라우저(localStorage)에 저장하고, 소견서 저장 시 evalData 로 함께 저장한다. */
type Eval = {
  verdict: string; when: string; year: string; installDate: string; model: string; measure: string;
  checks: Record<string, string>; repl: Record<string, boolean>;
};
const EVAL_KEY = 'lf.parts.eval.v1';
const EMPTY_EVAL: Eval = { verdict: '', when: '', year: '', installDate: '', model: '', measure: '', checks: {}, repl: {} };
const VERDICTS = [
  { k: 'ok', t: '정상 사용', d: '현 상태로 사용 가능' },
  { k: 'watch', t: '관찰 필요', d: '다음 점검 때 재확인' },
  { k: 'rec', t: '교체 권고', d: '계획 교체 필요' },
  { k: 'now', t: '즉시 교체', d: '안전상 즉시 조치' },
];
const WHENS = ['즉시', '1개월 이내', '3개월 이내', '6개월 이내', '다음 정기점검'];
const MARKS = [
  { k: 'g', t: '양호', s: '○' },
  { k: 'c', t: '주의', s: '△' },
  { k: 'b', t: '불량', s: '×' },
];

function loadEvalAll(): Record<string, Eval> {
  try { return JSON.parse(window.localStorage.getItem(EVAL_KEY) || '{}'); } catch (e) { return {}; }
}
function loadEval(id: string): Eval {
  const a: any = loadEvalAll()[id] || {};
  return { ...EMPTY_EVAL, ...a, checks: { ...(a.checks || {}) }, repl: { ...(a.repl || {}) } };
}
function storeEval(id: string, v: Eval, notify?: boolean) {
  if (!id) return;
  try {
    const a = loadEvalAll();
    a[id] = v;
    window.localStorage.setItem(EVAL_KEY, JSON.stringify(a));
    if (notify) window.dispatchEvent(new CustomEvent('lf-eval', { detail: id }));
  } catch (e) { /* 용량 초과 */ }
}

function cycleRange(c?: string): [number, number] | null {
  const n = String(c || '').match(/\d+(?:\.\d+)?/g);
  if (!n) return null;
  return [parseFloat(n[0]), parseFloat(n[n.length - 1])];
}
function lifeOf(year: string, cycle?: string) {
  const y = parseInt(String(year || ''), 10);
  const r = cycleRange(cycle);
  const now = new Date().getFullYear();
  if (!y || y < 1950 || y > now || !r) return null;
  const used = now - y;
  const max = Math.max(r[1] * 1.4, used + 1);
  const st = used < r[0] ? 'ok' : used <= r[1] ? 'near' : 'over';
  return {
    used, lo: r[0], hi: r[1], st,
    pct: Math.min(100, (used / max) * 100),
    loPct: (r[0] / max) * 100,
    hiPct: (r[1] / max) * 100,
  };
}
function lifeText(st: string) {
  return st === 'ok' ? '권고 주기 이전' : st === 'near' ? '권고 주기 도달' : '권고 주기 초과';
}

/* 선택한 내용으로 소견 초안 */
function draftNote(p: any, ev: Eval): string {
  const out: string[] = [];
  const life = lifeOf(ev.year, p.cycle);
  const head = [
    ev.model ? '모델 ' + ev.model : '',
    ev.year ? ev.year + '년 설치' : '',
    life ? '사용 ' + life.used + '년' : '',
  ].filter(Boolean).join(', ');
  if (head) out.push(head + (p.cycle ? ' (교체 권고 ' + p.cycle + ').' : '.'));
  const checks: string[] = p.check || [];
  const bad = checks.filter((c) => ev.checks[c] === 'b');
  const warn = checks.filter((c) => ev.checks[c] === 'c');
  const good = checks.filter((c) => ev.checks[c] === 'g');
  if (bad.length) out.push('불량 — ' + bad.join(', ') + '.');
  if (warn.length) out.push('주의 — ' + warn.join(', ') + '.');
  if (!bad.length && !warn.length && good.length) out.push('점검 항목 ' + good.length + '건 모두 양호.');
  const hit = (p.repl || []).filter((r: string) => ev.repl[r]);
  if (hit.length) out.push('교체 기준 해당 — ' + hit.join(', ') + '.');
  if (ev.measure) out.push('측정값: ' + ev.measure + '.');
  const v = VERDICTS.find((x) => x.k === ev.verdict);
  if (v) out.push('판정: ' + v.t + (ev.when ? ' — ' + ev.when + ' 조치 권고.' : '.'));
  return out.join('\n');
}

/* ───────── 사진 한 칸 — 작은 썸네일 + 촬영 / 갤러리 ───────── */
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
    <div className={'op5-shot' + (src ? ' has' : '') + (drag ? ' drag' : '')}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); take(e.dataTransfer.files); }}>
      <button type="button" className="op5-thumb" aria-label={label}
        onClick={() => (src ? onZoom(src) : setPick(true))}>
        {src ? <img src={src} alt={label} /> : <span>{busy ? '…' : '+'}</span>}
      </button>
      <div className="op5-shot-m">
        <b><em>{no}</em>{label}</b>
        <span>{busy ? '사진 줄이는 중…' : hint}</span>
      </div>
      <div className="op5-shot-b">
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
      <input ref={camRef} type="file" accept="image/*" capture="environment" hidden
        onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      <input ref={galRef} type="file" accept="image/*" hidden
        onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      {pick && (
        <div className="op5-pick" onClick={() => setPick(false)}>
          <div className="op5-pick-in" onClick={(e) => e.stopPropagation()}>
            <div className="op5-pick-t">{label}<em>사진 넣는 방법</em></div>
            <button type="button" onClick={openCam}>카메라로 촬영</button>
            <button type="button" onClick={openGal}>갤러리에서 고르기</button>
            <button type="button" className="cancel" onClick={() => setPick(false)}>취소</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────── [lf-opinion-pro] 상세 — 점검 결과 · 교체 기준 · 사진 · 판정 · 소견 ───────── */
type InstallInfo = {
  state: 'idle' | 'loading' | 'found';
  candidates: InstallCandidate[];
  source: 'none' | 'company' | 'cache';
  activeDate: string;
  activeYear: string;
  searched: boolean;
};

function PartSheet({ p, photos, setPhoto, note, setNote, onZoom, install, onPickInstall, onYearManual }: any) {
  const confirm = useConfirm();
  const [shown, setShown] = useState(12);
  const [ev, setEv] = useState<Eval>(EMPTY_EVAL);
  const pid = p ? p.id : '';

  useEffect(() => { setShown(12); if (pid) setEv(loadEval(pid)); }, [pid]);
  useEffect(() => {
    const h = (e: any) => { if (e.detail === pid) setEv(loadEval(pid)); };
    window.addEventListener('lf-eval', h);
    return () => window.removeEventListener('lf-eval', h);
  }, [pid]);

  if (!p) return <div className="sheet op5"><div className="empty">목록에서 부품을 고르세요</div></div>;

  const put = (patch: Partial<Eval>) => {
    setEv((prev) => { const n = { ...prev, ...patch }; storeEval(pid, n); return n; });
  };
  const mark = (c: string, k: string) => put({ checks: { ...ev.checks, [c]: ev.checks[c] === k ? '' : k } });
  const tick = (r: string) => put({ repl: { ...ev.repl, [r]: !ev.repl[r] } });

  const checks: string[] = p.check || [];
  const repls: string[] = p.repl || [];
  const life = lifeOf(ev.year, p.cycle);
  const nShot = [0, 1].filter((i) => photos[pid + '-' + i]).length;
  const nCheck = checks.filter((c) => ev.checks[c]).length;
  const nBad = checks.filter((c) => ev.checks[c] === 'b').length;
  const nRepl = repls.filter((r) => ev.repl[r]).length;
  const steps = [
    !!(ev.year || ev.model),
    checks.length === 0 || nCheck === checks.length,
    nShot > 0,
    !!ev.verdict,
    !!String(note || '').trim(),
  ];
  const done = steps.filter(Boolean).length;
  const kindKey = p.kind === 'e' ? 'elevator' : 'escalator';

  const fillDraft = async () => {
    const d = draftNote(p, ev);
    if (!d) return;
    if (String(note || '').trim() && !(await confirm({
      title: '소견을 초안으로 바꿀까요?',
      body: '지금 적힌 소견을 자동 초안으로 바꿀까요?',
      confirmLabel: '바꾸기',
    }))) return;
    setNote(d);
  };

  return (
    <div className="sheet op5">
      {/* 머리 */}
      <div className="op5-h">
        <div className="op5-h-l">
          <div className="op5-kick">
            <span>{KIND[kindKey].short}</span><i /><span>{p.sec || '—'}</span><i /><span>{p.id.toUpperCase()}</span>
          </div>
          <h2>{p.kr}<span>{p.en}</span></h2>
          <div className="op5-tags">
            {p.cycle && <span className="t cyc">교체 권고 {p.cycle}</span>}
            {p.run && <span className="t">운행 {p.run}</span>}
            {(p.risk && p.risk.length > 0) && <span className="t risk">고장 위험 {p.risk.length}</span>}
          </div>
        </div>
        <div className="op5-prog" title="작성 진행">
          <b>{done}<small>/5</small></b>
          <div className="bar">{steps.map((s, i) => <i key={i} className={s ? 'on' : ''} />)}</div>
          <span>작성 진행</span>
        </div>
      </div>

      {/* 01 부품 정보 */}
      <section className="op5-sec">
        <div className="op5-sh"><em>01</em><b>부품 정보</b><span>설치연도를 넣으면 사용 연수를 계산합니다</span></div>
        <div className="op5-info">
          <label><span>설치 연도</span>
            <input value={ev.year} inputMode="numeric" maxLength={4} placeholder="예: 2014"
              onChange={(e) => { const y = e.target.value.replace(/[^0-9]/g, ''); put({ year: y, installDate: '' }); onYearManual && onYearManual(pid, y); }} />
          </label>
          <label><span>모델 · 품번</span>
            <input value={ev.model} placeholder="명판 기준"
              onChange={(e) => put({ model: e.target.value })} />
          </label>
          <div className={'op5-life' + (life ? ' ' + life.st : '')}>
            <div className="op5-life-t">
              <span>사용 연수</span>
              <b>{life ? life.used + '년' : '—'}</b>
              {life && <em>{lifeText(life.st)}</em>}
            </div>
            <div className="op5-life-bar">
              {life && <i className="band" style={{ left: life.loPct + '%', width: Math.max(1, life.hiPct - life.loPct) + '%' }} />}
              {life && <i className="now" style={{ left: life.pct + '%' }} />}
            </div>
            <div className="op5-life-s">
              <span>0</span>
              <span>{p.cycle ? '권고 ' + p.cycle : '권고 주기 없음'}</span>
            </div>
          </div>
        </div>
        {/* [lf-opinion-install] 현장명으로 찾은 전국 승강기 최초설치일 — 한 탭으로 적용 */}
        <div className="op5-inst" data-state={install ? install.state : 'idle'} data-testid="opinion-install">
          <span className="lb">최초설치일</span>
          {install && install.state === 'loading' ? (
            <span className="msg">전국 승강기 데이터에서 찾는 중…</span>
          ) : install && install.candidates && install.candidates.length > 0 ? (
            <>
              <div className="chips">
                {install.candidates.map((c: InstallCandidate) => {
                  const on = install.activeDate ? install.activeDate === c.date : install.activeYear === c.year;
                  return (
                    <button type="button" key={c.date} className={'chip' + (on ? ' on' : '')}
                      onClick={() => onPickInstall && onPickInstall(c)} aria-pressed={on}>
                      {c.date}<em>({c.yearsUsed}년째)</em>{c.count > 1 ? <i>· {c.count}대</i> : null}
                    </button>
                  );
                })}
              </div>
              <span className="src">{install.source === 'company' ? '우리 회사 등록 호기 기준' : '전국 승강기 데이터'}</span>
            </>
          ) : (
            <span className="msg">
              {install && install.state === 'idle' && p && install.searched
                ? '이 현장의 최초설치일을 찾지 못했어요 · 설치 연도는 직접 넣을 수 있어요'
                : '현장명을 넣으면 전국 승강기 데이터에서 최초설치일을 찾아요'}
            </span>
          )}
        </div>
      </section>

      {/* 02 점검 결과 */}
      {checks.length > 0 && (
        <section className="op5-sec">
          <div className="op5-sh"><em>02</em><b>점검 결과</b>
            <span>{nCheck}/{checks.length} 확인{nBad ? ' · 불량 ' + nBad : ''}</span>
            <span className="sp" />
            <button type="button" className="op5-link"
              onClick={() => { const o: Record<string, string> = {}; checks.forEach((c) => { o[c] = 'g'; }); put({ checks: o }); }}>
              모두 양호
            </button>
          </div>
          <div className="op5-chk">
            {checks.map((c, i) => (
              <div key={c} className={'row ' + (ev.checks[c] || '')}>
                <span className="n">{String(i + 1).padStart(2, '0')}</span>
                <span className="t">{c}</span>
                <span className="seg">
                  {MARKS.map((m) => (
                    <button type="button" key={m.k} className={m.k + (ev.checks[c] === m.k ? ' on' : '')}
                      onClick={() => mark(c, m.k)} aria-pressed={ev.checks[c] === m.k}>
                      <i>{m.s}</i>{m.t}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 03 교체 기준 */}
      {repls.length > 0 && (
        <section className="op5-sec">
          <div className="op5-sh"><em>03</em><b>교체 기준 해당 여부</b><span>{nRepl ? nRepl + '건 해당' : '해당 항목에 체크'}</span></div>
          <div className="op5-repl">
            {repls.map((r) => (
              <button type="button" key={r} className={ev.repl[r] ? 'on' : ''} onClick={() => tick(r)} aria-pressed={!!ev.repl[r]}>
                <i />{r}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 04 사진 */}
      <section className="op5-sec">
        <div className="op5-sh"><em>04</em><b>현장 사진</b><span>{nShot}/2 · 이 브라우저에만 저장</span></div>
        <div className="op5-shots">
          {SHOT_LABELS.map((s, i) => {
            const key = pid + '-' + i;
            return (
              <Shot key={key} id={key} label={s.t} hint={s.h}
                src={photos[key] || ''} onChange={(v: string) => setPhoto(key, v)} onZoom={onZoom} />
            );
          })}
        </div>
      </section>

      {/* 05 판정 */}
      <section className="op5-sec">
        <div className="op5-sh"><em>05</em><b>종합 판정</b></div>
        <div className="op5-verd">
          {VERDICTS.map((v) => (
            <button type="button" key={v.k} className={v.k + (ev.verdict === v.k ? ' on' : '')}
              onClick={() => put({ verdict: ev.verdict === v.k ? '' : v.k, when: v.k === 'now' ? '즉시' : ev.when })}>
              <b>{v.t}</b><span>{v.d}</span>
            </button>
          ))}
        </div>
        <div className="op5-when">
          <span>조치 시기</span>
          {WHENS.map((w) => (
            <button type="button" key={w} className={ev.when === w ? 'on' : ''} onClick={() => put({ when: ev.when === w ? '' : w })}>{w}</button>
          ))}
        </div>
        <label className="op5-meas">
          <span>측정값</span>
          <input value={ev.measure} onChange={(e) => put({ measure: e.target.value })}
            placeholder="예: 출력전류 편차 12% · 절연저항 0.8MΩ · 소선 단선 3가닥" />
        </label>
      </section>

      {/* 06 소견 */}
      <section className="op5-sec">
        <div className="op5-sh"><em>06</em><b>소견</b><span>소견서에 그대로 인쇄됩니다</span><span className="sp" />
          <button type="button" className="op5-link" onClick={fillDraft}>선택 내용으로 초안 쓰기</button>
        </div>
        <textarea className="op5-note" value={note || ''} onChange={(e) => setNote(e.target.value)} rows={5}
          placeholder="상태 · 원인 · 교체 판단 근거 · 권고 조치를 적어 주세요." />
      </section>

      {/* 참고 자료 — 기본은 접힘. 부품을 바꾸면 다시 접힘(key=pid). 특정 제조사 품번·기종은 그 안의 '참고 … 보기'를 펼쳐야 보인다 */}
      <details className="op5-ref" key={pid}>
        <summary>참고 자료<span>주요 기능 · 고장 요인 · 검사기준 · 사고 사례 · 참고 품번·기종</span></summary>
        <div className="op5-ref-in">
          {p.func && <div className="blk"><h3>주요 기능</h3><p>{p.func}</p></div>}
          {p.risk && p.risk.length > 0 && (
            <div className="blk"><h3>고장 · 위험 요인</h3>
              <ul>{p.risk.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>
          )}
          {p.law && <div className="blk"><h3>승강기 검사기준</h3><p className="law">{p.law}</p></div>}
          {p.case && p.case.length > 0 && (
            <div className="blk"><h3>사고 사례</h3>
              <ul className="case">{p.case.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>
          )}
          {((p.refPn && p.refPn.length > 0) || (p.refModel && p.refModel.length > 0) || (p.refSpec && p.refSpec.length > 0)) && (
            <div className="blk">
              <h3>제조사 기준 참고 자료</h3>
              <p className="hint">특정 제조사 카다로그 기준입니다. 다른 회사·기종은 명판의 실제 모델명을 입력하세요.</p>
              {p.refPn && p.refPn.length > 0 && (
                <details className="refbox" data-testid="ref-pn">
                  <summary>참고 품번 보기 <em>{p.refPn.length}</em></summary>
                  <div className="pns">
                    {p.refPn.slice(0, shown).map((c: string) => (
                      <button type="button" key={c} onClick={() => put({ model: c })} title="모델 · 품번에 넣기">{c}</button>
                    ))}
                    {p.refPn.length > shown && <button type="button" className="more" onClick={() => setShown(p.refPn.length)}>+{p.refPn.length - shown}</button>}
                  </div>
                </details>
              )}
              {p.refModel && p.refModel.length > 0 && (
                <details className="refbox" data-testid="ref-model">
                  <summary>참고 기종 보기 <em>{p.refModel.length}</em></summary>
                  <div className="pns">
                    {p.refModel.map((m: string) => <span key={m} className="refchip">{m}</span>)}
                  </div>
                </details>
              )}
              {p.refSpec && p.refSpec.length > 0 && (
                <details className="refbox" data-testid="ref-spec">
                  <summary>참고 규격 보기 <em>{p.refSpec.length}</em></summary>
                  <ul>
                    {p.refSpec.map((s: string, i: number) => <li key={i}>{s}</li>)}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

/* ───────── [lf-opinion-a4v2] A4 소견서 — 위쪽 정보 보강 · 글자 키움 · 소견 칸 절반 ───────── */
function OpinionSheet({ p, photos, note, head }: any) {
  const shots = SHOT_LABELS.map((s, i) => ({ label: s.t, hint: s.h, src: photos[p.id + '-' + i] || '' }));
  const ev: Eval = { ...EMPTY_EVAL, ...((head && head.ev) || loadEval(p.id)) };
  ev.checks = ev.checks || {}; ev.repl = ev.repl || {};
  const kindKey = p.kind === 'e' ? 'elevator' : 'escalator';
  const life = lifeOf(ev.year, p.cycle);
  const v = VERDICTS.find((x) => x.k === ev.verdict);
  const checks: string[] = (p.check || []).slice(0, 8);
  const repls: string[] = (p.repl || []).slice(0, 5);
  const risks: string[] = (p.risk || []).slice(0, 4);
  const cnt: Record<string, number> = { g: 0, c: 0, b: 0 };
  checks.forEach((c) => { const k = ev.checks[c]; if (k && cnt[k] !== undefined) cnt[k] += 1; });
  const unchecked = checks.length - cnt.g - cnt.c - cnt.b;
  const hitN = repls.filter((r) => ev.repl[r]).length;
  const where = [head.dong && head.dong + '동', head.ho && head.ho + '호기'].filter(Boolean).join(' ') || '—';
  const docNo = String(head.date || todayStr()).replace(/-/g, '') + '-' + (p.id || '').toUpperCase();

  return (
    <div className="doc-pagewrap" data-opinion={p.id}>
      <div className="doc-page op-page op5p opv2">
        <div className="doc-frame">
          <div className="op-in">
            <div className="p-top">
              <span>LIFTFIELD · 승강기 유지관리</span>
              <span>No. {docNo}</span>
            </div>

            <div className="p-hd">
              <div>
                <div className="p-kick">부품 교체 소견서 <em>PART OPINION</em></div>
                <h1>{p.kr}</h1>
                <div className="p-en">{p.en} · {KIND[kindKey].label} · {p.sec || '—'}</div>
              </div>
              <div className={'p-verd ' + (v ? v.k : 'none')}>
                <span>종합 판정</span>
                <b>{v ? v.t : '미판정'}</b>
                <em>{ev.when ? '조치 ' + ev.when : v ? v.d : '—'}</em>
              </div>
            </div>

            <table className="v2-meta">
              <tbody>
                <tr>
                  <th>현장</th><td>{head.site || '—'}</td>
                  <th>동 / 호기</th><td>{where}</td>
                  <th>작성일</th><td>{head.date || todayStr()}</td>
                </tr>
                <tr>
                  <th>기종</th><td>{KIND[kindKey].label}</td>
                  <th>설치 위치</th><td>{p.sec || '—'}</td>
                  <th>작성자</th><td>{head.author || '—'}</td>
                </tr>
                <tr>
                  <th>모델 · 품번</th><td>{ev.model || '—'}</td>
                  <th>설치 / 사용</th><td>{ev.installDate ? ev.installDate : ev.year ? ev.year + '년' : '—'}{life ? ' / ' + life.used + '년째' : ''}</td>
                  <th>교체 권고</th><td>{p.cycle || '—'}</td>
                </tr>
              </tbody>
            </table>

            {life && (
              <div className={'v2-life ' + life.st}>
                <span className="lb">사용 연수</span>
                <div className="bar">
                  <i className="band" style={{ left: life.loPct + '%', width: Math.max(1, life.hiPct - life.loPct) + '%' }} />
                  <i className="fill" style={{ width: life.pct + '%' }} />
                </div>
                <b>{life.used}년 · {lifeText(life.st)}</b>
              </div>
            )}

            {p.func && (
              <div className="v2-blk">
                <h3>부품 개요</h3>
                <p className="v2-func">{p.func}</p>
              </div>
            )}

            <div className="v2-blk">
              <h3>
                점검 결과
                <span className="v2-sum">
                  양호 <b className="g">{cnt.g}</b> · 주의 <b className="c">{cnt.c}</b> · 불량 <b className="b">{cnt.b}</b>
                  {unchecked > 0 ? ' · 미점검 ' + unchecked : ''}
                </span>
              </h3>
              {checks.length > 0 ? (
                <table className="v2-chk">
                  <thead>
                    <tr><th>No</th><th>점검 항목</th><th>양호</th><th>주의</th><th>불량</th></tr>
                  </thead>
                  <tbody>
                    {checks.map((c, i) => {
                      const k = ev.checks[c] || '';
                      return (
                        <tr key={c} className={k}>
                          <td>{i + 1}</td>
                          <td>{c}</td>
                          {MARKS.map((m) => (
                            <td key={m.k} className={'mk ' + m.k + (k === m.k ? ' on' : '')}>{k === m.k ? m.s : ''}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : <p className="v2-none">점검 항목 없음</p>}
            </div>

            <div className="v2-two">
              <div className="v2-blk">
                <h3>교체 기준 <span className="v2-sum">해당 <b className="b">{hitN}</b> / {repls.length}</span></h3>
                {repls.length > 0 ? (
                  <ul className="v2-list">
                    {repls.map((r) => <li key={r} className={ev.repl[r] ? 'on' : ''}><i>{ev.repl[r] ? '■' : '□'}</i>{r}</li>)}
                  </ul>
                ) : <p className="v2-none">교체 기준 없음</p>}
                {ev.measure && <p className="v2-meas"><span>측정값</span>{ev.measure}</p>}
              </div>
              <div className="v2-blk">
                <h3>고장 · 위험 요인</h3>
                {risks.length > 0 ? (
                  <ul className="v2-list risk">
                    {risks.map((r) => <li key={r}><i>!</i>{r}</li>)}
                  </ul>
                ) : <p className="v2-none">등록된 위험 요인 없음</p>}
              </div>
            </div>

            <div className="p-shots">
              {shots.map((s, i) => (
                <figure key={i}>
                  <div className="ph">{s.src ? <img src={s.src} alt={s.label} /> : <span>사진 없음</span>}</div>
                  <figcaption><b>{i + 1}</b>{s.label}<em>{s.hint}</em></figcaption>
                </figure>
              ))}
            </div>

            <div className="v2-blk v2-noteblk">
              <h3>소견</h3>
              <p className="v2-note">{note ? note : '—'}</p>
            </div>

            {p.law && (
              <div className="v2-blk">
                <h3>관련 검사기준</h3>
                <p className="v2-law">{p.law}</p>
              </div>
            )}

            <div className="p-sign">
              <p>위와 같이 해당 부품의 상태를 점검하고 소견을 제출합니다.</p>
              <div className="boxes">
                <div><span>작성자</span><b>{head.author || ''}</b><em>(인)</em></div>
                <div><span>확인자</span><b /><em>(인)</em></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────── 페이지 ───────── */
export default function OpinionPage() {
  const confirm = useConfirm();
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
  /* 96단계 — 서버 동기화 (로그인 계정 · 회사 전용 site_documents) · 로컬(IndexedDB) 은 항상 캐시로 유지 */
  const [syncUser, setSyncUser] = useState<DocsSyncUser | null>(null);
  const [serverReady, setServerReady] = useState(false);
  const [localOnly, setLocalOnly] = useState<Doc[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [printTarget, setPrintTarget] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const searchWrapRef = useRef<HTMLDivElement>(null);
  /* [lf-opinion-install] 현장명 → 최초설치일 자동 조회 상태 */
  const [install, setInstall] = useState<{ state: 'idle' | 'loading' | 'found'; candidates: InstallCandidate[]; source: 'none' | 'company' | 'cache'; searched: boolean }>({ state: 'idle', candidates: [], source: 'none', searched: false });
  const [evalTick, setEvalTick] = useState(0);
  const installReq = useRef(0);
  const autoApplied = useRef<Record<string, string>>({});
  const manualYear = useRef<Record<string, boolean>>({});

  useEffect(() => {
    setPhotos(loadMap(PH_KEY));
    setNotes(loadMap(NOTE_KEY));
    try {
      const h = JSON.parse(window.localStorage.getItem(HEAD_KEY) || '{}');
      setHead((prev) => ({ ...prev, ...h, date: todayStr() }));
    } catch (e) { /* 무시 */ }
    (async () => {
      const all = await loadDocs();
      const localOpinions = all.filter((d) => d.type === 'opinion');
      setSaved(localOpinions);
      const user = await getDocsSyncUser();
      setSyncUser(user);
      if (!user) return;
      const srv = await loadServerDocs(user);
      if (srv.ok) {
        setServerReady(true);
        const merged = mergeDocs(localOpinions, srv.docs.filter((d) => d.type === 'opinion'));
        setSaved(merged.docs);
        setLocalOnly(merged.localOnly);
      }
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
      const hay = [p.kr, p.en, p.func, p.sec, (p.aliases || []).join(' '), (p.refPn || []).join(' '), (p.refModel || []).join(' '), (p.refSpec || []).join(' ')].join(' ').toLowerCase();
      return hay.includes(kw);
    });
    if (sort === 'cycle') out = out.slice().sort((a, b) => cycleYears(a.cycle) - cycleYears(b.cycle));
    else out = out.slice().sort((a, b) => SEC_ORDER.indexOf(a.sec) - SEC_ORDER.indexOf(b.sec));
    return out;
  }, [all, sec, q, sort]);

  const current = sel || list[0] || null;
  const note = current ? (notes[current.id] || '') : '';

  /* [lf-opinion-install] 현장명(·동·호기) 변경 시 400ms 디바운스로 최초설치일 조회 — 실패해도 조용히 폴백 */
  useEffect(() => {
    const site = String(head.site || '').trim();
    if (site.length < 2) {
      installReq.current += 1;
      setInstall({ state: 'idle', candidates: [], source: 'none', searched: false });
      return;
    }
    setInstall({ state: 'loading', candidates: [], source: 'none', searched: false });
    const reqId = ++installReq.current;
    const t = window.setTimeout(async () => {
      try {
        const res = await lookupInstallDate({ site, dong: head.dong, ho: head.ho });
        if (reqId !== installReq.current) return;
        setInstall({
          state: res.candidates.length ? 'found' : 'idle',
          candidates: res.candidates,
          source: res.source,
          searched: true,
        });
      } catch (e) {
        if (reqId !== installReq.current) return;
        setInstall({ state: 'idle', candidates: [], source: 'none', searched: true });
      }
    }, 400);
    return () => window.clearTimeout(t);
  }, [head.site, head.dong, head.ho]);

  /* 최초설치일 자동 적용 — 비어 있거나 앞서 자동으로 넣은 값만 갱신, 사용자가 직접 고친 연도는 유지 */
  useEffect(() => {
    const partId = current ? current.id : '';
    if (!partId || install.candidates.length === 0) return;
    if (manualYear.current[partId]) return;
    const rep = install.candidates[0];
    const cur = loadEval(partId);
    const autoDate = autoApplied.current[partId];
    if (cur.year && !autoDate) return; // 저장된 소견서·직접 입력한 연도는 그대로 둔다
    if (autoDate && cur.year && cur.installDate !== autoDate) { manualYear.current[partId] = true; return; }
    if (cur.installDate === rep.date && cur.year === rep.year) return;
    storeEval(partId, { ...cur, year: rep.year, installDate: rep.date }, true);
    autoApplied.current[partId] = rep.date;
    setEvalTick((t) => t + 1);
  }, [current ? current.id : '', install, evalTick]);

  const pickInstall = (c: InstallCandidate) => {
    if (!current || !c) return;
    manualYear.current[current.id] = true;
    const cur = loadEval(current.id);
    storeEval(current.id, { ...cur, year: c.year, installDate: c.date }, true);
    setEvalTick((t) => t + 1);
    notify('최초설치일 ' + c.date + ' 적용');
  };

  const onYearManual = (partId: string, year: string) => {
    if (!partId) return;
    if (!year) { manualYear.current[partId] = false; delete autoApplied.current[partId]; return; }
    manualYear.current[partId] = true;
  };

  const curEvalForInstall = current ? loadEval(current.id) : null;
  const installInfo: InstallInfo = {
    state: install.state,
    candidates: install.candidates,
    source: install.source,
    activeDate: curEvalForInstall ? curEvalForInstall.installDate || '' : '',
    activeYear: curEvalForInstall ? curEvalForInstall.year || '' : '',
    searched: install.searched,
  };


  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchWrapRef.current?.querySelector('input')?.focus(); }
      if (e.key === 'Escape') { if (zoom) setZoom(''); else if (open) setOpen(false); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, zoom]);

  const refreshSaved = async () => {
    const all2 = await loadDocs();
    const localOpinions = all2.filter((d) => d.type === 'opinion');
    const user = syncUser ?? (await getDocsSyncUser());
    if (!user) { setSaved(localOpinions); return; }
    const srv = await loadServerDocs(user);
    if (!srv.ok) { setServerReady(false); setSaved(localOpinions); return; }
    const merged = mergeDocs(localOpinions, srv.docs.filter((d) => d.type === 'opinion'));
    setServerReady(true);
    setSaved(merged.docs);
    setLocalOnly(merged.localOnly);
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
      evalData: loadEval(current.id),
    };
    const ok = await saveDoc(d);
    let syncNote = '';
    const user = syncUser ?? (await getDocsSyncUser());
    if (ok && user) {
      try {
        const r = await saveDocToServer(d, user);
        if (r.ok && r.doc) await saveDoc(r.doc);
        else syncNote = ' (서버 동기화 실패 — 이 PC에만 저장됨)';
      } catch (e) {
        syncNote = ' (서버 동기화 실패 — 이 PC에만 저장됨)';
      }
    }
    await refreshSaved();
    setBusy('');
    notify(ok ? '소견서를 저장했습니다' + syncNote + ' · ' + docTitle(d) : '저장하지 못했습니다.');
  };

  /* 출력 — 화면 밖 A4 1장을 렌더해 PDF로. 저장본과 지금 화면 모두 같은 모양으로 만든다 */
  const print = async (srcIn?: Doc) => {
    let src = srcIn;
    let shot: any;
    if (src) {
      /* 서버에서 받은 소견서는 사진 원본을 Storage 에서 내려받아 채운 뒤 출력한다 */
      try { src = await hydrateDocPhotos(src); } catch (e) { /* 사진 없이 진행 */ }
      const part = PART_ALL.find((p) => p.id === src!.partId) || null;
      if (!part) { notify('부품 정보를 찾지 못했습니다. 소견서를 다시 저장해 주세요.'); return; }
      const map: Record<string, string> = {};
      (src.photos || []).forEach((ph: any, i: number) => { if (ph.src) map[part.id + '-' + i] = ph.src; });
      shot = {
        key: part.id,
        doc: { ...src, part: part.kr },
        part,
        photos: map,
        note: src.note || '',
        head: { site: src.site, dong: src.dong, ho: src.ho, author: src.author, date: src.date, ev: src.evalData },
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

  /* 저장한 소견서 다시 열기 — 서버에서 받은 소견서는 사진 원본을 내려받아 채운 뒤 연다 */
  const reopen = async (dIn: Doc) => {
    let d = dIn;
    try { d = await hydrateDocPhotos(dIn); } catch (e) { /* 사진 없이 열기 */ }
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
      if (d.evalData) storeEval(d.partId, d.evalData, true);
    }
    notify('저장한 소견서를 열었습니다.');
  };

  const del = async (d: Doc) => {
    if (!(await confirm({
      title: '이 소견서를 삭제할까요?',
      body: '사진과 소견이 함께 지워집니다.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    /* 로그인 상태면 서버(소프트 삭제)를 먼저 — 서버 삭제가 실패하면 문서를 남긴다 */
    const user = syncUser ?? (await getDocsSyncUser());
    if (user) {
      try {
        const r = await deleteDocOnServer(d.id, user);
        if (!r.ok) { notify('서버에서 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'); return; }
      } catch (e) {
        notify('서버에서 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'); return;
      }
    }
    await removeDoc(d.id, 'opinion');
    await refreshSaved();
    notify('삭제했습니다.');
  };

  /* 내 PC 저장본 → 서버로 올리기 (id 중복 방지 · 로컬 저장본은 지우지 않는다) */
  const migrate = async () => {
    const user = syncUser ?? (await getDocsSyncUser());
    if (!user) return;
    const all2 = await loadDocs();
    const localOpinions = all2.filter((d) => d.type === 'opinion');
    const srv = await loadServerDocs(user);
    const have = new Set((srv.ok ? srv.docs : []).map((x) => String(x.id)));
    const targets = localOpinions.filter((x) => !have.has(String(x.id)));
    if (!targets.length) { await refreshSaved(); notify('이미 모든 저장본이 서버에 있어요.'); return; }
    setSyncBusy(true);
    try {
      const res = await migrateLocalDocsToServer(targets, user, (done, total) => setSyncMsg(`올리는 중… ${done}/${total}`));
      for (const up of res.docs) { try { await saveDoc(up); } catch (e) { /* 무시 */ } }
      await refreshSaved();
      if (res.failed === 0) notify(`서버로 ${res.uploaded}건을 올렸어요.` + (res.skipped ? ` (이미 있던 ${res.skipped}건 건너뜀)` : ''));
      else notify(`${res.uploaded}건 올림 · ${res.failed}건 실패` + (res.errors[0] ? ' — ' + res.errors[0] : ''));
    } catch (e) {
      notify('서버로 올리지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    setSyncBusy(false);
    setSyncMsg('');
  };

  const secs = SEC_ORDER.filter((s) => counts[s]);

  return (
    <div className="docsRoot partsRoot">
      <PageHeader
        backHref="/docs"
        backLabel="각종서류"
        maxWidth={1400}
        eyebrow="부품 교체주기 · 점검 포인트 · 내 사진"
        title="소견서"
      />
      <main className="main partsMain">
        <DocsSyncBanner count={syncUser ? localOnly.length : 0} busy={syncBusy} progress={syncMsg} onMigrate={migrate} />
        <div className="op-tools">
          <div className="op-search" ref={searchWrapRef}>
            <SearchBar value={q} onChange={setQ}
              placeholder="부품명 · 약어 · 영문 (예: 인버터, IOC, MNCU, 홀기판)" />
          </div>
          <FilterChips
            ariaLabel="기종"
            value={kind}
            onChange={(k) => {
              setKind(k as 'elevator' | 'escalator'); setSec(''); setSel(null); setOpen(false);
            }}
            options={[
              { key: 'elevator', label: KIND.elevator.short, dot: LFH.accent },
              { key: 'escalator', label: KIND.escalator.short, dot: LFH.warn },
            ]}
          />
          <span className="sp" />
          <HeaderButton variant="secondary" onClick={() => print()} disabled={!current || !!busy}>PDF 출력</HeaderButton>
          <HeaderButton variant="primary" onClick={save} disabled={!current || !!busy}>{busy || '소견서 저장'}</HeaderButton>
        </div>

        {/* 현장 · 작성 정보 — 소견서 머리말 */}
        <div className="opbar">
          <label><span>현장</span><input value={head.site} onChange={(e) => setHeadField('site', e.target.value)} placeholder="현장명" /></label>
          <label><span>동</span><input value={head.dong} onChange={(e) => setHeadField('dong', e.target.value)} placeholder="101" inputMode="numeric" /></label>
          <label><span>호기</span><input value={head.ho} onChange={(e) => setHeadField('ho', e.target.value)} placeholder="1" inputMode="numeric" /></label>
          <label><span>작성자</span><input value={head.author} onChange={(e) => setHeadField('author', e.target.value)} placeholder="이름" /></label>
          <label><span>작성일</span><input type="date" value={head.date} onChange={(e) => setHeadField('date', e.target.value)} /></label>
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
                        <b>{partNameOf(d)}</b>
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
                      {p.cycle ? <span className="cyc">{p.cycle}</span> : <span className="pn">{p.refPn ? '참고 품번 ' + p.refPn.length : '—'}</span>}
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
              onZoom={setZoom} install={{ ...installInfo }} onPickInstall={pickInstall} onYearManual={onYearManual} />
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
