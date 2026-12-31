'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { fetchUserProfile } from '@/lib/account';
import TabBar from '@/components/TabBar';
import { useToast, useConfirm, usePrompt } from '@/components/ui/UiFeedbackProvider';
import AdminPageHeader from '@/components/ui/AdminPageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import AdminIcon from '@/components/ui/AdminIcon';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';

interface UserInfo {
  uid: string;
  name: string;
  email: string;
  role: string;
  team: string;
  companyId: string;
  companyDisplayName: string;
  superAdmin: boolean;
  maxMembers?: number;
  subscription?: { plan: string; status: string };
}

interface TeamMember {
  uid: string;
  name: string;
  email: string;
  phone?: string;
  role: string;
  team: string;
  createdAt?: string;
}

interface TeamItem {
  id: string;
  name: string;
  companyId: string;
  createdAt?: string;
}

interface InviteInfo {
  docId: string;
  code: string;
  status: string;
  role: 'member' | 'admin';
  expireAt?: Date;
  usedCount: number;
  maxMembers: number;
}

function formatDate(d?: string | Date) {
  if (!d) return '-';
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('ko-KR', {
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
}

function generateCode() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

export default function TeamPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [userInfo, setUserInfo]   = useState<UserInfo | null>(null);
  const [loading, setLoading]     = useState(true);
  const [teams, setTeams]         = useState<TeamItem[]>([]);
  const [members, setMembers]     = useState<TeamMember[]>([]);
  const [invitations, setInvitations] = useState<Record<string, InviteInfo>>({});
  const [selectedTeam, setSelectedTeam] = useState<TeamItem | null>(null);

  // 모달 상태
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newTeamName, setNewTeamName]         = useState('');
  const [createLoading, setCreateLoading]     = useState(false);
  const [createError, setCreateError]         = useState('');
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteTeam, setInviteTeam]           = useState<TeamItem | null>(null);
  const [inviteMaxMembers, setInviteMaxMembers] = useState(5);
  const [inviteRole, setInviteRole]           = useState<'member' | 'admin'>('member');
  const [inviteLoading, setInviteLoading]     = useState(false);
  const [selectedMember, setSelectedMember]   = useState<TeamMember | null>(null);

  // 팀 이름 변경 / 삭제 상태
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameTeam, setRenameTeam]           = useState<TeamItem | null>(null);
  const [renameValue, setRenameValue]         = useState('');
  const [renameLoading, setRenameLoading]     = useState(false);
  const [renameError, setRenameError]         = useState('');
  const [deleteLoading, setDeleteLoading]     = useState(false);

  // ── 모달 닫기 · 배경 스크롤 잠금 · 뒤로가기 · Esc ──
  const closeCreateModal = () => setShowCreateModal(false);
  const closeInviteModal = () => { setShowInviteModal(false); setInviteTeam(null); };
  const closeRenameModal = () => { setShowRenameModal(false); setRenameTeam(null); };
  const anyModal = showCreateModal || showInviteModal || showRenameModal || !!selectedMember;
  const closeAnyModal = () => {
    setShowCreateModal(false);
    setShowInviteModal(false);
    setShowRenameModal(false);
    setSelectedMember(null);
  };
  useBodyScrollLock(anyModal);
  useBackClose(anyModal, closeAnyModal);
  useEffect(() => {
    if (!anyModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 위에 확인/복사 시트(P1-1 공통)가 떠 있으면 그쪽 Esc 처리를 따른다
      if (document.querySelector('.lf-fb-ov')) return;
      closeAnyModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyModal]);

  // ── 인증 ──
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }

      const { data: userData, error: userError, accountType } = await fetchUserProfile(session.user.id, 'name, email, role, team, company_id, company_display_name, super_admin, max_members, subscription');

      if (userError || !userData) { router.push('/login'); return; }

      // 개인 계정은 팀·초대 화면이 없다 → 작업 홈으로
      if (accountType === 'personal') { router.replace('/work'); return; }

      const isSuperAdmin = userData.super_admin === true;
      const isAdmin      = userData.role === 'admin';
      if (!isSuperAdmin && !isAdmin) { router.push('/'); return; }

      // B3: 좌석 기준(max_members)은 본인 행이 아니라 회사 대표 관리자(created_at ASC) 기준으로 읽는다.
      //     추가 관리자로 승격/초대된 행은 max_members=1 로 남아 있어 본인 행을 읽으면 "최대 1명"이 된다.
      let repMaxMembers: number | null = null;
      try {
        const { data: subData } = await supabase.rpc('get_company_subscription', {
          p_company_id: userData.company_id,
        });
        const subRow: any = Array.isArray(subData) ? subData[0] : subData;
        if (subRow && typeof subRow.max_members === 'number' && subRow.max_members > 0) {
          repMaxMembers = subRow.max_members;
        }
      } catch { /* 폴백: 본인 행 값 */ }

      setUserInfo({
        uid:                session.user.id,
        name:               userData.name                || '',
        email:              userData.email               || '',
        role:               userData.role                || 'user',
        team:               userData.team                || '',
        companyId:          userData.company_id          || '',
        companyDisplayName: userData.company_display_name || '',
        superAdmin:         isSuperAdmin,
        maxMembers:         repMaxMembers ?? (userData.max_members || 1),
        subscription:       userData.subscription        || { plan: 'trial', status: 'active' },
      });
      setLoading(false);
    };

    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => { if (!session) router.push('/login'); }
    );
    return () => subscription.unsubscribe();
  }, [router]);

  // ── 팀 목록 로드 ──
  useEffect(() => {
    if (!userInfo) return;
    const loadTeams = async () => {
      const { data, error } = await supabase
        .from('teams')
        .select('id, name, company_id, created_at')
        .eq('company_id', userInfo.companyId)
        .order('created_at', { ascending: true });

      if (error) { console.error(error); return; }
      setTeams(
        (data || []).map((t: any) => ({
          id:        t.id,
          name:      t.name      || '',
          companyId: t.company_id || '',
          createdAt: t.created_at,
        }))
      );
    };
    loadTeams();
  }, [userInfo]);

  // ── 초대코드 로드 ──
  useEffect(() => {
    if (!userInfo) return;
    const loadInvitations = async () => {
      const { data, error } = await supabase
        .from('invitations')
        .select('*')
        .eq('company_id', userInfo.companyId);

      if (error) { console.error(error); return; }

      const map: Record<string, InviteInfo> = {};
      (data || []).forEach((d: any) => {
        const expireAt = d.expire_at ? new Date(d.expire_at) : undefined;
        const isExpired = d.status !== 'active' || (expireAt && expireAt < new Date());
        if (!isExpired) {
          map[d.team_name] = {
            docId:      d.id,
            code:       d.code,
            status:     d.status,
            role:       d.role === 'admin' ? 'admin' : 'member',
            expireAt,
            usedCount:  d.used_count  || 0,
            maxMembers: d.max_members || 0,
          };
        }
      });
      setInvitations(map);
    };
    loadInvitations();
  }, [userInfo]);

  // ── 멤버 로드 ──
  useEffect(() => {
    if (!userInfo) return;
    const loadMembers = async () => {
      const { data, error } = await supabase
        .from('users')
        .select('id, name, email, phone, role, team, created_at')
        .eq('company_id', userInfo.companyId);

      if (error) { console.error(error); return; }
      setMembers(
        (data || []).map((d: any) => ({
          uid:       d.id,
          name:      d.name  || '',
          email:     d.email || '',
          phone:     d.phone || '',
          role:      d.role  || 'member',
          team:      d.team  || '',
          createdAt: d.created_at,
        }))
      );
    };
    loadMembers();
  }, [userInfo]);

  // ── 팀 생성 ──
  const handleCreateTeam = async () => {
    if (!newTeamName.trim()) { setCreateError('팀 이름을 입력해주세요.'); return; }
    if (!userInfo) return;
    if (teams.find(t => t.name === newTeamName.trim())) {
      setCreateError('이미 존재하는 팀 이름이에요.');
      return;
    }
    setCreateLoading(true);
    setCreateError('');
    try {
      const { data: newTeam, error } = await supabase
        .from('teams')
        .insert({
          name:       newTeamName.trim(),
          company_id: userInfo.companyId,
          created_by: userInfo.uid,
          created_at: new Date().toISOString(),
        })
        .select('id, name, company_id, created_at')
        .single();

      if (error) throw error;

      setTeams(prev => [...prev, {
        id:        newTeam.id,
        name:      newTeam.name,
        companyId: newTeam.company_id,
        createdAt: newTeam.created_at,
      }]);
      setShowCreateModal(false);
      setNewTeamName('');
    } catch (e: any) {
      setCreateError('팀 생성 중 오류가 발생했어요: ' + e.message);
    } finally {
      setCreateLoading(false);
    }
  };

  // ── 팀 이름 변경 (연관 테이블 자동 동기화: users, sites, invitations) ──
  const handleRenameTeam = async () => {
    if (!renameTeam || !userInfo) return;
    const newName = renameValue.trim();
    if (!newName) { setRenameError('팀 이름을 입력해주세요.'); return; }
    if (newName === renameTeam.name) { setShowRenameModal(false); return; }
    if (teams.find(t => t.name === newName)) {
      setRenameError('이미 존재하는 팀 이름이에요.');
      return;
    }
    setRenameLoading(true);
    setRenameError('');
    try {
      const { error } = await supabase.rpc('rename_team', {
        p_company_id: userInfo.companyId,
        p_old_name: renameTeam.name,
        p_new_name: newName,
      });
      if (error) throw error;

      const oldName = renameTeam.name;
      setTeams(prev => prev.map(t => t.id === renameTeam.id ? { ...t, name: newName } : t));
      setMembers(prev => prev.map(m => m.team === oldName ? { ...m, team: newName } : m));
      setInvitations(prev => {
        const next = { ...prev };
        if (next[oldName]) {
          next[newName] = next[oldName];
          delete next[oldName];
        }
        return next;
      });
      if (selectedTeam?.id === renameTeam.id) {
        setSelectedTeam({ ...renameTeam, name: newName });
      }
      if (selectedMember?.team === oldName) {
        setSelectedMember({ ...selectedMember, team: newName });
      }

      setShowRenameModal(false);
      setRenameTeam(null);
      setRenameValue('');
    } catch (e: any) {
      setRenameError('이름 변경 중 오류: ' + e.message);
    } finally {
      setRenameLoading(false);
    }
  };

  // ── 팀 삭제 (소속 멤버·현장 미배정 처리 + 초대코드 만료 후 삭제) ──
  const handleDeleteTeam = async (team: TeamItem) => {
    if (!userInfo) return;
    const count = members.filter(m => m.team === team.name).length;
    const ok = await confirm({
      title: `"${team.name}" 팀을 삭제할까요?`,
      body: count > 0
        ? `소속된 멤버 ${count}명은 팀 미배정 상태로 전환되고, 배정된 현장도 함께 미배정 처리돼요.`
        : '소속된 멤버와 배정된 현장이 없어요.',
      details: [{ label: '팀', value: team.name }, { label: '팀원', value: `${count}명` }],
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;

    setDeleteLoading(true);
    try {
      const { error } = await supabase.rpc('delete_team', {
        p_company_id: userInfo.companyId,
        p_team_name: team.name,
      });
      if (error) throw error;

      setTeams(prev => prev.filter(t => t.id !== team.id));
      setMembers(prev => prev.map(m => m.team === team.name ? { ...m, team: '' } : m));
      setInvitations(prev => {
        const next = { ...prev };
        delete next[team.name];
        return next;
      });
      if (selectedTeam?.id === team.id) setSelectedTeam(null);
      if (selectedMember?.team === team.name) {
        setSelectedMember({ ...selectedMember, team: '' });
      }
    } catch (e: any) {
      toast.error('팀 삭제 중 오류: ' + e.message);
    } finally {
      setDeleteLoading(false);
    }
  };

  // ── 초대코드 발급 ──
  const handleIssueInvite = async () => {
    if (!inviteTeam || !userInfo) return;

    // B2: 남은 좌석(대표 관리자 max_members - 현재 인원)을 넘는 초대는 발급 차단
    const remainingSeats = Math.max(0, (userInfo.maxMembers || 0) - members.length);
    if (remainingSeats <= 0) {
      toast.error('남은 좌석이 없어 초대코드를 발급할 수 없어요. 구독의 최대 인원을 먼저 늘려주세요.');
      return;
    }
    if (inviteMaxMembers > remainingSeats) {
      toast.error(`남은 좌석(${remainingSeats}명)보다 많은 인원은 초대할 수 없어요.`);
      return;
    }

    setInviteLoading(true);
    try {
      const expireAt = new Date();
      expireAt.setDate(expireAt.getDate() + 7);
      const newCode = generateCode();

      // 기존 초대코드 조회 (오래된 행부터 = 갱신 대상 고정)
      const { data: existing, error: existError } = await supabase
        .from('invitations')
        .select('id')
        .eq('company_id', userInfo.companyId)
        .eq('team_name', inviteTeam.name)
        .order('created_at', { ascending: true });

      if (existError) throw existError;

      let docId = '';

      if (existing && existing.length > 0) {
        // 기존 문서 재활성화
        docId = existing[0].id;
        const { error: updError } = await supabase
          .from('invitations')
          .update({
            code:                 newCode,
            status:               'active',
            expire_at:            expireAt.toISOString(),
            max_members:          inviteMaxMembers,
            used_count:           0,
            role:                 inviteRole,
            owner_name:           userInfo.name,
            company_display_name: userInfo.companyDisplayName,
          })
          .eq('id', docId);
        if (updError) throw updError;
      } else {
        // 신규 생성
        const { data: newInv, error } = await supabase
          .from('invitations')
          .insert({
            code:                 newCode,
            company_id:           userInfo.companyId,
            company_display_name: userInfo.companyDisplayName,
            team_name:            inviteTeam.name,
            owner_name:           userInfo.name,
            status:               'active',
            max_members:          inviteMaxMembers,
            used_count:           0,
            role:                 inviteRole,
            created_at:           new Date().toISOString(),
            expire_at:            expireAt.toISOString(),
          })
          .select('id')
          .single();

        if (error) throw error;
        docId = newInv.id;
      }

      // 로컬 상태 업데이트
      setInvitations(prev => ({
        ...prev,
        [inviteTeam.name]: {
          docId,
          code:       newCode,
          status:     'active',
          role:       inviteRole,
          expireAt,
          usedCount:  0,
          maxMembers: inviteMaxMembers,
        },
      }));

      setShowInviteModal(false);
      setInviteTeam(null);
    } catch (e: any) {
      toast.error('초대코드 발급 중 오류: ' + e.message);
    } finally {
      setInviteLoading(false);
    }
  };

  // ── 초대코드 만료 ──
  const handleExpireInvite = async (inviteDocId: string) => {
    if (!(await confirm({
      title: '이 초대코드를 만료시킬까요?',
      body: '만료된 초대코드로는 더 이상 가입할 수 없어요.',
      confirmLabel: '만료',
      danger: true,
    }))) return;
    const { error } = await supabase
      .from('invitations')
      .update({ status: 'expired' })
      .eq('id', inviteDocId);

    if (error) { toast.error(error.message); return; }

    // 로컬 상태에서 해당 팀 초대코드 제거
    setInvitations(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(key => {
        if (next[key].docId === inviteDocId) delete next[key];
      });
      return next;
    });
  };

  // ── 코드 복사 ──
  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(`초대코드를 복사했어요: ${code}`);
    } catch {
      const v = await prompt({
        title: '아래 초대코드를 복사하세요',
        body: '자동 복사가 안 돼요. 입력칸의 코드를 길게 눌러 복사하세요.',
        label: '초대코드',
        defaultValue: code,
        readOnly: true,
        confirmLabel: '복사',
      });
      if (v !== null) {
        try { await navigator.clipboard.writeText(v); toast.success(`초대코드를 복사했어요: ${v}`); } catch { /* 직접 복사 안내 */ }
      }
    }
  };

  // ── 링크 복사 ──
  const copyInviteLink = async (code: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;

    try {
      await navigator.clipboard.writeText(link);
      toast.success('초대 링크가 복사됐어요. 카카오톡, 문자 등에 붙여넣기 하세요.');
    } catch {
      const v = await prompt({
        title: '아래 링크를 복사하세요',
        label: '초대 링크',
        defaultValue: link,
        readOnly: true,
        confirmLabel: '복사',
      });
      if (v !== null) {
        try { await navigator.clipboard.writeText(v); toast.success('초대 링크가 복사됐어요. 카카오톡, 문자 등에 붙여넣기 하세요.'); } catch { /* 직접 복사 안내 */ }
      }
    }
  };

  // ── 문자 공유 (시안: 문자 문구를 PromptSheet 로 보여 주고 복사) ──
  const shareViaSms = async (code: string, teamName: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;
    const text = `[LiftField] ${userInfo?.companyDisplayName || '회사'} · ${teamName} 팀 초대\n\n아래 링크로 접속해 팀에 합류하세요!\n${link}`;

    const v = await prompt({
      title: '문자로 보낼 초대 문구',
      label: '문자 내용',
      defaultValue: text,
      readOnly: true,
      confirmLabel: '복사',
      selectOnOpen: true,
    });
    if (v !== null) {
      try { await navigator.clipboard.writeText(v); toast.success('문자 문구를 복사했어요.'); } catch { /* 직접 복사 안내 */ }
    }
  };

  // ── 공유 (시안: 초대 링크를 PromptSheet 로 보여 주고 복사) ──
  const shareLink = async (code: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;

    const v = await prompt({
      title: '공유할 초대 링크',
      label: '초대 링크',
      defaultValue: link,
      readOnly: true,
      confirmLabel: '복사',
      selectOnOpen: true,
    });
    if (v !== null) {
      try { await navigator.clipboard.writeText(v); toast.success('초대 링크가 복사됐어요.'); } catch { /* 직접 복사 안내 */ }
    }
  };

  // ── 멤버 팀 변경 (본인 포함, '' 값으로 미배정 처리 가능) ──
  const handleChangeTeam = async (uid: string, newTeam: string) => {
    const target = members.find(m => m.uid === uid);
    const { error } = await supabase
      .from('users')
      .update({ team: newTeam })
      .eq('id', uid);

    if (error) { toast.error(error.message); return; }
    setMembers(prev => prev.map(m => m.uid === uid ? { ...m, team: newTeam } : m));
    setSelectedMember(prev => prev ? { ...prev, team: newTeam } : null);
    toast.success(`${target?.name || '멤버'} 님의 팀을 ${newTeam || '미배정'}(으)로 변경했어요.`);
  };

  if (loading) {
    return (
      <div className="lf-p12 lf-p12-page">
        <div className="lf-p12-loading">
          <span className="lf-p12-spin" aria-hidden="true" />
          <p>로딩 중...</p>
        </div>
      </div>
    );
  }

  const maxMembers        = userInfo?.maxMembers || 0;
  const teamMembers       = selectedTeam ? members.filter(m => m.team === selectedTeam.name) : [];
  const unassignedMembers = members.filter(m => !m.team);
  const activeInvCount    = Object.keys(invitations).length;
  const remainingMembers  = Math.max(0, maxMembers - members.length);
  // B2: 초대할 인원 선택지 = 남은 좌석 이하만 + 남은 좌석(최대) 자체를 선택지에 포함
  const seatOptions       = (() => {
    const base = [3, 5, 10, 15, 20, 30, 50, 100].filter(n => n < remainingMembers);
    if (remainingMembers > 0 && !base.includes(remainingMembers)) base.push(remainingMembers);
    return base.sort((a, b) => a - b);
  })();
  const origin            = typeof window !== 'undefined' ? window.location.origin : '';
  const logout = () => { supabase.auth.signOut().then(() => router.push('/login')); };
  const openCreateModal = () => { setNewTeamName(''); setCreateError(''); setShowCreateModal(true); };
  const openInviteModal = (team: TeamItem) => {
    const currentMax = invitations[team.name]?.maxMembers || 5;
    // 남은 좌석을 넘는 값은 열 때부터 남은 좌석으로 맞춘다
    setInviteMaxMembers(remainingMembers > 0 ? Math.max(1, Math.min(currentMax, remainingMembers)) : 1);
    setInviteRole(invitations[team.name]?.role === 'admin' ? 'admin' : 'member');
    setInviteTeam(team);
    setShowInviteModal(true);
  };
  const openRenameModal = (team: TeamItem) => {
    setRenameTeam(team);
    setRenameValue(team.name);
    setRenameError('');
    setShowRenameModal(true);
  };

  return (
    <>
    <div className="lf-p12 lf-p12-page">
      <AdminPageHeader
        maxWidth={1080}
        eyebrow={`팀 관리${userInfo?.companyDisplayName ? ` · ${userInfo.companyDisplayName}` : ''}`}
        title="팀 관리"
        backLabel="홈"
        backHref="/dashboard"
        right={
          <HeaderButton variant="danger" icon="logout" collapse aria-label="로그아웃" onClick={logout}>로그아웃</HeaderButton>
        }
      />

      <main className="lf-p12-main" style={{ maxWidth: 1080 }}>

        {/* ── 요약 4타일 ── */}
        <div className="lf-p12-tiles is-4">
          <div className="lf-p12-kpi">
            <span className="lf-p12-tile is-info"><AdminIcon name="users" size={18} /></span>
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">전체 멤버</div>
              <div className="lf-p12-kpi-v is-info">{members.length}<small>명</small></div>
              <div className="lf-p12-kpi-s">최대 {maxMembers}명</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <span className="lf-p12-tile is-ok"><AdminIcon name="grid" size={18} /></span>
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">팀 수</div>
              <div className="lf-p12-kpi-v is-ok">{teams.length}<small>개</small></div>
              <div className="lf-p12-kpi-s">등록된 팀</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <span className="lf-p12-tile is-warn"><AdminIcon name="link" size={18} /></span>
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">활성 초대코드</div>
              <div className="lf-p12-kpi-v is-warn">{activeInvCount}<small>개</small></div>
              <div className="lf-p12-kpi-s">7일 유효</div>
            </div>
          </div>
          <div className="lf-p12-kpi">
            <span className="lf-p12-tile is-pur"><AdminIcon name="userplus" size={18} /></span>
            <div className="lf-p12-kpi-b">
              <div className="lf-p12-kpi-l">잔여 인원</div>
              <div className="lf-p12-kpi-v is-pur">{remainingMembers}<small>명</small></div>
              <div className="lf-p12-kpi-s">초대 가능</div>
            </div>
          </div>
        </div>

        <div className="lf-p12-teamgrid">

          {/* ── 왼쪽: 팀 목록 ── */}
          <div className="lf-p12-card">
            <div className="lf-p12-card-h">
              <span className="lf-p12-tile is-sm"><AdminIcon name="users" size={15} /></span>
              <h3 style={{ flex: 1 }}>팀 목록</h3>
              <button type="button" className="lf-p12-b is-pri is-sm" onClick={openCreateModal}>
                <AdminIcon name="plus" size={15} />
                <span>새 팀</span>
              </button>
            </div>
            <div className="lf-p12-teamlist">
              {teams.length === 0 ? (
                <div className="lf-p12-empty">
                  <span className="lf-p12-tile is-lg"><AdminIcon name="users" size={20} /></span>
                  <b>아직 팀이 없어요.</b>
                  <button type="button" className="lf-p12-b is-tonal is-sm" onClick={openCreateModal}>
                    첫 번째 팀 만들기
                  </button>
                </div>
              ) : (
                teams.map(team => {
                  const count      = members.filter(m => m.team === team.name).length;
                  const isSelected = selectedTeam?.id === team.id;
                  const inv        = invitations[team.name];
                  return (
                    <button
                      key={team.id}
                      type="button"
                      className={`lf-p12-teamrow${isSelected ? ' is-on' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedTeam(isSelected ? null : team)}
                    >
                      <span
                        className="lf-p12-tile"
                        style={isSelected ? undefined : { background: 'var(--lf-surface-2)', color: 'var(--lf-text-soft)' }}
                      >
                        <AdminIcon name="users" size={17} />
                      </span>
                      <span className="lf-p12-teamrow-main">
                        <span className="lf-p12-teamrow-name" style={{ display: 'block' }}>{team.name}</span>
                        <span className="lf-p12-teamrow-sub"><AdminIcon name="user" size={12} /> {count}명</span>
                      </span>
                      <span className="lf-p12-teamrow-r">
                        {inv ? (
                          <span className="lf-p12-tag is-ok">코드 활성</span>
                        ) : (
                          <span className="lf-p12-tag is-neutral">코드 없음</span>
                        )}
                        <AdminIcon name="chev" size={16} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* ── 오른쪽: 팀 상세 ── */}
          <div>
            {!selectedTeam ? (
              <div className="lf-p12-card">
                <div className="lf-p12-empty" style={{ padding: '48px 16px' }}>
                  <span className="lf-p12-tile is-lg"><AdminIcon name="userplus" size={20} /></span>
                  <b>팀을 선택하면 상세 정보를 볼 수 있어요.</b>
                  <span>왼쪽(모바일은 위)에서 팀을 눌러 보세요.</span>
                </div>
              </div>
            ) : (
              <div className="lf-p12-sec" style={{ gap: 12 }}>

                {/* 팀 헤더 + 초대코드 */}
                <div className="lf-p12-card">
                  <div className="lf-p12-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ flex: '1 1 150px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <h2 className="lf-p12-team-h2">{selectedTeam.name}</h2>
                          <button type="button" className="lf-p12-b is-ghost is-sm" onClick={() => openRenameModal(selectedTeam)}>
                            <AdminIcon name="pencil" size={14} />
                            <span>이름변경</span>
                          </button>
                        </div>
                        <p className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600, marginTop: 2 }}>
                          생성일: {formatDate(selectedTeam.createdAt)}
                        </p>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="lf-p12-b is-dng is-sm"
                          onClick={() => handleDeleteTeam(selectedTeam)}
                          disabled={deleteLoading}
                        >
                          <AdminIcon name="trash" size={14} />
                          <span>삭제</span>
                        </button>
                        <button type="button" className="lf-p12-b is-pri is-sm" onClick={() => openInviteModal(selectedTeam)}>
                          <AdminIcon name="link" size={14} />
                          <span>초대코드 {invitations[selectedTeam.name] ? '갱신' : '발급'}</span>
                        </button>
                      </div>
                    </div>

                    {/* 초대코드 현황 */}
                    {(() => {
                      const inv = invitations[selectedTeam.name];
                      if (!inv) {
                        return (
                          <div className="lf-p12-banner is-info">
                            <span className="lf-p12-banner-b">발급된 초대코드가 없어요.</span>
                            <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => openInviteModal(selectedTeam)}>
                              초대코드 발급
                            </button>
                          </div>
                        );
                      }
                      const joinUrl = `${origin}/signup?code=${inv.code}`;
                      return (
                        <div className="lf-p12-invbox">
                          <div className="lf-p12-inv-top">
                            <div className="lf-p12-inv-main">
                              <div className="lf-p12-inv-label">활성 초대코드</div>
                              <div className="lf-p12-inv-code">{inv.code}</div>
                              <div className="lf-p12-inv-meta">
                                <AdminIcon name="users" size={13} /> {inv.usedCount}/{inv.maxMembers}명 · 역할: {inv.role === 'admin' ? '추가 관리자' : '팀원'} · 만료: {formatDate(inv.expireAt)}
                              </div>
                            </div>
                            <div className="lf-p12-inv-acts">
                              <button type="button" className="lf-p12-b is-pri is-sm" onClick={() => copyCode(inv.code)}>
                                <AdminIcon name="copy" size={14} />
                                <span>코드 복사</span>
                              </button>
                              <button
                                type="button"
                                className="lf-p12-b is-ghost is-sm"
                                style={{ color: 'var(--lf-danger-text)' }}
                                onClick={() => handleExpireInvite(inv.docId)}
                              >
                                만료시키기
                              </button>
                            </div>
                          </div>

                          {/* 공유 */}
                          <div className="lf-p12-inv-sep">
                            <div className="lf-p12-inv-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <AdminIcon name="share" size={13} /> 초대링크 공유하기
                            </div>
                            <div className="lf-p12-inv-share">
                              <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => copyInviteLink(inv.code)}>
                                <AdminIcon name="link" size={14} />
                                <span>링크 복사</span>
                              </button>
                              <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => shareViaSms(inv.code, selectedTeam.name)}>
                                <AdminIcon name="sms" size={14} />
                                <span>문자</span>
                              </button>
                              <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => shareLink(inv.code)}>
                                <AdminIcon name="share" size={14} />
                                <span>공유</span>
                              </button>
                            </div>
                            <div className="lf-p12-linkbox">
                              <code>{joinUrl}</code>
                              <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => copyInviteLink(inv.code)}>
                                복사
                              </button>
                            </div>
                            <p className="lf-p12-fhint">
                              초대 링크는 하나예요 — 신규 가입자는 바로 가입하고, 이미 계정이 있는 사람은 로그인 후 합류 확인 화면으로 이어집니다.
                            </p>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* 팀원 목록 */}
                <div className="lf-p12-card">
                  <div className="lf-p12-card-h">
                    <span className="lf-p12-tile is-sm"><AdminIcon name="user" size={15} /></span>
                    <h3 style={{ flex: 1 }}>팀원 <span style={{ color: 'var(--lf-tonal-text)' }}>{teamMembers.length}</span>명</h3>
                  </div>
                  <div className="lf-p12-card-b tight">
                    {teamMembers.length === 0 ? (
                      <div className="lf-p12-empty">
                        <span className="lf-p12-tile is-lg"><AdminIcon name="user" size={20} /></span>
                        <b>아직 팀원이 없어요.</b>
                        <span>초대코드로 팀원을 초대하세요!</span>
                      </div>
                    ) : (
                      teamMembers.map(m => (
                        <button key={m.uid} type="button" className="lf-p12-memrow" onClick={() => setSelectedMember(m)}>
                          <span className={`lf-p12-avatar${m.role === 'admin' ? ' is-pur' : ''}`}>{m.name.charAt(0)}</span>
                          <span className="lf-p12-memrow-main">
                            <span className="lf-p12-memrow-name">
                              {m.name}
                              {m.role === 'admin' && <span className="lf-p12-tag is-purple">관리자</span>}
                              {m.uid === userInfo?.uid && <span className="lf-p12-tag is-ok">나</span>}
                            </span>
                            <span className="lf-p12-memrow-mail">{m.email}</span>
                          </span>
                          <span className="lf-p12-memrow-chev"><AdminIcon name="chev" size={16} /></span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── 팀 미배정 멤버 ── */}
        {unassignedMembers.length > 0 && (
          <div className="lf-p12-banner is-warn">
            <span className="lf-p12-tile is-warn is-sm"><AdminIcon name="alert" size={16} /></span>
            <div className="lf-p12-banner-b">
              <b>팀 미배정 멤버 {unassignedMembers.length}명</b>
              <div className="lf-p12-chiprow" style={{ marginTop: 6 }}>
                {unassignedMembers.map(m => (
                  <button key={m.uid} type="button" className="lf-p12-b is-sec is-sm" onClick={() => setSelectedMember(m)}>
                    {m.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ── 팀 생성 모달 ── */}
      {showCreateModal && (
        <div className="lf-p12-mov" role="presentation" onClick={closeCreateModal}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="새 팀 만들기" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile"><AdminIcon name="users" size={18} /></span>
              <h2 className="lf-p12-mdl-t">새 팀 만들기</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeCreateModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="tfName">팀 이름 <span className="lf-p12-req">*</span></label>
                <input
                  id="tfName"
                  className="lf-p12-inp"
                  type="text"
                  value={newTeamName}
                  onChange={e => setNewTeamName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleCreateTeam()}
                  placeholder="예: 서울팀, 경기팀, 1팀"
                  autoFocus
                />
              </div>
              {createError && (
                <div className="lf-p12-banner is-dng"><span className="lf-p12-banner-b">{createError}</span></div>
              )}
              <p className="lf-p12-fhint">팀 생성 후 초대코드를 발급해서 팀원을 초대할 수 있어요.</p>
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeCreateModal}>취소</button>
              <button type="button" className="lf-p12-b is-pri" onClick={handleCreateTeam} disabled={createLoading}>
                <AdminIcon name="plus" size={16} />
                <span>{createLoading ? '생성 중...' : '팀 만들기'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 초대코드 발급 모달 ── */}
      {showInviteModal && inviteTeam && (
        <div className="lf-p12-mov" role="presentation" onClick={closeInviteModal}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="초대코드 발급" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-info"><AdminIcon name="link" size={18} /></span>
              <h2 className="lf-p12-mdl-t">초대코드 발급</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeInviteModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-who">
                <span className="lf-p12-tile"><AdminIcon name="users" size={17} /></span>
                <div className="lf-p12-who-txt">
                  <b>{inviteTeam.name}</b>
                  <span>초대할 팀</span>
                </div>
              </div>
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">역할</span>
                <div className="lf-p12-optgrid c2" role="group" aria-label="초대 역할 선택">
                  <button
                    type="button"
                    className="lf-p12-opt"
                    aria-pressed={inviteRole === 'member'}
                    onClick={() => setInviteRole('member')}
                  >
                    팀원
                  </button>
                  <button
                    type="button"
                    className="lf-p12-opt"
                    aria-pressed={inviteRole === 'admin'}
                    onClick={() => setInviteRole('admin')}
                  >
                    추가 관리자
                  </button>
                </div>
                <p className="lf-p12-fhint">
                  {inviteRole === 'admin'
                    ? '추가 관리자는 팀·직원 관리와 초대코드 발급을 함께 할 수 있어요. 회사 구독·좌석 기준은 대표 관리자 그대로예요.'
                    : '팀원은 배정된 팀의 현장·점검·고장 업무를 해요.'}
                </p>
              </div>
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">초대할 인원</span>
                <div className="lf-p12-optgrid c4">
                  {seatOptions.map(n => (
                    <button
                      key={n}
                      type="button"
                      className="lf-p12-opt"
                      aria-pressed={inviteMaxMembers === n}
                      onClick={() => setInviteMaxMembers(n)}
                    >
                      {n}명
                    </button>
                  ))}
                </div>
                <p className="lf-p12-fhint">
                  남은 좌석 <b>{remainingMembers}명</b>까지 초대할 수 있어요. (현재 {members.length}명 / 최대 {maxMembers}명)
                </p>
              </div>
              {remainingMembers === 0 && (
                <div className="lf-p12-banner is-dng" role="alert">
                  <span className="lf-p12-banner-b">남은 좌석이 없어 새 초대코드를 발급할 수 없어요. 구독의 최대 인원을 먼저 늘려주세요.</span>
                </div>
              )}
              <div className="lf-p12-banner is-warn">
                <span className="lf-p12-banner-b">초대코드는 <b>7일간</b> 유효해요. 기존 코드가 있으면 갱신돼요.</span>
              </div>
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeInviteModal}>취소</button>
              <button type="button" className="lf-p12-b is-pri" onClick={handleIssueInvite} disabled={inviteLoading || remainingMembers === 0}>
                <AdminIcon name="link" size={16} />
                <span>{inviteLoading ? '발급 중...' : '발급하기'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 팀 이름 변경 모달 ── */}
      {showRenameModal && renameTeam && (
        <div className="lf-p12-mov" role="presentation" onClick={closeRenameModal}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="팀 이름 변경" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile"><AdminIcon name="pencil" size={18} /></span>
              <h2 className="lf-p12-mdl-t">팀 이름 변경</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeRenameModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="trName">새 팀 이름 <span className="lf-p12-req">*</span></label>
                <input
                  id="trName"
                  className="lf-p12-inp"
                  type="text"
                  value={renameValue}
                  onChange={e => setRenameValue(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleRenameTeam()}
                  autoFocus
                />
              </div>
              {renameError && (
                <div className="lf-p12-banner is-dng"><span className="lf-p12-banner-b">{renameError}</span></div>
              )}
              <p className="lf-p12-fhint">이름을 바꾸면 소속 멤버, 배정된 현장, 초대코드까지 전부 새 이름으로 자동 반영돼요.</p>
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={closeRenameModal}>취소</button>
              <button type="button" className="lf-p12-b is-pri" onClick={handleRenameTeam} disabled={renameLoading}>
                <AdminIcon name="check" size={16} />
                <span>{renameLoading ? '변경 중...' : '변경하기'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 멤버 정보 모달 ── */}
      {selectedMember && (
        <div className="lf-p12-mov" role="presentation" onClick={() => setSelectedMember(null)}>
          <div className="lf-p12-mdl is-sm" role="dialog" aria-modal="true" aria-label="멤버 정보" onClick={e => e.stopPropagation()}>
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-pur"><AdminIcon name="user" size={18} /></span>
              <h2 className="lf-p12-mdl-t">멤버 정보</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={() => setSelectedMember(null)}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className={`lf-p12-avatar is-lg${selectedMember.role === 'admin' ? ' is-pur' : ''}`}>
                  {selectedMember.role === 'admin' ? <AdminIcon name="crown" size={22} /> : selectedMember.name.charAt(0)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--lf-text)' }}>{selectedMember.name}</div>
                  <div className="lf-p12-small lf-p12-muted" style={{ wordBreak: 'break-all' }}>{selectedMember.email}</div>
                </div>
              </div>
              <dl className="lf-p12-kvrows" style={{ margin: 0 }}>
                <div className="lf-p12-kvrow"><dt>휴대폰</dt><dd>{selectedMember.phone || '-'}</dd></div>
                <div className="lf-p12-kvrow"><dt>가입일</dt><dd>{formatDate(selectedMember.createdAt)}</dd></div>
                <div className="lf-p12-kvrow"><dt>현재 팀</dt><dd>{selectedMember.team || '미배정'}</dd></div>
              </dl>
              {teams.length > 0 && (
                <div className="lf-p12-fld">
                  <span className="lf-p12-flabel">팀 변경</span>
                  <div className="lf-p12-optgrid c3">
                    <button
                      type="button"
                      className="lf-p12-opt"
                      aria-pressed={!selectedMember.team}
                      onClick={() => handleChangeTeam(selectedMember.uid, '')}
                    >
                      미배정
                    </button>
                    {teams.map(t => (
                      <button
                        key={t.id}
                        type="button"
                        className="lf-p12-opt"
                        aria-pressed={selectedMember.team === t.name}
                        onClick={() => handleChangeTeam(selectedMember.uid, t.name)}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {selectedMember.uid === userInfo?.uid && (
                <p className="lf-p12-fhint">본인 계정의 팀을 변경하고 있어요.</p>
              )}
            </div>
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={() => setSelectedMember(null)}>닫기</button>
            </div>
          </div>
        </div>
      )}
    </div>

    {/* 기존 앱 레이아웃(TabBar) — .lf-p12 스코프 밖에 둬 토큰·검수 범위 간섭 0 */}
    <TabBar active="team" />
    </>
  );
}
