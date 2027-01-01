'use client';

// components/attendance/parts.tsx
// 출퇴근 관리 애드온 — 팀원/관리자 화면 공용 작은 조각 (위치 한 줄 · 배지)
import { ATT_RADIUS_M, badgeCls } from '@/lib/attendance';

const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export const AttChevR = (s = 12) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" /></svg>
);
export const AttChevL = (s = 18) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
);
export const AttArrowIn = (s = 24) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 3.6v9M6.4 9.2 10 12.8l3.6-3.6M4.5 16.4h11" /></svg>
);
export const AttArrowOut = (s = 24) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 12.4v-9M6.4 6.8 10 3.2l3.6 3.6M4.5 16.4h11" /></svg>
);
export const AttCheck = (s = 24) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M4.5 10.5 8 14l7.5-7.5" /></svg>
);
export const AttSwap = (s = 22) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M4 7.5h11M12 4.5l3 3-3 3M16 12.5H5M8 9.5l-3 3 3 3" /></svg>
);
export const AttCalendar = (s = 22) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><rect x="3.5" y="5" width="13" height="11.5" rx="2" /><path d="M3.5 8.5h13M7 3.5v3M13 3.5v3" /></svg>
);
export const AttAlert = (s = 22) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 3.5 17 16H3zM10 8v3.6M10 13.6v.4" /></svg>
);
export const AttDownload = (s = 16) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 3.8v8.2M6.5 8.7 10 12.2l3.5-3.5M4.5 15.8h11" /></svg>
);
export const AttSearch = (s = 30) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><circle cx="9" cy="9" r="5" /><path d="M13 13l4 4" /></svg>
);
export const AttClock = (s = 28) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><circle cx="10" cy="10" r="6.5" /><path d="M10 6.3V10l2.4 1.6" /></svg>
);
export const AttTrash = (s = 14) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M4.5 6.5h11M8 6.5V4.8h4v1.7M6 6.5l.7 9.2h6.6l.7-9.2M8.6 9v4M11.4 9v4" /></svg>
);
export const AttChevD = (s = 14) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M4.5 7.5 10 13l5.5-5.5" /></svg>
);
export const AttUsers = (s = 16) => (
  <svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><circle cx="7.5" cy="7" r="2.6" /><path d="M3.2 16c.4-2.6 2-4 4.3-4s3.9 1.4 4.3 4M12.9 7.5a2.3 2.3 0 0 1 0 4.1M13.7 12.4c1.7.4 2.7 1.6 3 3.6" /></svg>
);

/** 배지 목록 */
export function Badges({ list }: { list: string[] }) {
  return <>{list.map((b) => <span key={b} className={`badge ${badgeCls(b)}`}>{b}</span>)}</>;
}

/**
 * 위치 한 줄 버튼 — 평소엔 주소·현장명 + 거리 텍스트만(지도 호출 0).
 * 누르면 부모가 미니 카카오지도 핀 모달을 연다.
 */
export function LocLine({
  pin, k, time, siteName, dist, direct, onOpen, ariaLabel,
}: {
  pin: 'in' | 'out'; k?: string; time?: string | null; siteName?: string | null; dist?: number | null;
  direct?: boolean | null; onOpen: () => void; ariaLabel?: string;
}) {
  const tag = direct ? (pin === 'in' ? '직출' : '직퇴') : null;
  const d = typeof dist === 'number' && Number.isFinite(dist) ? Math.round(dist) : null;
  const outside = d !== null && d > ATT_RADIUS_M;
  const place = (siteName || '').trim() || (d === null ? '현장 미매칭' : '현장');
  const aria = ariaLabel || [k, time, tag, outside ? '반경 밖' : null, place, d !== null ? `${d}m` : null].filter(Boolean).join(' ') + ' — 지도로 보기';
  return (
    <button type="button" className={`loc-line${tag === '직퇴' ? ' t-out' : ''}`} data-mg-pin={pin} aria-label={aria} onClick={onOpen}>
      {k && <span className="ll-k">{k}</span>}
      {time && (<><span className="ll-t">{time}</span><span className="ll-s">·</span></>)}
      {tag && (<><span className={`ll-tag${tag === '직퇴' ? ' t-out' : ''}`}>{tag}</span><span className="ll-s">·</span></>)}
      {outside && (<><span className="ll-tag t-warn">반경 밖</span><span className="ll-s">·</span></>)}
      <span className="ll-p">{place}</span>
      {d !== null && (<><span className="ll-s">·</span><span className="ll-d">{d}m</span></>)}
      <span className="ll-chev">{AttChevR(12)}</span>
    </button>
  );
}
