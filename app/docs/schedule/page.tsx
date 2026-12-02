'use client';

/* 승강기 점검 일정 — /docs/schedule
   점검 날짜 · 시작/종료 시간 · 대상 호기를 적으면 회사 로고가 들어간 A4 안내문이 만들어진다.
   회사 정보(로고 포함)는 한 번만 넣으면 계속 기억하고, 일정은 입력하는 대로 자동 저장된다.
   모두 이 브라우저(localStorage)에만 저장되며 서버로 올라가지 않는다. */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import '../docs.css';
import './schedule.css';
import TabBar from '@/components/TabBar';

/* ───────── 타입 ───────── */
type KindKey = 'self' | 'regular' | 'precise' | 'repair' | 'parts';
type Unit = { id: string; dong: string; ho: string; start: string; end: string; note: string; time?: string; date?: string };
type Sched = {
  id: string; kind: KindKey; title: string;
  site: string; place: string; to: string;
  dateFrom: string; dateTo: string; multi: boolean;
  start: string; end: string;
  units: Unit[];
  inspector: string; worker: string; workerTel: string;
  notices: string;
  createdAt: string; updatedAt: string;
};
type Company = { logo: string; name: string; ceo: string; tel: string; addr: string; seal?: string };

/* ───────── 점검 구분 ───────── */
const KINDS: Record<KindKey, { label: string; title: string; en: string; law: string; sub: string }> = {
  self:    { label: '자체점검',       title: '승강기 정기점검 안내',      en: 'ELEVATOR MAINTENANCE NOTICE',     law: '「승강기 안전관리법」 제31조', sub: '월 1회 이상 · 유지관리' },
  regular: { label: '정기검사',       title: '승강기 정기검사 안내',      en: 'PERIODIC INSPECTION NOTICE',      law: '「승강기 안전관리법」 제32조', sub: '검사기관 입회' },
  precise: { label: '정밀안전검사',   title: '승강기 정밀안전검사 안내',  en: 'DETAILED SAFETY INSPECTION',      law: '「승강기 안전관리법」 제32조', sub: '설치 15년 경과 등' },
  repair:  { label: '수시점검·보수',  title: '승강기 보수작업 안내',      en: 'ELEVATOR REPAIR NOTICE',          law: '', sub: '고장 수리 · 조정' },
  parts:   { label: '부품 교체공사',  title: '승강기 부품 교체공사 안내', en: 'COMPONENT REPLACEMENT NOTICE',    law: '', sub: '주요 부품 교체' },
};
const KIND_ORDER: KindKey[] = ['self', 'regular', 'precise', 'repair', 'parts'];

const DEF_NOTICES = [
  '점검 시간 동안 해당 승강기의 운행이 일시 중지됩니다. 계단 또는 다른 호기를 이용해 주십시오.',
  '「점검중」 표시가 있는 승강기에는 탑승하지 마시고, 승강장 문을 강제로 열지 마십시오.',
  '현장 여건에 따라 점검 시간이 다소 앞당겨지거나 늦어질 수 있습니다.',
  '이사 · 택배 등 승강기 사용 계획이 있으시면 관리사무소로 미리 알려 주십시오.',
].join('\n');

const TIME_PRESETS: { label: string; s: string; e: string }[] = [
  { label: '오전', s: '09:00', e: '12:00' },
  { label: '오후', s: '13:00', e: '17:00' },
  { label: '10–16시', s: '10:00', e: '16:00' },
  { label: '종일', s: '09:00', e: '18:00' },
];

/* ───────── 저장소 ───────── */
const LIST_KEY = 'lf.schedule.list.v1';
const CO_KEY = 'lf.schedule.company.v1';
const CUR_KEY = 'lf.schedule.cur.v1';
const DEF_CO: Company = { logo: '', name: '', ceo: '', tel: '', addr: '' };

function loadList(): Sched[] {
  try { const v = JSON.parse(window.localStorage.getItem(LIST_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
function storeList(list: Sched[]): boolean {
  try { window.localStorage.setItem(LIST_KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
}
function loadCo(): Company {
  try { return { ...DEF_CO, ...JSON.parse(window.localStorage.getItem(CO_KEY) || '{}') }; } catch (e) { return { ...DEF_CO }; }
}
function storeCo(c: Company): boolean {
  try { window.localStorage.setItem(CO_KEY, JSON.stringify(c)); return true; } catch (e) { return false; }
}

/* ───────── 유틸 ───────── */
const uid = (): string => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const pad = (n: number): string => String(n).padStart(2, '0');
const todayStr = (): string => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const WD = ['일', '월', '화', '수', '목', '금', '토'];

function parseD(s: string): Date | null {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
function fmtDate(s: string): string {
  const d = parseD(s); if (!d) return '';
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
}
function fmtShort(s: string): string {
  const d = parseD(s); if (!d) return '—';
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} (${WD[d.getDay()]})`;
}
function toMin(t: string): number {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? (+m[1]) * 60 + (+m[2]) : NaN;
}
function fromMin(n: number): string { return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`; }
function durText(a: string, b: string): string {
  const d = toMin(b) - toMin(a);
  if (!(d > 0)) return '';
  const h = Math.floor(d / 60), m = d % 60;
  return (h ? h + '시간' : '') + (h && m ? ' ' : '') + (m ? m + '분' : '');
}
function korTime(t: string): string {
  const n = toMin(t); if (isNaN(n)) return '';
  const h = Math.floor(n / 60), m = n % 60;
  const ap = h < 12 ? '오전' : '오후';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${ap} ${hh}시${m ? ' ' + m + '분' : ''}`;
}
function josa(word: string, a: string, b: string): string {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xac00 || c > 0xd7a3) return b;
  return (c - 0xac00) % 28 ? a : b;
}
function splitTimes(start: string, end: string, n: number): [string, string][] {
  const a = toMin(start), b = toMin(end);
  if (!(b > a) || n < 1) return [];
  const step = (b - a) / n;
  const r10 = (x: number) => Math.round(x / 10) * 10;
  return Array.from({ length: n }, (_, i) => {
    const s = a + r10(step * i);
    const e = i === n - 1 ? b : a + r10(step * (i + 1));
    return [fromMin(s), fromMin(e)] as [string, string];
  });
}
function safeName(s: string): string { return String(s || '').replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim(); }
const validUnits = (s: Sched): Unit[] => s.units.filter((u) => u.dong.trim() || u.ho.trim());
/* [lf-docs-sched-units] 동 · 호기는 적은 그대로 — 숫자만 적으면 '동' · '호기'를 붙인다 */
const isNum = (v: string): boolean => /^[0-9]+$/.test(String(v || '').trim());
const withUnit = (v: string, suf: string): string => { const t = String(v || '').trim(); return !t ? '' : isNum(t) ? t + suf : t; };
function unitLabel(u: Unit): string {
  return [withUnit(u.dong, '동'), withUnit(u.ho, '호기')].filter(Boolean).join(' ');
}
/* [lf-docs-sched-v4] 호기별 날짜 — 비워두면 점검 시작일 */
function unitDate(u: Unit, s: Sched): string {
  const d = String(u.date || '').trim() || s.dateFrom;
  return d ? fmtShort(d) : '';
}
function unitTime(u: Unit): string {
  if (typeof u.time === 'string') return u.time.trim();
  if (u.start && u.end) return u.start + '–' + u.end;
  return '';
}
function unitSummary(s: Sched): string {
  const us = validUnits(s);
  if (!us.length) return '전 호기';
  const g: Record<string, string[]> = {};
  const order: string[] = [];
  us.forEach((u) => { const k = u.dong.trim(); if (!g[k]) { g[k] = []; order.push(k); } if (u.ho.trim()) g[k].push(u.ho.trim()); });
  return order.map((k) => (k ? withUnit(k, '동') + ' ' : '') + (g[k].length ? g[k].join('·') + (g[k].every(isNum) ? '호기' : '') : '')).join(', ') + ` (${us.length}대)`;
}
function docNo(s: Sched): string { return 'SC-' + (s.dateFrom || todayStr()).replace(/-/g, '') + '-' + s.id.slice(-4).toUpperCase(); }
function titleOf(s: Sched): string { return s.title.trim() || KINDS[s.kind].title; }
function fileName(s: Sched): string {
  return [safeName(s.site) || '현장', safeName(titleOf(s)).replace(/\s/g, ''), s.dateFrom].filter(Boolean).join('_') + '.pdf';
}
function statusOf(s: Sched): { k: 'up' | 'today' | 'done'; t: string } {
  const t = todayStr();
  const to = s.multi && s.dateTo ? s.dateTo : s.dateFrom;
  if (s.dateFrom <= t && t <= to) return { k: 'today', t: '오늘' };
  if (to < t) return { k: 'done', t: '지남' };
  const d1 = parseD(s.dateFrom), d0 = parseD(t);
  const dd = d1 && d0 ? Math.round((d1.getTime() - d0.getTime()) / 86400000) : 0;
  return { k: 'up', t: 'D-' + dd };
}
function blankUnit(): Unit { return { id: uid(), dong: '', ho: '', start: '', end: '', note: '', time: '' }; }
function emptySched(prev?: Sched | null): Sched {
  const now = new Date().toISOString();
  return {
    id: uid(), kind: prev?.kind || 'self', title: '',
    site: prev?.site || '', place: '', to: prev?.to || '',
    dateFrom: todayStr(), dateTo: '', multi: false,
    start: '10:00', end: '16:00',
    units: [blankUnit()],
    inspector: '', worker: prev?.worker || '', workerTel: prev?.workerTel || '',
    notices: prev?.notices || DEF_NOTICES,
    createdAt: now, updatedAt: now,
  };
}

/* [lf-docs-sched-v3] 대표 도장 — 긴 변 360px PNG, 흰 바탕은 투명하게 (스캔한 도장도 이름 위에 자연스럽게 찍힌다) */
function readSeal(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read'));
    fr.onload = () => {
      const src = String(fr.result);
      if (file.type === 'image/svg+xml') { resolve(src); return; }
      const img = new Image();
      img.onerror = () => reject(new Error('decode'));
      img.onload = () => {
        const r = Math.min(1, 360 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * r));
        c.height = Math.max(1, Math.round(img.height * r));
        const x = c.getContext('2d');
        if (!x) { resolve(src); return; }
        x.drawImage(img, 0, 0, c.width, c.height);
        const d = x.getImageData(0, 0, c.width, c.height);
        const p = d.data;
        for (let i = 0; i < p.length; i += 4) {
          const m = Math.min(p[i], p[i + 1], p[i + 2]);
          if (m > 235) p[i + 3] = 0;
          else if (m > 200) p[i + 3] = Math.round(p[i + 3] * (235 - m) / 35);
        }
        x.putImageData(d, 0, 0);
        resolve(c.toDataURL('image/png'));
      };
      img.src = src;
    };
    fr.readAsDataURL(file);
  });
}

/* 로고 — 긴 변 640px PNG(투명 유지). SVG는 그대로 */
function readLogo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read'));
    fr.onload = () => {
      const src = String(fr.result);
      if (file.type === 'image/svg+xml') { resolve(src); return; }
      const img = new Image();
      img.onerror = () => reject(new Error('decode'));
      img.onload = () => {
        const r = Math.min(1, 640 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * r));
        c.height = Math.max(1, Math.round(img.height * r));
        const ctx = c.getContext('2d');
        if (!ctx) { reject(new Error('canvas')); return; }
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/png'));
      };
      img.src = src;
    };
    fr.readAsDataURL(file);
  });
}

async function exportPDF(el: HTMLElement, name: string): Promise<void> {
  const [{ default: html2canvas }, jspdfMod] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const JsPDF = (jspdfMod as any).jsPDF || (jspdfMod as any).default?.jsPDF;
  const canvas = await html2canvas(el, {
    scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false,
    width: 794, height: 1123, windowWidth: 794, windowHeight: 1123,
  });
  const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
  pdf.save(name);
}

/* ───────── 아이콘 ───────── */
function Ic({ d, size = 15 }: { d: React.ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
  );
}
const IC = {
  cal: <><rect x="3.6" y="5" width="16.8" height="15" rx="2.2" /><path d="M3.6 9.6h16.8M8 3.4v3.2M16 3.4v3.2" /></>,
  clock: <><circle cx="12" cy="12" r="8.4" /><path d="M12 7.6V12l3 1.8" /></>,
  doc: <><path d="M6.4 3.4h7.6l4.6 4.6v12.6H6.4z" /><path d="M13.8 3.6v4.6h4.6" /></>,
  down: <><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" /></>,
  copy: <><rect x="8.4" y="8.4" width="11.2" height="11.2" rx="2" /><path d="M15.6 8.4V6a1.6 1.6 0 0 0-1.6-1.6H6A1.6 1.6 0 0 0 4.4 6v8A1.6 1.6 0 0 0 6 15.6h2.4" /></>,
  x: <><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></>,
  plus: <><path d="M12 5.5v13M5.5 12h13" /></>,
  bld: <><path d="M4.5 20.5V5.5l8-2v17M12.5 8.5h7v12M3 20.5h18" /><path d="M7.5 8.5h2M7.5 12h2M7.5 15.5h2M15.5 12h1.5M15.5 15.5h1.5" /></>,
};

/* ───────── A4 안내문 ───────── */
function SchedSheet({ s, co }: { s: Sched; co: Company }) {
  const k = KINDS[s.kind];
  const us = validUnits(s);
  const a = toMin(s.start), b = toMin(s.end);
  const okTime = b > a;
  const notes = s.notices.split('\n').map((x) => x.trim()).filter(Boolean);
  const dense = us.length > 8;
  const what = k.label.replace('·', ' · ');
  const lead = k.law
    ? `${k.law}에 따라 아래와 같이 승강기 ${what}${josa(k.label, '을', '를')} 실시합니다. 점검 시간 동안 승강기 운행이 일시 중지되오니 입주민 여러분의 양해와 협조를 부탁드립니다.`
    : `승강기의 안전한 운행을 위하여 아래와 같이 ${what}${josa(k.label, '을', '를')} 실시합니다. 작업 시간 동안 승강기 운행이 일시 중지되오니 입주민 여러분의 양해와 협조를 부탁드립니다.`;
  const dateLine = s.multi && s.dateTo && s.dateTo !== s.dateFrom
    ? <>{fmtDate(s.dateFrom)}<i>~</i>{fmtDate(s.dateTo).replace(/^\d{4}년 /, '')}</>
    : <>{fmtDate(s.dateFrom) || '날짜 미정'}</>;

  return (
    <div className={'sc-page' + (dense ? ' dense' : '')} data-sched={s.id}>
      <div className="sc-top">
        {co.logo
          ? <img className="sc-logo" src={co.logo} alt="" />
          : <span className="sc-logo-ph">LOGO</span>}
        <div className="sc-co">
          <b>{co.name || '회사명'}</b>
          <span>{[co.tel && 'TEL ' + co.tel, co.addr].filter(Boolean).join('  ·  ') || '회사 정보를 입력하세요'}</span>
        </div>
        <div className="sc-no">
          <span>문서번호 <b>{docNo(s)}</b></span>
          <span>발행일 <b>{todayStr().replace(/-/g, '.')}</b></span>
        </div>
      </div>
      <div className="sc-rule2" />

      <h1 className="sc-title">{titleOf(s)}</h1>
      <div className="sc-en">{k.en}</div>

      <div className="sc-to">{(s.to.trim() || ((s.site.trim() ? s.site.trim() + ' ' : '') + '입주민 여러분'))}께</div>
      <p className="sc-lead">{lead}</p>

      <div className="sc-hero">
        <div className="sc-hd">
          <span className="k">점검 일자 · DATE</span>
          <span className="d">{dateLine}</span>
          <span className="s">{k.label}{k.law ? ' · ' + k.law.replace(/[「」]/g, '') : ''}</span>
        </div>
        <div className="sc-ht">
          <span className="k">점검 시간 · TIME</span>
          <span className="t">{s.start || '--:--'}<i>—</i>{s.end || '--:--'}</span>
          <span className="s">{okTime ? `${korTime(s.start)}부터 ${korTime(s.end)}까지 · 약 ${durText(s.start, s.end)}` : '시작 · 종료 시간을 확인하세요'}</span>
        </div>
      </div>

      <div className="sc-info">
        <div className="r"><span className="th">현 장</span><span className="td">{s.site || '—'}</span><span className="th">점검 장소</span><span className="td">{s.place || '전 동 승강기'}</span></div>
        {s.kind === 'regular' || s.kind === 'precise'
          ? <div className="r"><span className="th">점검 업체</span><span className="td">{co.name || '—'}</span><span className="th">검사 기관</span><span className="td">{s.inspector || '한국승강기안전공단'}</span></div>
          : <div className="r"><span className="th">점검 업체</span><span className="td span3">{co.name || '—'}</span></div>}
        <div className="r"><span className="th">담 당 자</span><span className="td">{s.worker || '—'}</span><span className="th">연 락 처</span><span className="td sc-tel">{s.workerTel || '—'}</span></div>
      </div>

      {us.length > 0 && (
        <div className="sc-sec sc-units-sec">
          <h3><em>01</em>점검 동 · 호기</h3>
          <div className="sc-ut">
            <div className="sc-ut-h"><span>동 · 호기</span><span>점검 날짜</span><span>점검 시간</span><span>비고</span></div>
            {us.map((u) => (
              <div className="sc-ut-r" key={u.id}>
                <span className="sc-uc-nm">{unitLabel(u)}</span>
                <span className="sc-uc-dt">{unitDate(u, s)}</span>
                <span className="sc-uc-tm">{unitTime(u) || ((s.start || '--:--') + '–' + (s.end || '--:--'))}</span>
                <span className="sc-uc-nt">{u.note}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {notes.length > 0 && (
        <div className="sc-sec sc-notes">
          <h3><em>{us.length > 0 ? '02' : '01'}</em>협조 사항</h3>
          <ol>{notes.map((x, i) => <li key={i}><span className="n">{i + 1}</span><span>{x}</span></li>)}</ol>
        </div>
      )}

      <div className="sc-sign">
        <div className="dt">{fmtDate(todayStr()).replace(/ \(.\)$/, '')}</div>
        <div className="sc-signnm">
          <b>{co.name || '회사명'}</b>
          <span className="sc-ceo">
            {co.ceo && <span className="sc-ceo-nm">대표 {co.ceo}</span>}
            <span className={'sc-seal-box' + (co.seal ? ' has' : '')}>
              <i className="sc-seal-ph">(인)</i>
              {co.seal && <img className="sc-seal-img" src={co.seal} alt="" />}
            </span>
          </span>
        </div>
      </div>

      <div className="sc-foot">
        <span>{[co.addr, co.tel && 'TEL ' + co.tel].filter(Boolean).join('   ·   ')}</span>
        <span>문의 {s.worker ? s.worker + (s.workerTel ? ' ' + s.workerTel : '') : (co.tel || '관리사무소')}</span>
      </div>
    </div>
  );
}

/* ───────── 회사 정보 (로고) ───────── */
function CompanyCard({ co, setCo, notify }: { co: Company; setCo: (c: Company) => void; notify: (m: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const sref = useRef<HTMLInputElement>(null);
  const takeSeal = async (files: FileList | null) => {
    const f = Array.from(files || []).find((x) => x.type.startsWith('image/'));
    if (!f) return;
    try { setCo({ ...co, seal: await readSeal(f) }); notify('도장을 저장했습니다 · 대표 이름 옆에 찍힙니다.'); }
    catch (e) { notify('이미지를 읽지 못했습니다.'); }
  };
  const take = async (files: FileList | null) => {
    const f = Array.from(files || []).find((x) => x.type.startsWith('image/'));
    if (!f) return;
    try { setCo({ ...co, logo: await readLogo(f) }); notify('로고를 저장했습니다 · 모든 안내문에 들어갑니다.'); }
    catch (e) { notify('이미지를 읽지 못했습니다.'); }
  };
  return (
    <div className="card sc-co-card">
      <div className="card-h">
        <h3>발행 회사</h3>
        <span className="hint">한 번만 입력하면 계속 기억합니다 · 모든 안내문 머리말에 들어갑니다</span>
      </div>
      <div className="card-b sc-co-b">
        <div className={'sc-logo-slot' + (drag ? ' drag' : '') + (co.logo ? ' has' : '')}
          onClick={() => ref.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); take(e.dataTransfer.files); }}>
          {co.logo ? <img src={co.logo} alt="회사 로고" /> : (
            <span className="ph"><Ic d={IC.plus} size={18} /><b>회사 로고</b><em>PNG · JPG · SVG<br />끌어놓기 가능</em></span>
          )}
          <input ref={ref} type="file" accept="image/*" hidden onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
        </div>
        {co.logo && (
          <div className="sc-logo-act">
            <button className="btn tiny" onClick={() => ref.current?.click()}>로고 바꾸기</button>
            <button className="btn tiny danger" onClick={() => setCo({ ...co, logo: '' })}>지우기</button>
          </div>
        )}
        <div className="fg sc-co-fg">
          <label className="fd"><span className="fd-l">회사명</span>
            <input className="fd-i" value={co.name} onChange={(e) => setCo({ ...co, name: e.target.value })} placeholder="(주)리프트필드엘리베이터" /></label>
          <label className="fd"><span className="fd-l">대표자</span>
            <input className="fd-i" value={co.ceo} onChange={(e) => setCo({ ...co, ceo: e.target.value })} placeholder="홍길동" /></label>
          <label className="fd"><span className="fd-l">대표 전화</span>
            <input className="fd-i" value={co.tel} onChange={(e) => setCo({ ...co, tel: e.target.value })} placeholder="02-000-0000" inputMode="tel" /></label>
          <label className="fd"><span className="fd-l">주소</span>
            <input className="fd-i" value={co.addr} onChange={(e) => setCo({ ...co, addr: e.target.value })} placeholder="서울시 ○○구 ○○로 00" /></label>
          <div className="fd" style={{ gridColumn: '1 / -1' }}><span className="fd-l">대표 도장</span>
            <div className="sc-seal-row">
              <span className="sc-seal-pv">{co.seal ? <img src={co.seal} alt="도장" /> : <i>(인)</i>}</span>
              <button className="btn tiny" onClick={() => sref.current?.click()}>{co.seal ? '도장 바꾸기' : '도장 이미지 넣기'}</button>
              {co.seal && <button className="btn tiny danger" onClick={() => setCo({ ...co, seal: '' })}>지우기</button>}
              <span className="sc-seal-hint">흰 바탕은 자동으로 지워집니다 · PNG · JPG</span>
              <input ref={sref} type="file" accept="image/*" hidden onChange={(e) => { takeSeal(e.target.files); e.target.value = ''; }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────── 페이지 ───────── */
export default function SchedulePage() {
  const [ready, setReady] = useState(false);
  const [list, setList] = useState<Sched[]>([]);
  const [co, setCoState] = useState<Company>(DEF_CO);
  const [view, setView] = useState<'list' | 'edit'>('list');
  const [cur, setCur] = useState<Sched | null>(null);
  const [savedAt, setSavedAt] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState('');
  const [mtab, setMtab] = useState<'form' | 'pv'>('form');
  const [showCo, setShowCo] = useState(false);
  const [printT, setPrintT] = useState<Sched | null>(null);
  const [bulk, setBulk] = useState({ dong: '', from: '1', to: '4' });
  const dirty = useRef(false);
  const pvRef = useRef<HTMLDivElement>(null);
  const [pvScale, setPvScale] = useState(0.52);

  const notify = useCallback((m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(''), 2800);
  }, []);

  /* 처음 한 번 — 저장본 · 회사 정보 · 작성 중이던 일정 */
  useEffect(() => {
    const l = loadList();
    setList(l);
    setCoState(loadCo());
    const cid = window.localStorage.getItem(CUR_KEY);
    const found = cid ? l.find((x) => x.id === cid) : null;
    if (found) { setCur(found); setView('edit'); }
    setReady(true);
  }, []);

  const setCo = (c: Company) => {
    setCoState(c);
    if (!storeCo(c)) notify('저장 공간이 부족합니다. 더 작은 로고 이미지를 써 주세요.');
  };

  /* 자동 저장 — 입력을 멈추고 0.5초 뒤 */
  useEffect(() => {
    if (!cur || view !== 'edit' || !dirty.current) return;
    const t = window.setTimeout(() => {
      const stamped = { ...cur, updatedAt: new Date().toISOString() };
      setList((prev) => {
        const next = [stamped, ...prev.filter((x) => x.id !== stamped.id)];
        if (!storeList(next)) notify('저장 공간이 부족합니다.');
        return next;
      });
      setSavedAt(new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }, 500);
    return () => window.clearTimeout(t);
  }, [cur, view, notify]);

  /* 미리보기 폭에 맞춰 A4 축소 */
  useEffect(() => {
    if (view !== 'edit') return;
    const el = pvRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth - 4;
      if (w > 0) setPvScale(Math.min(1, w / 794));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, mtab]);

  const patch = (p: Partial<Sched>) => {
    dirty.current = true;
    setCur((prev) => (prev ? { ...prev, ...p } : prev));
  };
  const patchUnit = (id: string, p: Partial<Unit>) => {
    dirty.current = true;
    setCur((prev) => (prev ? { ...prev, units: prev.units.map((u) => (u.id === id ? { ...u, ...p } : u)) } : prev));
  };

  const openEdit = (s: Sched) => {
    dirty.current = false;
    setCur(s); setSavedAt(''); setView('edit'); setMtab('form');
    window.localStorage.setItem(CUR_KEY, s.id);
    window.scrollTo(0, 0);
  };
  const newSched = () => {
    const s = emptySched(list[0] || null);
    openEdit(s);
    dirty.current = true;
    setCur({ ...s });
  };
  const backToList = () => {
    setView('list'); setCur(null);
    window.localStorage.removeItem(CUR_KEY);
    window.scrollTo(0, 0);
  };
  const dup = (s: Sched) => {
    const now = new Date().toISOString();
    const c: Sched = { ...s, id: uid(), dateFrom: todayStr(), dateTo: '', createdAt: now, updatedAt: now, units: s.units.map((u) => ({ ...u, id: uid() })) };
    openEdit(c);
    dirty.current = true;
    setCur({ ...c });
    notify('복제했습니다 · 날짜를 확인하세요.');
  };
  const del = (s: Sched) => {
    if (!window.confirm(`"${s.site || '현장'} ${fmtShort(s.dateFrom)}" 일정을 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`)) return;
    const next = list.filter((x) => x.id !== s.id);
    setList(next); storeList(next);
    if (cur && cur.id === s.id) backToList();
    notify('삭제했습니다.');
  };

  const pdf = async (s: Sched) => {
    if (toMin(s.end) <= toMin(s.start)) { notify('종료 시간이 시작 시간보다 늦어야 합니다.'); return; }
    setBusy('PDF 만드는 중…');
    setPrintT(s);
    try {
      let el: HTMLElement | null = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        el = document.querySelector(`#sched-printroot .sc-page[data-sched="${s.id}"]`) as HTMLElement | null;
        if (el) break;
      }
      if (!el) throw new Error('no-page');
      const imgs = Array.from(el.querySelectorAll('img'));
      await Promise.all(imgs.map((im) => (im.complete ? Promise.resolve() : new Promise((r) => { im.onload = r; im.onerror = r; }))));
      const name = fileName(s);
      await exportPDF(el, name);
      notify('PDF 저장 완료 · ' + name);
    } catch (e) {
      console.warn(e);
      notify('PDF 생성에 실패했습니다. 브라우저 인쇄(Ctrl+P)를 이용해 주세요.');
    }
    setBusy('');
    setPrintT(null);
  };

  /* 호기 */
  const addUnit = () => patch({ units: [...(cur?.units || []), blankUnit()] });
  const rmUnit = (id: string) => {
    if (!cur) return;
    const rest = cur.units.filter((u) => u.id !== id);
    patch({ units: rest.length ? rest : [blankUnit()] });
  };
  const addBulk = () => {
    if (!cur) return;
    const a = parseInt(bulk.from, 10), b = parseInt(bulk.to, 10);
    if (isNaN(a) || isNaN(b) || b < a || b - a > 29) { notify('호기 범위를 확인해 주세요 (최대 30대).'); return; }
    const keep = cur.units.filter((u) => u.dong.trim() || u.ho.trim());
    const add: Unit[] = [];
    for (let h = a; h <= b; h++) add.push({ ...blankUnit(), dong: bulk.dong.trim(), ho: String(h) });
    patch({ units: [...keep, ...add] });
  };
  const distribute = () => {
    if (!cur) return;
    const us = validUnits(cur);
    if (!us.length) { notify('먼저 호기를 입력해 주세요.'); return; }
    const sl = splitTimes(cur.start, cur.end, us.length);
    if (!sl.length) { notify('전체 시작 · 종료 시간을 먼저 정해 주세요.'); return; }
    const map: Record<string, [string, string]> = {};
    us.forEach((u, i) => { map[u.id] = sl[i]; });
    patch({ units: cur.units.map((u) => (map[u.id] ? { ...u, start: map[u.id][0], end: map[u.id][1], time: map[u.id][0] + '–' + map[u.id][1] } : u)) });
    notify(`${us.length}대에 시간을 나눴습니다.`);
  };
  const sameTime = () => {
    if (!cur) return;
    patch({ units: cur.units.map((u) => ({ ...u, start: '', end: '', time: '' })) });
  };

  const sorted = useMemo(() => list.slice().sort((a, b) => {
    const sa = statusOf(a).k, sb = statusOf(b).k;
    const ra = sa === 'done' ? 1 : 0, rb = sb === 'done' ? 1 : 0;
    if (ra !== rb) return ra - rb;
    return ra ? b.dateFrom.localeCompare(a.dateFrom) : a.dateFrom.localeCompare(b.dateFrom);
  }), [list]);
  const upcoming = sorted.filter((s) => statusOf(s).k !== 'done');

  const timeErr = cur ? (toMin(cur.end) <= toMin(cur.start) ? '종료 시간이 시작 시간보다 늦어야 합니다.' : '') : '';
  const dateErr = cur && cur.multi && cur.dateTo && cur.dateTo < cur.dateFrom ? '종료일이 시작일보다 앞섭니다.' : '';

  if (!ready) return <div className="docsRoot scRoot"><div className="loading">불러오는 중…</div><TabBar active="docs" /></div>;

  return (
    <div className="docsRoot scRoot">
      {view === 'list' || !cur ? (
        <main className="main sc-main">
          <div className="phead">
            <div>
              <button className="back" onClick={() => { window.location.href = '/docs'; }}>‹ 각종서류</button>
              <h1>승강기 점검 일정</h1>
              <p>점검 날짜와 <b>시작 · 종료 시간</b>, 대상 호기를 정하면 <b>회사 로고가 들어간 A4 안내문</b>이 만들어집니다. 입력하는 대로 자동 저장됩니다.</p>
            </div>
            <div className="phead-r">
              <button className={'btn ghost' + (showCo ? ' on' : '')} onClick={() => setShowCo(!showCo)}>
                <Ic d={IC.bld} /> 회사 정보
              </button>
              <button className="btn pri" onClick={newSched}><Ic d={IC.plus} /> 새 점검 일정</button>
            </div>
          </div>

          {(showCo || !co.name) && <CompanyCard co={co} setCo={setCo} notify={notify} />}
          {!showCo && co.name && (
            <button className="sc-costrip" onClick={() => setShowCo(true)}>
              {co.logo ? <img src={co.logo} alt="" /> : <span className="nl">LOGO</span>}
              <b>{co.name}</b>
              <span>{[co.tel, co.addr].filter(Boolean).join(' · ')}</span>
              <em>수정</em>
            </button>
          )}

          <div className="sc-stats">
            <div><span>예정</span><b>{upcoming.length}<em>건</em></b></div>
            <div><span>다음 점검</span><b className="sm">{upcoming[0] ? fmtShort(upcoming[0].dateFrom) + ' ' + upcoming[0].start : '—'}</b></div>
            <div><span>전체</span><b>{list.length}<em>건</em></b></div>
          </div>

          <div className="sectionhead">
            <h2>점검 일정 <span>{list.length}건</span></h2>
          </div>

          {list.length === 0 ? (
            <div className="emptybox">
              <b>아직 만든 점검 일정이 없습니다</b>
              <p>현장 · 날짜 · 시간을 넣으면 오른쪽에 A4 안내문이 바로 만들어집니다.<br />게시판 · 승강기 안에 붙일 안내문을 PDF로 내려받으세요.</p>
              <div className="eb-btns"><button className="btn pri" onClick={newSched}>새 점검 일정</button></div>
            </div>
          ) : (
            <div className="sc-list">
              {sorted.map((s) => {
                const st = statusOf(s);
                return (
                  <div key={s.id} className={'sc-row ' + st.k} onClick={() => openEdit(s)} role="button" tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter') openEdit(s); }}>
                    <div className="sc-date">
                      <b>{fmtShort(s.dateFrom).slice(0, 5)}</b>
                      <span>{WD[(parseD(s.dateFrom) || new Date()).getDay()]}요일{s.multi && s.dateTo && s.dateTo !== s.dateFrom ? ' ~' + fmtShort(s.dateTo).slice(0, 5) : ''}</span>
                    </div>
                    <div className="sc-time"><b>{s.start}</b><i>—</i><b>{s.end}</b><span>{durText(s.start, s.end)}</span></div>
                    <div className="sc-what">
                      <b>{s.site || '현장 미입력'}</b>
                      <span><em className={'kd ' + s.kind}>{KINDS[s.kind].label}</em>{unitSummary(s)}</span>
                    </div>
                    <span className={'sc-st ' + st.k}>{st.t}</span>
                    <div className="sc-act" onClick={(e) => e.stopPropagation()}>
                      <button className="btn tiny" onClick={() => pdf(s)} title="PDF"><Ic d={IC.down} size={13} />PDF</button>
                      <button className="btn tiny" onClick={() => dup(s)} title="복제"><Ic d={IC.copy} size={13} /></button>
                      <button className="btn tiny danger" onClick={() => del(s)} title="삭제"><Ic d={IC.x} size={13} /></button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="store-note">
            <b>저장 위치</b> 이 브라우저(내 PC)의 로컬 저장소. 회사 로고와 일정은 다른 PC · 브라우저와 자동으로 공유되지 않습니다. 게시용은 <b>PDF</b>로 내려받아 두세요.
          </div>
        </main>
      ) : (
        <main className="main editor-main sc-main">
          <div className="ed-head sc-edhead">
            <div>
              <button className="back" onClick={backToList}>‹ 점검 일정 목록</button>
              <div className="ed-kind">{KINDS[cur.kind].label} · {docNo(cur)}</div>
              <div className="ed-title">{cur.site || '새 점검 일정'}<span className="sep">/</span>{fmtShort(cur.dateFrom)} {cur.start}–{cur.end}</div>
            </div>
            <div className="ed-head-r">
              <span className={'sc-auto' + (savedAt ? ' on' : '')}>
                <i />{savedAt ? '자동 저장됨 ' + savedAt : '입력하면 자동 저장'}
              </span>
              <button className="btn ghost" onClick={() => dup(cur)}><Ic d={IC.copy} /> 복제</button>
              <button className="btn pri" onClick={() => pdf(cur)} disabled={!!busy}><Ic d={IC.down} /> PDF 저장</button>
            </div>
          </div>

          <div className="ed sc-ed">
            <div className={'ed-form' + (mtab === 'pv' ? ' sc-hide' : '')}>
              {/* ① 점검 구분 */}
              <div className="card">
                <div className="card-h"><h3>점검 구분</h3><span className="sp" /><span className="hint">안내문 제목과 법적 근거 문구가 바뀝니다</span></div>
                <div className="card-b">
                  <div className="sc-kinds">
                    {KIND_ORDER.map((kk) => (
                      <button key={kk} className={'sc-kind' + (cur.kind === kk ? ' on' : '')} onClick={() => patch({ kind: kk })}>
                        <b>{KINDS[kk].label}</b><span>{KINDS[kk].sub}</span>
                      </button>
                    ))}
                  </div>
                  <label className="fd sc-title-in"><span className="fd-l">안내문 제목 <em>비워 두면 「{KINDS[cur.kind].title}」</em></span>
                    <input className="fd-i" value={cur.title} onChange={(e) => patch({ title: e.target.value })} placeholder={KINDS[cur.kind].title} /></label>
                </div>
              </div>

              {/* ② 일시 */}
              <div className="card">
                <div className="card-h"><h3>점검 일시</h3><span className="sp" />
                  <label className="sc-tog"><input type="checkbox" checked={cur.multi} onChange={(e) => patch({ multi: e.target.checked, dateTo: e.target.checked ? (cur.dateTo || cur.dateFrom) : '' })} /><span>여러 날</span></label>
                </div>
                <div className="card-b">
                  <div className="sc-when">
                    <label className="fd"><span className="fd-l"><Ic d={IC.cal} size={13} /> {cur.multi ? '시작일' : '점검일'}</span>
                      <input className="fd-i" type="date" value={cur.dateFrom} onChange={(e) => patch({ dateFrom: e.target.value })} /></label>
                    {cur.multi && (
                      <label className="fd"><span className="fd-l">종료일</span>
                        <input className="fd-i" type="date" value={cur.dateTo} min={cur.dateFrom} onChange={(e) => patch({ dateTo: e.target.value })} /></label>
                    )}
                    <label className="fd"><span className="fd-l"><Ic d={IC.clock} size={13} /> 시작 시간</span>
                      <input className={'fd-i sc-time-in' + (timeErr ? ' err' : '')} type="time" step={600} value={cur.start} onChange={(e) => patch({ start: e.target.value })} /></label>
                    <span className="sc-arrow">→</span>
                    <label className="fd"><span className="fd-l">종료 시간</span>
                      <input className={'fd-i sc-time-in' + (timeErr ? ' err' : '')} type="time" step={600} value={cur.end} onChange={(e) => patch({ end: e.target.value })} /></label>
                    <div className={'sc-dur' + (timeErr ? ' err' : '')}>
                      <span>소요</span><b>{timeErr ? '확인 필요' : durText(cur.start, cur.end)}</b>
                    </div>
                  </div>
                  <div className="sc-chips">
                    <span>빠른 선택</span>
                    {TIME_PRESETS.map((p) => (
                      <button key={p.label} className={cur.start === p.s && cur.end === p.e ? 'on' : ''} onClick={() => patch({ start: p.s, end: p.e })}>
                        {p.label}<em>{p.s}–{p.e}</em>
                      </button>
                    ))}
                  </div>
                  {(timeErr || dateErr) && <div className="sc-err">{timeErr || dateErr}</div>}
                  <div className="sc-readout">{fmtDate(cur.dateFrom)}{cur.multi && cur.dateTo && cur.dateTo !== cur.dateFrom ? ' ~ ' + fmtDate(cur.dateTo) : ''}{!timeErr && ` · ${korTime(cur.start)}부터 ${korTime(cur.end)}까지`}</div>
                </div>
              </div>

              {/* ③ 현장 */}
              <div className="card">
                <div className="card-h"><h3>현장 · 담당</h3></div>
                <div className="card-b">
                  <div className="fg">
                    <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">현장명</span>
                      <input className="fd-i" value={cur.site} onChange={(e) => patch({ site: e.target.value })} placeholder="○○아파트" /></label>
                    <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">점검 장소</span>
                      <input className="fd-i" value={cur.place} onChange={(e) => patch({ place: e.target.value })} placeholder="101동 ~ 104동 승강기" /></label>
                    <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">받는 분</span>
                      <input className="fd-i" value={cur.to} onChange={(e) => patch({ to: e.target.value })} placeholder={(cur.site || '○○아파트') + ' 입주민 여러분'} /></label>
                    {(cur.kind === 'regular' || cur.kind === 'precise') ? (
                      <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">검사 기관</span>
                        <input className="fd-i" value={cur.inspector} onChange={(e) => patch({ inspector: e.target.value })} placeholder="한국승강기안전공단" /></label>
                    ) : <span style={{ gridColumn: 'span 2' }} />}
                    <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">현장 담당자</span>
                      <input className="fd-i" value={cur.worker} onChange={(e) => patch({ worker: e.target.value })} placeholder="김기사" /></label>
                    <label className="fd" style={{ gridColumn: 'span 2' }}><span className="fd-l">담당자 연락처</span>
                      <input className="fd-i" value={cur.workerTel} onChange={(e) => patch({ workerTel: e.target.value })} placeholder="010-0000-0000" inputMode="tel" /></label>
                  </div>
                </div>
              </div>

              {/* ④ 점검 동 · 호기 [lf-docs-sched-units] */}
              <div className="card">
                <div className="card-h"><h3>점검 동 · 호기</h3><span className="sp" />
                  <span className="hint">시간을 비워 두면 전체 시간({cur.start}–{cur.end})으로 인쇄됩니다</span>
                </div>
                <div className="card-b">
                  <div className="sc-bulk">
                    <span className="lb">한 번에 추가</span>
                    <input className="fd-i" value={bulk.dong} onChange={(e) => setBulk({ ...bulk, dong: e.target.value })} placeholder="동" />
                    <span>동</span>
                    <input className="fd-i" value={bulk.from} onChange={(e) => setBulk({ ...bulk, from: e.target.value })} inputMode="numeric" />
                    <span>~</span>
                    <input className="fd-i" value={bulk.to} onChange={(e) => setBulk({ ...bulk, to: e.target.value })} inputMode="numeric" />
                    <span>호기</span>
                    <button className="btn sm" onClick={addBulk}>추가</button>
                  </div>
                  <div className="sc-uh sc-uh2"><span>동</span><span>호기</span><span>날짜</span><span>점검 시간</span><span>비고</span><span /></div>
                  {cur.units.map((u) => (
                    <div className="sc-ur sc-ur2" key={u.id}>
                      <input className="fd-i" value={u.dong} onChange={(e) => patchUnit(u.id, { dong: e.target.value })} placeholder="101동" />
                      <input className="fd-i" value={u.ho} onChange={(e) => patchUnit(u.id, { ho: e.target.value })} placeholder="1호기" />
                      <input className="fd-i sc-ud-in" type="date" value={u.date || ''} onChange={(e) => patchUnit(u.id, { date: e.target.value })} title="비워두면 점검 시작일" />
                      <input className="fd-i" value={unitTime(u)} onChange={(e) => patchUnit(u.id, { time: e.target.value })} placeholder={cur.start + '–' + cur.end} />
                      <input className="fd-i" value={u.note} onChange={(e) => patchUnit(u.id, { note: e.target.value })} placeholder="비고 (비상용 · 화물용 등)" />
                      <button className="rm" onClick={() => rmUnit(u.id)} aria-label="줄 삭제"><Ic d={IC.x} size={13} /></button>
                    </div>
                  ))}
                  <div className="sc-ubtns">
                    <button className="btn ghost sm" onClick={addUnit}><Ic d={IC.plus} size={13} /> 줄 추가</button>
                    <span className="sp" />
                    <button className="btn ghost sm" onClick={sameTime}>모두 전체 시간으로</button>
                    <button className="btn sm" onClick={distribute}><Ic d={IC.clock} size={13} /> 시간 자동 나누기</button>
                  </div>
                </div>
              </div>

              {/* ⑤ 협조 사항 */}
              <div className="card">
                <div className="card-h"><h3>협조 사항</h3><span className="sp" />
                  <button className="btn tiny" onClick={() => patch({ notices: DEF_NOTICES })}>기본 문구로</button>
                </div>
                <div className="card-b">
                  <textarea className="fd-i fd-t sc-notes-in" rows={5} value={cur.notices} onChange={(e) => patch({ notices: e.target.value })} />
                  <div className="fd-h">한 줄이 한 항목입니다. 안내문에 번호가 붙어 인쇄됩니다.</div>
                </div>
              </div>

              <CompanyCard co={co} setCo={setCo} notify={notify} />

              <div className="sc-fname"><span>파일명</span><code>{fileName(cur)}</code></div>
            </div>

            <div className={'ed-pv sc-pv' + (mtab === 'form' ? ' sc-hide' : '')}>
              <div className="pv-bar"><span className="pv-t">A4 안내문 미리보기</span><span className="pv-n">게시판 · 승강기 내부 부착용</span></div>
              <div className="pv" ref={pvRef}>
                <div className="sc-pvwrap" style={{ width: 794 * pvScale, height: 1123 * pvScale }}>
                  <div className="sc-pvscale" style={{ transform: `scale(${pvScale})` }}>
                    <SchedSheet s={cur} co={co} />
                  </div>
                </div>
              </div>
              <div className="pv-note">입력 즉시 반영됩니다 · PDF는 이 모양 그대로 저장됩니다</div>
            </div>
          </div>

          <div className="sc-mtab">
            <button className={mtab === 'form' ? 'on' : ''} onClick={() => setMtab('form')}>입력</button>
            <button className={mtab === 'pv' ? 'on' : ''} onClick={() => setMtab('pv')}>미리보기</button>
          </div>
        </main>
      )}

      {/* PDF 생성용 — 화면 밖 실제 크기 A4 */}
      <div id="sched-printroot" aria-hidden="true">
        {printT && <SchedSheet s={printT} co={co} />}
      </div>

      {busy && <div className="pdfbusy">{busy}</div>}
      {toast && <div className="toast">{toast}</div>}
      <TabBar active="docs" />
    </div>
  );
}
