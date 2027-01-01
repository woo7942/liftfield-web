"use client";

// components/ui/AdminIcon.tsx
// P1-2 관리자 화면 리뉴얼 — 모노라인 SVG 24×24 (stroke 1.9) 아이콘 + 제조사 모노라인 링
// 기준 시안: work/ui-audit/p1-2-admin-redesign/src/data.js (IC · BRANDS · TAG_TONE)
// · 이모지 대신 쓰는 공용 아이콘 (1단계 /qna · /members → 이후 /team · /admin · /admin/companies 공용)
// · 표시 전용 컴포넌트 — DB·상태·라우팅 로직 없음

import type { ReactNode } from "react";

const IC = {
  logo: <><rect x="4.5" y="3" width="15" height="18" rx="2.4" /><path d="M12 7v10M8.7 10.2L12 6.9l3.3 3.3M8.7 13.8L12 17.1l3.3-3.3" /></>,
  home: <><path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-4.3v-6H9.3v6H5a1 1 0 0 1-1-1z" /></>,
  building: <><path d="M4 21V6.5A1.5 1.5 0 0 1 5.5 5h7A1.5 1.5 0 0 1 14 6.5V21" /><path d="M14 10h4.5A1.5 1.5 0 0 1 20 11.5V21" /><path d="M7.3 8.5h3.4M7.3 12h3.4M7.3 15.5h3.4M16.5 13.5h.8M16.5 17h.8M3 21h18" /></>,
  wrench: <><path d="M14.6 6.4a4.4 4.4 0 0 0-5.9 5.9L4 17l3 3 4.7-4.7a4.4 4.4 0 0 0 5.9-5.9l-2.7 2.7-2.3-.6-.6-2.3z" /></>,
  tool: <><path d="M4.5 19.5l5.5-5.5" /><path d="M13.5 4.5l6 6-3.2 3.2-6-6z" /><path d="M9 15l-4.5 4.5" /><path d="M16.5 4.5l3 3" /></>,
  clipboard: <><rect x="5" y="4.5" width="14" height="16.5" rx="2" /><path d="M9 4.5V3h6v1.5M9 10h6M9 13.5h6M9 17h3.5" /></>,
  box: <><path d="M4 8l8-4 8 4v8l-8 4-8-4z" /><path d="M4 8l8 4 8-4M12 12v8" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.6-4.6" /></>,
  book: <><path d="M5 4h6.3A2.7 2.7 0 0 1 14 6.7V20a2 2 0 0 0-2-1.8H5z" /><path d="M19 4h-6.3A2.7 2.7 0 0 0 10 6.7V20a2 2 0 0 1 2-1.8h7z" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 15.5h6" /></>,
  files: <><path d="M8 3h7l4 4v12H8z" /><path d="M15 3v4h4" /><path d="M5 7v14h10" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14.5c2.3 0 4 1.5 4.5 4" /></>,
  userplus: <><circle cx="10" cy="8" r="3.5" /><path d="M3.5 20c.8-3.5 3.4-5.5 6.5-5.5 1.6 0 3 .5 4.1 1.4" /><path d="M19 14v6M16 17h6" /></>,
  shield: <><path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7z" /><path d="M9 12l2 2 4-4" /></>,
  card: <><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 15h4" /></>,
  chart: <><path d="M4 19.5V5M4 19.5h16M8.5 16v-4M12.5 16V8M16.5 16v-6" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M10.9 12.1L19 4M15.5 4H19v3.5" /></>,
  message: <><path d="M4 5.5h16v11H9.5L5 20.5v-4H4z" /><path d="M8 10h8M8 13h5" /></>,
  pulse: <><path d="M3 12h4l2.5-6 4 12 2-6H21" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  megaphone: <><path d="M4 10v4l4.5 1V9z" /><path d="M8.5 9l10-4v14l-10-4" /><path d="M18.5 9a3.5 3.5 0 0 1 0 6" /></>,
  logout: <><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" /><path d="M15 8l4 4-4 4M19 12H9" /></>,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" /></>,
  chev: <><path d="M9 5l7 7-7 7" /></>,
  chevd: <><path d="M5 9l7 7 7-7" /></>,
  arrowl: <><path d="M14.5 5L7.5 12l7 7" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" /></>,
  check: <><path d="M5 12.5l4.5 4.5L19 7" /></>,
  copy: <><rect x="8" y="8" width="11" height="12" rx="2" /><path d="M5 16V6a2 2 0 0 1 2-2h8" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" /></>,
  share: <><path d="M12 15V4M8 7.5L12 4l4 3.5" /><path d="M5 13v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6" /></>,
  sms: <><path d="M4 5.5h16v11H9.5L5 20.5v-4H4z" /></>,
  pencil: <><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" /><path d="M14.5 6.5l3 3" /></>,
  trash: <><path d="M4 7h16M9.5 7V4.8c0-.4.3-.8.8-.8h3.4c.5 0 .8.4.8.8V7" /><path d="M6.5 7l.9 12.2c.1.9.8 1.8 1.8 1.8h5.6c1 0 1.7-.9 1.8-1.8L17.5 7" /><path d="M10 11v6M14 11v6" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z" /></>,
  pen: <><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" /><path d="M13.8 7.2l3 3" /></>,
  alert: <><path d="M12 4l9 16H3z" /><path d="M12 10v4.5" /><circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none" /></>,
  crown: <><path d="M4 18h16M4 8l4.5 4L12 5l3.5 7L20 8l-1.5 8h-13z" /></>,
  eye: <><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="2.5" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v4.5h-4.5" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6" /></>,
  phone: <><path d="M6 3.5h4l1.5 4-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4 1.5v4a2 2 0 0 1-2 2C10.5 20 4 13.5 4 5.5a2 2 0 0 1 2-2z" /></>,
  ring: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" /></>,
  // 운영자 콘솔(A안) 전용 아이콘 — 추가만 함(기존 화면 영향 0)
  bell: <><path d="M18 8.5a6 6 0 0 0-12 0c0 6.5-2.5 8.5-2.5 8.5h17S18 15 18 8.5z" /><path d="M13.7 20.5a2 2 0 0 1-3.4 0" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></>,
  moon: <><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" /></>,
  plug: <><path d="M9 3v5M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></>,
  menu: <><path d="M4 6.5h16M4 12h16M4 17.5h16" /></>,
  // 출퇴근 관리 애드온 — 추가만 함(기존 화면 영향 0)
  arrowin: <><path d="M12 4.5v10.5M7.6 10.7L12 15.1l4.4-4.4M5 20h14" /></>,
  arrowout: <><path d="M12 15V4.5M7.6 8.8L12 4.4l4.4 4.4M5 20h14" /></>,
  swap: <><path d="M4.5 8.5h13M14.5 5.5l3 3-3 3M19.5 15.5h-13M9.5 12.5l-3 3 3 3" /></>,
  download: <><path d="M12 4.5v10M8 10.7l4 4 4-4M5 19.5h14" /></>,
  pin: <><path d="M12 20.6s6.1-5.4 6.1-10.2a6.1 6.1 0 1 0-12.2 0c0 4.8 6.1 10.2 6.1 10.2z" /><circle cx="12" cy="10.2" r="2.1" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v4.8M12 7.8v.4" /></>,
  // 현장 경비·영수증 애드온 — 추가만 함(기존 화면 영향 0)
  receipt: <><path d="M6 3.5h12v17l-2.4-1.6-2.4 1.6-2.4-1.6L8.4 20.5 6 18.9z" /><path d="M9 8.2h6M9 11.8h6M9 15.2h3.6" /></>,
  wallet: <><path d="M4 7.5a2 2 0 0 1 2-2h11v3" /><rect x="4" y="7.5" width="16" height="11.5" rx="2" /><path d="M16 13.2h1.5" /></>,
} as const satisfies Record<string, ReactNode>;

export type AdminIconName = keyof typeof IC;

/** 모노라인 24×24 · stroke 1.9 아이콘 (시안의 icon() 대응) */
export default function AdminIcon({ name, size = 18 }: { name: AdminIconName; size?: number }) {
  return (
    <svg
      className="lf-p12-ic"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {IC[name]}
    </svg>
  );
}

// ─── 제조사 (시안 BRANDS 그대로 · 원 이모지 → 브랜드 색 모노라인 링) ───
export type AdminBrand = { id: string; label: string; full: string; color: string };

export const ADMIN_BRANDS: AdminBrand[] = [
  { id: "otis", label: "OTIS", full: "OTIS (오티스)", color: "#1D4ED8" },
  { id: "hyundai", label: "현대", full: "현대엘리베이터", color: "#047857" },
  { id: "tke", label: "TKE", full: "TKE (티센크루프)", color: "#A16207" },
  { id: "mitsubishi", label: "미쓰비시", full: "미쓰비시 엘리베이터", color: "#B91C1C" },
  { id: "schindler", label: "쉰들러", full: "쉰들러", color: "#C2410C" },
  { id: "kone", label: "KONE", full: "KONE (코네)", color: "#4338CA" },
  { id: "other", label: "그 외", full: "그 외 기종", color: "#475569" },
];

export function adminBrandOf(id: string): AdminBrand {
  return ADMIN_BRANDS.find((b) => b.id === id) || ADMIN_BRANDS[ADMIN_BRANDS.length - 1];
}

/** 브랜드 색 모노라인 링 (시안 brandIcon() 대응) */
export function BrandRing({ brand, size = 16 }: { brand: string; size?: number }) {
  const b = adminBrandOf(brand);
  return (
    <svg
      className="lf-p12-ic"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={b.color}
      strokeWidth="2"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.4" fill={b.color} stroke="none" />
    </svg>
  );
}

// ─── Q&A 태그 → 배지 톤 (시안 TAG_TONE 그대로) ───
export type AdminTagTone = "danger" | "warn" | "info" | "ok" | "purple" | "neutral";

export const ADMIN_TAG_TONE: Record<string, AdminTagTone> = {
  "도어 고장": "danger",
  "센서 오류": "warn",
  "전기 계통": "warn",
  "로프/권상기": "info",
  "점검": "ok",
  "부품 교체": "purple",
  "기타": "neutral",
};
