import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Tabs, Panel, useToast } from './ui';
import MonthGrid, { KIND, kindStyle } from './MonthGrid';
import AgendaList from './AgendaList';
import EventSheet from './EventSheet';
import { holidaysInMonth } from './holidays';
import { NV, daysBetween, expandOccurrences, monthRange, monthWeeks, todayStr, toDate } from './util';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';

// ─────────────────────────────────────────────
// 점검 탭 · 일정(캘린더) — 슬레이트 네이비(#2B4257)
//
// 파일 구성
//   components/inspection-calendar/ScheduleTab.tsx   ← 이 화면
//     ├ ui.tsx            공용 UI (세그먼트 탭 · 카드 · 모달 · 토스트)
//     ├ MonthGrid.tsx     월간 그리드 (기간 일정 바 + 날짜별 목록 + '+N' 팝오버)
//     ├ AgendaList.tsx    목록 보기 ('다음 달' 구분선)
//     ├ EventSheet.tsx    일정 등록/수정 시트 (유형 4종 · 시간 · 균등 배분)
//     ├ util.ts           날짜 · 반복 계산 · 색(NV) · 균등 배분
//     └ holidays.ts       공휴일 · 국경일 · 기념일
//   supabase/schedule_events.sql
//   work/ui-audit/inspection/migration_inspection_schedule.sql  ← '검사' 유형 · 시간 칸 SQL
// ─────────────────────────────────────────────

// 팀 색 (연차 화면과 동일 팔레트)
const TEAM_COLORS = ['#3b5bdb', '#0ca678', '#f08c00', '#ae3ec9', '#1098ad', '#e8590c', '#5c7cfa', '#2b8a3e'];
const makeTeamColor = (teams: string[]) => (name: string) =>
  name ? TEAM_COLORS[Math.max(0, teams.indexOf(name)) % TEAM_COLORS.length] : NV.faint;

// ── 날짜별로 나뉘어 저장된 일정(group_key)을 하나의 기간 일정으로 합치기 ──
//   11/2 1·2호기 + 11/3 3호기 + 11/4 4호기  →  '11/2~11/4 한 막대' + 날짜별 호기
//   · 반복(repeat_rule/repeat_until)은 첫 행 값을 그대로 보존한다 (예전엔 'none'으로 덮어써서
//     날짜별 배정 + 반복 일정이 달력에서 반복되지 않았다)
//   · 호기가 없는 날(빈 날짜 행)도 plans 에 남겨 기간(start~end)이 그대로 유지된다
function mergeGroups(rows: any[]): any[] {
  const plain: any[] = [];
  const groups: Record<string, any[]> = {};
  rows.forEach((r) => {
    if (r.group_key) (groups[r.group_key] = groups[r.group_key] || []).push(r);
    else plain.push(r);
  });

  const merged = Object.entries(groups).map(([key, list]) => {
    const sorted = [...list].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
    const first = sorted[0];
    const dates = sorted.map((r) => r.start_date).sort();
    const plans = sorted.map((r) => {
      const j = Array.isArray(r.day_plans) ? r.day_plans[0] : null;
      return {
        date: r.start_date,
        elevator_ids: j?.ids || (r.elevator_id ? String(r.elevator_id).split(',').filter(Boolean) : []),
        labels: j?.labels || [],
      };
    });
    const allCount = plans.reduce((a, p) => a + p.elevator_ids.length, 0);
    return {
      ...first,
      id: key,
      start_date: dates[0],
      end_date: dates[dates.length - 1],
      repeat_rule: first.repeat_rule || 'none',
      repeat_until: first.repeat_until ?? null,
      elevator_id: allCount ? String(allCount) : null, // 대수 표시용
      plans,
      _grouped: true,
    };
  });

  return [...plain, ...merged];
}

// ── 저장 에러를 사람이 읽을 수 있는 안내로 바꿔 주기 ──
//  42P01 : 테이블 없음 / 42501 : RLS 권한 없음 / 42703 : 컬럼 없음 / PGRST204 : 스키마 캐시에 없는 컬럼
function explainSaveError(err: any): string {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (code === '42P01' || msg.includes('does not exist') && msg.includes('schedule_events'))
    return '일정 테이블이 없어요. Supabase SQL Editor에서 supabase/schedule_events.sql을 실행해 주세요.';
  if (code === '42501' || msg.toLowerCase().includes('row-level security'))
    return '저장 권한이 막혀 있어요(RLS). Supabase에서 schedule_events.sql을 다시 실행해 정책을 만들어 주세요.';
  if (code === '42703' || code === 'PGRST204')
    return `테이블에 빠진 칸이 있어요 (${msg.slice(0, 80)}). Supabase에서 schedule_events.sql의 alter 문까지 실행해 주세요.`;
  if (code === '23514') return `허용되지 않는 값이에요 (${msg.slice(0, 80)}). migration_inspection_schedule.sql을 실행해 주세요.`;
  if (code === '23505') return '같은 일정이 이미 있어요.';
  return `저장 실패: ${msg}`;
}

// ── 새 스키마(시간 칸 · '검사' 유형)가 아직 DB에 없을 때의 안전 fallback ──
//   · 시간 칸 없음(42703/PGRST204 + start_time/end_time) → 시간을 빼고 다시 저장(종일)
//   · kind CHECK 거부(23514) → '검사'를 '점검'으로 바꿔 다시 저장
const errStripTime = (err: any) =>
  ['42703', 'PGRST204'].includes(String(err?.code || '')) && /start_time|end_time/i.test(String(err?.message || ''));
const errKindCheck = (err: any) =>
  String(err?.code || '') === '23514' && /kind/i.test(String(err?.message || ''));

type FallbackState = { noTime: boolean; examAsInspection: boolean };

async function writeWithFallback(
  rows: any[],
  perform: (prepared: any[]) => Promise<{ error: any }>,
): Promise<{ error: any; fb: FallbackState }> {
  const fb: FallbackState = { noTime: false, examAsInspection: false };
  const prep = () => rows.map((r) => {
    const o: any = { ...r };
    if (fb.noTime) { delete o.start_time; delete o.end_time; }
    if (fb.examAsInspection && o.kind === 'exam') o.kind = 'inspection';
    return o;
  });
  for (let i = 0; i < 4; i++) {
    const { error } = await perform(prep());
    if (!error) return { error: null, fb };
    if (errStripTime(error) && !fb.noTime) { fb.noTime = true; continue; }
    if (errKindCheck(error) && !fb.examAsInspection && rows.some((r) => r.kind === 'exam')) { fb.examAsInspection = true; continue; }
    return { error, fb };
  }
  return { error: new Error('저장 재시도 초과'), fb };
}

const fallbackNote = (fb: FallbackState) => [
  fb.noTime ? ' · 시간 칸은 저장소 반영 전이라 종일로 저장했어요' : '',
  fb.examAsInspection ? ' · "검사" 유형은 저장소 반영 전이라 점검으로 저장했어요' : '',
].join('');

const navBtn: React.CSSProperties = {
  width: 44, height: 44, borderRadius: 10, border: 'none', background: 'transparent',
  color: NV.inkSoft, fontSize: 22, lineHeight: 1, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
};

export default function ScheduleTab(props: {
  userInfo: any; elevators: any[]; sites: any[]; companyTeams?: string[];
  initYear?: number; initMonth?: number;
  onCalChange?: (y: number, m: number) => void;
  /** 'exam' = 검사 일정 탭(/inspect › 검사 일정) — kind='exam' 175건만 · 읽기 전용 · 요약 띠 표시 */
  kindScope?: 'all' | 'exam';
  /** /inspection/schedule A안 — 상단 유형 필터 칩 [점검] [검사] [공사] [기타] (검사 기본 OFF) */
  showKindFilter?: boolean;
}) {
  const { userInfo, elevators, sites, companyTeams, initYear, initMonth, onCalChange } = props;
  const examOnly = props.kindScope === 'exam';
  const showKindFilter = !!props.showKindFilter && !examOnly;
  // 유형 필터 칩 상태 — 검사(exam) 칩은 기본 OFF(자체점검·공사·기타만 노출). 켜면 검사 107건 그대로 보인다.
  const [kindOn, setKindOn] = useState<Record<string, boolean>>({ inspection: true, exam: false, work: true, etc: true });
  const kindOf = (ev: any) => (KIND[ev?.kind] ? ev.kind : 'inspection');
  const { toast, node: toastNode } = useToast();
  const confirm = useConfirm();
  const isAdmin = userInfo?.role === 'admin' || userInfo?.superAdmin === true;

  const now = new Date();
  const [cal, setCal] = useState({
    y: initYear || now.getFullYear(),
    m: initMonth || now.getMonth() + 1,
  });
  useEffect(() => { onCalChange?.(cal.y, cal.m); }, [cal.y, cal.m]);

  const [view, setView] = useState<'month' | 'list'>('month');
  const [events, setEvents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [needSql, setNeedSql] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const teams = useMemo(
    () => Array.from(new Set([...(companyTeams || []), userInfo?.team, ...sites.map((s: any) => s.teamName || s.team)].filter(Boolean))) as string[],
    [companyTeams, userInfo?.team, sites]
  );
  const teamColor = useMemo(() => makeTeamColor(teams), [teams]);
  const myTeam = userInfo?.team || '';
  // 팀별 필터 — 관리자는 기본 '전체'(상단 칩으로 팀 선택), 팀원은 기본 자기 팀 일정만 보고 필요할 때만 '전체 보기'로 전환
  const [teamFilter, setTeamFilter] = useState<string>(() => (isAdmin ? '전체' : (userInfo?.team || '전체')));
  // 일정 레코드에 team 이 비어 있으면 현장(sites.team)으로 보정 — 자동으로 가져온 검사일정도 팀별로 정확히 갈린다
  const siteTeamById = useMemo(() => {
    const m: Record<string, string> = {};
    sites.forEach((s: any) => { if (s?.id && (s.teamName || s.team)) m[s.id] = s.teamName || s.team; });
    return m;
  }, [sites]);
  const teamOfEvent = useCallback((ev: any) => String(ev?.team || '').trim() || siteTeamById[ev?.site_id] || '', [siteTeamById]);
  const scopedEvents = useMemo(
    () => (teamFilter === '전체' ? events : events.filter((ev: any) => teamOfEvent(ev) === teamFilter)),
    [events, teamFilter, teamOfEvent]
  );

  // ── 일정 조회 ──
  const load = useCallback(async () => {
    if (!userInfo?.companyId) return;
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('schedule_events')
        .select('*')
        .eq('company_id', userInfo.companyId)
        .order('start_date', { ascending: false })
        .limit(2000);
      if (error) {
        const msg = String(error.message || '').toLowerCase();
        const code = String(error.code || '');
        // 테이블 없음 / 권한 없음 / 칸 없음 → 모두 "설정 필요" 안내로
        if (msg.includes('schedule_events') || ['42P01', '42501', '42703', 'PGRST204'].includes(code) || msg.includes('does not exist')) {
          setNeedSql(true);
          setLoadErr(explainSaveError(error));
          setEvents([]);
          return;
        }
        throw error;
      }
      setNeedSql(false);
      setLoadErr('');
      const merged = mergeGroups(data || []);
      // 검사 일정 탭: kind='exam' 만 재사용(같은 schedule_events 행 — 알림·동기화 100% 호환, DB 변경 0)
      setEvents(examOnly ? merged.filter((r: any) => r.kind === 'exam') : merged);
    } catch (e: any) {
      console.error('일정 조회 실패', e);
      toast('일정을 불러오지 못했어요: ' + (e?.message || e));
    } finally {
      setLoading(false);
    }
  }, [userInfo?.companyId, examOnly]);

  useEffect(() => { load(); }, [load]);

  const { start: mStart, end: mEnd } = monthRange(cal.y, cal.m);
  const nextY = cal.m === 12 ? cal.y + 1 : cal.y;
  const nextM = cal.m === 12 ? 1 : cal.m + 1;
  const nextRange = monthRange(nextY, nextM);
  const weeks = useMemo(() => monthWeeks(cal.y, cal.m), [cal.y, cal.m]);
  const gridFrom = weeks[0][0];
  const gridTo = weeks[weeks.length - 1][6];

  // 유형 필터(점검 일정 A안) — 칩이 켜진 유형만 달력·통계·목록·오늘 일정에 반영
  const kindFiltered = useMemo(
    () => (showKindFilter ? scopedEvents.filter((ev: any) => !!kindOn[kindOf(ev)]) : scopedEvents),
    [scopedEvents, showKindFilter, kindOn]
  );
  // 유형 칩 건수 — 이 달에 걸친 일정 수(팀 필터 적용 · 칩 필터와 무관한 전체)
  const kindCounts = useMemo(() => {
    const mk = `${cal.y}-${String(cal.m).padStart(2, '0')}`;
    const cnt: Record<string, number> = { inspection: 0, exam: 0, work: 0, etc: 0 };
    scopedEvents.forEach((ev: any) => {
      const s = String(ev.start_date || '').slice(0, 7);
      const e = String(ev.end_date || ev.start_date || '').slice(0, 7);
      if (s <= mk && e >= mk) cnt[kindOf(ev)] = (cnt[kindOf(ev)] || 0) + 1;
    });
    return cnt;
  }, [scopedEvents, cal.y, cal.m]);

  // 반복 일정 전개 (현재 팀 필터·유형 필터가 고른 일정만 — 달력·통계·오늘 일정·목록 모두 같은 결과를 쓴다)
  const occurrences = useMemo(
    () => kindFiltered
      .flatMap((ev: any) => expandOccurrences(ev, gridFrom, gridTo))
      .sort((a: any, b: any) => (a.start === b.start ? b.end.localeCompare(a.end) : a.start.localeCompare(b.start))),
    [kindFiltered, gridFrom, gridTo]
  );

  const monthOcc = occurrences.filter((o) => o.end >= mStart && o.start <= mEnd);
  const today = todayStr();
  const todayOcc = occurrences.filter((o) => o.start <= today && o.end >= today);
  // 목록 보기: 이번 달 + 다음 달 전체를 따로 펼쳐서 '다음 달' 구분선으로 나눈다
  // (occurrences 는 달력 그리드 범위 안에서만 펼쳐져 있어 다음 달 앞부분만 잡히므로 여기서 다시 펼침)
  const listOcc = useMemo(
    () => kindFiltered
      .flatMap((ev: any) => expandOccurrences(ev, mStart, nextRange.end))
      .filter((o: any) => o.end >= mStart && o.start <= nextRange.end)
      .sort((a: any, b: any) => (a.start === b.start ? a.end.localeCompare(b.end) : a.start.localeCompare(b.start))),
    [kindFiltered, mStart, nextRange.end]
  );

  // 검사 일정 요약 띠 — 이번 달 검사 수 · 정기/정밀 · 오늘 검사 · D-7 임박 · 기한초과
  const examStats = useMemo(() => {
    if (!examOnly) return null;
    const jeonggi = monthOcc.filter((o: any) => /정기/.test(String(o.ev.title || ''))).length;
    const jeongmil = monthOcc.filter((o: any) => /정밀/.test(String(o.ev.title || ''))).length;
    const todayCnt = monthOcc.filter((o: any) => o.start === today).length;
    const soon = monthOcc.filter((o: any) => { const d = daysBetween(today, o.start); return d >= 1 && d <= 7; }).length;
    const late = scopedEvents.filter((ev: any) => String(ev.start_date || '') < today).length;
    return { total: monthOcc.length, jeonggi, jeongmil, todayCnt, soon, late };
  }, [examOnly, monthOcc, today, scopedEvents]);

  const openNew = (dates?: string[]) => {
    setEditing(dates ? { start_date: dates[0], end_date: dates[dates.length - 1] } : null);
    setSheetOpen(true);
  };
  const openEdit = (ev: any) => { setEditing(ev); setSheetOpen(true); };

  // 날짜 두 번 누르면 기간 선택
  const togglePick = (ds: string) =>
    setPicked((prev) => {
      if (prev.length === 1) {
        const [a] = prev;
        if (a === ds) return [];
        if (a.slice(0, 7) === ds.slice(0, 7)) return a < ds ? [a, ds] : [ds, a];
        return [ds];
      }
      return [ds];
    });

  const save = async (form: any) => {
    if (!userInfo?.companyId) { toast('회사 정보를 못 읽었어요. 새로고침 후 다시 시도해 주세요'); return; }
    if (!form.title?.trim()) { toast('일정 이름을 입력해 주세요'); return; }
    if (form.end_date && form.end_date < form.start_date) { toast('종료일이 시작일보다 빨라요'); return; }

    const allDay = form.all_day !== false;
    const startTime = allDay ? null : (form.start_time || null);
    const endTime = allDay ? null : (form.end_time || null);
    if (!allDay && startTime && endTime && endTime < startTime) { toast('종료 시간이 시작 시간보다 빨라요'); return; }

    const base: any = {
      company_id: userInfo.companyId,
      kind: KIND[form.kind] ? form.kind : 'inspection',
      title: form.title.trim(),
      all_day: allDay,
      start_time: startTime,
      end_time: endTime,
      site_id: form.site_id || null,
      site_name: form.site_name || '',
      team: form.team || myTeam,
      assignee: form.assignee || '',
      memo: form.memo || '',
      repeat_rule: form.repeat_rule || 'none',
      repeat_until: form.repeat_rule && form.repeat_rule !== 'none' ? (form.repeat_until || null) : null,
      updated_at: new Date().toISOString(),
    };

    // 날짜별 배정: 호기가 있는 날이 하나라도 있으면 기간의 모든 날짜를 행으로 저장한다.
    // (호기가 없는 빈 날짜 행도 남겨서 기간이 줄어들지 않게 — 예전엔 필터로 빠져 12/1~4 가 12/1~3 이 됐다)
    const allDayPlans: { date: string; elevator_ids: string[]; labels?: string[] }[] = Array.isArray(form.day_plans)
      ? form.day_plans.map((x: any) => ({
        date: x.date,
        elevator_ids: Array.isArray(x.elevator_ids) ? x.elevator_ids : [],
        labels: Array.isArray(x.labels) ? x.labels : [],
      }))
      : [];
    const plans = allDayPlans.filter((x) => x.elevator_ids.length > 0);

    let error: any = null;
    const fb: FallbackState = { noTime: false, examAsInspection: false };

    if (plans.length > 0) {
      // ── 날짜별 동·호기: 날짜마다 한 행씩 (group_key 로 묶어서 달력에서 한 막대로 보임) ──
      const groupKey = form.id || (crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()));
      if (form.id) {
        // 수정: 이 묶음의 기존 행을 모두 지우고 다시 넣는다
        await supabase.from('schedule_events').delete().eq('group_key', form.id);
      }
      const rows = allDayPlans.map((pl) => ({
        ...base,
        group_key: groupKey,
        start_date: pl.date,
        end_date: pl.date,
        elevator_id: pl.elevator_ids.join(','),
        day_plans: [{ date: pl.date, ids: pl.elevator_ids, labels: pl.labels || [] }],
        created_by: userInfo.uid,
        created_by_name: userInfo.name,
      }));
      const res = await writeWithFallback(rows, (prepared) =>
        supabase.from('schedule_events').insert(prepared) as any);
      error = res.error; Object.assign(fb, res.fb);
    } else if (form.id) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(form.id));
      if (!isUuid) {
        // 날짜별 묶음 → 날짜별 배정이 모두 지워졌으면 그룹 전체 삭제 후 일반 일정으로
        const { error: delErr } = await supabase.from('schedule_events').delete().eq('group_key', form.id);
        error = delErr;
        if (!error) {
          const res = await writeWithFallback([{
            ...base,
            start_date: form.start_date,
            end_date: form.end_date || form.start_date,
            created_by: userInfo.uid,
            created_by_name: userInfo.name,
          }], (prepared) => supabase.from('schedule_events').insert(prepared[0]) as any);
          error = res.error; Object.assign(fb, res.fb);
        }
      } else {
        const res = await writeWithFallback([{
          ...base, start_date: form.start_date, end_date: form.end_date || form.start_date, elevator_id: null,
        }], (prepared) =>
          supabase.from('schedule_events').update(prepared[0]).eq('id', form.id) as any);
        error = res.error; Object.assign(fb, res.fb);
      }
    } else {
      const res = await writeWithFallback([{
        ...base,
        start_date: form.start_date,
        end_date: form.end_date || form.start_date,
        elevator_id: null,
        created_by: userInfo.uid,
        created_by_name: userInfo.name,
      }], (prepared) => supabase.from('schedule_events').insert(prepared[0]) as any);
      error = res.error; Object.assign(fb, res.fb);
    }

    if (error) { toast(explainSaveError(error), 6000); return; }
    setSheetOpen(false); setEditing(null); setPicked([]);
    toast(
      (plans.length > 1
        ? `${allDayPlans.length}일치를 날짜별로 등록했어요`
        : form.id ? '일정을 수정했어요' : '일정을 등록했어요') + fallbackNote(fb),
      fallbackNote(fb) ? 5200 : 2200,
    );
    await load();
  };

  const remove = async (form: any) => {
    if (!form.id) { toast('삭제할 일정을 찾지 못했어요'); return; }
    if (!(await confirm({
      title: '이 일정을 삭제할까요?',
      body: '날짜별로 나뉜 일정은 전체가 함께 삭제됩니다.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;

    // 날짜별로 묶인 일정(group_key)은 id 가 uuid 가 아니라 그룹키라서
    // id 로 지우면 DB가 거부한다 → group_key 로 지운다.
    const groupKey = form.group_key || (form._grouped ? form.id : null);
    const isGroup = !!groupKey;

    let error: any = null;
    if (isGroup) {
      const { error: e1 } = await supabase.from('schedule_events').delete().eq('group_key', groupKey);
      error = e1;
      // 혹시 group_key 로 못 지웠으면 id 로 한 번 더
      if (error) {
        const { error: e2 } = await supabase.from('schedule_events').delete().eq('id', form.id);
        error = e2;
      }
    } else {
      const { error: e1 } = await supabase.from('schedule_events').delete().eq('id', form.id);
      error = e1;
    }

    if (error) { toast('삭제 실패: ' + (error.message || '권한을 확인해 주세요'), 6000); return; }
    setSheetOpen(false); setEditing(null);
    toast('삭제했어요');
    await load();
  };

  const moveCal = (n: number) => {
    const d = toDate(`${cal.y}-${String(cal.m).padStart(2, '0')}-01`);
    d.setMonth(d.getMonth() + n);
    setCal({ y: d.getFullYear(), m: d.getMonth() + 1 });
    setPicked([]);
  };

  // 좌우 배치 여부는 JS 로 결정 (CSS 미디어쿼리와 어긋나면 그리드가 찌그러짐)
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const f = () => setWide(window.innerWidth >= 1024);
    f();
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);

  return (
    <>
      {needSql && (
        <div style={{ padding: '12px 14px', marginBottom: 12, borderRadius: 12, background: NV.warnBg, border: `1px solid ${NV.warnBorder}`, fontSize: 12.5, color: NV.warnText, lineHeight: 1.65 }}>
          <b>일정 저장소 설정이 필요해요.</b>
          <div style={{ marginTop: 3 }}>{loadErr || 'Supabase SQL Editor에서 supabase/schedule_events.sql을 실행해 주세요.'}</div>
          <div style={{ marginTop: 6, color: NV.warnText }}>SQL Editor → supabase/schedule_events.sql 전체 붙여넣기 → RUN → 새로고침</div>
        </div>
      )}

      {/* 유형 필터 칩 (점검 일정 A안) — [점검 N] [검사 N] [공사 N] [기타 N] · 검사 칩 기본 OFF.
          칩을 켜면 검사 107건이 기존처럼 그대로 달력에 나타난다. */}
      {showKindFilter && (
        <div className="lf-kindrow" role="group" aria-label="일정 유형 표시">
          <span className="klab">유형</span>
          {([
            ['inspection', '점검', 'var(--insp-k-insp)'],
            ['exam', '검사', 'var(--insp-k-exam)'],
            ['work', '공사', 'var(--insp-k-work)'],
            ['etc', '기타', 'var(--insp-k-etc)'],
          ] as const).map(([k, label, col]) => {
            const on = !!kindOn[k];
            return (
              <button
                key={k}
                type="button"
                className={`lf-kindchip ${on ? 'on' : 'off'}`}
                aria-pressed={on}
                onClick={() => setKindOn((prev) => ({ ...prev, [k]: !prev[k] }))}
              >
                <span className="bx" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                </span>
                <span className="kd" style={{ background: col }} aria-hidden="true" />
                {label} <span className="kn">{kindCounts[k] || 0}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 오늘 일정 알림 (검사 일정 탭은 요약 띠의 '오늘 검사'로 대신 보여 줌) */}
      {!loading && !examOnly && todayOcc.length > 0 && <TodayBar occ={todayOcc} onOpen={openEdit} />}

      {/* 툴바 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap', rowGap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
          <button type="button" onClick={() => moveCal(-1)} style={navBtn} aria-label="이전 달">‹</button>
          <div style={{ minWidth: 104, textAlign: 'center', fontSize: 17, fontWeight: 800, letterSpacing: -0.3, color: NV.ink }}>
            {cal.y}년 {cal.m}월
          </div>
          <button type="button" onClick={() => moveCal(1)} style={navBtn} aria-label="다음 달">›</button>
          <button
            type="button"
            onClick={() => { setCal({ y: now.getFullYear(), m: now.getMonth() + 1 }); setPicked([]); }}
            style={{ marginLeft: 2, minHeight: 44, padding: '0 12px', borderRadius: 10, border: `1px solid ${NV.border}`, background: NV.surface, color: NV.inkSoft, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
          >오늘</button>
        </div>

        {picked.length > 0 && (
          <span style={{ fontSize: 11.5, color: NV.accent, fontWeight: 700, background: NV.soft, border: `1px solid ${NV.line}`, padding: '3px 8px', borderRadius: 6 }}>
            {picked.length === 1 ? `${Number(picked[0].slice(8, 10))}일 선택` : `${Number(picked[0].slice(8, 10))}~${Number(picked[1].slice(8, 10))}일 선택`}
          </span>
        )}

        <div style={{ flex: 1 }} />
        {/* 보기 전환 + 등록 (좁은 화면에서 한 덩어리로 줄바꿈) — 검사 일정 탭은 동기화 데이터라 등록 버튼 없음 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
          <Tabs items={[['month', '월간'], ['list', '목록']]} value={view} onChange={(v) => setView(v as any)} />
          {!examOnly && (
            <button
              type="button"
              onClick={() => openNew(picked.length ? picked : undefined)}
              style={{
                minHeight: 44, height: 44, padding: '0 14px', borderRadius: 10, border: 'none',
                background: NV.accentFill, color: NV.onAccent, fontSize: 13, fontWeight: 800, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 15, fontWeight: 700, lineHeight: 1, marginTop: -1 }}>+</span> 일정
            </button>
          )}
        </div>
      </div>

      {/* 팀별 필터 — 달력·목록·통계·오늘 일정·일별 목록·모바일 마커 모두 이 필터 결과로 계산한다.
          · 관리자: 기본 '전체' + 회사 팀 칩(파주 1팀 · 파주 2팀 · 일산 1팀 …)
          · 팀원: 기본 내 팀 일정만 표시(상단에 내 팀 배지) + 필요할 때만 '전체 보기' 토글 */}
      <div className="insp-teamrow" role="group" aria-label="팀별 일정 필터">
        {isAdmin ? (
          <>
            <span className="insp-teamlab">팀별</span>
            <button type="button" className={`insp-tchip${teamFilter === '전체' ? ' on' : ''}`} aria-pressed={teamFilter === '전체'} onClick={() => setTeamFilter('전체')}>전체</button>
            {teams.map((t) => (
              <button key={t} type="button" className={`insp-tchip${teamFilter === t ? ' on' : ''}`} aria-pressed={teamFilter === t} onClick={() => setTeamFilter(t)}>
                <i style={{ background: teamColor(t) }} />{t}
              </button>
            ))}
          </>
        ) : (
          <>
            <span className="insp-teambadge"><i style={{ background: teamFilter === '전체' ? NV.faint : teamColor(teamFilter) }} />{teamFilter === '전체' ? '전체 일정' : `${teamFilter} · 내 팀 일정`}</span>
            {myTeam && (
              <button type="button" className={`insp-tchip insp-ttoggle${teamFilter === '전체' ? ' on' : ''}`} aria-pressed={teamFilter === '전체'} onClick={() => setTeamFilter((f) => (f === '전체' ? myTeam : '전체'))}>
                {teamFilter === '전체' ? '내 팀만 보기' : '전체 보기'}
              </button>
            )}
          </>
        )}
      </div>

      {loading ? (
        <Panel><div style={{ padding: 48, textAlign: 'center', color: NV.faint, fontSize: 13 }}>일정을 불러오는 중...</div></Panel>
      ) : (
        <>
          {/* 검사 일정 요약 띠 — 이번 달 검사 N · 정기/정밀 · 오늘 검사 · D-7 임박 · 기한초과 */}
          {examOnly && examStats && (
            <div className="lf-xsummary" role="group" aria-label="이번 달 검사 요약">
              <div className="xs-main">
                <span className="xs-n">{examStats.total}</span>
                <span className="xs-l">
                  {cal.m}월 {teamFilter === '전체' ? '전체' : teamFilter} 검사<br />정기 {examStats.jeonggi} · 정밀 {examStats.jeongmil}
                </span>
              </div>
              <div className="xs-stats">
                <div className="xs-stat today"><span className="xs-k">오늘 검사</span><span className="xs-v">{examStats.todayCnt}<small>건</small></span></div>
                <div className="xs-stat soon"><span className="xs-k">D-7 임박</span><span className="xs-v">{examStats.soon}<small>건</small></span></div>
                <div className="xs-stat late"><span className="xs-k">기한초과</span><span className="xs-v">{examStats.late}<small>건</small></span></div>
              </div>
            </div>
          )}
      {view === 'month' ? (
        <div style={{
          display: 'grid', gap: 14, alignItems: 'start',
          gridTemplateColumns: wide && !examOnly ? 'minmax(0, 1fr) 296px' : 'minmax(0, 1fr)',
        }}>
          <div style={{ minWidth: 0 }}>
            <MonthGrid
              y={cal.y} m={cal.m} weeks={weeks} occ={occurrences}
              elevators={elevators}
              picked={picked} onPick={togglePick}
              onOpenEvent={openEdit}
              onQuickAdd={(ds) => openNew([ds])}
              teamColor={teamColor}
              exam={examOnly}
              readOnly={examOnly}
            />
          </div>
          {wide && !examOnly && (
            <div>
              <MonthSide y={cal.y} m={cal.m} occ={monthOcc} onOpenEvent={openEdit} />
            </div>
          )}
        </div>
      ) : (
        <AgendaList occ={listOcc} onOpenEvent={openEdit} teamColor={teamColor} elevators={elevators}
          mEnd={mEnd} nextLabel={`${nextY}년 ${nextM}월`} exam={examOnly} readOnly={examOnly} />
      )}
        </>
      )}

      {sheetOpen && !examOnly && (
        <EventSheet
          init={editing}
          sites={sites}
          elevators={elevators}
          teams={teams}
          myTeam={teamFilter !== '전체' ? teamFilter : myTeam}
          onClose={() => { setSheetOpen(false); setEditing(null); }}
          onSave={save}
          onDelete={remove}
        />
      )}

      <style>{`
        .sc-wrap { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; align-items: start; }
      `}</style>
      {toastNode}
    </>
  );
}

// ── 오늘 일정 알림 (앱 안에서만) ──
function TodayBar({ occ, onOpen }: { occ: any[]; onOpen: (ev: any) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '12px 14px', marginBottom: 12, borderRadius: 12, background: NV.warnBg, border: `1px solid ${NV.warnBorder}` }}>
      <span style={{
        width: 22, height: 22, borderRadius: 7, background: NV.warnBadge, color: NV.onWarn, flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 900, marginTop: 1,
      }}>오</span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 12.5, fontWeight: 800, color: NV.warnText, marginBottom: 6 }}>오늘 일정 {occ.length}건</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {occ.map((o) => {
            const k = kindStyle(o.ev.kind);
            return (
              <button key={o.key} type="button" onClick={() => onOpen(o.ev)} style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: 44, maxWidth: '100%', padding: '0 10px', borderRadius: 9,
                border: `1px solid ${NV.border}`, background: NV.surface, color: NV.ink, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                whiteSpace: 'nowrap', overflow: 'hidden',
              }}>
                <span style={{ width: 6, height: 6, borderRadius: 2, background: k.color, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{o.ev.title}</span>
                {o.ev.site_name && <span style={{ color: NV.faint, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>· {o.ev.site_name}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── 우측: 이번 달 요약 · 공휴일 · 다가오는 일정 ──
function MonthSide({ y, m, occ, onOpenEvent }: { y: number; m: number; occ: any[]; onOpenEvent: (ev: any) => void }) {
  const hol = holidaysInMonth(y, m);
  const today = todayStr();
  // 6건 제한 없이 남은 일정 전체를 페이지 높이에 맞춰 표시
  const upcoming = occ.filter((o) => o.end >= today);
  const cnt = (k: string) => occ.filter((o) => (KIND[o.ev.kind] ? o.ev.kind : 'inspection') === k).length;

  const stats: [string, number, string][] = [
    ['점검', cnt('inspection'), KIND.inspection.color],
    ['검사', cnt('exam'), KIND.exam.color],
    ['공사', cnt('work'), KIND.work.color],
    ['기타', cnt('etc'), KIND.etc.color],
  ];

  return (
    <Panel>
      <div style={{ padding: '13px 16px', borderBottom: `1px solid ${NV.border}`, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 8 }}>
        {stats.map(([k, v, c]) => (
          <div key={k} style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: NV.faint, fontWeight: 700 }}>
              <i className="mg-sq" style={{ background: c, flexShrink: 0 }} />{k}
            </div>
            <div style={{ fontSize: 19, fontWeight: 800, color: v ? c : NV.faint, letterSpacing: -0.4 }}>{v}</div>
          </div>
        ))}
      </div>

      {hol.length > 0 && (
        <div style={{ padding: '12px 16px', borderBottom: `1px solid ${NV.border}` }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: NV.ink, marginBottom: 8 }}>{m}월 공휴일 · 기념일</div>
          {hol.map((h) => (
            <div key={h.date} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '3px 0', minWidth: 0 }}>
              <span style={{ fontSize: 11.5, fontWeight: 800, width: 30, flexShrink: 0, color: h.kind === 'public' ? NV.danger : NV.faint }}>
                {Number(h.date.slice(8))}일
              </span>
              <span style={{
                fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                fontWeight: h.kind === 'public' ? 700 : 500,
                color: h.kind === 'public' ? NV.danger : h.kind === 'national' ? NV.inkSoft : NV.faint,
              }}>{h.name}</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ padding: '12px 16px 4px', fontSize: 12, fontWeight: 800, color: NV.ink }}>
        다가오는 일정 <span style={{ color: NV.faint, fontWeight: 600 }}>{upcoming.length}건</span>
      </div>
      <div style={{ padding: '0 8px 8px' }}>
        {upcoming.length === 0 && <div style={{ padding: '10px 8px 14px', fontSize: 12.5, color: NV.faint }}>이번 달 남은 일정이 없어요</div>}
        {upcoming.map((o) => {
          const k = kindStyle(o.ev.kind);
          const d = o.start < today ? today : o.start;
          return (
            <button key={o.key} type="button" onClick={() => onOpenEvent(o.ev)} style={{
              width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', gap: 9, padding: 8, borderRadius: 9,
              border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left',
            }}>
              <div style={{ width: 34, flexShrink: 0, textAlign: 'center' }}>
                <div style={{ fontSize: 10.5, color: NV.faint, lineHeight: 1.5 }}>{Number(d.slice(5, 7))}월</div>
                <div style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.1, color: NV.ink }}>{Number(d.slice(8, 10))}</div>
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: NV.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.ev.title}</div>
                <div style={{ fontSize: 11, color: NV.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {k.label}{o.ev.site_name ? ` · ${o.ev.site_name}` : ''}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}
