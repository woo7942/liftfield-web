// lib/ui-tokens.ts
// LiftField 통일 UI 토큰 (Phase 0)
// app/globals.css 의 --lf-* CSS 변수와 같은 값을 JS에서 쓸 수 있게 모아 둔 파일.
// · LF   : CSS 변수 참조 (인라인 style 값에 그대로 사용)
// · LFH  : 같은 색의 hex 값 ( `${color}15` 처럼 알파를 붙일 때만 사용 )
import type { CSSProperties } from "react";

export const LF = {
  bg: "var(--lf-bg)",
  surface: "var(--lf-surface)",
  surface2: "var(--lf-surface-2)",
  border: "var(--lf-border)",
  borderStrong: "var(--lf-border-strong)",
  text: "var(--lf-text)",
  textSoft: "var(--lf-text-soft)",
  muted: "var(--lf-muted)",
  faint: "var(--lf-faint)",
  accent: "var(--lf-accent)",
  accentDeep: "var(--lf-accent-deep)",
  accentSoft: "var(--lf-accent-soft)",
  accentLine: "var(--lf-accent-line)",
  danger: "var(--lf-danger)",
  warn: "var(--lf-warn)",
  ok: "var(--lf-ok)",
  font: "var(--lf-font)",
} as const;

export const LFH = {
  bg: "#F3F5F9",
  surface: "#FFFFFF",
  surface2: "#FAFBFC",
  border: "#E2E8F0",
  borderStrong: "#CBD5E1",
  text: "#0F172A",
  textSoft: "#334155",
  muted: "#64748B",
  faint: "#94A3B8",
  accent: "#2563EB",
  accentDeep: "#1E40AF",
  accentSoft: "#EFF6FF",
  accentLine: "#93C5FD",
  tonalText: "#1D4ED8",
  danger: "#DC2626",
  dangerSoft: "#FEF2F2",
  dangerLine: "#FCA5A5",
  warn: "#D97706",
  ok: "#059669",
  purple: "#7C3AED",
} as const;

/** Phase 1 페이지 공통 레이아웃 값 */
export const LF_LAYOUT = {
  contentMax: 920,
  pagePadX: 16,
  pagePadBottom: 120, // 하단 TabBar(66px) 여유
  tabBarHeight: 66,
} as const;

/** 공용 select 기본 스타일 (className="lf-select" 와 함께 사용) */
export const lfSelectStyle: CSSProperties = {
  height: 36,
  padding: "0 10px",
  borderRadius: 10,
  border: `1px solid ${LF.border}`,
  background: LF.surface,
  color: LF.text,
  fontSize: 13,
  outline: "none",
  boxSizing: "border-box",
};

/** 상태 색상 → 알파 배경·테두리용 hex 헬퍼 */
export const alpha = (hex: string, suffix: string) => `${hex}${suffix}`;
