// lib/faultNotify.ts
// ─────────────────────────────────────────────────────────────
// 고장 접수 알림 수신자 결정 — 서버 전용 (service_role 클라이언트로 읽는다 · 브라우저에서 직접 부르지 않는다)
//
// 규칙 (2027-01-02 확정 · 보스: "주말·휴무·야간에는 현장 팀이 아니라 그날 근무자에게"):
//   · 숙직표 사용 ON(기본 메뉴 「근무·휴가」 ON — hiddenMenus 에 'members' 없음 · 예전 addons.dutyRoster===true 호환
//     · 또는 그날 duty_roster_entries 근무 행이 있음) + fault_auto_assign ON 이고, 접수 시각(KST)이
//       주말(토·일) · 한국 법정공휴일 · 업무시간 외(야간)
//     → 근무 기준일 duty_roster_entries 의 숙직(night)·당직(duty) 근무자(가입자 user_id 가 있는 행만)에게 알림
//   · 2027-01-02 「근무·휴가」 통합 메뉴(90단계): 예전 addons.dutyRoster 스위치 대신 기본 메뉴 스위치를 읽는다
//     → 어떤 회사든(신규 회사 포함) 숙직표만 등록돼 있으면 동일하게 동작. 숙직표가 비면 팀 폴백.
//   · 근무 기준일 = 교대 시각(work_start_time, 기본 08:30) 기준 — KST 00:00~08:29 는 전날이 근무일
//       2027-01-03(일) 07:00 → 2027-01-02(토) 근무자 · 2027-01-01(신정) 08:30 ~ 01-02 08:29 = 01-01 공휴일 근무자
//   · 평일 업무시간(work_start_time 이상 ~ work_end_time 미만) 안 → 기존대로 현장 담당 팀
//   · 메뉴 OFF & 예전 스위치 OFF & 근무 행 없음 · 규칙 OFF · 그날 근무표에 (가입자) 근무자가 없음 → 기존 규칙(현장 담당 팀)으로 폴백
//   · 팀원 고르기(pickMembers)로 사람을 직접 고른 경우 → 그 선택 (route 에서 처리)
//
// 판정 자체는 lib/dutyRoster.ts 의 faultRuleVerdict (교대 시각 기준 근무 기준일) 를 그대로 쓴다.
// ─────────────────────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js';
import { kstParts } from './attendance';
import {
  faultRuleVerdict,
  dutyDateAt,
  dowOf,
  pad2,
  DUTY_DEFAULT_START,
  DUTY_DEFAULT_END,
  DUTY_WEEKDAYS,
  DUTY_TIME_RE,
  cellLabelOf,
  entrySlot,
  type DutySlot,
} from './dutyRoster';
import { normalizeFeatureFlags } from './featureFlags';

export type FaultNotifyMode = 'duty' | 'team' | 'picked' | 'none';
export type FaultRuleMode = 'weekend' | 'holiday' | 'off_hours' | 'work_hours';
/** 숙직·당직 자동 배정을 쓰지 못한 이유 — null 이면 숙직·당직 대상으로 발송
 *  · addon_off = 숙직표 사용 OFF(기본 메뉴 「근무·휴가」 OFF · 예전 dutyRoster 스위치 OFF · 그날 근무 행 없음) — 값 이름은 API 호환으로 유지 */
export type FaultDutySkip = 'work_hours' | 'addon_off' | 'auto_off' | 'no_duty' | null;

export interface FaultNotifyTarget {
  id: string;
  name: string;
  team: string;
  /** '숙직' · '숙직 1번' · '숙직 2번' · '당직' — 팀 폴백·직접 선택이면 '' */
  label: string;
}

export interface FaultNotifyPlan {
  mode: FaultNotifyMode;
  ruleMode: FaultRuleMode;
  /** 사람이 읽는 기준 — '주말(토)' · '공휴일(신정)' · '업무시간 외(17:29)' · '평일 근무시간' */
  ruleLabel: string;
  holidayName: string;
  /** 숙직·당직 근무자에게 가는가 (mode === 'duty') */
  dutyActive: boolean;
  /** 숙직·당직 규칙을 쓸 수 없었던 이유 (dutyActive 면 null) */
  dutySkip: FaultDutySkip;
  /** 근무 기준일 YYYY-MM-DD — 교대 시각(work_start_time, 기본 08:30) 기준 · 00:00~08:29 는 전날. 근무표 조회·판정 모두 이 날짜 */
  date: string;
  /** 위와 같은 값(근무 기준일) — 화면·API 에서 헷갈리지 않게 명시한 이름 */
  dutyDate: string;
  /** 접수 시각의 KST 달력 날짜 YYYY-MM-DD (근무 기준일과 다를 수 있다 — 00:00~08:29) */
  calendarDate: string;
  /** 근무 기준일의 요일 ('토') — '주말(토)' 라벨과 같은 날 */
  weekday: string;
  /** KST HH:mm (접수 시각) */
  time: string;
  team: string;
  targets: FaultNotifyTarget[];
  /** '숙직 우경주 · 황인호' / '파주 2팀 3명' */
  summary: string;
  /** '우경주 · 황인호' */
  names: string;
}

export interface FaultRosterRow {
  user_id: string | null;
  user_name?: string | null;
  team?: string | null;
  shift: string;
  slot?: number | null;
}

export interface FaultUserRow {
  id: string;
  name: string;
  team: string;
  /** super_admin(운영자) — 담당 팀 폴백에서는 제외(기존 /fault 목록과 동일), 숙직·당직은 근무표에 있으면 포함 */
  isSuper?: boolean;
}

export interface FaultNotifySettings {
  fault_auto_assign: boolean;
  work_start_time: string;
  work_end_time: string;
  slots_per_shift: 1 | 2;
}

export const FAULT_NOTIFY_DEFAULT_SETTINGS: FaultNotifySettings = {
  fault_auto_assign: true,
  work_start_time: DUTY_DEFAULT_START,
  work_end_time: DUTY_DEFAULT_END,
  slots_per_shift: 1,
};

/** 숙직·당직 대상 요약 — 같은 구분이면 '숙직 우경주 · 황인호', 섞이면 '숙직 우경주 · 당직 황인호' */
export function dutyTargetsSummary(targets: FaultNotifyTarget[]): string {
  if (!targets.length) return '';
  const bases = targets.map((t) => (t.label || '').replace(/\s*\d+번$/, '') || '근무');
  if (bases.every((b) => b === bases[0])) return `${bases[0]} ${targets.map((t) => t.name).join(' · ')}`.trim();
  return targets.map((t) => `${t.label} ${t.name}`.trim()).join(' · ');
}

/** 순수 판정 — DB 없이 입력값만으로 수신자 계획을 만든다 (단위 테스트 대상) */
export function buildFaultNotifyPlan(o: {
  /** 숙직표 사용 ON — 기본 메뉴 「근무·휴가」 ON(또는 예전 addons.dutyRoster===true · 그날 근무 행 있음) */
  dutyOn: boolean;
  settings: FaultNotifySettings;
  at: Date | string | number;
  /** 근무 기준일(Y·M·D) 의 duty_roster_entries 행 (다른 날짜가 섞여 있어도 함수가 거르지 않고 shift 로만 거른다 — dutyDate 로 조회해 넘길 것) */
  roster: FaultRosterRow[];
  /** 회사 가입자 (활성 · 삭제 안 됨) */
  users: FaultUserRow[];
  team: string;
}): FaultNotifyPlan {
  const p = kstParts(o.at);
  const calendarDate = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  const minutes = p.hh * 60 + p.mm;
  // 판정·근무표 조회 모두 근무 기준일(교대 시각 08:30 전이면 전날) — 예: 1/3(일) 07:00 → 1/2(토) 주말 근무자
  const v = faultRuleVerdict(calendarDate, minutes, o.settings.work_start_time, o.settings.work_end_time);
  const dutyDate = v.workDate;
  const weekday = DUTY_WEEKDAYS[dowOf(dutyDate)] || '';
  const time = `${pad2(p.hh)}:${pad2(p.mm)}`;
  const ruleMode: FaultRuleMode = v.mode;
  const ruleLabel = v.mode === 'holiday' ? `공휴일(${v.holidayName})`
    : v.mode === 'weekend' ? `주말(${weekday})`
    : v.mode === 'off_hours' ? `업무시간 외(${time})`
    : '평일 근무시간';
  const team = String(o.team || '').trim();

  const base = { ruleMode, ruleLabel, holidayName: v.holidayName, date: dutyDate, dutyDate, calendarDate, weekday, time, team };

  // ── 1) 주말·공휴일·업무시간 외 → 그날 숙직·당직 근무자 ──
  const eligible = v.applies && o.dutyOn && o.settings.fault_auto_assign !== false;
  if (eligible) {
    const byId = new Map<string, FaultUserRow>();
    for (const u of o.users || []) if (u && u.id) byId.set(String(u.id), u);
    const rows = (o.roster || [])
      .filter((r) => r && (r.shift === 'night' || r.shift === 'duty') && r.user_id && byId.has(String(r.user_id)))
      .sort((a, b) => (a.shift === b.shift
        ? entrySlot(a as any) - entrySlot(b as any)
        : (a.shift === 'night' ? -1 : 1)));
    const seen = new Set<string>();
    const targets: FaultNotifyTarget[] = [];
    for (const r of rows) {
      const uid = String(r.user_id);
      if (seen.has(uid)) continue; // 한 사람에게는 한 번만
      seen.add(uid);
      const u = byId.get(uid)!;
      targets.push({
        id: uid,
        name: u.name || r.user_name || '',
        team: u.team || r.team || '',
        label: cellLabelOf({ shift: r.shift as DutySlot, slot: entrySlot(r as any) }, o.settings.slots_per_shift),
      });
    }
    if (targets.length > 0) {
      return {
        ...base,
        mode: 'duty',
        dutyActive: true,
        dutySkip: null,
        targets,
        summary: dutyTargetsSummary(targets),
        names: targets.map((t) => t.name).join(' · '),
      };
    }
  }

  const dutySkip: FaultDutySkip = !v.applies ? 'work_hours'
    : !o.dutyOn ? 'addon_off'
    : o.settings.fault_auto_assign === false ? 'auto_off'
    : 'no_duty';

  // ── 2) 폴백: 현장 담당 팀 (기존 규칙) ──
  const teamTargets: FaultNotifyTarget[] = team
    ? (o.users || [])
      .filter((u) => u && u.id && !u.isSuper && String(u.team || '').trim() === team)
      .map((u) => ({ id: String(u.id), name: u.name || '', team: String(u.team || ''), label: '' }))
    : [];

  if (teamTargets.length > 0) {
    return {
      ...base,
      mode: 'team',
      dutyActive: false,
      dutySkip,
      targets: teamTargets,
      summary: `${team} ${teamTargets.length}명`,
      names: teamTargets.map((t) => t.name).join(' · '),
    };
  }

  return { ...base, mode: 'none', dutyActive: false, dutySkip, targets: [], summary: '', names: '' };
}

function isTimeStr(v: unknown): boolean {
  return DUTY_TIME_RE.test(String(v || '').trim());
}

/** DB(service_role)에서 오늘 근무표·설정·스위치를 읽어 수신자 계획을 만든다 */
export async function resolveFaultNotifyPlan(
  admin: SupabaseClient,
  companyId: string,
  team: string | null | undefined,
  at: Date | string | number = new Date(),
): Promise<FaultNotifyPlan> {
  const cid = String(companyId || '').trim();
  const fallback = (dutyOn = false, settings = FAULT_NOTIFY_DEFAULT_SETTINGS, roster: FaultRosterRow[] = [], users: FaultUserRow[] = []) =>
    buildFaultNotifyPlan({ dutyOn, settings, at, roster, users, team: String(team || '') });

  if (!cid) return fallback();

  // 1) 숙직표 사용 여부 — 2027-01-02 「근무·휴가」 통합 메뉴(90단계)
  //    예전에는 companies.feature_flags.addons.dutyRoster === true 인 회사만 숙직표 알림이 됐는데,
  //    이제 숙직표는 기본 메뉴 「근무·휴가」 안에 있다 → 기본 메뉴 스위치(hiddenMenus 에 'members' 없음)를 읽는다.
  //     · feature_flags 없음/미설정 → 기본 메뉴 전부 ON → 숙직표 ON (신규 회사도 숙직표만 등록하면 바로 동작)
  //     · 예전 addons.dutyRoster === true 값도 호환으로 인정(동성 등 기존 회사 회귀 0 · 값은 보존)
  //     · 메뉴를 꺼 둔 회사라도 그날 숙직·당직 근무 행이 있으면 사용 ON (아래 3-1 에서 확인)
  let dutyOn = true;
  try {
    const { data: co } = await admin.from('companies').select('feature_flags').eq('id', cid).maybeSingle();
    const f = normalizeFeatureFlags((co as any)?.feature_flags);
    dutyOn = !f.hiddenMenus.includes('members') || f.addons.dutyRoster === true;
  } catch {
    dutyOn = true; // 설정을 못 읽어도 기본 메뉴는 ON — 근무 행이 없으면 팀 폴백이라 안전
  }

  /** 근무표 설정 — 행이 없으면 기본값(자동 배정 ON · 08:30~17:30 · 1명) */
  const loadSettings = async (): Promise<FaultNotifySettings> => {
    try {
      const { data: st } = await admin
        .from('duty_roster_settings')
        .select('fault_auto_assign, work_start_time, work_end_time, slots_per_shift')
        .eq('company_id', cid)
        .maybeSingle();
      const s: any = st || {};
      return {
        fault_auto_assign: s.fault_auto_assign !== false,
        work_start_time: isTimeStr(s.work_start_time) ? String(s.work_start_time) : DUTY_DEFAULT_START,
        work_end_time: isTimeStr(s.work_end_time) ? String(s.work_end_time) : DUTY_DEFAULT_END,
        slots_per_shift: Number(s.slots_per_shift) === 2 ? 2 : 1,
      };
    } catch {
      return { ...FAULT_NOTIFY_DEFAULT_SETTINGS };
    }
  };

  // 2) 근무표 설정
  let settings: FaultNotifySettings = dutyOn ? await loadSettings() : { ...FAULT_NOTIFY_DEFAULT_SETTINGS };

  // 3) 근무 기준일(교대 시각 work_start_time 기준 · 00:00~08:29 는 전날)
  let dutyDate = dutyDateAt(at, settings.work_start_time);
  // 3-1) 기본 메뉴가 꺼져 있어도 그날 숙직·당직 근무 행이 있으면 사용 ON (등록된 숙직표 우선)
  if (!dutyOn) {
    try {
      const { data: probe } = await admin
        .from('duty_roster_entries')
        .select('id')
        .eq('company_id', cid)
        .eq('work_date', dutyDate)
        .in('shift', ['night', 'duty'])
        .limit(1);
      if (probe && probe.length > 0) {
        dutyOn = true;
        settings = await loadSettings();
        dutyDate = dutyDateAt(at, settings.work_start_time);
      }
    } catch { /* 조회 실패 → 메뉴 OFF 그대로(팀 폴백) */ }
  }

  // 4) 근무 기준일의 근무표 (숙직·당직 칸)
  let roster: FaultRosterRow[] = [];
  if (dutyOn && settings.fault_auto_assign !== false) {
    try {
      const { data: rows } = await admin
        .from('duty_roster_entries')
        .select('user_id, user_name, team, shift, slot')
        .eq('company_id', cid)
        .eq('work_date', dutyDate)
        .in('shift', ['night', 'duty']);
      roster = ((rows || []) as any[]).map((r) => ({
        user_id: r.user_id != null ? String(r.user_id) : null,
        user_name: r.user_name ?? null,
        team: r.team ?? null,
        shift: String(r.shift || ''),
        slot: r.slot != null ? Number(r.slot) : null,
      }));
    } catch {
      roster = [];
    }
  }

  // 5) 회사 가입자 (활성 · 삭제 안 됨)
  let users: FaultUserRow[] = [];
  try {
    const { data } = await admin
      .from('users')
      .select('id, name, team, is_active, deleted_at, super_admin')
      .eq('company_id', cid);
    users = ((data || []) as any[])
      .filter((u) => u && u.id && u.is_active !== false && !u.deleted_at)
      .map((u) => ({
        id: String(u.id),
        name: String(u.name || ''),
        team: String(u.team || ''),
        isSuper: u.super_admin === true,
      }));
  } catch {
    users = [];
  }

  return fallback(dutyOn, settings, roster, users);
}
