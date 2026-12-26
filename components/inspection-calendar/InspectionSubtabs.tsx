'use client';

import { useRouter } from 'next/navigation';

/**
 * 점검 탭 안의 서브탭 (점검 | 일정) — 세그먼트 트랙 스타일
 *
 * · 점검 화면(app/inspection/page.tsx)의 상단 필터 영역 위에 한 줄로 들어갑니다.
 * · 캘린더 화면(app/inspection/schedule/page.tsx)에서도 같은 탭을 씁니다.
 * · 두 화면의 보고 있던 연/월(?y=&m=)을 서로 넘겨서, 점검 ↔ 일정을 오가도 같은 달이 열립니다.
 * · 터치 타깃 44px · 트랙 #EEF2F6 · 활성 #2B4257 (스타일은 app/globals.css .lf-insp 스코프).
 */

const ICON_INSPECTION = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 4.5H7.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2H15" />
    <rect x="9" y="2.8" width="6" height="3.6" rx="1.2" />
    <path d="m8.8 13.2 2 2 4.2-4.2" />
  </svg>
);

const ICON_SCHEDULE = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
    <path d="M3.5 9.8h17M8 3.2v3.6M16 3.2v3.6" />
    <circle cx="8.6" cy="14" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="12.4" cy="14" r="1.05" fill="currentColor" stroke="none" />
  </svg>
);

export default function InspectionSubtabs({
  active, year, month,
}: { active: 'inspection' | 'schedule'; year?: number; month?: number }) {
  const router = useRouter();

  const qs = year && month ? `?y=${year}&m=${month}` : '';
  const items = [
    { key: 'inspection' as const, label: '점검', path: `/inspection${qs}`, icon: ICON_INSPECTION },
    { key: 'schedule' as const, label: '일정', path: `/inspection/schedule${qs}`, icon: ICON_SCHEDULE },
  ];

  return (
    <div className="lf-subtabs" role="tablist" aria-label="점검 · 일정">
      {items.map((it) => {
        const on = it.key === active;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            className={`lf-subtab${on ? ' on' : ''}`}
            onClick={() => { if (!on) router.push(it.path); }}
          >
            {it.icon}
            <span>{it.label}</span>
          </button>
        );
      })}
    </div>
  );
}
