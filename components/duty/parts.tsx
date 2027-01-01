'use client';

// components/duty/parts.tsx
// 근무표 · 숙직표 애드온 — 팀원/관리자 공용 작은 조각 (아이콘)
//   · 아이콘은 시안 common.js 의 ICONS(20×20 · stroke 1.7) 그대로
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const PATHS: Record<string, React.ReactNode> = {
  home: <path d="M3 9.5 10 3l7 6.5V17h-4.5v-4.5h-5V17H3z" />,
  building: <path d="M4 17V5l6-2v14M10 17V7l6 2v8M6.5 7.5h1M6.5 10.5h1M6.5 13.5h1M13 11h1M13 14h1M3 17h14" />,
  wrench: <path d="M13.6 3.4a4 4 0 0 0-4.9 4.9L3.9 13.1a1.9 1.9 0 1 0 2.7 2.7l4.8-4.8a4 4 0 0 0 4.9-4.9l-2.5 2.5-2.1-.5-.5-2.1z" />,
  clipboard: <><rect x="4.5" y="4.5" width="11" height="12.5" rx="2" /><path d="M7.5 4.5V3.2h5v1.3M7.5 9h5M7.5 12.5h3.2" /></>,
  tool: <><rect x="4" y="3.5" width="12" height="13.5" rx="2" /><path d="M6.8 8.2 8.3 9.7l2.6-2.6M6.8 12.8l1.5 1.5 2.6-2.6" /></>,
  search: <><circle cx="9" cy="9" r="5" /><path d="M13 13l4 4" /></>,
  box: <path d="M3.5 6.5 10 3l6.5 3.5v7L10 17l-6.5-3.5zM3.5 6.5 10 10l6.5-3.5M10 10v7" />,
  card: <><rect x="3.5" y="5" width="13" height="10" rx="2" /><path d="M3.5 8.5h13M6.5 12h4" /></>,
  files: <path d="M6.5 3.5h5.5l3 3V16a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 5 16V5a1.5 1.5 0 0 1 1.5-1.5zM12 3.5v3h3M7.5 10h5M7.5 13h3.5" />,
  book: <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H16v11.5H5.5A1.5 1.5 0 0 0 4 17zM4 17a1.5 1.5 0 0 1 1.5-1.5H16" />,
  users: <><circle cx="8" cy="7.5" r="2.6" /><path d="M3 16c.5-2.6 2.5-4 5-4s4.5 1.4 5 4M13.3 8.4a2.2 2.2 0 1 0 0-4.4M14.8 12.3c1.4.6 2.2 1.8 2.5 3.7" /></>,
  calendar: <><rect x="3.5" y="5" width="13" height="11.5" rx="2" /><path d="M3.5 8.5h13M7 3.5v3M13 3.5v3" /></>,
  userPlus: <><circle cx="9" cy="7.5" r="2.6" /><path d="M4 16c.5-2.6 2.5-4 5-4s4.5 1.4 5 4M15.5 6v4M13.5 8h4" /></>,
  settings: <><circle cx="10" cy="10" r="2.4" /><path d="M10 3.5v2M10 14.5v2M3.5 10h2M14.5 10h2M5.4 5.4l1.4 1.4M13.2 13.2l1.4 1.4M14.6 5.4l-1.4 1.4M6.8 13.2l-1.4 1.4" /></>,
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.3V10l2.4 1.6" /></>,
  check: <path d="M4.5 10.5 8 14l7.5-7.5" />,
  phone: <path d="M5.2 3.6h2.6l1.1 3-1.6 1.3a8.4 8.4 0 0 0 4.1 4.1l1.3-1.6 3 1.1v2.6a1.4 1.4 0 0 1-1.6 1.4C8.9 15 5 11.1 3.8 5.2a1.4 1.4 0 0 1 1.4-1.6z" />,
  send: <path d="M3.5 10 16.5 3.8 13 16.4l-3-4.6-6.5-1.8zM10 11.8l6.5-8" />,
  print: <path d="M6 7.5V3.8h8v3.7M6 14.5H4.3A1.3 1.3 0 0 1 3 13.2v-4A1.3 1.3 0 0 1 4.3 8h11.4A1.3 1.3 0 0 1 17 9.2v4a1.3 1.3 0 0 1-1.3 1.3H14M6 12h8v4.5H6z" />,
  wand: <path d="M4 16 14.5 5.5M12 4l4 4M15.5 11.5v3M14 13h3M5.5 4.5v2.4M4.3 5.7h2.4" />,
  table: <><rect x="3" y="4.5" width="14" height="11" rx="1.6" /><path d="M3 8h14M3 11.5h14M7.6 4.5v11M12.4 4.5v11" /></>,
  alert: <path d="M10 3.5 17 16H3zM10 8v3.6M10 13.6v.4" />,
  info: <><circle cx="10" cy="10" r="6.6" /><path d="M10 9v4.2M10 6.6v.3" /></>,
  swap: <path d="M4 7.5h11M12 4.5l3 3-3 3M16 12.5H5M8 9.5l-3 3 3 3" />,
  chevR: <path d="M7.5 4.5 13 10l-5.5 5.5" />,
  chevL: <path d="M12.5 4.5 7 10l5.5 5.5" />,
  chevD: <path d="M4.5 7.5 10 13l5.5-5.5" />,
  sun: <><circle cx="10" cy="10" r="3.3" /><path d="M10 2.8v1.8M10 15.4v1.8M2.8 10h1.8M15.4 10h1.8M5 5l1.3 1.3M13.7 13.7 15 15M15 5l-1.3 1.3M6.3 13.7 5 15" /></>,
  moon: <path d="M15.6 12.2A6.4 6.4 0 0 1 7.8 4.4 6.6 6.6 0 1 0 15.6 12.2z" />,
  close: <path d="M5 5l10 10M15 5 5 15" />,
  grid: <><rect x="3.5" y="3.5" width="5.4" height="5.4" rx="1.4" /><rect x="11.1" y="3.5" width="5.4" height="5.4" rx="1.4" /><rect x="3.5" y="11.1" width="5.4" height="5.4" rx="1.4" /><rect x="11.1" y="11.1" width="5.4" height="5.4" rx="1.4" /></>,
  reset: <path d="M4.5 10a5.5 5.5 0 1 0 1.7-4M4.2 3.6v3.2h3.2" />,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
  download: <path d="M10 3.8v8.2M6.5 8.7 10 12.2l3.5-3.5M4.5 15.8h11" />,
  copy: <><rect x="7" y="7" width="9" height="9.5" rx="1.6" /><path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5h-6A1.5 1.5 0 0 0 4 5v8a1.5 1.5 0 0 0 1.5 1.5H7" /></>,
  lock: <><rect x="4.5" y="9" width="11" height="8" rx="2" /><path d="M7 9V6.6a3 3 0 0 1 6 0V9" /></>,
  trash: <path d="M4.5 6.5h11M8 6.5V4.8h4v1.7M6 6.5l.7 9.2h6.6l.7-9.2M8.6 9v4M11.4 9v4" />,
};

export type DutyIconName = keyof typeof PATHS;

/** 시안 icon() 대응 — <span class="ic"><svg 20×20></span> */
export function DutyIcon({ name, size = 16 }: { name: DutyIconName | string; size?: number }) {
  const inner = PATHS[name] || null;
  return (
    <span className="ic" aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 20 20" {...S}>{inner}</svg>
    </span>
  );
}
