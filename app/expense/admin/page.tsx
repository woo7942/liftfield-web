'use client';

// app/expense/admin/page.tsx
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 관리자용 승인·정산 (/expense/admin · role=admin/super_admin)
//   · 회사 스위치 companies.feature_flags.addons.expense === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사는 안내 화면만 보여 주고 어떤 데이터도 불러오거나 쓰지 않는다
//   · role 가드: 팀원은 /expense 로 · 개인 계정은 /work 로
//   · KPI 4칸(이번 달 총 청구액[법인/개인 비중 함께] · 승인 대기 · 승인 완료 · 반려)
//   · 월 이동 · 직원(검색 드롭다운)/항목/상태 필터 · PC 표 / 모바일 카드
//   · 직원별 정산 합계 — 영수증은 개인별 청구이므로 직원명 중심으로 합계·목록을 보여 준다 (팀은 작은 보조 표시)
//   · 행을 누르면 영수증 확대 모달(비공개 버킷 서명 URL) → 승인 / 반려(반려 사유 필수)
//   · 정산 CSV 실제 다운로드(직원명 컬럼 앞쪽 · 화면 필터 반영 · UTF-8 BOM) · 승인/반려는 같은 회사 admin 만(RLS)
//   · 81단계: 경비 정산서 PDF(A안 · 브라우저 인쇄 + A4 @media print) 미리보기 모달(ExpenseStatement)
//     + 0건 필터 토스트 가드(CSV·PDF) + 승인/반려 후·?status= 딥링크 0건일 때 ‘전체’ 자동 전환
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
  EXPENSE_CATEGORIES, EXPENSE_RECEIPT_BUCKET, EXPENSE_REJECT_MAX,
  buildExpenseCsvRows, catOf, dateFull, dateKo, dateShort, downloadCsv, expenseCsvFilename, expenseDbError,
  kstDateStr, kstDateTime, monthRange, statusOf, toCsv, won, ymAdd, ymLabel, ymOf,
  type ExpenseClaim, type ExpenseStatementRow,
} from '@/lib/expense';
import ExpModal from '@/components/expense/ExpModal';
import ExpenseStatement from '@/components/expense/ExpenseStatement';
import { CatChip, ExpIcon, KvGrid, PayPill, StatusBadge, Who } from '@/components/expense/parts';

interface Me { uid: string; name: string; role: string; companyId: string; companyName: string }
interface Member { id: string; name: string; team: string; role: string }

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

// 81단계: 딥링크(?status=pending) 0건 폴백 안내 문구
function deepEmptyNote(st: 'pending' | 'approved' | 'rejected'): string {
  if (st === 'approved') return '승인완료된 청구가 없어 전체로 보여드려요.';
  if (st === 'rejected') return '반려된 청구가 없어 전체로 보여드려요.';
  return '승인대기 중인 청구가 없어 전체로 보여드려요.';
}

// 81단계: 정산서 미리보기 스냅샷 (미리보기를 연 시점의 필터·목록·출력 시각을 고정)
interface PdfSnapshot {
  ym: string;
  printedAt: string;
  rows: ExpenseStatementRow[];
  empLabel: string;
  catLabel: string;
  statusLabel: string;
}

// 73단계: 딥링크(/expense/admin?status=pending) — useSearchParams 는 Suspense 경계 안에서 읽는다.
export default function ExpenseAdminPage() {
  return (
    <Suspense fallback={<div className="lf-exp exp-adm" data-exp="admin"><div className="exp-loading" role="status">불러오는 중…</div></div>}>
      <ExpenseAdminInner />
    </Suspense>
  );
}

function ExpenseAdminInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();

  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [claims, setClaims] = useState<ExpenseClaim[]>([]);
  const [loading, setLoading] = useState(false);

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);
  const [ym, setYm] = useState(thisYm);
  const [emp, setEmp] = useState('전체');      // 직원 필터 — '전체' 또는 user_id
  const [empOpen, setEmpOpen] = useState(false);
  const [empQuery, setEmpQuery] = useState('');
  const [cat, setCat] = useState('전체');
  const [status, setStatus] = useState<'전체' | 'pending' | 'approved' | 'rejected'>(() => {
    const q = searchParams.get('status');
    return q === 'pending' || q === 'approved' || q === 'rejected' ? q : '전체';
  });
  // 73단계: 딥링크(?status=pending)로 들어왔는데 이번 달에 해당 상태 청구가 없으면 가장 최근 해당 청구의 달로 이동
  const deepStatus = searchParams.get('status');
  const deepCheckedRef = useRef(false);
  // 81단계: 딥링크 자동 전환 ⓑ — 해당 상태가 0건이면 ‘전체’로(회사 전체에 없을 때) + 로딩된 달 추적
  const deepEligible = deepStatus === 'pending' || deepStatus === 'approved' || deepStatus === 'rejected';
  const [deepProbeDone, setDeepProbeDone] = useState(false);
  const deepFallbackRef = useRef(false);
  const [loadedYm, setLoadedYm] = useState('');
  // 81단계: 정산서 PDF 미리보기 스냅샷 (null 이면 닫힘)
  const [pv, setPv] = useState<PdfSnapshot | null>(null);

  // 모달
  const [openId, setOpenId] = useState<string | null>(null);
  const [img, setImg] = useState<{ loading: boolean; url: string; err: string }>({ loading: false, url: '', err: '' });
  const [rejReason, setRejReason] = useState('');
  const [rejErr, setRejErr] = useState('');
  const [busy, setBusy] = useState(false);
  const rejRef = useRef<HTMLInputElement | null>(null);
  const empRef = useRef<HTMLDivElement | null>(null);
  const empBtnRef = useRef<HTMLButtonElement | null>(null);
  const empSearchRef = useRef<HTMLInputElement | null>(null);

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
    const uRes = await supabase.from('users').select('id, name, team, role, super_admin, account_type').eq('company_id', cid);
    if (uRes.error) toast.error('직원 목록을 불러오지 못했어요: ' + uRes.error.message);
    const mem: Member[] = ((uRes.data || []) as any[])
      .filter((u) => u && u.super_admin !== true)
      .map((u) => ({ id: String(u.id), name: String(u.name || ''), team: String(u.team || ''), role: String(u.role || 'member') }));
    mem.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    setMembers(mem);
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
      setLoadedYm(ym);
      setLoading(false);
    })();
    return () => { alive = false; };
  }, [phase, ym, me, toast]);

  // 73단계 + 81단계: 딥링크 상태 필터가 이번 달에 없으면 가장 최근 해당 청구의 달로 자동 이동
  useEffect(() => {
    if (phase !== 'ready' || !me || deepCheckedRef.current) return;
    if (!deepEligible) return;
    if (loading) return;
    deepCheckedRef.current = true;
    if (ym !== thisYm || claims.some((c) => c.status === deepStatus)) { setDeepProbeDone(true); return; }
    (async () => {
      const { data } = await supabase.from('expense_claims').select('spent_on')
        .eq('company_id', me.companyId).eq('status', deepStatus)
        .order('spent_on', { ascending: false }).limit(1);
      const sd = (data || [])[0]?.spent_on;
      if (sd && ymOf(String(sd)) !== ym) setYm(ymOf(String(sd)));
      setDeepProbeDone(true);
    })();
  }, [phase, me, deepEligible, deepStatus, loading, claims, ym, thisYm]);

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

  // ─── 직원 필터 옵션 (회사 직원 전원 + 이번 달 청구에만 있는 이름) ───
  const empOptions = useMemo(() => {
    const map = new Map<string, { key: string; name: string; team: string; count: number }>();
    for (const m of members) map.set(m.id, { key: m.id, name: m.name || '이름 없음', team: m.team || '', count: 0 });
    for (const c of claims) {
      if (!map.has(c.user_id)) {
        const mm = memberOf(c);
        map.set(c.user_id, { key: c.user_id, name: mm.name, team: mm.team || '', count: 0 });
      }
      map.get(c.user_id)!.count += 1;
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }, [members, claims, memberOf]);

  const empShown = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    if (!q) return empOptions;
    return empOptions.filter((o) => o.name.toLowerCase().includes(q));
  }, [empOptions, empQuery]);

  const empLabel = useMemo(() => {
    if (emp === '전체') return '전체 직원';
    const m = memberMap.get(emp);
    if (m && m.name) return m.name;
    const c = claims.find((x) => x.user_id === emp);
    return c ? memberOf(c).name : '직원';
  }, [emp, memberMap, claims, memberOf]);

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

  const pickEmp = useCallback((key: string) => {
    setEmp(key); setEmpOpen(false); setEmpQuery('');
  }, []);

  // ─── 계산 ───
  const base = useMemo(
    () => claims.filter((c) => (emp === '전체' || c.user_id === emp) && (cat === '전체' || c.category === cat)),
    [claims, emp, cat],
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

  // 81단계: 딥링크 자동 전환 ⓑ — 회사 전체에 해당 상태 청구가 없어 화면에 0건이면(전체는 1건 이상) ‘전체’로 자동 전환 + 안내
  useEffect(() => {
    if (phase !== 'ready' || !me || !deepEligible) return;
    if (!deepProbeDone || loading || loadedYm !== ym) return;
    if (deepFallbackRef.current) return;
    const ds = deepStatus as 'pending' | 'approved' | 'rejected';
    if ((counts[ds] || 0) > 0) { deepFallbackRef.current = true; return; }
    if ((counts['전체'] || 0) === 0) { deepFallbackRef.current = true; return; }
    deepFallbackRef.current = true;
    if (status === ds) {
      setStatus('전체');
      toast.info(deepEmptyNote(ds));
    }
  }, [phase, me, deepEligible, deepStatus, deepProbeDone, loading, loadedYm, ym, counts, status, toast]);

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

  // ─── 직원별 정산 합계 — 월 · 직원 · 항목 필터 범위(base)에서 직원별로 묶는다 ───
  const empSummary = useMemo(() => {
    const map = new Map<string, { key: string; name: string; team: string; count: number; total: number; approvedAmt: number; pendingN: number; rejectedN: number }>();
    for (const c of base) {
      const mm = memberOf(c);
      let r = map.get(c.user_id);
      if (!r) { r = { key: c.user_id, name: mm.name, team: mm.team || '', count: 0, total: 0, approvedAmt: 0, pendingN: 0, rejectedN: 0 }; map.set(c.user_id, r); }
      const amt = Number(c.amount) || 0;
      r.count += 1; r.total += amt;
      if (c.status === 'approved') r.approvedAmt += amt;
      else if (c.status === 'pending') r.pendingN += 1;
      else if (c.status === 'rejected') r.rejectedN += 1;
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko'));
  }, [base, memberOf]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (emp !== '전체') parts.push(empLabel);
    if (cat !== '전체') parts.push(catOf(cat).label);
    if (status !== '전체') parts.push(statusOf(status).label);
    return parts.length ? '필터: ' + parts.join(' · ') : '필터: 전체';
  }, [emp, empLabel, cat, status]);

  const clearFilters = () => {
    setEmp('전체'); setEmpOpen(false); setEmpQuery(''); setCat('전체'); setStatus('전체');
    toast.info('필터를 초기화했어요.');
  };

  // ─── 승인 / 반려 ───
  const modalClaim = openId ? (claims.find((c) => c.id === openId) || null) : null;

  // 81단계: 승인·반려 직후 현재 상태 필터의 남은 건수가 0이고 다른 상태에 건수가 있으면 ‘전체’로 자동 전환 + 토스트 안내
  const applyDecided = (row: ExpenseClaim, doneLabel: string): boolean => {
    const next = claims.map((x) => (x.id === row.id ? row : x));
    setClaims(next);
    if (status !== '전체') {
      const baseNext = next.filter((c) => (emp === '전체' || c.user_id === emp) && (cat === '전체' || c.category === cat));
      const remain = baseNext.filter((c) => c.status === status).length;
      if (remain === 0 && baseNext.length > 0) {
        setStatus('전체');
        toast.success(`${doneLabel} — ${statusOf(status).label} 0건이 되어 ‘전체’로 바꿨어요.`);
        return true;
      }
    }
    return false;
  };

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
      if (!applyDecided(row, '승인 완료')) toast.success('승인 완료 — ‘승인 완료’ 합계에 바로 반영했어요.');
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
      if (!applyDecided(row, '반려 처리')) toast.success('반려 처리했어요 · 사유를 함께 기록했어요.');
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
        { label: '직원명', value: `${mm.name}${mm.team ? ` · ${mm.team}` : ''}` },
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

  // ─── 81단계: 0건 안내 문구 — 내려받기(CSV·PDF) 전에 어떤 필터 때문에 0건인지 한 줄로 알려 준다 ───
  const emptyHint = (): string => {
    if (status !== '전체' && (counts[status] || 0) === 0) {
      const sl = statusOf(status).label;
      if ((counts['전체'] || 0) > 0) return `지금 ‘${sl}’ 0건이에요 — ‘전체’(${counts['전체']}건)로 바꾼 뒤 다시 눌러 주세요.`;
      if (claims.length === 0) return `지금 ‘${sl}’ 0건이에요 — 다른 달을 골라 주세요.`;
      return '지금 필터에 맞는 청구가 없어요 — 필터 초기화를 누른 뒤 다시 시도해 주세요.';
    }
    if ((counts['전체'] || 0) === 0) {
      if (claims.length === 0) return '이 달에는 청구가 없어요 — 다른 달을 골라 주세요.';
      return '지금 필터에 맞는 청구가 없어요 — 필터 초기화를 누른 뒤 다시 시도해 주세요.';
    }
    return '내려받을 청구가 없어요.';
  };

  // ─── CSV 다운로드 (실제 파일 · 화면 필터 반영) ───
  const onCsv = () => {
    if (!me) return;
    if (view.length === 0) { toast.info(emptyHint()); return; }
    const total = view.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const csvRows = buildExpenseCsvRows(view.map((c) => {
      const mm = memberOf(c);
      return {
        spent_on: c.spent_on,
        user_name: mm.name,
        team: mm.team || '',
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
    downloadCsv(expenseCsvFilename(ym, emp === '전체' ? '전체 직원' : empLabel), toCsv(csvRows));
    toast.success(`엑셀(CSV) 다운로드 — ${me.companyName} · ${ymLabel(ym)} · ${view.length}건 · ${won(total)}`);
  };

  // ─── 81단계: 정산서 PDF 미리보기 (0건이면 인쇄하지 않고 안내 토스트 · 필터 결과를 스냅샷으로 고정) ───
  const onPdf = () => {
    if (!me) return;
    if (view.length === 0) { toast.info(emptyHint()); return; }
    setPv({
      ym,
      printedAt: kstDateTime(new Date().toISOString()),
      rows: view.map((c) => {
        const mm = memberOf(c);
        return {
          spent_on: c.spent_on,
          user_name: mm.name,
          team: mm.team || '',
          category: c.category,
          pay_method: c.pay_method,
          amount: c.amount,
          site_name: c.site_name,
          memo: c.memo,
          status: c.status,
        };
      }),
      empLabel: emp === '전체' ? '전체' : empLabel,
      catLabel: cat === '전체' ? '전체' : catOf(cat).label,
      statusLabel: status === '전체' ? '전체' : statusOf(status).label,
    });
  };

  // 필터 칩(항목) — 글자 길이·아이콘 유무와 상관없이 같은 폭으로 칼각 정렬 (상태 seg 는 CSS grid 로 같은 폭 · 직원은 검색 드롭다운)
  const chipRef = useUniformChips<HTMLElement>([phase, empOptions.map((o) => o.key).join('|'), emp, cat, status, ym]);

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
  const scopeTxt = (emp === '전체' && cat === '전체')
    ? '전체'
    : [emp === '전체' ? null : empLabel, cat === '전체' ? null : catOf(cat).label].filter(Boolean).join(' · ');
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
            <p className="pg-sub">직원이 올린 영수증을 확인하고 승인·반려하세요. 처리하는 즉시 합계에 반영돼요.</p>
          </div>
          <div className="pg-tools">
            <span className="anchor-chip" data-testid="exp-today">
              <ExpIcon name="calendar" size={14} /><span>{dateFull(today)} 기준</span>
            </span>
            <Link href="/expense" className="btn-soft adm-toplink" data-testid="exp-go-my">내 경비 청구 →</Link>
            <button type="button" className="btn-csv" id="csvBtn" data-testid="exp-csv" onClick={onCsv}>
              <ExpIcon name="download" size={16} />정산 엑셀(CSV) 다운로드
            </button>
            <button type="button" className="btn-pdf" id="pdfBtn" data-testid="exp-pdf" onClick={onPdf}>
              <ExpIcon name="files" size={16} />정산서 PDF<span className="new-dot">NEW</span>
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
            <span className="f-lbl" id="lblEmp">직원</span>
            <div className={`emp-pick${empOpen ? ' open' : ''}`} ref={empRef}>
              <button
                type="button" className={`emp-btn${emp !== '전체' ? ' on' : ''}`} id="empBtn" ref={empBtnRef}
                data-testid="exp-emp-trigger" aria-haspopup="listbox" aria-expanded={empOpen} aria-labelledby="lblEmp empBtnLbl"
                onClick={() => setEmpOpen((o) => !o)}
              >
                {emp !== '전체'
                  ? <span className="avatar av-sm" aria-hidden="true">{empLabel.slice(0, 2)}</span>
                  : <span className="emp-btn-ic" aria-hidden="true"><ExpIcon name="users" size={16} /></span>}
                <span className="emp-btn-lbl" id="empBtnLbl" data-testid="exp-emp-label">{empLabel}</span>
                <ExpIcon name="chevD" size={15} />
              </button>
              {empOpen && (
                <div className="emp-pop" data-testid="exp-emp-panel">
                  <div className="emp-search">
                    <ExpIcon name="search" size={14} />
                    <input
                      ref={empSearchRef} className="emp-search-in" type="text" placeholder="직원 이름 검색"
                      aria-label="직원 이름 검색" autoComplete="off" value={empQuery} data-testid="exp-emp-search"
                      onChange={(e) => setEmpQuery(e.target.value)}
                    />
                  </div>
                  <div className="emp-list" role="listbox" aria-labelledby="lblEmp" data-testid="exp-emp-list">
                    {!empQuery.trim() && (
                      <button
                        type="button" role="option" aria-selected={emp === '전체'}
                        className={`emp-opt${emp === '전체' ? ' on' : ''}`} data-emp="전체" data-testid="exp-emp-opt-all"
                        onClick={() => pickEmp('전체')}
                      >
                        <span className="emp-opt-ic" aria-hidden="true"><ExpIcon name="users" size={15} /></span>
                        <span className="emp-opt-txt"><b>전체 직원</b><span>{empOptions.length}명 · {claims.length}건</span></span>
                      </button>
                    )}
                    {empShown.map((o) => (
                      <button
                        key={o.key} type="button" role="option" aria-selected={emp === o.key}
                        className={`emp-opt${emp === o.key ? ' on' : ''}`} data-emp={o.name} data-emp-key={o.key} data-testid={`exp-emp-opt-${o.key}`}
                        onClick={() => pickEmp(o.key)}
                      >
                        <span className="avatar av-sm" aria-hidden="true">{o.name.slice(0, 2)}</span>
                        <span className="emp-opt-txt"><b>{o.name}</b>{o.team ? <span>{o.team}</span> : null}</span>
                        <span className="emp-opt-n">{o.count}건</span>
                      </button>
                    ))}
                    {empShown.length === 0 && (
                      <div className="emp-none" data-testid="exp-emp-none">‘{empQuery.trim()}’ 이름의 직원이 없어요</div>
                    )}
                  </div>
                </div>
              )}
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

        <section className="card emp-sum-card" aria-label="직원별 정산 합계" data-testid="exp-emp-summary">
          <div className="emp-sum-head">
            <h2 className="emp-sum-title"><ExpIcon name="users" size={17} />직원별 정산 합계</h2>
            <span className="emp-sum-scope" data-testid="exp-emp-sum-scope">{mTxt} · {scopeTxt} · {empSummary.length}명</span>
          </div>
          {empSummary.length === 0 ? (
            <div className="emp-sum-none">이 범위에 청구한 직원이 없어요.</div>
          ) : (
            <div className="emp-sum-list" data-testid="exp-emp-sum-list">
              {empSummary.map((r) => {
                const on = emp === r.key;
                return (
                  <button
                    key={r.key} type="button" className={`emp-sum-row${on ? ' on' : ''}`}
                    data-emp-key={r.key} data-emp={r.name} data-testid={`exp-emp-sum-${r.key}`} aria-pressed={on}
                    aria-label={`${r.name} ${r.count}건 ${won(r.total)}${on ? ' — 누르면 직원 필터 해제' : ' — 이 직원 청구만 보기'}`}
                    onClick={() => pickEmp(on ? '전체' : r.key)}
                  >
                    <Who name={r.name} team={r.team} />
                    <span className="es-meta">
                      <span className="es-n">{r.count}건</span>
                      <span className="es-ok">승인 {won(r.approvedAmt)}</span>
                      {r.pendingN > 0 && <span className="es-wait">대기 {r.pendingN}건</span>}
                      {r.rejectedN > 0 && <span className="es-rej">반려 {r.rejectedN}건</span>}
                    </span>
                    <b className="es-total">{won(r.total)}</b>
                  </button>
                );
              })}
            </div>
          )}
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
                <th>날짜</th><th>직원명</th><th>항목</th><th>결제수단</th><th>현장 · 메모</th>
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
                    <td><Who name={mm.name} team={mm.team} /></td>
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
                  <Who name={mm.name} team={[mm.team, dateShort(c.spent_on)].filter(Boolean).join(' · ')} />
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
                ['직원명', <Who key="w" name={mWho.name} team={[mWho.team, roleLabel(mWho.role)].filter(Boolean).join(' · ')} />],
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
      {pv && me && (
        <ExpenseStatement
          companyName={me.companyName}
          ym={pv.ym}
          ymLabel={ymLabel(pv.ym)}
          printedAt={pv.printedAt}
          rows={pv.rows}
          empLabel={pv.empLabel}
          catLabel={pv.catLabel}
          statusLabel={pv.statusLabel}
          onClose={() => setPv(null)}
        />
      )}
      <TabBar active="expense" />
    </div>
  );
}
