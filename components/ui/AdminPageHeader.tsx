"use client";

// components/ui/AdminPageHeader.tsx
// P1-2 관리자 화면 리뉴얼 — 공통 페이지 헤더 (시안 `.pg-head`)
// · sticky 56px · eyebrow 11.5/700 muted · 제목 17/800 + 슬레이트 로고 마크 26px
// · 뒤로 버튼 44px r11 (기본 라벨 "홈") · 우측 액션 슬롯
// · 기준 시안: work/ui-audit/p1-2-admin-redesign/src/after.js headerHTML()
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import AdminIcon from "./AdminIcon";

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
  /** 우측 액션 슬롯 (btnPrimary 등) */
  right?: ReactNode;
};

export default function AdminPageHeader({
  eyebrow,
  title,
  backLabel = "홈",
  backHref,
  onBack,
  right,
}: AdminPageHeaderProps) {
  const router = useRouter();
  return (
    <header className="lf-p12-ph">
      <div className="lf-p12-ph-in">
        <button
          type="button"
          className="lf-p12-ph-back"
          aria-label={`뒤로 — ${backLabel}`}
          onClick={() => {
            if (onBack) onBack();
            else if (backHref) router.push(backHref);
          }}
        >
          <AdminIcon name="arrowl" size={18} />
          <span>{backLabel}</span>
        </button>
        <div className="lf-p12-ph-mid">
          {eyebrow !== undefined && eyebrow !== null && eyebrow !== "" && (
            <div className="lf-p12-ph-eyebrow">{eyebrow}</div>
          )}
          <div className="lf-p12-ph-title">
            <span className="lf-p12-ptl" aria-hidden="true">
              <AdminIcon name="logo" size={16} />
            </span>
            <span className="lf-p12-ph-tt">{title}</span>
          </div>
        </div>
        {right && <div className="lf-p12-ph-right">{right}</div>}
      </div>
    </header>
  );
}
