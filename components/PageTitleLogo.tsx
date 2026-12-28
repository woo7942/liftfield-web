// components/PageTitleLogo.tsx
// LiftField 페이지 제목 앞 로고 — 보스가 직접 만든 LF 화살표 로고 이미지(public/lf-logo.png,
// 원본 public/icon-512.png 의 여백을 정리한 별도 파일). PWA 아이콘 원본은 건드리지 않는다.
// 장식용이므로 aria-hidden — 제목 텍스트는 각 페이지가 그대로 읽어 준다.
import type { CSSProperties } from "react";

export type PageTitleLogoProps = {
  /** 정사각형 마크 한 변(px). 제목 높이에 맞춰 24~28, 인증 카드 36~44 사용 (기본 26) */
  size?: number;
  className?: string;
  style?: CSSProperties;
};

export default function PageTitleLogo({ size = 26, className, style }: PageTitleLogoProps) {
  return (
    <img
      src="/lf-logo.png"
      alt=""
      width={size}
      height={size}
      className={`lf-ptl${className ? ` ${className}` : ""}`}
      data-lf-title-logo=""
      aria-hidden="true"
      draggable={false}
      style={{
        width: size,
        height: size,
        ...style,
      }}
    />
  );
}
