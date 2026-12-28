"use client";

// components/ui/PageHeader.tsx
// LiftField 통일 페이지 헤더 (Phase 0)
// sticky 흰색 56px 바 · 하단 1px --lf-border · 좌우 16px
// eyebrow 11.5/600 muted + 제목 17/800 · 뒤로(‹ 라벨) 34px r10 · 우측 액션 슬롯
import { useRouter } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { LF } from "@/lib/ui-tokens";
import PageTitleLogo from "@/components/PageTitleLogo";

export type PageHeaderProps = {
  /** 제목 위 작은 회색 줄 (예: 날짜 · 팀, 회사명, 결과 수) */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** 뒤로 버튼을 누르면 이동할 경로 */
  backHref?: string;
  /** 뒤로 버튼에 표시할 라벨 (기본: "뒤로") */
  backLabel?: string;
  /** 라우터 이동 대신 직접 처리할 뒤로 동작 */
  onBack?: () => void;
  /** 우측 액션 슬롯 (UiButton 등) */
  right?: ReactNode;
  /** 내부 콘텐츠 최대 폭 (기본 920) */
  maxWidth?: number;
  /** sticky 고정 여부 (기본 true) */
  sticky?: boolean;
  className?: string;
  style?: CSSProperties;
};

export default function PageHeader({
  eyebrow,
  title,
  backHref,
  backLabel,
  onBack,
  right,
  maxWidth = 920,
  sticky = true,
  className,
  style,
}: PageHeaderProps) {
  const router = useRouter();
  const showBack = Boolean(backHref || onBack);

  return (
    <header
      className={className}
      style={{
        position: sticky ? "sticky" : "static",
        top: 0,
        zIndex: 20,
        background: LF.surface,
        borderBottom: `1px solid ${LF.border}`,
        ...style,
      }}
    >
      <div
        style={{
          maxWidth,
          margin: "0 auto",
          minHeight: 56,
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          rowGap: 6,
          gap: 10,
          padding: "8px 16px",
          boxSizing: "border-box",
        }}
      >
        {showBack && (
          <button
            type="button"
            className="lf-btn"
            data-variant="secondary"
            aria-label={backLabel || "뒤로"}
            onClick={() => {
              if (onBack) onBack();
              else if (backHref) router.push(backHref);
            }}
            style={{
              height: 34,
              padding: "0 10px",
              borderRadius: 10,
              border: `1px solid ${LF.border}`,
              background: LF.surface2,
              color: LF.text,
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              flexShrink: 0,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
            }}
          >
            <span aria-hidden style={{ fontSize: 16, lineHeight: 1, marginTop: -1 }}>‹</span>
            {backLabel || "뒤로"}
          </button>
        )}

        <div style={{ minWidth: 120, flex: 1 }}>
          {eyebrow !== undefined && eyebrow !== null && eyebrow !== "" && (
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: LF.muted,
                lineHeight: 1.4,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {eyebrow}
            </div>
          )}
          <div
            className="lf-ptl-row"
            style={{ gap: 7 }}
          >
            <PageTitleLogo size={22} />
            <div
              style={{
                fontSize: 17,
                fontWeight: 800,
                color: LF.text,
                lineHeight: 1.3,
                letterSpacing: "-0.2px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                flex: 1,
              }}
            >
              {title}
            </div>
          </div>
        </div>

        {right && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, marginLeft: "auto" }}>
            {right}
          </div>
        )}
      </div>
    </header>
  );
}
