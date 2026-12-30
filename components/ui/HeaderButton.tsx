"use client";

// components/ui/HeaderButton.tsx
// 전 메뉴 헤더 액션 버튼 통일 — C안 · 심플 플랫 (work/ui-audit/header-buttons-abc/variants.css .lfv-c)
// · 44px · 14px/700 · 모노라인 아이콘 16px(stroke 2, 아이콘 전용 18px/44×44) · r10 · gap 6
// · Secondary 투명 텍스트+아이콘(#33475B / 다크 #C8D3E0) · Primary 플랫 박스(#12263A / 다크 #2563EB) · Danger 플랫(#B91C1C / 다크 #F87171)
// · collapse: 폰(≤430)에서 라벨을 숨기고 44×44 아이콘만 (aria-label 유지)
// · 스타일은 전부 app/globals.css 의 .lfh-* 클래스 (인라인 style 없음)
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";

export type HeaderIconName =
  | "gear"
  | "logout"
  | "filetext"
  | "plus"
  | "refresh"
  | "building"
  | "calendar"
  | "download"
  | "upload"
  | "sheet"
  | "tools"
  | "chevd"
  | "chevl"
  | "chevr"
  | "copy";

const PATHS: Record<HeaderIconName, ReactNode> = {
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z" />
    </>
  ),
  logout: (
    <>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </>
  ),
  filetext: (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h6M8 17h4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: (
    <>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </>
  ),
  building: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v12m0 0l4-4m-4 4l-4-4" />
      <path d="M4 19h16" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4m0 0l-4 4m4-4l4 4" />
      <path d="M4 19h16" />
    </>
  ),
  sheet: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M4 9h16M4 15h16M10 3v18" />
    </>
  ),
  tools: <path d="M4 7h16M4 12h16M4 17h16" />,
  chevd: <path d="M6 9.5l6 6 6-6" />,
  chevl: <path d="M14.5 5l-7 7 7 7" />,
  chevr: <path d="M9.5 5l7 7-7 7" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
};

/** 모노라인 SVG (stroke 2 · round) — 기본 16px, 헤더 아이콘 전용은 18px */
export function HeaderIcon({
  name,
  size = 16,
  className,
}: {
  name: HeaderIconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

export type HeaderButtonVariant = "primary" | "secondary" | "danger";

export type HeaderButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "style"> & {
  variant?: HeaderButtonVariant;
  /** 아이콘 이름 또는 ReactNode (직접 만든 SVG) */
  icon?: HeaderIconName | ReactNode;
  /** 라벨 없이 아이콘만 (44×44 · 아이콘 18px) — aria-label 필수 */
  iconOnly?: boolean;
  /** 폰(≤430px)에서 라벨을 숨기고 44×44 아이콘만 — aria-label 필수 */
  collapse?: boolean;
  /** 오른쪽에 펼침 화살표 (드롭다운) */
  caret?: boolean;
  style?: CSSProperties;
};

export default function HeaderButton({
  variant = "secondary",
  icon,
  iconOnly = false,
  collapse = false,
  caret = false,
  children,
  className,
  type = "button",
  style,
  ...rest
}: HeaderButtonProps) {
  const cls = ["lfh-btn", `lfh-${variant}`];
  if (iconOnly) cls.push("lfh-icon");
  if (collapse) cls.push("lfh-collapse-sm");
  if (className) cls.push(className);
  const ico =
    typeof icon === "string" ? (
      <HeaderIcon name={icon as HeaderIconName} size={iconOnly ? 18 : 16} />
    ) : (
      icon
    );
  return (
    <button type={type} className={cls.join(" ")} style={style} {...rest}>
      {ico}
      {!iconOnly && children !== undefined && children !== null && children !== "" && (
        <span className="lbl">{children}</span>
      )}
      {caret && <HeaderIcon name="chevd" size={11} className="car" />}
    </button>
  );
}
