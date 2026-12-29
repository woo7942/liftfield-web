"use client";

// components/ui/ConfirmSheet.tsx
// LiftField P1-1 — 공통 확인 시트 (네이티브 confirm 교체용)
// · 모바일(≤640px): 하단 바텀시트 / PC(≥641px): 중앙 모달
// · 제목 · 본문 · 취소/확인(또는 빨간 삭제) — 모든 버튼 ≥44px
// · Escape · 배경 탭 · 헤더 X · 뒤로가기(useBackClose) 로 닫힘
// · Promise 기반: const ok = await confirm({ title, body, confirmLabel: '삭제', danger: true })
// · 다크·라이트 --lf-* 슬레이트 네이비 토큰 (ui-feedback.css)

import React, { useEffect, useId, useRef } from "react";
import { useBackClose } from "@/lib/useBackClose";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";

export type ConfirmDetail = { label: string; value: string };

export type ConfirmOptions = {
  /** 굵은 제목 한 줄 (예: '현장을 삭제할까요?') */
  title: string;
  /** 본문 — \n 줄바꿈 유지 (white-space: pre-line) */
  body?: string;
  /** 확인 버튼 라벨 — 기본: danger ? '삭제' : '확인' */
  confirmLabel?: string;
  /** 취소 버튼 라벨 — 기본 '취소' */
  cancelLabel?: string;
  /** 위험·삭제 확인 — 확인 버튼 빨강 + 아이콘 danger */
  danger?: boolean;
  /** 대상 요약(현장·호기 등) — 있으면 본문 아래 박스로 표시 */
  details?: ConfirmDetail[];
};

export type ConfirmSheetProps = ConfirmOptions & {
  /** 기본 true — 조건부 렌더(마운트 = 열림)와 함께 쓸 때 그대로 두면 된다. */
  open?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

function SheetIcon({ danger }: { danger?: boolean }) {
  if (danger) {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 7h16M9.5 7V4.8c0-.4.3-.8.8-.8h3.4c.5 0 .8.4.8.8V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M6.5 7l.9 12.2c.1.9.8 1.8 1.8 1.8h5.6c1 0 1.7-.9 1.8-1.8L17.5 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 11v6M14 11v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
      <path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="16.6" r="1.2" fill="currentColor" />
    </svg>
  );
}

export default function ConfirmSheet({
  open = true,
  title,
  body,
  confirmLabel,
  cancelLabel = "취소",
  danger = false,
  details,
  onConfirm,
  onCancel,
}: ConfirmSheetProps) {
  const titleId = useId();
  const bodyId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // 모바일 뒤로가기 → 이 시트 1개만 닫힘 (repo 공용 훅)
  useBackClose(open, onCancel);
  // 배경 문서 스크롤 잠금 (repo 공용 훅)
  useBodyScrollLock(open);

  // 첫 포커스: 위험 확인은 '취소'(오조작 방지), 일반은 '확인' · 닫힐 때 이전 포커스 복원
  useEffect(() => {
    if (!open) return;
    const prev = (typeof document !== "undefined" ? document.activeElement : null) as HTMLElement | null;
    const target = danger ? cancelRef.current : confirmRef.current;
    target?.focus({ preventScroll: true });
    return () => {
      try { prev?.focus?.({ preventScroll: true } as FocusOptions); } catch { /* noop */ }
    };
  }, [open, danger]);

  // Escape 닫기 + Tab 포커스 트랩
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key !== "Tab") return;
      const root = panelRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const list = Array.from(nodes).filter((el) => el.offsetParent !== null);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onCancel]);

  if (!open) return null;

  const cLabel = confirmLabel ?? (danger ? "삭제" : "확인");

  return (
    <div
      className="lf-fb-ov"
      data-lf-fb="confirm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className="lf-fb-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={body ? bodyId : undefined}
      >
        <div className="lf-fb-grab" aria-hidden="true" />
        <div className="lf-fb-head">
          <span className={`lf-fb-ic${danger ? " is-danger" : ""}`}>
            <SheetIcon danger={danger} />
          </span>
          <h2 id={titleId} className="lf-fb-title">{title}</h2>
          <button type="button" className="lf-fb-x" aria-label="닫기" onClick={onCancel}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {body ? (
          <p id={bodyId} className="lf-fb-body">{body}</p>
        ) : null}

        {details && details.length > 0 ? (
          <dl className="lf-fb-details">
            {details.map((d, i) => (
              <div className="lf-fb-detail" key={`${d.label}-${i}`}>
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <div className="lf-fb-actions">
          <button ref={cancelRef} type="button" className="lf-fb-btn lf-fb-btn--ghost" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`lf-fb-btn ${danger ? "lf-fb-btn--danger" : "lf-fb-btn--primary"}`}
            onClick={onConfirm}
          >
            {cLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
