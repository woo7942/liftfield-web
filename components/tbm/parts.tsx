'use client';

// components/tbm/parts.tsx
// 안전교육 · TBM 일지 + 서명 애드온 — 팀원/관리자 공용 작은 조각 (아이콘 · 상태 배지)
//   · 아이콘은 시안 common.js 의 ICONS(20×20 · stroke 1.7) 그대로
import { statusOf, type TbmStatus } from '@/lib/tbm';

const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const PATHS: Record<string, React.ReactNode> = {
  home: <path d="M3 9.5 10 3l7 6.5V17h-4.5v-4.5h-5V17H3z" />,
  building: <path d="M4 17V5l6-2v14M10 17V7l6 2v8M6.5 7.5h1M6.5 10.5h1M6.5 13.5h1M13 11h1M13 14h1M3 17h14" />,
  calendar: <><rect x="3.5" y="5" width="13" height="11.5" rx="2" /><path d="M3.5 8.5h13M7 3.5v3M13 3.5v3" /></>,
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.3V10l2.4 1.6" /></>,
  check: <path d="M4.5 10.5 8 14l7.5-7.5" />,
  close: <path d="M5 5l10 10M15 5 5 15" />,
  chevR: <path d="M7.5 4.5 13 10l-5.5 5.5" />,
  chevL: <path d="M12.5 4.5 7 10l5.5 5.5" />,
  chevD: <path d="M4.5 7.5 10 13l5.5-5.5" />,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
  search: <><circle cx="8.8" cy="8.8" r="5.3" /><path d="M12.8 12.8 16.8 16.8" /></>,
  alert: <path d="M10 3.5 17 16H3zM10 8v3.6M10 13.6v.4" />,
  info: <><circle cx="10" cy="10" r="6.6" /><path d="M10 9v4.2M10 6.6v.3" /></>,
  shield: <><path d="M10 3 16 5v4.5c0 3.6-2.4 6.3-6 7.5-3.6-1.2-6-3.9-6-7.5V5z" /><path d="M7 10l2 2 4-4" /></>,
  pen: <path d="M12.6 4.4 15.6 7.4 7 16H4v-3zM10.8 6.2l3 3" />,
  camera: <><path d="M3.5 7.5h3l1.2-2h4.6l1.2 2h3v9H3.5z" /><circle cx="10" cy="11.8" r="2.7" /></>,
  image: <><rect x="3.5" y="4.5" width="13" height="11" rx="2" /><circle cx="7.5" cy="8.3" r="1.3" /><path d="M4 14l3.8-3.8 2.6 2.4 2.2-2 3.4 3.2" /></>,
  pdf: <path d="M6.5 3.5h5.5l3 3V16a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 5 16V5a1.5 1.5 0 0 1 1.5-1.5zM12 3.5v3h3M7.5 11.5h5M7.5 14h3" />,
  trash: <path d="M4.5 6.5h11M8 6.5V4.8h4v1.7M6 6.5l.7 9.2h6.6l.7-9.2M8.6 9v4M11.4 9v4" />,
  send: <path d="M3.5 10 16.5 4l-3 12-4.2-4.6L3.5 10zM9.3 11.4 16.5 4" />,
  lock: <><rect x="5" y="9" width="10" height="7.5" rx="1.6" /><path d="M7 9V7a3 3 0 0 1 6 0v2" /></>,
  list: <path d="M7 5.5h9M7 10h9M7 14.5h9M4 5.5h.5M4 10h.5M4 14.5h.5" />,
  clipboard: <><rect x="4.5" y="4.5" width="11" height="12.5" rx="2" /><path d="M7.5 4.5V3.2h5v1.3M7.5 9h5M7.5 12.5h3.2" /></>,
  users: <><circle cx="8" cy="7.5" r="2.6" /><path d="M3 16c.5-2.6 2.5-4 5-4s4.5 1.4 5 4M13.3 8.4a2.2 2.2 0 1 0 0-4.4M14.8 12.3c1.4.6 2.2 1.8 2.5 3.7" /></>,
  filter: <path d="M4 5.5h12M6.2 10h7.6M8.4 14.5h3.2" />,
  grid: <><rect x="3.5" y="3.5" width="5.4" height="5.4" rx="1.4" /><rect x="11.1" y="3.5" width="5.4" height="5.4" rx="1.4" /><rect x="3.5" y="11.1" width="5.4" height="5.4" rx="1.4" /><rect x="11.1" y="11.1" width="5.4" height="5.4" rx="1.4" /></>,
};

export type TbmIconName = keyof typeof PATHS;

/** 시안 icon() 대응 — <span class="ic"><svg 20×20></span> */
export function TbmIcon({ name, size = 16 }: { name: TbmIconName | string; size?: number }) {
  const inner = PATHS[name] || null;
  return (
    <span className="ic" aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 20 20" {...S}>{inner}</svg>
    </span>
  );
}

/** 상태 배지 — 서명완료(초록) · 미서명(빨강) · 사진누락(노랑) */
export function TbmStatusBadge({ status }: { status: TbmStatus | string }) {
  const s = statusOf(status);
  return (
    <span className={`badge ${s.cls}`} data-status={s.key}>
      <TbmIcon name={s.icon} size={12} />{s.label}
    </span>
  );
}
