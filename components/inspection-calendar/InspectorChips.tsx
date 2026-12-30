import { NV, parseInspectorNames } from './util';

// ─────────────────────────────────────────────
// 메모 속 검사원 칩 — 날짜 선택 하단 카드(MonthGrid) · 목록 보기(AgendaList) 공용
//   · 메모에서 검사원 이름을 파싱해(util.parseInspectorNames) 사람마다 깔끔한 칩으로 보여 준다.
//   · 이름이 없으면 아무것도 그리지 않는다 (칩 숨김).
//   · 색은 점검 캘린더 슬레이트 네이비 NV 토큰만 사용 → 라이트/다크 모두 자동 전환.
// ─────────────────────────────────────────────

const ICON_PERSON = (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth={2.1}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none', display: 'block' }}>
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5.2 20c.6-3.4 3.3-5.5 6.8-5.5s6.2 2.1 6.8 5.5" />
  </svg>
);

export default function InspectorChips({ memo, marginTop = 4 }: { memo?: string | null; marginTop?: number }) {
  const names = parseInspectorNames(memo);
  if (names.length === 0) return null;
  return (
    <div
      data-inspector-chips={names.join('·')}
      aria-label={`검사원 ${names.join(', ')}`}
      style={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, rowGap: 4,
        marginTop, minWidth: 0,
      }}
    >
      <span
        data-inspector-label
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none',
          fontSize: 10.5, fontWeight: 800, letterSpacing: -0.1, color: NV.muted, whiteSpace: 'nowrap',
        }}
      >
        {ICON_PERSON}검사원
      </span>
      {names.map((name) => (
        <span
          key={name}
          data-inspector-name={name}
          style={{
            display: 'inline-block', maxWidth: '100%',
            padding: '2px 8px', borderRadius: 999,
            background: NV.soft, border: `1px solid ${NV.border}`, color: NV.deep,
            fontSize: 11.5, fontWeight: 800, lineHeight: 1.45, letterSpacing: -0.1,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}
        >{name}</span>
      ))}
    </div>
  );
}
