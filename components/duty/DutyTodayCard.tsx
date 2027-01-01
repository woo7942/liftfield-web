'use client';

// components/duty/DutyTodayCard.tsx
// 근무표 · 숙직표 애드온 — 오늘·내일 당직/숙직자 카드 (팀원 / 관리자 공용)
//   · 오늘 줄: 전화(tel:) · 고장접수(/fault) 버튼 + 고장 자동 배정 규칙 ON 일 때만 ‘야간·주말 고장 수신’ 배지
//     (교대·대타가 반영되면 배지는 바뀐 사람 줄로 따라간다 — dayMap 이 곧 근무표)
//   · 내일 줄: 버튼·배지 없음
import { useRouter } from 'next/navigation';
import { DutyIcon } from '@/components/duty/parts';
import {
  DUTY_RX_BADGE_TEXT, dLabel, leaveOn, slotLabel, type DutyDayMap, type DutyLeaveLite, type DutyMember, type DutySettings, type DutySlot,
} from '@/lib/dutyRoster';

export const TEAM_CLASSES = ['tm1', 'tm2', 'tm3'];

export function teamClassOf(team: string | null | undefined, teamNames: string[]): string {
  const t = String(team || '');
  const idx = teamNames.indexOf(t);
  if (idx >= 0) return TEAM_CLASSES[idx % TEAM_CLASSES.length];
  if (!t) return 'tm1';
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 997;
  return TEAM_CLASSES[h % TEAM_CLASSES.length];
}

export function ShBadge({ shift, small }: { shift: DutySlot | 'empty'; small?: boolean }) {
  if (shift === 'empty') return <span className="sh sh-empty">–</span>;
  const meta = shift === 'night' ? { cls: 'night', code: '숙' } : { cls: 'day', code: '당' };
  return <span className={`sh sh-${meta.cls}${small ? ' is-sm' : ''}`}>{meta.code}</span>;
}

export function TeamAvatar({ name, team, teamNames, size }: { name: string; team: string; teamNames: string[]; size?: 'sm' | 'xs' }) {
  return (
    <span className={`avatar ${teamClassOf(team, teamNames)}${size === 'sm' ? ' av-sm' : size === 'xs' ? ' av-xs' : ''}`} aria-hidden="true">
      {(name || '?').slice(0, 1)}
    </span>
  );
}

export interface DutyTodayCardProps {
  companyName: string;
  today: string;
  tomorrow: string;
  dayMap: DutyDayMap;
  members: DutyMember[];
  teamNames: string[];
  leaves: DutyLeaveLite[];
  /** 고장 자동 배정 규칙 ON (애드온 ON + fault_auto_assign ON) */
  ruleOn: boolean;
  settings: Pick<DutySettings, 'fault_auto_assign' | 'work_start_time' | 'work_end_time'>;
  hideHead?: boolean;
  /** 다음 날짜가 이번 달이 아니어도 표시할지 (기본 true) */
  showTomorrow?: boolean;
  testId?: string;
}

export default function DutyTodayCard({
  companyName, today, tomorrow, dayMap, members, teamNames, leaves, ruleOn, settings, hideHead, showTomorrow = true, testId,
}: DutyTodayCardProps) {
  const router = useRouter();
  const memberOf = (id: string) => members.find((m) => m.id === id) || null;

  const row = (ds: string, slot: DutySlot, rx: boolean) => {
    const e = (dayMap[ds] || {})[slot];
    const nm = slotLabel(slot);
    if (!e) {
      return (
        <div className="td-row is-empty" data-testid={`td-row-${ds}-${slot}`} data-empty="true">
          <span className="sh sh-empty">–</span>
          <span className="td-who"><b>미배정</b><span className="td-team">{nm}</span></span>
        </div>
      );
    }
    const m = memberOf(e.user_id);
    const phone = m?.phone || '';
    const lv = leaveOn(leaves, e.user_id, ds);
    const name = e.user_name || m?.name || '이름 없음';
    const team = e.team || m?.team || '';
    const tip = `평일 ${settings.work_start_time}~${settings.work_end_time} 외 · 주말/공휴일 고장은 이 사람에게 자동 배정`;
    return (
      <>
        <div className="td-row" data-testid={`td-row-${ds}-${slot}`} data-user={e.user_id}>
          <ShBadge shift={slot} />
          <span className="td-who">
            <b>{name}</b>
            <span className="td-team">{team}{lv ? <> · <em className="td-warn">연차 겹침</em></> : null}</span>
          </span>
          <span className="td-acts">
            {phone ? (
              <a className="td-btn" href={`tel:${phone.replace(/[^0-9+]/g, '')}`} data-act="call" data-mid={e.user_id} aria-label={`${name} 님에게 전화`} data-testid={`td-call-${ds}-${slot}`}>
                <DutyIcon name="phone" size={15} /><span>전화</span>
              </a>
            ) : (
              <button type="button" className="td-btn" data-act="call" data-mid={e.user_id} disabled aria-label={`${name} 님 전화번호 없음`} data-testid={`td-call-${ds}-${slot}`}>
                <DutyIcon name="phone" size={15} /><span>전화</span>
              </button>
            )}
            <button
              type="button" className="td-btn td-fault" data-act="fault" data-mid={e.user_id}
              aria-label={`${name} 님에게 고장접수 연결`} data-testid={`td-fault-${ds}-${slot}`}
              onClick={() => router.push('/fault')}
            >
              <DutyIcon name="wrench" size={15} /><span>고장접수</span>
            </button>
          </span>
        </div>
        {rx && ruleOn ? (
          <div className="td-rxrow" data-testid={`td-rx-${slot}`} data-mid={e.user_id}>
            <span className="td-rx" title={tip}><DutyIcon name="moon" size={11} /><span>{DUTY_RX_BADGE_TEXT}</span></span>
          </div>
        ) : null}
      </>
    );
  };

  return (
    <div data-testid={testId || 'today-card'}>
      {!hideHead && (
        <div className="td-head">
          <span className="eyebrow"><DutyIcon name="calendar" size={13} />오늘 · 내일 당직/숙직자</span>
          <span className="td-co">{companyName}</span>
        </div>
      )}
      <div className="td-day" data-testid="today-day">
        <div className="td-date"><b>오늘</b><span>{dLabel(today)}</span></div>
        {row(today, 'night', true)}
        {row(today, 'duty', true)}
      </div>
      {showTomorrow && (
        <div className="td-day is-tomorrow" data-testid="tomorrow-day">
          <div className="td-date"><b>내일</b><span>{dLabel(tomorrow)}</span></div>
          {row(tomorrow, 'night', false)}
          {row(tomorrow, 'duty', false)}
        </div>
      )}
    </div>
  );
}
