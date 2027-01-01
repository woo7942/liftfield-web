'use client';

// app/attendance/page.tsx
// ─────────────────────────────────────────────────────────────
// 출퇴근 관리 애드온 — 팀원용 (/attendance)
//   · 회사 스위치 companies.feature_flags.addons.attendance === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사가 URL 로 직접 열면 안내 화면만 보여 주고 데이터 쓰기를 하지 않는다
//   · 실시간 시계(KST) · 상태 배지(출근 전/근무 중/퇴근 완료) · 큰 출근하기/퇴근하기 버튼
//     → 브라우저 GPS → 가장 가까운 현장 자동 매칭(좌표 있는 현장) → 카카오 지오코더 주소 변환
//     → attendance_records 저장(RLS: 본인·같은 회사·애드온 ON 회사만)
//   · 직출/직퇴 토글 · 한 줄 메모(40자)
//   · 최근 7일 기록 — 위치는 한 줄(주소·현장명+거리)만, 누르면 미니 카카오지도 핀 모달
//   · 지각 기준 08:30 · 현장 반경 200m
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useToast } from '@/components/ui/UiFeedbackProvider';
import { holidayOf } from '@/lib/korean-holidays';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import {
  ATT_RADIUS_M, WD_KO, badgeCls, computeDayBadges, dowOf, durDisplay, durMinutes, isoAddDays, kstDateStr, kstHMS, kstHM, kstParts,
  labelShort, leaveOfDay, pad2, type AttendanceRecord, type LeaveLite,
} from '@/lib/attendance';
import {
  addressFallback, getCurrentPosition, nearestSite, normalizeSiteRow, pinFromRecord, reverseGeocode,
  type SiteCoordMap, type SiteLite,
} from '@/lib/attendanceGeo';
import AttendanceMapModal, { type AttMapGroup } from '@/components/attendance/AttendanceMapModal';
import { Badges, LocLine } from '@/components/attendance/parts';

interface Me { uid: string; name: string; team: string; role: string; companyId: string }
type Stage = 'before' | 'working' | 'done';

// ─── 아이콘 (시안 common.js 그대로 · 인라인 SVG) ───
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
const Icon = {
  arrowIn: (s = 24) => (<svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 3.6v9M6.4 9.2 10 12.8l3.6-3.6M4.5 16.4h11" /></svg>),
  arrowOut: (s = 24) => (<svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M10 12.4v-9M6.4 6.8 10 3.2l3.6 3.6M4.5 16.4h11" /></svg>),
  check: (s = 24) => (<svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><path d="M4.5 10.5 8 14l7.5-7.5" /></svg>),
  clock: (s = 28) => (<svg width={s} height={s} viewBox="0 0 20 20" {...S} aria-hidden="true"><circle cx="10" cy="10" r="6.5" /><path d="M10 6.3V10l2.4 1.6" /></svg>),
};

function AttTopbar({ me }: { me: Me | null }) {
  return (
    <header className="att-top">
      <div className="att-top-in">
        <div className="att-brand">
          <PageTitleLogo size={30} className="att-logo" />
          <span className="att-brandname">LiftField</span>
          <span className="att-sep" aria-hidden="true" />
          <span className="att-pagename">출퇴근</span>
          <span className="att-addon-tag">애드온</span>
        </div>
        <div className="att-top-space" />
        {me && (
          <span className="att-userchip">
            <span className="att-avatar" aria-hidden="true">{me.name.slice(0, 1) || '팀'}</span>
            <span className="att-usertxt">
              <b>{me.name || '팀원'}</b>
              <i>{[me.team, me.role === 'admin' ? '관리자' : '팀원'].filter(Boolean).join(' · ')}</i>
            </span>
          </span>
        )}
      </div>
    </header>
  );
}

function attDbError(error: any): string {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === '23505' || /duplicate key/i.test(msg)) return '이미 오늘 출근 기록이 있어요. 화면을 새로고침하면 이어서 볼 수 있어요.';
  if (code === '42501' || /row-level security/i.test(msg)) return '이 회사는 출퇴근 관리 애드온이 꺼져 있거나 권한이 없어 저장할 수 없어요. 관리자에게 문의해 주세요.';
  return '기록을 저장하지 못했어요: ' + (msg || '알 수 없는 오류');
}

export default function AttendancePage() {
  const router = useRouter();
  const toast = useToast();
  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());
  const [today, setToday] = useState<AttendanceRecord | null>(null);
  const [recentRecs, setRecentRecs] = useState<AttendanceRecord[]>([]);
  const [leaves, setLeaves] = useState<LeaveLite[]>([]);
  const [sites, setSites] = useState<SiteLite[]>([]);
  const [dirIn, setDirIn] = useState(false);
  const [dirOut, setDirOut] = useState(false);
  const [memo, setMemo] = useState('');
  const [busy, setBusy] = useState<null | 'in' | 'out'>(null);
  const [gpsErr, setGpsErr] = useState('');
  const [lastNearest, setLastNearest] = useState<string | null>(null);
  const [modal, setModal] = useState<{ group: AttMapGroup; pin: 'in' | 'out' } | null>(null);

  // 1초 시계
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const loadAll = useCallback(async (info: Me) => {
    const todayStr = kstDateStr(new Date());
    const from = isoAddDays(todayStr, -6);
    const [recRes, siteRes, leaveRes] = await Promise.all([
      supabase.from('attendance_records').select('*')
        .eq('company_id', info.companyId).eq('user_id', info.uid)
        .gte('work_date', from).lte('work_date', todayStr)
        .order('work_date', { ascending: false }),
      supabase.from('sites').select('id, name, site_name, address, lat, lng').eq('company_id', info.companyId),
      supabase.from('leave_requests').select('id, user_id, type, start_date, end_date, status')
        .eq('company_id', info.companyId).eq('user_id', info.uid),
    ]);
    if (recRes.error) {
      console.warn('[attendance] 기록 조회 실패', recRes.error);
      toast.error('출퇴근 기록을 불러오지 못했어요: ' + recRes.error.message);
    }
    const rows = ((recRes.data || []) as AttendanceRecord[]);
    setToday(rows.find((r) => r.work_date === todayStr) || null);
    setRecentRecs(rows.filter((r) => r.work_date !== todayStr));
    const sl = ((siteRes.data || []) as any[]).map(normalizeSiteRow).filter(Boolean) as SiteLite[];
    setSites(sl);
    setLeaves(((leaveRes.data || []) as any[]).filter((l) => l && l.status === 'approved') as LeaveLite[]);
  }, [toast]);

  // 인증 + 회사 스위치(addons.attendance) 확인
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
      let on = false;
      try {
        const { data: co } = await supabase.from('companies').select('feature_flags').eq('id', u.company_id).maybeSingle();
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.attendance === true;
      } catch { on = false; }
      const info: Me = {
        uid, name: u.name || '', team: u.team || '', role: u.role || 'member',
        companyId: String(u.company_id),
      };
      setMe(info);
      if (!on) { setPhase('noflag'); return; }
      setPhase('ready');
      await loadAll(info);
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const todayStr = kstDateStr(now);
  const tp = kstParts(now);
  const stage: Stage = today?.clock_in_at ? (today.clock_out_at ? 'done' : 'working') : 'before';
  const siteCoords = useMemo<SiteCoordMap>(() => {
    const m: SiteCoordMap = {};
    for (const s of sites) m[s.id] = { lat: s.lat, lng: s.lng, address: s.address };
    return m;
  }, [sites]);

  const openMap = useCallback((dateLabel: string, recs: { in?: AttendanceRecord | null; out?: AttendanceRecord | null }, pin: 'in' | 'out') => {
    const inPin = recs.in ? pinFromRecord(recs.in, 'in', siteCoords, recs.in.clock_in_at ? kstHM(recs.in.clock_in_at) : null) : null;
    const outPin = recs.out ? pinFromRecord(recs.out, 'out', siteCoords, recs.out.clock_out_at ? kstHM(recs.out.clock_out_at) : null) : null;
    if (!inPin && !outPin) return;
    setModal({ group: { dateLabel, in: inPin, out: outPin }, pin });
  }, [siteCoords]);

  const onPressCheck = async () => {
    if (busy || !me || stage === 'done') return;
    const dir: 'in' | 'out' = stage === 'before' ? 'in' : 'out';
    setGpsErr('');
    setBusy(dir);
    try {
      const pos = await getCurrentPosition();
      const n = nearestSite(sites, pos.lat, pos.lng);
      setLastNearest(n ? `${n.site.name} · ${n.distanceM}m` : null);
      const rev = await reverseGeocode(pos.lat, pos.lng).catch(() => null);
      const addr = rev || addressFallback(pos.lat, pos.lng, n?.site.address);
      const nowIso = new Date().toISOString();
      const memoTrim = memo.trim().slice(0, 40);
      const lat = Number(pos.lat.toFixed(6));
      const lng = Number(pos.lng.toFixed(6));
      const acc = Math.round(pos.accuracy);
      if (dir === 'in') {
        const payload = {
          company_id: me.companyId, user_id: me.uid, work_date: kstDateStr(new Date()),
          clock_in_at: nowIso,
          in_lat: lat, in_lng: lng, in_accuracy: acc, in_address: addr,
          in_site_id: n?.site.id ?? null, in_site_name: n?.site.name ?? null,
          in_distance_m: n ? n.distanceM : null, in_is_direct: dirIn,
          memo: memoTrim || null,
        };
        const { data, error } = await supabase.from('attendance_records').insert(payload).select('*').single();
        if (error) throw new Error(attDbError(error));
        const row = data as AttendanceRecord;
        setToday(row);
        setMemo('');
        toast.success(`출근 기록 완료 · ${kstHM(row.clock_in_at || nowIso)} · ${n ? `${n.site.name} ${n.distanceM}m` : '현장 미매칭'}`);
      } else {
        if (!today?.id) throw new Error('출근 기록을 찾지 못했어요. 화면을 새로고침한 뒤 다시 시도해 주세요.');
        const patch: Record<string, unknown> = {
          clock_out_at: nowIso,
          out_lat: lat, out_lng: lng, out_accuracy: acc, out_address: addr,
          out_site_id: n?.site.id ?? null, out_site_name: n?.site.name ?? null,
          out_distance_m: n ? n.distanceM : null, out_is_direct: dirOut,
        };
        if (memoTrim) patch.memo = memoTrim;
        const { data, error } = await supabase.from('attendance_records').update(patch)
          .eq('id', today.id).eq('user_id', me.uid).select('*').single();
        if (error) throw new Error(attDbError(error));
        const row = data as AttendanceRecord;
        setToday(row);
        if (memoTrim) setMemo('');
        toast.success(`퇴근 기록 완료 · ${kstHM(row.clock_out_at || nowIso)} · ${n ? `${n.site.name} ${n.distanceM}m` : '현장 미매칭'}`);
      }
    } catch (e: any) {
      const msg = e && typeof e.message === 'string' && e.message
        ? e.message
        : '기록을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
      setGpsErr(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  // ─── 렌더: 로딩 / 꺼진 회사 안내 ───
  if (phase === 'loading') {
    return (
      <div className="lf-att att-emp">
        <AttTopbar me={me} />
        <main className="att-emp-wrap att-emp-wrap-single">
          <div className="att-loading" role="status">불러오는 중…</div>
        </main>
        <TabBar active="attendance" />
      </div>
    );
  }
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-att att-emp">
        <AttTopbar me={me} />
        <main className="att-emp-wrap att-emp-wrap-single">
          <section className="att-card att-notice" data-testid="att-disabled">
            <span className="att-notice-ic" aria-hidden="true">{Icon.clock(30)}</span>
            <h1>출퇴근 관리는 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="att-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘출퇴근 관리’ 애드온을 켜면 팀원은 출근·퇴근 기록을,
              관리자는 팀원 현황을 볼 수 있어요. 지금은 아무 기록도 저장되지 않아요.
            </p>
            <button type="button" className="att-btn-soft" onClick={() => router.push(me?.role === 'admin' ? '/dashboard' : '/work')}>
              홈으로 돌아가기
            </button>
          </section>
        </main>
        <TabBar active="attendance" />
      </div>
    );
  }

  // ─── 오늘 계산 ───
  const leaveToday = leaveOfDay(leaves, me.uid, todayStr);
  const todayBadges = today?.clock_in_at
    ? [...computeDayBadges({ clockInAt: today.clock_in_at, clockOutAt: today.clock_out_at, inIsDirect: today.in_is_direct, outIsDirect: today.out_is_direct }),
       ...(leaveToday && leaveToday.type === '반차' ? ['반차'] : [])]
    : [];
  const elapsedMin = stage === 'working' && today?.clock_in_at ? Math.max(0, durMinutes(today.clock_in_at, now.toISOString())) : 0;
  const totalDur = stage === 'done' ? durMinutes(today?.clock_in_at, today?.clock_out_at) : 0;
  const totalDurTxt = durDisplay(today?.clock_in_at, today?.clock_out_at);
  const dateTitle = `${tp.y}년 ${tp.m}월 ${tp.d}일 ${WD_KO[tp.dow]}요일`;
  const statusTxt = stage === 'before' ? '출근 전' : stage === 'working' ? '근무 중' : '퇴근 완료';
  const statusCls = stage === 'before' ? 'st-before' : stage === 'working' ? 'st-working' : 'st-done';

  // 최근 7일(어제 ~ 6일 전) — 최신 → 과거
  const historyDays = Array.from({ length: 6 }, (_, i) => isoAddDays(todayStr, -(i + 1)));
  const oldest = historyDays[historyDays.length - 1];

  const btnLabel = busy === 'in' ? '위치 확인 중…' : busy === 'out' ? '위치 확인 중…' : stage === 'before' ? '출근하기' : stage === 'working' ? '퇴근하기' : '오늘 근무 완료';
  const btnCls = busy ? ' is-busy' : stage === 'working' ? ' is-leave' : stage === 'done' ? ' is-done' : '';
  const btnSub = busy
    ? 'GPS 위치를 확인하고 있어요'
    : stage === 'before'
      ? (dirIn ? '직출 · 현장으로 바로 출근' : (lastNearest || '현재 위치로 자동 기록'))
      : stage === 'working'
        ? (dirOut ? '직퇴 · 현장에서 바로 퇴근' : (lastNearest || '현재 위치로 자동 기록'))
        : `${kstHM(today?.clock_in_at || '')} ~ ${kstHM(today?.clock_out_at || '')} · ${totalDurTxt}`;

  const renderLoc = (pin: 'in' | 'out', rec: AttendanceRecord, k?: string, time?: string | null) => (
    <LocLine
      pin={pin}
      k={k}
      time={time}
      siteName={pin === 'in' ? rec.in_site_name : rec.out_site_name}
      dist={pin === 'in' ? rec.in_distance_m : rec.out_distance_m}
      direct={pin === 'in' ? rec.in_is_direct : rec.out_is_direct}
      onOpen={() => openMap(`${tp.y}년 ${tp.m}월 ${tp.d}일 ${WD_KO[tp.dow]}요일 · 오늘`, { in: rec, out: rec }, pin)}
    />
  );

  // 오늘 기록 슬롯
  const todayRecs = (
    <>
      {stage === 'before' ? (
        <>
          <div className="trec empty"><span className="trec-k">출근</span><span className="trec-empty-txt">아직 기록 없음</span></div>
          <div className="trec empty"><span className="trec-k">퇴근</span><span className="trec-empty-txt">출근하면 기록할 수 있어요</span></div>
        </>
      ) : (
        <>
          <div className="trec">
            <span className="trec-k">출근</span>
            <div className="trec-body">
              <b className="trec-t">{kstHM(today!.clock_in_at!)}</b>
              {renderLoc('in', today!)}
              {today!.memo ? <span className="trec-memo">메모 · {today!.memo}</span> : null}
            </div>
          </div>
          <div className="trec t-out">
            <span className="trec-k">퇴근</span>
            <div className="trec-body">
              {today!.clock_out_at ? (
                <>
                  <b className="trec-t">{kstHM(today!.clock_out_at)}</b>
                  {renderLoc('out', today!)}
                </>
              ) : (
                <span className="trec-empty-txt">근무 중 — 아직 퇴근 전</span>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );

  const recentRow = (ds: string) => {
    const wd = WD_KO[dowOf(ds)];
    const head = <div className="rec-date"><b>{labelShort(ds)}</b><span>{wd}</span></div>;
    const rec = recentRecs.find((r) => r.work_date === ds) || null;
    const leave = leaveOfDay(leaves, me.uid, ds);
    const hol = holidayOf(ds);
    const weekend = dowOf(ds) % 6 === 0;
    const dateLabel = `${Number(ds.slice(0, 4))}년 ${Number(ds.slice(5, 7))}월 ${Number(ds.slice(8, 10))}일 ${wd}요일`;

    if (!rec && !leave && (weekend || hol)) {
      return (
        <li key={ds} className="rec is-off">
          {head}
          <div className="rec-body">
            <div className="rec-badges"><Badges list={['휴무']} /></div>
            <span className="rec-off-txt">{hol ? `${hol.name} · 휴무` : '주말 · 휴무'}</span>
          </div>
        </li>
      );
    }
    if (leave && !rec && leave.type !== '반차') {
      return (
        <li key={ds} className="rec">
          {head}
          <div className="rec-body">
            <div className="rec-badges"><Badges list={['연차']} /></div>
            <span className="rec-off-txt">휴가일 — 미체크 대신 연차로 표시</span>
          </div>
        </li>
      );
    }
    if (rec && rec.clock_in_at) {
      const badges = [...computeDayBadges({ clockInAt: rec.clock_in_at, clockOutAt: rec.clock_out_at, inIsDirect: rec.in_is_direct, outIsDirect: rec.out_is_direct }),
        ...(leave && leave.type === '반차' ? ['반차'] : [])];
      return (
        <li key={ds} className="rec">
          {head}
          <div className="rec-body">
            <div className="rec-badges"><Badges list={badges} /></div>
            <LocLine
              pin="in" k="출근" time={kstHM(rec.clock_in_at)} siteName={rec.in_site_name} dist={rec.in_distance_m} direct={rec.in_is_direct}
              onOpen={() => openMap(dateLabel, { in: rec, out: rec }, 'in')}
            />
            {rec.clock_out_at ? (
              <LocLine
                pin="out" k="퇴근" time={kstHM(rec.clock_out_at)} siteName={rec.out_site_name} dist={rec.out_distance_m} direct={rec.out_is_direct}
                onOpen={() => openMap(dateLabel, { in: rec, out: rec }, 'out')}
              />
            ) : (
              <span className="rec-off-txt">근무 중 — 퇴근 기록 전</span>
            )}
            {rec.memo ? <span className="rec-memo">메모 · {rec.memo}</span> : null}
          </div>
        </li>
      );
    }
    return (
      <li key={ds} className="rec">
        {head}
        <div className="rec-body">
          <div className="rec-badges"><Badges list={[leave && leave.type === '반차' ? '반차' : '미체크']} /></div>
          <span className="rec-off-txt">{leave && leave.type === '반차' ? '반차 — 출퇴근 기록 없음' : '출퇴근 기록 없음'}</span>
        </div>
      </li>
    );
  };

  return (
    <div className="lf-att att-emp" data-att="employee">
      <AttTopbar me={me} />
      <main className="att-emp-wrap">
        <div className="emp-grid">
          <section className="att-card today-card" aria-labelledby="att-today-title">
            <div className="today-head">
              <div>
                <span className="eyebrow">오늘</span>
                <h1 className="today-date" id="att-today-title">{dateTitle}</h1>
              </div>
              <span className={`status-badge ${statusCls}`} data-stage={stage}>
                <span className="sdot" aria-hidden="true" /><span>{statusTxt}</span>
              </span>
            </div>

            <div className="clock-row">
              <div className="clock" data-testid="att-clock">{kstHMS(now)}</div>
              <span className="clock-note">실시간 · 한국시간(KST)</span>
              {stage === 'working' && (
                <span className="clock-note work-elapsed">근무 {Math.floor(elapsedMin / 60)}시간 {pad2(elapsedMin % 60)}분</span>
              )}
            </div>

            <div className="today-recs">{todayRecs}</div>

            {gpsErr && (
              <div className="att-alert" role="alert" data-testid="att-gps-error">
                <span className="att-alert-ic" aria-hidden="true">!</span>
                <span>{gpsErr}</span>
              </div>
            )}

            <button
              type="button"
              className={`big-btn${btnCls}`}
              data-mode={stage === 'before' ? 'in' : stage === 'working' ? 'out' : 'done'}
              disabled={busy !== null || stage === 'done'}
              onClick={onPressCheck}
              data-testid="att-check-btn"
            >
              <span className="big-ico" aria-hidden="true">
                {stage === 'before' ? Icon.arrowIn(24) : stage === 'working' ? Icon.arrowOut(24) : Icon.check(24)}
              </span>
              <span className="big-txt"><b>{btnLabel}</b><i>{btnSub}</i></span>
            </button>

            <div className="tg-row">
              <button
                type="button" className="tg" aria-pressed={dirIn} disabled={stage !== 'before' || busy !== null}
                onClick={() => setDirIn((v) => !v)} data-testid="att-tg-in"
              >
                <span className="tg-box" aria-hidden="true" />
                <span className="tg-txt"><b>직출</b><i>현장으로 바로 출근</i></span>
              </button>
              <button
                type="button" className="tg" aria-pressed={dirOut} disabled={stage !== 'working' || busy !== null}
                onClick={() => setDirOut((v) => !v)} data-testid="att-tg-out"
              >
                <span className="tg-box" aria-hidden="true" />
                <span className="tg-txt"><b>직퇴</b><i>현장에서 바로 퇴근</i></span>
              </button>
            </div>

            <div className="memo-box">
              <label className="field-lbl" htmlFor="att-memo">메모 <span className="opt">(선택 · 기록에 함께 저장)</span></label>
              <div className="memo-wrap">
                <input
                  className="memo-in" id="att-memo" type="text" maxLength={40} autoComplete="off"
                  placeholder="한 줄 메모 — 예: 교하 911동 점검 후 직퇴"
                  value={memo}
                  disabled={stage === 'done'}
                  onChange={(e) => setMemo(e.target.value.slice(0, 40))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !busy && stage !== 'done') { e.preventDefault(); onPressCheck(); } }}
                />
                <span className="memo-cnt">{memo.length}/40</span>
              </div>
            </div>

            {stage === 'done' && (
              <div className="done-box" data-testid="att-done-box">
                <span>오늘 근무 완료 · {kstHM(today?.clock_in_at || '')} ~ {kstHM(today?.clock_out_at || '')} ({totalDurTxt})</span>
              </div>
            )}
            <p className="att-foot-note">지각 기준 08:30 · 현장 반경 200m 이내 인정 · 위치는 한 줄만, 누르면 지도 핀</p>
          </section>

          <section className="att-card recent-card" aria-labelledby="att-recent-title">
            <div className="recent-head">
              <div>
                <h2 id="att-recent-title">최근 7일 기록</h2>
                <p className="recent-sub">위치 줄을 누르면 미니 지도 핀으로 정확한 위치를 볼 수 있어요</p>
              </div>
              <span className="recent-range">{oldest.replace(/-/g, '.')} – {todayStr.replace(/-/g, '.')}</span>
            </div>
            <ul className="rec-list" data-testid="att-recent-list">
              <li className="rec is-today">
                <div className="rec-date"><b>{labelShort(todayStr)}</b><span>{WD_KO[tp.dow]} · 오늘</span></div>
                <div className="rec-body">
                  {stage === 'before' ? (
                    <>
                      <div className="rec-badges">
                        {leaveToday && leaveToday.type !== '반차'
                          ? <Badges list={['연차']} />
                          : <span className="badge b-off">출근 전</span>}
                      </div>
                      <span className="rec-off-txt">{leaveToday && leaveToday.type !== '반차' ? '휴가일 — 미체크 대신 연차로 표시' : '아직 출근 기록이 없어요'}</span>
                    </>
                  ) : (
                    <>
                      <div className="rec-badges"><Badges list={todayBadges} /></div>
                      <LocLine
                        pin="in" k="출근" time={kstHM(today!.clock_in_at!)} siteName={today!.in_site_name} dist={today!.in_distance_m} direct={today!.in_is_direct}
                        onOpen={() => openMap(`${tp.y}년 ${tp.m}월 ${tp.d}일 ${WD_KO[tp.dow]}요일 · 오늘`, { in: today, out: today }, 'in')}
                      />
                      {today!.clock_out_at ? (
                        <LocLine
                          pin="out" k="퇴근" time={kstHM(today!.clock_out_at)} siteName={today!.out_site_name} dist={today!.out_distance_m} direct={today!.out_is_direct}
                          onOpen={() => openMap(`${tp.y}년 ${tp.m}월 ${tp.d}일 ${WD_KO[tp.dow]}요일 · 오늘`, { in: today, out: today }, 'out')}
                        />
                      ) : (
                        <span className="rec-off-txt">근무 중 — 퇴근 기록 전</span>
                      )}
                      {today!.memo ? <span className="rec-memo">메모 · {today!.memo}</span> : null}
                    </>
                  )}
                </div>
              </li>
              {historyDays.map((ds) => recentRow(ds))}
            </ul>
          </section>
        </div>
      </main>

      {modal && (
        <AttendanceMapModal group={modal.group} initialPin={modal.pin} onClose={() => setModal(null)} />
      )}
      <TabBar active="attendance" />
    </div>
  );
}
