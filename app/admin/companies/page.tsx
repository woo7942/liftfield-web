'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import AdminIcon from '@/components/ui/AdminIcon';
import OperatorShell from '@/components/admin/OperatorShell';
import { useAdminReason, adminRpcError } from '@/components/admin/AdminReasonDialog';
import { isSubscriptionExpired, daysUntil, representativeAdmin } from '@/lib/subscription';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';

interface UserDoc {
  id: string;
  name: string;
  email: string;
  role: string;
  team?: string;
  company_id?: string;
  company_display_name?: string;
  super_admin?: boolean;
  subscription_plan?: string;
  subscription_status?: string;
  subscription_end_date?: string;
  data_deletion_at?: string;
  max_members?: number;
  created_at?: string;
}

interface CompanyGroup {
  company_id: string;
  company_name: string;
  members: UserDoc[];
  admin?: UserDoc;
}

interface ApiUsage {
  api_enabled: boolean;
  active_keys: number;
  admin_keys: number;
  field_keys: number;
  total_keys: number;
  last_used_at: string | null;
  webhooks: number;
}

function formatDate(v?: string | null): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export default function AdminCompaniesPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const reasonDlg = useAdminReason();
  const [authReady, setAuthReady] = useState(false);
  const [meName, setMeName] = useState('');
  const [users, setUsers] = useState<UserDoc[]>([]);
  const [apiUsage, setApiUsage] = useState<Record<string, ApiUsage>>({});
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CompanyGroup | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);

  useEffect(() => {
    let active = true;
    // 초기 확인은 getSession()으로 한 번만 한다 — onAuthStateChange 콜백 안에서 같은 클라이언트로 다른 쿼리를 await 하면
    // 잠금이 풀리지 않아 하드 리로드 시 '권한 확인 중...' 에서 멈출 수 있다(supabase-js 알려진 함정).
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!active) return;
        if (!session) { router.push('/login'); return; }
        const { data: me } = await supabase
          .from('users')
          .select('super_admin, name')
          .eq('id', session.user.id)
          .single();
        if (!active) return;
        if (!me || me.super_admin !== true) { router.push('/'); return; }
        setMeName(me.name || '');
        setAuthReady(true);
        await loadUsers();
        await loadUsage();
      } catch {
        if (active) router.push('/');
      }
    })();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, session) => {
      if (!session) router.push('/login');
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  const loadUsage = async () => {
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) return;
      const res = await fetch('/api/admin/companies/api-usage', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      if (!res.ok) return;
      const j = await res.json();
      setApiUsage((j?.usage && typeof j.usage === 'object' ? j.usage : {}) as Record<string, ApiUsage>);
    } catch {
      /* "API 사용 중" 배지 조회 실패는 페이지를 막지 않는다 */
    }
  };

  const loadUsers = async () => {
    const { data } = await supabase
      .from('users')
      .select('*')
      .order('created_at', { ascending: false });
    setUsers((data || []) as UserDoc[]);
  };

  const companies: CompanyGroup[] = Object.values(
    users
      .filter(u => u.company_id && u.company_id !== '__system__')
      .reduce<Record<string, CompanyGroup>>((acc, u) => {
        const cid = u.company_id!;
        if (!acc[cid]) acc[cid] = { company_id: cid, company_name: u.company_display_name || cid, members: [] };
        acc[cid].members.push(u);
        if (u.role === 'admin') acc[cid].admin = u;
        return acc;
      }, {})
  ).map(c => {
    // 회사 대표 관리자(created_at 가장 이른 admin) 기준 — get_company_subscription 과 같은 규칙
    const rep = representativeAdmin(users, c.company_id);
    return rep ? { ...c, admin: rep } : c;
  }).filter(c =>
    !search ||
    c.company_name.toLowerCase().includes(search.toLowerCase()) ||
    c.company_id.toLowerCase().includes(search.toLowerCase())
  );

  const getStatusInfo = (admin?: UserDoc) => {
    if (!admin) return { badge: '관리자 없음', tone: 'neutral', daysLeft: null, daysToDelete: null };
    const plan = admin.subscription_plan || 'trial';
    const status = admin.subscription_status || 'active';
    // 만료 기준은 lib/subscription 하나로 통일 — KST 그날 23:59:59 까지 유효
    const isExpired = isSubscriptionExpired(admin.subscription_end_date);
    const daysLeft = daysUntil(admin.subscription_end_date);
    const deletionAt = admin.data_deletion_at ? new Date(admin.data_deletion_at) : null;
    const now = new Date();
    const daysToDelete = deletionAt ? Math.ceil((deletionAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : null;

    if (status === 'cancelled') return { badge: '정지됨', tone: 'danger', daysLeft, daysToDelete };
    if (plan === 'company' && status === 'active' && !isExpired) return { badge: '결제완료', tone: 'ok', daysLeft, daysToDelete };
    if (status === 'active' && !isExpired) return { badge: `체험중 D-${daysLeft}`, tone: 'info', daysLeft, daysToDelete };
    return { badge: '체험/구독 종료', tone: 'warn', daysLeft, daysToDelete };
  };

  // ── P1-1: 모든 회사 관리 조작은 사유 필수 래퍼 RPC(lf_admin_*) 로만 실행한다 ──
  const handleActivate = async (admin: UserDoc) => {
    if (!(await confirm({
      title: '결제완료(1년) 상태로 변경할까요?',
      body: `"${admin.company_display_name}" 회사를 결제완료(1년) 상태로 변경할까요?`,
      confirmLabel: '변경',
    }))) return;
    const reason = await reasonDlg.ask({
      title: '결제완료(1년) 상태로 변경할까요?',
      targetLabel: `"${admin.company_display_name}" 회사 · 관리자 ${admin.name}`,
      description: '관리자 계정의 구독을 Company 플랜 · 1년으로 바꿔요.',
      confirmLabel: '변경',
      requireReason: true,
    });
    if (reason == null) return;
    setBusyId(admin.id);
    const oneYearLater = new Date();
    oneYearLater.setFullYear(oneYearLater.getFullYear() + 1);
    const { error } = await supabase.rpc('lf_admin_update_company_subscription', {
      p_admin_id: admin.id,
      p_plan: 'company',
      p_status: 'active',
      p_end_date: oneYearLater.toISOString(),
      p_max_members: admin.max_members || 5,
      p_reason: reason,
    });
    if (error) toast.error('처리 실패: ' + adminRpcError(error));
    await loadUsers();
    setBusyId(null);
  };

  const handleExtendTrial = async (admin: UserDoc, days: number) => {
    const reason = await reasonDlg.ask({
      title: `체험 기간을 ${days}일 연장할까요?`,
      targetLabel: `"${admin.company_display_name}" 회사 · 관리자 ${admin.name}`,
      description: '관리자 계정의 체험 구독 만료일을 늘려요.',
      confirmLabel: `+${days}일`,
      requireReason: true,
    });
    if (reason == null) return;
    setBusyId(admin.id);
    const base = admin.subscription_end_date ? new Date(admin.subscription_end_date) : new Date();
    const newEnd = new Date(Math.max(base.getTime(), Date.now()) + days * 24 * 60 * 60 * 1000);
    const { error } = await supabase.rpc('lf_admin_update_company_subscription', {
      p_admin_id: admin.id,
      p_plan: 'trial',
      p_status: 'active',
      p_end_date: newEnd.toISOString(),
      p_max_members: admin.max_members || 5,
      p_reason: reason,
    });
    if (error) toast.error('처리 실패: ' + adminRpcError(error));
    await loadUsers();
    setBusyId(null);
  };

  const handleSuspend = async (admin: UserDoc) => {
    const willSuspend = admin.subscription_status !== 'cancelled';
    if (!(await confirm({
      title: willSuspend ? '회사를 정지할까요?' : '회사 정지를 해제할까요?',
      body: `"${admin.company_display_name}" 회사를 ${willSuspend ? '정지' : '정지 해제'}할까요?`,
      confirmLabel: willSuspend ? '정지' : '해제',
      danger: willSuspend,
    }))) return;
    const reason = await reasonDlg.ask({
      title: willSuspend ? '회사를 정지할까요?' : '회사 정지를 해제할까요?',
      targetLabel: `"${admin.company_display_name}" 회사 · 관리자 ${admin.name}`,
      description: willSuspend ? '구독 상태를 취소로 바꿔 회사 화면을 정지해요.' : '취소된 구독을 다시 활성 상태로 되돌려요.',
      confirmLabel: willSuspend ? '정지' : '해제',
      danger: willSuspend,
      requireReason: true,
    });
    if (reason == null) return;
    setBusyId(admin.id);
    const { error } = await supabase.rpc('lf_admin_update_company_subscription', {
      p_admin_id: admin.id,
      p_plan: admin.subscription_plan || 'trial',
      p_status: willSuspend ? 'cancelled' : 'active',
      p_end_date: admin.subscription_end_date || null,
      p_max_members: admin.max_members || 5,
      p_reason: reason,
    });
    if (error) toast.error('처리 실패: ' + adminRpcError(error));
    await loadUsers();
    setBusyId(null);
  };

  const handleScheduleDeletion = async (admin: UserDoc, days: number) => {
    if (!(await confirm({
      title: `${days}일 후 삭제 예정으로 지정할까요?`,
      body: `"${admin.company_display_name}" 회사를 ${days}일 후 삭제 예정으로 지정할까요?`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: `${days}일 후 삭제 예정으로 지정할까요?`,
      targetLabel: `"${admin.company_display_name}" 회사 · 관리자 ${admin.name}`,
      description: `${days}일 뒤 회사 데이터가 삭제될 예정으로 표시해요.`,
      confirmLabel: '삭제 예약',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    setBusyId(admin.id);
    const { error } = await supabase.rpc('lf_admin_schedule_company_deletion', {
      p_admin_id: admin.id,
      p_days: days,
      p_reason: reason,
    });
    if (error) toast.error('처리 실패: ' + adminRpcError(error));
    await loadUsers();
    setBusyId(null);
  };

  const handleCancelDeletion = async (admin: UserDoc) => {
    const reason = await reasonDlg.ask({
      title: '삭제 예약을 취소할까요?',
      targetLabel: `"${admin.company_display_name}" 회사 · 관리자 ${admin.name}`,
      description: '삭제 예정일을 지우고 회사를 계속 사용할 수 있게 되돌려요.',
      confirmLabel: '예약 취소',
      requireReason: true,
    });
    if (reason == null) return;
    setBusyId(admin.id);
    const { error } = await supabase.rpc('lf_admin_cancel_company_deletion', { p_admin_id: admin.id, p_reason: reason });
    if (error) toast.error('처리 실패: ' + adminRpcError(error));
    await loadUsers();
    setBusyId(null);
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget) return;
    if (deleteConfirmText !== deleteTarget.company_name) {
      toast.info('회사명을 정확히 입력해주세요.');
      return;
    }
    const reason = await reasonDlg.ask({
      title: `${deleteTarget.company_name} 회사를 완전히 삭제할까요?`,
      targetLabel: `"${deleteTarget.company_name}" · 팀원 ${deleteTarget.members.length}명`,
      description: '팀원·현장·승강기 캐시·초대코드가 영구 삭제돼요. 이 작업은 되돌릴 수 없어요.',
      confirmLabel: '영구 삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    setDeleteLoading(true);
    const { error } = await supabase.rpc('lf_admin_delete_company_permanently', {
      p_company_id: deleteTarget.company_id,
      p_confirm_name: deleteConfirmText,
      p_reason: reason,
    });
    setDeleteLoading(false);
    if (error) {
      toast.error('삭제 실패: ' + adminRpcError(error));
      return;
    }
    setDeleteTarget(null);
    setDeleteConfirmText('');
    await loadUsers();
    toast.success('삭제가 완료됐어요.');
  };

  // ── 삭제 모달 닫기 · 배경 스크롤 잠금 · 뒤로가기 · Esc ──
  const closeDeleteModal = () => { setDeleteTarget(null); setDeleteConfirmText(''); };
  useBodyScrollLock(!!deleteTarget);
  useBackClose(!!deleteTarget, closeDeleteModal);
  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.lf-fb-ov')) return;
      if (document.querySelector('[data-lf-reason]')) return;
      closeDeleteModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteTarget]);

  if (!authReady) {
    return (
      <div className="lf-p12 lf-p12-page">
        <div className="lf-p12-loading">
          <span className="lf-p12-spin" aria-hidden="true" />
          <p>권한 확인 중...</p>
        </div>
      </div>
    );
  }

  const summary = {
    total: companies.length,
    trial: companies.filter(c => (c.admin?.subscription_plan || 'trial') === 'trial' && c.admin?.subscription_status !== 'cancelled').length,
    active: companies.filter(c => c.admin?.subscription_plan === 'company' && c.admin?.subscription_status === 'active').length,
    suspended: companies.filter(c => c.admin?.subscription_status === 'cancelled').length,
    scheduled: companies.filter(c => !!c.admin?.data_deletion_at).length,
  };
  const logout = () => { supabase.auth.signOut().then(() => router.push('/login')); };

  // 운영자 콘솔 셸(⌘K 검색 · 대리접속 빠른 이동)에 넘기는 목록 — 회사는 관리자 제외 전 회사, 가입자는 전체
  const allCompaniesLite = Object.values(
    users.filter(u => u.company_id && u.company_id !== '__system__').reduce<Record<string, { id: string; name: string; count: number }>>((acc, u) => {
      const cid = u.company_id!;
      const c = acc[cid] || (acc[cid] = { id: cid, name: u.company_display_name || cid, count: 0 });
      c.count++;
      return acc;
    }, {})
  );

  return (
    <>
    <OperatorShell
      view="companies"
      userName={meName || '운영자'}
      counts={{ companies: allCompaniesLite.length, users: users.filter(u => !u.super_admin).length }}
      companies={allCompaniesLite.map(c => ({ id: c.id, name: c.name, members: c.count }))}
      users={users.map(u => ({ id: u.id, name: u.name, email: u.email, company: u.company_display_name }))}
    >
      <div className="ops-head">
        <div className="ops-head-main">
          <div className="ops-head-eb">COMPANIES &amp; SUBSCRIPTIONS</div>
          <h1>회사 관리 대시보드</h1>
          <div className="ops-head-sub">결제완료 처리(1년) · 체험 연장 · 정지 · 삭제 예약 · 회사 완전 삭제 — 모든 조작은 사유 입력 후 감사 로그에 기록됩니다</div>
        </div>
        <div className="ops-head-acts">
          <button type="button" className="lf-p12-b is-sec is-sm" data-testid="back-to-ops-companies" onClick={() => router.push('/admin?view=companies')}>
            <AdminIcon name="arrowl" size={14} /><span>운영자 콘솔 회사·구독</span>
          </button>
        </div>
      </div>

      <main className="ops-cpage">

        {/* ── 5요약 타일 ── */}
        <div className="lf-p12-tiles is-5">
          <div className="lf-p12-kpi">
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">전체 회사</div>
              <div className="lf-p12-kpi-v">{summary.total}</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">체험중</div>
              <div className="lf-p12-kpi-v is-info">{summary.trial}</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">결제완료</div>
              <div className="lf-p12-kpi-v is-ok">{summary.active}</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">정지됨</div>
              <div className="lf-p12-kpi-v is-dng">{summary.suspended}</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">삭제예약</div>
              <div className="lf-p12-kpi-v is-warn">{summary.scheduled}</div>
            </div>
          </div>
        </div>

        {/* ── 회사 검색 ── */}
        <div style={{ maxWidth: 420 }}>
          <div className="lf-p12-search">
            <AdminIcon name="search" size={18} />
            <input
              className="lf-p12-inp"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="회사명 또는 ID로 검색"
              aria-label="회사 검색"
            />
          </div>
        </div>

        {/* ── 회사 카드 ── */}
        {companies.length === 0 ? (
          <div className="lf-p12-card">
            <div className="lf-p12-empty">
              <span className="lf-p12-tile is-lg"><AdminIcon name="building" size={20} /></span>
              <b>{search.trim() ? '검색 결과가 없어요.' : '등록된 회사가 없어요.'}</b>
              {search.trim() && <span>다른 회사명 또는 ID로 찾아보세요.</span>}
            </div>
          </div>
        ) : (
          <div className="lf-p12-cogrid">
            {companies.map(c => {
              const admin = c.admin;
              const info = getStatusInfo(admin);
              const busy = admin ? busyId === admin.id : false;
              return (
                <div className="lf-p12-co-card" key={c.company_id}>
                  <div className="lf-p12-co-top">
                    <div className="lf-p12-co-main">
                      <div className="lf-p12-co-name">{c.company_name}</div>
                      <div className="lf-p12-co-id">ID: {c.company_id}</div>
                      {admin && (
                        <div className="lf-p12-co-admin">관리자: {admin.name} ({admin.email})</div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, flex: 'none' }}>
                      {apiUsage[c.company_id] && apiUsage[c.company_id].active_keys > 0 && (
                        <span
                          className="lf-p12-tag is-info"
                          data-testid="co-api-using"
                          title={`활성 API 키 ${apiUsage[c.company_id].active_keys}개(관리자 ${apiUsage[c.company_id].admin_keys} · 현장 ${apiUsage[c.company_id].field_keys}) · Webhook ${apiUsage[c.company_id].webhooks}개`}
                        >
                          API 사용 중 · 키 {apiUsage[c.company_id].active_keys}
                        </span>
                      )}
                      <span className={`lf-p12-tag is-${info.tone}`}>{info.badge}</span>
                    </div>
                  </div>

                  <div className="lf-p12-co-meta">
                    <span>멤버 <b>{c.members.length}</b>명</span>
                    {apiUsage[c.company_id] && apiUsage[c.company_id].active_keys > 0 && (
                      <span>API 키 <b>{apiUsage[c.company_id].active_keys}</b>개</span>
                    )}
                    {admin?.subscription_end_date && (
                      <span>만료일 <b>{formatDate(admin.subscription_end_date)}</b></span>
                    )}
                    {admin?.max_members != null && (
                      <span>최대 <b>{admin.max_members}</b>명</span>
                    )}
                  </div>

                  {admin?.data_deletion_at && (
                    <div className="lf-p12-banner is-warn">
                      <span className="lf-p12-tile is-warn is-sm"><AdminIcon name="alert" size={15} /></span>
                      <span className="lf-p12-banner-b">
                        삭제 예정일: {formatDate(admin.data_deletion_at)} (D-{info.daysToDelete})
                      </span>
                      <button
                        type="button"
                        className="lf-p12-b is-dng is-sm"
                        disabled={busy}
                        onClick={() => handleCancelDeletion(admin)}
                      >
                        예약 취소
                      </button>
                    </div>
                  )}

                  {admin && (
                    <div className="lf-p12-co-acts">
                      <button
                        type="button"
                        className="lf-p12-b is-oksolid is-sm"
                        disabled={busy}
                        onClick={() => handleActivate(admin)}
                      >
                        <AdminIcon name="check" size={14} />
                        <span>결제완료 처리 (1년)</span>
                      </button>
                      <button type="button" className="lf-p12-b is-tonal is-sm" disabled={busy} onClick={() => handleExtendTrial(admin, 7)}>
                        체험 +7일
                      </button>
                      <button type="button" className="lf-p12-b is-tonal is-sm" disabled={busy} onClick={() => handleExtendTrial(admin, 15)}>
                        체험 +15일
                      </button>
                      <button type="button" className="lf-p12-b is-tonal is-sm" disabled={busy} onClick={() => handleExtendTrial(admin, 30)}>
                        체험 +30일
                      </button>
                      <button type="button" className="lf-p12-b is-dng is-sm" disabled={busy} onClick={() => handleSuspend(admin)}>
                        {admin.subscription_status === 'cancelled' ? '정지 해제' : '즉시 정지'}
                      </button>
                      {!admin.data_deletion_at && (
                        <>
                          <button type="button" className="lf-p12-b is-dng is-sm" disabled={busy} onClick={() => handleScheduleDeletion(admin, 30)}>
                            30일 후 삭제 예약
                          </button>
                          <button type="button" className="lf-p12-b is-dng is-sm" disabled={busy} onClick={() => handleScheduleDeletion(admin, 90)}>
                            90일 후 삭제 예약
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="lf-p12-b is-danger-solid is-sm"
                        onClick={() => { setDeleteTarget(c); setDeleteConfirmText(''); }}
                      >
                        <AdminIcon name="trash" size={14} />
                        <span>완전 삭제</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* ── 회사 완전 삭제 모달 (회사명 일치 확인 입력) ── */}
      {deleteTarget && (
        <div className="lf-p12-mov" role="presentation" onClick={closeDeleteModal}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="회사 완전 삭제" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-dng"><AdminIcon name="alert" size={18} /></span>
              <h2 className="lf-p12-mdl-t">회사 완전 삭제</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeDeleteModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <p className="lf-p12-small" style={{ fontWeight: 600, lineHeight: 1.6, color: 'var(--lf-text-soft)', wordBreak: 'keep-all', margin: 0 }}>
                <b style={{ color: 'var(--lf-text)' }}>{deleteTarget.company_name}</b> 회사의 모든 팀원({deleteTarget.members.length}명), 현장, 승강기 캐시, 초대코드가{' '}
                <b style={{ color: 'var(--lf-danger-text)' }}>영구적으로 삭제</b>됩니다. 이 작업은 되돌릴 수 없어요.
              </p>
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="coDelText" style={{ flexWrap: 'wrap' }}>
                  확인을 위해 회사명 <b>&quot;{deleteTarget.company_name}&quot;</b>을 정확히 입력해주세요
                </label>
                <input
                  id="coDelText"
                  className="lf-p12-inp"
                  type="text"
                  value={deleteConfirmText}
                  onChange={e => setDeleteConfirmText(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeDeleteModal}>취소</button>
              <button
                type="button"
                className="lf-p12-b is-danger-solid"
                onClick={handlePermanentDelete}
                disabled={deleteLoading || deleteConfirmText !== deleteTarget.company_name}
              >
                <AdminIcon name="trash" size={15} />
                <span>{deleteLoading ? '삭제 중...' : '영구 삭제'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 사유 입력 다이얼로그 (P1-1) ── */}
      {reasonDlg.node}
    </OperatorShell>
    </>
  );
}
