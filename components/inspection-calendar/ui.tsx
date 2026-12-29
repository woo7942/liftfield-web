import { useCallback, useEffect, useRef, useState } from 'react';
import { NV } from './util';
import { useBackClose } from '@/lib/useBackClose';

// ─────────────────────────────────────────────
// 캘린더 공용 UI 조각 (점검 탭 슬레이트 네이비 #2B4257)
// ─────────────────────────────────────────────

export const card: React.CSSProperties = {
  background: NV.surface,
  border: `1px solid ${NV.border}`,
  borderRadius: 14,
  overflow: 'hidden',
};

export function Panel({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <div style={{ ...card, ...style }}>{children}</div>;
}

/** 세그먼트 탭 — [['key','라벨'], ...] · 터치 타깃 44px */
export function Tabs<T extends string>({ items, value, onChange }: {
  items: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div role="tablist" style={{ display: 'flex', background: NV.border, borderRadius: 12, padding: 3, gap: 2 }}>
      {items.map(([k, label]) => {
        const on = k === value;
        return (
          <button key={k} type="button" role="tab" aria-selected={on} onClick={() => onChange(k as T)} style={{
            minWidth: 44, height: 44, padding: '0 14px', borderRadius: 10, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
            background: on ? NV.surface : 'transparent', color: on ? NV.ink : NV.tabInactive,
            fontWeight: on ? 800 : 700, fontSize: 13.5, boxShadow: on ? '0 1px 3px rgba(15,23,42,.1)' : 'none',
          }}>{label}</button>
        );
      })}
    </div>
  );
}

/** 하단에서 올라오는 시트 (모바일) / 가운데 모달 (PC) — Esc·배경 닫기·body 스크롤 잠금 */
export function Modal({ children, onClose, width = 460, title }: {
  children: React.ReactNode; onClose: () => void; width?: number; title?: string;
}) {
  // 모바일 뒤로가기: 이 시트/모달만 닫기 (조건부 렌더되는 동안 항상 열림)
  useBackClose(true, onClose);
  // SSR 에서 window 접근 금지 → 처음엔 false, 마운트 후 측정
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const f = () => setWide(window.innerWidth >= 720);
    f();
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  return (
    <div
      className="lf-insp-ov"
      onClick={onClose}
      style={{
        zIndex: 300,
        alignItems: wide ? 'center' : 'flex-end',
        padding: wide ? 24 : 0,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: wide ? width : '100%', maxHeight: wide ? '86vh' : '92vh',
          background: NV.surface, borderRadius: wide ? 16 : '18px 18px 0 0', overflow: 'hidden',
          display: 'flex', flexDirection: 'column', boxShadow: '0 24px 64px -16px rgba(16,19,25,.32)',
        }}
      >
        {title && (
          <div style={{ display: 'flex', alignItems: 'center', padding: '10px 8px 10px 18px', borderBottom: `1px solid ${NV.border}`, flexShrink: 0 }}>
            <b style={{ fontSize: 16.5, fontWeight: 800, color: NV.ink }}>{title}</b>
            <button onClick={onClose} aria-label="닫기" className="lf-insp-x" style={{ marginLeft: 'auto', border: 'none', background: 'none', color: NV.muted, fontSize: 18, cursor: 'pointer' }}>✕</button>
          </div>
        )}
        <div style={{ overflowY: 'auto', WebkitOverflowScrolling: 'touch', flex: 1 }}>{children}</div>
      </div>
    </div>
  );
}

/** 토스트 — 저장/삭제 결과 알림 */
export function useToast() {
  const [msg, setMsg] = useState('');
  const timer = useRef<any>(null);
  const toast = useCallback((t: string, ms = 2200) => {
    setMsg(t);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(''), ms);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const node = msg ? (
    <div style={{
      position: 'fixed', left: '50%', bottom: 92, transform: 'translateX(-50%)', zIndex: 400,
      background: NV.accentFill, color: NV.onAccent, fontSize: 13, fontWeight: 600, padding: '10px 16px',
      borderRadius: 10, boxShadow: '0 10px 28px -8px rgba(0,0,0,.4)',
      maxWidth: 'min(520px, 88vw)', lineHeight: 1.5, whiteSpace: 'normal',
    }}>{msg}</div>
  ) : null;

  return { toast, node };
}

/** 입력 필드 공통 스타일 — 터치 타깃 44px */
export const field: React.CSSProperties = {
  width: '100%', height: 44, borderRadius: 10, border: `1px solid ${NV.border}`,
  padding: '0 12px', fontSize: 14, color: NV.ink, background: NV.surface,
  outline: 'none', boxSizing: 'border-box',
};

export const fieldLabel: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 700, color: NV.inkSoft, marginBottom: 6,
};
