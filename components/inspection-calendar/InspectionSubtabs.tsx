'use client';

import { useRouter } from 'next/navigation';
import { NV } from './util';

/**
 * 점검 탭 안의 서브탭 (점검 | 일정)
 *
 * · 점검 화면(app/inspection/page.tsx)의 상단 필터 영역 위에 한 줄로 들어갑니다.
 * · 캘린더 화면(app/inspection/schedule/page.tsx)에서도 같은 탭을 씁니다.
 * · 두 화면의 보고 있던 연/월(?y=&m=)을 서로 넘겨서, 점검 ↔ 일정을 오가도 같은 달이 열립니다.
 * · 터치 타깃 44px · 슬레이트 네이비(#2B4257) 밑줄.
 */
export default function InspectionSubtabs({
  active, year, month,
}: { active: 'inspection' | 'schedule'; year?: number; month?: number }) {
  const router = useRouter();

  const qs = year && month ? `?y=${year}&m=${month}` : '';
  const items = [
    { key: 'inspection' as const, label: '점검', path: `/inspection${qs}` },
    { key: 'schedule' as const, label: '일정', path: `/inspection/schedule${qs}` },
  ];

  return (
    <div role="tablist" aria-label="점검 · 일정" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${NV.border}`, marginBottom: 14 }}>
      {items.map((it) => {
        const on = it.key === active;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => { if (!on) router.push(it.path); }}
            style={{
              position: 'relative', minWidth: 44, height: 44, padding: '0 10px', marginRight: 8, border: 'none',
              background: 'none', cursor: on ? 'default' : 'pointer',
              color: on ? NV.ink : NV.muted, fontSize: 14.5, fontWeight: on ? 800 : 600,
            }}
          >
            {it.label}
            {on && (
              <span style={{
                position: 'absolute', left: 6, right: 6, bottom: -1, height: 2.5,
                background: NV.accent, borderRadius: 2,
              }} />
            )}
          </button>
        );
      })}
    </div>
  );
}
