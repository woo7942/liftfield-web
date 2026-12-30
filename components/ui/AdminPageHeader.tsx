"use client";

// components/ui/AdminPageHeader.tsx
// 관리자 화면 공통 페이지 헤더 — 전 메뉴 헤더 버튼 통일 After 시안
// (work/ui-audit/header-buttons-redesign/after.css · 184/184 PASS)
// · PageHeader 와 같은 .lfh 구조: sticky 60px · eyebrow 11.5/600 · 제목 17/800 + 로고 26
// · 뒤로 버튼 40px(폰≤430 44×44 아이콘만) · 우측 액션 슬롯(HeaderButton .lfh-btn 44px)
import { useRouter } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import AdminIcon from "./AdminIcon";
import { HeaderIcon } from "./HeaderButton";

export type AdminPageHeaderProps = {
  /** 제목 위 작은 회색 줄 (예: "기술 Q&A · Pro 이상") */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** 뒤로 버튼 라벨 (기본 "홈") */
  backLabel?: string;
  /** 뒤로 버튼 → 경로 이동 */
  backHref?: string;
  /** 라우터 이동 대신 직접 처리 (예: Q&A 상세 → 목록) */
  onBack?: () => void;
  /** 우측 액션 슬롯 (HeaderButton 등) */
  right?: ReactNode;
  /** 내부 콘텐츠 최대 폭 (기본 1200) */
  maxWidth?: number;
};

export default function AdminPageHeader({
  eyebrow,
  title,
  backLabel = "홈",
  backHref,
  onBack,
  right,
  maxWidth = 1200,
}: AdminPageHeaderProps) {
  const router = useRouter();
  return (
    <header className="lfh">
      <div className="lfh-in" style={{ "--lfh-max": `${maxWidth}px` } as CSSProperties}>
        <button
          type="button"
          className="lfh-back"
          aria-label={`뒤로 — ${backLabel}`}
          onClick={() => {
            if (onBack) onBack();
            else if (backHref) router.push(backHref);
          }}
        >
          <HeaderIcon name="chevl" size={16} />
          <span className="lbl">{backLabel}</span>
        </button>
        <div className="lfh-t">
          {eyebrow !== undefined && eyebrow !== null && eyebrow !== "" && (
            <div className="lfh-eb">{eyebrow}</div>
          )}
          <div className="lfh-h1row">
            <span className="lfh-logo" aria-hidden="true">
              <AdminIcon name="logo" size={16} />
            </span>
            <div className="lfh-h1">{title}</div>
          </div>
        </div>
        {right && <div className="lfh-acts">{right}</div>}
      </div>
    </header>
  );
}
