"use client";

// components/ui/PromptSheet.tsx
// LiftField P1-1 — 공통 입력/복사 시트 (네이티브 prompt 교체용)
// · 네이티브 prompt 는 2곳(app/team/page.tsx:445, :469) — 클립보드 실패 시
//   '아래 링크를 복사하세요' 폴백. 같은 폴백 alert(:433)도 이 시트로 흡수.
// · 읽기 전용 복사 모드(readOnly)에서는 값 전체를 선택해 두고 [복사] 로 안내.
// · Escape · 배경 탭 · 헤더 X · 뒤로가기(useBackClose) 로 닫힘 · 버튼 ≥44px
// · Promise 기반: const v = await promptSheet({ title, defaultValue, readOnly: true })

import React, { useEffect, useId, useRef, useState } from "react";
import { useBackClose } from "@/lib/useBackClose";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";

export type PromptOptions = {
  title: string;
  /** 제목 아래 보조 설명 */
  body?: string;
  /** 입력칸 라벨 (기본 '값') */
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  /** 읽기 전용 — 복사용 링크/코드 표시 */
  readOnly?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 열릴 때 입력값 전체 선택 (기본: readOnly 이면 true) */
  selectOnOpen?: boolean;
};

export type PromptSheetProps = PromptOptions & {
  open?: boolean;
  onCancel: () => void;
  onConfirm: (value: string) => void;
};

export default function PromptSheet({
  open = true,
  title,
  body,
  label = "값",
  defaultValue = "",
  placeholder,
  readOnly = false,
  confirmLabel,
  cancelLabel = "취소",
  selectOnOpen,
  onCancel,
  onConfirm,
}: PromptSheetProps) {
  const titleId = useId();
  const bodyId = useId();
  const inputId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(defaultValue);

  // 열릴 때마다 기본값으로 초기화
  useEffect(() => {
    if (open) setValue(defaultValue);
  }, [open, defaultValue]);

  useBackClose(open, onCancel);
  useBodyScrollLock(open);

  // 첫 포커스: 입력칸 (복사 모드면 전체 선택)
  useEffect(() => {
    if (!open) return;
    const prev = (typeof document !== "undefined" ? document.activeElement : null) as HTMLElement | null;
    const el = inputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      if (selectOnOpen ?? readOnly) {
        el.select();
      }
    }
    return () => {
      try { prev?.focus?.({ preventScroll: true } as FocusOptions); } catch { /* noop */ }
    };
  }, [open, readOnly, selectOnOpen]);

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
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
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

  const cLabel = confirmLabel ?? (readOnly ? "복사" : "확인");

  return (
    <div
      className="lf-fb-ov"
      data-lf-fb="prompt"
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
          <span className="lf-fb-ic">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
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

        <form
          className="lf-fb-field"
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm(value);
          }}
        >
          <label className="lf-fb-label" htmlFor={inputId}>{label}</label>
          <input
            ref={inputRef}
            id={inputId}
            className="lf-fb-input"
            type="text"
            value={value}
            readOnly={readOnly}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="lf-fb-actions">
            <button ref={cancelRef} type="button" className="lf-fb-btn lf-fb-btn--ghost" onClick={onCancel}>
              {cancelLabel}
            </button>
            <button type="submit" className="lf-fb-btn lf-fb-btn--primary">
              {cLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
