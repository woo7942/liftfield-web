"use client";

// components/ui/UiCard.tsx
// LiftField 통일 카드 (Phase 0)
// r14 · 1px --lf-border · 선택적 좌측 5px 상태 바 · 선택적 헤더 스트립(#FAFBFC)
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { LF } from "@/lib/ui-tokens";

export type UiCardProps = {
  /** 좌측 5px 상태 바 색 (hex 또는 CSS 변수). 없으면 바 없음 */
  accent?: string;
  /** 헤더 스트립 내용 (배경 --lf-surface-2, 하단 1px 보더) */
  header?: ReactNode;
  /** 본문 패딩 (기본 0) */
  padding?: number | string;
  /** 헤더 스트립 패딩 (기본 "10px 14px") */
  headerPadding?: number | string;
  style?: CSSProperties;
  onClick?: () => void;
  children?: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "style" | "children" | "onClick">;

export default function UiCard({
  accent,
  header,
  padding,
  headerPadding,
  style,
  onClick,
  children,
  ...rest
}: UiCardProps) {
  const interactive = typeof onClick === "function";
  return (
    <div
      {...rest}
      onClick={onClick}
      style={{
        background: LF.surface,
        borderRadius: 14,
        border: `1px solid ${LF.border}`,
        overflow: "hidden",
        position: "relative",
        display: accent ? "flex" : undefined,
        alignItems: accent ? "stretch" : undefined,
        cursor: interactive ? "pointer" : undefined,
        ...style,
      }}
    >
      {accent && <span aria-hidden style={{ width: 5, flexShrink: 0, background: accent }} />}
      <div
        style={{
          flex: accent ? "1 1 0%" : undefined,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {header && (
          <div
            style={{
              padding: headerPadding ?? "10px 14px",
              background: LF.surface2,
              borderBottom: `1px solid ${LF.border}`,
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            {header}
          </div>
        )}
        <div style={{ padding: padding ?? 0, flex: 1, minWidth: 0 }}>{children}</div>
      </div>
    </div>
  );
}
