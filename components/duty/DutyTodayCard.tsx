'use client';

// components/duty/DutyTodayCard.tsx
// 근무표 · 숙직표 애드온 — 오늘·내일 당직/숙직자 카드 (팀원 / 관리자 공용)
//   · 오늘 줄: 전화(tel:) · 고장접수(/fault) 버튼 + 고장 자동 배정 규칙 ON 일 때만 ‘야간·주말 고장 수신’ 배지
//     (교대·대타가 반영되면 배지는 바뀐 사람 줄로 따라간다 — dayMap 이 곧 근무표)
//   · 내일 줄: 버튼·배지 없음
//   · 78단계: 근무 인원 2명이면 하루 숙직 1번·2번 두 줄 (settings.slots_per_shift)
//     · 미가입(user_id null) 배정은 이름 옆 ‘미가입’ 배지 · 전화/고장접수 버튼 비활성 · 수신 배지 없음
import { Fragment } from 'react';
import { useRouter } from 'next/navigation';
import { DutyIcon } from '@/components/duty/parts';
import {
  DUTY_RX_BADGE_TEXT, dLabel, dutyCellsFor, entryAt, isGuestEntry, leaveOn, slotsPerShiftOf,
  type DutyCellDef, type DutyDayMap, type DutyLeaveLite, type DutyMember, type DutySettings, type DutySlot,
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

export function ShBadge({ shift, small, slot }: { shift: DutySlot | 'empty'; small?: boolean; slot?: 1 | 2 }) {
  if (shift === 'empty') return <span className="sh sh-empty">–</span>;
  const cls = shift === 'night' ? 'night' : 'day';
  const base = shift === 'night' ? '숙' : '당';
  const code = slot ? `${base}${slot}` : base;
  return <span className={`sh sh-${cls}${small ? ' is-sm' : ''}${slot ? ' is-slot' : ''}`}>{code}</span>;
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
  settings: Pick<DutySettings, 'fault_auto_assign' | 'work_start_time' | 'work_end_time' | 'slots_per_shift'>;
  hideHead?: boolean;
  /** 다음 날짜가 이번 달이 아니어도 표시할지 (기본 true) */
  showTomorrow?: boolean;
  testId?: string;
}

export default function DutyTodayCard({
  companyName, today, tomorrow, dayMap, members, teamNames, leaves, ruleOn, settings, hideHead, showTomorrow = true, testId,
}: DutyTodayCardProps) {
  const router = useRouter();
  const sp = slotsPerShiftOf(settings);
  const cells = dutyCellsFor(sp);
  const memberOf = (id: string) => members.find((m) => m.id === id) || null;

  const row = (ds: string, c: DutyCellDef, rx: boolean) => {
    const e = entryAt(dayMap, ds, c.shift, c.slot);
    const idBase = sp === 2 ? `td-row-${ds}-${c.shift}-${c.slot}` : `td-row-${ds}-${c.shift}`;
    const badgeSlot: 1 | 2 | undefined = sp === 2 ? c.slot : undefined;
    if (!e) {
      return (
        <div className="td-row is-empty" data-testid={idBase} data-empty="true">
          <span className="sh sh-empty">–</span>
          <span className="td-who"><b>미배정</b><span className="td-team">{c.label}</span></span>
        </div>
      );
    }
    const guest = isGuestEntry(e);
    const m = e.user_id ? memberOf(e.user_id) : null;
    const phone = m?.phone || '';
    const lv = e.user_id ? leaveOn(leaves, e.user_id, ds) : null;
    const name = e.user_name || m?.name || '이름 없음';
    const team = e.team || m?.team || '';
    const tip = `평일 ${settings.work_start_time}~${settings.work_end_time} 외 · 주말/공휴일 고장은 이 사람에게 자동 배정`;
    const callId = sp === 2 ? `td-call-${ds}-${c.shift}-${c.slot}` : `td-call-${ds}-${c.shift}`;
    const faultId = sp === 2 ? `td-fault-${ds}-${c.shift}-${c.slot}` : `td-fault-${ds}-${c.shift}`;
    const guestId = sp === 2 ? `td-guest-${ds}-${c.shift}-${c.slot}` : `td-guest-${ds}-${c.shift}`;
    const sub = sp === 2 ? `${c.label}${team ? ` · ${team}` : ''}${guest ? ' · 계정 없음' : ''}` : `${team}${guest ? (team ? ' · ' : '') + '계정 없음' : ''}`;
    return (
      <>
        <div className="td-row" data-testid={idBase} data-user={e.user_id || ''} data-guest={guest ? 'true' : undefined}>
          <ShBadge shift={c.shift} slot={badgeSlot} />
          <span className="td-who">
            <span className="td-name-line">
              <b>{name}</b>
              {guest && <span className="gchip" data-testid={guestId}>미가입</span>}
            </span>
            <span className="td-team">{sub}{lv ? <> · <em className="td-warn">연차 겹침</em></> : null}</span>
          </span>
          <span className="td-acts">
            {phone && !guest ? (
              <a className="td-btn" href={`tel:${phone.replace(/[^0-9+]/g, '')}`} data-act="call" data-mid={e.user_id} aria-label={`${name} 님에게 전화`} data-testid={callId}>
                <DutyIcon name="phone" size={15} /><span>전화</span>
              </a>
            ) : (
              <button type="button" className="td-btn" data-act="call" data-mid={e.user_id || ''} disabled aria-label={`${name} 님 전화번호 없음`} data-testid={callId}>
                <DutyIcon name="phone" size={15} /><span>전화</span>
              </button>
            )}
            {guest ? (
              <button
                type="button" className="td-btn td-fault" data-act="fault" data-mid=""
                disabled aria-label={`${name} 님은 미가입이라 고장접수 연결이 없어요`} title="미가입 — 앱 계정이 없어 고장접수 자동 배정 대상이 아니에요"
                data-testid={faultId}
              >
                <DutyIcon name="wrench" size={15} /><span>고장접수</span>
              </button>
            ) : (
              <button
                type="button" className="td-btn td-fault" data-act="fault" data-mid={e.user_id || ''}
                aria-label={`${name} 님에게 고장접수 연결`} data-testid={faultId}
                onClick={() => router.push('/fault')}
              >
                <DutyIcon name="wrench" size={15} /><span>고장접수</span>
              </button>
            )}
          </span>
        </div>
        {rx && ruleOn && !guest ? (
          <div className="td-rxrow" data-testid={`td-rx-${c.shift}${sp === 2 ? '-' + c.slot : ''}`} data-mid={e.user_id}>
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
          <span className="eyebrow"><DutyIcon name="calendar" size={13} />오늘 · 내일 {sp === 2 ? '숙직' : '당직/숙직'}자</span>
          <span className="td-co">{companyName}</span>
        </div>
      )}
      <div className="td-day" data-testid="today-day">
        <div className="td-date"><b>오늘</b><span>{dLabel(today)}</span></div>
        {cells.map((c) => <Fragment key={`${c.shift}-${c.slot}`}>{row(today, c, true)}</Fragment>)}
      </div>
      {showTomorrow && (
        <div className="td-day is-tomorrow" data-testid="tomorrow-day">
          <div className="td-date"><b>내일</b><span>{dLabel(tomorrow)}</span></div>
          {cells.map((c) => <Fragment key={`${c.shift}-${c.slot}`}>{row(tomorrow, c, false)}</Fragment>)}
        </div>
      )}
    </div>
  );
}
