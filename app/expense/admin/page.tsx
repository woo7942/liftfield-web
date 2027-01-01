'use client';

// app/expense/admin/page.tsx
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 관리자용 승인·정산 (/expense/admin · role=admin/super_admin)
//   · 회사 스위치 companies.feature_flags.addons.expense === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사는 안내 화면만 보여 주고 어떤 데이터도 불러오거나 쓰지 않는다
//   · role 가드: 팀원은 /expense 로 · 개인 계정은 /work 로
//   · KPI 4칸(이번 달 총 청구액[법인/개인 비중 함께] · 승인 대기 · 승인 완료 · 반려)
//   · 월 이동 · 팀/항목/상태 필터 · PC 표 / 모바일 카드
//   · 행을 누르면 영수증 확대 모달(비공개 버킷 서명 URL) → 승인 / 반려(반려 사유 필수)
//   · 정산 CSV 실제 다운로드(화면 필터 반영 · UTF-8 BOM) · 승인/반려는 같은 회사 admin 만(RLS)
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import { useUniformChips } from '@/lib/useUniformChips';
import {
  EXPENSE_CATEGORIES, EXPENSE_RECEIPT_BUCKET, EXPENSE_REJECT_MAX,
  buildExpenseCsvRows, catOf, dateFull, dateKo, dateShort, downloadCsv, expenseCsvFilename, expenseDbError,
  kstDateStr, kstDateTime, monthRange, statusOf, toCsv, won, ymAdd, ymLabel, ymOf,
  type ExpenseClaim,
} from '@/lib/expense';
import ExpModal from '@/components/expense/ExpModal';
import { CatChip, ExpIcon, KvGrid, PayPill, StatusBadge, Who } from '@/components/expense/parts';

interface Me { uid: string; name: string; role: string; companyId: string; companyName: string }
interface Member { id: string; name: string; team: string; role: string }

const TEAM_NONE = '팀 없음';
const STATUS_TABS: { key: '전체' | 'pending' | 'approved' | 'rejected'; label: string }[] = [
  { key: '전체', label: '전체' },
  { key: 'pending', label: '승인대기' },
  { key: 'approved', label: '승인완료' },
  { key: 'rejected', label: '반려' },
];

function roleLabel(role: string): string {
  if (role === 'admin') return '관리자';
  if (role === 'super_admin') return '개발자';
  return '팀원';
}

export default function ExpenseAdminPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();

  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [claims, setClaims] = useState<ExpenseClaim[]>([]);
  const [loading, setLoading] = useState(false);

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);
  const [ym, setYm] = useState(thisYm);
  const [team, setTeam] = useState('전체');
  const [cat, setCat] = useState('전체');
  const [status, setStatus] = useState<'전체' | 'pending' | 'approved' | 'rejected'>('전체');

  // 모달
  const [openId, setOpenId] = useState<string | null>(null);
  const [img, setImg] = useState<{ loading: boolean; url: string; err: string }>({ loading: false, url: '', err: '' });
  const [rejReason, setRejReason] = useState('');
  const [rejErr, setRejErr] = useState('');
  const [busy, setBusy] = useState(false);
  const rejRef = useRef<HTMLInputElement | null>(null);

  // ─── 인증 + 관리자 가드 + 회사 스위치(addons.expense) 확인 ───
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
      if (!isAdmin) { router.replace('/expense'); return; }
      let on = false;
      let cname = '';
      try {
        const { data: co } = await supabase.from('companies').select('feature_flags, company_name, name').eq('id', u.company_id).maybeSingle();
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.expense === true;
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
      .filter((u) => u && u.super_admin !== true)
      .map((u) => ({ id: String(u.id), name: String(u.name || ''), team: String(u.team || ''), role: String(u.role || 'member') }));
    const listed = ((tRes.data || []) as any[]).map((t) => String(t.name || '')).filter(Boolean);
    const present = new Set(mem.map((m) => m.team).filter(Boolean));
    const teams: string[] = [];
    for (const t of listed) if (present.has(t) && !teams.includes(t)) teams.push(t);
    for (const m of mem) if (m.team && !teams.includes(m.team)) teams.push(m.team);
    const idx = new Map(teams.map((t, i) => [t, i]));
    mem.sort((a, b) => (idx.get(a.team) ?? 99) - (idx.get(b.team) ?? 99) || a.name.localeCompare(b.name, 'ko'));
    setMembers(mem);
    setTeamNames(teams);
  }, [toast]);

  // ─── 월별 청구 불러오기 ───
  useEffect(() => {
    if (phase !== 'ready' || !me) return;
    let alive = true;
    setLoading(true);
    (async () => {
      const { from, to } = monthRange(ym);
      const { data, error } = await supabase.from('expense_claims').select('*')
        .eq('company_id', me.companyId)
        .gte('spent_on', from).lte('spent_on', to)
        .order('spent_on', { ascending: false }).order('created_at', { ascending: false });
      if (!alive) return;
      if (error) toast.error('경비 청구를 불러오지 못했어요: ' + error.message);
      setClaims(((data || []) as ExpenseClaim[]));
      setLoading(false);
    })();
    return () => { alive = false; };
  }, [phase, ym, me, toast]);

  // 모달이 열릴 때 반려 입력 초기화 + 영수증 서명 URL (비공개 버킷 → 10분 서명 URL)
  useEffect(() => {
    setRejReason('');
    setRejErr('');
    if (!openId) { setImg({ loading: false, url: '', err: '' }); return; }
    const claim = claims.find((c) => c.id === openId);
    if (!claim) { setOpenId(null); return; }
    let alive = true;
    setImg({ loading: true, url: '', err: '' });
    (async () => {
      try {
        const { data, error } = await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).createSignedUrl(claim.receipt_path, 600);
        if (!alive) return;
        if (error || !data?.signedUrl) throw error || new Error('no signed url');
        setImg({ loading: false, url: data.signedUrl, err: '' });
      } catch {
        if (alive) setImg({ loading: false, url: '', err: '영수증 사진을 불러오지 못했어요.' });
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  const memberMap = useMemo(() => {
    const m = new Map<string, Member>();
    for (const x of members) m.set(x.id, x);
    return m;
  }, [members]);

  const memberOf = useCallback((c: ExpenseClaim): { name: string; team: string; role: string } => {
    const m = memberMap.get(c.user_id);
    return {
      name: m?.name || c.user_name || '이름 없음',
      team: m?.team || '',
      role: m?.role || 'member',
    };
  }, [memberMap]);

  const teamOf = useCallback((c: ExpenseClaim): string => memberOf(c).team || TEAM_NONE, [memberOf]);

  // ─── 계산 ───
  const base = useMemo(
    () => claims.filter((c) => (team === '전체' || teamOf(c) === team) && (cat === '전체' || c.category === cat)),
    [claims, team, cat, teamOf],
  );
  const counts = useMemo(() => {
    const c = { '전체': base.length, pending: 0, approved: 0, rejected: 0 } as Record<string, number>;
    for (const x of base) c[x.status] = (c[x.status] || 0) + 1;
    return c;
  }, [base]);
  const view = useMemo(
    () => (status === '전체' ? base : base.filter((c) => c.status === status)),
    [base, status],
  );

  const kpi = useMemo(() => {
    const total = base.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const wait = base.filter((c) => c.status === 'pending');
    const app = base.filter((c) => c.status === 'approved');
    const rej = base.filter((c) => c.status === 'rejected');
    const sum = (arr: ExpenseClaim[]) => arr.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const corpAmt = base.filter((c) => c.pay_method === 'corp').reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const corpPct = total ? Math.round((corpAmt / total) * 100) : 0;
    return {
      total, waitAmt: sum(wait), waitN: wait.length,
      appAmt: sum(app), appN: app.length,
      rejAmt: sum(rej), rejN: rej.length,
      corpAmt, persAmt: total - corpAmt, corpPct, persPct: total ? 100 - corpPct : 0,
    };
  }, [base]);

  const teamOptions = useMemo(() => {
    const hasNone = claims.some((c) => teamOf(c) === TEAM_NONE);
    return ['전체', ...teamNames, ...(hasNone ? [TEAM_NONE] : [])];
  }, [claims, teamNames, teamOf]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (team !== '전체') parts.push(team);
    if (cat !== '전체') parts.push(catOf(cat).label);
    if (status !== '전체') parts.push(statusOf(status).label);
    return parts.length ? '필터: ' + parts.join(' · ') : '필터: 전체';
  }, [team, cat, status]);

  const clearFilters = () => {
    setTeam('전체'); setCat('전체'); setStatus('전체');
    toast.info('필터를 초기화했어요.');
  };

  // ─── 승인 / 반려 ───
  const modalClaim = openId ? (claims.find((c) => c.id === openId) || null) : null;

  const doApprove = async (c: ExpenseClaim) => {
    if (busy || !me) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from('expense_claims').update({
        status: 'approved', reject_reason: null, decided_by: me.uid, decided_at: new Date().toISOString(),
      }).eq('id', c.id).eq('company_id', me.companyId).eq('status', 'pending').select('*').single();
      if (error) {
        toast.error(String(error.code) === 'PGRST116'
          ? '이미 처리된 청구예요. 목록을 새로고침해 주세요.'
          : expenseDbError(error));
        return;
      }
      const row = data as ExpenseClaim;
      setClaims((prev) => prev.map((x) => (x.id === row.id ? row : x)));
      toast.success('승인 완료 — ‘승인 완료’ 합계에 바로 반영했어요.');
    } catch (e: any) {
      toast.error(e?.message || '승인 처리하지 못했어요.');
    } finally {
      setBusy(false);
    }
  };

  const doReject = async (c: ExpenseClaim) => {
    if (busy || !me) return;
    const reason = rejReason.trim().slice(0, EXPENSE_REJECT_MAX);
    if (!reason) {
      setRejErr('반려 사유를 입력해 주세요.');
      try { rejRef.current?.focus(); } catch { /* noop */ }
      return;
    }
    setRejErr('');
    setBusy(true);
    try {
      const { data, error } = await supabase.from('expense_claims').update({
        status: 'rejected', reject_reason: reason, decided_by: me.uid, decided_at: new Date().toISOString(),
      }).eq('id', c.id).eq('company_id', me.companyId).eq('status', 'pending').select('*').single();
      if (error) {
        toast.error(String(error.code) === 'PGRST116'
          ? '이미 처리된 청구예요. 목록을 새로고침해 주세요.'
          : expenseDbError(error));
        return;
      }
      const row = data as ExpenseClaim;
      setClaims((prev) => prev.map((x) => (x.id === row.id ? row : x)));
      toast.success('반려 처리했어요 · 사유를 함께 기록했어요.');
    } catch (e: any) {
      toast.error(e?.message || '반려 처리하지 못했어요.');
    } finally {
      setBusy(false);
    }
  };

  // ─── 관리자 전용 삭제(65단계) — 확인 모달 → Storage 영수증 정리(실패해도 DB 삭제 진행) → expense_claims DELETE ───
  const askDeleteClaim = async (c: ExpenseClaim) => {
    if (!me || busy) return;
    const mm = memberOf(c);
    const cc = catOf(c.category);
    const ok = await confirm({
      title: '경비 청구를 삭제할까요?',
      body: '삭제하면 되돌릴 수 없어요. 영수증 사진과 청구 기록이 함께 지워지고, 합계에서도 빠집니다.',
      confirmLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
      details: [
        { label: '날짜', value: `${c.spent_on} (${dateKo(c.spent_on)})` },
        { label: '신청자', value: `${mm.name}${mm.team ? ` · ${mm.team}` : ''}` },
        { label: '항목', value: cc.label },
        { label: '금액', value: won(c.amount) },
        { label: '상태', value: statusOf(c.status).label },
        { label: '현장', value: c.site_name || '연결 없음' },
      ],
    });
    if (!ok) return;
    setBusy(true);
    let storageNote = '';
    try {
      // 1) 영수증 첨부 정리 — 실패해도 DB 삭제는 막지 않고 안내만 한다
      if (c.receipt_path) {
        try {
          const { error: sErr } = await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).remove([c.receipt_path]);
          if (sErr) storageNote = '영수증 사진은 정리하지 못했어요(권한 또는 이미 삭제됨).';
        } catch {
          storageNote = '영수증 사진은 정리하지 못했어요.';
        }
      }
      // 2) 청구 기록 삭제 — RLS: 같은 회사 admin 만
      const { data, error } = await supabase.from('expense_claims').delete()
        .eq('id', c.id).eq('company_id', me.companyId).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        toast.error('삭제하지 못했어요 — 이미 삭제됐거나 권한이 없어요.');
        return;
      }
      setClaims((prev) => prev.filter((x) => x.id !== c.id));
      setOpenId((cur) => (cur === c.id ? null : cur));
      if (storageNote) toast.info(`경비 청구를 삭제했어요 — ${mm.name} · ${won(c.amount)}. ${storageNote}`);
      else toast.success(`경비 청구를 삭제했어요 — ${mm.name} · ${won(c.amount)}`);
    } catch (e: any) {
      toast.error('경비 청구를 삭제하지 못했어요: ' + (e?.message || '알 수 없는 오류'));
    } finally {
      setBusy(false);
    }
  };

  // ─── CSV 다운로드 (실제 파일 · 화면 필터 반영) ───
  const onCsv = () => {
    if (!me) return;
    const total = view.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const csvRows = buildExpenseCsvRows(view.map((c) => {
      const mm = memberOf(c);
      return {
        spent_on: c.spent_on,
        team: mm.team || TEAM_NONE,
        user_name: mm.name,
        category: c.category,
        pay_method: c.pay_method,
        amount: c.amount,
        site_name: c.site_name,
        memo: c.memo,
        status: c.status,
        reject_reason: c.reject_reason,
        created_at: c.created_at,
        decided_at: c.decided_at,
        decided_by_name: c.decided_by ? (memberMap.get(c.decided_by)?.name || '') : '',
      };
    }), filterSummary.replace('필터: ', ''));
    downloadCsv(expenseCsvFilename(ym, team), toCsv(csvRows));
    toast.success(`엑셀(CSV) 다운로드 — ${me.companyName} · ${ymLabel(ym)} · ${view.length}건 · ${won(total)}`);
  };

  // 필터 칩(팀 · 항목) — 글자 길이·아이콘 유무와 상관없이 같은 폭으로 칼각 정렬 (상태 seg 는 CSS grid 로 같은 폭)
  const chipRef = useUniformChips<HTMLElement>([phase, teamOptions.join('|'), team, cat, status, ym]);

  // ─── 렌더: 로딩 ───
  if (phase === 'loading') {
    return (
      <div className="lf-exp exp-adm" data-exp="admin">
        <div className="exp-loading" role="status">불러오는 중…</div>
        <TabBar active="expense" />
      </div>
    );
  }

  // ─── 렌더: 꺼진 회사 안내 ───
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-exp exp-adm" data-exp="admin">
        <main className="exp-center">
          <section className="card exp-notice" data-testid="exp-disabled">
            <span className="exp-notice-ic" aria-hidden="true"><ExpIcon name="receipt" size={26} /></span>
            <h1>현장 경비·영수증 청구는 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="exp-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘현장 경비·영수증’ 애드온을 켜면 팀원이 올린 영수증을 확인·승인·반려하고
              월별 정산을 내려받을 수 있어요. 지금은 아무 데이터도 불러오거나 저장하지 않아요.
            </p>
            <Link href="/dashboard" className="btn-soft">대시보드로 돌아가기</Link>
          </section>
        </main>
        <TabBar active="expense" />
      </div>
    );
  }

  const mTxt = ym === thisYm ? '이번 달' : `${Number(ym.slice(5, 7))}월`;
  const scopeTxt = (team === '전체' && cat === '전체')
    ? '전체'
    : [team === '전체' ? null : team, cat === '전체' ? null : catOf(cat).label].filter(Boolean).join(' · ');
  const viewTotal = view.reduce((a, c) => a + (Number(c.amount) || 0), 0);

  const emptyBlock = (
    <div className="empty" data-testid="exp-empty">
      <ExpIcon name="filter" size={30} />
      <div className="empty-title">조건에 맞는 청구가 없어요</div>
      <div className="empty-sub">{ymLabel(ym)} · {filterSummary.replace('필터: ', '')}</div>
      <button type="button" className="btn-soft" data-testid="exp-filter-clear" onClick={clearFilters}>필터 초기화</button>
    </div>
  );

  const openRow = (id: string) => { if (!busy) setOpenId(id); };

  const mCat = modalClaim ? catOf(modalClaim.category) : null;
  const mWho = modalClaim ? memberOf(modalClaim) : null;
  const modalDeleteBtn = modalClaim ? (
    <button
      type="button" className="lf-delbtn is-lg exp-modal-del" data-testid="exp-btn-delete" disabled={busy}
      onClick={() => askDeleteClaim(modalClaim)}
    >
      <ExpIcon name="trash" size={16} />기록 삭제
    </button>
  ) : null;

  return (
    <div className="lf-exp exp-adm" data-exp="admin">
      <header className="exp-adm-top">
        <PageTitleLogo size={26} className="brand-logo" />
        <span className="brand-name">LiftField</span>
        <span className="brand-page">경비 승인·정산</span>
        <span className="addon-tag">ADD-ON</span>
      </header>

      <main className="adm-wrap">
        <div className="pg-head">
          <div>
            <p className="crumb">애드온 › 경비·영수증 (ADD-ON) · {me.companyName}</p>
            <h1 className="pg-title">경비 승인·정산</h1>
            <p className="pg-sub">팀원이 올린 영수증을 확인하고 승인·반려하세요. 처리하는 즉시 합계에 반영돼요.</p>
          </div>
          <div className="pg-tools">
            <span className="anchor-chip" data-testid="exp-today">
              <ExpIcon name="calendar" size={14} /><span>{dateFull(today)} 기준</span>
            </span>
            <Link href="/expense" className="btn-soft adm-toplink" data-testid="exp-go-my">내 경비 청구 →</Link>
            <button type="button" className="btn-csv" id="csvBtn" data-testid="exp-csv" onClick={onCsv}>
              <ExpIcon name="download" size={16} />정산 엑셀(CSV) 다운로드
            </button>
          </div>
        </div>

        <section className="kpi-grid" id="kpiGrid" aria-label={`${mTxt} 경비 요약`} data-testid="exp-kpi">
          <div className="card kpi k1">
            <div className="kpi-top">
              <span className="kpi-ico"><ExpIcon name="wallet" size={17} /></span>
              <span className="kpi-lbl">{mTxt} 총 청구액</span>
            </div>
            <div className="kpi-val" data-kpi="total" data-testid="exp-kpi-total">{won(kpi.total)}</div>
            <div className="kpi-sub" data-kpi="total-sub">{base.length}건 · {scopeTxt} 기준</div>
            <div className="mix-bar" aria-hidden="true">
              <i className="mix-corp" style={{ width: `${kpi.corpPct}%` }} />
              <i className="mix-pers" style={{ width: `${kpi.persPct}%` }} />
            </div>
            <div className="mix-legend">
              <span><i className="lg-corp" />법인카드 {kpi.corpPct}%</span>
              <span><i className="lg-pers" />개인(카드+현금) {kpi.persPct}%</span>
            </div>
          </div>

          <div className="card kpi k2">
            <div className="kpi-top">
              <span className="kpi-ico"><ExpIcon name="clock" size={17} /></span>
              <span className="kpi-lbl">승인 대기</span>
            </div>
            <div className="kpi-val" data-kpi="pending" data-testid="exp-kpi-pending">{won(kpi.waitAmt)}</div>
            <div className="kpi-sub" data-kpi="pending-sub">{kpi.waitN}건 · 승인을 기다려요</div>
          </div>

          <div className="card kpi k3">
            <div className="kpi-top">
              <span className="kpi-ico"><ExpIcon name="check" size={17} /></span>
              <span className="kpi-lbl">승인 완료</span>
            </div>
            <div className="kpi-val" data-kpi="approved" data-testid="exp-kpi-approved">{won(kpi.appAmt)}</div>
            <div className="kpi-sub" data-kpi="approved-sub">{kpi.appN}건 승인 완료</div>
          </div>

          <div className="card kpi k4">
            <div className="kpi-top">
              <span className="kpi-ico"><ExpIcon name="alert" size={17} /></span>
              <span className="kpi-lbl">반려</span>
            </div>
            <div className="kpi-val" data-kpi="rejected" data-testid="exp-kpi-rejected">{won(kpi.rejAmt)}</div>
            <div className="kpi-sub" data-kpi="rejected-sub">{kpi.rejN}건 · 사유와 함께 반려</div>
          </div>
        </section>

        <section className="card filter-card" aria-label="월 이동과 필터" ref={chipRef}>
          <div className="f-row f-row-between">
            <div className="mon-nav" role="group" aria-label="월 이동">
              <button type="button" className="mon-btn" id="monPrev" aria-label="이전 달" data-testid="exp-mon-prev" onClick={() => setYm(ymAdd(ym, -1))}>
                <ExpIcon name="chevL" size={16} />
              </button>
              <span className="mon-lbl" id="monLbl" data-testid="exp-mon-lbl">{ymLabel(ym)}</span>
              <button type="button" className="mon-btn" id="monNext" aria-label="다음 달" data-testid="exp-mon-next" onClick={() => setYm(ymAdd(ym, 1))}>
                <ExpIcon name="chevR" size={16} />
              </button>
              <button type="button" className="mon-now" id="monNow" data-testid="exp-mon-now" disabled={ym === thisYm} onClick={() => setYm(thisYm)}>
                이번 달
              </button>
            </div>
            <div className="seg" id="statusSeg" role="group" aria-label="상태 필터" data-testid="exp-status-seg">
              {STATUS_TABS.map((t) => (
                <button
                  key={t.key} type="button" className={`seg-btn${status === t.key ? ' on' : ''}`}
                  data-status={t.key} aria-pressed={status === t.key} data-testid={`exp-status-${t.key}`}
                  onClick={() => setStatus(t.key)}
                >
                  {t.label}<span className="cnum">{counts[t.key] ?? 0}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="f-row">
            <span className="f-lbl" id="lblTeam">팀</span>
            <div className="f-chips" id="teamChips" role="group" aria-labelledby="lblTeam" data-testid="exp-team-chips">
              {teamOptions.map((t) => (
                <button
                  key={t} type="button" className={`chip${team === t ? ' on' : ''}`}
                  data-team={t} aria-pressed={team === t}
                  onClick={() => setTeam(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="f-row">
            <span className="f-lbl" id="lblCatF">항목</span>
            <div className="f-chips" id="catChips" role="group" aria-labelledby="lblCatF" data-testid="exp-cat-chips">
              <button type="button" className={`chip${cat === '전체' ? ' on' : ''}`} data-cat="전체" aria-pressed={cat === '전체'} onClick={() => setCat('전체')}>
                전체
              </button>
              {EXPENSE_CATEGORIES.map((c) => (
                <button
                  key={c.key} type="button" className={`chip${cat === c.key ? ' on' : ''}`}
                  data-cat={c.key} aria-pressed={cat === c.key}
                  onClick={() => setCat(c.key)}
                >
                  <ExpIcon name={c.icon} size={14} />{c.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <div className="list-meta">
          <span className="list-sum" id="listSum" data-testid="exp-list-sum">
            표시 <b>{view.length}건</b> · <b>{won(viewTotal)}</b>
          </span>
          <span className="hint" id="listHint" data-testid="exp-filter-hint">{filterSummary}</span>
        </div>

        <section className="card tbl-card" aria-label="경비 청구 목록 (PC 표)">
          <table className="tbl">
            <thead>
              <tr>
                <th>날짜</th><th>신청자</th><th>항목</th><th>결제수단</th><th>현장 · 메모</th>
                <th className="th-amt">금액</th><th>상태</th><th></th>
              </tr>
            </thead>
            <tbody id="tblBody" data-testid="exp-tbl-body">
              {loading && claims.length === 0 ? (
                <tr><td colSpan={8}><div className="empty" role="status">불러오는 중…</div></td></tr>
              ) : view.length === 0 ? (
                <tr><td colSpan={8}>{emptyBlock}</td></tr>
              ) : view.map((c) => {
                const mm = memberOf(c);
                const cc = catOf(c.category);
                return (
                  <tr
                    key={c.id} className="claim-row" data-id={c.id} data-testid={`exp-row-${c.id}`} tabIndex={0} role="button"
                    aria-label={`${mm.name} ${cc.label} ${won(c.amount)} ${statusOf(c.status).label} — 영수증 보기`}
                    onClick={() => openRow(c.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(c.id); } }}
                  >
                    <td className="td-date">{dateShort(c.spent_on)}</td>
                    <td><Who name={mm.name} team={mm.team || TEAM_NONE} /></td>
                    <td><CatChip cat={c.category} /></td>
                    <td><PayPill pay={c.pay_method} /></td>
                    <td className="td-memo">
                      <b>{c.memo || cc.label}</b>
                      {c.site_name
                        ? <span><ExpIcon name="building" size={12} />{c.site_name}</span>
                        : <span className="no-site">현장 연결 없음</span>}
                    </td>
                    <td className="td-amt">{won(c.amount)}</td>
                    <td><StatusBadge status={c.status} /></td>
                    <td className="td-chev td-act">
                      <span className="td-act-in">
                        <button
                          type="button" className="lf-delbtn" data-testid={`exp-del-${c.id}`}
                          aria-label={`${mm.name} ${cc.label} ${won(c.amount)} 청구 삭제`}
                          onClick={(e) => { e.stopPropagation(); askDeleteClaim(c); }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
                        >
                          <ExpIcon name="trash" size={14} />삭제
                        </button>
                        <ExpIcon name="chevR" size={15} />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <div className="claim-cards" id="claimCards" aria-label="경비 청구 목록 (모바일 카드)" data-testid="exp-claim-cards">
          {loading && claims.length === 0 ? (
            <div className="card"><div className="empty" role="status">불러오는 중…</div></div>
          ) : view.length === 0 ? (
            <div className="card">{emptyBlock}</div>
          ) : view.map((c) => {
            const mm = memberOf(c);
            const cc = catOf(c.category);
            return (
              <button
                key={c.id} type="button" className="claim-card" data-id={c.id} data-testid={`exp-card-${c.id}`}
                aria-label={`${mm.name} ${cc.label} ${won(c.amount)} ${statusOf(c.status).label} — 영수증 보기`}
                onClick={() => openRow(c.id)}
              >
                <span className="cc-top">
                  <Who name={mm.name} team={`${mm.team || TEAM_NONE} · ${dateShort(c.spent_on)}`} />
                  <StatusBadge status={c.status} />
                </span>
                <span className="cc-mid"><CatChip cat={c.category} /><PayPill pay={c.pay_method} /></span>
                <span className="cc-memo">{c.memo || cc.label}</span>
                <span className="cc-bot">
                  <span className="cc-meta">
                    {c.site_name ? <><ExpIcon name="building" size={12} />{c.site_name}</> : '현장 연결 없음'}
                  </span>
                  <b className="cc-amt">{won(c.amount)}</b>
                </span>
                {c.status === 'rejected' && c.reject_reason ? (
                  <span className="cc-reason"><ExpIcon name="alert" size={13} /><span>반려 사유: {c.reject_reason}</span></span>
                ) : null}
              </button>
            );
          })}
        </div>

        <p className="mock-note adm-note">
          행을 누르면 영수증이 커지고, 그 자리에서 승인하거나 반려 사유를 적어 반려할 수 있어요.
          영수증 사진은 회사·본인(관리자는 회사 전체)만 볼 수 있는 비공개 저장소에 보관되고, 승인·반려는 사유와 함께 청구에 기록돼요.
        </p>
      </main>

      {modalClaim && mCat && mWho && (
        <ExpModal
          kicker={`영수증 · ${statusOf(modalClaim.status).label}`}
          title={modalClaim.memo || `${mCat.label} ${won(modalClaim.amount)}`}
          onClose={() => setOpenId(null)}
          busy={busy}
          testId="exp-modal"
        >
          <div className="m-grid">
            <div className="m-receipt">
              {img.loading ? (
                <div className="exp-img-ph" data-testid="exp-img-loading">
                  <ExpIcon name="image" size={30} /><span>영수증 사진을 불러오는 중…</span>
                </div>
              ) : img.url ? (
                <img className="exp-img" data-testid="exp-modal-img" alt="영수증 사진 확대" src={img.url} />
              ) : (
                <div className="exp-img-ph" data-testid="exp-img-error">
                  <ExpIcon name="alert" size={30} /><span>{img.err || '영수증 사진을 불러오지 못했어요.'}</span>
                </div>
              )}
              <span className="rc-cap">영수증 사진 · 비공개 보관</span>
            </div>
            <div className="m-info">
              <div className="m-amt-row">
                <b className="m-amt" id="modalAmt" data-testid="exp-modal-amt">{won(modalClaim.amount)}</b>
                <span id="modalBadge" data-testid="exp-modal-badge"><StatusBadge status={modalClaim.status} /></span>
              </div>
              <KvGrid items={[
                ['신청자', <Who key="w" name={mWho.name} team={[mWho.team, roleLabel(mWho.role)].filter(Boolean).join(' · ')} />],
                ['날짜', <>{modalClaim.spent_on} <span className="sub">({dateKo(modalClaim.spent_on)})</span></>],
                ['항목', <CatChip key="c" cat={modalClaim.category} />],
                ['결제수단', <PayPill key="p" pay={modalClaim.pay_method} />],
                ['현장', modalClaim.site_name ? <>{modalClaim.site_name}</> : <span className="sub">연결 안 함</span>],
                ['메모', modalClaim.memo ? <>{modalClaim.memo}</> : <span className="sub">없음</span>],
                ['제출', <>{kstDateTime(modalClaim.created_at)}</>],
              ]} />

              {modalClaim.status === 'pending' ? (
                <>
                  <div className="m-actions" id="mActions" data-testid="exp-modal-actions">
                    <label className="m-actions-lbl" htmlFor="rejInput">
                      <ExpIcon name="alert" size={14} />반려 사유 <span className="hint">— 반려할 때만 적어 주세요</span>
                    </label>
                    <input
                      className={`rej-input${rejErr ? ' err' : ''}`} type="text" id="rejInput" ref={rejRef}
                      maxLength={EXPENSE_REJECT_MAX} placeholder="예: 영수증 금액과 청구 금액이 달라요" autoComplete="off"
                      value={rejReason} data-testid="exp-rej-input"
                      onChange={(e) => { setRejReason(e.target.value.slice(0, EXPENSE_REJECT_MAX)); if (rejErr) setRejErr(''); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); doReject(modalClaim); } }}
                    />
                    {rejErr && (
                      <div className="form-err" id="rejErr" role="alert" style={{ marginTop: 0 }} data-testid="exp-rej-err">
                        <ExpIcon name="alert" size={15} /><span>{rejErr}</span>
                      </div>
                    )}
                    <div className="act-row">
                      <button type="button" className="act-btn act-reject" id="btnReject" data-testid="exp-btn-reject" disabled={busy} onClick={() => doReject(modalClaim)}>
                        <ExpIcon name="close" size={17} />반려
                      </button>
                      <button type="button" className="act-btn act-approve" id="btnApprove" data-testid="exp-btn-approve" disabled={busy} onClick={() => doApprove(modalClaim)}>
                        <ExpIcon name="check" size={17} />승인
                      </button>
                    </div>
                  </div>
                  <div className="m-foot">
                    {modalDeleteBtn}
                    <button type="button" className="btn-soft" id="modalFootClose" data-testid="exp-modal-close" disabled={busy} onClick={() => setOpenId(null)}>닫기</button>
                  </div>
                </>
              ) : modalClaim.status === 'approved' ? (
                <>
                  <div className="m-result res-ok" id="mResult" data-testid="exp-modal-result">
                    <ExpIcon name="check" size={16} />
                    <span><b>승인 완료</b>{modalClaim.decided_at ? ` · ${kstDateTime(modalClaim.decided_at)}` : ''}</span>
                  </div>
                  <div className="m-foot">
                    {modalDeleteBtn}
                    <button type="button" className="btn-soft" id="modalFootClose" data-testid="exp-modal-close" onClick={() => setOpenId(null)}>닫기</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="m-result res-rej" id="mResult" data-testid="exp-modal-result">
                    <ExpIcon name="alert" size={16} />
                    <span>
                      <b>반려</b>{modalClaim.decided_at ? ` · ${kstDateTime(modalClaim.decided_at)}` : ''}
                      <span className="sub">사유: {modalClaim.reject_reason || '사유 없음'}</span>
                    </span>
                  </div>
                  <div className="m-foot">
                    {modalDeleteBtn}
                    <button type="button" className="btn-soft" id="modalFootClose" data-testid="exp-modal-close" onClick={() => setOpenId(null)}>닫기</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </ExpModal>
      )}
      <TabBar active="expense" />
    </div>
  );
}
