'use client';

// ─────────────────────────────────────────────────────────────────────────
//  홈 화면(/work · /dashboard) 독립 기능 — 「자재교체 이력 및 고장 이력」
//   · 승인한 시안(work/ui-audit/home-history-preview/) 그대로:
//       홈 진입 카드/배너 → QR 스캔 모달 → 조회 결과(기간 칩·탭 3개) → + 교체 기록 → 자재교체내역 PDF
//   · /team-sites 현장등록 QR 과는 완전 별개 (그 화면·컴포넌트는 건드리지 않음)
//   · parseQrElevatorNo(lib/teamSitesRegister.ts) 재사용 · 서버 API(/api/unit-history) 경유
//   · 사진 첨부: 기존 Storage 버킷 company-assets 재사용 (새 버킷·정책 없음)
// ─────────────────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '@/lib/supabase';
import { authJsonFetch } from '@/lib/auth-fetch';
import { apiFetch } from '@/lib/apiClient';
import { parseQrElevatorNo } from '@/lib/teamSitesRegister';
import jsQR from 'jsqr';
import { useBackClose } from '@/lib/useBackClose';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';
import PageTitleLogo from '@/components/PageTitleLogo';
import { compressImageForUpload } from '@/lib/docs-image';
import { validateCompanyAssetBlob, buildReplacementPhotoPath, COMPANY_ASSET_BUCKET } from '@/lib/companyAssets';
import './home-history.css';

// ── 타입 ─────────────────────────────────────
type MatRec = {
  id: string;
  source: 'request' | 'field';
  status: string;
  name: string;
  qty: number;
  unit: string;
  request_at: string;
  replaced_at: string | null;
  replaced_on: string | null;
  by: string;
  memo: string;
  part: string;
  photo_path: string | null;
  created_at: string;
  created_by?: string;
  can_delete?: boolean;
};
type FaultRec = {
  id: string;
  content: string;
  cause: string;
  action: string;
  by: string;
  status: string;
  created_at: string;
  completed_at: string | null;
};
type Viewer = {
  userId: string;
  company_id: string;
  name: string;
  role: string;
  isSuperAdmin: boolean;
  company_name: string;
  ceo_name: string;
  company_address: string;
};
type ElevInfo = {
  id: string;
  site_id: string;
  site_name: string;
  dong: string;
  hogi_no: string;
  unit_number: string;
  installation_place: string;
  hogi: string;
  elevator_no: string;
  elevator_no_fmt: string;
  type: string;
  model: string;
  maker: string;
  exam_date: string;
  install_date: string;
  last_result: string;
  status: string;
  building: string;
};
type NationalInfo = {
  elevator_no: string;
  elevator_no_fmt: string;
  building: string;
  address: string;
  dong: string;
  hogi_no: string;
  hogi: string;
  model: string;
  maker: string;
  install_date: string;
  exam_date: string;
  status: string;
  type: string;
};
type LookupResp = {
  ok?: boolean;
  registered?: boolean;
  elevator?: ElevInfo;
  materials?: MatRec[];
  faults?: FaultRec[];
  viewer?: Viewer;
  national?: NationalInfo | null;
  error?: string;
};
type InspHist = { date: string; kind: string; org: string; result: string };

const PART_CHIPS = ['버튼', '도어스위치', '포토센서', '릴레이', '퓨즈', '도어롤러'];
const QR_DEFAULT_MSG = '카 내부 승강기안전공단 QR 스티커를 비춰 주세요. 번호를 읽으면 자동으로 호기를 조회해요.';

// ── 날짜 · 포맷 유틸 (한국 시간 기준) ─────────────────────────────────────
function todayKst(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
}
function kstYmd(v: any): string {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s.slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
}
function kstTime(v: any): string {
  if (!v) return '';
  const d = new Date(String(v));
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  return `${parts.find((p) => p.type === 'hour')?.value || '00'}:${parts.find((p) => p.type === 'minute')?.value || '00'}`;
}
function dot(d: string): string {
  return String(d || '').replace(/-/g, '.');
}
function ymdDot(d: string): string {
  const p = String(d || '').split('-');
  if (p.length !== 3) return d;
  return p[0] + '. ' + Number(p[1]) + '. ' + Number(p[2]) + '.';
}
function addMonths(dateStr: string, months: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setMonth(d.getMonth() + months);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addYears(dateStr: string, years: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setFullYear(d.getFullYear() + years);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function matDate(m: MatRec): string {
  if (m.source === 'field') return m.replaced_on || '';
  return m.status === '교체완료' ? (m.replaced_at || '') : (m.request_at || '');
}
function isReplaced(m: MatRec): boolean {
  return m.source === 'field' || m.status === '교체완료';
}
function badgeOfMat(m: MatRec): { text: string; cls: string } {
  if (m.source === 'field') return { text: '현장 교체기록', cls: 'b-field' };
  if (m.status === '교체완료') return { text: '자재신청 · 교체완료', cls: 'b-done' };
  return { text: `${m.status} · 교체 전`, cls: 'b-pend' };
}

// /api/inspect XML 파싱 (inspect 페이지와 같은 태그 규칙)
const xmlTag = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>(.*?)<\\/${tag}>`))?.[1] || '';
const xmlItems = (xml: string) => xml.match(/<item>[\s\S]*?<\/item>/g) || [];
const fmtInspYmd = (d: string) => (d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d || '');
function inspectReadError(res: Response, text: string): string {
  const trimmed = String(text || '').trim();
  if (!res.ok) {
    try {
      const j = JSON.parse(trimmed);
      if (j?.error) return `공단 검사이력 조회 실패: ${j.error}`;
    } catch { /* noop */ }
    return `공단 검사이력 조회 실패 (${res.status})`;
  }
  if (trimmed.startsWith('{')) {
    try {
      const j = JSON.parse(trimmed);
      if (j?.error) return `공단 검사이력 조회 실패: ${j.error}`;
    } catch { /* noop */ }
    return '공단 검사이력 조회 실패';
  }
  const code = xmlTag(trimmed, 'resultCode').trim();
  const msg = xmlTag(trimmed, 'returnAuthMsg').trim() || xmlTag(trimmed, 'errMsg').trim();
  if ((code && code !== '00') || msg) return `공단 API 오류${code ? ` (${code})` : ''}${msg ? `: ${msg}` : ''}`;
  return '';
}

// ── 아이콘 ─────────────────────────────────────
const QrSvg = ({ w = 25, h = 25, sw = 2 }: { w?: number; h?: number; sw?: number }) => (
  <svg width={w} height={h} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7" rx="1.2" />
    <rect x="14" y="3" width="7" height="7" rx="1.2" />
    <rect x="3" y="14" width="7" height="7" rx="1.2" />
    <path d="M14 14h3v3h-3zM20 14v1M20 18v3h-3M14 20h1" />
  </svg>
);
const CopySvg = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
  </svg>
);
const PdfSvg = ({ w = 17, h = 17 }: { w?: number; h?: number }) => (
  <svg width={w} height={h} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
    <path d="M14 2v6h6" />
    <path d="M8 13h8M8 17h5" />
  </svg>
);
const XSvg = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
const BackSvg = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14.5 5l-7 7 7 7" />
  </svg>
);
const CamSvg = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z" />
    <circle cx="12" cy="13" r="3.2" />
  </svg>
);

// 시안의 목업 QR 스티커 (카메라를 못 열 때 보여 주는 정적 일러스트)
function QrStickerMock() {
  const cells: [number, number][] = [
    [10, 1], [12, 1], [14, 1], [16, 1], [18, 1], [10, 3], [13, 3], [15, 3], [17, 3], [11, 5], [12, 5], [15, 5], [18, 5],
    [10, 7], [13, 7], [16, 7], [17, 7], [1, 10], [3, 10], [5, 10], [7, 10], [9, 10], [11, 10], [14, 10], [16, 10], [19, 10],
    [21, 10], [23, 10], [25, 10], [27, 10], [2, 12], [4, 12], [6, 12], [10, 12], [12, 12], [13, 12], [15, 12], [18, 12],
    [20, 12], [22, 12], [24, 12], [26, 12], [1, 14], [3, 14], [7, 14], [9, 14], [11, 14], [12, 14], [14, 14], [16, 14],
    [17, 14], [19, 14], [21, 14], [25, 14], [27, 14], [1, 16], [2, 16], [5, 16], [8, 16], [10, 16], [13, 16], [15, 16],
    [18, 16], [20, 16], [23, 16], [24, 16], [26, 16], [3, 18], [4, 18], [6, 18], [9, 18], [12, 18], [14, 18], [16, 18],
    [17, 18], [19, 18], [22, 18], [25, 18], [27, 18], [10, 21], [11, 21], [13, 21], [16, 21], [18, 21], [19, 21], [21, 21],
    [23, 21], [26, 21], [10, 23], [12, 23], [15, 23], [17, 23], [20, 23], [22, 23], [24, 23], [27, 23], [11, 25], [13, 25],
    [14, 25], [16, 25], [18, 25], [21, 25], [23, 25], [25, 25], [10, 27], [12, 27], [15, 27], [17, 27], [19, 27], [22, 27],
    [24, 27], [26, 27],
  ];
  return (
    <svg viewBox="0 0 29 29" shapeRendering="crispEdges" aria-hidden="true">
      <rect width="29" height="29" fill="#fff" />
      <g fill="#0F172A">
        <rect x="1" y="1" width="7" height="7" /><rect x="2" y="2" width="5" height="5" fill="#fff" /><rect x="3" y="3" width="3" height="3" />
        <rect x="21" y="1" width="7" height="7" /><rect x="22" y="2" width="5" height="5" fill="#fff" /><rect x="23" y="3" width="3" height="3" />
        <rect x="1" y="21" width="7" height="7" /><rect x="2" y="22" width="5" height="5" fill="#fff" /><rect x="3" y="23" width="3" height="3" />
        {cells.map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />
        ))}
      </g>
    </svg>
  );
}

type Props = { variant: 'work' | 'dashboard' };

export default function HomeHistoryFlow({ variant }: Props) {
  const confirm = useConfirm();

  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  // 토스트
  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    setToastOn(true);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastOn(false), 2800);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // QR 모달
  const [qrOpen, setQrOpen] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [qrMsg, setQrMsgState] = useState(QR_DEFAULT_MSG);
  const [qrTone, setQrTone] = useState<'' | 'ok' | 'err'>('');
  const [qrShake, setQrShake] = useState(false);
  const [qrStage, setQrStage] = useState<'static' | 'camera'>('static');
  const [qrCamState, setQrCamState] = useState<'idle' | 'starting' | 'on' | 'denied' | 'unavailable' | 'insecure' | 'failed'>('idle');
  const [qrCamRetry, setQrCamRetry] = useState(0);
  const [qrDecoding, setQrDecoding] = useState(false);
  const qrInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const qrBusyRef = useRef(false);
  const qrAliveRef = useRef(false);
  const resolveNumberRef = useRef<(plain: string) => Promise<void>>(async () => {});

  // 결과 / 미등록
  const [layer, setLayer] = useState<'none' | 'result' | 'unreg'>('none');
  const [data, setData] = useState<LookupResp | null>(null);
  const [period, setPeriod] = useState<'1y' | '6m' | 'all'>('1y');
  const [tab, setTab] = useState<'all' | 'materials' | 'faults'>('all');
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 미등록 호기 — 공단 검사이력
  const [inspLoading, setInspLoading] = useState(false);
  const [inspRows, setInspRows] = useState<InspHist[]>([]);
  const [inspErr, setInspErr] = useState('');

  // + 교체 기록
  const [recOpen, setRecOpen] = useState(false);
  const [recName, setRecName] = useState('');
  const [recQty, setRecQty] = useState(1);
  const [recDate, setRecDate] = useState(todayKst());
  const [recMemo, setRecMemo] = useState('');
  const [recErr, setRecErr] = useState(false);
  const [recSaving, setRecSaving] = useState(false);
  const [recSaveErr, setRecSaveErr] = useState('');
  const [recPhotoFile, setRecPhotoFile] = useState<File | null>(null);
  const [recPhotoPreview, setRecPhotoPreview] = useState('');
  const [recPhotoName, setRecPhotoName] = useState('');
  const recNameRef = useRef<HTMLInputElement | null>(null);
  const [deletingId, setDeletingId] = useState('');

  // PDF
  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfScope, setPdfScope] = useState<'material' | 'all'>('material');
  const [pdfFrom, setPdfFrom] = useState('');
  const [pdfTo, setPdfTo] = useState('');
  const [pdfPreset, setPdfPreset] = useState<'6m' | '1y' | 'year' | 'all' | ''>('1y');

  const TODAY = todayKst();

  // 뒤로가기(모바일) — 가장 위 레이어부터 닫힌다
  const closeQr = useCallback(() => { setQrOpen(false); }, []);
  const closeRec = useCallback(() => { setRecOpen(false); }, []);
  const closePdf = useCallback(() => { setPdfOpen(false); }, []);
  const closeLayer = useCallback(() => { setLayer('none'); }, []);
  useBackClose(qrOpen, closeQr);
  useBackClose(pdfOpen, closePdf);
  useBackClose(recOpen, closeRec);
  useBackClose(layer !== 'none', closeLayer);

  // 스크롤 잠금
  useEffect(() => {
    const anyOpen = qrOpen || recOpen || pdfOpen || layer !== 'none';
    if (!anyOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [qrOpen, recOpen, pdfOpen, layer]);

  // ESC — 열린 것 중 가장 위 닫기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pdfOpen) closePdf();
      else if (recOpen) closeRec();
      else if (qrOpen) closeQr();
      else if (layer !== 'none') closeLayer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pdfOpen, recOpen, qrOpen, layer, closePdf, closeRec, closeQr, closeLayer]);

  // ── QR 모달 열기/닫기 ────────────────────────────
  const resetQr = useCallback(() => {
    setQrInput('');
    setQrMsgState(QR_DEFAULT_MSG);
    setQrTone('');
    setQrShake(false);
    qrBusyRef.current = false;
  }, []);
  const openQr = useCallback(() => {
    resetQr();
    setQrOpen(true);
  }, [resetQr]);

  const stopCamera = useCallback(() => {
    const s = streamRef.current;
    if (s) s.getTracks().forEach((t) => { try { t.stop(); } catch { /* noop */ } });
    streamRef.current = null;
    const v = videoRef.current;
    if (v) { try { v.srcObject = null; } catch { /* noop */ } }
  }, []);

  // QR 이미지(비디오 프레임 · 사진) → 문자열. canvas getImageData + jsQR (BarcodeDetector 없는 환경 폴백)
  const decodeQrCanvas = useCallback((src: CanvasImageSource, sw: number, sh: number): string => {
    if (!sw || !sh) return '';
    try {
      const MAX = 720;
      const scale = Math.min(1, MAX / Math.max(sw, sh));
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));
      const cv = qrCanvasRef.current || document.createElement('canvas');
      cv.width = dw; cv.height = dh;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      if (!ctx) return '';
      ctx.drawImage(src, 0, 0, dw, dh);
      const img = ctx.getImageData(0, 0, dw, dh);
      const res = jsQR(img.data, dw, dh, { inversionAttempts: 'attemptBoth' });
      return res && typeof res.data === 'string' ? res.data : '';
    } catch { return ''; }
  }, []);

  // QR 모달이 열려 있는 동안 카메라 + 판독 루프
  //  · <video> 는 모달이 열려 있으면 항상 DOM 에 마운트(준비 전엔 CSS 로 숨김) → srcObject 연결 타이밍 버그 제거
  //  · BarcodeDetector(네이티브) 우선 · 없거나 실패하면 canvas + jsQR 폴백(삼성인터넷·iOS 사파리·웹뷰)
  useEffect(() => {
    if (!qrOpen) { stopCamera(); setQrStage('static'); setQrCamState('idle'); return; }
    qrAliveRef.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    setQrStage('static');
    setQrCamState('starting');

    (async () => {
      if (typeof window !== 'undefined' && window.isSecureContext === false) { if (!cancelled) setQrCamState('insecure'); return; }
      const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
      if (!md || typeof md.getUserMedia !== 'function') { if (!cancelled) setQrCamState('unavailable'); return; }
      let stream: MediaStream | null = null;
      try {
        stream = await md.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      } catch (err: any) {
        if (cancelled) return;
        const name = String((err && err.name) || '');
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') setQrCamState('denied');
        else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') setQrCamState('unavailable');
        else setQrCamState('failed');
        return;
      }
      if (cancelled) { stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* noop */ } }); return; }
      streamRef.current = stream;

      // 네이티브 BarcodeDetector(있으면) — 생성 실패 시 jsQR 폴백
      let detector: any = null;
      const BD = (window as any).BarcodeDetector;
      if (BD) { try { detector = new BD({ formats: ['qr_code'] }); } catch { detector = null; } }

      // stream 획득 즉시 srcObject 연결 + play() 후 화면 전환 (play() 완료를 기다리지 않아 영상 준비가 늦어도 모달이 멈추지 않는다)
      const v = videoRef.current;
      if (v) {
        try { v.srcObject = stream; void v.play().catch(() => { /* noop */ }); } catch { /* noop */ }
      }
      if (cancelled) return;
      setQrStage('camera');
      setQrCamState('on');

      const tick = async () => {
        if (cancelled || !qrAliveRef.current) return;
        const vv = videoRef.current;
        if (vv && vv.paused) { try { void vv.play().catch(() => { /* noop */ }); } catch { /* noop */ } }
        if (vv && vv.readyState >= 2 && vv.videoWidth > 0) {
          let raw = '';
          if (detector) {
            try {
              const codes = await detector.detect(vv);
              const hit = (codes || []).find((c: any) => c && typeof c.rawValue === 'string' && c.rawValue);
              if (hit) raw = hit.rawValue;
            } catch { /* 프레임 판독 실패 → jsQR 폴백 시도 */ }
          }
          if (!raw) raw = decodeQrCanvas(vv, vv.videoWidth, vv.videoHeight);
          if (raw && !qrBusyRef.current) {
            const no = parseQrElevatorNo(raw);
            if (no) {
              setQrInput(`${no.slice(0, 4)}-${no.slice(4)}`);
              void resolveNumberRef.current(no);
              return;
            }
          }
        }
        if (!cancelled) timer = setTimeout(tick, 350);
      };
      timer = setTimeout(tick, 350);
    })();

    return () => {
      cancelled = true;
      qrAliveRef.current = false;
      if (timer) clearTimeout(timer);
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrOpen, qrCamRetry, stopCamera, decodeQrCanvas]);

  const retryCamera = useCallback(() => {
    setQrCamState('starting');
    setQrCamRetry((n) => n + 1);
  }, []);
  const qrCamNotice = qrCamState === 'denied'
    ? '카메라 권한이 꺼져 있어요. 주소창의 카메라 아이콘에서 허용으로 바꾼 뒤 다시 켜 주세요.'
    : qrCamState === 'unavailable'
      ? '이 기기에서 카메라를 찾지 못했어요. 아래 사진 촬영·번호 입력을 이용해 주세요.'
      : qrCamState === 'insecure'
        ? '카메라는 보안 연결(HTTPS)에서만 열려요. 아래 사진 촬영·번호 입력을 이용해 주세요.'
        : qrCamState === 'failed'
          ? '카메라를 열지 못했어요. 다시 시도하거나 아래 사진 촬영·번호 입력을 이용해 주세요.'
          : '';

  // ── QR 입력 파싱 안내 ────────────────────────────
  const qrParsedInfo = useMemo(() => {
    const raw = qrInput;
    if (!raw.trim()) return { text: '', err: false };
    const plain = parseQrElevatorNo(raw);
    const looksUrl = /^https?:|no_plaq|elvtrMgtNo/i.test(raw);
    if (plain) {
      const fmt = `${plain.slice(0, 4)}-${plain.slice(4)}`;
      return {
        text: looksUrl ? `QR 주소에서 7자리를 뽑았어요 — ${fmt}` : `7자리 번호 인식 — ${fmt}`,
        err: false,
      };
    }
    if (looksUrl) return { text: '주소에서 7자리 승강기 번호를 아직 찾지 못했어요.', err: true };
    return { text: '', err: false };
  }, [qrInput]);

  const qrShakeNow = useCallback(() => {
    setQrShake(true);
    setTimeout(() => setQrShake(false), 320);
  }, []);

  // ── 조회 ∪ 결과 열기 ────────────────────────────
  const resolveNumber = useCallback(async (plain: string) => {
    if (qrBusyRef.current) return;
    qrBusyRef.current = true;
    setQrTone('');
    setQrMsgState('등록된 호기인지 확인하고 있어요…');
    const res = await authJsonFetch<LookupResp>(`/api/unit-history?elevator_no=${encodeURIComponent(plain)}`);
    if (!res.ok) {
      qrBusyRef.current = false;
      setQrTone('err');
      setQrMsgState((res.data as any)?.error || '호기 이력을 조회하지 못했어요. 잠시 후 다시 시도해 주세요.');
      qrShakeNow();
      return;
    }
    const d = res.data || {};
    if (d.registered && d.elevator) {
      setQrTone('ok');
      setQrMsgState(`등록된 호기를 찾았어요 — ${d.elevator.site_name} ${d.elevator.hogi} (${d.elevator.elevator_no_fmt})`);
      setData(d);
      setPeriod('1y');
      setTab('all');
      setNewIds(new Set());
      setCopied(false);
      setTimeout(() => {
        setQrOpen(false);
        setLayer('result');
        qrBusyRef.current = false;
      }, 420);
      return;
    }
    if (d.national) {
      setQrTone('');
      setQrMsgState('우리 회사 등록 호기가 아니에요. 공단 검사이력(/api/inspect)을 조회합니다…');
      setData(d);
      setInspRows([]);
      setInspErr('');
      setInspLoading(true);
      setTimeout(() => {
        setQrOpen(false);
        setLayer('unreg');
        qrBusyRef.current = false;
      }, 420);
      // 공단 검사이력 조회 (기존 /api/inspect 그대로 · 로그인 토큰 인증)
      (async () => {
        try {
          const r = await apiFetch(`/api/inspect?type=history&elevator_no=${plain}`);
          const text = await r.text();
          const errMsg = inspectReadError(r, text);
          if (errMsg) { setInspErr(errMsg); setInspRows([]); return; }
          const rows = xmlItems(text)
            .map((xml) => ({
              date: fmtInspYmd(xmlTag(xml, 'inspctDe')),
              kind: xmlTag(xml, 'inspctKindNm'),
              org: xmlTag(xml, 'inspctInsttNm'),
              result: xmlTag(xml, 'dispWords'),
            }))
            .filter((h) => h.date)
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 5);
          setInspRows(rows);
          if (rows.length === 0) setInspErr('공단 검사이력이 없어요.');
        } catch {
          setInspErr('공단 검사이력 조회 중 오류가 발생했어요.');
        } finally {
          setInspLoading(false);
        }
      })();
      return;
    }
    qrBusyRef.current = false;
    setQrTone('err');
    setQrMsgState(`공단 조회에서도 ${plain.slice(0, 4)}-${plain.slice(4)} 번호를 찾지 못했어요. 번호를 다시 확인해 주세요.`);
    qrShakeNow();
  }, [qrShakeNow]);

  useEffect(() => { resolveNumberRef.current = resolveNumber; }, [resolveNumber]);

  const qrSubmit = useCallback(() => {
    const plain = parseQrElevatorNo(qrInput);
    if (!plain) {
      setQrTone('err');
      setQrMsgState('승강기 번호 7자리를 찾지 못했어요. (예: 1234-567 · 1234567 · QR 주소 붙여넣기)');
      qrShakeNow();
      return;
    }
    void resolveNumber(plain);
  }, [qrInput, resolveNumber, qrShakeNow]);

  // QR 사진 촬영·선택 → BarcodeDetector(있으면) → 실패·미지원 시 canvas + jsQR 폴백
  const onQrFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (!file) return;
    setQrDecoding(true);
    let objectUrl = '';
    try {
      let source: any = null;
      if (typeof createImageBitmap === 'function') {
        try { source = await createImageBitmap(file); } catch { source = null; }
      }
      if (!source) {
        source = await new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = rej;
          objectUrl = URL.createObjectURL(file);
          img.src = objectUrl;
        });
      }
      const sw: number = (source && (source.width || source.naturalWidth)) || 0;
      const sh: number = (source && (source.height || source.naturalHeight)) || 0;
      let raw = '';
      const BD = (window as any).BarcodeDetector;
      if (BD && sw > 0 && sh > 0) {
        try {
          const detector = new BD({ formats: ['qr_code'] });
          const codes = await detector.detect(source);
          const hit = (codes || []).find((c: any) => c && typeof c.rawValue === 'string' && c.rawValue);
          if (hit) raw = hit.rawValue;
        } catch { /* jsQR 폴백 */ }
      }
      if (!raw && sw > 0 && sh > 0) raw = decodeQrCanvas(source, sw, sh);
      if (source && typeof source.close === 'function') { try { source.close(); } catch { /* noop */ } }
      setQrDecoding(false);
      const no = raw ? parseQrElevatorNo(raw) : null;
      if (no) {
        setQrInput(`${no.slice(0, 4)}-${no.slice(4)}`);
        void resolveNumber(no);
      } else if (raw) {
        setQrTone('err');
        setQrMsgState('QR에서 승강기 7자리 번호를 찾지 못했어요. 번호를 직접 입력해 주세요.');
      } else {
        setQrTone('err');
        setQrMsgState('사진에서 QR을 찾지 못했어요. QR이 크게 보이도록 가까이서 다시 찍어 주세요.');
      }
    } catch {
      setQrDecoding(false);
      setQrTone('err');
      setQrMsgState('사진을 읽지 못했어요. 다시 시도해 주세요.');
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  };

  // ── 결과 데이터 파생 ────────────────────────────
  const elev = data?.elevator || null;
  const viewer = data?.viewer || null;
  const matsAll = useMemo(() => data?.materials || [], [data]);
  const faultsAll = useMemo<FaultRec[]>(() => data?.faults || [], [data]);

  const sortedMats = useMemo(() => {
    return matsAll.slice().sort((a, b) => {
      const da = matDate(a), db = matDate(b);
      if (da !== db) return db.localeCompare(da);
      const ca = a.created_at || '', cb = b.created_at || '';
      if (ca !== cb) return cb.localeCompare(ca);
      return String(b.id).localeCompare(String(a.id));
    });
  }, [matsAll]);

  const sortedFaults = useMemo(() => {
    return faultsAll
      .map((f) => ({ ...f, date: kstYmd(f.created_at), time: kstTime(f.created_at) }))
      .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  }, [faultsAll]);

  const periodStart = (p: '1y' | '6m' | 'all'): string => {
    if (p === '6m') return addMonths(TODAY, -6);
    if (p === '1y') return addYears(TODAY, -1);
    return '';
  };
  const from = periodStart(period);
  const filteredMats = useMemo(() => sortedMats.filter((m) => !from || matDate(m) >= from), [sortedMats, from]);
  const filteredFaults = useMemo(() => sortedFaults.filter((f) => !from || f.date >= from), [sortedFaults, from]);

  const earliestDate = useMemo(() => {
    let min = '';
    matsAll.forEach((m) => { const d = matDate(m); if (d && (!min || d < min)) min = d; });
    faultsAll.forEach((f) => { const d = kstYmd(f.created_at); if (d && (!min || d < min)) min = d; });
    return min || TODAY;
  }, [matsAll, faultsAll, TODAY]);

  const mergedAll = useMemo(() => {
    const merged: { type: 'mat' | 'fault'; date: string; rec: MatRec | (FaultRec & { date: string; time: string }) }[] = [];
    filteredMats.forEach((m) => merged.push({ type: 'mat', date: matDate(m), rec: m }));
    filteredFaults.forEach((f) => merged.push({ type: 'fault', date: f.date, rec: f }));
    merged.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      const pa = a.type === 'fault' ? 0 : 1, pb = b.type === 'fault' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(b.rec.id).localeCompare(String(a.rec.id));
    });
    return merged;
  }, [filteredMats, filteredFaults]);

  // ── 액션 ────────────────────────────
  const copyElevatorNo = () => {
    if (!elev) return;
    const text = elev.elevator_no_fmt;
    const done = () => {
      setCopied(true);
      toast(`승강기 번호 ${text} 을 복사했어요`);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1700);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => { fallbackCopy(text); done(); });
      } else { fallbackCopy(text); done(); }
    } catch { fallbackCopy(text); done(); }
  };
  const fallbackCopy = (text: string) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch { /* noop */ }
  };
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  // + 교체 기록
  const resetRec = () => {
    setRecName(''); setRecQty(1); setRecDate(todayKst()); setRecMemo('');
    setRecErr(false); setRecSaveErr(''); setRecSaving(false);
    setRecPhotoFile(null); setRecPhotoPreview(''); setRecPhotoName('');
  };
  const openRec = () => {
    resetRec();
    setRecOpen(true);
    setTimeout(() => { try { recNameRef.current?.focus({ preventScroll: true }); } catch { /* noop */ } }, 80);
  };
  const onRecPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = (e.target.files || [])[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { setRecSaveErr('이미지 파일만 첨부할 수 있어요.'); return; }
    if (file.size > 8 * 1024 * 1024) { setRecSaveErr('사진은 8MB 이하만 첨부할 수 있어요.'); return; }
    setRecSaveErr('');
    setRecPhotoFile(file);
    setRecPhotoName(file.name || 'photo.jpg');
    const reader = new FileReader();
    reader.onload = () => setRecPhotoPreview(String(reader.result || ''));
    reader.readAsDataURL(file);
  };
  const clearRecPhoto = () => { setRecPhotoFile(null); setRecPhotoPreview(''); setRecPhotoName(''); };

  const saveRecord = async () => {
    if (!elev || !viewer || recSaving) return;
    const name = recName.trim();
    if (!name) {
      setRecErr(true);
      setRecSaveErr('');
      try { recNameRef.current?.focus(); } catch { /* noop */ }
      return;
    }
    setRecSaving(true);
    setRecSaveErr('');
    let photoPath: string | null = null;
    if (recPhotoFile) {
      try {
        /* 99단계 — 업로드 전 공용 사진 압축(lib/docs-image.ts: 긴 변 1280px · WebP 우선/JPEG 0.78 · EXIF 회전 ·
           ≤250KB 통과 · 실패 시 원본 fallback). 미리보기(FileReader 원본)는 그대로. */
        const up = await compressImageForUpload(recPhotoFile);
        // 102단계 P2-4 — 최종 업로드본 검증(JPG·PNG·WebP 만 · 5MB 이하 · 매직바이트) + UUID 난수 파일명
        const v = await validateCompanyAssetBlob(up.blob as any);
        if (!v.ok) {
          console.warn('[home-history] 사진 검증 실패:', v.error);
          toast(v.error || 'JPG · PNG · WebP 이미지만 첨부할 수 있어요');
        } else {
          const path = buildReplacementPhotoPath(viewer.company_id, elev.elevator_no, v.mime);
          const { error: upErr } = await supabase.storage.from(COMPANY_ASSET_BUCKET)
            .upload(path, up.blob, { upsert: false, contentType: v.mime });
          if (upErr) {
            console.warn('[home-history] 사진 업로드 실패:', upErr.message);
            toast('사진 업로드에 실패해 사진 없이 저장해요');
          } else {
            photoPath = path;
          }
        }
      } catch (e: any) {
        console.warn('[home-history] 사진 업로드 오류:', e?.message || e);
        toast('사진 업로드에 실패해 사진 없이 저장해요');
      }
    }
    const res = await authJsonFetch<{ ok?: boolean; record?: MatRec; error?: string }>('/api/unit-history/replacements', {
      method: 'POST',
      body: {
        elevator_id: elev.id,
        replaced_on: recDate || todayKst(),
        part_name: name,
        quantity: recQty,
        unit: 'EA',
        memo: recMemo.trim(),
        photo_path: photoPath,
      },
    });
    setRecSaving(false);
    if (!res.ok || !res.data?.record) {
      setRecSaveErr(res.data?.error || '교체 기록을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
      return;
    }
    const rec = res.data.record;
    setData((prev) => (prev ? { ...prev, materials: [...(prev.materials || []), rec] } : prev));
    setNewIds((prev) => new Set(prev).add(rec.id));
    setRecOpen(false);
    setTab('materials');
    toast('교체 기록을 저장했어요 · 자재교체 내역 · 전체 · 건수에 바로 반영');
    setTimeout(() => {
      try { document.getElementById('hzPanel')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* noop */ }
    }, 60);
  };

  // 현장 교체기록 삭제
  const deleteRecord = async (m: MatRec) => {
    if (deletingId) return;
    const ok = await confirm({
      title: '교체 기록을 삭제할까요?',
      body: `${m.name} ×${m.qty} ${m.unit} · ${dot(m.replaced_on || '')}\n삭제하면 되돌릴 수 없습니다.`,
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(m.id);
    const res = await authJsonFetch<{ ok?: boolean; error?: string }>(`/api/unit-history/replacements/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
    setDeletingId('');
    if (!res.ok) {
      toast(res.data?.error || '교체 기록을 삭제하지 못했어요.');
      return;
    }
    setData((prev) => (prev ? { ...prev, materials: (prev.materials || []).filter((x) => x.id !== m.id) } : prev));
    toast('교체 기록을 삭제했어요');
  };

  // ── PDF ────────────────────────────
  const applyPdfPreset = (p: '6m' | '1y' | 'year' | 'all') => {
    let r: [string, string];
    if (p === '6m') r = [addMonths(TODAY, -6), TODAY];
    else if (p === '1y') r = [addYears(TODAY, -1), TODAY];
    else if (p === 'year') r = [`${TODAY.slice(0, 4)}-01-01`, TODAY];
    else r = [earliestDate, TODAY];
    setPdfFrom(r[0]);
    setPdfTo(r[1]);
    setPdfPreset(p);
  };
  const openPdf = () => {
    setPdfScope('material');
    applyPdfPreset('1y');
    setPdfOpen(true);
  };
  const matchPreset = (f: string, t: string): '' | '6m' | '1y' | 'year' | 'all' => {
    const cand: Record<string, [string, string]> = {
      '6m': [addMonths(TODAY, -6), TODAY],
      '1y': [addYears(TODAY, -1), TODAY],
      year: [`${TODAY.slice(0, 4)}-01-01`, TODAY],
      all: [earliestDate, TODAY],
    };
    for (const p of ['6m', '1y', 'year', 'all'] as const) if (cand[p][0] === f && cand[p][1] === t) return p;
    return '';
  };

  const pdfFromV = pdfFrom || '0000-01-01';
  const pdfToV = pdfTo || '9999-12-31';
  const pdfInvalid = pdfFromV > pdfToV;
  const pdfInRange = (d: string) => !pdfInvalid && d >= pdfFromV && d <= pdfToV;
  const pdfMats = sortedMats.filter((m) => pdfInRange(matDate(m)));
  const pdfFaults = sortedFaults.filter((f) => pdfInRange(f.date));
  const pdfRangeText = pdfFrom && pdfTo ? `${dot(pdfFrom)} ~ ${dot(pdfTo)}` : '전체 기간';

  const printPdf = () => {
    toast('인쇄 창에서 대상을 "PDF로 저장"으로 고르면 A4 PDF로 저장돼요');
    setTimeout(() => { try { window.print(); } catch { /* noop */ } }, 350);
  };

  const photoUrlOf = (path: string | null): string => {
    if (!path) return '';
    try { return supabase.storage.from('company-assets').getPublicUrl(path).data.publicUrl; } catch { return ''; }
  };

  // ════════════════════════════════════════════════════════════
  //  렌더 조각
  // ════════════════════════════════════════════════════════════
  const entryCard =
    variant === 'work' ? (
      <button
        type="button"
        className="w2-hist"
        data-open-qr="work"
        aria-label="자재교체 이력 및 고장 이력 — 공단 QR 스캔 또는 승강기 번호로 조회"
        onClick={openQr}
      >
        <span className="w2-hist-ic" aria-hidden="true"><QrSvg /></span>
        <span className="w2-hist-tx">
          <span className="w2-hist-tag">공단 QR · 자재교체내역 PDF</span>
          <span className="w2-hist-t">자재교체 이력 및 고장 이력</span>
          <span className="w2-hist-s">공단 QR 스캔 · 승강기 번호 7자리 — 호기별 교체·고장 이력 · 자재교체내역 PDF</span>
        </span>
        <span className="w2-hist-go">조회</span>
      </button>
    ) : (
      <button
        type="button"
        className="d2-hist"
        data-open-qr="dashboard"
        aria-label="자재교체 이력 및 고장 이력 — 공단 QR 스캔 또는 승강기 번호로 조회"
        onClick={openQr}
      >
        <span className="d2-hist-ic" aria-hidden="true"><QrSvg /></span>
        <span className="d2-hist-tx">
          <span className="d2-hist-tag">공단 QR · 자재교체내역 PDF</span>
          <span className="d2-hist-t">자재교체 이력 및 고장 이력</span>
          <span className="d2-hist-s">카 안 승강기안전공단 QR 스캔 또는 승강기 번호 7자리 — 호기별 자재교체·고장 이력, + 교체 기록, 자재교체내역 PDF</span>
        </span>
        <span className="d2-hist-go">조회하기 →</span>
      </button>
    );

  const matCard = (m: MatRec) => {
    const b = badgeOfMat(m);
    const isNew = newIds.has(m.id);
    const d = matDate(m);
    const repl = isReplaced(m);
    const photoUrl = m.photo_path ? photoUrlOf(m.photo_path) : '';
    return (
      <li key={`${m.source}-${m.id}`} className={`rc-item${isNew ? ' is-new' : ''}`} data-mat-id={m.id}>
        <div className="rc-top">
          <span className={`bdg ${b.cls}`}>{b.text}</span>
          {isNew && (
            <span className="bdg b-field"><span className="new-dot" aria-hidden="true" />방금 저장</span>
          )}
          {repl ? (
            <span className="rc-date is-repl"><b>{dot(d)}</b>교체일</span>
          ) : (
            <span className="rc-date is-req">{dot(d)} 신청일</span>
          )}
        </div>
        <div className="rc-name">{m.name}<span className="qty">×{m.qty} {m.unit}</span></div>
        {m.memo && <div className="rc-memo">{m.memo}</div>}
        <div className="rc-meta">
          <span>담당 {m.by || '-'}</span>
          {!repl && <span className="rc-nodate">교체일 없음</span>}
          {m.source === 'request' && m.status === '교체완료' && m.request_at && <span>신청 {dot(m.request_at)}</span>}
          {m.part && <span className="pn">{m.part}</span>}
          {m.photo_path && (photoUrl ? (
            <a className="rc-photo-link" href={photoUrl} target="_blank" rel="noreferrer">사진 1장</a>
          ) : <span>사진 1장</span>)}
          {m.source === 'field' && m.can_delete && (
            <button type="button" className="rc-del" disabled={deletingId === m.id} onClick={() => deleteRecord(m)}>
              {deletingId === m.id ? '삭제 중…' : '삭제'}
            </button>
          )}
        </div>
      </li>
    );
  };

  const faultCard = (f: FaultRec & { date: string; time: string }) => (
    <li key={`f-${f.id}`} className="fl-item" data-fault-id={f.id}>
      <div className="fl-top">
        <span className="bdg b-fault">고장처리</span>
        <span className="fl-status">{f.status || '완료'}</span>
        <span className="fl-when">{dot(f.date)} {f.time}</span>
      </div>
      <h4 className="fl-title">{f.content}</h4>
      <dl className="fl-dl">
        <dt>원인</dt><dd>{f.cause || '-'}</dd>
        <dt>조치</dt><dd>{f.action || '-'}</dd>
        <dt>담당</dt><dd>{f.by || '-'}</dd>
      </dl>
    </li>
  );

  const legend = (
    <div className="hz-legend">
      <div className="hz-legend-row"><span className="bdg b-done">자재신청 · 교체완료</span><span><b>교체완료</b> — 자재신청 후 교체까지 끝난 건 · 실제 <b>교체일</b> 굵게 표시</span></div>
      <div className="hz-legend-row"><span className="bdg b-pend">신청중 · 교체 전</span><span><b>교체 전</b> — 신청중·접수·수령 상태 · <b>신청일</b> 그대로, <b>교체일 없음</b> 명시</span></div>
      <div className="hz-legend-row"><span className="bdg b-field">현장 교체기록</span><span><b>현장 교체</b> — 자재신청 없이 예비품으로 직접 교체 (+ 교체 기록)</span></div>
    </div>
  );

  const renderPanel = () => {
    if (tab === 'materials') {
      const pending = filteredMats.filter((m) => !isReplaced(m)).length;
      const done = filteredMats.filter((m) => m.source === 'request' && m.status === '교체완료').length;
      const field = filteredMats.filter((m) => m.source === 'field').length;
      return (
        <>
          <div className="hz-panel-head">
            <span className="hz-ph-t">자재교체</span>
            <span className="hz-ph-c">총 {filteredMats.length}건 · 교체완료 {done} · 신청중(교체 전) {pending} · 현장 교체 {field}</span>
          </div>
          {legend}
          {filteredMats.length ? (
            <ul className="rc-list">{filteredMats.map(matCard)}</ul>
          ) : (
            <div className="hz-empty">선택한 기간에 자재교체 기록이 없습니다.</div>
          )}
        </>
      );
    }
    if (tab === 'faults') {
      return (
        <>
          <div className="hz-panel-head">
            <span className="hz-ph-t">고장 이력</span>
            <span className="hz-ph-c">총 {filteredFaults.length}건 · 모두 처리완료</span>
          </div>
          {filteredFaults.length ? (
            <ul className="fl-list">{filteredFaults.map(faultCard)}</ul>
          ) : (
            <div className="hz-empty">선택한 기간에 고장 이력이 없습니다.</div>
          )}
        </>
      );
    }
    return (
      <>
        <div className="hz-panel-head">
          <span className="hz-ph-t">전체 이력</span>
          <span className="hz-ph-c">최근 순 · 총 {mergedAll.length}건 (자재교체 {filteredMats.length} · 고장 {filteredFaults.length})</span>
        </div>
        {mergedAll.length ? (
          <ul className="all-list">
            {mergedAll.map((it) => (it.type === 'mat' ? matCard(it.rec as MatRec) : faultCard(it.rec as FaultRec & { date: string; time: string })))}
          </ul>
        ) : (
          <div className="hz-empty">선택한 기간에 이력이 없습니다.</div>
        )}
      </>
    );
  };

  const rangeText = from ? `${dot(from)} ~ ${dot(TODAY)}` : `전체 기간 · ${dot(earliestDate)} ~ ${dot(TODAY)}`;

  const qrModal = (
    <div className="ov" id="qrModal" role="dialog" aria-modal="true" aria-labelledby="qrTitle">
      <div className="qr-box">
        <div className="qr-grab" aria-hidden="true" />
        <header className="qr-head">
          <h3 className="qr-title" id="qrTitle"><QrSvg w={17} h={17} />QR 스캔 · 승강기 조회</h3>
          <button type="button" className="qr-x" aria-label="QR 스캔 닫기" onClick={closeQr}><XSvg /></button>
        </header>
        <p className="qr-for">홈 › 자재교체 이력 및 고장 이력 · 공단 QR 스티커(추가 부착 0)</p>

        <div className="qr-stage" aria-hidden="true">
          <div className="qr-cam" />
          <span className="qr-stage-cap">{qrStage === 'camera' ? '카메라 스캔 중 · 승강기안전공단 QR 스티커' : qrCamState === 'starting' ? '카메라 여는 중…' : '카 내부 · 승강기안전공단 QR 스티커'}</span>
          <video ref={videoRef} className={`qr-video${qrStage === 'camera' ? ' on' : ''}`} playsInline muted autoPlay />
          <canvas ref={qrCanvasRef} className="qr-canvas" />
          {qrStage !== 'camera' && (
            <div className="qr-sticker"><QrStickerMock /></div>
          )}
          <div className="qr-frame" />
        </div>
        {qrCamNotice && (
          <div className="qr-cam-note" role="status">
            <span className="qr-cam-note-t">{qrCamNotice}</span>
            <button type="button" className="qr-cam-retry" onClick={retryCamera}>카메라 다시 켜기</button>
          </div>
        )}

        <p className={`qr-msg${qrTone ? ' ' + qrTone : ''}`} role="status">{qrMsg}</p>

        <label className="qr-mock">
          <CamSvg />{qrDecoding ? '사진 읽는 중…' : 'QR 사진 찍기 · 사진 선택'}<small>카메라가 안 열릴 때</small>
          <input type="file" accept="image/*" capture="environment" aria-label="QR 사진 촬영 또는 선택" onChange={onQrFile} />
        </label>

        <div className="qr-or">또는 번호로 조회</div>

        <label className="qr-flbl" htmlFor="qrInput">
          승강기 번호 7자리 직접 입력 <span style={{ fontWeight: 600, color: 'var(--q-ink-3)' }}>· QR 주소 붙여넣기 가능</span>
        </label>
        <div className="qr-frow">
          <input
            id="qrInput"
            ref={qrInputRef}
            className={`qr-inp${qrShake ? ' shake' : ''}`}
            type="text"
            inputMode="text"
            autoComplete="off"
            placeholder="예: 1234-567 · 1234567 · QR URL"
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); qrSubmit(); } }}
          />
          <button type="button" className="qr-go" onClick={qrSubmit}>조회</button>
        </div>
        <p className="qr-parsed" id="qrParsed" role="status" style={qrParsedInfo.err ? { color: 'var(--lf-danger)' } : undefined}>{qrParsedInfo.text}</p>

        <p className="qr-tip">카메라가 안 열리면 승강기 QR 스티커를 사진으로 찍거나, 스티커의 주소를 붙여넣어 주세요. 7자리 번호를 자동으로 뽑아 조회해요.</p>
        <button type="button" className="qr-close" onClick={closeQr}>닫기</button>
      </div>
    </div>
  );

  const recModal = (
    <div className="ov" id="recModal" role="dialog" aria-modal="true" aria-labelledby="rsTitle">
      <div className="rs-sheet">
        <div className="rs-grab" aria-hidden="true" />
        <header className="rs-head">
          <h3 className="rs-title" id="rsTitle">+ 교체 기록</h3>
          <button type="button" className="qr-x" aria-label="교체 기록 닫기" onClick={closeRec}><XSvg /></button>
        </header>
        <p className="rs-sub">
          <span>{elev ? `${elev.site_name} · ${elev.hogi} · ${elev.elevator_no_fmt}` : ''}</span>
          <span className="sep">·</span>
          <span className="bdg b-field">현장 교체기록</span>
        </p>

        <div className="rs-body">
          <div className="rs-fld">
            <label className="rs-lbl" htmlFor="rsName">품명 <span className="req">*</span></label>
            <input
              id="rsName"
              ref={recNameRef}
              className={`rs-inp${recErr ? ' err' : ''}`}
              type="text"
              autoComplete="off"
              placeholder="예: 도어스위치"
              value={recName}
              onChange={(e) => { setRecName(e.target.value); setRecErr(false); setRecSaveErr(''); }}
            />
            {recErr && <p className="rs-err" id="rsNameErr">품명을 입력하거나 아래 칩을 눌러 주세요.</p>}
            <div className="rs-chips" role="group" aria-label="자주 쓰는 부품">
              {PART_CHIPS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="rs-chip"
                  aria-pressed={recName.trim() === p}
                  data-part={p}
                  onClick={() => {
                    setRecName((cur) => (cur.trim() === p ? '' : p));
                    setRecErr(false);
                    setRecSaveErr('');
                  }}
                >{p}</button>
              ))}
            </div>
          </div>

          <div className="rs-row2">
            <div className="rs-fld">
              <span className="rs-lbl" id="rsQtyLbl">수량</span>
              <div className="rs-step" role="group" aria-labelledby="rsQtyLbl">
                <button type="button" className="rs-stepbtn" id="rsMinus" aria-label="수량 줄이기" disabled={recQty <= 1} onClick={() => setRecQty((q) => Math.max(1, q - 1))}>−</button>
                <div className="rs-stepval"><span id="rsQtyVal">{recQty}</span><small>EA</small></div>
                <button type="button" className="rs-stepbtn" id="rsPlus" aria-label="수량 늘리기" onClick={() => setRecQty((q) => Math.min(99, q + 1))}>+</button>
              </div>
            </div>
            <div className="rs-fld">
              <label className="rs-lbl" htmlFor="rsDate">교체일</label>
              <input
                id="rsDate"
                className="rs-date"
                type="date"
                value={recDate}
                max={TODAY}
                onChange={(e) => setRecDate(e.target.value)}
              />
            </div>
          </div>

          <div className="rs-fld">
            <label className="rs-lbl" htmlFor="rsMemo">메모 <span className="opt">선택</span></label>
            <textarea
              id="rsMemo"
              className="rs-ta"
              placeholder="예: 1층 도어 닫힘 불량 → 차량 예비품으로 교체"
              value={recMemo}
              onChange={(e) => setRecMemo(e.target.value)}
            />
          </div>

          <div className="rs-fld" style={{ marginBottom: 2 }}>
            <label className="rs-lbl" htmlFor="rsPhoto">사진 첨부 <span className="opt">선택 · 교체 전/후 1장</span></label>
            <label className="rs-photo-btn" htmlFor="rsPhoto">
              <CamSvg />사진 추가 (촬영 · 선택)
              <input id="rsPhoto" type="file" accept="image/*" onChange={onRecPhoto} />
            </label>
            {recPhotoName && (
              <div className="rs-photo-prev" id="rsPhotoPrev">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {recPhotoPreview && <img alt="첨부한 교체 사진 미리보기" src={recPhotoPreview} />}
                <span className="rs-photo-name">{recPhotoName}</span>
                <button type="button" className="rs-photo-x" aria-label="첨부 사진 빼기" onClick={clearRecPhoto}>✕</button>
              </div>
            )}
          </div>
        </div>

        {recSaveErr && <p className="hh-save-err" role="alert">{recSaveErr}</p>}

        <div className="rs-foot">
          <button type="button" className="rs-btn cancel" id="rsCancel" onClick={closeRec}>취소</button>
          <button type="button" className="rs-btn save" id="rsSave" disabled={recSaving} onClick={saveRecord}>
            {recSaving ? '저장 중…' : '저장 — 자재교체 내역에 추가'}
          </button>
        </div>
      </div>
    </div>
  );

  const a4Tag = (m: MatRec) => {
    if (m.source === 'field') return <span className="tag field">현장 교체</span>;
    if (m.status === '교체완료') return <span className="tag done">교체완료</span>;
    return <span className="tag pend">신청중(교체 전)</span>;
  };

  const a4Sheet = elev && viewer ? (
    <div className="a4-sheet" id="a4Sheet">
      <div className="a4-top">
        <div>
          <div className="a4-co">{viewer.company_name || '-'}</div>
          <div className="a4-co-sub">
            {[viewer.company_address, viewer.ceo_name ? `대표 ${viewer.ceo_name}` : '', `유지보수팀 ${viewer.name}`].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="a4-doc">
          <div className="a4-doc-t" id="a4DocTitle">자재교체내역</div>
          <div className="a4-doc-m">발급일 {ymdDot(TODAY)} · 기간 {pdfRangeText}</div>
        </div>
      </div>
      <dl className="a4-info">
        <dt>현장명</dt><dd>{elev.site_name}</dd><dt>호기</dt><dd>{elev.hogi}</dd>
        <dt>승강기번호</dt><dd>{elev.elevator_no_fmt}</dd>
        <dt>기종·제어반</dt><dd>{[elev.model, elev.maker].filter(Boolean).join(' · ') || '-'}</dd>
        <dt>최근 검사일</dt><dd>{elev.exam_date || '-'}{elev.last_result ? ` (${elev.last_result})` : ''}</dd>
        <dt>담당자</dt><dd>{viewer.name}</dd>
      </dl>
      <div className="a4-sec">
        <div className="a4-sec-h"><span className="a4-sec-t">1. 자재교체내역</span><span className="a4-sec-m">{pdfRangeText} · {pdfMats.length}건</span></div>
        <table className="a4-table" id="a4MatTable">
          <colgroup><col style={{ width: '23%' }} /><col style={{ width: '17%' }} /><col style={{ width: '27%' }} /><col style={{ width: '12%' }} /><col style={{ width: '21%' }} /></colgroup>
          <thead><tr><th>구분</th><th>일자</th><th>품명</th><th className="c">수량</th><th>담당자</th></tr></thead>
          <tbody>
            {pdfMats.length ? pdfMats.map((m) => (
              <tr key={`${m.source}-${m.id}`}>
                <td>{a4Tag(m)}</td>
                <td className="num">{dot(matDate(m))}</td>
                <td>{m.name}</td>
                <td className="c num">{m.qty} {m.unit}</td>
                <td>{m.by || '-'}</td>
              </tr>
            )) : (
              <tr><td colSpan={5} style={{ textAlign: 'center', padding: '1.2em 0.5em' }}>{pdfInvalid ? '기간을 확인해 주세요.' : '해당 기간에 자재교체내역이 없습니다.'}</td></tr>
            )}
          </tbody>
        </table>
        <p className="a4-note">※ 구분 — <b>교체완료</b>: 자재신청 후 교체완료 처리(실제 교체일) &nbsp;/&nbsp; <b>현장 교체</b>: 자재신청 없이 예비품으로 직접 교체(교체일) &nbsp;/&nbsp; <b>신청중(교체 전)</b>: 신청중·접수·수령 상태(신청일 · 교체일 없음)</p>
      </div>
      {pdfScope === 'all' && (
        <div className="a4-sec">
          <div className="a4-sec-h"><span className="a4-sec-t">2. 고장 이력</span><span className="a4-sec-m">{pdfRangeText} · {pdfFaults.length}건</span></div>
          <table className="a4-table" id="a4FaultTable">
            <colgroup><col style={{ width: '15%' }} /><col style={{ width: '26%' }} /><col style={{ width: '19%' }} /><col style={{ width: '23%' }} /><col style={{ width: '17%' }} /></colgroup>
            <thead><tr><th>접수일</th><th>고장 내용</th><th>원인</th><th>조치</th><th>담당자</th></tr></thead>
            <tbody>
              {pdfFaults.length ? pdfFaults.map((f) => (
                <tr key={`pf-${f.id}`}>
                  <td className="num">{dot(f.date)}</td>
                  <td>{f.content}</td>
                  <td>{f.cause || '-'}</td>
                  <td>{f.action || '-'}</td>
                  <td>{f.by || '-'}</td>
                </tr>
              )) : (
                <tr><td colSpan={5} style={{ textAlign: 'center', padding: '1.2em 0.5em' }}>{pdfInvalid ? '기간을 확인해 주세요.' : '해당 기간에 고장 이력이 없습니다.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <div className="a4-foot">
        <span>{viewer.company_name || '-'} · LiftField 발급</span>
        <span>{dot(TODAY)} · {viewer.name}</span>
        <span>1 / 1</span>
      </div>
    </div>
  ) : null;

  const pdfModal = (
    <div className="ov" id="pdfModal" role="dialog" aria-modal="true" aria-labelledby="pdfTitle">
      <div className="pdf-dialog">
        <header className="pdf-head">
          <div>
            <h3 className="pdf-title" id="pdfTitle"><PdfSvg />자재교체내역 출력(PDF)</h3>
            <p className="pdf-sub">관리소장 · 안전관리자 제출용 A4 보고서 미리보기 · 문서 제목 「자재교체내역」</p>
          </div>
          <button type="button" className="qr-x" aria-label="PDF 미리보기 닫기" onClick={closePdf}><XSvg /></button>
        </header>

        <div className="pdf-body">
          <div className="pdf-opts">
            <div>
              <p className="pdf-grp-t">포함 내용</p>
              <button type="button" className="pdf-opt" data-scope="material" aria-pressed={pdfScope === 'material'} onClick={() => setPdfScope('material')}>
                <span className="pdf-radio" aria-hidden="true" />
                <span><span className="pdf-opt-t">자재교체내역만</span><span className="pdf-opt-s" style={{ display: 'block' }}>구분 · 일자 · 품명 · 수량 · 담당자</span></span>
              </button>
              <button type="button" className="pdf-opt" data-scope="all" aria-pressed={pdfScope === 'all'} onClick={() => setPdfScope('all')}>
                <span className="pdf-radio" aria-hidden="true" />
                <span><span className="pdf-opt-t">자재 + 고장 전체</span><span className="pdf-opt-s" style={{ display: 'block' }}>위 표 + 고장 이력 표(원인 · 조치) 추가</span></span>
              </button>
            </div>
            <div>
              <p className="pdf-grp-t">기간 직접 지정</p>
              <div className="pdf-dates">
                <label className="pdf-dfield" htmlFor="pdfFrom"><span>시작일</span>
                  <input id="pdfFrom" className="pdf-date" type="date" value={pdfFrom} max={TODAY}
                    onChange={(e) => { const v = e.target.value; setPdfFrom(v); setPdfPreset(matchPreset(v, pdfTo || '')); }} />
                </label>
                <span className="pdf-tilde" aria-hidden="true">~</span>
                <label className="pdf-dfield" htmlFor="pdfTo"><span>종료일</span>
                  <input id="pdfTo" className="pdf-date" type="date" value={pdfTo} max={TODAY}
                    onChange={(e) => { const v = e.target.value; setPdfTo(v); setPdfPreset(matchPreset(pdfFrom || '', v)); }} />
                </label>
              </div>
              {pdfInvalid && <p className="pdf-date-err" id="pdfDateErr">시작일이 종료일보다 늦어요. 날짜를 바꿔 주세요.</p>}
              <p className="pdf-grp-t" style={{ marginTop: 8 }}>빠른 선택</p>
              <div className="pdf-seg pdf-presets" role="group" aria-label="기간 빠른 선택">
                <button type="button" data-preset="6m" aria-pressed={pdfPreset === '6m'} onClick={() => applyPdfPreset('6m')}>최근 6개월</button>
                <button type="button" data-preset="1y" aria-pressed={pdfPreset === '1y'} onClick={() => applyPdfPreset('1y')}>최근 1년</button>
                <button type="button" data-preset="year" aria-pressed={pdfPreset === 'year'} onClick={() => applyPdfPreset('year')}>올해 전체</button>
                <button type="button" data-preset="all" aria-pressed={pdfPreset === 'all'} onClick={() => applyPdfPreset('all')}>전체</button>
              </div>
            </div>
            <div className="pdf-sum" id="pdfSum" aria-live="polite">
              <div className="row"><span>자재교체내역</span><b id="pdfSumMat">{pdfMats.length}건</b></div>
              {pdfScope === 'all' && <div className="row"><span>고장 이력</span><b id="pdfSumFlt">{pdfFaults.length}건</b></div>}
              <div className="row"><span>기간</span><b>{pdfRangeText}</b></div>
              <div className="row"><span>발급일 · 담당</span><b>{dot(TODAY)} · {viewer?.name || '-'}</b></div>
            </div>
          </div>

          <div className="pdf-preview">
            <div className="a4-frame">{a4Sheet}</div>
          </div>
        </div>

        <div className="pdf-foot">
          <button type="button" className="rs-btn cancel" id="pdfCancel" onClick={closePdf}>닫기</button>
          <button type="button" className="rs-btn save" id="pdfSave" onClick={printPdf}>PDF 저장</button>
        </div>
      </div>
    </div>
  );

  // 조회 결과 화면
  const resultLayer = (
    <section className="hh-layer" id="hhResultView" aria-label="자재교체 이력 및 고장 이력 조회 결과">
      <header className="lfh">
        <div className="lfh-in" style={{ ['--lfh-max' as any]: '920px' }}>
          <button type="button" className="lfh-back" aria-label="홈으로" onClick={closeLayer}><BackSvg /><span className="lbl">홈</span></button>
          <div className="lfh-t">
            <div className="lfh-eb">공단 QR · 승강기 번호 조회 결과</div>
            <div className="lfh-h1row">
              <PageTitleLogo size={26} />
              <div className="lfh-h1" id="hhResultTitle">자재교체 이력 및 고장 이력</div>
            </div>
          </div>
        </div>
      </header>

      <main className="hz-main">
        {elev && (
          <section className="hz-hero" aria-label="호기 정보">
            <div className="hz-hero-top">
              <span className="hz-htag">QR 조회 · 공단 QR</span>
              {elev.exam_date && (
                <span className="hz-htag ok" id="hzInspTag">최근 검사 {elev.exam_date}{elev.last_result ? ` · ${elev.last_result}` : ''}</span>
              )}
            </div>
            <h2 className="hz-site" id="hzSite">{elev.site_name || '현장명 없음'}</h2>
            <div className="hz-hogi">
              <span id="hzHogi">{elev.hogi || elev.unit_number || '-'}</span>
              {elev.type && <><span className="dot">·</span><span id="hzType">{elev.type}</span></>}
            </div>
            <div className="hz-no-row">
              <span className="hz-no-lbl">승강기 번호</span>
              <span className="hz-no" id="hzNo">{elev.elevator_no_fmt}</span>
              <button type="button" className="hz-copy" id="hzCopyBtn" aria-label="승강기 번호 복사" onClick={copyElevatorNo}>
                <CopySvg /><span id="hzCopyLbl">{copied ? '복사됨 ✓' : '복사'}</span>
              </button>
            </div>
            <dl className="hz-facts">
              <div className="hz-fact"><dt>기종 / 제어반</dt><dd id="hzModel">{elev.model || '-'}{elev.maker && <small>{elev.maker}</small>}</dd></div>
              <div className="hz-fact"><dt>최근 검사일</dt><dd id="hzInsp">{elev.exam_date || '-'}{elev.last_result && <small>{elev.last_result}</small>}</dd></div>
              <div className="hz-fact"><dt>설치일</dt><dd id="hzInstall">{elev.install_date || '-'}{elev.status && <small>{elev.status}</small>}</dd></div>
            </dl>
          </section>
        )}

        <div className="hz-actions">
          <button type="button" className="hz-btn pri" data-act="add-rec" onClick={openRec}>+ 교체 기록</button>
          <button type="button" className="hz-btn sec" data-act="open-pdf" onClick={openPdf}><PdfSvg />자재교체내역 출력(PDF)</button>
        </div>

        <div className="hz-period" role="group" aria-label="조회 기간">
          <button type="button" className="hz-pchip" data-period="1y" aria-pressed={period === '1y'} onClick={() => setPeriod('1y')}>최근 1년</button>
          <button type="button" className="hz-pchip" data-period="6m" aria-pressed={period === '6m'} onClick={() => setPeriod('6m')}>최근 6개월</button>
          <button type="button" className="hz-pchip" data-period="all" aria-pressed={period === 'all'} onClick={() => setPeriod('all')}>전체</button>
          <span className="hz-prange" id="hzRange">{rangeText}</span>
        </div>

        <div className="hz-tabs" role="tablist" aria-label="호기 이력 탭">
          <button type="button" className="hz-tab" role="tab" id="tab-all" data-tab="all" aria-selected={tab === 'all'} aria-controls="hzPanel" onClick={() => setTab('all')}>
            전체 <span className="cnt" id="cntAll">{filteredMats.length + filteredFaults.length}</span>
          </button>
          <button type="button" className="hz-tab" role="tab" id="tab-materials" data-tab="materials" aria-selected={tab === 'materials'} aria-controls="hzPanel" onClick={() => setTab('materials')}>
            자재교체 <span className="cnt" id="cntMat">{filteredMats.length}</span>
          </button>
          <button type="button" className="hz-tab" role="tab" id="tab-faults" data-tab="faults" aria-selected={tab === 'faults'} aria-controls="hzPanel" onClick={() => setTab('faults')}>
            고장 이력 <span className="cnt" id="cntFlt">{filteredFaults.length}</span>
          </button>
        </div>

        <div className="hz-panel" id="hzPanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>{renderPanel()}</div>

        <div className="hz-actions hz-actions--bottom">
          <button type="button" className="hz-btn pri" data-act="add-rec" onClick={openRec}>+ 교체 기록</button>
          <button type="button" className="hz-btn sec" data-act="open-pdf" onClick={openPdf}><PdfSvg />자재교체내역 출력(PDF)</button>
        </div>
      </main>
    </section>
  );

  // 미등록 호기 화면
  const nat = data?.national || null;
  const unregLayer = (
    <section className="hh-layer" id="hhUnregView" aria-label="미등록 호기 안내">
      <header className="lfh">
        <div className="lfh-in" style={{ ['--lfh-max' as any]: '920px' }}>
          <button type="button" className="lfh-back" aria-label="홈으로" onClick={closeLayer}><BackSvg /><span className="lbl">홈</span></button>
          <div className="lfh-t">
            <div className="lfh-eb">공단 QR · 승강기 번호 조회 결과</div>
            <div className="lfh-h1row">
              <PageTitleLogo size={26} />
              <div className="lfh-h1">미등록 호기</div>
            </div>
          </div>
        </div>
      </header>
      <main className="hz-main" id="unregMain">
        {inspLoading && inspRows.length === 0 ? (
          <div className="un-card">
            <div className="un-loading">
              <div className="spin" aria-hidden="true" />
              <div>공단 승강기 검사이력 조회 중…</div>
              <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: 'var(--q-ink-3)' }}>
                GET /api/inspect?type=history&amp;elevator_no={nat?.elevator_no || ''}
              </div>
            </div>
          </div>
        ) : (
          <>
            <section className="un-hero" aria-label="미등록 호기 안내">
              <div className="un-hero-top">
                <span className="bdg b-fault">우리 회사 등록 호기 아님</span>
                <span className="un-src">QR 조회 · {nat?.elevator_no_fmt || ''}</span>
              </div>
              <p className="un-no">{nat?.elevator_no_fmt || ''}</p>
              <p className="un-lead">
                이 번호는 우리 회사 <b>elevators</b> 에 등록된 호기가 아니에요. 공단 검사이력(<b>/api/inspect</b>)과 전국 승강기 정보로 제원·검사일을 확인했어요. 현장에 등록하면 교체기록과 자재교체내역 PDF를 남길 수 있어요.
              </p>
            </section>

            <section className="un-card">
              <div className="un-card-h">
                <span className="un-card-t">공단 검사이력</span>
                <span className="un-src">GET /api/inspect?type=history&amp;elevator_no={nat?.elevator_no || ''}</span>
              </div>
              {inspErr && !inspRows.length ? (
                <p className="qr-tip" style={{ margin: 0 }}>{inspErr}</p>
              ) : (
                <ul className="un-hist">
                  {inspRows.map((h) => (
                    <li key={`${h.date}-${h.kind}`}>
                      <b>{h.date}</b><span>{h.kind}</span><span>{h.org}</span><span className="res">{h.result}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="un-card">
              <div className="un-card-h">
                <span className="un-card-t">전국 승강기 정보</span>
                <span className="un-src">elevator_national_cache</span>
              </div>
              {nat ? (
                <dl className="un-dl">
                  <dt>건물명</dt><dd>{nat.building || '-'}</dd>
                  <dt>주소</dt><dd>{nat.address || '-'}</dd>
                  <dt>호기</dt><dd>{nat.hogi || nat.hogi_no || '-'}</dd>
                  <dt>기종</dt><dd>{[nat.model, nat.maker].filter(Boolean).join(' · ') || '-'}</dd>
                  <dt>설치일</dt><dd>{nat.install_date || '-'}</dd>
                </dl>
              ) : (
                <p className="qr-tip" style={{ margin: 0 }}>전국 승강기 정보가 없습니다.</p>
              )}
            </section>

            <div className="hz-actions">
              <button
                type="button"
                className="hz-btn pri"
                data-act="unreg-register"
                onClick={() => toast(`현장 추가 등록은 팀별현장 > + 현장 추가에서 이 번호(${nat?.elevator_no_fmt || ''})로 조회해 등록하세요`)}
              >현장 추가로 등록</button>
              <button type="button" className="hz-btn sec" data-act="unreg-rescan" onClick={openQr}>다시 스캔</button>
            </div>
            <p className="qr-tip" style={{ marginTop: 10 }}>
              등록 전에는 이 호기의 자재교체 이력·고장 이력이 없어 <b>+ 교체 기록</b>과 <b>자재교체내역 출력(PDF)</b>은 사용할 수 없어요.
            </p>
          </>
        )}
      </main>
    </section>
  );

  const toastEl = (
    <div className={`q-toast${toastOn ? ' show' : ''}`} id="hhToast" role="status" aria-live="polite">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5" /></svg>
      <span>{toastMsg}</span>
    </div>
  );

  return (
    <>
      {entryCard}
      {mounted && createPortal(
        <>
          {layer === 'result' && resultLayer}
          {layer === 'unreg' && unregLayer}
          {qrOpen && qrModal}
          {recOpen && recModal}
          {pdfOpen && pdfModal}
          {toastEl}
        </>,
        document.body
      )}
    </>
  );
}
