"use client";

// components/ui/PageHeader.tsx
// LiftField 통일 페이지 헤더 — 전 메뉴 헤더 버튼 통일 After 시안
// (work/ui-audit/header-buttons-redesign/after.css · 184/184 PASS)
// · sticky 60px 바 · 하단 1px · 좌우 16px(폰 12 / 344는 10) · 한 줄 유지
// · eyebrow 11.5/600 muted(폰≤430 숨김) + 로고 26 + 제목 17/800
// · 뒤로 버튼: 데스크톱 40px(‹ 아이콘 + 라벨) · 폰≤430 44×44 아이콘만
// · 우측 액션 슬롯: HeaderButton(.lfh-btn 44px) 등
import { useRouter } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import PageTitleLogo from "@/components/PageTitleLogo";
import { HeaderIcon } from "./HeaderButton";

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
  /** 우측 액션 슬롯 (HeaderButton 등) */
  right?: ReactNode;
  /** 내부 콘텐츠 최대 폭 (기본 920) */
  maxWidth?: number;
  /** sticky 고정 여부 (기본 true) */
  sticky?: boolean;
  /** 긴 제목 화면 — 폰(≤430)에서 로고를 숨겨 1행 유지 (/docs/schedule) */
  compact?: boolean;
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
  compact = false,
  className,
  style,
}: PageHeaderProps) {
  const router = useRouter();
  const showBack = Boolean(backHref || onBack);

  return (
    <header
      className={className ? `lfh ${className}` : "lfh"}
      style={{
        position: sticky ? "sticky" : "static",
        top: 0,
        zIndex: 20,
        ...style,
      }}
    >
      <div
        className={compact ? "lfh-in lfh-compact" : "lfh-in"}
        style={{ "--lfh-max": `${maxWidth}px` } as CSSProperties}
      >
        {showBack && (
          <button
            type="button"
            className="lfh-back"
            aria-label={backLabel || "뒤로"}
            onClick={() => {
              if (onBack) onBack();
              else if (backHref) router.push(backHref);
            }}
          >
            <HeaderIcon name="chevl" size={16} />
            <span className="lbl">{backLabel || "뒤로"}</span>
          </button>
        )}

        <div className="lfh-t">
          {eyebrow !== undefined && eyebrow !== null && eyebrow !== "" && (
            <div className="lfh-eb">{eyebrow}</div>
          )}
          <div className="lfh-h1row">
            <PageTitleLogo size={26} />
            <div className="lfh-h1">{title}</div>
          </div>
        </div>

        {right && <div className="lfh-acts">{right}</div>}
      </div>
    </header>
  );
}
