'use client';

// components/tbm/SignaturePad.tsx
// ─────────────────────────────────────────────────────────────
// TBM 일지 — 참석자 손글씨 서명 패드 (실제 <canvas> · pointer 이벤트 → 마우스·터치 모두)
//   · 획은 정규화 좌표(0..1) 점 목록으로 보관 → 리사이즈·테마 전환에도 그대로 다시 그린다
//   · 잉크는 화면에서는 테마 토큰(--sig-ink) · 저장 PNG 는 흰 바탕 + 진한 잉크(#0F172A)
//     → 어느 테마에서 인쇄·PDF 해도 서명이 보인다
//   · 부모는 ref(SignaturePadHandle) 로 clear / isSigned / toBlob 을 부른다
// ─────────────────────────────────────────────────────────────
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';

export interface SignaturePadHandle {
  clear: () => void;
  isSigned: () => boolean;
  toBlob: () => Promise<Blob | null>;
}

type Pt = [number, number];

function hasInk(strokes: Pt[][]): boolean {
  for (const s of strokes) if (s.length >= 3) return true;
  return false;
}

/** 정규화 점 목록 → 부드러운 곡선 획 (다시 그리기 · 저장 PNG 공용) */
function smoothStroke(ctx: CanvasRenderingContext2D, pts: Pt[], w: number, h: number) {
  if (!pts.length) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
  if (pts.length === 1) { ctx.lineTo(pts[0][0] * w + 0.2, pts[0][1] * h + 0.2); ctx.stroke(); return; }
  if (pts.length === 2) { ctx.lineTo(pts[1][0] * w, pts[1][1] * h); ctx.stroke(); return; }
  for (let i = 1; i < pts.length - 1; i++) {
    const cx = pts[i][0] * w, cy = pts[i][1] * h;
    const mx = (pts[i][0] + pts[i + 1][0]) / 2 * w, my = (pts[i][1] + pts[i + 1][1]) / 2 * h;
    ctx.quadraticCurveTo(cx, cy, mx, my);
  }
  ctx.lineTo(pts[pts.length - 1][0] * w, pts[pts.length - 1][1] * h);
  ctx.stroke();
}

function inkColorFromTheme(): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--sig-ink').trim();
    if (v) return v;
  } catch { /* noop */ }
  // --sig-ink 는 .lf-tbm 토큰이라 documentElement(html) 가 아니라 캔버스 조상에서 읽어야 한다
  return '#0F172A';
}

const SignaturePad = forwardRef<SignaturePadHandle, {
  attId: string;
  label: string;
  disabled?: boolean;
  onSignedChange?: (attId: string, signed: boolean) => void;
}>(function SignaturePad({ attId, label, disabled = false, onSignedChange }, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Pt[][]>([]);
  const drawingRef = useRef(false);
  const lastRef = useRef<Pt | null>(null);
  const signedRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const inkOf = useCallback((cv: HTMLCanvasElement): string => {
    try {
      const root = cv.closest('.lf-tbm') as HTMLElement | null;
      const v = getComputedStyle(root || cv).getPropertyValue('--sig-ink').trim();
      if (v) return v;
    } catch { /* noop */ }
    return inkColorFromTheme();
  }, []);

  const paint = useCallback((cv: HTMLCanvasElement) => {
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.width / dpr, h = cv.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const ink = inkOf(cv);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = ink; ctx.fillStyle = ink;
    for (const pts of strokesRef.current) smoothStroke(ctx, pts, w, h);
  }, [inkOf]);

  const redraw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    paint(cv);
  }, [paint]);

  const sizeCanvas = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(r.width * dpr));
    const H = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) {
      cv.width = W; cv.height = H;
    }
    paint(cv);
  }, [paint]);

  useEffect(() => {
    sizeCanvas();
    const onResize = () => sizeCanvas();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && canvasRef.current) {
      ro = new ResizeObserver(() => sizeCanvas());
      ro.observe(canvasRef.current);
    }
    // 테마 전환 시 잉크색 다시 칠함
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => { window.setTimeout(() => redraw(), 20); });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    return () => {
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
    };
  }, [sizeCanvas, redraw]);

  useImperativeHandle(ref, () => ({
    clear: () => {
      strokesRef.current = [];
      drawingRef.current = false;
      lastRef.current = null;
      const was = signedRef.current;
      signedRef.current = false;
      redraw();
      if (was) onSignedChange?.(attId, false);
    },
    isSigned: () => signedRef.current,
    toBlob: () => new Promise<Blob | null>((resolve) => {
      const src = canvasRef.current;
      const W = 420, H = 160;
      const out = document.createElement('canvas');
      out.width = W; out.height = H;
      const ctx = out.getContext('2d');
      if (!ctx || !src) { resolve(null); return; }
      // 저장 PNG: 흰 바탕 + 진한 잉크 (인쇄·PDF 어디서나 보이게)
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#0F172A'; ctx.fillStyle = '#0F172A';
      ctx.lineWidth = 3.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const pts of strokesRef.current) smoothStroke(ctx, pts, W, H);
      try {
        out.toBlob((b) => resolve(b), 'image/png');
      } catch { resolve(null); }
    }),
  }), [attId, onSignedChange, redraw]);

  const posOf = (cv: HTMLCanvasElement, e: React.PointerEvent): Pt => {
    const r = cv.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    ];
  };

  const finalize = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastRef.current = null;
    const nowSigned = hasInk(strokesRef.current);
    if (nowSigned !== signedRef.current) {
      signedRef.current = nowSigned;
      onSignedChange?.(attId, nowSigned);
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabledRef.current) return;
    const cv = e.currentTarget;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch { /* noop */ }
    drawingRef.current = true;
    const p = posOf(cv, e);
    lastRef.current = p;
    strokesRef.current.push([p]);
    // 점 찍기
    const ctx = cv.getContext('2d');
    if (ctx) {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.width / dpr, h = cv.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = inkOf(cv);
      ctx.beginPath();
      ctx.arc(p[0] * w, p[1] * h, 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || disabledRef.current) return;
    const cv = e.currentTarget;
    e.preventDefault();
    const p = posOf(cv, e);
    const last = lastRef.current || p;
    const ctx = cv.getContext('2d');
    if (ctx) {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.width / dpr, h = cv.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = inkOf(cv);
      ctx.beginPath();
      ctx.moveTo(last[0] * w, last[1] * h);
      ctx.lineTo(p[0] * w, p[1] * h);
      ctx.stroke();
    }
    const cur = strokesRef.current[strokesRef.current.length - 1];
    if (cur) cur.push(p);
    lastRef.current = p;
  };

  return (
    <canvas
      ref={canvasRef}
      aria-label={`${label} 서명 패드`}
      data-testid={`tbm-sig-pad-${attId}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finalize}
      onPointerCancel={finalize}
    />
  );
});

export default SignaturePad;
