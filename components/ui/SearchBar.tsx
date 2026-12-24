"use client";

// components/ui/SearchBar.tsx
// LiftField 통일 검색바 (Phase 0)
// 48px r14 · border --lf-border-strong · 좌측 검색 아이콘 18 · 15px · 좌우 패딩 42/44
import type { CSSProperties } from "react";
import { LF } from "@/lib/ui-tokens";

export type SearchBarProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** 검색어를 지웠을 때 함께 호출 (예: 드롭다운 닫기) */
  onClear?: () => void;
  /** 바깥 래퍼 스타일 (width, flex 등) */
  style?: CSSProperties;
  /** input 자체 스타일 (그림자 등) */
  inputStyle?: CSSProperties;
  ariaLabel?: string;
};

export default function SearchBar({
  value,
  onChange,
  placeholder,
  autoFocus,
  onClear,
  style,
  inputStyle,
  ariaLabel,
}: SearchBarProps) {
  return (
    <div style={{ position: "relative", width: "100%", minWidth: 0, ...style }}>
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: 14,
          top: "50%",
          transform: "translateY(-50%)",
          color: LF.faint,
          display: "flex",
          pointerEvents: "none",
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.6-3.6" />
        </svg>
      </span>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-label={ariaLabel || placeholder}
        className="lf-search-input"
        style={{
          width: "100%",
          height: 48,
          borderRadius: 14,
          border: `1px solid ${LF.borderStrong}`,
          background: LF.surface,
          padding: "0 44px 0 42px",
          fontSize: 15,
          color: LF.text,
          outline: "none",
          boxSizing: "border-box",
          ...inputStyle,
        }}
      />
      {value && (
        <button
          type="button"
          aria-label="검색어 지우기"
          onClick={() => {
            onChange("");
            onClear?.();
          }}
          style={{
            position: "absolute",
            right: 10,
            top: "50%",
            transform: "translateY(-50%)",
            width: 28,
            height: 28,
            borderRadius: "50%",
            border: "none",
            background: LF.bg,
            color: LF.muted,
            fontSize: 13,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}
