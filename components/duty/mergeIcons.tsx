'use client';

// components/duty/mergeIcons.tsx
// 「근무·휴가」 통합 메뉴(2027-01-02) 공용 아이콘 — 시안 work/ui-audit/duty-menu-mockup/mock.js 의 IC 그대로 (24 그리드)
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function MgCalendar({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  );
}

export function MgMoon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M19.5 14.5A7.5 7.5 0 1 1 9.5 4.5a6 6 0 0 0 10 10z" />
    </svg>
  );
}

/** 빈 화면(아직 근무표 없음) 아이콘 — 달력 + 시계 */
export function MgCalClock({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="3.5" y="5" width="13" height="14" rx="2.5" /><path d="M3.5 10h13M7.5 3v4M12.5 3v4" />
      <circle cx="17.5" cy="16.5" r="3.5" /><path d="M17.5 14.8v1.9l1.2.8" />
    </svg>
  );
}

export function MgPlus({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
