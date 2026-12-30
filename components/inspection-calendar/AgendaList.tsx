import { useMemo } from 'react';
import { Panel } from './ui';
import { kindStyle } from './MonthGrid';
import { NV, WEEK_KO, dowOf, fmtDate, fmtRange, hasTime, planForDay, timeLabel, todayStr } from './util';
import InspectorChips from './InspectorChips';

// ─────────────────────────────────────────────
// 목록 보기 — 날짜별로 묶어서 한 달 일정을 위에서 아래로
//  · 이번 달 말일(mEnd) 이후 일정은 '다음 달' 구분선으로 나눈다
// ─────────────────────────────────────────────

export default function AgendaList({
  occ, onOpenEvent, teamColor, elevators, mEnd, nextLabel,
}: {
  occ: any[]; onOpenEvent: (ev: any) => void; teamColor: (t: string) => string; elevators?: any[];
  mEnd: string; nextLabel?: string;
}) {
  const elevName = (id: string) => {
    const e = (elevators || []).find((x: any) => x.id === id);
    return e ? `${e.dong ? e.dong + ' ' : ''}${e.hogi_no || '호기'}` : '';
  };
  const today = todayStr();

  const groups = useMemo(() => {
    const byStart: Record<string, any[]> = {};
    occ.forEach((o) => { (byStart[o.start] = byStart[o.start] || []).push(o); });
    return Object.entries(byStart).sort(([a], [b]) => a.localeCompare(b));
  }, [occ]);

  if (groups.length === 0) {
    return (
      <Panel>
        <div style={{ padding: '52px 16px', textAlign: 'center', color: NV.faint, fontSize: 13 }}>
          이 기간에 등록된 일정이 없어요.<br />
          <span style={{ fontSize: 12 }}>오른쪽 위 <b>+ 일정</b>으로 추가할 수 있어요.</span>
        </div>
      </Panel>
    );
  }

  const hasNextMonth = groups.some(([d]) => d > mEnd);

  return (
    <Panel>
      {groups.map(([date, list], gi) => {
        const past = date < today;
        const startsNextMonth = date > mEnd && (gi === 0 || groups[gi - 1][0] <= mEnd);
        return (
          <div key={date} style={{ borderTop: gi && !startsNextMonth ? `1px solid ${NV.border}` : 'none', opacity: past ? 0.55 : 1 }}>
            {startsNextMonth && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', background: NV.bg }}>
                <span style={{ flex: 1, height: 1, background: NV.line }} />
                <b style={{ fontSize: 12.5, fontWeight: 800, color: NV.accent, whiteSpace: 'nowrap' }}>
                  다음 달{nextLabel ? ` · ${nextLabel}` : ''}
                </b>
                <span style={{ flex: 1, height: 1, background: NV.line }} />
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 16px', background: NV.surface2, borderTop: startsNextMonth ? `1px solid ${NV.border}` : 'none' }}>
              <b style={{ fontSize: 13, color: date === today ? NV.accent : NV.ink }}>
                {fmtDate(date)}
              </b>
              <span style={{ fontSize: 11.5, color: NV.faint }}>{WEEK_KO[dowOf(date)]}</span>
              {date === today && <span style={{ fontSize: 10.5, fontWeight: 800, color: NV.onAccent, background: NV.accentFill, padding: '1px 6px', borderRadius: 5 }}>오늘</span>}
              <span style={{ marginLeft: 'auto', fontSize: 11.5, color: NV.faint }}>{list.length}건</span>
            </div>
            {list.map((o: any) => {
              const k = kindStyle(o.ev.kind);
              const multi = o.start !== o.end;
              const tm = timeLabel(o.ev);
              return (
                <button key={o.key} onClick={() => onOpenEvent(o.ev)} style={{
                  width: '100%', minHeight: 44, display: 'flex', alignItems: 'stretch', gap: 10, padding: '11px 16px',
                  border: 'none', borderTop: `1px solid ${NV.bg}`, background: 'none', textAlign: 'left', cursor: 'pointer',
                }}>
                  <span style={{ width: 3, borderRadius: 3, background: k.color, flexShrink: 0 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 13.5, color: NV.ink }}>{o.ev.title}</b>
                      <span style={{ fontSize: 10.5, fontWeight: 800, padding: '1px 6px', borderRadius: 5, background: k.soft, color: k.color }}>{k.label}</span>
                      {hasTime(o.ev) && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: NV.accent }}>{tm}</span>
                      )}
                      {multi && <span style={{ fontSize: 11, color: NV.inkSoft, fontWeight: 600 }}>{fmtRange(o.start, o.end)}</span>}
                      {o.ev.repeat_rule && o.ev.repeat_rule !== 'none' && (
                        <span style={{ fontSize: 10.5, color: NV.faint, fontWeight: 600 }}>{o.ev.repeat_rule === 'weekly' ? '매주' : '매월'} 반복</span>
                      )}
                    </div>
                    {(() => {
                      const plan = planForDay(o.ev, o.start, date);
                      const names = plan ? (plan.labels?.length ? plan.labels : plan.elevator_ids.map(elevName).filter(Boolean)) : [];
                      if (!names.length) return null;
                      return (
                        <div style={{ fontSize: 11.5, color: NV.accent, fontWeight: 700, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {names.join(', ')}
                        </div>
                      );
                    })()}
                    {(o.ev.site_name || o.ev.team || o.ev.assignee) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: NV.faint, marginTop: 3, flexWrap: 'wrap' }}>
                        {o.ev.site_name && <span>{o.ev.site_name}</span>}
                        {o.ev.team && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: teamColor(o.ev.team) }} />{o.ev.team}
                          </span>
                        )}
                        {o.ev.assignee && <span>· {o.ev.assignee}</span>}
                      </div>
                    )}
                    <InspectorChips memo={o.ev.memo} marginTop={5} />
                  </div>
                </button>
              );
            })}
          </div>
        );
      })}
      {hasNextMonth && <div style={{ height: 4 }} />}
    </Panel>
  );
}
