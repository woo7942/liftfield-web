// components/PageTitleLogo.tsx
// LiftField 페이지 제목 앞 로고 마크 — 기존 사이드바(.lf-as-logot) / 랜딩(.lf-lp .logo) 의
// "LF" 그라데이션 사각 마크를 그대로 재사용하는 공용 컴포넌트 (새 디자인 없음).
// 장식용이므로 aria-hidden — 제목 텍스트는 각 페이지가 그대로 읽어 준다.
import type { CSSProperties } from "react";

export type PageTitleLogoProps = {
  /** 정사각형 마크 한 변(px). 제목 높이에 맞춰 20~30 사용 (기본 22) */
  size?: number;
  className?: string;
  style?: CSSProperties;
};

export default function PageTitleLogo({ size = 22, className, style }: PageTitleLogoProps) {
  return (
    <span
      className={`lf-ptl${className ? ` ${className}` : ""}`}
      data-lf-title-logo=""
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.39 * 10) / 10,
        borderRadius: Math.round(size * 0.3125 * 10) / 10,
        ...style,
      }}
    >
      LF
    </span>
  );
}
