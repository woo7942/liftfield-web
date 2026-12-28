"use client";

// components/ui/UiButton.tsx
// LiftField 통일 버튼 (Phase 0)
// Primary #2563EB solid r10 · Secondary outline --lf-border · Tonal #EFF6FF/#93C5FD/#1D4ED8 · Ghost · Danger #FEF2F2/#FCA5A5/#DC2626
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";
import { LF } from "@/lib/ui-tokens";

export type UiButtonVariant = "primary" | "secondary" | "tonal" | "ghost" | "danger";
export type UiButtonSize = "sm" | "md" | "lg";

export type UiButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "style"> & {
  variant?: UiButtonVariant;
  /** sm 30 · md 36(기본) · lg 44 */
  size?: UiButtonSize;
  /** 높이 직접 지정 (헤더 액션 34 등) */
  height?: number;
  /** 좌우 꽉 채우기 */
  fullWidth?: boolean;
  /** 라벨 앞 아이콘 */
  icon?: ReactNode;
  style?: CSSProperties;
  children?: ReactNode;
};

const VARIANT_STYLE: Record<UiButtonVariant, CSSProperties> = {
  primary: {
    background: "var(--lf-accent-bg, #2563EB)",
    color: "#fff",
    border: "1px solid transparent",
    boxShadow: "0 4px 12px rgba(37,99,235,0.22)",
  },
  secondary: {
    background: LF.surface,
    color: LF.text,
    border: `1px solid ${LF.border}`,
  },
  tonal: {
    background: LF.accentSoft,
    color: "var(--lf-tonal-text, #1D4ED8)",
    border: `1px solid ${LF.accentLine}`,
  },
  ghost: {
    background: "transparent",
    color: LF.muted,
    border: "1px solid transparent",
  },
  danger: {
    background: "var(--lf-danger-soft, #FEF2F2)",
    color: LF.danger,
    border: `1px solid var(--lf-danger-line, #FCA5A5)`,
  },
};

const SIZE_HEIGHT: Record<UiButtonSize, number> = { sm: 30, md: 36, lg: 44 };
const SIZE_FONT: Record<UiButtonSize, number> = { sm: 12.5, md: 13, lg: 14 };
const SIZE_PAD: Record<UiButtonSize, number> = { sm: 11, md: 12, lg: 16 };

export default function UiButton({
  variant = "primary",
  size = "md",
  height,
  fullWidth,
  icon,
  style,
  children,
  className,
  disabled,
  type = "button",
  ...rest
}: UiButtonProps) {
  const h = height ?? SIZE_HEIGHT[size];
  const iconOnly = children === undefined || children === null || children === false || children === "";
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled}
      className={className ? `lf-btn ${className}` : "lf-btn"}
      data-variant={variant}
      style={{
        height: h,
        minHeight: h,
        padding: iconOnly ? 0 : `0 ${SIZE_PAD[size]}px`,
        width: iconOnly ? h : fullWidth ? "100%" : undefined,
        borderRadius: 10,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        fontSize: SIZE_FONT[size],
        fontWeight: 700,
        lineHeight: 1,
        whiteSpace: "nowrap",
        flexShrink: 0,
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.5 : 1,
        boxSizing: "border-box",
        ...VARIANT_STYLE[variant],
        ...style,
      }}
    >
      {icon && (
        <span aria-hidden style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}>
          {icon}
        </span>
      )}
      {children}
    </button>
  );
}
