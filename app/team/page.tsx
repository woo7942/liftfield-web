'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { fetchUserProfile } from '@/lib/account';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useToast, useConfirm, usePrompt } from '@/components/ui/UiFeedbackProvider';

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
  const [inviteLoading, setInviteLoading]     = useState(false);
  const [selectedMember, setSelectedMember]   = useState<TeamMember | null>(null);

  // 팀 이름 변경 / 삭제 상태
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameTeam, setRenameTeam]           = useState<TeamItem | null>(null);
  const [renameValue, setRenameValue]         = useState('');
  const [renameLoading, setRenameLoading]     = useState(false);
  const [renameError, setRenameError]         = useState('');
  const [deleteLoading, setDeleteLoading]     = useState(false);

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

      setUserInfo({
        uid:                session.user.id,
        name:               userData.name                || '',
        email:              userData.email               || '',
        role:               userData.role                || 'user',
        team:               userData.team                || '',
        companyId:          userData.company_id          || '',
        companyDisplayName: userData.company_display_name || '',
        superAdmin:         isSuperAdmin,
        maxMembers:         userData.max_members         || 1,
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
    setInviteLoading(true);
    try {
      const expireAt = new Date();
      expireAt.setDate(expireAt.getDate() + 7);
      const newCode = generateCode();

      // 기존 초대코드 조회
      const { data: existing } = await supabase
        .from('invitations')
        .select('id')
        .eq('company_id', userInfo.companyId)
        .eq('team_name', inviteTeam.name);

      let docId = '';

      if (existing && existing.length > 0) {
        // 기존 문서 재활성화
        docId = existing[0].id;
        await supabase
          .from('invitations')
          .update({
            code:                 newCode,
            status:               'active',
            expire_at:            expireAt.toISOString(),
            max_members:          inviteMaxMembers,
            used_count:           0,
            owner_name:           userInfo.name,
            company_display_name: userInfo.companyDisplayName,
          })
          .eq('id', docId);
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
      toast.success('코드가 복사됐어요! 📋');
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
        try { await navigator.clipboard.writeText(v); toast.success('코드가 복사됐어요! 📋'); } catch { /* 직접 복사 안내 */ }
      }
    }
  };

  // ── 링크 복사 ──
  const copyInviteLink = async (code: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;

    try {
      await navigator.clipboard.writeText(link);
      toast.success('초대 링크가 복사됐어요! 🔗\n카카오톡, 문자 등에 붙여넣기 하세요.');
    } catch {
      const v = await prompt({
        title: '아래 링크를 복사하세요',
        label: '초대 링크',
        defaultValue: link,
        readOnly: true,
        confirmLabel: '복사',
      });
      if (v !== null) {
        try { await navigator.clipboard.writeText(v); toast.success('초대 링크가 복사됐어요! 🔗\n카카오톡, 문자 등에 붙여넣기 하세요.'); } catch { /* 직접 복사 안내 */ }
      }
    }
  };

  // ── 문자 공유 ──
  const shareViaSms = (code: string, teamName: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;

    const text = `[LiftField] ${userInfo?.companyDisplayName || '회사'} · ${teamName} 팀 초대\n\n아래 링크로 접속해 팀에 합류하세요!\n${link}`;
    window.open(`sms:?body=${encodeURIComponent(text)}`);
  };

  // ── 공유 API ──
  const shareLink = async (code: string) => {
    const link = `${window.location.origin}/signup?code=${code}`;

    if (navigator.share) {
      try { await navigator.share({ title: 'LiftField 팀 초대', url: link }); return; }
      catch { return; }
    }
    try {
      await navigator.clipboard.writeText(link);
      toast.success('링크 복사 완료!\n카카오톡에 붙여넣기 하세요.');
    } catch {
      const v = await prompt({
        title: '아래 링크를 복사하세요',
        label: '초대 링크',
        defaultValue: link,
        readOnly: true,
        confirmLabel: '복사',
      });
      if (v !== null) {
        try { await navigator.clipboard.writeText(v); toast.success('링크 복사 완료!\n카카오톡에 붙여넣기 하세요.'); } catch { /* 직접 복사 안내 */ }
      }
    }
  };

  // ── 멤버 팀 변경 (본인 포함, '' 값으로 미배정 처리 가능) ──
  const handleChangeTeam = async (uid: string, newTeam: string) => {
    const { error } = await supabase
      .from('users')
      .update({ team: newTeam })
      .eq('id', uid);

    if (error) { toast.error(error.message); return; }
    setMembers(prev => prev.map(m => m.uid === uid ? { ...m, team: newTeam } : m));
    setSelectedMember(prev => prev ? { ...prev, team: newTeam } : null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const teamMembers       = selectedTeam ? members.filter(m => m.team === selectedTeam.name) : [];
  const unassignedMembers = members.filter(m => !m.team);

  return (
    <div className="min-h-screen bg-gray-50">

      {/* 헤더 */}
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push('/')} className="text-gray-400 hover:text-gray-600 text-sm">
              ← 홈
            </button>
            <span className="text-gray-300">|</span>
            <h1 className="text-lg font-bold text-gray-800 flex items-center gap-2"><PageTitleLogo size={26} />팀 관리</h1>
            {userInfo?.companyDisplayName && (
              <span className="bg-purple-100 text-purple-700 text-xs px-2 py-1 rounded-full font-semibold">
                🏢 {userInfo.companyDisplayName}
              </span>
            )}
          </div>
                    <div className="flex items-center gap-3">
            <div className="flex flex-col items-end">
              <span className="text-sm font-medium text-gray-700">{userInfo?.name} 님</span>
              <span className="text-xs text-purple-500 font-semibold">🏢 Company</span>
            </div>
            <button
              onClick={() => supabase.auth.signOut().then(() => router.push('/login'))}
              className="text-xs text-gray-400 hover:text-gray-600"
            >
              로그아웃
            </button>
          </div>

        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-6">

        {/* 요약 카드 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
          {[
            { label: '전체 멤버',    value: `${members.length}명`,                         sub: `최대 ${userInfo?.maxMembers || 0}명`, color: 'blue'   },
            { label: '팀 수',        value: `${teams.length}개`,                           sub: '등록된 팀',                           color: 'green'  },
            { label: '활성 초대코드', value: `${Object.keys(invitations).length}개`,       sub: '7일 유효',                            color: 'yellow' },
            { label: '잔여 인원',    value: `${(userInfo?.maxMembers || 0) - members.length}명`, sub: '초대 가능',                      color: 'purple' },
          ].map(card => (
            <div key={card.label} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <p className="text-xs text-gray-500 mb-1">{card.label}</p>
              <p className={`text-2xl font-bold ${
                card.color === 'blue'   ? 'text-blue-600'   :
                card.color === 'green'  ? 'text-green-600'  :
                card.color === 'yellow' ? 'text-yellow-600' : 'text-purple-600'
              }`}>{card.value}</p>
              <p className="text-xs text-gray-400 mt-1">{card.sub}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

          {/* 왼쪽: 팀 목록 */}
          <div className="md:col-span-1">
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="p-4 border-b border-gray-100 flex items-center justify-between">
                <h2 className="font-bold text-gray-800">팀 목록</h2>
                <button
                  onClick={() => { setShowCreateModal(true); setCreateError(''); setNewTeamName(''); }}
                  className="bg-blue-600 text-white text-xs px-3 py-1.5 rounded-xl font-semibold hover:bg-blue-700 transition"
                >
                  + 새 팀
                </button>
              </div>

              {teams.length === 0 ? (
                <div className="p-8 text-center text-gray-400">
                  <p className="text-3xl mb-2">👥</p>
                  <p className="text-sm mb-3">아직 팀이 없어요.</p>
                  <button onClick={() => setShowCreateModal(true)} className="text-blue-500 text-sm hover:underline">
                    첫 번째 팀 만들기 →
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-gray-50">
                  {teams.map(team => {
                    const count      = members.filter(m => m.team === team.name).length;
                    const isSelected = selectedTeam?.id === team.id;
                    const inv        = invitations[team.name];
                    return (
                      <button
                        key={team.id}
                        onClick={() => setSelectedTeam(isSelected ? null : team)}
                        className={`w-full text-left p-4 transition-all ${isSelected ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="font-semibold text-gray-800 text-sm">{team.name}</p>
                            <p className="text-xs text-gray-400 mt-0.5">👤 {count}명</p>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            {inv ? (
                              <span className="bg-green-100 text-green-700 text-xs px-2 py-0.5 rounded-full font-semibold">
                                코드 활성
                              </span>
                            ) : (
                              <span className="bg-gray-100 text-gray-400 text-xs px-2 py-0.5 rounded-full">
                                코드 없음
                              </span>
                            )}
                            <span className={`text-xs ${isSelected ? 'text-blue-500' : 'text-gray-300'}`}>
                              {isSelected ? '▼' : '›'}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 오른쪽: 팀 상세 */}
          <div className="md:col-span-2">
            {!selectedTeam ? (
              <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-12 text-center text-gray-400">
                <p className="text-4xl mb-3">👈</p>
                <p className="text-sm">왼쪽에서 팀을 선택하면<br />상세 정보를 볼 수 있어요.</p>
              </div>
            ) : (
              <div className="space-y-4">

                {/* 팀 헤더 + 초대코드 */}
                <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-xl font-black text-gray-800">{selectedTeam.name}</h2>
                        <button
                          onClick={() => {
                            setRenameTeam(selectedTeam);
                            setRenameValue(selectedTeam.name);
                            setRenameError('');
                            setShowRenameModal(true);
                          }}
                          className="text-xs text-gray-400 hover:text-blue-600 transition"
                        >
                          ✏️ 이름변경
                        </button>
                      </div>
                      <p className="text-xs text-gray-400 mt-0.5">생성일: {formatDate(selectedTeam.createdAt)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleDeleteTeam(selectedTeam)}
                        disabled={deleteLoading}
                        className="text-xs text-red-400 hover:text-red-600 border border-red-200 hover:border-red-300 px-3 py-2 rounded-xl transition disabled:opacity-50"
                      >
                        🗑 삭제
                      </button>
                      <button
                        onClick={() => {
                          const currentMax = invitations[selectedTeam.name]?.maxMembers || 5;
                          setInviteMaxMembers(currentMax);
                          setInviteTeam(selectedTeam);
                          setShowInviteModal(true);
                        }}
                        className="bg-blue-600 text-white px-4 py-2 rounded-xl text-sm font-semibold hover:bg-blue-700 transition"
                      >
                        🔗 초대코드 {invitations[selectedTeam.name] ? '갱신' : '발급'}
                      </button>
                    </div>
                  </div>

                  {/* 초대코드 현황 */}
                  {(() => {
                    const inv = invitations[selectedTeam.name];
                    if (inv) {
                      return (
                        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="text-xs text-blue-500 font-semibold mb-1">활성 초대코드</p>
                              <p className="text-2xl font-mono font-black text-blue-700 tracking-widest">
                                {inv.code}
                              </p>
                              <p className="text-xs text-blue-400 mt-1">
                                👥 {inv.usedCount}/{inv.maxMembers}명 · 만료: {formatDate(inv.expireAt)}
                              </p>
                            </div>
                            <div className="flex flex-col gap-2">
                              <button
                                onClick={() => copyCode(inv.code)}
                                className="bg-blue-600 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-blue-700 transition"
                              >
                                📋 코드 복사
                              </button>
                              <button
                                onClick={() => handleExpireInvite(inv.docId)}
                                className="text-xs text-red-400 hover:text-red-600 transition text-center"
                              >
                                만료시키기
                              </button>
                            </div>
                          </div>

                          {/* 공유 버튼 */}
                          <div className="mt-3 pt-3 border-t border-blue-200">
                            <p className="text-xs text-blue-400 mb-2">📤 초대링크 공유하기</p>
                            <div className="flex gap-2">
                              <button
                                onClick={() => copyInviteLink(inv.code)}
                                className="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-white hover:bg-blue-100 border border-blue-200 text-blue-700 text-xs font-semibold rounded-xl transition-colors"
                              >
                                🔗 링크 복사
                              </button>
                              <button
                                onClick={() => shareViaSms(inv.code, selectedTeam.name)}
                                className="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-green-50 hover:bg-green-100 border border-green-200 text-green-700 text-xs font-semibold rounded-xl transition-colors"
                              >
                                💬 문자
                              </button>
                              <button
                                onClick={() => shareLink(inv.code)}
                                className="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-yellow-50 hover:bg-yellow-100 border border-yellow-200 text-yellow-700 text-xs font-semibold rounded-xl transition-colors"
                              >
                                📤 공유
                              </button>
                            </div>

                            {/* 링크 미리보기 */}
                            <div className="mt-2 bg-white border border-blue-100 rounded-xl px-3 py-2 flex items-center gap-2">
                              <p className="text-xs text-gray-400 flex-1 truncate">
                                {typeof window !== 'undefined'
                                  ? `${window.location.origin}/join?code=${inv.code}`
                                  : `/join?code=${inv.code}`}
                              </p>
                              <button
                                onClick={() => copyInviteLink(inv.code)}
                                className="text-xs text-blue-500 hover:text-blue-700 font-semibold shrink-0"
                              >
                                복사
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-center">
                        <p className="text-sm text-gray-400 mb-2">발급된 초대코드가 없어요.</p>
                        <button
                          onClick={() => { setInviteTeam(selectedTeam); setShowInviteModal(true); }}
                          className="text-blue-500 text-sm hover:underline"
                        >
                          초대코드 발급하기 →
                        </button>
                      </div>
                    );
                  })()}
                </div>

                {/* 멤버 목록 */}
                <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                  <div className="p-4 border-b border-gray-100">
                    <h3 className="font-bold text-gray-800">
                      팀원 <span className="text-blue-600">{teamMembers.length}</span>명
                    </h3>
                  </div>
                  {teamMembers.length === 0 ? (
                    <div className="p-8 text-center text-gray-400">
                      <p className="text-3xl mb-2">👤</p>
                      <p className="text-sm">아직 팀원이 없어요.<br />초대코드로 팀원을 초대하세요!</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-gray-50">
                      {teamMembers.map(m => (
                        <div
                          key={m.uid}
                          onClick={() => setSelectedMember(m)}
                          className="flex items-center justify-between p-4 hover:bg-gray-50 cursor-pointer transition"
                        >
                          <div className="flex items-center gap-3">
                            <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold ${
                              m.role === 'admin' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'
                            }`}>
                              {m.name.charAt(0)}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-gray-800">{m.name}</span>
                                {m.role === 'admin' && (
                                  <span className="bg-purple-100 text-purple-600 text-xs px-1.5 py-0.5 rounded-full">관리자</span>
                                )}
                                {m.uid === userInfo?.uid && (
                                  <span className="bg-green-100 text-green-600 text-xs px-1.5 py-0.5 rounded-full">나</span>
                                )}
                              </div>
                              <p className="text-xs text-gray-400">{m.email}</p>
                            </div>
                          </div>
                          <span className="text-gray-300">›</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

              </div>
            )}
          </div>
        </div>

        {/* 팀 미배정 멤버 */}
        {unassignedMembers.length > 0 && (
          <div className="mt-6 bg-orange-50 border border-orange-200 rounded-2xl p-4">
            <p className="text-sm font-semibold text-orange-700 mb-2">
              ⚠️ 팀 미배정 멤버 {unassignedMembers.length}명
            </p>
            <div className="flex flex-wrap gap-2">
              {unassignedMembers.map(m => (
                <button
                  key={m.uid}
                  onClick={() => setSelectedMember(m)}
                  className="bg-white border border-orange-200 text-orange-700 text-xs px-3 py-1 rounded-full hover:bg-orange-100 transition"
                >
                  {m.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* 팀 생성 모달 */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-800">👥 새 팀 만들기</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">팀 이름 *</label>
              <input
                type="text"
                value={newTeamName}
                onChange={e => setNewTeamName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreateTeam()}
                placeholder="예: 서울팀, 경기팀, 1팀"
                className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
                autoFocus
              />
              {createError && <p className="text-red-500 text-xs mt-1">{createError}</p>}
            </div>
            <p className="text-xs text-gray-400">팀 생성 후 초대코드를 발급해서 팀원을 초대할 수 있어요.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCreateModal(false)}
                className="flex-1 border border-gray-300 text-gray-600 py-3 rounded-xl font-semibold hover:bg-gray-50 transition"
              >
                취소
              </button>
              <button
                onClick={handleCreateTeam}
                disabled={createLoading}
                className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition disabled:opacity-50"
              >
                {createLoading ? '생성 중...' : '팀 만들기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 초대코드 발급 모달 */}
      {showInviteModal && inviteTeam && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-800">🔗 초대코드 발급</h3>
              <button onClick={() => setShowInviteModal(false)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div className="bg-blue-50 rounded-xl p-3 text-sm font-semibold text-blue-700">
              📌 {inviteTeam.name}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">초대할 인원</label>
              <div className="grid grid-cols-4 gap-2">
                {[3, 5, 10, 15, 20, 30, 50].map(n => (
                  <button
                    key={n}
                    onClick={() => setInviteMaxMembers(n)}
                    className={`py-2 rounded-xl text-sm font-semibold border-2 transition-all ${
                      inviteMaxMembers === n
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-gray-200 text-gray-600 hover:border-blue-300'
                    }`}
                  >
                    {n}명
                  </button>
                ))}
              </div>
            </div>
            <div className="bg-yellow-50 rounded-xl p-3 text-xs text-yellow-700">
              ⚠️ 초대코드는 <strong>7일간</strong> 유효해요. 기존 코드가 있으면 갱신돼요.
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => setShowInviteModal(false)}
                className="flex-1 border border-gray-300 text-gray-600 py-3 rounded-xl font-semibold hover:bg-gray-50 transition"
              >
                취소
              </button>
              <button
                onClick={handleIssueInvite}
                disabled={inviteLoading}
                className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition disabled:opacity-50"
              >
                {inviteLoading ? '발급 중...' : '발급하기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 팀 이름 변경 모달 */}
      {showRenameModal && renameTeam && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-800">✏️ 팀 이름 변경</h3>
              <button onClick={() => setShowRenameModal(false)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">새 팀 이름 *</label>
              <input
                type="text"
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleRenameTeam()}
                className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
                autoFocus
              />
              {renameError && <p className="text-red-500 text-xs mt-1">{renameError}</p>}
            </div>
            <p className="text-xs text-gray-400">
              이름을 바꾸면 소속 멤버, 배정된 현장, 초대코드까지 전부 새 이름으로 자동 반영돼요.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowRenameModal(false)}
                className="flex-1 border border-gray-300 text-gray-600 py-3 rounded-xl font-semibold hover:bg-gray-50 transition"
              >
                취소
              </button>
              <button
                onClick={handleRenameTeam}
                disabled={renameLoading}
                className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition disabled:opacity-50"
              >
                {renameLoading ? '변경 중...' : '변경하기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 멤버 상세 모달 */}
      {selectedMember && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-800">👤 멤버 정보</h3>
              <button onClick={() => setSelectedMember(null)} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>
            <div className="flex items-center gap-4">
              <div className={`w-14 h-14 rounded-full flex items-center justify-center text-xl font-bold ${
                selectedMember.role === 'admin' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'
              }`}>
                {selectedMember.name.charAt(0)}
              </div>
              <div>
                <p className="font-bold text-gray-800 text-lg">{selectedMember.name}</p>
                <p className="text-sm text-gray-500">{selectedMember.email}</p>
              </div>
            </div>
            <div className="space-y-2 text-sm">
              {[
                { label: '휴대폰', value: selectedMember.phone || '-'                     },
                { label: '가입일', value: formatDate(selectedMember.createdAt)             },
                { label: '현재 팀', value: selectedMember.team || '미배정'                },
              ].map(item => (
                <div key={item.label} className="flex justify-between py-2 border-b border-gray-100">
                  <span className="text-gray-500">{item.label}</span>
                  <span className="font-medium text-gray-800">{item.value}</span>
                </div>
              ))}
            </div>
            {teams.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">팀 변경</label>
                <div className="flex gap-2 flex-wrap">
                  <button
                    onClick={() => handleChangeTeam(selectedMember.uid, '')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border-2 transition-all ${
                      !selectedMember.team
                        ? 'border-orange-400 bg-orange-500 text-white'
                        : 'border-gray-200 text-gray-600 hover:border-orange-300'
                    }`}
                  >
                    미배정
                  </button>
                  {teams.map(t => (
                    <button
                      key={t.id}
                      onClick={() => handleChangeTeam(selectedMember.uid, t.name)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border-2 transition-all ${
                        selectedMember.team === t.name
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : 'border-gray-200 text-gray-600 hover:border-blue-300'
                      }`}
                    >
                      {t.name}
                    </button>
                  ))}
                </div>
                {selectedMember.uid === userInfo?.uid && (
                  <p className="text-xs text-gray-400 mt-2">⚠️ 본인 계정의 팀을 변경하고 있어요.</p>
                )}
              </div>
            )}
            <button
              onClick={() => setSelectedMember(null)}
              className="w-full bg-gray-100 text-gray-700 py-2.5 rounded-xl font-semibold hover:bg-gray-200 transition"
            >
              닫기
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
