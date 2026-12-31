'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import AdminPageHeader from '@/components/ui/AdminPageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import AdminIcon, { type AdminIconName, BrandRing, ADMIN_TAG_TONE } from '@/components/ui/AdminIcon';
import AdminAuditLogTab from '@/components/admin/AdminAuditLogTab';
import { useAdminReason, adminRpcError } from '@/components/admin/AdminReasonDialog';
import { createdFromKind, isSubscriptionExpired, daysUntil, endOfKstDayIso, maxMemberOptions, nextMaxMembers } from '@/lib/subscription';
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
  const [users, setUsers] = useState<UserDoc[]>([]);
  const [qnaList, setQnaList] = useState<QnaDoc[]>([]);
  const [activeTab, setActiveTab] = useState<'users' | 'subscription' | 'companies' | 'stats' | 'accounts' | 'qna' | 'health' | 'activity' | 'notice' | 'audit'>('users');
  const [searchText, setSearchText] = useState('');
  const [planFilter, setPlanFilter] = useState('전체');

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
      setAuthReady(true);
      await loadData();
    });
    return () => subscription.unsubscribe();
  }, []);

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
  };

  // ── 필터된 유저 ──
  const filteredUsers = users.filter(u => {
    const matchPlan = planFilter === '전체' || u.subscription_plan === planFilter;
    const matchSearch = !searchText ||
      u.name.includes(searchText) ||
      u.email.includes(searchText) ||
      (u.company_display_name || '').includes(searchText);
    return matchPlan && matchSearch;
  });

  // ── Company 목록 ──
  const companies = Object.values(
    users
      .filter(u => u.company_id && u.subscription_plan === 'company' && !u.super_admin)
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
  const expiredOf = (u: UserDoc) => isSubscriptionExpired(u.subscription_end_date);
  const stats = {
    total:       realUsers.length,
    trial:       realUsers.filter(u => u.subscription_plan === 'trial').length,
    pro:         realUsers.filter(u => u.subscription_plan === 'pro').length,
    company:     realUsers.filter(u => u.subscription_plan === 'company').length,
    expired:     realUsers.filter(expiredOf).length,
    fromWeb:     realUsers.filter(u => createdFromKind(u.created_from) === 'web').length,
    fromApp:     realUsers.filter(u => createdFromKind(u.created_from) === 'app').length,
    superAdmins: users.filter(u => u.super_admin).length,
  };

  // ── 구독 수정 열기 ──
  const openEditUser = (u: UserDoc) => {
    setEditUser(u);
    setEditPlan(u.subscription_plan || 'trial');
    setEditStatus(u.subscription_status || 'active');
    setEditEndDate(u.subscription_end_date ? u.subscription_end_date.split('T')[0] : '');
    setEditMaxMembers(u.max_members || 5);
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
      // 만료 기준은 lib/subscription 하나로 통일 (KST 그날 23:59:59 까지 유효)
      const expSoon = users.filter((u) => {
        const d = daysUntil(u.subscription_end_date, now);
        return d !== null && d > 0 && d <= 14;
      }).length;
      const expired = users.filter((u) => isSubscriptionExpired(u.subscription_end_date, now) && u.subscription_plan !== 'expired').length;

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
    if (activeTab === 'health' && !health && users.length) loadHealth();
    if (activeTab === 'activity' && !activity && users.length) loadActivity();
    if (activeTab === 'accounts' && !orphans && !orphanLoading) loadOrphans();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, users.length]);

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
  const allCompanies = Object.values(users.filter(u => !u.super_admin).reduce<Record<string, { id: string; name: string; count: number; admin?: string; adminUser?: UserDoc }>>((acc, u) => {
    if (!u.company_id) return acc;
    const c = acc[u.company_id] || (acc[u.company_id] = { id: u.company_id, name: u.company_display_name || u.company_id, count: 0 });
    c.count++;
    if (u.role === 'admin' && !c.admin) { c.admin = u.name; c.adminUser = u; }
    return acc;
  }, {})).sort((a, b) => b.count - a.count);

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

  useEffect(() => {
    if (activeTab === 'notice' && notices === null) loadNotices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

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

  const TABS: { key: typeof activeTab; icon: AdminIconName; label: string }[] = [
    { key: 'users',        icon: 'users',     label: '가입자 목록' },
    { key: 'subscription', icon: 'card',      label: '구독 관리'   },
    { key: 'companies',    icon: 'building',  label: '회사 목록'   },
    { key: 'stats',        icon: 'chart',     label: '통계'         },
    { key: 'accounts',     icon: 'key',       label: '계정 관리'   },
    { key: 'qna',          icon: 'message',   label: 'Q&A 관리'    },
    { key: 'health',       icon: 'pulse',     label: '시스템 점검' },
    { key: 'activity',     icon: 'clock',     label: '최근 활동' },
    { key: 'notice',       icon: 'megaphone', label: '공지사항' },
    { key: 'audit',        icon: 'shield',    label: '감사 로그' },
  ];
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
    if (expiredOf(u)) return { label: '만료', tone: 'warn' };
    return { label: '정상', tone: 'ok' };
  };
  const planOf = (u: UserDoc) => PLAN_META[u.subscription_plan || 'trial'] || PLAN_META.trial;

  return (
    <>
    <div className="lf-p12 lf-p12-page">
      <AdminPageHeader
        maxWidth={1160}
        eyebrow="개발자 · SUPER ADMIN ONLY"
        title="개발자 관리"
        backLabel="홈"
        backHref="/dashboard"
        right={
          <HeaderButton variant="secondary" icon="building" onClick={() => router.push('/admin/companies')}>회사 관리</HeaderButton>
        }
      />

      <main className="lf-p12-main" style={{ maxWidth: 1160 }}>

        {/* ── 하위 탭 10개 (46px 아이콘 타일 탭 · 모바일 가로 스크롤) ── */}
        <div className="lf-p12-stabs" role="tablist" aria-label="개발자 관리 하위 탭">
          {TABS.map(tab => {
            const on = activeTab === tab.key;
            const cnt = tab.key === 'users' ? users.length : tab.key === 'qna' ? qnaList.length : null;
            return (
              <button
                key={tab.key}
                type="button"
                className="lf-p12-stab"
                role="tab"
                aria-selected={on}
                onClick={() => setActiveTab(tab.key)}
              >
                <span className="lf-p12-tile"><AdminIcon name={tab.icon} size={16} /></span>
                <span>{tab.label}</span>
                {cnt != null && <span className="lf-p12-stab-n">{cnt}</span>}
              </button>
            );
          })}
        </div>

        {/* ── 탭 1: 가입자 목록 ── */}
        {activeTab === 'users' && (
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
                        return (
                          <tr key={u.id}>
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
                            <td className="lf-p12-small">
                              {expiredOf(u)
                                ? <b style={{ color: 'var(--lf-danger-text)' }}>{formatDate(u.subscription_end_date)}</b>
                                : formatDate(u.subscription_end_date)}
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
                    return (
                      <div className="lf-p12-mcard" key={u.id}>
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
                          <span>만료 <b>{formatDate(u.subscription_end_date)}</b></span>
                          {u.company_display_name && <span>{u.company_display_name}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── 탭 2: 구독 관리 ── */}
        {activeTab === 'subscription' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <p className="lf-p12-count">행 오른쪽 <b>수정</b> 버튼을 눌러 구독을 바꿀 수 있어요.</p>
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
                      const planKey = u.subscription_plan || 'trial';
                      const active = u.subscription_status === 'active' && !expiredOf(u);
                      return (
                        <tr key={u.id}>
                          <td className="t-name">{u.name}</td>
                          <td>{u.email}</td>
                          <td><span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span></td>
                          <td><span className={`lf-p12-tag is-${active ? 'ok' : 'danger'}`}>{active ? '활성' : '비활성'}</span></td>
                          <td className="lf-p12-small">
                            {active
                              ? formatDate(u.subscription_end_date)
                              : <b style={{ color: 'var(--lf-danger-text)' }}>{formatDate(u.subscription_end_date)}</b>}
                          </td>
                          <td className="lf-p12-small">{planKey === 'company' ? `${u.max_members || 1}명` : '-'}</td>
                          <td>
                            <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => openEditUser(u)}>
                              <AdminIcon name="pencil" size={14} />
                              <span>수정</span>
                            </button>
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
                  const planKey = u.subscription_plan || 'trial';
                  const active = u.subscription_status === 'active' && !expiredOf(u);
                  return (
                    <div className="lf-p12-mcard" key={u.id}>
                      <div className="lf-p12-mcard-top">
                        <div className="lf-p12-mcard-main">
                          <div className="lf-p12-mcard-name">{u.name}</div>
                          <div className="lf-p12-mcard-sub">{u.email}</div>
                        </div>
                        <span className={`lf-p12-tag is-${active ? 'ok' : 'danger'}`}>{active ? '활성' : '비활성'}</span>
                      </div>
                      <div className="lf-p12-mcard-tags">
                        <span className={`lf-p12-tag is-${plan.tone}`}>{plan.label}</span>
                      </div>
                      <div className="lf-p12-mcard-kv">
                        <span>만료 <b>{formatDate(u.subscription_end_date)}</b></span>
                        {planKey === 'company' && <span>최대 <b>{u.max_members || 1}명</b></span>}
                      </div>
                      <div className="lf-p12-mcard-act">
                        <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => openEditUser(u)}>
                          <AdminIcon name="pencil" size={14} />
                          <span>구독 수정</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ── 탭 3: 회사 목록 ── */}
        {activeTab === 'companies' && (
          <div className="lf-p12-sec" style={{ gap: 12 }}>
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <span className="lf-p12-tile is-sm"><AdminIcon name="eye" size={15} /></span>
                <h3>회사로 보기</h3>
                <span className="lf-p12-sec-s">그 회사 화면을 읽기 전용으로 열어 문의를 확인해요 · 60분 뒤 자동 종료 · 전체 {allCompanies.length}개 회사</span>
              </div>
              <div className="lf-p12-card-b tight">
                {allCompanies.length === 0 ? (
                  <div className="lf-p12-empty" style={{ padding: '24px 16px' }}>
                    <span className="lf-p12-tile is-lg"><AdminIcon name="building" size={20} /></span>
                    <b>등록된 회사가 없어요.</b>
                  </div>
                ) : (
                  allCompanies.map(c => (
                    <div className="lf-p12-actrow" key={c.id} style={{ flexWrap: 'wrap' }}>
                      <div className="lf-p12-act-main">
                        <div className="lf-p12-act-ttl">{c.name}</div>
                        <div className="lf-p12-act-sub">관리자 {c.admin || '-'} · 멤버 {c.count}명</div>
                      </div>
                      <button
                        type="button"
                        className="lf-p12-b is-tonal is-sm"
                        onClick={() => viewAsCompany(c.id, c.name)}
                      >
                        <AdminIcon name="eye" size={14} />
                        <span>이 회사로 보기</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <p className="lf-p12-count">Company 플랜 가입 회사 목록이에요. 총 <b>{companies.length}</b>개 회사</p>
            {companies.length === 0 ? (
              <div className="lf-p12-card">
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="building" size={20} /></span>
                  <b>등록된 회사가 없어요.</b>
                </div>
              </div>
            ) : (
              <div className="lf-p12-cogrid">
                {companies.map(c => {
                  const teams = Array.from(new Set(c.members.map(m => m.team).filter(Boolean)));
                  return (
                    <div className="lf-p12-co-card" key={c.company_id}>
                      <div className="lf-p12-co-top">
                        <div className="lf-p12-co-main">
                          <div className="lf-p12-co-name">{c.company_name}</div>
                          <div className="lf-p12-co-id">ID: {c.company_id}</div>
                        </div>
                        <span className="lf-p12-tag is-purple">Company</span>
                      </div>
                      {c.admin && (
                        <div className="lf-p12-who">
                          <span className="lf-p12-avatar">{(c.admin.name || '?').charAt(0)}</span>
                          <div className="lf-p12-who-txt">
                            <b>{c.admin.name}</b>
                            <span>{c.admin.email}</span>
                          </div>
                        </div>
                      )}
                      <div className="lf-p12-co-meta">
                        <span>멤버 <b>{c.members.length}</b>명</span>
                        <span>최대 <b>{c.admin?.max_members || '-'}</b>명</span>
                      </div>
                      {teams.length > 0 && (
                        <div className="lf-p12-chiprow">
                          {teams.map(t => <span key={t} className="lf-p12-tag is-info">{t}</span>)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── 탭 4: 통계 ── */}
        {activeTab === 'stats' && (
          <div className="lf-p12-sec" style={{ gap: 12 }}>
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

        {/* ── 탭 5: 계정 관리 ── */}
        {activeTab === 'accounts' && (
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

        {/* ── 탭 6: Q&A 관리 ── */}
        {activeTab === 'qna' && (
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

        {/* ── 탭 7: 시스템 점검 ── */}
        {activeTab === 'health' && (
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

        {/* ── 탭 8: 최근 활동 ── */}
        {activeTab === 'activity' && (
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

        {/* ── 탭 9: 공지사항 ── */}
        {activeTab === 'notice' && (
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
        {/* ── 탭 10: 감사 로그 (운영자 조작 기록 · super_admin SELECT) ── */}
        {activeTab === 'audit' && (
          <div className="lf-p12-sec" style={{ gap: 10 }}>
            <p className="lf-p12-count">운영자 조작(구독·계정·회사·공지·Q&amp;A·대리접속)이 사유와 함께 자동으로 기록돼요.</p>
            <AdminAuditLogTab />
          </div>
        )}
      </main>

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
                {(PLAN_META[manageUser.subscription_plan || 'trial'] || PLAN_META.trial).label} · {manageUser.role === 'admin' ? '관리자' : '멤버'}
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
    </div>

    {/* 기존 앱 레이아웃(TabBar) — .lf-p12 스코프 밖에 둬 토큰·검수 범위 간섭 0 */}
    <TabBar active="admin" />
    </>
  );
}
