'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import AdminIcon, { type AdminIconName, BrandRing, ADMIN_TAG_TONE } from '@/components/ui/AdminIcon';
import AdminAuditLogTab from '@/components/admin/AdminAuditLogTab';
import { useAdminReason, adminRpcError } from '@/components/admin/AdminReasonDialog';
import OperatorShell, { isOperatorViewKey, type OperatorViewKey } from '@/components/admin/OperatorShell';
import CompanyFeatureFlagsPanel from '@/components/admin/CompanyFeatureFlagsPanel';
import OperatorApiMonitor from '@/components/admin/OperatorApiMonitor';
import { normalizeFeatureFlags, enabledAddonCount, type NormalizedFeatureFlags } from '@/lib/featureFlags';
import { createdFromKind, isSubscriptionExpired, daysUntil, endOfKstDayIso, maxMemberOptions, nextMaxMembers, effectiveSubscription, representativeAdmin } from '@/lib/subscription';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';

// ───────────────────────────────────────────
// 타입
// ───────────────────────────────────────────
interface UserDoc {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: string;
  team?: string;
  company_id?: string;
  company_display_name?: string;
  super_admin?: boolean;
  status?: string;
  created_at?: string;
  created_from?: string;
  subscription_plan?: string;
  subscription_status?: string;
  subscription_end_date?: string;
  max_members?: number;
  data_deletion_at?: string;
  account_type?: string;
}

interface QnaDoc {
  id: string;
  title: string;
  content: string;
  tag?: string;
  brand?: string;
  brand_label?: string;
  model_name?: string;
  author_name: string;
  author_uid: string;
  company_name?: string;
  is_public?: boolean;
  answer_count?: number;
  created_at?: string;
}

// ───────────────────────────────────────────
// 헬퍼
// ───────────────────────────────────────────
function formatDate(v?: string | null): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function formatDateTime(v?: string | null): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const PLAN_META: Record<string, { label: string; tone: string }> = {
  trial:   { label: '체험판',  tone: 'neutral' },
  pro:     { label: 'Pro',     tone: 'info'    },
  company: { label: 'Company', tone: 'purple'  },
  expired: { label: '만료',    tone: 'danger'  },
};

const PLAN_OPTIONS = ['trial', 'pro', 'company', 'expired'];

// ───────────────────────────────────────────
// 컴포넌트
// ───────────────────────────────────────────
export default function AdminPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const reasonDlg = useAdminReason();
  const [authReady, setAuthReady] = useState(false);
  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  const [users, setUsers] = useState<UserDoc[]>([]);
  const [qnaList, setQnaList] = useState<QnaDoc[]>([]);
  // 운영자 전용 콘솔(A안) 8메뉴 — 기존 10탭(가입자·구독·회사·통계·계정·Q&A·점검·활동·공지·감사)을 빠짐없이 이 안에 담는다
  const [view, setView] = useState<OperatorViewKey>('dashboard');
  const [usersSub, setUsersSub] = useState<'list' | 'accounts'>('list');
  const [searchText, setSearchText] = useState('');
  const [planFilter, setPlanFilter] = useState('전체');
  // 회사별 전용 메뉴·기능 스위치 (companies.feature_flags)
  const [companyFlags, setCompanyFlags] = useState<Record<string, NormalizedFeatureFlags>>({});
  const [companyRowKnown, setCompanyRowKnown] = useState<Record<string, boolean>>({});
  const [companyRowsLoaded, setCompanyRowsLoaded] = useState(false);
  const [panelCompanyId, setPanelCompanyId] = useState<string | null>(null);
  // 대시보드 › 최근 감사 로그 미리보기
  const [recentAudit, setRecentAudit] = useState<{ id: number; created_at: string; actor_name?: string | null; action: string; target_label?: string | null; reason?: string | null }[] | null>(null);

  // 구독 수정 모달
  const [editUser, setEditUser] = useState<UserDoc | null>(null);
  const [editPlan, setEditPlan] = useState('');
  const [editStatus, setEditStatus] = useState('');
  const [editEndDate, setEditEndDate] = useState('');
  const [editMaxMembers, setEditMaxMembers] = useState(5);
  const [editLoading, setEditLoading] = useState(false);

  // 시스템 점검 / 최근 활동
  const [health, setHealth] = useState<{ label: string; value: number | string; level: 'ok' | 'warn' | 'bad'; hint: string; sql?: string }[] | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [activity, setActivity] = useState<{ at: string; kind: string; company: string; text: string }[] | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);

  // 공지사항
  const [notices, setNotices] = useState<any[] | null>(null);
  const [noticeErr, setNoticeErr] = useState('');
  const [nForm, setNForm] = useState({ title: '', body: '', level: 'info', target: '', starts_at: '', ends_at: '' });
  const [nSaving, setNSaving] = useState(false);

  // 계정 관리 모달
  const [manageUser, setManageUser] = useState<UserDoc | null>(null);
  const [manageLoading, setManageLoading] = useState(false);

  // ── 인증 확인 ──
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session) { router.push('/login'); return; }

      const { data: userData } = await supabase
        .from('users')
        .select('*')
        .eq('id', session.user.id)
        .single();

      if (!userData || userData.super_admin !== true) {
        router.push('/');
        return;
      }
      setMe({ id: userData.id, name: userData.name || '' });
      setAuthReady(true);
      await loadData();
    });
    return () => subscription.unsubscribe();
  }, []);

  // 첫 진입 때 주소의 ?view= · &company= 를 반영 (다른 화면에서 회사·구독으로 바로 이동할 때)
  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const v = sp.get('view');
      if (v && isOperatorViewKey(v)) setView(v);
      const cid = sp.get('company');
      if (cid) setPanelCompanyId(cid);
    } catch { /* noop */ }
  }, []);

  const goView = (v: OperatorViewKey) => {
    setView(v);
    try { window.history.replaceState(null, '', v === 'dashboard' ? '/admin' : `/admin?view=${v}`); } catch { /* noop */ }
    try { window.scrollTo(0, 0); } catch { /* noop */ }
  };

  const loadData = async () => {
    // 유저 목록
    const { data: userData } = await supabase
      .from('users')
      .select('*')
      .order('created_at', { ascending: false });
    setUsers((userData || []) as UserDoc[]);

    // Q&A 목록
    const { data: qnaData } = await supabase
      .from('qna')
      .select('*')
      .order('created_at', { ascending: false });
    setQnaList((qnaData || []) as QnaDoc[]);

    // 회사별 전용 메뉴·기능 스위치(companies.feature_flags) — 컬럼/행/권한이 없으면 기본값(전부 ON)
    await loadCompanyFlags();
  };

  const loadCompanyFlags = async () => {
    let rows: { id: string; feature_flags?: unknown }[] | null = null;
    try {
      const r1 = await supabase.from('companies').select('id, feature_flags');
      if (!r1.error && r1.data) rows = r1.data as { id: string; feature_flags?: unknown }[];
      else {
        // 마이그레이션 전(컬럼 없음) 등 → id 만이라도 읽어 회사 행 존재 여부를 안다
        const r2 = await supabase.from('companies').select('id');
        if (!r2.error && r2.data) rows = r2.data as { id: string; feature_flags?: unknown }[];
      }
    } catch { rows = null; }
    if (!rows) return;
    const f: Record<string, NormalizedFeatureFlags> = {};
    const has: Record<string, boolean> = {};
    for (const r of rows) {
      has[r.id] = true;
      f[r.id] = normalizeFeatureFlags(r.feature_flags);
    }
    setCompanyFlags(f);
    setCompanyRowKnown(has);
    setCompanyRowsLoaded(true);
  };

  const loadRecentAudit = async () => {
    try {
      const { data, error } = await supabase
        .from('admin_audit_logs')
        .select('id, created_at, actor_name, action, target_label, reason')
        .order('created_at', { ascending: false })
        .limit(5);
      if (error) { setRecentAudit([]); return; }
      setRecentAudit((data || []) as { id: number; created_at: string; actor_name?: string | null; action: string; target_label?: string | null; reason?: string | null }[]);
    } catch {
      setRecentAudit([]);
    }
  };

  // ── 구독 표시·판정 통일 (보스: "전호준도 회사소속이니까 회사 구독날짜를 따라가야하잖아") ──
  //    회사 소속 일반 멤버는 자기 users.subscription_* 대신 그 회사 대표 관리자(admin 행 · get_company_subscription 규칙)의 구독을 따른다
  const subOf = (u: UserDoc) => effectiveSubscription(u, users);
  const expiredOf = (u: UserDoc) => {
    const s = subOf(u);
    return s.subscription_status === 'expired' || isSubscriptionExpired(s.subscription_end_date);
  };

  // ── 필터된 유저 ──
  const filteredUsers = users.filter(u => {
    const matchPlan = planFilter === '전체' || subOf(u).subscription_plan === planFilter;
    const matchSearch = !searchText ||
      u.name.includes(searchText) ||
      u.email.includes(searchText) ||
      (u.company_display_name || '').includes(searchText);
    return matchPlan && matchSearch;
  });

  // ── Company 목록 ──
  const companies = Object.values(
    users
      .filter(u => u.company_id && subOf(u).subscription_plan === 'company' && !u.super_admin)
      .reduce<Record<string, { company_id: string; company_name: string; members: UserDoc[]; admin?: UserDoc }>>((acc, u) => {
        const cid = u.company_id!;
        if (!acc[cid]) acc[cid] = { company_id: cid, company_name: u.company_display_name || cid, members: [] };
        acc[cid].members.push(u);
        if (u.role === 'admin') acc[cid].admin = u;
        return acc;
      }, {})
  );

  // ── 통계 ──
  //  · 플랜·가입경로 집계는 SuperAdmin 계정을 제외한다(SuperAdmin 은 별도 KPI) → 합이 전체와 일치
  //  · 만료 기준은 isSubscriptionExpired(KST 그날 23:59:59 까지 유효) 하나로 통일
  //  · 가입경로는 createdFromKind('web_signup' 포함) 로 셈 → 앱%+웹%=100%
  const realUsers = users.filter(u => !u.super_admin);
  const stats = {
    total:       realUsers.length,
    trial:       realUsers.filter(u => subOf(u).subscription_plan === 'trial').length,
    pro:         realUsers.filter(u => subOf(u).subscription_plan === 'pro').length,
    company:     realUsers.filter(u => subOf(u).subscription_plan === 'company').length,
    expired:     realUsers.filter(expiredOf).length,
    fromWeb:     realUsers.filter(u => createdFromKind(u.created_from) === 'web').length,
    fromApp:     realUsers.filter(u => createdFromKind(u.created_from) === 'app').length,
    superAdmins: users.filter(u => u.super_admin).length,
  };

  // ── 구독 수정 열기 ──
  const openEditUser = (u: UserDoc) => {
    setEditUser(u);
    const s = subOf(u);
    setEditPlan(s.subscription_plan || 'trial');
    setEditStatus(s.subscription_status || 'active');
    setEditEndDate(s.subscription_end_date ? s.subscription_end_date.split('T')[0] : '');
    setEditMaxMembers(s.max_members || 5);
  };

  // ── 구독 저장 (P1-1: 사유 필수 래퍼 RPC) ──
  const saveSubscription = async () => {
    if (!editUser) return;
    const reason = await reasonDlg.ask({
      title: '구독을 수정할까요?',
      targetLabel: `${editUser.name} (${editUser.email})`,
      description: '플랜·구독 상태·만료일·최대 인원을 바꿔요. 만료일은 그 날 23:59(KST)까지 유효해요.',
      confirmLabel: '저장',
      requireReason: true,
    });
    if (reason == null) return;
    setEditLoading(true);
    try {
      const { error } = await supabase.rpc('lf_admin_update_subscription', {
        p_user_id: editUser.id,
        p_plan: editPlan,
        p_status: editStatus,
        p_end_date: endOfKstDayIso(editEndDate),
        p_max_members: nextMaxMembers(editPlan, editMaxMembers, editUser.max_members),
        p_reason: reason,
      });

      if (error) throw error;
      await loadData();
      setEditUser(null);
      toast.success('구독을 저장했어요.');
    } catch (e: unknown) {
      toast.error('저장 실패: ' + adminRpcError(e));
    } finally {
      setEditLoading(false);
    }
  };

  // ── 강제 탈퇴 ──
  const handleDeleteUser = async (u: UserDoc) => {
    const ok = await confirm({
      title: '계정을 삭제할까요?',
      body: `정말 "${u.name}" 계정을 삭제할까요?\n로그인 계정까지 완전히 지워지며 되돌릴 수 없어요.`,
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    const reason = await reasonDlg.ask({
      title: '계정을 삭제할까요?',
      targetLabel: `${u.name} (${u.email})`,
      description: '로그인 계정까지 완전히 지워지며 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    setManageLoading(true);
    try {
      // 브라우저에서 users.delete() 는 RLS 때문에 0건 삭제(에러 없음)로 끝나고,
      // 로그인 계정(auth.users)은 아예 못 지움 → 서버 함수로 처리(P1-1 사유 필수 래퍼)
      const { error } = await supabase.rpc('lf_admin_delete_user', { p_uid: u.id, p_reason: reason });
      if (error) throw new Error(error.message);
      setUsers(prev => prev.filter(x => x.id !== u.id));
      await loadData();
      setManageUser(null);
      toast.success(`"${u.name}" 계정을 탈퇴 처리했어요.`);
    } catch (e: any) {
      const msg = String(e?.message || e);
      toast.error('삭제 실패: ' + (msg.includes('admin_delete_user')
        ? '서버 함수가 아직 없어요.\nSupabase SQL Editor에서 supabase/admin_account_cleanup.sql 을 먼저 실행해주세요.'
        : adminRpcError(e)));
    } finally {
      setManageLoading(false);
    }
  };

  // ── 목록에 안 나오는 가입 계정 (auth.users 에만 남은 계정) ──
  const [orphans, setOrphans] = useState<{ id: string; email: string; created_at: string; last_sign_in_at: string | null; provider: string }[] | null>(null);
  const [orphanErr, setOrphanErr] = useState('');
  const [orphanLoading, setOrphanLoading] = useState(false);

  const loadOrphans = async () => {
    setOrphanLoading(true);
    const { data, error } = await supabase.rpc('admin_list_orphan_auth_users');
    if (error) {
      setOrphanErr(error.message.includes('admin_list_orphan_auth_users')
        ? 'Supabase SQL Editor에서 supabase/admin_account_cleanup.sql 을 먼저 실행해주세요.'
        : error.message);
      setOrphans([]);
    } else { setOrphanErr(''); setOrphans(data || []); }
    setOrphanLoading(false);
  };

  const deleteOrphan = async (o: { id: string; email: string }) => {
    if (!(await confirm({
      title: '가입 계정을 삭제할까요?',
      body: `"${o.email || o.id}" 가입 계정을 삭제할까요?`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: '가입 계정을 삭제할까요?',
      targetLabel: o.email || o.id,
      description: '목록에 없는 로그인 계정을 삭제해요. 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_delete_user', { p_uid: o.id, p_reason: reason });
    if (error) { toast.error('삭제 실패: ' + adminRpcError(error)); return; }
    setOrphans(prev => (prev || []).filter(x => x.id !== o.id));
  };

  const purgeOrphans = async () => {
    if (!orphans?.length) return;
    if (!(await confirm({
      title: '목록에 없는 가입 계정을 모두 삭제할까요?',
      body: `목록에 없는 가입 계정 ${orphans.length}개를 모두 삭제할까요?\n계정 관리 목록에 보이는 계정은 그대로 유지돼요.\n되돌릴 수 없어요.`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: '목록에 없는 가입 계정을 모두 삭제할까요?',
      targetLabel: `${orphans.length}개 계정 일괄 정리`,
      description: '목록에 보이는 계정은 그대로 유지돼요. 되돌릴 수 없어요.',
      confirmLabel: '전부 정리',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    setOrphanLoading(true);
    const { data, error } = await supabase.rpc('lf_admin_purge_orphan_auth_users', { p_reason: reason });
    setOrphanLoading(false);
    if (error) { toast.error('정리 실패: ' + adminRpcError(error)); return; }
    toast.success(`${data ?? 0}개 계정을 정리했어요.`);
    await loadOrphans();
  };

  // ── SuperAdmin 토글 (P1-1 래퍼 RPC) ──
  const handleToggleSuperAdmin = async (u: UserDoc) => {
    if (!(await confirm({
      title: `SuperAdmin 권한을 ${u.super_admin ? '해제' : '부여'}할까요?`,
      body: `"${u.name}" 님의 SuperAdmin 권한을 ${u.super_admin ? '해제' : '부여'}할까요?`,
      confirmLabel: u.super_admin ? '해제' : '부여',
      danger: !!u.super_admin,
    }))) return;
    const reason = await reasonDlg.ask({
      title: `SuperAdmin 권한을 ${u.super_admin ? '해제' : '부여'}할까요?`,
      targetLabel: `${u.name} (${u.email})`,
      description: 'SuperAdmin 은 모든 회사의 데이터와 운영자 콘솔을 볼 수 있어요.',
      confirmLabel: u.super_admin ? '해제' : '부여',
      danger: !!u.super_admin,
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_set_super_admin', {
      p_user_id: u.id,
      p_grant: !u.super_admin,
      p_reason: reason,
    });
    if (error) { toast.error('변경 실패: ' + adminRpcError(error)); return; }
    await loadData();
  };

  // ── 계정 정지/복구 (P1-1 래퍼 RPC) ──
  const handleToggleStatus = async (u: UserDoc) => {
    const newStatus = u.status === 'approved' ? 'suspended' : 'approved';
    if (!(await confirm({
      title: `계정을 ${newStatus === 'suspended' ? '정지' : '복구'}할까요?`,
      body: `"${u.name}" 계정을 ${newStatus === 'suspended' ? '정지' : '복구'}할까요?`,
      confirmLabel: newStatus === 'suspended' ? '정지' : '복구',
      danger: newStatus === 'suspended',
    }))) return;
    const reason = await reasonDlg.ask({
      title: `계정을 ${newStatus === 'suspended' ? '정지' : '복구'}할까요?`,
      targetLabel: `${u.name} (${u.email})`,
      description: newStatus === 'suspended' ? '정지된 계정은 로그인할 수 없어요.' : '정지된 계정을 다시 사용할 수 있게 복구해요.',
      confirmLabel: newStatus === 'suspended' ? '정지' : '복구',
      danger: newStatus === 'suspended',
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_set_user_status', {
      p_user_id: u.id,
      p_status: newStatus,
      p_reason: reason,
    });
    if (error) { toast.error('변경 실패: ' + adminRpcError(error)); return; }
    await loadData();
  };

  // ── Q&A 삭제 (P1-1 래퍼 RPC) ──
  const handleDeleteQna = async (id: string) => {
    if (!(await confirm({
      title: '질문을 삭제할까요?',
      body: '질문을 삭제하면 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: '질문을 삭제할까요?',
      targetLabel: `Q&A ${id.slice(0, 8)}…`,
      description: '질문을 삭제하면 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_delete_qna', { p_qna_id: id, p_reason: reason });
    if (error) { toast.error('삭제 실패: ' + adminRpcError(error)); return; }
    setQnaList(prev => prev.filter(q => q.id !== id));
  };

  // ── 시스템 점검 (데이터 상태) ──
  const countOf = async (table: string, build?: (q: any) => any) => {
    let q: any = supabase.from(table).select('id', { count: 'exact', head: true });
    if (build) q = build(q);
    const { count, error } = await q;
    return error ? -1 : (count || 0);
  };
  const fetchAllIds = async (table: string, cols: string) => {
    let all: any[] = [];
    for (let f = 0; ; f += 1000) {
      const { data, error } = await supabase.from(table).select(cols).order('id').range(f, f + 999);
      if (error || !data) break;
      all = all.concat(data);
      if (data.length < 1000) break;
    }
    return all;
  };
  const loadHealth = async () => {
    setHealthLoading(true);
    try {
      const [sites, elevs] = await Promise.all([
        fetchAllIds('sites', 'id, company_id, team'),
        fetchAllIds('elevators', 'id, site_id, dong, hogi_no'),
      ]);
      const siteIds = new Set(sites.map((s) => s.id));
      const orphan = elevs.filter((e) => !e.site_id || !siteIds.has(e.site_id)).length;
      const dongdong = elevs.filter((e) => /동동$/.test(e.dong || '')).length;
      const dupMap: Record<string, number> = {};
      elevs.forEach((e) => { const k = `${e.site_id}|${e.dong}|${e.hogi_no}`; dupMap[k] = (dupMap[k] || 0) + 1; });
      const dup = Object.values(dupMap).filter((n) => n > 1).reduce((a, n) => a + n - 1, 0);
      const withElev = new Set(elevs.map((e) => e.site_id));
      const emptySites = sites.filter((s) => !withElev.has(s.id)).length;
      const noTeamSites = sites.filter((s) => !s.team).length;
      const noTeamUsers = users.filter((u) => u.company_id && !u.team && u.role !== 'admin').length;
      const noCompany = users.filter((u) => !u.company_id).length;
      const [pushCnt, faultOpen] = await Promise.all([
        countOf('push_subscriptions'),
        countOf('fault_reports', (q) => q.neq('status', '완료')),
      ]);
      const now = new Date();
      // 만료 기준은 lib/subscription 하나로 통일 (KST 그날 23:59:59 까지 유효) · 회사 소속 멤버는 회사 구독 기준
      const expSoon = users.filter((u) => {
        const d = daysUntil(subOf(u).subscription_end_date, now);
        return d !== null && d > 0 && d <= 14;
      }).length;
      const expired = users.filter((u) => {
        const s = subOf(u);
        return isSubscriptionExpired(s.subscription_end_date, now) && s.subscription_plan !== 'expired';
      }).length;

      setHealth([
        { label: '전체 현장 / 승강기', value: `${sites.length.toLocaleString()} / ${elevs.length.toLocaleString()}`, level: 'ok', hint: '모든 회사 합계' },
        { label: '현장 없는 승강기', value: orphan, level: orphan ? 'bad' : 'ok', hint: '현장이 삭제됐는데 남아 있는 호기 — 숫자가 틀어지는 원인',
          sql: "delete from elevators e where e.site_id is null or not exists (select 1 from sites s where s.id = e.site_id);" },
        { label: "동 이름 '동동'", value: dongdong, level: dongdong ? 'warn' : 'ok', hint: '예: 102동동',
          sql: "update elevators set dong = regexp_replace(dong, '(동){2,}$', '동') where dong ~ '동동$';" },
        { label: '중복 호기 (같은 현장·동·호기)', value: dup, level: dup ? 'bad' : 'ok', hint: '점검 완료율이 안 맞는 원인' },
        { label: '호기 없는 현장', value: emptySites, level: emptySites ? 'warn' : 'ok', hint: '팀별현장에서 수정 → 승강기 조회로 호기 등록 필요' },
        { label: '팀 미배정 현장', value: noTeamSites, level: noTeamSites ? 'warn' : 'ok', hint: '고장 알림이 아무에게도 가지 않음' },
        { label: '팀 미배정 팀원', value: noTeamUsers, level: noTeamUsers ? 'warn' : 'ok', hint: '팀원 관리에서 팀 배정 필요' },
        { label: '회사 없는 가입자', value: noCompany, level: noCompany ? 'warn' : 'ok', hint: '가입 후 회사 설정을 안 한 계정' },
        { label: '알림 등록 기기', value: pushCnt < 0 ? '조회 불가' : pushCnt, level: 'ok', hint: 'push_subscriptions' },
        { label: '미처리 고장 (전체)', value: faultOpen < 0 ? '조회 불가' : faultOpen, level: faultOpen > 0 ? 'warn' : 'ok', hint: '완료되지 않은 고장' },
        { label: '구독 14일 내 만료', value: expSoon, level: expSoon ? 'warn' : 'ok', hint: '구독 관리 탭에서 연장' },
        { label: '만료일 지났는데 활성', value: expired, level: expired ? 'bad' : 'ok', hint: "플랜을 'expired'로 바꾸거나 기간 연장" },
      ]);
    } finally {
      setHealthLoading(false);
    }
  };

  // ── 최근 활동 (전체 회사) ──
  const loadActivity = async () => {
    setActivityLoading(true);
    try {
      const companyName = (cid?: string) => users.find((u) => u.company_id === cid)?.company_display_name || cid || '-';
      const [f, q, l, u] = await Promise.all([
        supabase.from('fault_reports').select('created_at, company_id, site_name, hogi_no, status').order('created_at', { ascending: false }).limit(20),
        supabase.from('quotes').select('created_at, team_id, title, status, amount').order('created_at', { ascending: false }).limit(15),
        supabase.from('leave_requests').select('created_at, company_id, user_name, type, status').order('created_at', { ascending: false }).limit(15),
        supabase.from('users').select('created_at, name, company_display_name').order('created_at', { ascending: false }).limit(15),
      ]);
      const list = [
        ...(f.data || []).map((x: any) => ({ at: x.created_at, kind: '고장', company: companyName(x.company_id), text: `${x.site_name || ''} ${x.hogi_no || ''} · ${x.status}` })),
        ...(q.data || []).map((x: any) => ({ at: x.created_at, kind: '견적', company: x.team_id || '-', text: `${x.title || ''} · ${x.status} · ${(x.amount || 0).toLocaleString()}원` })),
        ...(l.data || []).map((x: any) => ({ at: x.created_at, kind: '휴가', company: companyName(x.company_id), text: `${x.user_name || ''} · ${x.type} · ${x.status}` })),
        ...(u.data || []).map((x: any) => ({ at: x.created_at, kind: '가입', company: x.company_display_name || '-', text: x.name || '' })),
      ].filter((x) => x.at).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
      setActivity(list);
    } finally {
      setActivityLoading(false);
    }
  };

  useEffect(() => {
    if (view === 'system' && !health && users.length) loadHealth();
    if (view === 'dashboard' && !activity && users.length) loadActivity();
    if (view === 'dashboard' && recentAudit === null && authReady) loadRecentAudit();
    if (view === 'users' && usersSub === 'accounts' && !orphans && !orphanLoading) loadOrphans();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, usersSub, users.length, authReady]);

  // ── 공지사항 ──
  const loadNotices = async () => {
    const { data, error } = await supabase.from('announcements').select('*').order('created_at', { ascending: false }).limit(50);
    if (error) { setNoticeErr(error.message); setNotices([]); return; }
    setNoticeErr(''); setNotices(data || []);
  };
  const saveNotice = async () => {
    if (!nForm.title.trim()) { toast.info('제목을 입력하세요'); return; }
    const reason = await reasonDlg.ask({
      title: '공지를 등록할까요?',
      targetLabel: nForm.title.trim(),
      description: '모든 회사 또는 지정 회사 화면 위쪽에 띠로 표시돼요.',
      confirmLabel: '공지 등록',
      requireReason: false,
    });
    if (reason == null) return;
    setNSaving(true);
    try {
      const { error } = await supabase.rpc('lf_admin_notice_save', {
        p_id: null,
        p_title: nForm.title.trim(),
        p_body: nForm.body.trim() || null,
        p_level: nForm.level,
        p_target_company_id: nForm.target || null,
        p_starts_at: nForm.starts_at ? new Date(nForm.starts_at).toISOString() : new Date().toISOString(),
        p_ends_at: nForm.ends_at ? new Date(nForm.ends_at).toISOString() : null,
        p_reason: reason || null,
      });
      if (error) throw error;
      setNForm({ title: '', body: '', level: 'info', target: '', starts_at: '', ends_at: '' });
      await loadNotices();
    } catch (e: any) { toast.error('저장 실패: ' + adminRpcError(e)); } finally { setNSaving(false); }
  };
  const toggleNotice = async (n: any) => {
    const reason = await reasonDlg.ask({
      title: n.active ? '공지를 숨김 처리할까요?' : '공지를 다시 표시할까요?',
      targetLabel: n.title,
      description: '공지 띠의 표시 여부를 바꿔요.',
      confirmLabel: n.active ? '숨김' : '표시',
      requireReason: false,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_notice_toggle', { p_id: n.id, p_active: !n.active, p_reason: reason || null });
    if (error) { toast.error('변경 실패: ' + adminRpcError(error)); return; }
    loadNotices();
  };
  const deleteNotice = async (n: any) => {
    if (!(await confirm({
      title: '공지를 삭제할까요?',
      body: `"${n.title}" 공지를 삭제할까요?`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: '공지를 삭제할까요?',
      targetLabel: n.title,
      description: '삭제한 공지는 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_admin_notice_delete', { p_id: n.id, p_reason: reason });
    if (error) { toast.error('삭제 실패: ' + adminRpcError(error)); return; }
    loadNotices();
  };

  // ── 회사로 보기 (P1-2 대리접속 · B안): 서버 RPC lf_impersonation_start 만 호출한다 ──
  //    읽기 전용 · 60분 뒤 자동 종료 · 사유 필수 · 모든 열람이 감사 로그에 남는다.
  //    (예전처럼 users.company_id 를 브라우저에서 직접 UPDATE 하지 않는다)
  const viewAsCompany = async (companyId: string, companyName: string) => {
    const reason = await reasonDlg.ask({
      title: `"${companyName}" 회사 화면으로 들어갈까요?`,
      targetLabel: companyName,
      description: '읽기 전용 · 60분 뒤 자동 종료 · 모든 열람이 기록됩니다.',
      confirmLabel: '들어가기',
      requireReason: true,
    });
    if (reason == null) return;
    const { error } = await supabase.rpc('lf_impersonation_start', {
      p_company_id: companyId,
      p_reason: reason,
      p_minutes: 60,
    });
    if (error) {
      toast.error('전환 실패: ' + adminRpcError(error));
      return;
    }
    sessionStorage.clear();
    window.location.href = '/dashboard';
  };

  // 모든 회사 목록 (플랜 상관없이 company_id 기준 — SuperAdmin 제외)
  //  · adminUser = 그 회사 '대표 관리자' (created_at 가장 이른 admin · get_company_subscription 과 같은 규칙)
  const allCompanies = Object.values(users.filter(u => !u.super_admin).reduce<Record<string, { id: string; name: string; count: number; admin?: string; adminUser?: UserDoc }>>((acc, u) => {
    if (!u.company_id) return acc;
    const c = acc[u.company_id] || (acc[u.company_id] = { id: u.company_id, name: u.company_display_name || u.company_id, count: 0 });
    c.count++;
    if (u.role === 'admin' && !c.admin) { c.admin = u.name; c.adminUser = u; }
    return acc;
  }, {})).map((c) => {
    const rep = representativeAdmin(users, c.id);
    return rep ? { ...c, admin: rep.name, adminUser: rep } : c;
  }).sort((a, b) => b.count - a.count);

  // 회사 단위 현황 (관리자 행의 구독 상태 기준 — /admin/companies 와 같은 규칙)
  const companyStats = (() => {
    let paid = 0, trial = 0, ended = 0, noAdmin = 0;
    for (const c of allCompanies) {
      const a = c.adminUser;
      if (!a) { noAdmin++; continue; }
      const st = a.subscription_status || 'active';
      if (st === 'cancelled' || isSubscriptionExpired(a.subscription_end_date)) { ended++; continue; }
      if ((a.subscription_plan || 'trial') === 'company') paid++; else trial++;
    }
    return { total: allCompanies.length, paid, trial, ended, noAdmin };
  })();

  // 회사·구독 요약 타일 (/admin/companies 와 같은 규칙 — 관리자 행의 구독 상태 기준)
  const coSummary = (() => {
    let trial = 0, active = 0, suspended = 0, scheduled = 0;
    for (const c of allCompanies) {
      const a = c.adminUser;
      if (a?.data_deletion_at) scheduled++;
      if (!a) continue;
      const st = a.subscription_status || 'active';
      if (st === 'cancelled') { suspended++; continue; }
      if ((a.subscription_plan || 'trial') === 'company') active++; else trial++;
    }
    return { total: allCompanies.length, trial, active, suspended, scheduled };
  })();

  // 운영자 콘솔 공통 페이지 머리말 (틸 액센트 eyebrow + 24px 제목 + 설명 + 선택 액션)
  const head = (eyebrow: string, title: string, sub: string, acts?: ReactNode) => (
    <div className="ops-head">
      <div className="ops-head-main">
        <div className="ops-head-eb">{eyebrow}</div>
        <h1>{title}</h1>
        <div className="ops-head-sub">{sub}</div>
      </div>
      {acts && <div className="ops-head-acts">{acts}</div>}
    </div>
  );
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const todayKst = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} KST`;
  })();
  const expSoonCnt = users.filter((u) => { const d = daysUntil(subOf(u).subscription_end_date); return d !== null && d > 0 && d <= 14; }).length;
  const auditActionLabel: Record<string, string> = {
    'impersonation.start': '대리접속 시작', 'impersonation.end': '대리접속 종료', 'impersonation.expire': '대리접속 만료',
    'subscription.update': '구독 수정', 'company.subscription_activate': '결제완료(1년)', 'company.trial_extend': '체험 연장',
    'company.suspend': '회사 정지', 'company.feature_flags.update': '전용 메뉴·기능 스위치 변경', 'company.delete': '회사 완전 삭제',
    'user.suspend': '계정 정지', 'user.restore': '계정 복구', 'user.delete': '계정 삭제', 'user.super_admin_grant': 'SuperAdmin 부여',
    'user.super_admin_revoke': 'SuperAdmin 해제', 'notice.create': '공지 등록', 'notice.update': '공지 수정', 'notice.delete': '공지 삭제',
    'qna.delete': 'Q&A 삭제',
  };

  useEffect(() => {
    if (view === 'notice' && notices === null) loadNotices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // ── 모달 닫기 · 배경 스크롤 잠금 · 뒤로가기 · Esc ──
  const closeSubModal = () => setEditUser(null);
  const closeAccountModal = () => setManageUser(null);
  const anyModal = !!editUser || !!manageUser;
  const closeAnyModal = () => { setEditUser(null); setManageUser(null); };
  useBodyScrollLock(anyModal);
  useBackClose(anyModal, closeAnyModal);
  useEffect(() => {
    if (!anyModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 위에 확인 시트(P1-1 공통)가 떠 있으면 그쪽 Esc 처리를 따른다
      if (document.querySelector('.lf-fb-ov')) return;
      // 사유 입력 다이얼로그가 떠 있으면 그쪽이 우선(Escape 로 그 다이얼로그만 닫는다)
      if (document.querySelector('[data-lf-reason]')) return;
      closeAnyModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyModal]);

  if (!authReady) return (
    <div className="lf-p12 lf-p12-page">
      <div className="lf-p12-loading">
        <span className="lf-p12-spin" aria-hidden="true" />
        <p>권한 확인 중...</p>
      </div>
    </div>
  );

  const pct = (v: number) => (stats.total ? Math.round(v / stats.total * 100) : 0);
  const bar = (label: string, v: number, tone: string, p?: number) => (
    <div className="lf-p12-bar-row">
      <div className="lf-p12-bar-top">
        <span>{label}</span>
        <b>{v}명 ({p != null ? p : pct(v)}%)</b>
      </div>
      <div className="lf-p12-bar-track">
        <div className={`lf-p12-bar-fill${tone ? ` ${tone}` : ''}`} style={{ width: `${p != null ? p : pct(v)}%` }} />
      </div>
    </div>
  );
  const statusOf = (u: UserDoc) => {
    if (u.status === 'suspended') return { label: '정지', tone: 'danger' };
    const s = subOf(u);
    if (s.subscription_status === 'cancelled') return { label: '정지', tone: 'danger' };
    if (expiredOf(u)) return { label: '만료', tone: 'warn' };
    return { label: '정상', tone: 'ok' };
  };
  const planOf = (u: UserDoc) => PLAN_META[subOf(u).subscription_plan || 'trial'] || PLAN_META.trial;

  return (
    <>
    <OperatorShell
      view={view}
      onNavigate={goView}
      userName={me?.name || '운영자'}
      counts={{ companies: allCompanies.length, users: realUsers.length, qna: qnaList.length }}
      companies={allCompanies.map((c) => ({ id: c.id, name: c.name, admin: c.admin, members: c.count }))}
      users={users.map((u) => ({ id: u.id, name: u.name, email: u.email, company: u.company_display_name }))}
      onPickCompany={(cid) => { setPanelCompanyId(cid); goView('companies'); }}
      onPickUser={(q) => { setSearchText(q); setUsersSub('list'); goView('users'); }}
    >
      {/* ═══ 뷰 1: 대시보드 — 기존 '통계'(tab4) + '최근 활동'(tab8) + 최근 감사 로그 미리보기 ═══ */}
      {view === 'dashboard' && head('OVERVIEW', '운영 대시보드', '한 화면에서 가입·구독·회사·보안 상태를 봅니다', (
        <>
          <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => goView('audit')}><AdminIcon name="shield" size={15} /><span>감사 로그</span></button>
          <button type="button" className="lf-p12-b is-pri is-sm" onClick={() => goView('companies')}><AdminIcon name="building" size={15} /><span>회사 관리</span></button>
        </>
      ))}

      {/* ═══ 뷰 3: 가입자·계정 — 기존 '가입자 목록'(tab1) + '계정 관리'(tab5) ═══ */}
      {view === 'users' && head('USERS & ACCOUNTS', '가입자·계정', `전체 가입자 ${stats.total}명(SuperAdmin 제외) · 가입자 목록과 계정 관리를 이 화면에서 처리합니다`)}
      {view === 'users' && (
        <div className="ops-seg" role="tablist" aria-label="가입자·계정 하위 보기">
          <button type="button" role="tab" aria-selected={usersSub === 'list'} className="ops-seg-b" data-testid="users-sub-list" onClick={() => setUsersSub('list')}>가입자 목록 <span className="n">{users.length}</span></button>
          <button type="button" role="tab" aria-selected={usersSub === 'accounts'} className="ops-seg-b" data-testid="users-sub-accounts" onClick={() => setUsersSub('accounts')}>계정 관리</button>
        </div>
      )}

      {/* ── 뷰 3-1: 가입자 목록 ── */}
      {view === 'users' && usersSub === 'list' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="lf-p12-search" style={{ flex: '1 1 240px' }}>
                <AdminIcon name="search" size={18} />
                <input
                  className="lf-p12-inp"
                  type="search"
                  value={searchText}
                  onChange={e => setSearchText(e.target.value)}
                  placeholder="이름 / 이메일 / 회사명 검색"
                  aria-label="가입자 검색"
                />
              </div>
            </div>
            <div className="lf-p12-chiprow">
              {['전체', ...PLAN_OPTIONS].map(p => (
                <button
                  key={p}
                  type="button"
                  className="lf-p12-chip"
                  aria-pressed={planFilter === p}
                  onClick={() => setPlanFilter(p)}
                >
                  {p === '전체' ? '전체' : (PLAN_META[p]?.label || p)}
                </button>
              ))}
            </div>
            <p className="lf-p12-count">총 <b>{filteredUsers.length}</b>명</p>

            {filteredUsers.length === 0 ? (
              <div className="lf-p12-card">
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="user" size={20} /></span>
                  <b>검색 결과가 없어요.</b>
                  <span>다른 이름·이메일·플랜으로 찾아보세요.</span>
                </div>
              </div>
            ) : (
              <div className="lf-p12-card lf-p12-listtable">
                <div className="lf-p12-tblwrap">
                  <table className="lf-p12-tbl">
                    <thead>
                      <tr>
                        <th>이름</th><th>이메일</th><th>플랜</th><th>상태</th><th>가입경로</th><th>가입일</th><th>만료일</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUsers.map(u => {
                        const plan = planOf(u);
                        const st = statusOf(u);
                        const sub = subOf(u);
                        return (
                          <tr key={u.id} data-sub={sub.source}>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span className={`lf-p12-avatar${u.super_admin ? ' is-gold' : ''}`}>
                                  {u.super_admin ? <AdminIcon name="crown" size={14} /> : (u.name || '?').charAt(0)}
                                </span>
                                <div>
                                  <div className="t-name">{u.name}</div>
                                  {u.company_display_name && <div className="t-sub">{u.company_display_name}</div>}
                                </div>
                              </div>
                            </td>
                            <td>{u.email}</td>
                            <td><span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span></td>
                            <td><span className={`lf-p12-tag is-${st.tone}`}>{st.label}</span></td>
                            <td>
                              <span className="lf-p12-tag is-neutral">
                                <AdminIcon name={createdFromKind(u.created_from) === 'web' ? 'globe' : 'phone'} size={12} />
                                {createdFromKind(u.created_from) === 'web' ? '웹' : '앱'}
                              </span>
                            </td>
                            <td className="lf-p12-small">{formatDate(u.created_at)}</td>
                            <td className="lf-p12-small" data-testid={`user-end-${u.id}`} data-sub={sub.source}>
                              {expiredOf(u)
                                ? <b style={{ color: 'var(--lf-danger-text)' }}>{formatDate(sub.subscription_end_date)}</b>
                                : formatDate(sub.subscription_end_date)}
                              {sub.source === 'company' && <div style={{ fontSize: 11, color: 'var(--lf-muted)', fontWeight: 600 }}>회사 구독 따름</div>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="lf-p12-mcards">
                  {filteredUsers.map(u => {
                    const plan = planOf(u);
                    const st = statusOf(u);
                    const sub = subOf(u);
                    return (
                      <div className="lf-p12-mcard" key={u.id} data-sub={sub.source} data-uid={u.id}>
                        <div className="lf-p12-mcard-top">
                          <span className={`lf-p12-avatar${u.super_admin ? ' is-gold' : ''}`}>
                            {u.super_admin ? <AdminIcon name="crown" size={14} /> : (u.name || '?').charAt(0)}
                          </span>
                          <div className="lf-p12-mcard-main">
                            <div className="lf-p12-mcard-name">{u.name}</div>
                            <div className="lf-p12-mcard-sub">{u.email}</div>
                          </div>
                          <span className={`lf-p12-tag is-${st.tone}`}>{st.label}</span>
                        </div>
                        <div className="lf-p12-mcard-tags">
                          <span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span>
                          <span className="lf-p12-tag is-neutral">
                            <AdminIcon name={createdFromKind(u.created_from) === 'web' ? 'globe' : 'phone'} size={12} />
                            {createdFromKind(u.created_from) === 'web' ? '웹' : '앱'}
                          </span>
                        </div>
                        <div className="lf-p12-mcard-kv">
                          <span>가입 <b>{formatDate(u.created_at)}</b></span>
                          <span data-testid={`user-m-end-${u.id}`} data-sub={sub.source}>만료 <b>{formatDate(sub.subscription_end_date)}</b></span>
                          {u.company_display_name && <span>{u.company_display_name}</span>}
                          {sub.source === 'company' && <span>회사 구독 따름</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ═══ 뷰 2: 회사·구독 — 회사 카드 + 회사별 전용 메뉴·기능 스위치 + 기존 '구독 관리'(tab2) ═══ */}
        {view === 'companies' && (
          <div className="ops-view">
            {head('COMPANIES & SUBSCRIPTIONS', '회사·구독', `등록 회사 ${coSummary.total}곳 · 결제완료 ${coSummary.active} · 체험 ${coSummary.trial} · 정지 ${coSummary.suspended} — 구독과 회사별 전용 메뉴를 회사 단위 한 화면으로 모읍니다`, (
              <button type="button" className="lf-p12-b is-sec is-sm" data-testid="go-companies-full" onClick={() => router.push('/admin/companies')}>
                <AdminIcon name="building" size={15} /><span>회사 관리 전체 화면</span>
              </button>
            ))}

            <div className="lf-p12-tiles is-5" style={{ marginTop: 12 }}>
              <div className="lf-p12-kpi"><div className="lf-p12-kpi-b"><div className="lf-p12-kpi-l">전체 회사</div><div className="lf-p12-kpi-v" data-testid="co-sum-total">{coSummary.total}</div></div></div>
              <div className="lf-p12-kpi"><div className="lf-p12-kpi-b"><div className="lf-p12-kpi-l">체험중</div><div className="lf-p12-kpi-v is-info">{coSummary.trial}</div></div></div>
              <div className="lf-p12-kpi"><div className="lf-p12-kpi-b"><div className="lf-p12-kpi-l">결제완료</div><div className="lf-p12-kpi-v is-ok">{coSummary.active}</div></div></div>
              <div className="lf-p12-kpi"><div className="lf-p12-kpi-b"><div className="lf-p12-kpi-l">정지됨</div><div className="lf-p12-kpi-v is-dng">{coSummary.suspended}</div></div></div>
              <div className="lf-p12-kpi"><div className="lf-p12-kpi-b"><div className="lf-p12-kpi-l">삭제예약</div><div className="lf-p12-kpi-v is-warn">{coSummary.scheduled}</div></div></div>
            </div>

            {allCompanies.length === 0 ? (
              <div className="lf-p12-card" style={{ marginTop: 12 }}>
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="building" size={20} /></span>
                  <b>등록된 회사가 없어요.</b>
                </div>
              </div>
            ) : (
              <div className="lf-p12-cogrid" style={{ marginTop: 12 }}>
                {allCompanies.map(c => {
                  const a = c.adminUser;
                  const plan = a?.subscription_plan || 'trial';
                  const st = a?.subscription_status || 'active';
                  const expired = !!a && isSubscriptionExpired(a.subscription_end_date);
                  const badge = !a ? { label: '관리자 없음', tone: 'neutral' }
                    : st === 'cancelled' ? { label: '정지됨', tone: 'danger' }
                    : plan === 'company' && st === 'active' && !expired ? { label: '결제완료', tone: 'ok' }
                    : st === 'active' && !expired ? { label: `체험중 D-${daysUntil(a.subscription_end_date) ?? '-'}`, tone: 'info' }
                    : { label: '체험/구독 종료', tone: 'warn' };
                  const f = normalizeFeatureFlags(companyFlags[c.id]);
                  const onCnt = 10 - f.hiddenMenus.length;
                  return (
                    <div className="lf-p12-co-card" key={c.id} data-testid={`co-card-${c.id}`}>
                      <div className="lf-p12-co-top">
                        <div className="lf-p12-co-main">
                          <div className="lf-p12-co-name">{c.name}</div>
                          <div className="lf-p12-co-id">ID: {c.id}</div>
                          {a && <div className="lf-p12-co-admin">관리자: {a.name} ({a.email})</div>}
                        </div>
                        <span className={`lf-p12-tag is-${badge.tone}`}>{badge.label}</span>
                      </div>
                      <div className="lf-p12-co-meta">
                        <span>멤버 <b>{c.count}</b>명</span>
                        {a?.subscription_end_date && <span>만료일 <b>{formatDate(a.subscription_end_date)}</b></span>}
                        {a?.max_members != null && <span>최대 <b>{a.max_members}</b>명</span>}
                        <span>메뉴 <b>기본 {onCnt}/10</b> · 애드온 <b>{enabledAddonCount(f)}/4</b></span>
                      </div>
                      <div className="lf-p12-co-acts">
                        <button type="button" className="lf-p12-b is-pri is-sm" data-testid={`co-view-${c.id}`} onClick={() => viewAsCompany(c.id, c.name)}>
                          <AdminIcon name="eye" size={14} /><span>이 회사로 보기</span>
                        </button>
                        <button
                          type="button"
                          className="lf-p12-b is-sec is-sm"
                          data-testid={`co-menu-${c.id}`}
                          onClick={() => {
                            setPanelCompanyId(c.id);
                            try { document.getElementById('menuPanel')?.scrollIntoView({ block: 'start' }); } catch { /* noop */ }
                          }}
                        >
                          <AdminIcon name="grid" size={14} /><span>메뉴 설정</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ marginTop: 14 }}>
              <CompanyFeatureFlagsPanel
                companies={allCompanies.map((c) => ({ id: c.id, name: c.name, hasRow: companyRowsLoaded ? !!companyRowKnown[c.id] : true }))}
                saved={companyFlags}
                selectedId={panelCompanyId || allCompanies[0]?.id || null}
                onSelect={(cid) => setPanelCompanyId(cid)}
                onSaved={(cid, flags) => {
                  setCompanyFlags((prev) => ({ ...prev, [cid]: flags }));
                  setCompanyRowKnown((prev) => ({ ...prev, [cid]: true }));
                }}
              />
            </div>

            <div className="lf-p12-card ops-note-card" style={{ marginTop: 14 }}>
              <span className="lf-p12-tile is-warn is-sm"><AdminIcon name="eye" size={15} /></span>
              <div>
                <b>‘이 회사로 보기’는 읽기 전용 대리접속입니다</b>
                <p>사유를 입력하고 들어가면 60분 뒤 자동 종료 · 회사용 화면 맨 위에 주황/노랑 읽기 전용 배너가 표시됩니다 · 시작·종료 모두 감사 로그에 남습니다.</p>
              </div>
            </div>

            <div className="lf-p12-sec" style={{ gap: 10, marginTop: 16 }}>
              <div className="ops-h2row">
                <span className="lf-p12-tile is-sm"><AdminIcon name="card" size={15} /></span>
                <h2 className="ops-h2">구독 관리</h2>
                <span className="lf-p12-sec-s">행 오른쪽 <b>수정</b> 버튼을 눌러 구독을 바꿀 수 있어요.</span>
              </div>
            <div className="lf-p12-card lf-p12-listtable">
              <div className="lf-p12-tblwrap">
                <table className="lf-p12-tbl">
                  <thead>
                    <tr>
                      <th>이름</th><th>이메일</th><th>현재 플랜</th><th>구독 상태</th><th>만료일</th><th>최대인원</th><th>수정</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map(u => {
                      const plan = planOf(u);
                      const sub = subOf(u);
                      const viaCompany = sub.source === 'company';
                      const planKey = sub.subscription_plan || 'trial';
                      const active = (sub.subscription_status || 'active') === 'active' && !expiredOf(u);
                      return (
                        <tr key={u.id} data-sub={sub.source} data-testid={`sub-row-${u.id}`}>
                          <td className="t-name">{u.name}</td>
                          <td>{u.email}</td>
                          <td><span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span></td>
                          <td><span className={`lf-p12-tag is-${active ? 'ok' : 'danger'}`}>{active ? '활성' : '비활성'}</span></td>
                          <td className="lf-p12-small" data-testid={`sub-end-${u.id}`}>
                            {active
                              ? formatDate(sub.subscription_end_date)
                              : <b style={{ color: 'var(--lf-danger-text)' }}>{formatDate(sub.subscription_end_date)}</b>}
                            {viaCompany && <div style={{ fontSize: 11, color: 'var(--lf-muted)', fontWeight: 600 }}>회사({sub.carrierName}) 구독 따름</div>}
                          </td>
                          <td className="lf-p12-small">{planKey === 'company' ? `${sub.max_members || 1}명` : '-'}</td>
                          <td>
                            {viaCompany ? (
                              <span className="lf-p12-tag is-neutral" data-testid={`sub-locked-${u.id}`} title="회사 소속 멤버는 회사(대표 관리자) 구독을 따릅니다">회사 구독 따름</span>
                            ) : (
                              <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => openEditUser(u)}>
                                <AdminIcon name="pencil" size={14} />
                                <span>수정</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="lf-p12-mcards">
                {users.map(u => {
                  const plan = planOf(u);
                  const sub = subOf(u);
                  const viaCompany = sub.source === 'company';
                  const planKey = sub.subscription_plan || 'trial';
                  const active = (sub.subscription_status || 'active') === 'active' && !expiredOf(u);
                  return (
                    <div className="lf-p12-mcard" key={u.id} data-sub={sub.source} data-uid={u.id} data-testid={`sub-card-${u.id}`}>
                      <div className="lf-p12-mcard-top">
                        <div className="lf-p12-mcard-main">
                          <div className="lf-p12-mcard-name">{u.name}</div>
                          <div className="lf-p12-mcard-sub">{u.email}</div>
                        </div>
                        <span className={`lf-p12-tag is-${active ? 'ok' : 'danger'}`}>{active ? '활성' : '비활성'}</span>
                      </div>
                      <div className="lf-p12-mcard-tags">
                        <span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span>
                        {viaCompany && <span className="lf-p12-tag is-neutral">회사 구독 따름</span>}
                      </div>
                      <div className="lf-p12-mcard-kv">
                        <span>만료 <b>{formatDate(sub.subscription_end_date)}</b></span>
                        {planKey === 'company' && <span>최대 <b>{sub.max_members || 1}명</b></span>}
                      </div>
                      <div className="lf-p12-mcard-act">
                        {viaCompany ? (
                          <span className="lf-p12-tag is-neutral">회사 구독 따름</span>
                        ) : (
                          <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => openEditUser(u)}>
                            <AdminIcon name="pencil" size={14} />
                            <span>구독 수정</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            </div>

            <div className="lf-p12-card ops-note-card" style={{ marginTop: 14 }}>
              <span className="lf-p12-tile is-sm"><AdminIcon name="building" size={15} /></span>
              <div>
                <b>결제완료 처리(1년) · 체험 연장 · 정지 · 삭제 예약 · 회사 완전 삭제</b>
                <p>회사 관리 전체 화면에서 처리합니다. 이 화면의 회사 카드·스위치·구독 수정도 모두 사유 입력 후 감사 로그에 기록됩니다.</p>
                <button type="button" className="lf-p12-b is-sec is-sm" style={{ marginTop: 8 }} onClick={() => router.push('/admin/companies')}>
                  <AdminIcon name="arrowl" size={14} /><span>회사 관리 전체 화면 열기</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── 뷰 1-1: 대시보드 › 기존 '통계'(tab4) — KPI·가입경로·플랜·회사 현황 ── */}
        {view === 'dashboard' && (
          <div className="lf-p12-sec" style={{ gap: 12, marginTop: 12 }}>
            <div className="lf-p12-tiles is-4">
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-info"><AdminIcon name="users" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">전체 가입자 (SuperAdmin 제외)</div>
                  <div className="lf-p12-kpi-v" data-testid="kpi-total">{stats.total}</div>
                </div>
              </div>
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile"><AdminIcon name="clock" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">체험판</div>
                  <div className="lf-p12-kpi-v" data-testid="kpi-trial">{stats.trial}</div>
                </div>
              </div>
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-ok"><AdminIcon name="shield" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">Pro</div>
                  <div className="lf-p12-kpi-v is-ok" data-testid="kpi-pro">{stats.pro}</div>
                </div>
              </div>
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-pur"><AdminIcon name="building" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">Company 구독 사용자</div>
                  <div className="lf-p12-kpi-v is-pur" data-testid="kpi-company">{stats.company}</div>
                </div>
              </div>
            </div>

            <div className="lf-p12-tiles is-2" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
              <div className="lf-p12-card">
                <div className="lf-p12-card-h"><h3>가입 경로</h3></div>
                <div className="lf-p12-card-b">
                  <div className="lf-p12-barlist">
                    {bar('앱 가입', stats.fromApp, 'is-info')}
                    {bar('웹 가입', stats.fromWeb, '')}
                  </div>
                </div>
              </div>
              <div className="lf-p12-card">
                <div className="lf-p12-card-h"><h3>플랜 현황</h3><span className="lf-p12-sec-s">SuperAdmin 계정 제외 · 합계 {stats.total}명</span></div>
                <div className="lf-p12-card-b">
                  <div className="lf-p12-barlist">
                    {bar('체험판', stats.trial, 'is-warn')}
                    {bar('Pro', stats.pro, 'is-info')}
                    {bar('Company 구독 사용자', stats.company, 'is-pur')}
                    {bar('만료', stats.expired, 'is-dng')}
                  </div>
                </div>
              </div>
            </div>

            <div className="lf-p12-tiles is-3">
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-dng"><AdminIcon name="alert" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">만료된 계정</div>
                  <div className="lf-p12-kpi-v is-dng" data-testid="kpi-expired">{stats.expired}</div>
                </div>
              </div>
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-warn"><AdminIcon name="crown" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">SuperAdmin</div>
                  <div className="lf-p12-kpi-v is-warn" data-testid="kpi-superadmin">{stats.superAdmins}</div>
                </div>
              </div>
              <div className="lf-p12-kpi">
                <span className="lf-p12-tile is-pur"><AdminIcon name="building" size={18} /></span>
                <div className="lf-p12-kpi-b">
                  <div className="lf-p12-kpi-l">등록 회사</div>
                  <div className="lf-p12-kpi-v is-pur" data-testid="kpi-companies">{companies.length}</div>
                </div>
              </div>
            </div>

            {/* 회사 단위 현황 — 사람(플랜) 이 아니라 회사(관리자 행 구독 상태) 기준 */}
            <div data-testid="company-stats">
              <p className="lf-p12-count" style={{ marginBottom: 8 }}>
                회사 현황 — 회사 {companyStats.total}곳 기준 (관리자 계정의 구독 상태 · /admin/companies 와 같은 규칙)
              </p>
              <div className="lf-p12-tiles is-3">
                <div className="lf-p12-kpi">
                  <span className="lf-p12-tile is-info"><AdminIcon name="clock" size={18} /></span>
                  <div className="lf-p12-kpi-b">
                    <div className="lf-p12-kpi-l">회사 · 체험</div>
                    <div className="lf-p12-kpi-v is-info" data-testid="cs-trial">{companyStats.trial}</div>
                  </div>
                </div>
                <div className="lf-p12-kpi">
                  <span className="lf-p12-tile is-ok"><AdminIcon name="check" size={18} /></span>
                  <div className="lf-p12-kpi-b">
                    <div className="lf-p12-kpi-l">회사 · 결제완료(Company)</div>
                    <div className="lf-p12-kpi-v is-ok" data-testid="cs-paid">{companyStats.paid}</div>
                  </div>
                </div>
                <div className="lf-p12-kpi">
                  <span className="lf-p12-tile is-dng"><AdminIcon name="alert" size={18} /></span>
                  <div className="lf-p12-kpi-b">
                    <div className="lf-p12-kpi-l">회사 · 만료·정지</div>
                    <div className="lf-p12-kpi-v is-dng" data-testid="cs-ended">{companyStats.ended + companyStats.noAdmin}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── 대시보드 › 최근 감사 로그 미리보기 + 시스템 상태 요약 ── */}
        {view === 'dashboard' && (
          <div className="ops-dash2" style={{ marginTop: 12 }}>
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <span className="lf-p12-tile is-sm"><AdminIcon name="shield" size={15} /></span>
                <h3>최근 감사 로그</h3>
                <button type="button" className="lf-p12-b is-ghost is-sm" style={{ marginLeft: 'auto' }} onClick={() => goView('audit')}>전체 보기 →</button>
              </div>
              <div className="lf-p12-card-b tight">
                {recentAudit === null ? (
                  <div className="lf-p12-empty" style={{ padding: '18px 12px' }}><b>불러오는 중...</b></div>
                ) : recentAudit.length === 0 ? (
                  <div className="lf-p12-empty" style={{ padding: '18px 12px' }}>
                    <span className="lf-p12-tile is-lg"><AdminIcon name="shield" size={20} /></span>
                    <b>아직 기록이 없어요.</b>
                    <span>운영자 조작이 생기면 여기에 남습니다.</span>
                  </div>
                ) : recentAudit.map((a) => (
                  <div className="lf-p12-actrow" key={a.id}>
                    <span className="lf-p12-tag is-info">{auditActionLabel[a.action] || a.action}</span>
                    <div className="lf-p12-act-main">
                      <div className="lf-p12-act-ttl">{a.target_label || '-'}</div>
                      <div className="lf-p12-act-sub">{a.actor_name || '-'} · {a.reason || '사유 없음'} · {formatDateTime(a.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <span className="lf-p12-tile is-sm"><AdminIcon name="pulse" size={15} /></span>
                <h3>시스템 상태</h3>
                <button type="button" className="lf-p12-b is-ghost is-sm" style={{ marginLeft: 'auto' }} onClick={() => goView('system')}>시스템 점검 →</button>
              </div>
              <div className="lf-p12-card-b">
                <div className="ops-minigrid">
                  <div className="ops-minikpi"><span>등록 회사</span><b>{coSummary.total}</b></div>
                  <div className="ops-minikpi"><span>결제완료 회사</span><b>{coSummary.active}</b></div>
                  <div className="ops-minikpi"><span>구독 14일 내 만료</span><b>{expSoonCnt}</b></div>
                  <div className="ops-minikpi"><span>만료된 계정</span><b>{stats.expired}</b></div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── 뷰 3-2: 가입자·계정 › 기존 '계정 관리'(tab5) — 정지·권한·탈퇴·고아 계정 ── */}
        {view === 'users' && usersSub === 'accounts' && (
          <div className="lf-p12-sec" style={{ gap: 12 }}>
            <p className="lf-p12-count">계정 정지, 권한 변경, 강제 탈퇴를 관리해요.</p>
            <div className="lf-p12-card lf-p12-listtable">
              <div className="lf-p12-tblwrap">
                <table className="lf-p12-tbl">
                  <thead>
                    <tr>
                      <th>이름</th><th>이메일</th><th>역할</th><th>상태</th><th>SuperAdmin</th><th>관리</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map(u => (
                      <tr key={u.id}>
                        <td className="t-name">{u.name}</td>
                        <td className="lf-p12-small">{u.email}</td>
                        <td>
                          <span className={`lf-p12-tag is-${u.role === 'admin' ? 'purple' : 'neutral'}`}>
                            {u.role === 'admin' ? '관리자' : '멤버'}
                          </span>
                        </td>
                        <td>
                          <span className={`lf-p12-tag is-${u.status === 'suspended' ? 'danger' : 'ok'}`}>
                            {u.status === 'suspended' ? '정지' : '정상'}
                          </span>
                        </td>
                        <td>
                          {u.super_admin
                            ? <span className="lf-p12-tag is-warn"><AdminIcon name="crown" size={12} /> Yes</span>
                            : <span className="lf-p12-muted">-</span>}
                        </td>
                        <td>
                          <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => setManageUser(u)}>
                            <AdminIcon name="key" size={14} />
                            <span>관리</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="lf-p12-mcards">
                {users.map(u => (
                  <div className="lf-p12-mcard" key={u.id}>
                    <div className="lf-p12-mcard-top">
                      <span className={`lf-p12-avatar${u.super_admin ? ' is-gold' : ''}`}>
                        {u.super_admin ? <AdminIcon name="crown" size={14} /> : (u.name || '?').charAt(0)}
                      </span>
                      <div className="lf-p12-mcard-main">
                        <div className="lf-p12-mcard-name">{u.name}</div>
                        <div className="lf-p12-mcard-sub">{u.email}</div>
                      </div>
                      <span className={`lf-p12-tag is-${u.status === 'suspended' ? 'danger' : 'ok'}`}>
                        {u.status === 'suspended' ? '정지' : '정상'}
                      </span>
                    </div>
                    <div className="lf-p12-mcard-tags">
                      <span className={`lf-p12-tag is-${u.role === 'admin' ? 'purple' : 'neutral'}`}>
                        {u.role === 'admin' ? '관리자' : '멤버'}
                      </span>
                      {u.super_admin && (
                        <span className="lf-p12-tag is-warn"><AdminIcon name="crown" size={12} /> SuperAdmin</span>
                      )}
                    </div>
                    <div className="lf-p12-mcard-act">
                      <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => setManageUser(u)}>
                        <AdminIcon name="key" size={14} />
                        <span>계정 관리</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 목록에 안 나오는 가입 계정 */}
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <div style={{ flex: 1, minWidth: 180 }}>
                  <h3>목록에 없는 가입 계정 <span style={{ color: 'var(--lf-danger-text)' }}>{orphans?.length ?? 0}</span></h3>
                  <p className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600, marginTop: 2 }}>
                    로그인 계정은 있는데 회원 정보가 없어 위 목록에 안 나오는 계정이에요. (가입 중단·이전 탈퇴 잔여)
                  </p>
                </div>
                <button type="button" className="lf-p12-b is-sec is-sm" onClick={loadOrphans} disabled={orphanLoading}>
                  <AdminIcon name="refresh" size={14} />
                  <span>{orphanLoading ? '불러오는 중...' : '새로고침'}</span>
                </button>
                <button
                  type="button"
                  className="lf-p12-b is-dng is-sm"
                  onClick={purgeOrphans}
                  disabled={orphanLoading || !orphans?.length}
                >
                  <AdminIcon name="trash" size={14} />
                  <span>전부 정리</span>
                </button>
              </div>
              {orphanErr ? (
                <div className="lf-p12-card-b">
                  <div className="lf-p12-banner is-dng"><span className="lf-p12-banner-b">{orphanErr}</span></div>
                </div>
              ) : !orphans?.length ? (
                <div className="lf-p12-empty" style={{ padding: '24px 16px' }}>
                  <span className="lf-p12-tile is-lg"><AdminIcon name="check" size={20} /></span>
                  <b>{orphanLoading ? '불러오는 중...' : '정리할 계정이 없어요.'}</b>
                </div>
              ) : (
                <div className="lf-p12-card-b tight">
                  {orphans.map(o => (
                    <div className="lf-p12-actrow" key={o.id} style={{ flexWrap: 'wrap' }}>
                      <div className="lf-p12-act-main">
                        <div className="lf-p12-act-email">{o.email || o.id}</div>
                        <div className="lf-p12-act-sub">
                          {o.provider} · 가입 {formatDate(o.created_at)} · 마지막 로그인 {formatDateTime(o.last_sign_in_at)}
                        </div>
                      </div>
                      <button type="button" className="lf-p12-b is-dng is-sm" onClick={() => deleteOrphan(o)}>
                        <AdminIcon name="trash" size={13} />
                        <span>삭제</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── 뷰 4: Q&A 관리 (기존 tab6) ── */}
        {view === 'qna' && head('SUPPORT', 'Q&A 관리', '전체 기술 Q&A를 관리해요 — 질문 삭제는 사유 입력 후 감사 로그에 기록됩니다')}
        {view === 'qna' && (
          <div className="lf-p12-sec" style={{ gap: 8 }}>
            <p className="lf-p12-count">전체 기술 Q&A를 관리해요. 총 <b>{qnaList.length}</b>개</p>
            {qnaList.length === 0 ? (
              <div className="lf-p12-card">
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="message" size={20} /></span>
                  <b>등록된 Q&A가 없어요.</b>
                </div>
              </div>
            ) : (
              qnaList.map(q => {
                const brandId = (q as any).brand as string | undefined;
                const modelName = (q as any).model_name as string | undefined;
                return (
                  <div className="lf-p12-qa-card" key={q.id} style={{ alignItems: 'flex-start' }}>
                    <div className="lf-p12-qa-main">
                      <div className="lf-p12-qa-badges">
                        {q.brand_label && (
                          <span className="lf-p12-tag is-info">
                            {brandId && <BrandRing brand={brandId} size={12} />}
                            {q.brand_label}{modelName ? ` · ${modelName}` : ''}
                          </span>
                        )}
                        {q.tag && (
                          <span className={`lf-p12-tag is-${ADMIN_TAG_TONE[q.tag] || 'neutral'}`}>{q.tag}</span>
                        )}
                        {!q.is_public && (
                          <span className="lf-p12-tag is-danger"><AdminIcon name="lock" size={12} /> 비공개</span>
                        )}
                      </div>
                      <div className="lf-p12-qa-title">{q.title}</div>
                      <div className="lf-p12-qa-snip">{q.content}</div>
                      <div className="lf-p12-qa-meta">
                        <span><AdminIcon name="pen" size={12} /> {q.author_name}</span>
                        {q.company_name && <span><AdminIcon name="building" size={12} /> {q.company_name}</span>}
                        <span><AdminIcon name="message" size={12} /> 답변 {q.answer_count || 0}개</span>
                        <span><AdminIcon name="calendar" size={12} /> {formatDateTime(q.created_at)}</span>
                      </div>
                    </div>
                    <button type="button" className="lf-p12-b is-dng is-sm" onClick={() => handleDeleteQna(q.id)}>
                      <AdminIcon name="trash" size={13} />
                      <span>삭제</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ── 뷰 7: 시스템 점검 (기존 tab7) ── */}
        {view === 'system' && head('SECURITY & OBSERVABILITY', '시스템 점검', '데이터 상태를 한 번에 점검해요 — 빨간색은 숫자가 틀어지는 원인이니 정리하는 게 좋아요', (
          <button type="button" className="lf-p12-b is-pri is-sm" onClick={loadHealth} disabled={healthLoading}>
            <AdminIcon name="refresh" size={15} /><span>{healthLoading ? '점검 중...' : '다시 점검'}</span>
          </button>
        ))}
        {view === 'system' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <p className="lf-p12-count" style={{ flex: '1 1 200px' }}>
                데이터 상태를 한 번에 점검해요. 빨간색은 숫자가 틀어지는 원인이니 정리하는 게 좋아요.
              </p>
              <button type="button" className="lf-p12-b is-pri is-sm" onClick={loadHealth} disabled={healthLoading}>
                <AdminIcon name="refresh" size={15} />
                <span>{healthLoading ? '점검 중...' : '다시 점검'}</span>
              </button>
            </div>
            {!health ? (
              <div className="lf-p12-card">
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="pulse" size={20} /></span>
                  <b>{healthLoading ? '점검 중...' : '다시 점검을 눌러주세요'}</b>
                </div>
              </div>
            ) : (
              <div className="lf-p12-hgrid">
                {health.map(h => (
                  <div
                    key={h.label}
                    className={`lf-p12-hcard${h.level === 'bad' ? ' is-bad' : h.level === 'warn' ? ' is-warn' : ''}`}
                  >
                    <div className="lf-p12-hcard-top">
                      <span className={`lf-p12-tile is-sm ${h.level === 'bad' ? 'is-dng' : h.level === 'warn' ? 'is-warn' : 'is-ok'}`}>
                        <AdminIcon name={h.level === 'ok' ? 'check' : 'alert'} size={16} />
                      </span>
                      {h.label}
                    </div>
                    <div
                      className="lf-p12-hval"
                      style={{
                        color: h.level === 'bad'
                          ? 'var(--lf-danger-text)'
                          : h.level === 'warn'
                            ? 'var(--lf-warn-text)'
                            : 'var(--lf-text)',
                      }}
                    >
                      {typeof h.value === 'number' ? h.value.toLocaleString() : h.value}
                    </div>
                    <div className="lf-p12-hint-t">{h.hint}</div>
                    {h.sql && typeof h.value === 'number' && h.value > 0 && (
                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          className="lf-p12-b is-tonal is-sm"
                          onClick={() => {
                            navigator.clipboard?.writeText(h.sql!);
                            toast.success('정리 SQL을 복사했어요. Supabase SQL Editor에 붙여넣어 실행하세요.');
                          }}
                        >
                          <AdminIcon name="copy" size={14} />
                          <span>정리 SQL 복사</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── 뷰 1-2: 대시보드 › 기존 '최근 활동'(tab8) ── */}
        {view === 'dashboard' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <p className="lf-p12-count" style={{ flex: '1 1 200px' }}>
                전체 회사의 최근 고장·견적·휴가·가입 활동이에요.
              </p>
              <button type="button" className="lf-p12-b is-pri is-sm" onClick={loadActivity} disabled={activityLoading}>
                <AdminIcon name="refresh" size={15} />
                <span>{activityLoading ? '불러오는 중...' : '새로고침'}</span>
              </button>
            </div>
            <div className="lf-p12-card">
              <div className="lf-p12-card-b tight">
                {!activity || activity.length === 0 ? (
                  <div className="lf-p12-empty">
                    <span className="lf-p12-tile is-lg"><AdminIcon name="clock" size={20} /></span>
                    <b>{activityLoading ? '불러오는 중...' : '활동이 없어요'}</b>
                  </div>
                ) : (
                  activity.map((a, i) => (
                    <div className="lf-p12-actrow" key={i}>
                      <span className={`lf-p12-tag is-${a.kind === '고장' ? 'danger' : a.kind === '견적' ? 'info' : a.kind === '휴가' ? 'ok' : 'purple'}`}>
                        {a.kind}
                      </span>
                      <span className="lf-p12-act-co">{a.company}</span>
                      <span className="lf-p12-act-tx">{a.text}</span>
                      <span className="lf-p12-act-dt">{formatDateTime(a.at)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── 뷰 5: 공지사항 (기존 tab9) ── */}
        {view === 'notice' && head('SUPPORT', '공지사항', '표시 중인 공지가 모든 회사 또는 지정 회사 화면 맨 위에 띠로 표시됩니다')}
        {view === 'notice' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            {noticeErr && (
              <div className="lf-p12-banner is-warn">
                <span className="lf-p12-banner-b">
                  공지 테이블이 아직 없어요. Supabase SQL Editor에서 안내된 <b>announcements</b> 테이블 생성 SQL을 실행해 주세요.
                  <span style={{ display: 'block', fontSize: 11.5, marginTop: 2 }}>{noticeErr}</span>
                </span>
              </div>
            )}
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <span className="lf-p12-tile is-sm"><AdminIcon name="megaphone" size={15} /></span>
                <h3>새 공지</h3>
              </div>
              <div className="lf-p12-card-b lf-p12-noticeform">
                <div className="lf-p12-fld">
                  <label className="lf-p12-flabel" htmlFor="nTitle">제목</label>
                  <input
                    id="nTitle"
                    className="lf-p12-inp"
                    type="text"
                    value={nForm.title}
                    onChange={e => setNForm({ ...nForm, title: e.target.value })}
                    placeholder="예: 10월 10일 02:00~04:00 서버 점검"
                  />
                </div>
                <div className="lf-p12-fld">
                  <label className="lf-p12-flabel" htmlFor="nBody">내용 (선택)</label>
                  <input
                    id="nBody"
                    className="lf-p12-inp"
                    type="text"
                    value={nForm.body}
                    onChange={e => setNForm({ ...nForm, body: e.target.value })}
                    placeholder="한 줄로 표시돼요"
                  />
                </div>
                <div className="lf-p12-nf-row">
                  <div className="lf-p12-fld">
                    <label className="lf-p12-flabel" htmlFor="nLevel">유형</label>
                    <select id="nLevel" className="lf-p12-sel" value={nForm.level} onChange={e => setNForm({ ...nForm, level: e.target.value })}>
                      <option value="info">일반 (파랑)</option>
                      <option value="warn">점검·주의 (주황)</option>
                      <option value="urgent">긴급 (빨강)</option>
                    </select>
                  </div>
                  <div className="lf-p12-fld">
                    <label className="lf-p12-flabel" htmlFor="nTarget">대상</label>
                    <select id="nTarget" className="lf-p12-sel" value={nForm.target} onChange={e => setNForm({ ...nForm, target: e.target.value })}>
                      <option value="">모든 회사</option>
                      {allCompanies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div className="lf-p12-fld">
                    <label className="lf-p12-flabel" htmlFor="nStart">시작</label>
                    <input
                      id="nStart"
                      className="lf-p12-inp"
                      type="datetime-local"
                      value={nForm.starts_at}
                      onChange={e => setNForm({ ...nForm, starts_at: e.target.value })}
                    />
                  </div>
                  <div className="lf-p12-fld">
                    <label className="lf-p12-flabel" htmlFor="nEnd">종료</label>
                    <input
                      id="nEnd"
                      className="lf-p12-inp"
                      type="datetime-local"
                      value={nForm.ends_at}
                      onChange={e => setNForm({ ...nForm, ends_at: e.target.value })}
                    />
                  </div>
                </div>
                <div>
                  <button type="button" className="lf-p12-b is-pri" onClick={saveNotice} disabled={nSaving}>
                    <AdminIcon name="megaphone" size={16} />
                    <span>{nSaving ? '등록 중...' : '공지 등록'}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="lf-p12-card">
              <div className="lf-p12-card-b tight">
                {(notices || []).length === 0 ? (
                  <div className="lf-p12-empty">
                    <span className="lf-p12-tile is-lg"><AdminIcon name="megaphone" size={20} /></span>
                    <b>등록된 공지가 없어요.</b>
                  </div>
                ) : (
                  (notices || []).map((n: any) => {
                    const ended = n.ends_at && new Date(n.ends_at) < new Date();
                    const target = n.target_company_id
                      ? (allCompanies.find(c => c.id === n.target_company_id)?.name || n.target_company_id)
                      : '모든 회사';
                    return (
                      <div
                        key={n.id}
                        className="lf-p12-actrow"
                        style={{ flexWrap: 'wrap', opacity: !n.active || ended ? 0.6 : undefined }}
                      >
                        <span className={`lf-p12-tile is-sm ${n.level === 'urgent' ? 'is-dng' : n.level === 'warn' ? 'is-warn' : 'is-info'}`}>
                          <AdminIcon name={n.level === 'info' ? 'megaphone' : 'alert'} size={15} />
                        </span>
                        <div className="lf-p12-act-main">
                          <div className="lf-p12-act-ttl">{n.title}</div>
                          <div className="lf-p12-act-sub">
                            {target} · {formatDateTime(n.starts_at)} ~ {n.ends_at ? formatDateTime(n.ends_at) : '계속'}{ended ? ' · 종료됨' : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`lf-p12-b is-sm ${n.active ? 'is-oksolid' : 'is-sec'}`}
                          onClick={() => toggleNotice(n)}
                        >
                          {n.active ? '표시 중' : '숨김'}
                        </button>
                        <button type="button" className="lf-p12-b is-dng is-sm" onClick={() => deleteNotice(n)}>
                          <AdminIcon name="trash" size={13} />
                          <span>삭제</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
        {/* ── 뷰 6: 감사 로그 (기존 tab10 · 운영자 조작 기록 · super_admin SELECT) ── */}
        {view === 'audit' && head('SECURITY & AUDIT', '감사 로그', '운영자 조작(구독·계정·회사·메뉴 스위치·공지·Q&A·대리접속)이 사유와 함께 자동으로 기록돼요')}
        {view === 'audit' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <p className="lf-p12-count">운영자 조작(구독·계정·회사·공지·Q&amp;A·대리접속)이 사유와 함께 자동으로 기록돼요.</p>
            <AdminAuditLogTab />
          </div>
        )}

        {/* ── 뷰 8: API 모니터 — 기존 api-usage · 환경 점검 조회만 안전하게 연결 ── */}
        {view === 'api' && head('SECURITY & OBSERVABILITY', 'API 모니터', '회사별 활성 키·웹훅·사용 현황 — 기존 API 사용 조회와 환경 점검만 읽기 전용으로 연결했습니다')}
        {view === 'api' && (
          <OperatorApiMonitor companies={allCompanies.map((c) => ({ id: c.id, name: c.name }))} />
        )}
      </OperatorShell>

      {/* ── 구독 수정 모달 ── */}
      {editUser && (
        <div className="lf-p12-mov" role="presentation" onClick={closeSubModal}>
          <div className="lf-p12-mdl" role="dialog" aria-modal="true" aria-label="구독 수정" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-info"><AdminIcon name="card" size={18} /></span>
              <h2 className="lf-p12-mdl-t">구독 수정</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeSubModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-who">
                <span className={`lf-p12-avatar${editUser.super_admin ? ' is-gold' : ''}`}>
                  {editUser.super_admin ? <AdminIcon name="crown" size={14} /> : (editUser.name || '?').charAt(0)}
                </span>
                <div className="lf-p12-who-txt">
                  <b>{editUser.name}</b>
                  <span>{editUser.email}</span>
                </div>
              </div>
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">플랜</span>
                <div className="lf-p12-optgrid c2">
                  {PLAN_OPTIONS.map(p => (
                    <button
                      key={p}
                      type="button"
                      className="lf-p12-opt"
                      aria-pressed={editPlan === p}
                      onClick={() => setEditPlan(p)}
                    >
                      {PLAN_META[p]?.label || p}
                    </button>
                  ))}
                </div>
              </div>
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">구독 상태</span>
                <div className="lf-p12-optgrid c3">
                  {['active', 'expired', 'cancelled'].map(s => (
                    <button
                      key={s}
                      type="button"
                      className="lf-p12-opt"
                      aria-pressed={editStatus === s}
                      onClick={() => setEditStatus(s)}
                    >
                      {s === 'active' ? '활성' : s === 'expired' ? '만료' : '취소'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="mfEnd">만료일</label>
                <input
                  id="mfEnd"
                  className="lf-p12-inp"
                  type="date"
                  value={editEndDate}
                  onChange={e => setEditEndDate(e.target.value)}
                />
              </div>
              {editPlan === 'company' && (
                <div className="lf-p12-fld">
                  <span className="lf-p12-flabel">최대 인원</span>
                  <div className="lf-p12-optgrid c4">
                    {maxMemberOptions(editUser.max_members).map(n => (
                      <button
                        key={n}
                        type="button"
                        className="lf-p12-opt"
                        aria-pressed={editMaxMembers === n}
                        onClick={() => setEditMaxMembers(n)}
                      >
                        {n}명
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeSubModal}>취소</button>
              <button type="button" className="lf-p12-b is-pri" onClick={saveSubscription} disabled={editLoading}>
                <AdminIcon name="check" size={16} />
                <span>{editLoading ? '저장 중...' : '저장'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 계정 관리 모달 ── */}
      {manageUser && (
        <div className="lf-p12-mov" role="presentation" onClick={closeAccountModal}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="계정 관리" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-info"><AdminIcon name="key" size={18} /></span>
              <h2 className="lf-p12-mdl-t">계정 관리</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeAccountModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-who">
                <span className={`lf-p12-avatar${manageUser.super_admin ? ' is-gold' : ''}`}>
                  {manageUser.super_admin ? <AdminIcon name="crown" size={14} /> : (manageUser.name || '?').charAt(0)}
                </span>
                <div className="lf-p12-who-txt">
                  <b>{manageUser.name}</b>
                  <span>{manageUser.email}</span>
                </div>
              </div>
              <p className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600 }}>
                {(PLAN_META[subOf(manageUser).subscription_plan || 'trial'] || PLAN_META.trial).label} · {manageUser.role === 'admin' ? '관리자' : '멤버'}
                {subOf(manageUser).source === 'company' ? ` · 회사(${subOf(manageUser).carrierName}) 구독 따름` : ''}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  type="button"
                  className={`lf-p12-b ${manageUser.status === 'suspended' ? 'is-tonal' : 'is-dng'}`}
                  style={{ width: '100%' }}
                  onClick={() => handleToggleStatus(manageUser)}
                  disabled={manageLoading}
                >
                  <AdminIcon name={manageUser.status === 'suspended' ? 'check' : 'clock'} size={16} />
                  <span>{manageUser.status === 'suspended' ? '계정 복구' : '계정 정지'}</span>
                </button>
                <button
                  type="button"
                  className={`lf-p12-b ${manageUser.super_admin ? 'is-tonal' : 'is-sec'}`}
                  style={{ width: '100%' }}
                  onClick={() => handleToggleSuperAdmin(manageUser)}
                  disabled={manageLoading}
                >
                  <AdminIcon name="crown" size={16} />
                  <span>{manageUser.super_admin ? 'SuperAdmin 해제' : 'SuperAdmin 부여'}</span>
                </button>
                <button
                  type="button"
                  className="lf-p12-b is-dng"
                  style={{ width: '100%' }}
                  onClick={() => handleDeleteUser(manageUser)}
                  disabled={manageLoading}
                >
                  <AdminIcon name="trash" size={16} />
                  <span>강제 탈퇴</span>
                </button>
              </div>
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeAccountModal}>닫기</button>
            </div>
          </div>
        </div>
      )}

      {/* ── 사유 입력 다이얼로그 (P1-1: 모든 파괴적 조작 앞에 공용) ── */}
      {reasonDlg.node}
    </>
  );
}
