'use client';

import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { fetchUserProfile, type AccountType } from '@/lib/account';
import PageTitleLogo from '@/components/PageTitleLogo';

interface UserInfo {
  uid: string;
  name: string;
  email: string;
  companyId: string;
  team: string;
  role: string;
  accountType: AccountType;
  isPro: boolean;
  planLabel: string;
}

interface InviteInfo {
  code: string;
  companyDisplayName: string;
  teamName: string;
  role: 'member' | 'admin';
  remaining: number;
  expireAt: Date | null;
}

type MoveChoice = 'move' | 'empty';

// 개인 워크스페이스 → 회사/팀으로 함께 옮길 수 있는 9개 테이블
const MOVE_TABLES = [
  { key: 'sites', label: '현장' },
  { key: 'elevators', label: '호기' },
  { key: 'fault_reports', label: '고장기록' },
  { key: 'material_requests', label: '자재신청' },
  { key: 'quotes', label: '견적서' },
  { key: 'site_inspections', label: '점검기록' },
  { key: 'site_inspection_units', label: '점검호기' },
  { key: 'schedule_events', label: '일정' },
  { key: 'safety_inspections', label: '검사이력' },
] as const;

type PreviewCounts = Record<string, number | null>;

// RPC( lf_personal_join_company ) 가 아직 DB에 없을 때(PostgREST PGRST202 / PostgreSQL 42883)
function isRpcMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const text = `${err.message || ''} ${err.details || ''} ${err.hint || ''}`;
  if (code === 'PGRST202' || code === '42883') return true;
  return /could not find the function|function .* does not exist/i.test(text);
}

// ── 메인 컨텐츠 ──────────────────────────────────
function JoinContent() {
  const router      = useRouter();
  const searchParams = useSearchParams();

  const [userInfo, setUserInfo]       = useState<UserInfo | null>(null);
  const [loading, setLoading]         = useState(true);
  const [code, setCode]               = useState('');
  const [step, setStep]               = useState<'input' | 'confirm' | 'done'>('input');
  const [inviteInfo, setInviteInfo]   = useState<InviteInfo | null>(null);
  const [verifying, setVerifying]     = useState(false);
  const [joining, setJoining]         = useState(false);
  const [error, setError]             = useState('');
  const [rpcMissing, setRpcMissing]   = useState(false);
  const [moveChoice, setMoveChoice]   = useState<MoveChoice>('move');
  const [preview, setPreview]         = useState<PreviewCounts>({});
  const [previewLoading, setPreviewLoading] = useState(false);

  // ── URL 파라미터 자동 입력 ──
  useEffect(() => {
    const codeParam = searchParams.get('code');
    if (codeParam) setCode(codeParam.toUpperCase());
  }, [searchParams]);

  // ── 인증 확인 ──
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        const codeParam = searchParams.get('code') || '';
        router.push(`/login?redirect=${encodeURIComponent(`/join?code=${codeParam}`)}`);
        return;
      }

      // account_type · subscription_plan 포함 조회 (컬럼이 아직 없어도 재시도 — lib/account.ts)
      const { data: userData, accountType, error: userError } = await fetchUserProfile(
        session.user.id,
        'name, email, company_id, team, role, subscription, subscription_plan, status'
      );

      if (userError || !userData) { router.push('/login'); return; }

      const subObj = (userData.subscription && typeof userData.subscription === 'object')
        ? (userData.subscription as { plan?: string; status?: string })
        : null;
      const subStr = typeof userData.subscription === 'string' ? userData.subscription : '';
      const isPersonal = accountType === 'personal';
      const isPro = !isPersonal && (
        userData.subscription_plan === 'pro' ||
        subObj?.plan === 'pro'
      );

      // ★ 회사 계정만 차단 (기존 동작 그대로) ★
      //   개인 계정과 기존 Pro 1인 워크스페이스는 초대코드 입력·합류 확인 화면까지 진행한다.
      if (!isPersonal && !isPro && userData.company_id && userData.status === 'approved') {
        router.replace('/dashboard');
        return;
      }

      const planLabel = isPersonal
        ? '👤 개인 계정'
        : isPro
          ? 'PRO'
          : (String(userData.subscription_plan || 'FREE')).toUpperCase();

      setUserInfo({
        uid:          session.user.id,
        name:         userData.name         || '',
        email:        session.user.email    || userData.email || '',
        companyId:    userData.company_id   || '',
        team:         userData.team         || '',
        role:         userData.role         || 'member',
        accountType,
        isPro,
        planLabel,
      });
      setLoading(false);
    };

    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => { if (!session) router.push('/login'); }
    );
    return () => subscription.unsubscribe();
  }, [router, searchParams]);

  // ── 내 개인 데이터 건수 미리보기 (9개 테이블 count) ──
  //   ※ 실DB의 public.quotes 에는 company_id 컬럼이 없다 (site_id → sites.company_id 경유, RLS quotes_auth).
  //     그래서 quotes 만은 합류 RPC(lf_personal_join_company) 와 같은 기준으로 센다:
  //     created_by = 내 uid  또는  site_id in (내 개인 워크스페이스 현장 id들).
  const loadPreview = async (workspaceId: string, myUid: string) => {
    setPreviewLoading(true);
    const next: PreviewCounts = {};
    if (!workspaceId) {
      MOVE_TABLES.forEach(t => { next[t.key] = 0; });
      setPreview(next);
      setPreviewLoading(false);
      return;
    }
    await Promise.all(MOVE_TABLES.map(async (t) => {
      try {
        if (t.key === 'quotes') {
          // 내 개인 현장 id들 (sites.company_id = 내 워크스페이스)
          const { data: siteRows, error: siteError } = await supabase
            .from('sites')
            .select('id')
            .eq('company_id', workspaceId);
          if (siteError) { next[t.key] = null; return; }
          const siteIds = (siteRows || [])
            .map((s: any) => s?.id)
            .filter((id: any) => id !== null && id !== undefined && String(id) !== '');

          const filters: string[] = [];
          if (myUid) filters.push(`created_by.eq.${myUid}`);
          if (siteIds.length > 0) {
            const inList = siteIds
              .map((id: any) => `"${String(id).replace(/"/g, '\\"')}"`)
              .join(',');
            filters.push(`site_id.in.(${inList})`);
          }
          if (filters.length === 0) { next[t.key] = 0; return; }

          const { count, error: cntError } = await supabase
            .from('quotes')
            .select('id', { count: 'exact', head: true })
            .or(filters.join(','));
          next[t.key] = cntError ? null : (count ?? 0);
          return;
        }
        const { count, error: cntError } = await supabase
          .from(t.key)
          .select('id', { count: 'exact', head: true })
          .eq('company_id', workspaceId);
        next[t.key] = cntError ? null : (count ?? 0);
      } catch {
        next[t.key] = null;
      }
    }));
    setPreview(next);
    setPreviewLoading(false);
  };

  // ── 초대코드 검증 ──
  const handleVerify = async () => {
    setError('');
    setRpcMissing(false);
    const trimCode = code.trim().toUpperCase();
    if (!trimCode) { setError('초대코드를 입력해주세요.'); return; }

    setVerifying(true);
    try {
      // S1: invitations 테이블은 로그인 사용자도 같은 회사만 조회 가능 —
      //     초대 확인은 최소 필드만 돌려주는 정의자 RPC(lf_invite_preview)로 한다
      const { data, error: invError } = await supabase.rpc('lf_invite_preview', { p_code: trimCode });
      const row: any = Array.isArray(data) ? data[0] : data;

      if (invError || !row) {
        setError('유효하지 않거나 만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.');
        return;
      }
      const state = String(row.state || '');
      if (state === 'expired') {
        setError('만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.');
        return;
      }
      if (state === 'full') {
        setError('초대 가능 인원이 초과됐어요. 관리자에게 문의해주세요.');
        return;
      }
      if (state === 'seats_full') {
        setError('회사 최대 인원이 가득 차서 더 이상 합류할 수 없어요. 관리자에게 문의해주세요.');
        return;
      }
      if (state !== 'ok') {
        setError('유효하지 않거나 만료된 초대코드예요. 관리자에게 새 코드를 요청해주세요.');
        return;
      }

      setInviteInfo({
        code:               trimCode,
        companyDisplayName: row.company_display_name || '초대받은 회사',
        teamName:           row.team_name || '',
        role:               row.role === 'admin' ? 'admin' : 'member',
        remaining:          Number(row.remaining) || 0,
        expireAt:           row.expire_at ? new Date(row.expire_at) : null,
      });
      setMoveChoice('move');
      setStep('confirm');
      void loadPreview(userInfo?.companyId || '', userInfo?.uid || '');
    } catch (e) {
      console.error(e);
      setError('초대코드 확인 중 오류가 발생했어요. 다시 시도해주세요.');
    } finally {
      setVerifying(false);
    }
  };

  // ── 합류 확정 — SECURITY DEFINER RPC 한 번으로 검증·이관·계정 전환을 처리 ──
  const handleJoin = async () => {
    if (!userInfo || !inviteInfo) return;
    if (joining) return;
    setJoining(true);
    setError('');
    setRpcMissing(false);

    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc('lf_personal_join_company', {
        p_code: inviteInfo.code,
        p_move_data: moveChoice === 'move',
      });

      if (rpcError) {
        if (isRpcMissingError(rpcError)) {
          setRpcMissing(true);
          return;
        }
        console.error('join rpc error:', rpcError);
        setError(rpcError.message || '합류 처리 중 오류가 발생했어요. 다시 시도해주세요.');
        return;
      }

      const result: any = rpcData && typeof rpcData === 'object' ? rpcData : null;
      if (result && result.ok === false) {
        setError(result.message || '합류 처리에 실패했어요. 다시 시도해주세요.');
        return;
      }

      // 성공 → 회사 계정으로 전환됐으므로 작업 홈으로 이동
      setStep('done');
      router.replace('/work');
    } catch (e: any) {
      if (isRpcMissingError(e)) {
        setRpcMissing(true);
        return;
      }
      console.error(e);
      setError('합류 처리 중 오류가 발생했어요. 다시 시도해주세요.');
    } finally {
      setJoining(false);
    }
  };

  if (loading) return (
    <div className="lf-su" style={{ flexDirection: 'column', gap: 12 }}>
      <div className="lf-su-spin" aria-hidden />
      <p style={{ margin: 0, fontSize: 13, color: '#64748B' }}>확인 중...</p>
    </div>
  );

  const totalCount = MOVE_TABLES.reduce((sum, t) => sum + (preview[t.key] ?? 0), 0);

  return (
    <div className="lf-su">
      <div className="lf-su-card" data-step={step}>

        {/* 로고 */}
        <div className="lf-su-head">
          <div className="lf-su-titlerow">
            <PageTitleLogo size={38} />
            <h1 className="lf-su-title">회사 초대코드 합류</h1>
          </div>
          <p className="lf-su-sub">관리자에게 받은 초대코드를 입력하세요</p>
        </div>

        {/* ── STEP 1: 코드 입력 ── */}
        {step === 'input' && (
          <div>
            {userInfo && (
              <div className="lf-jn-user">
                <span className="lf-jn-av" aria-hidden>{userInfo.name?.charAt(0) || '?'}</span>
                <span className="lf-jn-utx">
                  <span className="lf-jn-uname">{userInfo.name}</span>
                  <span className="lf-jn-uemail">{userInfo.email}</span>
                </span>
                <span className="lf-jn-plan">{userInfo.planLabel}</span>
              </div>
            )}

            {searchParams.get('code') && (
              <div className="lf-lo-info" role="status">
                ✅ 초대링크로 접속했어요! 아래 코드를 확인하고 코드 확인을 눌러주세요.
              </div>
            )}

            <label className="lf-su-lbl" htmlFor="lf-jn-code" style={{ display: 'block', marginBottom: 6 }}>
              초대코드
            </label>
            <input
              id="lf-jn-code"
              type="text"
              value={code}
              onChange={e => { setCode(e.target.value.toUpperCase()); setError(''); setRpcMissing(false); }}
              onKeyDown={e => e.key === 'Enter' && handleVerify()}
              placeholder="예: ABC123"
              maxLength={10}
              autoComplete="off"
              autoCapitalize="characters"
              className="lf-su-inp lf-jn-code"
            />

            {error && (
              <div className="lf-su-err" role="alert" style={{ marginTop: 12 }}>
                ⚠️ {error}
              </div>
            )}

            <button
              type="button"
              onClick={handleVerify}
              disabled={verifying || !code.trim()}
              className="lf-su-btn"
              style={{ marginTop: 14 }}
            >
              {verifying ? (
                <><span className="lf-jn-spin" aria-hidden />확인 중...</>
              ) : '코드 확인'}
            </button>

            <p className="lf-su-foot">초대코드는 회사 관리자에게 요청하세요</p>
          </div>
        )}

        {/* ── STEP 2: 합류 확인 ── */}
        {step === 'confirm' && inviteInfo && (
          <div>
            <div className="lf-su-invite">
              <p className="lf-su-invite-t">✅ 유효한 초대코드예요!</p>
              <div className="lf-su-row">
                <span>회사명</span>
                <b>{inviteInfo.companyDisplayName}</b>
              </div>
              <div className="lf-su-row">
                <span>팀명</span>
                <b className="lf-su-invite-team">{inviteInfo.teamName || '-'}</b>
              </div>
              <div className="lf-su-row">
                <span>역할</span>
                <b>{inviteInfo.role === 'admin' ? '추가 관리자' : '팀원'}</b>
              </div>
              <div className="lf-su-row">
                <span>잔여 초대 인원</span>
                <b>{inviteInfo.remaining}명 남음</b>
              </div>
              {inviteInfo.expireAt && (
                <div className="lf-su-row">
                  <span>만료일</span>
                  <b>{inviteInfo.expireAt.toLocaleDateString('ko-KR')}</b>
                </div>
              )}
            </div>

            {/* 내 개인 데이터 건수 미리보기 */}
            <div className="lf-jn-sec">
              <div className="lf-jn-sect">
                <span>내 개인 데이터</span>
                <b data-testid="join-preview-total">
                  {previewLoading ? '확인 중...' : `총 ${totalCount.toLocaleString('ko-KR')}건`}
                </b>
              </div>
              <div className="lf-jn-pgrid" role="list" aria-label="내 개인 데이터 건수 미리보기">
                {MOVE_TABLES.map(t => (
                  <div key={t.key} className="lf-jn-tile" role="listitem" data-table={t.key}>
                    <span className="lf-jn-tile-n">
                      {previewLoading ? '…' : preview[t.key] == null ? '–' : (preview[t.key] as number).toLocaleString('ko-KR')}
                    </span>
                    <span className="lf-jn-tile-l">{t.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* 합류 방식 2선택 */}
            <div className="lf-jn-choices" role="radiogroup" aria-label="합류 방식 선택">
              <button
                type="button"
                role="radio"
                aria-checked={moveChoice === 'move'}
                data-choice="move"
                className="lf-jn-choice"
                onClick={() => setMoveChoice('move')}
              >
                <span className="lf-jn-radio" aria-hidden />
                <span className="lf-jn-ctx">
                  <span className="lf-jn-ct">
                    📦 현장·기록 함께 옮기기
                    <em className="lf-jn-badge">추천</em>
                  </span>
                  <span className="lf-jn-cd">
                    내 현장·호기·고장·자재·견적·점검·일정·검사 기록을 새 회사/팀으로 옮겨요.
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={moveChoice === 'empty'}
                data-choice="empty"
                className="lf-jn-choice"
                onClick={() => setMoveChoice('empty')}
              >
                <span className="lf-jn-radio" aria-hidden />
                <span className="lf-jn-ctx">
                  <span className="lf-jn-ct">🆕 빈 회사 계정으로 합류</span>
                  <span className="lf-jn-cd">
                    계정만 회사 팀원으로 바뀌어요. 개인 기록은 옮기지 않아요.
                  </span>
                </span>
              </button>
            </div>

            <div className={`lf-jn-note ${moveChoice === 'move' ? 'is-move' : 'is-empty'}`} role="status">
              {moveChoice === 'move'
                ? '📦 기존 개인 워크스페이스의 기록을 새 회사·팀으로 이동해요. 현장·호기 번호는 그대로 유지돼요.'
                : '🆕 개인 기록은 옮기지 않아요. 합류 후에는 개인 워크스페이스의 기록에 접근할 수 없어요.'}
            </div>

            {userInfo?.isPro && (
              <div className="lf-jn-warn">
                📱 Pro 구독 중이시네요! 팀 합류 후 앱(App Store / Google Play)에서 Pro 구독을 직접 취소해주세요.
                취소하지 않으면 중복 결제될 수 있어요.
              </div>
            )}

            <div className="lf-jn-warn">
              ⚠️ 합류 후에는 이 계정이 위 회사 / 팀의 {inviteInfo.role === 'admin' ? '추가 관리자(admin)' : '팀원(member)'} 계정으로 전환됩니다.
            </div>

            {rpcMissing && (
              <div className="lf-jn-notice" role="alert" data-testid="join-rpc-missing">
                <b>⚙️ 데이터 이관 기능이 아직 활성화되지 않았어요.</b>
                <br />
                Supabase SQL Editor에서 DB 마이그레이션(migration_personal_join_company.sql) 적용 후 데이터 이관이 활성화됩니다.
              </div>
            )}

            {error && (
              <div className="lf-su-err" role="alert" style={{ marginBottom: 12 }}>
                ⚠️ {error}
              </div>
            )}

            <div className="lf-jn-btnrow">
              <button
                type="button"
                className="lf-su-btn lf-su-btn--ghost"
                onClick={() => { setStep('input'); setError(''); setRpcMissing(false); }}
                disabled={joining}
              >
                다시 입력
              </button>
              <button
                type="button"
                className="lf-su-btn"
                data-testid="join-submit"
                onClick={handleJoin}
                disabled={joining}
              >
                {joining ? (
                  <><span className="lf-jn-spin" aria-hidden />합류 처리 중...</>
                ) : '합류하기'}
              </button>
            </div>
          </div>
        )}

        {/* ── STEP 3: 완료 (곧 /work로 이동) ── */}
        {step === 'done' && inviteInfo && (
          <div className="lf-su-done">
            <p className="lf-su-done-ic">🎉</p>
            <p className="lf-su-done-t">합류 완료!</p>
            <p className="lf-su-done-d">
              <b>{inviteInfo.companyDisplayName}</b> · <b>{inviteInfo.teamName}</b> 팀으로 이동하고 있어요...
            </p>
          </div>
        )}

        {step === 'input' && (
          <p className="lf-su-foot" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="lf-su-link"
              onClick={() => router.push('/')}
            >
              ← 홈으로 돌아가기
            </button>
          </p>
        )}

      </div>
    </div>
  );
}

// ── 페이지 래퍼 (Suspense) ──
export default function JoinPage() {
  return (
    <Suspense fallback={
      <div className="lf-su">
        <div className="lf-su-spin" aria-hidden />
      </div>
    }>
      <JoinContent />
    </Suspense>
  );
}
