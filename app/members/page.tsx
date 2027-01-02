'use client';

// app/members/page.tsx — P1-2 1단계 리뉴얼 (직원 관리)
// · 기준 시안: work/ui-audit/p1-2-admin-redesign (after.js membersHTML · modals.js modalMemberEdit)
// · 슬레이트 네이비 lf- 토큰(.lf-p12 스코프) · 모노라인 SVG 아이콘 · ≥1120px 테이블 / <1120px 카드
// · 기능·정보 구조·Supabase 쿼리·권한(canEdit)·라우팅 100% 보존 · DB·스키마·API 변경 0

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import { accountTypeOf } from '@/lib/account';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import AdminPageHeader from '@/components/ui/AdminPageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import AdminIcon from '@/components/ui/AdminIcon';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { authJsonFetch } from '@/lib/auth-fetch';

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
  const toast = useToast();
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
  const [deleting, setDeleting] = useState(false);
  const [saveError, setSaveError] = useState('');

  const canEdit = userInfo?.role === 'admin' || userInfo?.super_admin === true;

  const closeEditModal = () => { setShowMemberModal(false); setSaveError(''); };
  useBodyScrollLock(showMemberModal);
  useBackClose(showMemberModal, closeEditModal);
  useEffect(() => {
    if (!showMemberModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 위에 확인 시트(ConfirmSheet)가 떠 있으면 그쪽 Esc 처리를 따른다
      if (document.querySelector('.lf-fb-ov')) return;
      closeEditModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showMemberModal]);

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
      toast.success(`${selectedMember.name} 님의 정보를 저장했어요.`);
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

  // ─── 직원 강제 탈퇴(계정 삭제) ───
  //  · 서버 API(DELETE /api/members/[id])가 push_subscriptions → public.users → auth.users 순으로 삭제(강제 탈퇴).
  //  · 고장접수·현장·견적서 등 업무 자료는 그대로 남는다. 실패·0건 삭제는 절대 성공으로 표시하지 않는다.
  async function handleDeleteMember(memberId: string) {
    if (deleting) return;
    const target = members.find(m => m.id === memberId);
    if (!(await confirm({
      title: '팀원을 강제 탈퇴할까요?',
      body: '로그인 계정이 삭제되어 다시 로그인할 수 없어요.\n고장접수·현장·견적서 등 회사 업무 자료는 그대로 남아요.',
      details: target ? [{ label: '이름', value: target.name }, { label: '이메일', value: target.email }] : undefined,
      confirmLabel: '강제 탈퇴',
      danger: true,
    }))) return;
    setDeleting(true);
    try {
      const res = await authJsonFetch<{ ok?: boolean; error?: string; code?: string }>(
        `/api/members/${encodeURIComponent(memberId)}`,
        { method: 'DELETE' },
      );
      const body = res.data || {};
      if (!res.ok || body.ok !== true) {
        // 실패·0건 삭제 → 성공 토스트 금지, 서버가 준 실제 오류만 보여 준다.
        toast.error(body.error || '강제 탈퇴에 실패했어요.');
        if (res.status === 401) router.push('/login');
        if (res.status === 404 || res.status === 409) {
          // 이미 삭제된 팀원 등 → 목록을 최신 상태로 다시 불러온다.
          if (userInfo?.company_id) await loadData(userInfo.company_id);
          setShowMemberModal(false);
        }
        return;
      }
      setMembers(prev => prev.filter(m => m.id !== memberId));
      setShowMemberModal(false);
      toast.success(target ? `${target.name} 님을 강제 탈퇴했어요.` : '팀원을 강제 탈퇴했어요.');
    } catch (e: any) {
      console.error(e);
      toast.error('강제 탈퇴에 실패했어요. 잠시 후 다시 시도해 주세요.');
    } finally {
      setDeleting(false);
    }
  }


  if (loading) return (
    <div className="lf-p12 lf-p12-page">
      <div className="lf-p12-loading">
        <span className="lf-p12-spin" aria-hidden="true" />
        <p>로딩 중...</p>
      </div>
    </div>
  );

  const companyName = userInfo?.company_display_name || userInfo?.company_name || '';

  return (
    <>
    <div className="lf-p12 lf-p12-page">
      <AdminPageHeader
        maxWidth={1000}
        eyebrow={`팀원 관리${companyName ? ` · ${companyName}` : ''}`}
        title="직원 관리"
        backLabel="홈"
        backHref="/dashboard"
        right={
          <HeaderButton variant="secondary" icon="calendar" onClick={() => router.push('/leave')}>연차/휴가</HeaderButton>
        }
      />

      <main className="lf-p12-main" style={{ maxWidth: 1000 }}>
        <div className="lf-p12-topline">
          <p className="lf-p12-count">전체 <b>{members.length}</b>명</p>
          {companyName && <span className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600 }}>{companyName}</span>}
        </div>

        {members.length === 0 ? (
          <div className="lf-p12-card">
            <div className="lf-p12-empty">
              <span className="lf-p12-tile is-lg"><AdminIcon name="users" size={20} /></span>
              <b>직원이 없어요</b>
            </div>
          </div>
        ) : (
          <div className="lf-p12-card lf-p12-listtable">
            <div className="lf-p12-tblwrap">
              <table className="lf-p12-tbl">
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>이메일</th>
                    <th>역할</th>
                    <th>팀</th>
                    <th>연차</th>
                    {canEdit && <th>관리</th>}
                  </tr>
                </thead>
                <tbody>
                  {members.map(member => {
                    const admin = member.role === 'admin';
                    return (
                      <tr key={member.id}>
                        <td className="t-name">{member.name}</td>
                        <td>{member.email}</td>
                        <td><span className={`lf-p12-tag ${admin ? 'is-info' : 'is-neutral'}`}>{admin ? '관리자' : '팀원'}</span></td>
                        <td>{member.team ? <span className="lf-p12-tag is-ok">{member.team}</span> : <span className="lf-p12-muted">-</span>}</td>
                        <td>{member.annual_leave ?? 15}일</td>
                        {canEdit && (
                          <td>
                            <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => {
                              setSelectedMember(member);
                              setEditRole(member.role);
                              setEditTeam(member.team);
                              setEditAnnualLeave(member.annual_leave ?? 15);
                              setSaveError('');
                              setShowMemberModal(true);
                            }}>
                              <AdminIcon name="pencil" size={14} />
                              <span>수정</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="lf-p12-mcards">
              {members.map(member => {
                const admin = member.role === 'admin';
                return (
                  <div className="lf-p12-mcard" key={member.id}>
                    <div className="lf-p12-mcard-top">
                      <span className={`lf-p12-avatar${admin ? ' is-pur' : ''}`}>{(member.name || '?')[0]}</span>
                      <div className="lf-p12-mcard-main">
                        <div className="lf-p12-mcard-name">{member.name}</div>
                        <div className="lf-p12-mcard-sub">{member.email}</div>
                      </div>
                      <span className={`lf-p12-tag ${admin ? 'is-info' : 'is-neutral'}`}>{admin ? '관리자' : '팀원'}</span>
                    </div>
                    <div className="lf-p12-mcard-tags">
                      {member.team ? <span className="lf-p12-tag is-ok">{member.team}</span> : <span className="lf-p12-tag is-neutral">팀 미배정</span>}
                      <span className="lf-p12-tag is-neutral">연차 {member.annual_leave ?? 15}일</span>
                    </div>
                    {canEdit && (
                      <div className="lf-p12-mcard-act">
                        <button type="button" className="lf-p12-b is-tonal is-sm" onClick={() => {
                          setSelectedMember(member);
                          setEditRole(member.role);
                          setEditTeam(member.team);
                          setEditAnnualLeave(member.annual_leave ?? 15);
                          setSaveError('');
                          setShowMemberModal(true);
                        }}>
                          <AdminIcon name="pencil" size={14} />
                          <span>수정</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>

      {/* ─── 직원 수정 모달 ─── */}
      {showMemberModal && selectedMember && (
        <div className="lf-p12-mov" role="presentation" onClick={closeEditModal}>
          <div
            className="lf-p12-mdl is-sm"
            role="dialog"
            aria-modal="true"
            aria-label="직원 정보 수정"
            onClick={e => e.stopPropagation()}
          >
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile is-info"><AdminIcon name="pencil" size={18} /></span>
              <h2 className="lf-p12-mdl-t">직원 정보 수정</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={closeEditModal}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>
            <div className="lf-p12-mdl-b">
              <div className="lf-p12-who">
                <span className="lf-p12-avatar">{(selectedMember.name || '?')[0]}</span>
                <div className="lf-p12-who-txt">
                  <b>{selectedMember.name}</b>
                  <span>{selectedMember.email}</span>
                </div>
              </div>
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="meRole">역할</label>
                <select id="meRole" className="lf-p12-sel" value={editRole} onChange={e => setEditRole(e.target.value)}>
                  <option value="member">팀원</option>
                  <option value="admin">관리자</option>
                </select>
              </div>
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="meTeam">팀 배정</label>
                <select id="meTeam" className="lf-p12-sel" value={editTeam} onChange={e => setEditTeam(e.target.value)}>
                  <option value="">팀 미배정</option>
                  {teams.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="meAnnual">연차 일수</label>
                <input
                  id="meAnnual"
                  className="lf-p12-inp"
                  type="number"
                  min={0}
                  max={60}
                  inputMode="numeric"
                  value={editAnnualLeave}
                  onChange={e => setEditAnnualLeave(Number(e.target.value))}
                />
              </div>
              {saveError && (
                <div role="alert" className="lf-p12-banner is-dng">
                  <span className="lf-p12-banner-b" style={{ whiteSpace: 'pre-line' }}>{saveError}</span>
                </div>
              )}
            </div>
            <div className="lf-p12-mdl-f">
              {selectedMember.id !== userInfo?.uid && (
                <button type="button" className="lf-p12-b is-dng" onClick={() => handleDeleteMember(selectedMember.id)} disabled={deleting}>
                  <AdminIcon name="trash" size={15} />
                  <span>{deleting ? '처리 중...' : '강제 탈퇴'}</span>
                </button>
              )}
              <button type="button" className="lf-p12-b is-pri" style={{ flex: 2 }} onClick={handleSaveMember} disabled={saving || deleting}>
                <AdminIcon name="check" size={16} />
                <span>{saving ? '저장 중...' : '저장'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>

    {/* 기존 앱 레이아웃(TabBar) — .lf-p12 스코프 밖에 둬 토큰·검수 범위 간섭 0 */}
    <TabBar active="members" />
    </>
  );
}
