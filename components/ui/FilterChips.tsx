"use client";

// components/ui/FilterChips.tsx
// LiftField 통일 필터 칩 (Phase 0)
// 32px r8 · 활성 bg --lf-border + 800 · 비활성 투명 muted 600 · 카운트 faint 500
import type { CSSProperties, ReactNode } from "react";
import { LF } from "@/lib/ui-tokens";

export type FilterChipOption = {
  key: string;
  label: ReactNode;
  /** 뒤에 붙는 숫자/요약 (있으면 faint 500) */
  count?: ReactNode;
  /** 라벨 앞 상태 점 색 (선택) */
  dot?: string;
};

export type FilterChipsProps = {
  options: FilterChipOption[];
  value: string;
  onChange: (key: string) => void;
  ariaLabel?: string;
  style?: CSSProperties;
  className?: string;
};

export default function FilterChips({
  options,
  value,
  onChange,
  ariaLabel,
  style,
  className,
}: FilterChipsProps) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={className}
      style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", ...style }}
    >
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={active}
            className="lf-chip"
            data-active={active ? "true" : "false"}
            onClick={() => onChange(o.key)}
            style={{
              height: 32,
              padding: "0 12px",
              borderRadius: 8,
              border: "none",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 13,
              whiteSpace: "nowrap",
              background: active ? LF.border : "transparent",
              color: active ? LF.text : LF.muted,
              fontWeight: active ? 800 : 600,
            }}
          >
            {o.dot && (
              <span
                aria-hidden
                style={{ width: 6, height: 6, borderRadius: "50%", background: o.dot, flexShrink: 0 }}
              />
            )}
            {o.label}
            {o.count !== undefined && o.count !== null && o.count !== "" && (
              <span style={{ color: LF.faint, fontWeight: 500, fontSize: 12.5 }}>{o.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
