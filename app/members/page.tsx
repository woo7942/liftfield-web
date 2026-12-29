'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { accountTypeOf } from '@/lib/account';
import { useConfirm } from '@/components/ui/UiFeedbackProvider';

interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
  team: string;
  phone?: string;
  annual_leave?: number;
}

export default function MembersPage() {
  const router = useRouter();
  const confirm = useConfirm();
  const [userInfo, setUserInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<Member[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [editRole, setEditRole] = useState('');
  const [editTeam, setEditTeam] = useState('');
  const [editAnnualLeave, setEditAnnualLeave] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const canEdit = userInfo?.role === 'admin' || userInfo?.super_admin === true;

  // ─── 인증 ───
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session) { router.push('/login'); return; }

      const { data: userData, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', session.user.id)
        .single();

      if (error || !userData) { router.push('/login'); return; }
      if (!userData.company_id) { router.push('/'); return; }
      // 개인 계정은 팀원 관리 화면이 없다 → 작업 홈으로
      if (accountTypeOf(userData) === 'personal') { router.replace('/work'); return; }

      setUserInfo({ uid: session.user.id, ...userData });
      await loadData(userData.company_id);
    });
    return () => subscription.unsubscribe();
  }, []);

  const loadData = async (companyId: string) => {
    try {
      // 직원 목록
      const { data: memberData } = await supabase
        .from('users')
        .select('*')
        .eq('company_id', companyId)
        .or('super_admin.is.null,super_admin.eq.false'); // 개발자(스텔스 방문) 숨김

      const list: Member[] = (memberData || []).map(d => ({
        id: d.id,
        name: d.name || '',
        email: d.email || '',
        role: d.role || 'member',
        team: d.team || '',
        phone: d.phone || '',
        annual_leave: d.annual_leave ?? 15,
      }));
      setMembers(list);

      // 팀 목록 (teams 테이블 또는 users에서 추출)
      const { data: teamData } = await supabase
        .from('teams')
        .select('name')
        .eq('company_id', companyId);

      if (teamData && teamData.length > 0) {
        setTeams(teamData.map(t => t.name).filter(Boolean));
      } else {
        // teams 테이블이 없으면 members의 team 값에서 추출
        const teamSet = new Set(list.map(m => m.team).filter(Boolean));
        setTeams(Array.from(teamSet));
      }


    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // ─── 직원 수정 ───
  async function handleSaveMember() {
    if (!selectedMember) return;
    setSaving(true);
    setSaveError('');
    try {
      const { error } = await supabase
        .from('users')
        .update({ role: editRole, team: editTeam, annual_leave: editAnnualLeave })
        .eq('id', selectedMember.id);

      if (error) throw error;

      setMembers(prev => prev.map(m =>
        m.id === selectedMember.id
          ? { ...m, role: editRole, team: editTeam, annual_leave: editAnnualLeave }
          : m
      ));
      setShowMemberModal(false);
    } catch (e: any) {
      // 저장 실패를 조용히 삼키지 않고 실제 오류를 사용자에게 보여 준다.
      console.error('직원 정보 저장 실패:', e);
      const msg = String(e?.message || e || '알 수 없는 오류');
      const code = String(e?.code || '');
      const missingAnnualColumn =
        code === '42703' ||
        (/annual_leave/i.test(msg) && /(does not exist|존재하지|없는 컬럼|column)/i.test(msg));
      setSaveError(
        missingAnnualColumn
          ? `연차 일수 저장에 실패했어요.\nusers 테이블에 annual_leave 컬럼이 아직 없습니다.\n관리자가 Supabase SQL Editor에서 supabase/migration_annual_leave.sql 을 실행한 뒤 다시 저장해 주세요.\n(상세 오류: ${msg})`
          : `저장에 실패했어요: ${msg}`
      );
    } finally {
      setSaving(false);
    }
  }

  // ─── 직원 삭제 ───
  async function handleDeleteMember(memberId: string) {
    if (!(await confirm({
      title: '직원을 삭제할까요?',
      body: '삭제한 직원은 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    try {
      const { error } = await supabase.from('users').delete().eq('id', memberId);
      if (error) throw error;
      setMembers(prev => prev.filter(m => m.id !== memberId));
      setShowMemberModal(false);
    } catch (e) {
      console.error(e);
    }
  }


  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <p className="text-gray-500">로딩 중...</p>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50 pb-32">
      <header className="bg-white border-b px-4 py-3 flex items-center justify-between sticky top-0 z-10">
        <div className="flex items-center gap-2">
          <button onClick={() => router.push('/dashboard')} className="text-gray-500 hover:text-gray-700 text-lg">←</button>
          <h1 className="font-bold text-lg flex items-center gap-2"><PageTitleLogo size={26} />직원 관리</h1>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 py-4">
        <div className="flex items-center justify-between mb-4">
          <p className="text-sm text-gray-500">전체 <b className="text-gray-800">{members.length}</b>명</p>
          <button onClick={() => router.push('/leave')}
            className="text-sm bg-white border px-3 py-1.5 rounded-xl text-gray-600 hover:bg-gray-50">
            📅 연차/휴가 관리 →
          </button>
        </div>

        {/* ─── 직원 목록 탭 ─── */}
        <div className="bg-white rounded-xl border overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b">
                  <th className="text-left px-4 py-3 font-semibold text-gray-600">이름</th>
                  <th className="text-left px-4 py-3 font-semibold text-gray-600">이메일</th>
                  <th className="text-center px-4 py-3 font-semibold text-gray-600">역할</th>
                  <th className="text-center px-4 py-3 font-semibold text-gray-600">팀</th>
                  <th className="text-center px-4 py-3 font-semibold text-gray-600">연차</th>
                  {canEdit && <th className="text-center px-4 py-3 font-semibold text-gray-600">관리</th>}
                </tr>
              </thead>
              <tbody>
                {members.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-16 text-gray-400">
                      <p className="text-3xl mb-2">👥</p><p>직원이 없어요</p>
                    </td>
                  </tr>
                ) : members.map((member, idx) => (
                  <tr key={member.id} className={`border-b last:border-0 ${idx % 2 === 0 ? '' : 'bg-gray-50/50'}`}>
                    <td className="px-4 py-3 font-medium text-gray-800">{member.name}</td>
                    <td className="px-4 py-3 text-gray-500">{member.email}</td>
                    <td className="px-4 py-3 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                        member.role === 'admin' ? 'bg-blue-100 text-blue-600' : 'bg-gray-100 text-gray-600'
                      }`}>
                        {member.role === 'admin' ? '관리자' : '팀원'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">
                      {member.team
                        ? <span className="text-xs bg-green-100 text-green-600 px-2 py-0.5 rounded-full">{member.team}</span>
                        : '-'}
                    </td>
                    <td className="px-4 py-3 text-center text-gray-600">{member.annual_leave ?? 15}일</td>
                    {canEdit && (
                      <td className="px-4 py-3 text-center">
                        <button onClick={() => {
                          setSelectedMember(member);
                          setEditRole(member.role);
                          setEditTeam(member.team);
                          setEditAnnualLeave(member.annual_leave ?? 15);
                          setSaveError('');
                          setShowMemberModal(true);
                        }} className="text-xs bg-blue-50 text-blue-600 px-3 py-1 rounded-lg hover:bg-blue-100">
                          수정
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

      </div>

      {/* ─── 직원 수정 모달 ─── */}
      {showMemberModal && selectedMember && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-bold text-lg">{selectedMember.name}</h2>
              <button onClick={() => { setShowMemberModal(false); setSaveError(''); }} className="text-gray-400 text-xl">✕</button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-sm text-gray-600 mb-1 block">역할</label>
                <select value={editRole} onChange={e => setEditRole(e.target.value)}
                  className="w-full border rounded-xl px-3 py-2 text-sm">
                  <option value="member">팀원</option>
                  <option value="admin">관리자</option>
                </select>
              </div>
              <div>
                <label className="text-sm text-gray-600 mb-1 block">팀 배정</label>
                <select value={editTeam} onChange={e => setEditTeam(e.target.value)}
                  className="w-full border rounded-xl px-3 py-2 text-sm">
                  <option value="">팀 미배정</option>
                  {teams.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm text-gray-600 mb-1 block">연차 일수</label>
                <input type="number" value={editAnnualLeave} onChange={e => setEditAnnualLeave(Number(e.target.value))}
                  className="w-full border rounded-xl px-3 py-2 text-sm" />
              </div>
            </div>
            {saveError && (
              <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 whitespace-pre-line">
                {saveError}
              </div>
            )}
            <div className="flex gap-2 mt-4">
              <button onClick={() => handleDeleteMember(selectedMember.id)}
                className="flex-1 py-2 border border-red-300 text-red-500 rounded-xl text-sm">삭제</button>
              <button onClick={handleSaveMember} disabled={saving}
                className="flex-1 py-2 bg-blue-500 text-white rounded-xl text-sm font-medium disabled:opacity-50">
                {saving ? '저장 중...' : '저장'}
              </button>
            </div>
          </div>
        </div>
      )}

      <TabBar active="members" />
    </div>
  );
}
