'use client';

// components/expense/parts.tsx
// 현장 경비·영수증 청구 애드온 — 팀원/관리자 공용 작은 조각 (아이콘 · 상태 배지 · 항목 칩 · 결제수단 알약)
//   · 아이콘은 시안 common.js 의 ICONS(20×20 · stroke 1.7) 그대로
import { catOf, payOf, statusOf, type ExpenseCategory, type ExpensePayMethod, type ExpenseStatus } from '@/lib/expense';

const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const PATHS: Record<string, React.ReactNode> = {
  home: <path d="M3 9.5 10 3l7 6.5V17h-4.5v-4.5h-5V17H3z" />,
  building: <path d="M4 17V5l6-2v14M10 17V7l6 2v8M6.5 7.5h1M6.5 10.5h1M6.5 13.5h1M13 11h1M13 14h1M3 17h14" />,
  calendar: <><rect x="3.5" y="5" width="13" height="11.5" rx="2" /><path d="M3.5 8.5h13M7 3.5v3M13 3.5v3" /></>,
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.3V10l2.4 1.6" /></>,
  check: <path d="M4.5 10.5 8 14l7.5-7.5" />,
  close: <path d="M5 5l10 10M15 5 5 15" />,
  download: <path d="M10 3.8v8.2M6.5 8.7 10 12.2l3.5-3.5M4.5 15.8h11" />,
  chevR: <path d="M7.5 4.5 13 10l-5.5 5.5" />,
  chevL: <path d="M12.5 4.5 7 10l5.5 5.5" />,
  chevD: <path d="M4.5 7.5 10 13l5.5-5.5" />,
  search: <><circle cx="9" cy="9" r="5" /><path d="m12.7 12.7 3.3 3.3" /></>,
  users: <><circle cx="7.5" cy="7" r="2.6" /><path d="M3.2 16c.4-2.6 2-4 4.3-4s3.9 1.4 4.3 4M12.9 7.5a2.3 2.3 0 0 1 0 4.1M13.7 12.4c1.7.4 2.7 1.6 3 3.6" /></>,
  receipt: <path d="M5 3.5h10v13l-2-1.4-1.5 1.4-1.5-1.4L8.5 16.5 7 15.1l-2 1.4zM7.5 7h5M7.5 10h5M7.5 13h3" />,
  wallet: <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h9.5v2M3.5 6.5v7A1.5 1.5 0 0 0 5 15h11V8H5a1.5 1.5 0 0 1-1.5-1.5zM12.5 11.5h1.5" />,
  card: <><rect x="3.5" y="5" width="13" height="10" rx="2" /><path d="M3.5 8.5h13M6.5 12h4" /></>,
  files: <path d="M6.5 3.5h5.5l3 3V16a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 5 16V5a1.5 1.5 0 0 1 1.5-1.5zM12 3.5v3h3M7.5 10h5M7.5 13h3.5" />,
  car: <path d="M4 11.5 5.3 7A1.5 1.5 0 0 1 6.7 6h6.6a1.5 1.5 0 0 1 1.4 1l1.3 4.5M4 11.5h12V15h-2v-1.4H6V15H4zM5.8 11.5h.01M14.2 11.5h.01" />,
  fuel: <path d="M5 16.5V4.8A1.3 1.3 0 0 1 6.3 3.5h4.4A1.3 1.3 0 0 1 12 4.8v11.7M4 16.5h9M6.5 6.5h4M12 8.5h2l1.5 2v4.2a1.3 1.3 0 0 1-2.6 0V12H12" />,
  basket: <path d="M3.5 7.5h13l-1.4 7.2a1.5 1.5 0 0 1-1.5 1.2H6.4a1.5 1.5 0 0 1-1.5-1.2zM7 7.5l2-4M13 7.5l-2-4M7.5 10.5v2.8M10 10.5v2.8M12.5 10.5v2.8" />,
  meal: <path d="M5 3.5v5.2a2 2 0 0 0 4 0V3.5M7 3.5v13M14.5 3.5c-1.4.8-2 2.2-2 4.2 0 1.6.7 2.4 2 2.6v6.2M14.5 3.5v13" />,
  dots: <><circle cx="5" cy="10" r="1.1" fill="currentColor" stroke="none" /><circle cx="10" cy="10" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="10" r="1.1" fill="currentColor" stroke="none" /></>,
  filter: <path d="M4 5.5h12M6.2 10h7.6M8.4 14.5h3.2" />,
  image: <><rect x="3.5" y="4.5" width="13" height="11" rx="2" /><circle cx="7.3" cy="8.2" r="1.3" /><path d="m4 14 3.6-3.3 2.6 2.3 2.3-2 3.5 3" /></>,
  alert: <path d="M10 3.5 17 16H3zM10 8v3.6M10 13.6v.4" />,
  info: <><circle cx="10" cy="10" r="6.6" /><path d="M10 9v4.2M10 6.6v.3" /></>,
  trash: <path d="M4.5 6.5h11M8 6.5V4.8h4v1.7M6 6.5l.7 9.2h6.6l.7-9.2M8.6 9v4M11.4 9v4" />,
};

export type ExpIconName = keyof typeof PATHS;

/** 시안 icon() 대응 — <span class="ic"><svg 20×20></span> */
export function ExpIcon({ name, size = 16 }: { name: ExpIconName | string; size?: number }) {
  const inner = PATHS[name] || null;
  return (
    <span className="ic" aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 20 20" {...S}>{inner}</svg>
    </span>
  );
}

/** 상태 배지 — 승인대기(노랑) · 승인완료(초록) · 반려(빨강) */
export function StatusBadge({ status }: { status: ExpenseStatus | string }) {
  const s = statusOf(status);
  return (
    <span className={`status-badge ${s.cls}`} data-status={s.key}>
      <span className="sdot" aria-hidden="true" />{s.label}
    </span>
  );
}

/** 항목 칩 — 아이콘 색은 cat-<key> 클래스 */
export function CatChip({ cat, short = false }: { cat: ExpenseCategory | string; short?: boolean }) {
  const c = catOf(cat);
  return (
    <span className={`cat-chip cat-${c.key}`}>
      <ExpIcon name={c.icon} size={14} />
      <span>{short ? c.short : c.label}</span>
    </span>
  );
}

/** 결제수단 알약 */
export function PayPill({ pay }: { pay: ExpensePayMethod | string }) {
  const p = payOf(pay);
  return <span className={`pay-pill pay-${p.key}`}>{p.label}</span>;
}

/** 신청자 — 아바타(이름 앞 2글자) + 이름/팀 */
export function Who({ name, team }: { name: string; team?: string | null }) {
  const nm = (name || '').trim();
  return (
    <span className="who">
      <span className="avatar av-sm" aria-hidden="true">{nm.slice(0, 2) || '—'}</span>
      <span className="who-txt">
        <b>{nm || '이름 없음'}</b>
        {team ? <span>{team}</span> : null}
      </span>
    </span>
  );
}

/** 영수증 모달의 정보 표 (m-kv 그리드) — [라벨, 값] 쌍 목록 */
export function KvGrid({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <div className="m-kv">
      {items.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <div className="m-k">{k}</div>
          <div className="m-v">{v}</div>
        </div>
      ))}
    </div>
  );
}
