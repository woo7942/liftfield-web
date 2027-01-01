'use client';

// app/tbm/admin/page.tsx
// ─────────────────────────────────────────────────────────────
// 안전교육 · TBM 일지 + 서명 애드온 — 관리자용 보관·점검 (/tbm/admin · role=admin/super_admin)
//   · 회사 스위치 companies.feature_flags.addons.tbm === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사는 안내 화면만 보여 주고 어떤 데이터도 불러오거나 쓰지 않는다
//   · role 가드: 팀원은 /tbm 으로 · 개인 계정은 /work 로
//   · KPI 4칸(이번 달 작성 건수 · 서명 완료율 · 미작성 팀 · 점검 경고)
//   · 월 이동 · 팀/상태(서명완료/미서명/사진누락) 필터 · PC 표 / 모바일 카드 · 10건씩 더 보기
//   · 상세 모달(체크리스트 5 · 현장 사진 · 참석자 서명 원본/‘서명 없음’ 붉은 강조)
//   · 점검용 PDF(인쇄/PDF 저장) — 목록(필터 결과) · 상세(1건) 전용 iframe → 브라우저 인쇄/‘PDF로 저장’
// ─────────────────────────────────────────────────────────────
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import { useUniformChips } from '@/lib/useUniformChips';
import {
  TBM_BUCKET, TBM_CHECK_ITEMS, TBM_SIGNED_URL_TTL,
  buildTbmPrintDetailHtml, buildTbmPrintListHtml, checkedCount, checksOf, dateLabel, dateShort, deriveStatus,
  elapsedWorkdays, kstDateStr, kstDateTime, kstHHmm, photoPathsOf, printTbmHtml, signedCountOf, sortSignatures,
  statusOf, tbmBaseDate, workdaysInMonth, ymAdd, ymLabel, ymOf,
  type TbmLog, type TbmSignature, type TbmStatus,
} from '@/lib/tbm';
import { TbmIcon, TbmStatusBadge } from '@/components/tbm/parts';
import TbmModal from '@/components/tbm/TbmModal';

interface Me { uid: string; name: string; role: string; companyId: string; companyName: string }
interface Member { id: string; name: string; team: string; role: string }

const PAGE = 10;
const TEAM_NONE = '팀 미지정';
/** 일지의 작업팀명 → 필터·KPI 키 — 자유 입력(예: '공사팀')도 빈 문자열만 '팀 미지정'으로 묶는다 */
function teamKey(l: Pick<TbmLog, 'team'>): string {
  return String(l.team || '').trim() || TEAM_NONE;
}
const STATUS_TABS: { key: '전체' | TbmStatus; label: string }[] = [
  { key: '전체', label: '전체' },
  { key: 'done', label: '서명완료' },
  { key: 'unsig', label: '미서명' },
  { key: 'nophoto', label: '사진누락' },
];

function roleLabel(role: string): string {
  if (role === 'admin') return '관리자';
  if (role === 'super_admin') return '개발자';
  return '팀원';
}

function monthRange(ym: string): { from: string; to: string } {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}

export default function TbmAdminPage() {
  return (
    <Suspense fallback={<div className="lf-tbm tbm-adm" data-tbm="admin"><div className="tbm-loading" role="status">불러오는 중…</div></div>}>
      <TbmAdminInner />
    </Suspense>
  );
}

// 73단계: 딥링크(/tbm/admin?status=unsig|nophoto|done) — useSearchParams 는 Suspense 경계 안에서 읽는다.
function TbmAdminInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();

  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [logs, setLogs] = useState<TbmLog[]>([]);
  const [sigsByLog, setSigsByLog] = useState<Record<string, TbmSignature[]>>({});
  const [sigsLoaded, setSigsLoaded] = useState(false);
  const [photoThumb, setPhotoThumb] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);
  const [ym, setYm] = useState(thisYm);
  const [team, setTeam] = useState('전체');
  const [status, setStatus] = useState<'전체' | TbmStatus>(() => {
    const q = searchParams.get('status');
    return q === 'done' || q === 'unsig' || q === 'nophoto' ? q : '전체';
  });
  const [limit, setLimit] = useState(PAGE);
  // 73단계: 딥링크(?status=unsig)로 들어왔는데 이번 달에 해당 상태 일지가 없으면 가장 최근 해당 일지의 달로 이동
  const deepStatus = searchParams.get('status');
  const deepCheckedRef = useRef(false);

  // 상세 모달
  const [openId, setOpenId] = useState<string | null>(null);
  const [modalImgs, setModalImgs] = useState<{ loading: boolean; photos: string[]; sigs: Record<string, string>; err: string }>({
    loading: false, photos: [], sigs: {}, err: '',
  });
  const [printing, setPrinting] = useState(false);
  const modalReq = useRef(0);

  // ─── 인증 + 관리자 가드 + 회사 스위치(addons.tbm) 확인 ───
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
      if (!isAdmin) { router.replace('/tbm'); return; }
      let on = false;
      let cname = '';
      try {
        const { data: co } = await supabase.from('companies').select('feature_flags, company_name, name').eq('id', u.company_id).maybeSingle();
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.tbm === true;
        cname = String((co as any)?.company_name || (co as any)?.name || '');
      } catch { on = false; }
      const info: Me = {
        uid, name: u.name || '', role: u.role || 'member',
        companyId: String(u.company_id), companyName: cname || '우리 회사',
      };
      setMe(info);
      if (!on) { setPhase('noflag'); return; }
      setPhase('ready');
      await loadRoster(info.companyId);
    });
    return () => { subscription.unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadRoster = useCallback(async (cid: string) => {
    const [uRes, tRes] = await Promise.all([
      supabase.from('users').select('id, name, team, role, super_admin, account_type').eq('company_id', cid),
      supabase.from('teams').select('name').eq('company_id', cid),
    ]);
    if (uRes.error) toast.error('팀원 목록을 불러오지 못했어요: ' + uRes.error.message);
    const mem: Member[] = ((uRes.data || []) as any[])
      .filter((u) => u && u.super_admin !== true && u.account_type !== 'personal')
      .map((u) => ({ id: String(u.id), name: String(u.name || ''), team: String(u.team || ''), role: String(u.role || 'member') }));
    const listed = ((tRes.data || []) as any[]).map((t) => String(t.name || '')).filter(Boolean);
    const present = new Set(mem.map((m) => m.team).filter(Boolean));
    const teams: string[] = [];
    for (const t of listed) if (!teams.includes(t)) teams.push(t);
    for (const m of mem) if (m.team && !teams.includes(m.team)) teams.push(m.team);
    setMembers(mem);
    setTeamNames(teams);
  }, [toast]);

  // ─── 월별 TBM 일지 + 서명 불러오기 ───
  useEffect(() => {
    if (phase !== 'ready' || !me) return;
    let alive = true;
    setLoading(true);
    setSigsLoaded(false);
    setLimit(PAGE);
    (async () => {
      const { from, to } = monthRange(ym);
      const { data, error } = await supabase.from('tbm_logs').select('*')
        .eq('company_id', me.companyId)
        .gte('work_date', from).lte('work_date', to)
        .order('work_date', { ascending: false }).order('created_at', { ascending: false });
      if (!alive) return;
      if (error) toast.error('TBM 일지를 불러오지 못했어요: ' + error.message);
      const rows = ((data || []) as TbmLog[]);
      setLogs(rows);

      const ids = rows.map((l) => l.id);
      let sigRows: TbmSignature[] = [];
      let ok = true;
      if (ids.length) {
        const r = await supabase.from('tbm_signatures').select('*').eq('company_id', me.companyId).in('log_id', ids);
        if (!alive) return;
        if (r.error) ok = false;
        sigRows = (r.data || []) as TbmSignature[];
      }
      const map: Record<string, TbmSignature[]> = {};
      for (const id of ids) map[id] = sortSignatures(sigRows.filter((s) => s.log_id === id));
      setSigsByLog(map);
      setSigsLoaded(ok);

      // 목록의 사진 미니 썸네일 — 각 일지의 첫 번째 현장 사진 (서명 URL 600초)
      const firstPaths: string[] = [];
      for (const l of rows) { const p = photoPathsOf(l)[0]; if (p) firstPaths.push(p); }
      if (firstPaths.length) {
        try {
          const { data: signed } = await supabase.storage.from(TBM_BUCKET).createSignedUrls(firstPaths, TBM_SIGNED_URL_TTL);
          if (!alive) return;
          const pm: Record<string, string> = {};
          for (const s of (signed || []) as any[]) if (s && s.path && s.signedUrl) pm[s.path] = s.signedUrl;
          setPhotoThumb(pm);
        } catch { if (alive) setPhotoThumb({}); }
      } else {
        setPhotoThumb({});
      }
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [phase, ym, me, toast]);

  // 73단계: 딥링크 상태 필터가 이번 달에 없으면 가장 최근 해당 일지의 달로 자동 이동 (예: 1월 1일에 12/31 미서명 일지)
  useEffect(() => {
    if (phase !== 'ready' || !me || deepCheckedRef.current) return;
    if (deepStatus !== 'done' && deepStatus !== 'unsig' && deepStatus !== 'nophoto') return;
    if (loading) return;
    if (ym !== thisYm) { deepCheckedRef.current = true; return; }
    if (logs.some((l) => l.status === deepStatus)) { deepCheckedRef.current = true; return; }
    deepCheckedRef.current = true;
    (async () => {
      const { data } = await supabase.from('tbm_logs').select('work_date')
        .eq('company_id', me.companyId).eq('status', deepStatus)
        .order('work_date', { ascending: false }).limit(1);
      const wd = (data || [])[0]?.work_date;
      if (wd && ymOf(String(wd)) !== ym) setYm(ymOf(String(wd)));
    })();
  }, [phase, me, deepStatus, loading, logs, ym, thisYm]);

  // ─── 상세 모달: 현장 사진 · 서명 원본 서명 URL (600초) ───
  const modalLog = openId ? (logs.find((l) => l.id === openId) || null) : null;
  const modalSigs = useMemo(() => (openId ? (sigsByLog[openId] || []) : []), [openId, sigsByLog]);

  const statusFor = useCallback((l: TbmLog): TbmStatus => deriveStatus(l, sigsLoaded ? (sigsByLog[l.id] || []) : undefined), [sigsByLog, sigsLoaded]);

  useEffect(() => {
    if (!openId) { setModalImgs({ loading: false, photos: [], sigs: {}, err: '' }); return; }
    const log = logs.find((l) => l.id === openId);
    if (!log) { setOpenId(null); return; }
    const sigs = sigsByLog[openId] || [];
    const paths: string[] = [
      ...photoPathsOf(log),
      ...sigs.filter((s) => s.signed && s.signature_path).map((s) => s.signature_path as string),
    ];
    if (!paths.length) { setModalImgs({ loading: false, photos: [], sigs: {}, err: '' }); return; }
    const req = ++modalReq.current;
    setModalImgs({ loading: true, photos: [], sigs: {}, err: '' });
    (async () => {
      try {
        const { data, error } = await supabase.storage.from(TBM_BUCKET).createSignedUrls(paths, TBM_SIGNED_URL_TTL);
        if (req !== modalReq.current) return;
        if (error) throw error;
        const m: Record<string, string> = {};
        for (const s of (data || []) as any[]) if (s && s.path && s.signedUrl) m[s.path] = s.signedUrl;
        const photoUrls = photoPathsOf(log).map((p) => m[p] || '');
        const sigUrls: Record<string, string> = {};
        for (const s of sigs) if (s.signed && s.signature_path && m[s.signature_path]) sigUrls[s.id] = m[s.signature_path];
        setModalImgs({ loading: false, photos: photoUrls, sigs: sigUrls, err: '' });
      } catch {
        if (req === modalReq.current) setModalImgs({ loading: false, photos: [], sigs: {}, err: '현장 사진·서명을 불러오지 못했어요.' });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, logs, sigsByLog, modalReq]);

  const memberMap = useMemo(() => {
    const m = new Map<string, Member>();
    for (const x of members) m.set(x.id, x);
    return m;
  }, [members]);

  const writerOf = useCallback((l: TbmLog): { name: string; team: string } => {
    const m = memberMap.get(l.writer_id);
    return { name: m?.name || l.writer_name || '이름 없음', team: m?.team || l.team || '' };
  }, [memberMap]);

  // ─── 계산 ───
  const monthLogs = logs;
  const teamCounts = useMemo(() => {
    const c: Record<string, number> = { 전체: monthLogs.length };
    for (const l of monthLogs) {
      const t = teamKey(l);
      c[t] = (c[t] || 0) + 1;
    }
    return c;
  }, [monthLogs]);

  // 직접 입력한 작업팀명(예: '공사팀')도 이번 달 일지에 있으면 팀 필터·KPI 에 그대로 등장한다
  const customTeams = useMemo(() => {
    const out: string[] = [];
    for (const l of monthLogs) {
      const t = teamKey(l);
      if (t !== TEAM_NONE && !teamNames.includes(t) && !out.includes(t)) out.push(t);
    }
    return out;
  }, [monthLogs, teamNames]);
  const allTeams = useMemo(() => [...teamNames, ...customTeams], [teamNames, customTeams]);

  const teamOptions = useMemo(() => {
    const hasNone = monthLogs.some((l) => teamKey(l) === TEAM_NONE);
    return ['전체', ...allTeams, ...(hasNone && !allTeams.includes(TEAM_NONE) ? [TEAM_NONE] : [])];
  }, [monthLogs, allTeams]);

  const base = useMemo(
    () => monthLogs.filter((l) => team === '전체' || teamKey(l) === team),
    [monthLogs, team],
  );
  const counts = useMemo(() => {
    const c: Record<string, number> = { '전체': base.length, done: 0, unsig: 0, nophoto: 0 };
    for (const l of base) { const s = statusFor(l); c[s] = (c[s] || 0) + 1; }
    return c;
  }, [base, statusFor]);
  const view = useMemo(
    () => (status === '전체' ? base : base.filter((l) => statusFor(l) === status)),
    [base, status, statusFor],
  );

  const baseDate = tbmBaseDate(ym, today);
  const elapsed = elapsedWorkdays(ym, today);
  const kpi = useMemo(() => {
    const written = base.length;
    const zeros = { done: 0, unsig: 0, nophoto: 0 } as Record<TbmStatus, number>;
    const by: Record<TbmStatus, number> = { ...zeros };
    for (const l of base) by[statusFor(l)] += 1;
    const expected = elapsed.length * (team === '전체' ? Math.max(allTeams.length, 1) : 1);
    const signRate = written ? Math.round((by.done / written) * 1000) / 10 : 0;
    const wroteOnBase = new Set(monthLogs.filter((l) => l.work_date === baseDate).map((l) => teamKey(l)));
    const scope = team === '전체' ? allTeams : [team];
    const missingTeams = scope.filter((t) => !wroteOnBase.has(t));
    return {
      written, expected, pct: expected ? Math.round((written / expected) * 100) : 0,
      done: by.done, unsig: by.unsig, nophoto: by.nophoto,
      signRate, warn: by.unsig + by.nophoto,
      missingCount: missingTeams.length, missingTeams, missingDate: baseDate,
    };
  }, [base, elapsed.length, team, allTeams, monthLogs, baseDate, statusFor]);

  const filterLabel = useMemo(() => {
    const parts: string[] = [];
    if (team !== '전체') parts.push(team);
    if (status !== '전체') parts.push(statusOf(status).label);
    return parts.length ? parts.join(' · ') : '전체';
  }, [team, status]);

  const clearFilters = () => {
    setTeam('전체');
    setStatus('전체');
    setLimit(PAGE);
    toast.info('필터를 초기화했어요');
  };

  const openRow = (id: string) => { setOpenId(id); };

  // ─── 관리자 전용 삭제(65단계) — 확인 모달 → Storage 사진·서명 정리(실패해도 DB 삭제 진행) → tbm_logs DELETE(서명 CASCADE) ───
  const askDeleteLog = async (l: TbmLog) => {
    if (!me) return;
    const sigs = sigsByLog[l.id] || [];
    const w = writerOf(l);
    const ph = photoPathsOf(l);
    const ok = await confirm({
      title: 'TBM 일지를 삭제할까요?',
      body: '삭제하면 되돌릴 수 없어요. 일지와 참석자 서명 기록, 현장 사진·서명 이미지가 함께 지워집니다.',
      confirmLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
      details: [
        { label: '날짜', value: dateLabel(l.work_date) },
        { label: '팀·작성자', value: `${l.team || TEAM_NONE} · ${w.name}` },
        { label: '현장', value: l.site_name || '현장 미지정' },
        { label: '작업 내용', value: l.content },
        { label: '참석·서명', value: `${sigs.length}명 · ${signedCountOf(sigs)}/${sigs.length} 서명` },
        { label: '사진', value: `${ph.length}장` },
      ],
    });
    if (!ok) return;
    let storageNote = '';
    try {
      // 1) 현장 사진 · 서명 이미지 정리 — 실패해도 DB 삭제는 막지 않고 안내만 한다
      const paths: string[] = [
        ...ph,
        ...sigs.filter((s) => s.signed && s.signature_path).map((s) => s.signature_path as string),
      ];
      if (paths.length) {
        try {
          const { error: sErr } = await supabase.storage.from(TBM_BUCKET).remove(paths);
          if (sErr) storageNote = '사진·서명 파일은 정리하지 못했어요(권한 또는 이미 삭제됨).';
        } catch {
          storageNote = '사진·서명 파일은 정리하지 못했어요.';
        }
      }
      // 2) 일지 삭제 — tbm_signatures 는 FK ON DELETE CASCADE 로 함께 지워진다 (RLS: 같은 회사 admin)
      const { data, error } = await supabase.from('tbm_logs').delete()
        .eq('id', l.id).eq('company_id', me.companyId).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        toast.error('삭제하지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
        return;
      }
      setLogs((prev) => prev.filter((x) => x.id !== l.id));
      setSigsByLog((prev) => { const next = { ...prev }; delete next[l.id]; return next; });
      setOpenId((cur) => (cur === l.id ? null : cur));
      if (storageNote) toast.info(`TBM 일지를 삭제했어요 — ${dateLabel(l.work_date)} · ${l.content}. ${storageNote}`);
      else toast.success(`TBM 일지를 삭제했어요 — ${dateLabel(l.work_date)} · ${l.content}`);
    } catch (e: any) {
      toast.error('TBM 일지를 삭제하지 못했어요: ' + (e?.message || '알 수 없는 오류'));
    }
  };

  // ─── 점검용 PDF (인쇄/PDF 저장) ───
  const printedAt = () => kstDateTime(new Date().toISOString());

  const onPrintList = async () => {
    if (!me || printing) return;
    setPrinting(true);
    try {
      const rows = view.map((l) => {
        const sigs = sigsByLog[l.id] || [];
        const w = writerOf(l);
        return {
          date: dateShort(l.work_date),
          team: l.team || TEAM_NONE,
          site: l.site_name || '현장 미지정',
          content: l.content,
          writer: w.name,
          total: sigs.length,
          signed: signedCountOf(sigs),
          photos: photoPathsOf(l).length,
          status: statusFor(l),
        };
      });
      const summary = [
        `<span>작성 <b>${view.length}건</b></span>`,
        `<span>서명완료 <b>${view.filter((l) => statusFor(l) === 'done').length}건</b></span>`,
        `<span>미서명 <b>${view.filter((l) => statusFor(l) === 'unsig').length}건</b></span>`,
        `<span>사진누락 <b>${view.filter((l) => statusFor(l) === 'nophoto').length}건</b></span>`,
      ].join('');
      const html = buildTbmPrintListHtml({
        companyName: me.companyName, ym, team: team === '전체' ? '전체 팀' : team,
        statusLabel: status === '전체' ? '전체 상태' : statusOf(status).label,
        rows, summary, printedAt: printedAt(),
      });
      const ok = await printTbmHtml(html, `TBM 일지 점검 보고서 ${ym}`);
      if (ok) toast.success(`점검용 PDF — ${ymLabel(ym)} · ${filterLabel} ${view.length}건을 인쇄 창으로 열었어요. ‘PDF로 저장’을 선택하세요.`);
      else toast.error('인쇄 창을 열지 못했어요. 브라우저 팝업 차단을 확인해 주세요.');
    } finally {
      setPrinting(false);
    }
  };

  const onPrintDetail = async () => {
    if (!me || !modalLog || printing) return;
    setPrinting(true);
    try {
      const sigs = modalSigs;
      const html = buildTbmPrintDetailHtml({
        companyName: me.companyName, log: modalLog, sigs, status: statusFor(modalLog),
        photoUrls: modalImgs.photos, sigUrls: modalImgs.sigs, printedAt: printedAt(),
      });
      const ok = await printTbmHtml(html, `TBM 일지 ${modalLog.work_date}`);
      if (ok) toast.success('점검용 PDF — 이 일지 1건을 체크리스트·사진·서명과 함께 인쇄 창으로 열었어요. ‘PDF로 저장’을 선택하세요.');
      else toast.error('인쇄 창을 열지 못했어요. 브라우저 팝업 차단을 확인해 주세요.');
    } finally {
      setPrinting(false);
    }
  };

  // 필터 칩(팀 · 상태) — 글자 길이와 상관없이 같은 폭으로 칼각 정렬
  const chipRef = useUniformChips<HTMLDivElement>([phase, teamOptions.join('|'), team, status, ym]);

  // ─── 렌더: 로딩 ───
  if (phase === 'loading') {
    return (
      <div className="lf-tbm tbm-adm" data-tbm="admin">
        <div className="tbm-loading" role="status">불러오는 중…</div>
        <TabBar active="tbm" />
      </div>
    );
  }

  // ─── 렌더: 꺼진 회사 안내 ───
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-tbm tbm-adm" data-tbm="admin">
        <main className="tbm-center">
          <section className="card tbm-notice" data-testid="tbm-disabled">
            <span className="tbm-notice-ic" aria-hidden="true"><TbmIcon name="shield" size={26} /></span>
            <h1>안전교육 · TBM 일지 + 서명은 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="tbm-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘안전교육 · TBM 일지 + 서명’ 애드온을 켜면 팀원이 제출한 TBM 일지의 서명·사진 누락을
              한눈에 점검하고 상세에서 서명 원본까지 확인하며 점검용 PDF로 인쇄할 수 있어요. 지금은 아무 데이터도 불러오거나 저장하지 않아요.
            </p>
            <Link href="/dashboard" className="btn-soft">대시보드로 돌아가기</Link>
          </section>
        </main>
        <TabBar active="tbm" />
      </div>
    );
  }

  const mTxt = ym === thisYm ? '이번 달' : `${Number(ym.slice(5, 7))}월`;
  const viewRows = view.slice(0, limit);
  const moreCount = view.length - viewRows.length;
  const kpiCards = [
    {
      k: 'k1', ic: 'clipboard' as const, lbl: `${mTxt} 작성 건수`, val: String(kpi.written), unit: '건',
      sub: `필요 ${kpi.expected}건 중 ${kpi.pct}% (누락 ${Math.max(0, kpi.expected - kpi.written)}건)`, bar: kpi.pct,
    },
    {
      k: 'k2', ic: 'pen' as const, lbl: '서명 완료율', val: String(kpi.signRate), unit: '%',
      sub: `서명완료 ${kpi.done}건 · 미서명 ${kpi.unsig}건`, bar: kpi.signRate,
    },
    {
      k: 'k3', ic: 'users' as const, lbl: '미작성 팀', val: String(kpi.missingCount), unit: '팀',
      sub: kpi.missingTeams.length ? `${kpi.missingTeams.join(', ')} · ${dateShort(kpi.missingDate)} 미작성` : `${dateShort(kpi.missingDate)} 모두 작성 완료`,
      bar: team === '전체' ? (allTeams.length ? (kpi.missingCount / allTeams.length) * 100 : 0) : (kpi.missingCount ? 100 : 0),
    },
    {
      k: 'k4', ic: 'alert' as const, lbl: '점검 경고', val: String(kpi.warn), unit: '건',
      sub: `미서명 ${kpi.unsig}건 · 사진누락 ${kpi.nophoto}건`,
      bar: kpi.written ? Math.min(100, Math.round((kpi.warn / kpi.written) * 100)) : 0,
    },
  ];

  const modalStatus: TbmStatus | null = modalLog ? statusFor(modalLog) : null;
  const modalChecks = modalLog ? checksOf(modalLog.checks) : null;
  const modalPhotos = modalLog ? photoPathsOf(modalLog) : [];
  const signedModal = signedCountOf(modalSigs);

  return (
    <div className="lf-tbm tbm-adm" data-tbm="admin">
      <div className="adm-main">
        <header className="adm-top">
          <div>
            <h1 className="adm-h1">TBM 일지 <span className="addon-tag">애드온</span></h1>
            <p className="adm-sub">안전교육 · TBM 일지 보관·점검 — 서명·사진 누락을 한눈에, 상세에서 서명 원본까지</p>
          </div>
          <div className="adm-top-r">
            <Link href="/tbm" className="btn-soft" data-testid="tbm-go-my">내 TBM 일지 →</Link>
          </div>
        </header>

        <main className="adm-body">
          <div id="kpiWrap">
            <div className="kpi-scope">
              <b data-testid="tbm-kpi-title">{ymLabel(ym)}{team === '전체' ? ' · 전체 팀' : ` · ${team}`}</b>
              <span data-testid="tbm-kpi-scope">작성 기준일 {dateShort(kpi.missingDate)} · 평일 {workdaysInMonth(ym).length}일</span>
            </div>
            <div className="kpi-grid" id="kpiGrid" aria-label={`${mTxt} TBM 요약`} data-testid="tbm-kpi">
              {kpiCards.map((c) => (
                <div key={c.k} className={`card kpi ${c.k}`}>
                  <div className="kpi-top">
                    <span className="kpi-ico"><TbmIcon name={c.ic} size={17} /></span>
                    <span className="kpi-lbl">{c.lbl}</span>
                  </div>
                  <div className="kpi-val" data-kpi={c.k} data-testid={`tbm-kpi-${c.k}`}>
                    {c.val}<span className="unit">{c.unit}</span>
                  </div>
                  <div className="kpi-sub">{c.sub}</div>
                  <div className="kpi-bar"><i style={{ width: `${Math.max(0, Math.min(100, c.bar))}%` }} /></div>
                </div>
              ))}
            </div>
          </div>

          <section className="card adm-tools" aria-label="조회 조건">
            <div className="tools-row1">
              <div className="adm-nav" role="group" aria-label="월 이동">
                <button type="button" className="sq-btn" aria-label="이전 달" data-testid="tbm-mon-prev" onClick={() => setYm(ymAdd(ym, -1))}>
                  <TbmIcon name="chevL" size={16} />
                </button>
                <span className="month-lbl" data-testid="tbm-mon-lbl">{ymLabel(ym)}</span>
                <button type="button" className="sq-btn" aria-label="다음 달" data-testid="tbm-mon-next" onClick={() => setYm(ymAdd(ym, 1))}>
                  <TbmIcon name="chevR" size={16} />
                </button>
                <button type="button" className="mini-btn" data-testid="tbm-mon-now" disabled={ym === thisYm} onClick={() => setYm(thisYm)}>
                  이번 달
                </button>
              </div>
              <div className="tools-sp" />
            </div>
            <div className="filters" ref={chipRef}>
              <div className="frow">
                <span className="flbl">팀</span>
                <div className="chips" role="group" aria-label="팀 필터" data-testid="tbm-team-chips">
                  {teamOptions.map((t) => (
                    <button
                      key={t} type="button" className="chip" data-team={t}
                      aria-pressed={team === t} data-testid={`tbm-team-${t}`}
                      onClick={() => { setTeam(t); setLimit(PAGE); }}
                    >
                      {t} <span className="cnt">{teamCounts[t] ?? 0}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="frow">
                <span className="flbl">상태</span>
                <div className="chips" role="group" aria-label="상태 필터" data-testid="tbm-status-chips">
                  {STATUS_TABS.map((t) => (
                    <button
                      key={t.key} type="button" className="chip" data-status={t.key}
                      aria-pressed={status === t.key} data-testid={`tbm-status-${t.key}`}
                      onClick={() => { setStatus(t.key); setLimit(PAGE); }}
                    >
                      {t.label} <span className="cnt">{counts[t.key] ?? 0}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="tools-row2">
              <span className="result-count" data-testid="tbm-count">
                조건에 맞는 일지 <b>{view.length}건</b>
                {view.length > viewRows.length ? ` · 화면에 ${viewRows.length}건 표시` : ''}
                {team !== '전체' || status !== '전체' ? ' · 필터 적용 중' : ''}
              </span>
              <button type="button" className="btn-pdf" data-testid="tbm-pdf-list" disabled={printing} onClick={onPrintList}>
                <TbmIcon name="pdf" size={16} />이번 달 점검용 PDF 저장
              </button>
            </div>
          </section>

          <section aria-label="TBM 일지 목록">
            {!loading && view.length === 0 ? (
              <div className="card empty-state" data-testid="tbm-empty">
                <span className="empty-ico"><TbmIcon name="shield" size={30} /></span>
                <div className="empty-title">조건에 맞는 TBM 일지가 없어요</div>
                <div className="empty-sub">
                  ‘{ymLabel(ym)}’ · {team === '전체' ? '전체 팀' : team} · {status === '전체' ? '전체 상태' : statusOf(status).label} 조건에 해당하는 일지가 없어요. 필터를 바꾸거나 초기화해 보세요.
                </div>
                <button type="button" className="btn-soft" data-testid="tbm-filter-clear" onClick={clearFilters}>필터 초기화</button>
              </div>
            ) : (
              <>
                <div className="tbl-wrap card" data-testid="tbm-table-wrap">
                  <table className="adm-tbl">
                    <thead>
                      <tr><th>일자</th><th>팀</th><th>현장 · 작업 내용</th><th>인원</th><th>서명</th><th>사진</th><th>상태</th><th>상세</th><th>관리</th></tr>
                    </thead>
                    <tbody data-testid="tbm-tbody">
                      {loading && logs.length === 0 ? (
                        <tr><td colSpan={9}><div className="empty-state" role="status">불러오는 중…</div></td></tr>
                      ) : viewRows.map((l) => {
                        const sigs = sigsByLog[l.id] || [];
                        const s = signedCountOf(sigs);
                        const n = sigs.length;
                        const ph = photoPathsOf(l);
                        const w = writerOf(l);
                        const st = statusFor(l);
                        return (
                          <tr key={l.id} data-id={l.id} data-testid={`tbm-row-${l.id}`}>
                            <td>
                              <div className="cell-date"><b>{dateShort(l.work_date)}</b><span>{kstHHmm(l.created_at)}</span></div>
                            </td>
                            <td><span className="cell-team">{l.team || TEAM_NONE}</span></td>
                            <td>
                              <div className="cell-site"><b>{l.content}</b><span>{(l.site_name || '현장 미지정')} · 작성 {w.name}</span></div>
                            </td>
                            <td><span className="cell-num">{n}<small>명</small></span></td>
                            <td><span className={`cell-num${s < n ? ' warn' : ''}`}>{s}<small>/{n}</small></span></td>
                            <td>
                              {ph.length ? (
                                <>
                                  <span className="thumb-mini">
                                    {photoThumb[ph[0]] ? <img src={photoThumb[ph[0]]} alt="현장 사진" /> : <TbmIcon name="image" size={14} />}
                                  </span>{' '}
                                  <span className="cell-num">{ph.length}<small>장</small></span>
                                </>
                              ) : (
                                <span className="thumb-none">사진 없음</span>
                              )}
                            </td>
                            <td><TbmStatusBadge status={st} /></td>
                            <td>
                              <button type="button" className="btn-detail" data-testid={`tbm-detail-${l.id}`} onClick={() => openRow(l.id)}>상세</button>
                            </td>
                            <td>
                              <button
                                type="button" className="lf-delbtn" data-testid={`tbm-del-${l.id}`}
                                aria-label={`${dateLabel(l.work_date)} ${l.content} TBM 일지 삭제`}
                                onClick={() => askDeleteLog(l)}
                              >
                                <TbmIcon name="trash" size={14} />삭제
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {view.length > viewRows.length && (
                    <div className="more-row" data-testid="tbm-more-row">
                      <button type="button" className="more-btn" data-testid="tbm-more" onClick={() => setLimit((v) => v + PAGE)}>
                        더 보기 ({moreCount}건 남음)
                      </button>
                    </div>
                  )}
                </div>

                <div className="m-list" data-testid="tbm-cards">
                  {loading && logs.length === 0 ? (
                    <div className="card"><div className="empty-state" role="status">불러오는 중…</div></div>
                  ) : viewRows.map((l) => {
                    const sigs = sigsByLog[l.id] || [];
                    const s = signedCountOf(sigs);
                    const n = sigs.length;
                    const ph = photoPathsOf(l).length;
                    const w = writerOf(l);
                    const st = statusFor(l);
                    return (
                      <article className="m-card" key={l.id} data-id={l.id} data-testid={`tbm-card-${l.id}`}>
                        <div className="m-card-head">
                          <div className="m-card-meta"><b>{dateShort(l.work_date)}</b> · {kstHHmm(l.created_at)}</div>
                          <TbmStatusBadge status={st} />
                        </div>
                        <div className="m-card-title">{l.content}</div>
                        <div className="m-card-site">{l.team || TEAM_NONE} · {l.site_name || '현장 미지정'} · 작성 {w.name}</div>
                        <div className="m-card-stats">
                          <span>참석 <b>{n}명</b></span>
                          <span>서명 <b className={s < n ? 'warn' : ''}>{s}/{n}</b></span>
                          <span>{ph ? `사진 ${ph}장` : '사진 없음'}</span>
                        </div>
                        <div className="m-card-foot">
                          <button
                            type="button" className="lf-delbtn" data-testid={`tbm-del-m-${l.id}`}
                            aria-label={`${dateLabel(l.work_date)} ${l.content} TBM 일지 삭제`}
                            onClick={() => askDeleteLog(l)}
                          >
                            <TbmIcon name="trash" size={14} />삭제
                          </button>
                          <button type="button" className="btn-detail" data-testid={`tbm-detail-m-${l.id}`} onClick={() => openRow(l.id)}>상세 보기</button>
                        </div>
                      </article>
                    );
                  })}
                  {view.length > viewRows.length && (
                    <div className="more-row" data-testid="tbm-more-row-m" style={{ borderTop: 0 }}>
                      <button type="button" className="more-btn" data-testid="tbm-more-m" onClick={() => setLimit((v) => v + PAGE)}>
                        더 보기 ({moreCount}건 남음)
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          <p className="mock-note adm-note">
            일지의 상태는 참석자 서명과 현장 사진에서 자동으로 계산돼요 — 미서명 참석자가 있으면 ‘미서명’, 사진이 없으면 ‘사진누락’.
            현장 사진·서명은 회사·본인(관리자는 회사 전체)만 볼 수 있는 비공개 저장소에 보관돼요.
          </p>
        </main>
      </div>

      {modalLog && modalStatus && modalChecks && (
        <TbmModal
          kicker={`TBM 일지 상세 · ${dateLabel(modalLog.work_date)} · ${modalLog.team || TEAM_NONE} · ${modalLog.id.slice(0, 8)}`}
          title={modalLog.content}
          onClose={() => setOpenId(null)}
          testId="tbm-modal"
        >
          <div className="dt-meta">
            <div className="dt-cell"><span>팀</span><b>{modalLog.team || TEAM_NONE}</b></div>
            <div className="dt-cell"><span>작성자 · 시각</span><b>{writerOf(modalLog).name} · {kstHHmm(modalLog.created_at)}</b></div>
            <div className="dt-cell"><span>현장</span><b>{modalLog.site_name || '현장 미지정'}</b></div>
            <div className="dt-cell"><span>참석 · 서명</span><b>{modalSigs.length}명 · {signedModal}/{modalSigs.length} 서명</b></div>
          </div>

          {modalStatus === 'unsig' && (
            <div className="dt-warn w-unsig" data-testid="tbm-modal-warn">
              <TbmIcon name="alert" size={16} />
              <span>
                미서명 {modalSigs.length - signedModal}명 — {modalSigs.filter((s) => !(s.signed && s.signature_path)).map((s) => s.attendee_name).join(', ')} 서명이 빠져 있어요. 공단·노동부 점검 시 지적 대상이 됩니다.
              </span>
            </div>
          )}
          {modalStatus === 'nophoto' && (
            <div className="dt-warn w-nophoto" data-testid="tbm-modal-warn">
              <TbmIcon name="camera" size={16} />
              <span>현장 사진 누락 — 사진 없이 서명만 있는 일지는 점검 대비가 약해요.</span>
            </div>
          )}

          <div className="dt-sec">
            <h3><TbmIcon name="shield" size={15} />안전 체크리스트 {TBM_CHECK_ITEMS.length}항목</h3>
            <div className="dt-chk" data-testid="tbm-modal-checks">
              {TBM_CHECK_ITEMS.map((c) => {
                const on = !!modalChecks[c.id];
                return (
                  <div key={c.id} className={`dt-chk-item${on ? '' : ' unchecked'}`} data-checked={on}>
                    <TbmIcon name={on ? 'check' : 'close'} size={14} /><span>{c.label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="dt-sec">
            <h3><TbmIcon name="camera" size={15} />현장 사진 {modalPhotos.length}장</h3>
            {modalPhotos.length ? (
              <div className="dt-photos" data-testid="tbm-modal-photos">
                {modalPhotos.map((p, i) => (
                  <div className="dt-photo" key={p}>
                    {modalImgs.loading && !modalImgs.photos[i] ? (
                      <div className="img-ph"><span>사진을 불러오는 중…</span></div>
                    ) : modalImgs.photos[i] ? (
                      <img className="dt-photo-img" src={modalImgs.photos[i]} alt={`현장 사진 ${i + 1}`} />
                    ) : (
                      <div className="img-ph"><span>{modalImgs.err || '사진을 불러오지 못했어요.'}</span></div>
                    )}
                    <span className="photo-cap">현장 사진 {i + 1}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="dt-noitem">현장 사진 없음 — 사진 누락</div>
            )}
          </div>

          <div className="dt-sec">
            <h3><TbmIcon name="pen" size={15} />참석자 서명 {signedModal} / {modalSigs.length} (손글씨 원본)</h3>
            {modalSigs.length ? (
              <div className="dt-sigs" data-testid="tbm-modal-sigs">
                {modalSigs.map((s) => {
                  const ok = s.signed && s.signature_path;
                  const url = modalImgs.sigs[s.id];
                  return (
                    <div className={`dt-sig${ok ? '' : ' miss'}`} key={s.id} data-signed={ok}>
                      <div className="dt-sig-head">
                        <b>{s.attendee_name} <span style={{ fontWeight: 700, color: 'var(--muted)' }}>{s.attendee_role || ''}</span></b>
                        <span>{ok ? '서명 완료' : '미서명'}</span>
                      </div>
                      {ok ? (
                        url ? (
                          <img className="dt-sig-img" src={url} alt={`${s.attendee_name} 서명`} data-testid={`tbm-modal-sig-img-${s.id}`} />
                        ) : (
                          <div className="img-ph sig-loading"><span>{modalImgs.err || '서명을 불러오는 중…'}</span></div>
                        )
                      ) : (
                        <div className="sig-missing" data-testid={`tbm-modal-sig-missing-${s.id}`}>서명 없음</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="dt-noitem">참석자 서명 없음</div>
            )}
          </div>

          <div className="mm-foot">
            <span className="mm-tip">공단·노동부 점검 대응 — 체크리스트·사진·서명을 1건 PDF로 묶어 보관</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="lf-delbtn is-lg" data-testid="tbm-btn-delete" onClick={() => askDeleteLog(modalLog)}>
                <TbmIcon name="trash" size={16} />일지 삭제
              </button>
              <button type="button" className="btn" data-testid="tbm-modal-close" onClick={() => setOpenId(null)}>닫기</button>
              <button type="button" className="btn-pdf-pri" data-testid="tbm-pdf-detail" disabled={printing} onClick={onPrintDetail}>
                <TbmIcon name="pdf" size={17} />점검용 PDF 저장
              </button>
            </div>
          </div>
        </TbmModal>
      )}

      <TabBar active="tbm" />
    </div>
  );
}
