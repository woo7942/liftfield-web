"use client";

// components/ui/Toast.tsx
// LiftField P1-1 — 공통 토스트 (네이티브 alert 교체용)
// · role="status" / aria-live="polite" 뷰포트
// · 성공·안내 3초 자동 닫힘 · 오류 4.5초 + 닫기 버튼(44px)
// · 다크·라이트 --lf-* 슬레이트 네이비 토큰 (ui-feedback.css)
// · 하단 알약 탭바 위 안전 여백: bottom: calc(92px + env(safe-area-inset-bottom)) · ≥768px 24px

import React from "react";

export type ToastTone = "success" | "error" | "info";

export type ToastItem = {
  id: number;
  tone: ToastTone;
  message: string;
  /** ms — 생략 시 TOAST_DURATION[tone] */
  duration?: number;
};

/** 지정된 기본 표시 시간(ms) */
export const TOAST_DURATION: Record<ToastTone, number> = {
  success: 3000,
  info: 3000,
  error: 4500,
};

export const TOAST_MAX_VISIBLE = 3;

function ToastIcon({ tone }: { tone: ToastTone }) {
  if (tone === "success") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
        <path d="M8 12.5l2.6 2.5L16 9.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === "error") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
        <path d="M12 7.5v5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="12" cy="16.2" r="1.25" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
      <path d="M12 11v5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="7.8" r="1.25" fill="currentColor" />
    </svg>
  );
}

export type ToastProps = {
  toast: ToastItem;
  onDismiss: (id: number) => void;
};

/** 토스트 1개 — 보통 ToastViewport 안에서 렌더된다. */
export default function Toast({ toast, onDismiss }: ToastProps) {
  const { id, tone, message } = toast;
  return (
    <div className={`lf-fb-toast lf-fb-toast--${tone}`} role="status" data-tone={tone} data-toast-id={id}>
      <span className="lf-fb-toast-ic">
        <ToastIcon tone={tone} />
      </span>
      <span className="lf-fb-toast-msg">{message}</span>
      {tone === "error" && (
        <button
          type="button"
          className="lf-fb-toast-x"
          aria-label="알림 닫기"
          onClick={() => onDismiss(id)}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
}

export type ToastViewportProps = {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
};

/** 화면 하단 고정 라이브 리전 — UiFeedbackProvider 가 렌더한다. */
export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  return (
    <div className="lf-fb-toast-viewport" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions text">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
