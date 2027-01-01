'use client';

// app/attendance/admin/page.tsx
// ─────────────────────────────────────────────────────────────
// 출퇴근 관리 애드온 — 관리자용 현황 (/attendance/admin · role=admin/super_admin)
//   · 회사 스위치 companies.feature_flags.addons.attendance === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사는 안내 화면만 보여 주고 어떤 데이터도 불러오거나 쓰지 않는다
//   · 상단 KPI 4개(출근 완료 · 직출/직퇴 · 연차/휴가 · 미체크/지각) · 직원/상태 필터
//   · 일별 ↔ 월별 요약 매트릭스 · 실제 leave_requests 승인 휴가 연동(연차/반차 배지)
//   · 팀 구분 없이 직원명 중심 — 직원 검색 드롭다운 필터 · 표/카드/CSV 모두 직원명 기준
//   · 위치 한 줄 클릭 → 미니 카카오지도 핀 모달(출근/퇴근 핀 전환 · 200m 반경 판정)
//   · 엑셀(CSV) 다운로드(실제 파일) · 지각 기준 08:30 · 현장 반경 200m
// ─────────────────────────────────────────────────────────────
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { holidayOf } from '@/lib/korean-holidays';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import { useUniformChips } from '@/lib/useUniformChips';
import {
  computeDayBadges, datesOfMonth, dowOf, durDisplay, durMinutes, downloadCsv, isLateClockIn, isoAddDays,
  kstDateStr, kstHM, labelFull, leaveOfDay, toCsv, ymAdd, ymLabel, ymOf,
  type AttendanceRecord, type LeaveLite,
} from '@/lib/attendance';
import { normalizeSiteRow, pinFromRecord, type SiteCoordMap, type SiteLite } from '@/lib/attendanceGeo';
import AttendanceMapModal, { type AttMapGroup } from '@/components/attendance/AttendanceMapModal';
import {
  AttAlert, AttArrowIn, AttArrowOut, AttCalendar, AttChevD, AttChevL, AttChevR, AttClock, AttDownload, AttSearch, AttSwap, AttTrash, AttUsers,
  Badges, LocLine,
} from '@/components/attendance/parts';

interface Me { uid: string; name: string; role: string; companyId: string }
interface Member { id: string; name: string; team: string; role: string }
interface DayRow {
  member: Member;
  kind: 'work' | 'leave' | 'miss';
  badges: string[];
  rec: AttendanceRecord | null;
}
interface MonthRow {
  member: Member; present: number; direct: number; late: number; leave: number; half: number; miss: number; denom: number; rate: number;
}

const STATUSES = ['전체', '정상', '직출·직퇴', '지각', '연차·휴가', '미체크'] as const;

function matchStatus(r: DayRow, s: string): boolean {
  if (s === '전체') return true;
  const has = (b: string) => r.badges.includes(b);
  if (s === '정상') return has('정상');
  if (s === '직출·직퇴') return has('직출') || has('직퇴');
  if (s === '지각') return has('지각');
  if (s === '연차·휴가') return has('연차') || has('반차');
  if (s === '미체크') return has('미체크');
  return true;
}

function roleLabel(role: string): string {
  return role === 'admin' ? '관리자' : '팀원';
}

function Who({ m }: { m: Member }) {
  return (
    <div className="who">
      <span className="avatar av-sm" aria-hidden="true">{m.name.slice(0, 1) || '?'}</span>
      <div className="who-txt">
        <b>{m.name || '이름 없음'}</b>
        <span>{roleLabel(m.role)}</span>
      </div>
    </div>
  );
}

interface Kpi { cls: string; ico: React.ReactNode; lbl: string; val: number | string; unit: string; sub: string; bar: number }
function KpiCard({ k }: { k: Kpi }) {
  const w = Math.max(0, Math.min(100, Math.round(k.bar)));
  return (
    <div className={`att-card kpi ${k.cls}`} data-kpi={k.cls}>
      <div className="kpi-top"><span className="kpi-ico" aria-hidden="true">{k.ico}</span><span className="kpi-lbl">{k.lbl}</span></div>
      <div className="kpi-val">{k.val}<span className="unit">{k.unit}</span></div>
      <div className="kpi-sub">{k.sub}</div>
      <div className="kpi-bar" aria-hidden="true"><i style={{ width: `${w}%` }} /></div>
    </div>
  );
}

// 73단계: 딥링크(/attendance/admin?date=YYYY-MM-DD) — useSearchParams 는 Suspense 경계 안에서 읽는다.
export default function AttendanceAdminPage() {
  return (
    <Suspense fallback={<div className="lf-att att-adm"><main className="att-adm-body att-adm-body-single"><div className="att-loading" role="status">불러오는 중…</div></main></div>}>
      <AttendanceAdminInner />
    </Suspense>
  );
}

function AttendanceAdminInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();
  const qDate = searchParams.get('date');
  const initialDate = qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : kstDateStr(new Date());
  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [leaves, setLeaves] = useState<LeaveLite[]>([]);
  const [siteCoords, setSiteCoords] = useState<SiteCoordMap>({});

  const [tab, setTab] = useState<'daily' | 'monthly'>('daily');
  const [date, setDate] = useState<string>(initialDate);
  const [month, setMonth] = useState<string>(() => ymOf(initialDate));
  const [emp, setEmp] = useState<string>('전체');      // 직원 필터 — '전체' 또는 user_id
  const [empOpen, setEmpOpen] = useState(false);
  const [empQuery, setEmpQuery] = useState('');
  const [status, setStatus] = useState<string>('전체');
  const empRef = useRef<HTMLDivElement | null>(null);
  const empBtnRef = useRef<HTMLButtonElement | null>(null);
  const empSearchRef = useRef<HTMLInputElement | null>(null);

  const [dailyRecords, setDailyRecords] = useState<AttendanceRecord[]>([]);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [monthRecords, setMonthRecords] = useState<AttendanceRecord[]>([]);
  const [monthLoading, setMonthLoading] = useState(false);
  const [modal, setModal] = useState<{ group: AttMapGroup; pin: 'in' | 'out' } | null>(null);

  // ─── 인증 + 관리자 가드 + 회사 스위치(addons.attendance) 확인 ───
  useEffect(() => {
    let handled = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (handled) return;
      if (!session) {
        if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') router.push('/login');
        return;
      }
      handled = true;
      const uid = session.user.id;
      const { data: u, error } = await supabase.from('users').select('*').eq('id', uid).single();
      if (error || !u) { router.push('/login'); return; }
      if (!u.company_id) { router.push('/'); return; }
      if (u.account_type === 'personal') { router.replace('/work'); return; }
      const isAdmin = u.role === 'admin' || u.super_admin === true;
      if (!isAdmin) { router.replace('/attendance'); return; }
      let on = false;
      try {
        const { data: co } = await supabase.from('companies').select('feature_flags').eq('id', u.company_id).maybeSingle();
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.attendance === true;
      } catch { on = false; }
      const info: Me = { uid, name: u.name || '', role: u.role || 'member', companyId: String(u.company_id) };
      setMe(info);
      if (!on) { setPhase('noflag'); return; }
      setPhase('ready');
      await loadRoster(info.companyId);
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadRoster = useCallback(async (cid: string) => {
    const [uRes, lRes, sRes] = await Promise.all([
      supabase.from('users').select('id, name, team, role, super_admin, account_type').eq('company_id', cid),
      supabase.from('leave_requests').select('id, user_id, user_name, type, start_date, end_date, status').eq('company_id', cid),
      supabase.from('sites').select('id, name, site_name, address, lat, lng').eq('company_id', cid),
    ]);
    if (uRes.error) toast.error('직원 목록을 불러오지 못했어요: ' + uRes.error.message);
    const mem: Member[] = ((uRes.data || []) as any[])
      .filter((u) => u && u.super_admin !== true && u.account_type !== 'personal')
      .map((u) => ({ id: String(u.id), name: String(u.name || ''), team: String(u.team || ''), role: String(u.role || 'member') }));
    mem.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    setMembers(mem);
    setLeaves(((lRes.data || []) as any[]).filter((l) => l && l.status === 'approved') as LeaveLite[]);
    const coords: SiteCoordMap = {};
    for (const row of ((sRes.data || []) as any[])) {
      const st = normalizeSiteRow(row);
      if (st) coords[st.id] = { lat: st.lat, lng: st.lng, address: st.address };
    }
    setSiteCoords(coords);
  }, [toast]);

  // ─── 일별 기록 ───
  useEffect(() => {
    if (phase !== 'ready' || tab !== 'daily' || !me) return;
    let alive = true;
    setDailyLoading(true);
    (async () => {
      const { data, error } = await supabase.from('attendance_records').select('*')
        .eq('company_id', me.companyId).eq('work_date', date);
      if (!alive) return;
      if (error) toast.error('출퇴근 현황을 불러오지 못했어요: ' + error.message);
      setDailyRecords((data || []) as AttendanceRecord[]);
      setDailyLoading(false);
    })();
    return () => { alive = false; };
  }, [phase, tab, date, me, toast]);

  // ─── 월별 기록 ───
  useEffect(() => {
    if (phase !== 'ready' || tab !== 'monthly' || !me) return;
    let alive = true;
    setMonthLoading(true);
    (async () => {
      const days = datesOfMonth(month);
      const { data, error } = await supabase.from('attendance_records').select('*')
        .eq('company_id', me.companyId)
        .gte('work_date', days[0]).lte('work_date', days[days.length - 1]);
      if (!alive) return;
      if (error) toast.error('월별 현황을 불러오지 못했어요: ' + error.message);
      setMonthRecords((data || []) as AttendanceRecord[]);
      setMonthLoading(false);
    })();
    return () => { alive = false; };
  }, [phase, tab, month, me, toast]);

  const openMap = useCallback((dateLabel: string, rec: AttendanceRecord, pin: 'in' | 'out') => {
    const inPin = pinFromRecord(rec, 'in', siteCoords, rec.clock_in_at ? kstHM(rec.clock_in_at) : null);
    const outPin = pinFromRecord(rec, 'out', siteCoords, rec.clock_out_at ? kstHM(rec.clock_out_at) : null);
    if (!inPin && !outPin) return;
    setModal({ group: { dateLabel, in: inPin, out: outPin }, pin });
  }, [siteCoords]);

  // ─── 관리자 전용 삭제(65단계) — 확인 모달 → attendance_records DELETE(RLS: 같은 회사 admin) ───
  const askDeleteRecord = useCallback(async (m: Member, rec: AttendanceRecord) => {
    if (!me) return;
    const nm = m.name || '이름 없음';
    const inTxt = rec.clock_in_at ? `${kstHM(rec.clock_in_at)}${rec.in_site_name ? ` · ${rec.in_site_name}` : ''}` : '기록 없음';
    const outTxt = rec.clock_out_at ? `${kstHM(rec.clock_out_at)}${rec.out_site_name ? ` · ${rec.out_site_name}` : ''}` : '기록 없음';
    const ok = await confirm({
      title: '출퇴근 기록을 삭제할까요?',
      body: '삭제하면 되돌릴 수 없어요. 출근·퇴근 시각과 위치·메모가 함께 지워집니다.',
      confirmLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
      details: [
        { label: '날짜', value: labelFull(date) },
        { label: '직원명', value: nm },
        { label: '출근', value: inTxt },
        { label: '퇴근', value: outTxt },
      ],
    });
    if (!ok) return;
    try {
      const { data, error } = await supabase.from('attendance_records').delete()
        .eq('id', rec.id).eq('company_id', me.companyId).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        toast.error('삭제하지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
        return;
      }
      setDailyRecords((prev) => prev.filter((r) => r.id !== rec.id));
      setMonthRecords((prev) => prev.filter((r) => r.id !== rec.id));
      toast.success(`${nm} · ${labelFull(date)} 출퇴근 기록을 삭제했어요`);
    } catch (e: any) {
      toast.error('출퇴근 기록을 삭제하지 못했어요: ' + (e?.message || '알 수 없는 오류'));
    }
  }, [confirm, date, me, toast]);

  // ─── 직원 필터 옵션 (회사 직원 전원 · 가나다순) ───
  const empOptions = useMemo(
    () => [...members].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko')),
    [members],
  );
  const empShown = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    if (!q) return empOptions;
    return empOptions.filter((m) => (m.name || '').toLowerCase().includes(q));
  }, [empOptions, empQuery]);
  const empLabel = useMemo(() => {
    if (emp === '전체') return '전체 직원';
    return members.find((m) => m.id === emp)?.name || '직원';
  }, [emp, members]);

  // 바깥 클릭 · Esc 로 직원 드롭다운 닫기
  useEffect(() => {
    if (!empOpen) return;
    const onDown = (e: MouseEvent) => {
      const el = empRef.current;
      if (el && !el.contains(e.target as Node)) { setEmpOpen(false); setEmpQuery(''); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setEmpOpen(false); setEmpQuery(''); empBtnRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [empOpen]);
  useEffect(() => {
    if (!empOpen) return;
    const t = window.setTimeout(() => {
      // 모바일에서는 드롭다운이 화면 안에 들어오도록 필터 칸을 가운데로 올린다(검색 칸 자동 포커스는 넓은 화면에서만 — 소프트 키보드 방지)
      try { empRef.current?.scrollIntoView({ block: 'center' }); } catch { /* noop */ }
      try { if (window.innerWidth >= 768) empSearchRef.current?.focus({ preventScroll: true }); } catch { /* noop */ }
    }, 40);
    return () => window.clearTimeout(t);
  }, [empOpen]);
  const pickEmp = useCallback((key: string) => { setEmp(key); setEmpOpen(false); setEmpQuery(''); }, []);

  // ─── 일별 계산 ───
  //   · 주말·공휴일에도 근무가 있는 회사라(보스: "근무가 있기 때문에 주말·공휴일 다 상관없어 우린") 휴무일 빈 화면으로 숨기지 않는다
  //     → 실제 출근 기록(또는 승인 휴가)이 있는 팀원만 그대로 표시하고, 기록 없는 팀원은 '미체크'로 세지 않는다
  const dailyData = useMemo(() => {
    const dow = dowOf(date);
    const hol = holidayOf(date);
    const weekend = dow === 0 || dow === 6;
    const off = weekend || !!hol;
    const recByUser: Record<string, AttendanceRecord> = {};
    for (const r of dailyRecords) if (r.work_date === date) recByUser[r.user_id] = r;

    const empRows: DayRow[] = [];
    for (const m of members) {
      if (emp !== '전체' && m.id !== emp) continue;
      const rec = recByUser[m.id] || null;
      const lv = leaveOfDay(leaves, m.id, date);
      if (lv && lv.type !== '반차') { empRows.push({ member: m, kind: 'leave', badges: ['연차'], rec: null }); continue; }
      if (rec && rec.clock_in_at) {
        const badges = [...computeDayBadges({
          clockInAt: rec.clock_in_at, clockOutAt: rec.clock_out_at, inIsDirect: rec.in_is_direct, outIsDirect: rec.out_is_direct,
        }), ...(lv && lv.type === '반차' ? ['반차'] : [])];
        empRows.push({ member: m, kind: 'work', badges, rec });
        continue;
      }
      if (lv) { empRows.push({ member: m, kind: 'leave', badges: ['반차'], rec: null }); continue; }
      if (off) continue; // 주말·공휴일: 기록 없는 직원은 근무 대상이 아니므로 미체크로 세지 않는다
      empRows.push({ member: m, kind: 'miss', badges: ['미체크'], rec: null });
    }

    const st = { total: empRows.length, present: 0, direct: 0, directIn: 0, directOut: 0, leave: 0, half: 0, late: 0, miss: 0 };
    for (const r of empRows) {
      const has = (b: string) => r.badges.includes(b);
      if (r.kind === 'work') st.present++;
      if (has('직출')) { st.directIn++; st.direct++; }
      if (has('직퇴')) { st.directOut++; st.direct++; }
      if (has('연차')) st.leave++;
      if (has('반차')) st.half++;
      if (has('지각')) st.late++;
      if (has('미체크')) st.miss++;
    }
    const filtered = empRows.filter((r) => matchStatus(r, status));
    const offLabel = off ? (hol ? hol.name : weekend ? (dow === 6 ? '토요일' : '일요일') : '') : '';
    return { off, weekend, hol, offLabel, empRows, filtered, st, total: st.total };
  }, [date, dailyRecords, members, leaves, emp, status]);

  // ─── 월별 계산 ───
  //   · 기본 근무일 = 평일(월~금) · 법정공휴일 제외 · 오늘까지만(미래 날짜는 미체크로 세지 않는다)
  //   · 주말·공휴일이라도 실제 출근 기록이 있는 날은 그 달 근무일로 함께 집계한다(해당 근무자만 분모에 포함 · 기록 없는 팀원은 미체크 아님)
  const monthlyData = useMemo(() => {
    const todayS = kstDateStr(new Date());
    const allDays = datesOfMonth(month);
    const baseDays = allDays.filter((ds) => dowOf(ds) % 6 !== 0 && !holidayOf(ds) && ds <= todayS);
    const baseSet = new Set(baseDays);
    const recByKey: Record<string, AttendanceRecord> = {};
    for (const r of monthRecords) recByKey[`${r.user_id}|${r.work_date}`] = r;
    const extraSet = new Set<string>();
    for (const r of monthRecords) {
      const ds = r.work_date;
      if (!ds || baseSet.has(ds) || !ds.startsWith(month) || ds > todayS) continue;
      if (r.clock_in_at) extraSet.add(ds);
    }
    const extraDays = Array.from(extraSet).sort();
    const empRows = members.filter((m) => emp === '전체' || m.id === emp);
    const rows: MonthRow[] = empRows.map((m) => {
      let present = 0, direct = 0, late = 0, leave = 0, half = 0, miss = 0;
      for (const ds of baseDays) {
        const rec = recByKey[`${m.id}|${ds}`];
        const lv = leaveOfDay(leaves, m.id, ds);
        if (lv && lv.type !== '반차') { leave++; continue; }
        if (rec && rec.clock_in_at) {
          present++;
          if (rec.in_is_direct || rec.out_is_direct) direct++;
          if (isLateClockIn(rec.clock_in_at)) late++;
          if (lv && lv.type === '반차') half++;
        } else if (lv) {
          half++;
        } else {
          miss++;
        }
      }
      let denom = baseDays.length - leave;
      for (const ds of extraDays) {
        const rec = recByKey[`${m.id}|${ds}`];
        if (!rec || !rec.clock_in_at) continue;
        present++; denom++;
        if (rec.in_is_direct || rec.out_is_direct) direct++;
        if (isLateClockIn(rec.clock_in_at)) late++;
        const lv = leaveOfDay(leaves, m.id, ds);
        if (lv && lv.type === '반차') half++;
      }
      const rate = denom > 0 ? Math.round((present / denom) * 100) : 0;
      return { member: m, present, direct, late, leave, half, miss, denom, rate };
    });
    const workdays = baseDays.length + extraDays.length;
    const tot = { workdays, present: 0, direct: 0, late: 0, leave: 0, half: 0, miss: 0 };
    for (const r of rows) { tot.present += r.present; tot.direct += r.direct; tot.late += r.late; tot.leave += r.leave; tot.half += r.half; tot.miss += r.miss; }
    const denomSum = rows.reduce((a, r) => a + r.denom, 0);
    const totalRate = denomSum > 0 ? Math.round((tot.present / denomSum) * 100) : 0;
    return { workdays, baseWorkdays: baseDays.length, extraWorkdays: extraDays.length, rows, tot, denomSum, totalRate };
  }, [month, monthRecords, members, leaves, emp]);

  // 필터 칩(상태) — 글자 길이와 상관없이 같은 폭으로 칼각 정렬 (일별 탭에서만 · 직원은 검색 드롭다운)
  const chipRef = useUniformChips<HTMLDivElement>([phase, members.map((m) => m.id).join('|'), tab, emp, status, dailyData.off]);

  // ─── 날짜 · 월 이동 ───
  const goDate = (ds: string) => { setDate(ds); setMonth(ymOf(ds)); };
  const shiftDate = (n: number) => { const ds = isoAddDays(date, n); setDate(ds); setMonth(ymOf(ds)); };
  const setTabAndSync = (t: 'daily' | 'monthly') => { if (t === tab) return; if (t === 'monthly') setMonth(ymOf(date)); setTab(t); };

  // ─── CSV 다운로드 (실제 파일) ───
  const onCsv = () => {
    const who = emp === '전체' ? '전체 직원' : empLabel;
    if (tab === 'daily') {
      const rows: unknown[][] = [[
        '날짜', '직원명', '상태', '출근', '퇴근', '근무시간',
        '출근 위치', '출근 거리(m)', '출근 판정', '출근 직출', '퇴근 위치', '퇴근 거리(m)', '퇴근 판정', '퇴근 직퇴', '메모',
      ]];
      for (const r of dailyData.empRows) {
        const rec = r.rec;
        rows.push([
          date, r.member.name, r.badges.join(' '),
          rec && rec.clock_in_at ? kstHM(rec.clock_in_at) : '',
          rec && rec.clock_out_at ? kstHM(rec.clock_out_at) : '',
          durDisplay(rec?.clock_in_at, rec?.clock_out_at) === '—' ? '' : durDisplay(rec?.clock_in_at, rec?.clock_out_at),
          rec?.in_site_name || '', rec?.in_distance_m ?? '',
          rec ? (rec.in_distance_m != null ? (rec.in_distance_m <= 200 ? '200m 이내' : '200m 밖') : '판정 없음') : '',
          rec?.in_is_direct ? '직출' : '',
          rec?.out_site_name || '', rec?.out_distance_m ?? '',
          rec && rec.clock_out_at ? (rec.out_distance_m != null ? (rec.out_distance_m <= 200 ? '200m 이내' : '200m 밖') : '판정 없음') : '',
          rec?.out_is_direct ? '직퇴' : '',
          rec?.memo || '',
        ]);
      }
      downloadCsv(`출퇴근_일별_${date}_${who}.csv`, toCsv(rows));
      toast.success(`엑셀(CSV) 다운로드 — ${labelFull(date)} · ${who} · ${dailyData.empRows.length}명`);
    } else {
      const rows: unknown[][] = [['월', '직원명', '출근(일)', '직출·직퇴(건)', '지각(일)', '연차·반차(일)', '미체크(일)', '출근율(%)']];
      for (const r of monthlyData.rows) {
        rows.push([month, r.member.name, r.present, r.direct, r.late, r.leave + r.half, r.miss, r.denom > 0 ? r.rate : '']);
      }
      rows.push(['합계', `${monthlyData.rows.length}명`, monthlyData.tot.present, monthlyData.tot.direct, monthlyData.tot.late,
        monthlyData.tot.leave + monthlyData.tot.half, monthlyData.tot.miss, monthlyData.totalRate]);
      downloadCsv(`출퇴근_월별_${month}_${who}.csv`, toCsv(rows));
      toast.success(`엑셀(CSV) 다운로드 — ${ymLabel(month)} · ${who} · ${monthlyData.rows.length}명`);
    }
  };

  // ─── 렌더: 로딩 / 꺼진 회사 안내 ───
  if (phase === 'loading') {
    return (
      <div className="lf-att att-adm">
        <main className="att-adm-body att-adm-body-single"><div className="att-loading" role="status">불러오는 중…</div></main>
        <TabBar active="attendance" />
      </div>
    );
  }
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-att att-adm">
        <main className="att-adm-body att-adm-body-single">
          <section className="att-card att-notice" data-testid="att-disabled">
            <span className="att-notice-ic" aria-hidden="true">{AttClock(30)}</span>
            <h1>출퇴근 관리는 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="att-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘출퇴근 관리’ 애드온을 켜면 팀원 출근·퇴근 현황과 지도 핀 확인을 사용할 수 있어요.
              지금은 어떤 기록도 불러오거나 저장하지 않아요.
            </p>
            <Link href="/dashboard" className="att-btn-soft">대시보드로 돌아가기</Link>
          </section>
        </main>
        <TabBar active="attendance" />
      </div>
    );
  }

  const daily = tab === 'daily';
  const kpiCards: Kpi[] = daily
    ? (() => {
        const s = dailyData.st;
        const rate = dailyData.total ? Math.round((s.present / dailyData.total) * 100) : 0;
        return [
          { cls: 'k1', ico: AttArrowIn(17), lbl: '출근 완료', val: s.present, unit: `/ ${dailyData.total}명`, sub: `출근율 ${rate}%`, bar: rate },
          { cls: 'k2', ico: AttSwap(17), lbl: '직출·직퇴', val: s.direct, unit: '건', sub: `직출 ${s.directIn} · 직퇴 ${s.directOut}`, bar: dailyData.total ? (s.direct / dailyData.total) * 100 : 0 },
          { cls: 'k3', ico: AttCalendar(17), lbl: '연차·휴가', val: s.leave + s.half, unit: '명', sub: `연차 ${s.leave} · 반차 ${s.half}`, bar: dailyData.total ? ((s.leave + s.half) / dailyData.total) * 100 : 0 },
          { cls: 'k4', ico: AttAlert(17), lbl: '미체크·지각', val: s.late + s.miss, unit: '명', sub: `지각 ${s.late} · 미체크 ${s.miss}`, bar: dailyData.total ? ((s.late + s.miss) / dailyData.total) * 100 : 0 },
        ];
      })()
    : (() => {
        const t = monthlyData.tot;
        const n = monthlyData.rows.length;
        return [
          { cls: 'k1', ico: AttArrowIn(17), lbl: '출근 완료', val: t.present, unit: '일', sub: `출근율 ${monthlyData.totalRate}%`, bar: monthlyData.totalRate },
          { cls: 'k2', ico: AttSwap(17), lbl: '직출·직퇴', val: t.direct, unit: '건', sub: '직출·직퇴 기록 합계', bar: t.present ? (t.direct / t.present) * 100 : 0 },
          { cls: 'k3', ico: AttCalendar(17), lbl: '연차·휴가', val: t.leave + t.half, unit: '일', sub: `연차 ${t.leave} · 반차 ${t.half}`, bar: monthlyData.denomSum ? ((t.leave + t.half) / monthlyData.denomSum) * 100 : 0 },
          { cls: 'k4', ico: AttAlert(17), lbl: '미체크·지각', val: t.late + t.miss, unit: '일', sub: `지각 ${t.late} · 미체크 ${t.miss}`, bar: t.present ? ((t.late + t.miss) / t.present) * 100 : 0 },
        ];
      })();

  const kpiTitle = daily ? `${labelFull(date)} 기준` : `${ymLabel(month)} 누계`;
  const kpiScope = daily
    ? `${empLabel} · ${dailyData.total}명${dailyData.off ? ` · ${dailyData.offLabel} 근무 기록` : ''}`
    : `${empLabel} · ${monthlyData.rows.length}명 · 근무일 ${monthlyData.workdays}일${monthlyData.extraWorkdays ? `(휴일 출근 ${monthlyData.extraWorkdays}일 포함)` : ''}`;

  return (
    <div className="lf-att att-adm" data-att="admin">
      <header className="att-adm-top">
        <div>
          <h1 className="att-adm-h1">
            <PageTitleLogo size={24} className="att-adm-logo" /> 출퇴근 관리 <span className="att-addon-tag">애드온</span>
          </h1>
          <p className="att-adm-sub">직원 출근·퇴근 현황 — 위치 한 줄을 누르면 지도 핀으로 확인</p>
        </div>
        <div className="att-adm-topr">
          <Link href="/attendance" className="att-btn-soft is-sm" data-testid="att-go-my">내 출퇴근 →</Link>
        </div>
      </header>

      <main className="att-adm-body">
        <div className="kpi-scope">
          <b>{kpiTitle}</b>
          <span>{kpiScope}</span>
        </div>
        <div className="kpi-grid" data-testid="att-kpi">
          {kpiCards.map((k) => <KpiCard key={k.cls} k={k} />)}
        </div>

        <section className="att-card att-adm-tools" aria-label="조회 조건">
          <div className="tools-row1">
            <div className="seg" role="tablist" aria-label="보기 방식">
              <button type="button" role="tab" aria-selected={daily} data-adm-tab="daily" onClick={() => setTabAndSync('daily')}>일별</button>
              <button type="button" role="tab" aria-selected={!daily} data-adm-tab="monthly" onClick={() => setTabAndSync('monthly')}>월별</button>
            </div>

            {daily ? (
              <div className="adm-nav" data-testid="att-nav-daily">
                <button type="button" className="sq-btn" aria-label="이전 날짜" onClick={() => shiftDate(-1)}>{AttChevL(16)}</button>
                <label className="date-wrap" title="날짜 선택">
                  <span className="date-txt">{labelFull(date)}</span>
                  {dailyData.offLabel && (
                    <span className={`date-aux${dowOf(date) === 6 ? ' is-sat' : ' is-sun'}`} data-testid="att-off-tag" data-day-kind={dowOf(date) === 6 ? 'sat' : (dailyData.hol ? 'holiday' : 'sun')}>{dailyData.offLabel}</span>
                  )}
                  {AttCalendar(15)}
                  <input type="date" className="date-in" value={date} aria-label="조회 날짜"
                    onChange={(e) => { const v = e.target.value; if (/^\d{4}-\d{2}-\d{2}$/.test(v)) goDate(v); }} />
                </label>
                <button type="button" className="sq-btn" aria-label="다음 날짜" onClick={() => shiftDate(1)}>{AttChevR(16)}</button>
                <button type="button" className="mini-btn" onClick={() => { goDate(kstDateStr(new Date())); toast.info(`오늘(${labelFull(kstDateStr(new Date()))}) 기준으로 이동했어요`); }}>오늘</button>
              </div>
            ) : (
              <div className="adm-nav" data-testid="att-nav-monthly">
                <button type="button" className="sq-btn" aria-label="이전 달" onClick={() => setMonth(ymAdd(month, -1))}>{AttChevL(16)}</button>
                <span className="month-lbl">{ymLabel(month)}</span>
                <button type="button" className="sq-btn" aria-label="다음 달" onClick={() => setMonth(ymAdd(month, 1))}>{AttChevR(16)}</button>
              </div>
            )}
            <div className="tools-sp" />
          </div>

          <div className="filters" ref={chipRef}>
            <div className="frow">
              <span className="flbl" id="attLblEmp">직원</span>
              <div className={`emp-pick${empOpen ? ' open' : ''}`} ref={empRef}>
                <button
                  type="button" className={`emp-btn${emp !== '전체' ? ' on' : ''}`} id="attEmpBtn" ref={empBtnRef}
                  data-testid="att-emp-trigger" aria-haspopup="listbox" aria-expanded={empOpen} aria-labelledby="attLblEmp attEmpLbl"
                  onClick={() => setEmpOpen((o) => !o)}
                >
                  {emp !== '전체'
                    ? <span className="avatar av-sm" aria-hidden="true">{empLabel.slice(0, 1)}</span>
                    : <span className="emp-btn-ic" aria-hidden="true">{AttUsers(16)}</span>}
                  <span className="emp-btn-lbl" id="attEmpLbl" data-testid="att-emp-label">{empLabel}</span>
                  {AttChevD(15)}
                </button>
                {empOpen && (
                  <div className="emp-pop" data-testid="att-emp-panel">
                    <div className="emp-search">
                      {AttSearch(14)}
                      <input
                        ref={empSearchRef} className="emp-search-in" type="text" placeholder="직원 이름 검색"
                        aria-label="직원 이름 검색" autoComplete="off" value={empQuery} data-testid="att-emp-search"
                        onChange={(e) => setEmpQuery(e.target.value)}
                      />
                    </div>
                    <div className="emp-list" role="listbox" aria-labelledby="attLblEmp" data-testid="att-emp-list">
                      {!empQuery.trim() && (
                        <button
                          type="button" role="option" aria-selected={emp === '전체'}
                          className={`emp-opt${emp === '전체' ? ' on' : ''}`} data-emp="전체" data-testid="att-emp-opt-all"
                          onClick={() => pickEmp('전체')}
                        >
                          <span className="emp-opt-ic" aria-hidden="true">{AttUsers(15)}</span>
                          <span className="emp-opt-txt"><b>전체 직원</b><span>{empOptions.length}명</span></span>
                        </button>
                      )}
                      {empShown.map((m) => (
                        <button
                          key={m.id} type="button" role="option" aria-selected={emp === m.id}
                          className={`emp-opt${emp === m.id ? ' on' : ''}`} data-emp={m.name} data-emp-key={m.id} data-testid={`att-emp-opt-${m.id}`}
                          onClick={() => pickEmp(m.id)}
                        >
                          <span className="avatar av-sm" aria-hidden="true">{m.name.slice(0, 1) || '?'}</span>
                          <span className="emp-opt-txt"><b>{m.name || '이름 없음'}</b><span>{roleLabel(m.role)}</span></span>
                        </button>
                      ))}
                      {empShown.length === 0 && (
                        <div className="emp-none" data-testid="att-emp-none">‘{empQuery.trim()}’ 이름의 직원이 없어요</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
            {daily && (
              <div className="frow">
                <span className="flbl">상태</span>
                <div className="chips" role="group" aria-label="상태 필터" data-testid="att-status-chips">
                  {STATUSES.map((s) => (
                    <button key={s} type="button" className="chip" data-status={s} aria-pressed={status === s} onClick={() => setStatus(s)}>{s}</button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="tools-row2">
            <span className="result-count" data-testid="att-count">
              {daily ? (
                <>
                  표시 <b>{dailyData.filtered.length}명</b> · 전체 {dailyData.total}명{status !== '전체' ? <> · 상태 <b>{status}</b></> : null}
                  {dailyData.off ? <> · <b>{dailyData.offLabel}</b> 근무 기록</> : null}
                </>
              ) : (
                <><b>{ymLabel(month)}</b> 누계 · {monthlyData.rows.length}명 · 직원 필터만 적용</>
              )}
            </span>
            <button type="button" className="btn-csv" onClick={onCsv} data-testid="att-csv">{AttDownload(16)}엑셀(CSV) 다운로드</button>
          </div>
        </section>

        {daily ? (
          <section aria-label="일별 출퇴근 현황" style={{ marginTop: 14 }}>
            {dailyLoading && !dailyRecords.length ? (
              <div className="att-card att-loading-inline" role="status">불러오는 중…</div>
            ) : dailyData.filtered.length === 0 && dailyData.off && dailyData.empRows.length === 0 && status === '전체' ? (
              <div className="att-card empty-state" data-testid="att-daily-offempty">
                <span className="empty-ico" aria-hidden="true">{AttCalendar(30)}</span>
                <div className="empty-title">{dailyData.offLabel} · 출근 기록이 없어요</div>
                <div className="empty-sub">{labelFull(date)}에는 아직 출근 기록이 없어요. 주말·공휴일에도 출근 기록이 있으면 이 화면에 그대로 표시돼요.</div>
              </div>
            ) : dailyData.filtered.length === 0 ? (
              <div className="att-card empty-state" data-testid="att-daily-empty">
                <span className="empty-ico" aria-hidden="true">{AttSearch(30)}</span>
                <div className="empty-title">조건에 맞는 기록이 없어요</div>
                <div className="empty-sub">직원이나 상태 필터를 바꿔 보세요.</div>
                <button type="button" className="att-btn-soft is-sm" onClick={() => { pickEmp('전체'); setStatus('전체'); toast.info('필터를 초기화했어요'); }}>필터 초기화</button>
              </div>
            ) : (
              <>
                <div className="tbl-wrap att-card" data-testid="att-daily-table">
                  <table className="att-tbl">
                    <thead>
                      <tr><th>직원명</th><th>출근</th><th>퇴근</th><th>근무시간</th><th>상태</th><th className="th-act">관리</th></tr>
                    </thead>
                    <tbody>
                      {dailyData.filtered.map((r) => {
                        const rec = r.rec;
                        const dur = durDisplay(rec?.clock_in_at, rec?.clock_out_at);
                        return (
                          <tr key={r.member.id} data-row-user={r.member.id}>
                            <td><Who m={r.member} /></td>
                            <td>
                              {rec && rec.clock_in_at ? (
                                <>
                                  <div className="cell-time">{kstHM(rec.clock_in_at)}</div>
                                  <LocLine
                                    pin="in" time={null} k={undefined}
                                    siteName={rec.in_site_name} dist={rec.in_distance_m} direct={rec.in_is_direct}
                                    ariaLabel={`${r.member.name} 출근 ${kstHM(rec.clock_in_at)} ${rec.in_site_name || '현장 미매칭'} ${rec.in_distance_m ?? ''}m — 지도로 보기`}
                                    onOpen={() => openMap(labelFull(date), rec, 'in')}
                                  />
                                </>
                              ) : <span className="cell-dash">—</span>}
                            </td>
                            <td>
                              {rec && rec.clock_out_at ? (
                                <>
                                  <div className="cell-time">{kstHM(rec.clock_out_at)}</div>
                                  <LocLine
                                    pin="out" time={null} k={undefined}
                                    siteName={rec.out_site_name} dist={rec.out_distance_m} direct={rec.out_is_direct}
                                    ariaLabel={`${r.member.name} 퇴근 ${kstHM(rec.clock_out_at)} ${rec.out_site_name || '현장 미매칭'} ${rec.out_distance_m ?? ''}m — 지도로 보기`}
                                    onOpen={() => openMap(labelFull(date), rec, 'out')}
                                  />
                                </>
                              ) : <span className="cell-dash">—</span>}
                            </td>
                            <td><span className="dur">{dur}</span></td>
                            <td><div className="badges"><Badges list={r.badges} /></div></td>
                            <td className="td-act">
                              {rec ? (
                                <button
                                  type="button" className="lf-delbtn" data-testid={`att-del-${rec.id}`}
                                  aria-label={`${r.member.name} ${labelFull(date)} 출퇴근 기록 삭제`}
                                  onClick={() => askDeleteRecord(r.member, rec)}
                                >
                                  {AttTrash(14)}<span>삭제</span>
                                </button>
                              ) : <span className="cell-dash">—</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="m-list att-m-list" data-testid="att-daily-cards">
                  {dailyData.filtered.map((r) => {
                    const rec = r.rec;
                    const dur = durDisplay(rec?.clock_in_at, rec?.clock_out_at);
                    return (
                      <div className="m-card" key={r.member.id}>
                        <div className="m-card-head">
                          <Who m={r.member} />
                          <div className="badges"><Badges list={r.badges} /></div>
                        </div>
                        <div className="m-card-lines">
                          <div className="m-line">
                            <span className="m-line-k">출근</span>
                            {rec && rec.clock_in_at ? (
                              <>
                                <span className="m-line-t">{kstHM(rec.clock_in_at)}</span>
                                <LocLine
                                  pin="in" siteName={rec.in_site_name} dist={rec.in_distance_m} direct={rec.in_is_direct}
                                  onOpen={() => openMap(labelFull(date), rec, 'in')}
                                />
                              </>
                            ) : <span className="m-line-t dim">기록 없음</span>}
                          </div>
                          <div className="m-line">
                            <span className="m-line-k k-out">퇴근</span>
                            {rec && rec.clock_out_at ? (
                              <>
                                <span className="m-line-t">{kstHM(rec.clock_out_at)}</span>
                                <LocLine
                                  pin="out" siteName={rec.out_site_name} dist={rec.out_distance_m} direct={rec.out_is_direct}
                                  onOpen={() => openMap(labelFull(date), rec, 'out')}
                                />
                              </>
                            ) : <span className="m-line-t dim">기록 없음</span>}
                          </div>
                        </div>
                        <div className="m-card-foot">
                          <span>근무시간</span><b>{dur}</b>
                          {rec && (
                            <button
                              type="button" className="lf-delbtn" data-testid={`att-del-m-${rec.id}`}
                              aria-label={`${r.member.name} ${labelFull(date)} 출퇴근 기록 삭제`}
                              onClick={() => askDeleteRecord(r.member, rec)}
                            >
                              {AttTrash(14)}<span>삭제</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        ) : (
          <section aria-label="월별 요약" style={{ marginTop: 14 }}>
            {monthLoading && !monthRecords.length ? (
              <div className="att-card att-loading-inline" role="status">불러오는 중…</div>
            ) : (
              <>
                <div className="tbl-wrap att-card" data-testid="att-monthly-table">
                  <table className="att-tbl m-tbl">
                    <thead>
                      <tr>
                        <th>직원명</th>
                        <th className="num">출근</th><th className="num">직출·직퇴</th><th className="num">지각</th>
                        <th className="num">연차·반차</th><th className="num">미체크</th><th>출근율</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyData.rows.map((r) => {
                        const lv = r.leave + r.half;
                        return (
                          <tr key={r.member.id}>
                            <td><Who m={r.member} /></td>
                            <td className={`num${r.present ? '' : ' zero'}`}>{r.present}</td>
                            <td className={`num${r.direct ? '' : ' zero'}`}>{r.direct}</td>
                            <td className={`num${r.late ? '' : ' zero'}`}>{r.late}</td>
                            <td className={`num${lv ? '' : ' zero'}`}>{lv}</td>
                            <td className={`num${r.miss ? '' : ' zero'}`}>{r.miss}</td>
                            <td>
                              {r.denom > 0 ? (
                                <div className={`rate${r.rate < 90 ? ' low' : ''}`}>
                                  <b>{r.rate}%</b>
                                  <span className="rate-bar"><i style={{ width: `${Math.min(100, r.rate)}%` }} /></span>
                                </div>
                              ) : <span className="cell-dash">—</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">전체 {monthlyData.rows.length}명</th>
                        <td className="num">{monthlyData.tot.present}</td>
                        <td className="num">{monthlyData.tot.direct}</td>
                        <td className="num">{monthlyData.tot.late}</td>
                        <td className="num">{monthlyData.tot.leave + monthlyData.tot.half}</td>
                        <td className="num">{monthlyData.tot.miss}</td>
                        <td>
                          <div className={`rate${monthlyData.totalRate < 90 ? ' low' : ''}`}>
                            <b>{monthlyData.totalRate}%</b>
                            <span className="rate-bar"><i style={{ width: `${Math.min(100, monthlyData.totalRate)}%` }} /></span>
                          </div>
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="msum-list att-m-list" data-testid="att-monthly-cards">
                  {monthlyData.rows.map((r) => {
                    const lv = r.leave + r.half;
                    return (
                      <div className="m-card msum-card" key={r.member.id}>
                        <div className="msum-head"><Who m={r.member} /></div>
                        <div className="msum-grid">
                          <div className="msum-cell"><b>{r.present}일</b><span>출근</span></div>
                          <div className="msum-cell"><b>{r.direct}건</b><span>직출·직퇴</span></div>
                          <div className="msum-cell"><b>{r.late}일</b><span>지각</span></div>
                          <div className="msum-cell"><b>{lv}일</b><span>연차·반차</span></div>
                          <div className="msum-cell"><b>{r.miss}일</b><span>미체크</span></div>
                          <div className="msum-cell rate-cell"><b>{r.denom > 0 ? `${r.rate}%` : '—'}</b><span>출근율</span></div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        )}

        <p className="att-foot-note">
          지각 기준 08:30 (KST) · 현장 반경 200m 이내 인정 · 연차·휴가는 승인된 휴가 신청(leave_requests)과 자동 연동 · 미래 날짜는 월별 집계에서 제외
        </p>
      </main>

      {modal && (
        <AttendanceMapModal group={modal.group} initialPin={modal.pin} onClose={() => setModal(null)} />
      )}
      <TabBar active="attendance" />
    </div>
  );
}
