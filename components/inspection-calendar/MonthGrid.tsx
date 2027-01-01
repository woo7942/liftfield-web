import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Panel } from './ui';
import { holidayOf } from './holidays';
import { NV, WEEK_KO, addDays, daysBetween, dowOf, fmtRange, fmtTime, hasTime, planForDay, timeLabel, todayStr } from './util';
import { useBackClose } from '@/lib/useBackClose';
import InspectorChips from './InspectorChips';
import { decodeHtmlEntities } from '@/lib/html-entities';

// ─────────────────────────────────────────────
// 월간 그리드
//  · PC  : 한 주 안에서 기간 일정을 '바'로 이어서 표시 (최대 3줄, 22px / 12px 700)
//          3줄을 넘는 주는 '+N' 을 눌러 그 주 전체 일정을 팝오버로 본다
//  · 모바일: 날짜 칸에는 점만(4개 + '+N'), 날짜를 누르면 아래에 그날 일정 목록
//  · 색   : 점검 탭 슬레이트 네이비(NV) — 유형 4종(점검·검사·공사·기타)
// ─────────────────────────────────────────────

// 유형 4종 색 — 점검(블루) / 검사(퍼플) / 공사(앰버) / 기타(그레이).
// 점검과 검사가 예전엔 둘 다 네이비(#2B4257 · #1F3245)로 거의 같아 보여서 확실히 다른 색으로 분리(2026-12-28).
export const KIND: Record<string, { label: string; color: string; soft: string }> = {
  inspection: { label: '점검', color: 'var(--insp-k-insp)', soft: 'var(--insp-k-insp-soft)' },
  exam: { label: '검사', color: 'var(--insp-k-exam)', soft: 'var(--insp-k-exam-soft)' },
  work: { label: '공사', color: 'var(--insp-k-work)', soft: 'var(--insp-k-work-soft)' },
  etc: { label: '기타', color: 'var(--insp-k-etc)', soft: 'var(--insp-k-etc-soft)' },
};
export const kindStyle = (k: string) => KIND[k] || KIND.inspection;
export const KIND_ORDER = ['inspection', 'exam', 'work', 'etc'];

type Bar = { key: string; ev: any; start: string; end: string; col: number; span: number; lane: number; contL: boolean; contR: boolean };

const MAX_LANE = 3;
const LANE_H = 24;
const BAR_H = 22;

export default function MonthGrid({
  y, m, weeks, occ, picked, onPick, onOpenEvent, onQuickAdd, teamColor, elevators,
  exam = false, readOnly = false,
}: {
  y: number; m: number; weeks: string[][]; occ: any[];
  picked: string[]; onPick: (ds: string) => void;
  onOpenEvent: (ev: any) => void;
  onQuickAdd: (ds: string) => void;
  teamColor: (t: string) => string;
  elevators?: any[];
  /** 검사 일정 탭(/inspect › 검사 일정) — 막대 라벨은 검사명/호기명, 뱃지(오늘·D-n 임박·기한초과) 표시 */
  exam?: boolean;
  /** 읽기 전용 — 막대·행 클릭은 수정 시트 대신 그 날짜 선택, '+ 이 날 일정' 숨김 (검사 일정 = 동기화 데이터) */
  readOnly?: boolean;
}) {
  // 호기 id → 이름 (날짜별 호기 표시용)
  const elevName = (id: string) => {
    const e = (elevators || []).find((x: any) => x.id === id);
    return e ? `${e.dong ? decodeHtmlEntities(e.dong) + ' ' : ''}${decodeHtmlEntities(e.hogi_no) || '호기'}` : '';
  };
  // 검사 일정 — 같은 날 같은 검사명이 여러 건이면 막대에 호기명(라벨)을 대신 표시
  const examTitleCount = useMemo(() => {
    const cnt: Record<string, number> = {};
    if (!exam) return cnt;
    occ.forEach((o: any) => {
      if (o.ev?.kind === 'exam' && o.start === o.end) {
        const k = `${o.start}|${o.ev.title}`;
        cnt[k] = (cnt[k] || 0) + 1;
      }
    });
    return cnt;
  }, [occ, exam]);
  const examBadge = (start: string) => {
    if (!exam) return null;
    const diff = daysBetween(todayStr(), start);
    if (diff < 0) return <span className="lf-xbadge late">기한초과</span>;
    if (diff === 0) return <span className="lf-xbadge today">오늘</span>;
    if (diff <= 7) return <span className="lf-xbadge soon">D-{diff} 임박</span>;
    return null;
  };
  // SSR 안전: 처음엔 모바일 레이아웃으로 그리고, 마운트 후 폭을 측정
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const f = () => setWide(window.innerWidth >= 760);
    f();
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);

  const today = todayStr();
  const [selDay, setSelDay] = useState<string>(today);
  // 날짜 선택 피드백(2026-12-31): 선택 셀 강조 + 모바일에서 상세 카드로 부드럽게 스크롤 + 헤더 펄스
  const [pulseN, setPulseN] = useState(0);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const revealDetail = () => {
    // 상세 카드가 화면(뷰포트) 밖에 있으면 좁은 화면(모바일)에서만 끌어내린다 — PC 는 달력·상세가 한눈에 들어와 스크롤 불필요
    window.setTimeout(() => {
      const el = detailRef.current;
      if (!el || window.innerWidth >= 760) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight;
      if (r.top >= 8 && r.bottom <= vh - 8) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
  };
  // 읽기 전용(검사 일정)에서는 날짜 클릭이 기간 선택(picked)을 건드리지 않고 그 날짜만 고른다
  const pickDay = (ds: string) => {
    if (readOnly) setSelDay(ds); else { onPick(ds); setSelDay(ds); }
    setPulseN((n) => n + 1);
    revealDetail();
  };
  useEffect(() => { setSelDay(today); }, [y, m, today]);

  // '+N' 주간 팝오버
  const [weekPop, setWeekPop] = useState<number | null>(null);
  // 모바일 뒤로가기: 주간 팝오버만 닫기
  useBackClose(weekPop !== null, () => setWeekPop(null));
  useEffect(() => {
    if (weekPop === null) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setWeekPop(null); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prevOverflow; };
  }, [weekPop]);
  useEffect(() => { setWeekPop(null); }, [y, m]);

  // 날짜별 발생 목록
  const byDay = useMemo(() => {
    const map: Record<string, any[]> = {};
    occ.forEach((o: any) => {
      let d = o.start;
      for (let g = 0; g < 400 && d <= o.end; g++) {
        (map[d] = map[d] || []).push(o);
        d = addDays(d, 1);
      }
    });
    return map;
  }, [occ]);

  const monthKey = `${y}-${String(m).padStart(2, '0')}`;

  const weekLines = useMemo(() => weeks.map((wk) => {
    const segs: Bar[] = occ
      .filter((o: any) => o.end >= wk[0] && o.start <= wk[6])
      .map((o: any) => {
        const s = o.start < wk[0] ? wk[0] : o.start;
        const e = o.end > wk[6] ? wk[6] : o.end;
        return {
          key: o.key, ev: o.ev, start: o.start, end: o.end,
          col: wk.indexOf(s) + 1, span: wk.indexOf(e) - wk.indexOf(s) + 1,
          lane: 0, contL: o.start < wk[0], contR: o.end > wk[6],
        };
      })
      .sort((a, b) => (a.col - b.col) || (b.span - a.span) || String(a.ev.title || '').localeCompare(String(b.ev.title || ''), 'ko'));

    const lanes: Bar[][] = [];
    segs.forEach((s) => {
      for (let i = 0; ; i++) {
        lanes[i] = lanes[i] || [];
        if (!lanes[i].some((b) => s.col < b.col + b.span && b.col < s.col + s.span)) { s.lane = i; lanes[i].push(s); break; }
      }
    });
    const visibleCount = segs.filter((s) => s.lane < MAX_LANE).length;
    return {
      wk,
      segs: segs.filter((s) => s.lane < MAX_LANE),
      laneCount: Math.min(lanes.length, MAX_LANE),
      hiddenCount: segs.length - visibleCount,
      total: segs.length,
    };
  }), [weeks, occ]);

  const dayList = byDay[selDay] || [];
  const hol = holidayOf(selDay);
  // 모든 주를 같은 높이로 (주마다 높이가 달라 들쭉날쭉해 보이는 문제 방지)
  const rowLane = Math.max(0, ...weekLines.map((w) => w.laneCount));

  const popWeek = weekPop !== null ? weekLines[weekPop] : null;
  const popOcc = useMemo(() => {
    if (!popWeek) return [];
    return occ
      .filter((o: any) => o.end >= popWeek.wk[0] && o.start <= popWeek.wk[6])
      .sort((a: any, b: any) => (a.start === b.start ? a.end.localeCompare(b.end) : a.start.localeCompare(b.start)));
  }, [popWeek, occ]);

  return (
    <>
      <Panel>
        {/* 구분 범례 — 점검(블루) · 검사(퍼플) · 공사(앰버) · 기타(그레이) — 검사 일정 탭에선 한 유형만 보이므로 숨김 */}
        {!exam && <div className="insp-legend" aria-label="일정 유형 색상 범례" style={{
          display: 'flex', alignItems: 'center', gap: '4px 12px', flexWrap: 'wrap', padding: '9px 14px',
          borderBottom: `1px solid ${NV.border}`, background: NV.surface2, fontSize: 11.5, fontWeight: 700, color: NV.inkSoft,
        }}>
          <span style={{ fontWeight: 800, color: NV.faint }}>구분</span>
          {KIND_ORDER.map((k) => (
            <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
              <i className="mg-sq" style={{ background: KIND[k].color }} />{KIND[k].label}
            </span>
          ))}
        </div>}
        {/* 요일 헤더 */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))', borderBottom: `1px solid ${NV.border}` }}>
          {WEEK_KO.map((w, i) => (
            <div key={w} style={{
              padding: '9px 0', textAlign: 'center', fontSize: 12, fontWeight: 700,
              color: i === 0 ? NV.danger : i === 6 ? NV.accent : NV.inkSoft,
            }}>{w}</div>
          ))}
        </div>

        {weekLines.map(({ wk, segs, laneCount, hiddenCount }, wi) => (
          <div key={wi} style={{ position: 'relative', borderBottom: wi === weekLines.length - 1 ? 'none' : `1px solid ${NV.border}` }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))' }}>
              {wk.map((ds, di) => {
                const d = Number(ds.slice(8));
                const inMonth = ds.slice(0, 7) === monthKey;
                const h = holidayOf(ds);
                const isToday = ds === today;
                const isSel = ds === selDay;
                const isPicked = picked.includes(ds);
                const dow = dowOf(ds);
                const red = dow === 0 || h?.kind === 'public';
                const dayOcc = byDay[ds] || [];
                // 좁은 화면(점 대신 둥근 네모 마커): 한 줄에 3개까지(344px 에서도 3×10px+간격이 셀 안에 들어감), 나머지는 +N
                const dots = dayOcc.slice(0, wide ? 4 : 3);
                const extra = dayOcc.length - dots.length;

                return (
                  <div
                    key={ds}
                    data-d={ds}
                    data-selected={isSel ? 'true' : undefined}
                    data-today={isToday ? 'true' : undefined}
                    onClick={() => pickDay(ds)}
                    style={{
                      minHeight: wide ? 96 + rowLane * LANE_H : 60,
                      padding: wide ? '6px 6px 4px' : '6px 2px',
                      borderRight: di < 6 ? `1px solid ${NV.bg}` : 'none',
                      // 선택 셀: 뚜렷한 배경 + 2px 안쪽 링(오늘 표시는 날짜 배지로 구분)
                      background: isSel ? NV.selBg : isPicked ? NV.accentTint : !inMonth ? NV.offDay : (h?.kind === 'public' || dow === 0) ? NV.redDay : NV.surface,
                      boxShadow: isSel ? `inset 0 0 0 2px ${NV.selRing}` : undefined,
                      cursor: 'pointer', transition: 'background .12s, box-shadow .12s',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, justifyContent: wide ? 'flex-start' : 'center', minWidth: 0 }}>
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        minWidth: 21, height: 21, borderRadius: 999, padding: '0 4px', flexShrink: 0,
                        fontSize: 12, fontWeight: (isToday || isSel) ? 800 : 700,
                        background: isToday ? NV.accentFill : isSel ? NV.selBadgeBg : 'transparent',
                        color: isToday ? NV.onAccent : isSel ? NV.selBadgeFg : !inMonth ? NV.offDayText : red ? NV.danger : dow === 6 ? NV.accent : NV.inkSoft,
                        // 오늘 + 선택 동시: 오늘 배지(네이비/파랑 채움) 바깥에 선택 링을 둘러 둘 다 표시
                        boxShadow: isToday && isSel ? `0 0 0 2px ${NV.surface}, 0 0 0 4px ${NV.selRing}` : undefined,
                      }}>{d}</span>
                      {wide && h && (
                        <span title={h.name} style={{
                          fontSize: 10, fontWeight: h.kind === 'public' ? 700 : 500, lineHeight: 1.2,
                          color: h.kind === 'public' ? NV.danger : h.kind === 'national' ? NV.inkSoft : NV.faint,
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
                        }}>{h.name}</span>
                      )}
                    </div>

                    {!wide && (
                      <div className="mg-mks" title={dayOcc.length ? dayOcc.map((o: any) => `${kindStyle(o.ev.kind).label}: ${decodeHtmlEntities(o.ev.title)}`).join('\n') : undefined}>
                        {dots.map((o: any) => (
                          <span key={o.key} className="mg-sq" data-kind={o.ev.kind} style={{ background: kindStyle(o.ev.kind).color }} />
                        ))}
                        {extra > 0 && (
                          <span className="mg-more">+{extra}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* PC 기간 바 (22px · 12px/700) */}
            {wide && laneCount > 0 && (
              <div style={{ position: 'absolute', left: 0, right: 0, top: 30, height: laneCount * LANE_H, pointerEvents: 'none' }}>
                {segs.map((s) => {
                  const k = kindStyle(s.ev.kind);
                  const tc = teamColor(s.ev.team);
                  const tmTip = timeLabel(s.ev);
                  const tm = exam ? '' : tmTip;
                  // 1일 칸에는 시작 시각만 짧게('09:00'), 여러 날에 걸친 바에는 '09:00 ~ 12:00' 전체
                  // 검사 일정 막대는 시간 대신 검사명(같은 날 같은 이름이 여러 대면 호기명) — 시간·종류는 날짜 상세에
                  const tmShort = exam ? '' : (s.span === 1 ? (fmtTime(s.ev.start_time) || fmtTime(s.ev.end_time)) : tm);
                  let barText = s.ev.title;
                  if (exam) {
                    const dup = (examTitleCount[`${s.start}|${s.ev.title}`] || 0) > 1;
                    const plan = Array.isArray(s.ev.day_plans) && s.ev.day_plans[0] ? s.ev.day_plans[0] : null;
                    const lbl = dup
                      ? ((plan?.labels?.length ? plan.labels[0] : '') || (plan?.ids?.length ? elevName(plan.ids[0]) : '') || (s.ev.elevator_id ? elevName(s.ev.elevator_id) : ''))
                      : '';
                    barText = lbl || String(s.ev.title || '').replace(/\s*(정기|정밀|수시)?검사$/, '') || s.ev.title;
                  }
                  return (
                    <button
                      key={s.key}
                      onClick={(e) => { e.stopPropagation(); if (readOnly) pickDay(s.start); else onOpenEvent(s.ev); }}
                      title={`${decodeHtmlEntities(s.ev.title)}${tmTip ? ` ${tmTip}` : ''}${s.ev.site_name ? ` · ${decodeHtmlEntities(s.ev.site_name)}` : ''} (${fmtRange(s.start, s.end)})`}
                      style={{
                        position: 'absolute', top: s.lane * LANE_H, height: BAR_H,
                        left: `calc(${((s.col - 1) / 7) * 100}% + 3px)`,
                        width: `calc(${(s.span / 7) * 100}% - 6px)`,
                        pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 4,
                        padding: '0 6px', background: k.soft, color: k.color,
                        border: 'none', borderLeft: `3px solid ${tc}`,
                        borderRadius: s.contL ? '2px 6px 6px 2px' : s.contR ? '6px 2px 2px 6px' : 6,
                        fontSize: 12, fontWeight: 700, lineHeight: 1, cursor: 'pointer', overflow: 'hidden',
                        whiteSpace: 'nowrap', textAlign: 'left',
                      }}
                    >
                      {s.contL && <span style={{ opacity: 0.45, marginLeft: -1 }}>‹</span>}
                      {!exam && s.span === 1 && !s.contL && !s.contR && (
                        <span aria-hidden style={{ width: 6, height: 6, borderRadius: 2, background: k.color, flexShrink: 0 }} />
                      )}
                      {tmShort && !s.contL && <span style={{ opacity: 0.85, fontWeight: 700, flexShrink: 0 }}>{tmShort}</span>}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{decodeHtmlEntities(barText)}</span>
                      {s.ev.plans && s.ev.elevator_id && s.span > 1 && (
                        <span style={{ opacity: 0.75, fontWeight: 800, flexShrink: 0 }}>{s.ev.elevator_id}대</span>
                      )}
                      {s.ev.site_name && s.span > 2 && <span style={{ opacity: 0.6, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>· {decodeHtmlEntities(s.ev.site_name)}</span>}
                      {s.contR && <span style={{ opacity: 0.45, marginLeft: 'auto' }}>›</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 일정이 3줄 넘게 겹칠 때 → 누르면 그 주 전체 일정 팝오버 */}
            {wide && hiddenCount > 0 && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setWeekPop(wi); }}
                aria-label={`이 주에 숨은 일정 ${hiddenCount}건 더 보기`}
                style={{
                  position: 'absolute', right: 4, bottom: 4, minWidth: 44, height: 22, padding: '0 6px',
                  fontSize: 11, fontWeight: 800, color: NV.accent, background: NV.surface,
                  border: `1px solid ${NV.line}`, borderRadius: 6, cursor: 'pointer', lineHeight: 1,
                }}
              >
                +{hiddenCount}
              </button>
            )}
          </div>
        ))}
      </Panel>

      {/* 선택한 날짜 상세 */}
      <div ref={detailRef} className="mg-detail" data-mg-detail style={{ marginTop: 12, scrollMarginTop: 12 }}>
      <Panel>
        <div key={pulseN} className={`mg-dhead${pulseN > 0 ? ' mg-pulse' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: `1px solid ${NV.border}`, background: NV.surface2, flexWrap: 'wrap' }}>
          <b style={{ fontSize: 14.5, color: NV.ink }}>{Number(selDay.slice(5, 7))}월 {Number(selDay.slice(8, 10))}일</b>
          <span style={{ fontSize: 12, color: NV.faint }}>{WEEK_KO[dowOf(selDay)]}요일</span>
          <span className="mg-dcount" style={{
            fontSize: 11.5, fontWeight: 800, padding: '2px 8px', borderRadius: 999,
            background: NV.selBg, color: NV.accent, border: `1px solid ${NV.line}`,
          }}>{exam ? '검사' : '일정'} {dayList.length}건</span>
          {hol && (
            <span style={{
              fontSize: 11.5, fontWeight: 700, padding: '2px 7px', borderRadius: 5,
              background: hol.kind === 'public' ? NV.holidayBg : NV.chipSoft,
              color: hol.kind === 'public' ? NV.danger : NV.inkSoft,
            }}>{hol.name}</span>
          )}
          {!readOnly && (
            <button onClick={() => onQuickAdd(selDay)} style={{
              marginLeft: 'auto', minHeight: 44, padding: '0 12px', borderRadius: 10,
              border: `1px solid ${NV.border}`, background: NV.surface, color: NV.accent,
              fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
            }}>+ 이 날 일정</button>
          )}
        </div>

        {dayList.length === 0 ? (
          <div style={{ padding: '28px 16px', textAlign: 'center', color: NV.faint, fontSize: 13 }}>일정이 없어요</div>
        ) : dayList.map((o: any) => {
          const plan = planForDay(o.ev, o.start, selDay);
          const k = kindStyle(o.ev.kind);
          const planNames = plan
            ? (plan.labels?.length ? decodeHtmlEntities(plan.labels.join(', ')) : plan.elevator_ids.map(elevName).filter(Boolean).join(', '))
            : '';
          const memoStr = String(o.ev.memo || '');
          const support = (memoStr.match(/검사지원\s*([^\s/]+)/) || [])[1] || '';
          const src = memoStr.includes('승강기정보센터') ? '승강기정보센터' : memoStr.includes('승강기민원24') ? '승강기민원24' : '';
          const meta = exam
            ? [timeLabel(o.ev), o.ev.site_name, planNames, o.ev.team, support ? `검사지원 ${support}` : '', src].filter(Boolean).join(' · ')
            : [
                timeLabel(o.ev),
                o.start !== o.end ? fmtRange(o.start, o.end) : '',
                o.ev.site_name,
                planNames || (o.ev.elevator_id && !o.ev.plans ? '호기 지정' : ''),
                o.ev.team,
              ].filter(Boolean).join(' · ');
          const rowStyle: CSSProperties = {
            width: '100%', minHeight: 44, display: 'flex', alignItems: 'stretch', gap: 10, padding: '11px 16px',
            border: 'none', borderTop: `1px solid ${NV.bg}`, background: 'none', textAlign: 'left', cursor: readOnly ? 'default' : 'pointer',
          };
          const rowBody = (
            <>
              <span style={{ width: 3, borderRadius: 3, background: k.color, flexShrink: 0 }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 13.5, color: NV.ink }}>{decodeHtmlEntities(o.ev.title)}</b>
                  <span style={{ fontSize: 10.5, fontWeight: 800, padding: '1px 6px', borderRadius: 5, background: k.soft, color: k.color }}>{k.label}</span>
                  {hasTime(o.ev) && (
                    <span style={{ fontSize: 11, fontWeight: 700, color: NV.accent }}>{timeLabel(o.ev)}</span>
                  )}
                  {examBadge(o.start)}
                  {o.ev.repeat_rule && o.ev.repeat_rule !== 'none' && (
                    <span style={{ fontSize: 10.5, color: NV.faint, fontWeight: 600 }}>{o.ev.repeat_rule === 'weekly' ? '매주' : '매월'} 반복</span>
                  )}
                </div>
                {meta && (
                  <div style={{ fontSize: 11.5, color: NV.faint, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{decodeHtmlEntities(meta)}</div>
                )}
                <InspectorChips memo={o.ev.memo} marginTop={5} />
              </div>
            </>
          );
          if (readOnly) return <div key={o.key} style={rowStyle}>{rowBody}</div>;
          return (
            <button key={o.key} onClick={() => onOpenEvent(o.ev)} style={rowStyle}>
              {rowBody}
            </button>
          );
        })}
      </Panel>
      </div>

      {/* '+N' 팝오버 — 그 주 전체 일정 */}
      {popWeek && (
        <div className="lf-insp-ov" style={{ zIndex: 320 }} onClick={() => setWeekPop(null)}>
          <div className="lf-insp-sheet" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="lf-insp-head">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: NV.muted }}>{Number(popWeek.wk[0].slice(5, 7))}월 {Number(popWeek.wk[0].slice(8, 10))}일 ~ {Number(popWeek.wk[6].slice(5, 7))}월 {Number(popWeek.wk[6].slice(8, 10))}일</div>
                <b style={{ fontSize: 16, fontWeight: 800, color: NV.ink }}>이 주 일정 {popOcc.length}건</b>
              </div>
              <button type="button" className="lf-insp-x" aria-label="닫기" onClick={() => setWeekPop(null)}>✕</button>
            </div>
            <div className="lf-insp-body" style={{ gap: 0, padding: '6px 10px 12px' }}>
              {popOcc.map((o: any) => {
                const k = kindStyle(o.ev.kind);
                const tm = timeLabel(o.ev);
                const d0 = o.start < popWeek.wk[0] ? popWeek.wk[0] : o.start;
                const d1 = o.end > popWeek.wk[6] ? popWeek.wk[6] : o.end;
                return (
                  <button key={o.key} type="button" onClick={() => { setWeekPop(null); if (readOnly) pickDay(o.start); else onOpenEvent(o.ev); }} style={{
                    width: '100%', minHeight: 44, display: 'flex', alignItems: 'stretch', gap: 10, padding: '10px 8px',
                    border: 'none', borderTop: `1px solid ${NV.bg}`, background: 'none', textAlign: 'left', cursor: 'pointer',
                  }}>
                    <span style={{ width: 3, borderRadius: 3, background: k.color, flexShrink: 0 }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <b style={{ fontSize: 13.5, color: NV.ink }}>{decodeHtmlEntities(o.ev.title)}</b>
                        <span style={{ fontSize: 10.5, fontWeight: 800, padding: '1px 6px', borderRadius: 5, background: k.soft, color: k.color }}>{k.label}</span>
                        {tm && <span style={{ fontSize: 11, fontWeight: 700, color: NV.accent }}>{tm}</span>}
                        {examBadge(o.start)}
                      </div>
                      <div style={{ fontSize: 11.5, color: NV.faint, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {decodeHtmlEntities([fmtRange(d0, d1), o.ev.site_name].filter(Boolean).join(' · '))}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
