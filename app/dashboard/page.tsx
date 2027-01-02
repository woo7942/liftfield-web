'use client';

/**
 * app/dashboard/page.tsx — 관리자 운영 홈 (슬레이트 네이비 벤토)
 *
 * - 관리자 사이드바(TabBar)의 '홈'이 이 페이지로 연결됩니다.
 * - 확인된 테이블: users, teams, sites, elevators, site_inspection_units
 * - 고장(fault_reports): 완료 여부는 completed_at 또는 status로 판단
 *   (테이블/컬럼이 다르면 고장 카드만 비고 나머지는 정상 동작)
 * - 쿼리·숫자·동작은 기존 관리자 홈과 동일 (디자인만 work/ui-audit/home-redesign 시안 반영)
 */

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C, Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import ExamAlertBanner from '@/components/ExamAlertBanner';
import PageTitleLogo from '@/components/PageTitleLogo';
import HomeHistoryFlow from '@/components/home-history/HomeHistoryFlow';
import { fetchUserProfile } from '@/lib/account';
import { superAdminConsoleTarget } from '@/lib/superAdminLanding';
import { loadPendingDefects, type PendingDefect } from '@/lib/pendingDefects';
import { displaySiteName } from '@/lib/site-name';
import { normalizeHiddenTeams } from '@/lib/hiddenTeams';

// ── 타입 ─────────────────────────────────────
interface Me { uid: string; name: string; companyId: string; companyName: string; }
interface Site { id: string; name: string; address: string; team: string; contractType: string; contractStart: string; contractEnd: string; fee: number; }
interface Elev { id: string; siteId: string; }
interface Unit { elevatorId: string; year: number; month: number; completed: boolean; completedBy: string; }
interface Member { name: string; team: string; role: string; }
interface Fault { id: string; siteName: string; siteId: string; team: string; symptom: string; done: boolean; createdAt: string; }

const RED = '#dc2626';
// 홈 화면에서 숨길 팀은 회사 설정(companies.hidden_teams)만 따른다 — 하드코딩 없음(91단계)
//  · 예전 HIDDEN_TEAMS = ['운영팀'] 은 동성엘리베이터만의 설정으로 옮김 → 타사 '운영팀' 은 그대로 보인다
// 슬레이트 네이비 → 스틸 램프 (팀 구분색)
const TEAM_COLORS = ['#2B4257', '#4E6E8A', '#7B96AE', '#3B5872', '#A9BDCE', '#D5DEE7'];

// ── 헬퍼 ─────────────────────────────────────
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
function ago(v: string) {
  if (!v) return '';
  const m = Math.floor((Date.now() - new Date(v).getTime()) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  if (m < 1440) return `${Math.floor(m / 60)}시간 전`;
  return `${Math.floor(m / 1440)}일 전`;
}

export default function OpsHomePage() {
  const router = useRouter();
  const now = new Date();
  const Y = now.getFullYear();
  const M = now.getMonth() + 1;

  const [me, setMe] = useState<Me | null>(null);
  const [teams, setTeams] = useState<string[]>([]);
  const [hiddenTeams, setHiddenTeams] = useState<string[]>([]); // companies.hidden_teams — 회사가 정한 숨김 팀만
  const [sites, setSites] = useState<Site[]>([]);
  const [elevs, setElevs] = useState<Elev[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [faults, setFaults] = useState<Fault[] | null>(null);
  const [defects, setDefects] = useState<PendingDefect[] | null>(null);
  const [defectsError, setDefectsError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [team, setTeam] = useState('전체');
  const [cView, setCView] = useState<null | 'expired' | 'soon' | 'noEnd'>(null); // 계약 모아보기

  useEffect(() => {
    const t = localStorage.getItem('lf_ops_team');
    if (t) setTeam(t);
  }, []);
  const chooseTeam = (t: string) => { setTeam(t); localStorage.setItem('lf_ops_team', t); };

  useEffect(() => {
    if (!cView) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCView(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cView]);

  // ── 인증 + 관리자 체크 ──
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }
      const { data: u, accountType } = await fetchUserProfile(session.user.id, 'name, company_id, company_display_name, role, super_admin');
      if (!u) { router.push('/login'); return; }
      // 개인 계정은 운영 대시보드가 없다 → 작업 홈으로
      if (accountType === 'personal') { router.replace('/work'); return; }
      // 개발자(super_admin) + 활성 대리접속 아님 → 운영자 전용 콘솔(/admin)로 바로
      //  · 활성 대리접속 중('이 회사로 보기')이면 null → 아래에서 대상 회사의 대시보드를 그대로 보여 준다
      if (await superAdminConsoleTarget(u as { super_admin?: boolean | null })) { router.replace('/admin'); return; }
      if (!(u.role === 'admin' || u.super_admin === true)) { router.push('/work'); return; }
      setMe({ uid: session.user.id, name: u.name || '', companyId: u.company_id || '', companyName: u.company_display_name || '' });
    })();
  }, [router]);

  // ── 데이터 로드 ──
  useEffect(() => {
    if (!me) return;
    const cid = me.companyId;
    (async () => {
      // 최근 6개월 범위
      const from = new Date(Y, M - 6, 1);
      const fromY = from.getFullYear();

      // ※ Supabase는 한 번에 최대 1,000행만 돌려줌 → 1,000행 단위로 끝까지 나눠 받기
      const fetchAll = async (build: () => any) => {
        const PAGE = 1000;
        let all: any[] = [];
        for (let fromRow = 0; ; fromRow += PAGE) {
          const { data, error } = await build().range(fromRow, fromRow + PAGE - 1);
          if (error) { console.error('[dashboard] 조회 실패', error); break; }
          all = all.concat(data || []);
          if (!data || data.length < PAGE) break;
        }
        return { data: all };
      };

      const [tRes, sRes, eRes, uRes, mRes, cRes] = await Promise.all([
        supabase.from('teams').select('name').eq('company_id', cid).order('name'),
        fetchAll(() => supabase.from('sites').select('id, site_name, name, address, team, contract_type, contract_start, contract_end, maintenance_fee').eq('company_id', cid).order('id')),
        fetchAll(() => supabase.from('elevators').select('id, site_id').eq('company_id', cid).order('id')),
        fetchAll(() => supabase.from('site_inspection_units')
          .select('elevator_id, year, month, completed, completed_by')
          .eq('company_id', cid).gte('year', fromY).eq('completed', true).order('elevator_id')),
        fetchAll(() => supabase.from('users').select('name, team, role').eq('company_id', cid).or('super_admin.is.null,super_admin.eq.false').order('id')),
        supabase.from('companies').select('hidden_teams').eq('id', cid).maybeSingle(),
      ]);

      setHiddenTeams(normalizeHiddenTeams((cRes as any)?.data?.hidden_teams));
      setTeams((tRes.data || []).map((t: any) => t.name).filter(Boolean));
      setSites((sRes.data || []).map((s: any) => ({
        id: s.id, name: displaySiteName(s), address: s.address || '',
        team: s.team || '', contractType: s.contract_type || '',
        contractStart: s.contract_start || '', contractEnd: s.contract_end || '', fee: Number(s.maintenance_fee) || 0,
      })));
      setElevs((eRes.data || []).map((e: any) => ({ id: e.id, siteId: e.site_id })));
      setUnits((uRes.data || []).filter((r: any) => r.elevator_id).map((r: any) => ({
        elevatorId: r.elevator_id, year: r.year, month: r.month, completed: !!r.completed, completedBy: r.completed_by || '',
      })));
      setMembers((mRes.data || []).map((m: any) => ({ name: m.name || '', team: m.team || '', role: m.role || 'member' })));
      setLoading(false);

      // 미대응 검사 지적사항 (미처리 업무 위젯과 같은 기준 — lib/pendingDefects.ts)
      try {
        const dRes = await loadPendingDefects(supabase, cid);
        if (dRes.error) { console.warn('[ops] safety_inspections 읽기 실패:', dRes.error?.message || dRes.error); setDefectsError(true); setDefects([]); }
        else { setDefects(dRes.data); setDefectsError(false); }
      } catch (e) {
        console.warn('[ops] safety_inspections 읽기 실패', e);
        setDefectsError(true);
        setDefects([]);
      }

      // 고장 (컬럼 미확인 → 방어적으로)
      const fRes = await supabase.from('fault_reports').select('*').eq('company_id', cid)
        .order('created_at', { ascending: false }).limit(50);
      if (fRes.error) { console.warn('[ops] fault_reports 읽기 실패:', fRes.error.message); setFaults([]); return; }
      // fault_reports 확인된 컬럼: site_id, site_name, hogi_no, content, team, team_name, status, created_at, completed_at ...
      setFaults((fRes.data || []).map((f: any) => {
        const st = String(f.status || '').toLowerCase();
        const hogi = f.hogi_no || f.elevator_no || '';
        return {
          id: f.id,
          siteId: f.site_id || '',
          siteName: [f.site_name, hogi && (String(hogi).includes('호기') ? hogi : `${hogi}호기`)].filter(Boolean).join(' '),
          team: f.team_name || f.team || '',
          symptom: f.content || f.fault_cause || '',
          done: !!f.completed_at || ['done', 'completed', 'complete', 'resolved', '완료', '처리완료'].includes(st),
          createdAt: f.created_at || f.received_at || '',
        };
      }));
    })();
  }, [me, Y, M]);

  // ── 파생 데이터 ──
  const siteById = useMemo(() => Object.fromEntries(sites.map(s => [s.id, s])), [sites]);
  const elevSite = useMemo(() => Object.fromEntries(elevs.map(e => [e.id, e.siteId])), [elevs]);
  const teamList = useMemo(() => {
    const fromSites = Array.from(new Set(sites.map(s => s.team).filter(Boolean)));
    return (teams.length ? teams : fromSites)
      .filter(t => fromSites.includes(t) || teams.includes(t))
      .filter(t => !hiddenTeams.includes(t));
  }, [teams, sites, hiddenTeams]);
  const teamColor = (t: string) => TEAM_COLORS[Math.max(0, teamList.indexOf(t)) % TEAM_COLORS.length];

  const inTeam = (t: string) => team === '전체' || t === team;

  // 현장별 이번 달 완료 수
  const doneThisMonth = useMemo(() => {
    const set = new Set(units.filter(u => u.year === Y && u.month === M).map(u => u.elevatorId));
    return set;
  }, [units, Y, M]);

  const siteStats = useMemo(() => {
    const map: Record<string, { total: number; done: number }> = {};
    elevs.forEach(e => {
      if (!map[e.siteId]) map[e.siteId] = { total: 0, done: 0 };
      map[e.siteId].total++;
      if (doneThisMonth.has(e.id)) map[e.siteId].done++;
    });
    return map;
  }, [elevs, doneThisMonth]);

  const statOf = (t: string) => {
    const ss = sites.filter(s => t === '전체' || s.team === t);
    let total = 0, done = 0, doneSites = 0, zero = 0;
    ss.forEach(s => {
      const x = siteStats[s.id]; if (!x) return;
      total += x.total; done += x.done;
      if (x.total && x.done === x.total) doneSites++;
      if (x.total && x.done === 0) zero++;
    });
    const fs = (faults || []).filter(f => t === '전체' || (f.team || siteById[f.siteId]?.team) === t);
    return {
      sites: ss.length, total, done, left: total - done, pct: pct(done, total), doneSites, zero,
      open: fs.filter(f => !f.done).length, faultsAll: fs.length,
      full: ss.filter(s => s.contractType.includes('종합')).length,
    };
  };
  const st = statOf(team);

  // ── 계약 ──
  const DAY = 86400000;
  const today0 = new Date(Y, M - 1, now.getDate()).getTime();
  const daysLeft = (d: string) => { const t = new Date(d).getTime(); return isNaN(t) ? null : Math.round((t - today0) / DAY); };
  const contract = useMemo(() => {
    const ss = sites.filter(s => inTeam(s.team));
    const types: Record<string, { n: number; fee: number; units: number }> = {};
    ss.forEach(s => {
      const k = s.contractType || '미분류';
      types[k] ||= { n: 0, fee: 0, units: 0 };
      types[k].n++; types[k].fee += s.fee; types[k].units += siteStats[s.id]?.total || 0;
    });
    const typeRows = Object.entries(types).sort((a, b) => b[1].n - a[1].n);
    const withEnd = ss.map(s => ({ ...s, d: s.contractEnd ? daysLeft(s.contractEnd) : null }));
    const expired = withEnd.filter(s => s.d !== null && s.d < 0);
    const soon = withEnd.filter(s => s.d !== null && s.d >= 0 && s.d <= 90);
    const noEndList = withEnd.filter(s => s.d === null).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const noEnd = noEndList.length;
    const byD = (a: typeof withEnd[number], b: typeof withEnd[number]) => (a.d as number) - (b.d as number);
    expired.sort(byD); soon.sort(byD);
    const list = [...expired, ...soon].sort(byD);
    return { typeRows, fee: ss.reduce((a, s) => a + s.fee, 0), expired: expired.length, soon: soon.length, noEnd, list, total: ss.length,
      lists: { expired, soon, noEnd: noEndList } };
  }, [sites, siteStats, team, today0]);
  // 계약유형 색 — 6색 → 네이비 → 스틸 램프 (종합계약이 가장 짙은 네이비)
  const typeColor = (k: string) =>
    k.includes('SMART') ? (k.includes('분담') ? '#A9BDCE' : '#D5DEE7')
    : k.includes('분담종합') ? '#3B5872'
    : k.includes('분담일반') ? '#7B96AE'
    : k.includes('종합') ? '#1F3245'
    : k === '미분류' ? '#E2E8F0'
    : '#2B4257';
  const won = (n: number) => n >= 1e8 ? `${(n / 1e8).toFixed(1)}억` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString()}만` : n.toLocaleString();

  const recentFaults = (faults || []).filter(f => inTeam(f.team || siteById[f.siteId]?.team || '')).slice(0, 6);

  const monthly = useMemo(() => {
    const totalElev = elevs.filter(e => inTeam(siteById[e.siteId]?.team || '')).length;
    const out: { label: string; p: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Y, M - 1 - i, 1);
      const y = d.getFullYear(), m = d.getMonth() + 1;
      const set = new Set(units.filter(u => u.year === y && u.month === m
        && inTeam(siteById[elevSite[u.elevatorId]]?.team || '')).map(u => u.elevatorId));
      out.push({ label: `${m}월`, p: pct(set.size, totalElev) });
    }
    return out;
  }, [units, elevs, siteById, elevSite, team, Y, M]);

  // 최근 5개월(이번 달 제외) 평균 완료율 — 히어로 참고 칩
  const prev5Avg = useMemo(() => {
    const prev = monthly.slice(0, -1);
    return prev.length ? Math.round(prev.reduce((a, m) => a + m.p, 0) / prev.length) : 0;
  }, [monthly]);

  const memberRows = useMemo(() => {
    const cnt: Record<string, number> = {};
    units.filter(u => u.year === Y && u.month === M).forEach(u => { cnt[u.completedBy] = (cnt[u.completedBy] || 0) + 1; });
    return members.filter(m => inTeam(m.team)).map(m => ({ ...m, n: cnt[m.name] || 0 })).sort((a, b) => b.n - a.n);
  }, [members, units, team, Y, M]);

  // ── 렌더 ──
  if (!me || loading) {
    return (
      <>
        <div className="d2 d2-loading">
          <div className="d2-loadbox">로딩 중...</div>
        </div>
        <TabBar active="home" />
      </>
    );
  }

  const gen = st.sites - st.full;
  const weekday = ['일', '월', '화', '수', '목', '금', '토'][now.getDay()];
  const teamName = team === '전체' ? '전체 팀' : team;

  return (
    <>
      <div className="d2">
        <div className="d2-body">
          {/* 상단 헤더 + 팀 전환 */}
          <header className="d2-top">
            <div style={{ minWidth: 0 }}>
              <div className="d2-co">{me.companyName || '운영'}</div>
              <div className="d2-titlerow">
                <PageTitleLogo size={26} />
                <div className="d2-page">홈</div>
              </div>
            </div>
            <div className="d2-switch" role="tablist" aria-label="팀 전환">
              {['전체', ...teamList].map(t => {
                const on = t === team;
                return (
                  <button key={t} type="button" role="tab" aria-selected={on} className={`d2-sw${on ? ' on' : ''}`} onClick={() => chooseTeam(t)}>
                    {t !== '전체' && <i style={{ background: teamColor(t) }} />}
                    {t}
                    <em>{statOf(t).sites}</em>
                  </button>
                );
              })}
            </div>
            <div className="d2-date">{Y}년 {M}월 {now.getDate()}일 {weekday}요일</div>
          </header>

          <main className="d2-main">
            {/* 검사일정 알림 요약 배너 (D-3 ~ 오늘 · 팀별 요약 · 없으면 미표시) */}
            <ExamAlertBanner variant="dashboard" />
            {/* ── [신규] 홈 독립 진입 배너: 자재교체 이력 및 고장 이력 (공단 QR) ── */}
            <HomeHistoryFlow variant="dashboard" />
            {/* 운영 브리핑 히어로 */}
            <section className="d2-hero">
              <div className="d2-hl">
                <div className="d2-hk">{M}월 운영 브리핑 · {teamName}</div>
                <div className="d2-hrow">
                  <span className="d2-hbig">{st.pct}%</span>
                  <span className="d2-hlab">{M}월 점검 완료율</span>
                </div>
                <div className="d2-hbar"><i style={{ width: `${st.pct}%` }} /></div>
                <div className="d2-hsub">
                  <span>{st.done} / {st.total}대 완료 · 남은 {st.left}대</span>
                  <span className={`d2-hchip${st.zero === 0 ? ' ca' : ''}`}>미착수 현장 {st.zero}곳</span>
                  <span className="d2-hchip ca">최근 5개월 평균 {prev5Avg}%</span>
                </div>
              </div>
              <div className="d2-htiles">
                <div className="d2-htile warn">
                  <span>만료 임박 계약</span>
                  <b>{contract.expired + contract.soon}<small>곳</small></b>
                  <em>만료 {contract.expired} · 90일 내 {contract.soon}</em>
                </div>
                <div className="d2-htile">
                  <span>이번 달 완료 현장</span>
                  <b>{st.doneSites}<small>/ {st.sites}곳</small></b>
                  <em>점검 완료 현장</em>
                </div>
              </div>
            </section>

            {/* KPI 벤토 5칸 */}
            <section className="d2-kpis">
              <button type="button" className="d2-kpi" onClick={() => router.push('/fault')}>
                <div className="d2-kt">
                  <span className="d2-kic" style={{ background: '#FEECEC', color: '#DC2626' }}>{Icon.alert(15)}</span>
                  <span className="d2-kl">미처리 고장</span>
                </div>
                <div className="d2-kv"><b className={faults && st.open ? 'red' : undefined}>{faults ? st.open : '—'}</b><span>건</span></div>
                <div className="d2-ks">최근 접수 <b>{faults ? st.faultsAll : '—'}건</b></div>
              </button>
              <button type="button" className="d2-kpi" onClick={() => router.push('/inspect?filter=pending')}>
                <div className="d2-kt">
                  <span className="d2-kic" style={{ background: '#EEF2F6', color: '#2B4257' }}>{Icon.clipboard(15)}</span>
                  <span className="d2-kl">미대응 지적사항</span>
                </div>
                <div className="d2-kv"><b className={!defectsError && defects && defects.length ? 'navy' : undefined}>{defectsError || defects === null ? '—' : defects.length}</b><span>건</span></div>
                <div className="d2-ks">
                  {defects === null ? '불러오는 중...' : defectsError ? '조회 실패' : defects.length
                    ? <>최근 <b>{defects[0].site_name || '현장'}</b>{defects.length > 1 ? ` 외 ${defects.length - 1}건` : ''}</>
                    : '미대응 지적사항 없음'}
                </div>
              </button>
              <button type="button" className="d2-kpi" onClick={() => router.push('/inspection')}>
                <div className="d2-kt">
                  <span className="d2-kic" style={{ background: '#FFF4E5', color: '#A15C07' }}>{Icon.clock(15)}</span>
                  <span className="d2-kl">남은 점검</span>
                </div>
                <div className="d2-kv"><b>{st.left}</b><span>대</span></div>
                <div className="d2-ks">미착수 현장 <b style={{ color: st.zero ? 'var(--lf-danger)' : undefined }}>{st.zero}곳</b></div>
              </button>
              <div className="d2-kpi">
                <div className="d2-kt">
                  <span className="d2-kic" style={{ background: '#EEF2F6', color: '#2B4257' }}>{Icon.building(15)}</span>
                  <span className="d2-kl">관리 현장</span>
                </div>
                <div className="d2-kv"><b>{st.sites}</b><span>곳</span></div>
                <div className="d2-ks">점검 완료 현장 <b>{st.doneSites}곳</b></div>
              </div>
              <div className="d2-kpi">
                <div className="d2-kt">
                  <span className="d2-kic" style={{ background: '#EEF2F6', color: '#1F3245' }}>{Icon.box(15)}</span>
                  <span className="d2-kl">관리 승강기</span>
                </div>
                <div className="d2-kv"><b>{st.total}</b><span>대</span></div>
                <div className="d2-ks">종합계약 <b>{st.full}곳</b> · 일반 <b>{gen}곳</b></div>
              </div>
            </section>

            {/* 팀별 현황 (전체일 때만 — 기존 동작 유지) */}
            {team === '전체' && teamList.length > 0 && (
              <>
                <div className="d2-sec">
                  <span className="d2-sect">팀별 현황</span>
                  <span className="d2-secs">{teamList.length}개 팀 · 카드를 누르면 그 팀으로 전환</span>
                  <button type="button" className="d2-cm" onClick={() => router.push('/team-sites')}>팀별현장 →</button>
                </div>
                <section className="d2-teams">
                  {teamList.map(t => {
                    const x = statOf(t);
                    const c = teamColor(t);
                    const cells: [string, string, string][] = [
                      ['현장', `${x.sites}곳`, ''],
                      ['승강기', `${x.total}대`, ''],
                      ['남은 점검', `${x.left}대`, ''],
                      ['고장', `${faults ? x.open : '—'}건`, faults && x.open ? 'red' : 'mute'],
                    ];
                    return (
                      <button key={t} type="button" className="d2-team" style={{ '--tc': c } as React.CSSProperties} onClick={() => chooseTeam(t)}>
                        <div className="d2-trow">
                          <span className="d2-tname">{t}</span>
                          <span className="d2-tmem">{members.filter(m => m.team === t).length}명</span>
                          <span className="d2-tpct">{x.pct}%</span>
                        </div>
                        <div className="d2-tbar"><i style={{ width: `${x.pct}%` }} /></div>
                        <div className="d2-tstats">
                          {cells.map(([k, v, cls]) => (
                            <div key={k}><span>{k}</span><b className={cls || undefined}>{v}</b></div>
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </section>
              </>
            )}

            {/* 계약 현황 · 최근 고장 */}
            <div className="d2-g2">
              <section className="d2-card">
                <div className="d2-chead">
                  <span className="d2-ct">계약 현황</span>
                  <span className="d2-cs">{contract.total}곳{contract.fee > 0 && ` · 월 보수료 ${won(contract.fee)}원`}</span>
                  <button type="button" className="d2-cm" onClick={() => router.push('/team-sites')}>팀별현장 →</button>
                </div>
                <div className="d2-cbar">
                  {contract.typeRows.map(([k, v]) => <span key={k} title={k} style={{ flex: v.n, background: typeColor(k) }} />)}
                </div>
                {contract.typeRows.map(([k, v]) => (
                  <div key={k} className="d2-ctype">
                    <i style={{ background: typeColor(k) }} />
                    <span className="nm" style={{ color: k === '미분류' ? '#64748B' : undefined }}>{k}</span>
                    <span className="dt">{v.units}대{v.fee > 0 && ` · ${won(v.fee)}원`}</span>
                    <b>{v.n}곳</b>
                    <span className="pct">{pct(v.n, contract.total)}%</span>
                  </div>
                ))}
                <div className="d2-pills">
                  {([
                    ['expired', '만료 현장', contract.expired, 'exp'],
                    ['soon', '90일 내 만료', contract.soon, 'soon'],
                    ['noEnd', '기간 미입력', contract.noEnd, 'none'],
                  ] as const).map(([k, label, n, cls]) => (
                    <button key={k} type="button" className={`d2-pill ${cls}`} onClick={() => setCView(k)} disabled={!n}>
                      {label} <b>{n}</b>곳{n ? ' ›' : ''}
                    </button>
                  ))}
                </div>
                {contract.list.length === 0
                  ? <div className="d2-empty">90일 안에 만료되는 계약이 없어요</div>
                  : contract.list.slice(0, 6).map(s => {
                    const d = s.d as number;
                    return (
                      <button key={s.id} type="button" className="d2-crow" onClick={() => router.push('/team-sites')}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="nm">{s.name}</div>
                          <div className="sb">{s.team || '팀 미지정'} · {s.contractType || '미분류'} · ~{s.contractEnd}</div>
                        </div>
                        <span className={`d2-dd ${d < 0 ? 'exp' : d <= 30 ? 'soon' : 'mid'}`}>
                          {d < 0 ? `${-d}일 지남` : d === 0 ? '오늘 만료' : `D-${d}`}
                        </span>
                      </button>
                    );
                  })}
                {contract.list.length > 6 && (
                  <button type="button" className="d2-morebtn" onClick={() => setCView(contract.expired ? 'expired' : 'soon')}>
                    외 {contract.list.length - 6}곳 모아보기 →
                  </button>
                )}
              </section>

              <section className="d2-card">
                <div className="d2-chead">
                  <span className="d2-ct">최근 고장 접수</span>
                  {faults && <span className="d2-cs">미처리 {st.open}건</span>}
                  <button type="button" className="d2-cm" onClick={() => router.push('/fault')}>전체 →</button>
                </div>
                {faults === null && <div className="d2-empty">불러오는 중...</div>}
                {faults && recentFaults.length === 0 && <div className="d2-empty">접수된 고장이 없습니다</div>}
                {recentFaults.map(f => (
                  <div key={f.id} className="d2-frow">
                    <span className={`d2-fdot${f.done ? ' done' : ''}`} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="nm">{f.siteName || siteById[f.siteId]?.name || '현장 미상'}</div>
                      <div className="sb">{f.symptom || '-'}{(f.team || siteById[f.siteId]?.team) ? ` · ${f.team || siteById[f.siteId]?.team}` : ''}</div>
                    </div>
                    <span className={`tm${f.done ? ' done' : ''}`}>{f.done ? '처리완료' : ago(f.createdAt)}</span>
                  </div>
                ))}
              </section>
            </div>

            {/* 월별 · 팀원 */}
            <div className="d2-g3">
              <section className="d2-card">
                <div className="d2-chead">
                  <span className="d2-ct">월별 점검 완료율</span>
                  <span className="d2-cs">최근 6개월 · {M}월 진행 중</span>
                </div>
                <div className="d2-chart">
                  {monthly.map((m, i) => (
                    <div key={m.label} className={`d2-col${i === monthly.length - 1 ? ' on' : ''}`}>
                      <b>{m.p}%</b>
                      <i style={{ height: Math.max(4, Math.round(m.p)) }} />
                      <span>{m.label}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="d2-card">
                <div className="d2-chead">
                  <span className="d2-ct">팀원 현황</span>
                  <span className="d2-cs">{memberRows.length}명 · 이번 달 점검</span>
                </div>
                {memberRows.slice(0, 6).map(m => (
                  <div key={m.name + m.team} className="d2-mrow">
                    <span className="d2-mav">{m.name[0] || '?'}</span>
                    <span className="nm">{m.name}</span>
                    <span className="sb">{m.team || '팀 미지정'}{m.role === 'admin' ? ' · 관리자' : ''}</span>
                    <span className="n">{m.n}<small> 대</small></span>
                  </div>
                ))}
                {memberRows.length === 0 && <div className="d2-empty">팀원이 없습니다</div>}
              </section>
            </div>
          </main>
        </div>
      </div>

      {/* ── 계약 모아보기 ── */}
      {cView && (() => {
        const tabs = [['expired', '만료 현장', contract.expired, RED], ['soon', '90일 내 만료', contract.soon, '#e8590c'], ['noEnd', '기간 미입력', contract.noEnd, C.inkDim]] as const;
        const rows = contract.lists[cView];
        const fee = rows.reduce((a, s) => a + s.fee, 0);
        const unitsN = rows.reduce((a, s) => a + (siteStats[s.id]?.total || 0), 0);
        return (
          <div onClick={() => setCView(null)} style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(15,23,42,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 720, maxHeight: '86vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,.25)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '16px 20px 12px' }}>
                <h3 style={{ fontSize: 17, fontWeight: 800, color: C.ink, margin: 0 }}>계약 모아보기</h3>
                <span style={{ fontSize: 12, color: C.inkFaint }}>{team === '전체' ? '전체 팀' : team}</span>
                <button onClick={() => setCView(null)} aria-label="닫기" style={{ marginLeft: 'auto', width: 34, height: 34, borderRadius: 8, border: 'none', background: C.bg, cursor: 'pointer', fontSize: 16, color: C.inkDim }}>✕</button>
              </div>
              <div style={{ display: 'flex', gap: 4, padding: '0 20px 12px', borderBottom: `1px solid ${C.line}` }}>
                {tabs.map(([k, label, n, fg]) => (
                  <button key={k} onClick={() => setCView(k)} style={{
                    height: 34, padding: '0 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13,
                    background: cView === k ? C.ink : 'transparent', color: cView === k ? '#fff' : C.inkDim, fontWeight: cView === k ? 800 : 600,
                  }}>{label} <span style={{ color: cView === k ? '#ffffffaa' : fg, fontWeight: 800 }}>{n}</span></button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 14, padding: '10px 20px', background: '#fafbfc', borderBottom: `1px solid ${C.line}`, fontSize: 12.5, color: C.inkDim }}>
                <span>현장 <b style={{ color: C.ink }}>{rows.length}곳</b></span>
                <span>승강기 <b style={{ color: C.ink }}>{unitsN}대</b></span>
                {fee > 0 && <span>월 보수료 <b style={{ color: C.ink }}>{won(fee)}원</b></span>}
              </div>
              <div style={{ overflowY: 'auto', flex: 1 }}>
                {rows.length === 0 && <div style={{ padding: 40, textAlign: 'center', color: C.inkFaint }}>해당 현장이 없어요</div>}
                {rows.map(s => {
                  const d = s.d;
                  return (
                    <div key={s.id} onClick={() => router.push('/team-sites')} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 12, alignItems: 'center', padding: '11px 20px', borderBottom: `1px solid ${C.bg}`, cursor: 'pointer' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</div>
                        <div style={{ fontSize: 12, color: C.inkFaint, marginTop: 2 }}>
                          {s.team || '팀 미지정'} · {s.contractType || '미분류'} · {siteStats[s.id]?.total || 0}대
                          {s.fee > 0 && ` · ${won(s.fee)}원`}
                          {(s.contractStart || s.contractEnd) && ` · ${s.contractStart || '?'} ~ ${s.contractEnd || '?'}`}
                        </div>
                      </div>
                      {d === null
                        ? <span style={{ fontSize: 12, color: C.inkFaint, whiteSpace: 'nowrap' }}>기간 입력 →</span>
                        : <span style={{ fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 6, whiteSpace: 'nowrap',
                            background: d < 0 ? '#fff5f5' : d <= 30 ? '#fff4e6' : C.bg, color: d < 0 ? RED : d <= 30 ? '#e8590c' : C.inkDim }}>
                            {d < 0 ? `${-d}일 지남` : d === 0 ? '오늘 만료' : `D-${d}`}
                          </span>}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      <TabBar active="home" />
    </>
  );
}
