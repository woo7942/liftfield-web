'use client';

// app/qna/page.tsx — P1-2 1단계 리뉴얼 (승강기 기술 Q&A)
// · 기준 시안: work/ui-audit/p1-2-admin-redesign (after.js qnaHTML · modals.js modalQnaWrite)
// · 슬레이트 네이비 lf- 토큰(.lf-p12 스코프) · 모노라인 SVG 아이콘 · 제조사 모노라인 링
// · 기능·정보 구조·Supabase 쿼리·권한(isSuperAdmin·isPro)·라우팅·Realtime 구독 100% 보존 ·
//   DB·스키마·API 변경 0 · P1-1 useToast / useConfirm 유지 (네이티브 alert/confirm/prompt 0)

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import AdminPageHeader from '@/components/ui/AdminPageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import AdminIcon, { ADMIN_BRANDS, ADMIN_TAG_TONE, BrandRing, adminBrandOf } from '@/components/ui/AdminIcon';
import { useAdminReason, adminRpcError } from '@/components/admin/AdminReasonDialog';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';

// ─── 타입 ───
interface QnaItem {
  id: string;
  title: string;
  content: string;
  tag: string;
  brand: string;
  brandLabel: string;
  modelName: string;
  customBrandName: string;
  authorUid: string;
  authorName: string;
  companyId: string;
  companyName: string;
  isPublic: boolean;
  answerCount: number;
  createdAt: string;
}

interface Answer {
  id: string;
  qnaId: string;
  content: string;
  authorName: string;
  authorUid: string;
  companyName: string;
  createdAt: string;
}

// ─── 제조사 (표시 전용 — 시안 BRANDS: id/label/full/color) ───
const BRANDS = ADMIN_BRANDS;

// ─── 태그 ───
const TAGS = ['전체','도어 고장','센서 오류','전기 계통','로프/권상기','점검','부품 교체','기타'];

const toDateStr = (v: string | null | undefined) => {
  if (!v) return '';
  const d = new Date(v);
  return `${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
};

const getBrand = (id: string) => adminBrandOf(id);

const MODEL_PLACEHOLDER: Record<string, string> = {
  otis:       '예) Gen2, GeN2 Plus, 506 NCE...',
  hyundai:    '예) H시리즈, G시리즈, HMR...',
  tke:        '예) Evolution, Synergy...',
  mitsubishi: '예) GPS-III, LEHY-II...',
  schindler:  '예) 3300, 5500...',
  kone:       '예) MonoSpace, EcoDisc...',
};

// ─── 브랜드 배지 (제조사 모노라인 링 + 라벨 · 모델명) ───
function BrandBadge({ item }: { item: QnaItem }) {
  const brand = getBrand(item.brand);
  const label = item.brand === 'other'
    ? (item.customBrandName || '그 외')
    : brand.label;
  const modelStr = item.modelName ? ` · ${item.modelName}` : '';
  return (
    <span className="lf-p12-tag is-info">
      <BrandRing brand={item.brand} size={12} />
      {label}{modelStr}
    </span>
  );
}

// ─── 메인 컴포넌트 ───
export default function QnaPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const reasonDlg = useAdminReason();

  const [userInfo, setUserInfo]     = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [qnaList, setQnaList]       = useState<QnaItem[]>([]);
  const [answers, setAnswers]       = useState<Answer[]>([]);
  const [selected, setSelected]     = useState<QnaItem | null>(null);

  // 필터
  const [activeBrand, setActiveBrand]   = useState('all');
  const [activeTag, setActiveTag]       = useState('전체');
  const [filterMode, setFilterMode]     = useState<'all' | 'myCompany'>('all');
  const [searchText, setSearchText]     = useState('');

  // 모달 / 폼
  const [showWrite, setShowWrite] = useState(false);
  const [form, setForm] = useState({
    title: '', content: '', tag: '기타',
    brand: '', modelName: '', customBrandName: '', isPublic: true,
  });
  const [answerText, setAnswerText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const answerChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  // 질문 작성 모달 — 배경 스크롤 잠금 · 뒤로가기 닫기 · Esc 닫기
  useBodyScrollLock(showWrite);
  useBackClose(showWrite, () => setShowWrite(false));
  useEffect(() => {
    if (!showWrite) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowWrite(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showWrite]);

  // 상세 진입 시 맨 위로
  useEffect(() => {
    if (selected) window.scrollTo(0, 0);
  }, [selected]);

  // ─── 인증 ───
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.push('/login'); return; }

      const { data: userData, error } = await supabase
        .from('users')
        .select('name, role, company_id, company_display_name, super_admin, subscription')
        .eq('id', session.user.id)
        .single();

      if (error || !userData) { router.push('/login'); return; }

      const plan = userData.subscription?.plan;
      const isPro       = plan === 'pro' || plan === 'company';
      const isSuperAdmin = userData.super_admin === true;
      if (!isPro && !isSuperAdmin) { router.push('/'); return; }

      setUserInfo({
        ...userData,
        uid:        session.user.id,
        companyId:  userData.company_id || '',
        companyDisplayName: userData.company_display_name || '',
      });
      setAuthLoading(false);
    };

    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => { if (!session) router.push('/login'); }
    );
    return () => subscription.unsubscribe();
  }, []);

  // ─── Q&A 목록 로드 ───
  useEffect(() => {
    if (!userInfo) return;
    const loadQna = async () => {
      const { data, error } = await supabase
        .from('qna')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) { console.error(error); return; }
      setQnaList(
        (data || []).map((d: any) => ({
          id:              d.id,
          title:           d.title,
          content:         d.content,
          tag:             d.tag,
          brand:           d.brand,
          brandLabel:      d.brand_label,
          modelName:       d.model_name     || '',
          customBrandName: d.custom_brand_name || '',
          authorUid:       d.author_uid,
          authorName:      d.author_name,
          companyId:       d.company_id,
          companyName:     d.company_name,
          isPublic:        d.is_public,
          answerCount:     d.answer_count   || 0,
          createdAt:       d.created_at,
        }))
      );
    };
    loadQna();
  }, [userInfo]);

  // ─── 답변 로드 + 실시간 구독 ───
  useEffect(() => {
    // 기존 채널 정리
    if (answerChannelRef.current) {
      supabase.removeChannel(answerChannelRef.current);
      answerChannelRef.current = null;
    }
    if (!selected) { setAnswers([]); return; }

    const loadAnswers = async () => {
      const { data, error } = await supabase
        .from('qna_answers')
        .select('*')
        .eq('qna_id', selected.id)
        .order('created_at', { ascending: true });

      if (error) { console.error(error); return; }
      setAnswers(
        (data || []).map((d: any) => ({
          id:          d.id,
          qnaId:       d.qna_id,
          content:     d.content,
          authorName:  d.author_name,
          authorUid:   d.author_uid,
          companyName: d.company_name,
          createdAt:   d.created_at,
        }))
      );
    };
    loadAnswers();

    // Realtime 구독 (답변 추가 시 자동 반영)
    const channel = supabase
      .channel(`qna_answers_${selected.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'qna_answers', filter: `qna_id=eq.${selected.id}` },
        (payload) => {
          const d = payload.new as any;
          setAnswers(prev => [
            ...prev,
            {
              id:          d.id,
              qnaId:       d.qna_id,
              content:     d.content,
              authorName:  d.author_name,
              authorUid:   d.author_uid,
              companyName: d.company_name,
              createdAt:   d.created_at,
            },
          ]);
        }
      )
      .subscribe();

    answerChannelRef.current = channel;
    return () => { supabase.removeChannel(channel); };
  }, [selected]);

  const isSuperAdmin  = userInfo?.super_admin === true;
  const myCompanyId   = userInfo?.companyId   || '';
  const myCompanyName = userInfo?.company_display_name || userInfo?.name || '';

  // ─── 필터링 ───
  const filtered = qnaList.filter(item => {
    if (!item.isPublic && item.companyId !== myCompanyId && !isSuperAdmin) return false;
    if (filterMode === 'myCompany' && item.companyId !== myCompanyId) return false;
    if (activeBrand !== 'all' && item.brand !== activeBrand) return false;
    if (activeTag !== '전체' && item.tag !== activeTag) return false;
    if (searchText.trim()) {
      const s = searchText.toLowerCase();
      return (
        item.title.toLowerCase().includes(s)           ||
        item.content.toLowerCase().includes(s)         ||
        item.modelName?.toLowerCase().includes(s)      ||
        item.customBrandName?.toLowerCase().includes(s)
      );
    }
    return true;
  });

  // ─── 질문 등록 ───
  const submitQuestion = async () => {
    if (!form.title.trim() || !form.content.trim() || !form.brand) return;
    if (form.brand === 'other' && !form.customBrandName.trim()) return;
    setSubmitting(true);
    try {
      const brandInfo = getBrand(form.brand);
      const now = new Date().toISOString();

      const { data: newQna, error } = await supabase
        .from('qna')
        .insert({
          title:             form.title.trim(),
          content:           form.content.trim(),
          tag:               form.tag,
          brand:             form.brand,
          brand_label:       form.brand === 'other' ? form.customBrandName.trim() : brandInfo.label,
          model_name:        form.modelName.trim(),
          custom_brand_name: form.brand === 'other' ? form.customBrandName.trim() : '',
          is_public:         form.isPublic,
          author_uid:        userInfo.uid,
          author_name:       userInfo.name || '',
          company_id:        myCompanyId,
          company_name:      myCompanyName,
          answer_count:      0,
          created_at:        now,
        })
        .select()
        .single();

      if (error) throw error;

      // 로컬 목록 prepend
      setQnaList(prev => [{
        id:              newQna.id,
        title:           newQna.title,
        content:         newQna.content,
        tag:             newQna.tag,
        brand:           newQna.brand,
        brandLabel:      newQna.brand_label,
        modelName:       newQna.model_name     || '',
        customBrandName: newQna.custom_brand_name || '',
        authorUid:       newQna.author_uid,
        authorName:      newQna.author_name,
        companyId:       newQna.company_id,
        companyName:     newQna.company_name,
        isPublic:        newQna.is_public,
        answerCount:     0,
        createdAt:       newQna.created_at,
      }, ...prev]);

      setForm({ title: '', content: '', tag: '기타', brand: '', modelName: '', customBrandName: '', isPublic: true });
      setShowWrite(false);
      toast.success('질문을 등록했어요.');
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  // ─── 답변 등록 ───
  const submitAnswer = async () => {
    if (!answerText.trim() || !selected) return;
    setSubmitting(true);
    try {
      const now = new Date().toISOString();

      const { error: ansError } = await supabase
        .from('qna_answers')
        .insert({
          qna_id:      selected.id,
          content:     answerText.trim(),
          author_uid:  userInfo.uid,
          author_name: userInfo.name || '',
          company_name: myCompanyName,
          created_at:  now,
        });

      if (ansError) throw ansError;

      // answer_count 증가
      await supabase.rpc('increment_answer_count', { qna_id: selected.id });

      // 로컬 qnaList answerCount 업데이트
      setQnaList(prev =>
        prev.map(q => q.id === selected.id ? { ...q, answerCount: q.answerCount + 1 } : q)
      );
      setSelected(prev => prev ? { ...prev, answerCount: prev.answerCount + 1 } : prev);
      setAnswerText('');
      toast.success('답변을 등록했어요.');
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  // ─── 삭제 (P1-1: 사유 필수 래퍼 RPC) ───
  const deleteQna = async (id: string) => {
    if (!isSuperAdmin) return;
    if (!(await confirm({
      title: '질문을 삭제할까요?',
      body: '정말 삭제하시겠습니까? 삭제한 질문은 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const reason = await reasonDlg.ask({
      title: '질문을 삭제할까요?',
      targetLabel: `Q&A ${id.slice(0, 8)}…`,
      description: '삭제한 질문은 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      danger: true,
      requireReason: true,
    });
    if (reason == null) return;

    const { error } = await supabase.rpc('lf_admin_delete_qna', { p_qna_id: id, p_reason: reason });
    if (error) { toast.error(adminRpcError(error)); return; }

    setQnaList(prev => prev.filter(q => q.id !== id));
    if (selected?.id === id) setSelected(null);
    toast.success('질문을 삭제했어요.');
  };

  if (authLoading) {
    return (
      <div className="lf-p12 lf-p12-page">
        <div className="lf-p12-loading">
          <span className="lf-p12-spin" aria-hidden="true" />
          <p>로딩 중...</p>
        </div>
      </div>
    );
  }

  const canSubmitQuestion =
    !!form.title.trim() && !!form.content.trim() && !!form.brand &&
    !(form.brand === 'other' && !form.customBrandName.trim()) && !submitting;

  const modelPlaceholder = MODEL_PLACEHOLDER[form.brand] || '예) 모델명 또는 기종명 입력';

  return (
    <>
    <div className="lf-p12 lf-p12-page">
      <AdminPageHeader
        maxWidth={1080}
        eyebrow="기술 Q&A · Pro 이상"
        title="승강기 기술 Q&A"
        backLabel={selected ? '목록' : '홈'}
        onBack={() => { if (selected) setSelected(null); else router.push('/'); }}
        right={
          <HeaderButton variant="primary" icon="plus" onClick={() => setShowWrite(true)}>질문하기</HeaderButton>
        }
      />

      <main className="lf-p12-main" style={{ maxWidth: 1080 }}>

        {/* ── 목록 화면 ── */}
        {!selected && (
          <>
            {/* 필터 패널 */}
            <div className="lf-p12-card">
              <div className="lf-p12-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="lf-p12-search">
                  <AdminIcon name="search" size={18} />
                  <input
                    className="lf-p12-inp"
                    type="search"
                    value={searchText}
                    onChange={e => setSearchText(e.target.value)}
                    placeholder="제목, 내용, 기종명 검색"
                    aria-label="질문 검색"
                  />
                </div>

                {/* 제조사 필터 */}
                <div className="lf-p12-fld">
                  <span className="lf-p12-flabel">제조사</span>
                  <div className="lf-p12-chiprow scroll">
                    <button
                      type="button"
                      className="lf-p12-chip"
                      aria-pressed={activeBrand === 'all'}
                      onClick={() => setActiveBrand('all')}
                    >
                      <AdminIcon name="globe" size={14} />
                      <span>전체</span>
                    </button>
                    {BRANDS.map(brand => (
                      <button
                        key={brand.id}
                        type="button"
                        className="lf-p12-chip"
                        aria-pressed={activeBrand === brand.id}
                        onClick={() => setActiveBrand(brand.id)}
                      >
                        <BrandRing brand={brand.id} size={14} />
                        <span>{brand.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 회사 필터 + 태그 필터 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="lf-p12-chiprow">
                    <button
                      type="button"
                      className="lf-p12-chip"
                      aria-pressed={filterMode === 'all'}
                      onClick={() => setFilterMode('all')}
                    >
                      <AdminIcon name="globe" size={14} />
                      <span>전체</span>
                    </button>
                    <button
                      type="button"
                      className="lf-p12-chip"
                      aria-pressed={filterMode === 'myCompany'}
                      onClick={() => setFilterMode('myCompany')}
                    >
                      <AdminIcon name="building" size={14} />
                      <span>우리 회사만</span>
                    </button>
                  </div>
                  <div className="lf-p12-chiprow scroll">
                    {TAGS.map(tag => (
                      <button
                        key={tag}
                        type="button"
                        className="lf-p12-chip tagchip"
                        aria-pressed={activeTag === tag}
                        onClick={() => setActiveTag(tag)}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* 결과 수 + 질문 목록 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p className="lf-p12-count">
                {activeBrand !== 'all' && `${getBrand(activeBrand).full} · `}
                <b>{filtered.length}</b>개의 질문
              </p>

              {filtered.length === 0 ? (
                <div className="lf-p12-card">
                  <div className="lf-p12-empty">
                    <span className="lf-p12-tile is-lg"><AdminIcon name="message" size={20} /></span>
                    <b>질문이 없습니다</b>
                    <span>첫 번째 질문을 남겨보세요!</span>
                    <button type="button" className="lf-p12-b is-pri" onClick={() => setShowWrite(true)}>
                      <AdminIcon name="plus" size={16} />
                      <span>질문하기</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="lf-p12-sec" style={{ gap: 8 }}>
                  {filtered.map(item => (
                    <div
                      key={item.id}
                      className="lf-p12-qa-card"
                      role="button"
                      tabIndex={0}
                      aria-label={`${item.title} — 질문 열기`}
                      onClick={() => setSelected(item)}
                      onKeyDown={e => {
                        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                          e.preventDefault();
                          setSelected(item);
                        }
                      }}
                    >
                      <div className="lf-p12-qa-main">
                        <div className="lf-p12-qa-badges">
                          <BrandBadge item={item} />
                          <span className={`lf-p12-tag is-${ADMIN_TAG_TONE[item.tag] || 'neutral'}`}>
                            {item.tag}
                          </span>
                          {!item.isPublic && (
                            <span className="lf-p12-tag is-danger">
                              <AdminIcon name="lock" size={12} />
                              우리 회사만
                            </span>
                          )}
                          {item.authorUid === userInfo?.uid && (
                            <span className="lf-p12-tag is-ok">내 질문</span>
                          )}
                        </div>
                        <div className="lf-p12-qa-title">{item.title}</div>
                        <div className="lf-p12-qa-snip">{item.content}</div>
                        <div className="lf-p12-qa-meta">
                          <span><AdminIcon name="pen" size={12} /> {item.authorName}</span>
                          {item.companyName && <span><AdminIcon name="building" size={12} /> {item.companyName}</span>}
                          <span><AdminIcon name="message" size={12} /> 답변 {item.answerCount}개</span>
                          <span><AdminIcon name="calendar" size={12} /> {toDateStr(item.createdAt)}</span>
                        </div>
                      </div>
                      <div className="lf-p12-qa-side">
                        <span className={`lf-p12-qa-ans${item.answerCount > 0 ? ' has' : ''}`}>
                          <AdminIcon name="message" size={13} /> {item.answerCount}
                        </span>
                        <span className="lf-p12-qa-by">{item.authorName}</span>
                        <span className="lf-p12-qa-date">{toDateStr(item.createdAt).slice(0, 10)}</span>
                        {isSuperAdmin && (
                          <button
                            type="button"
                            className="lf-p12-b is-dng is-sm"
                            aria-label="질문 삭제"
                            onClick={e => { e.stopPropagation(); deleteQna(item.id); }}
                            onKeyDown={e => e.stopPropagation()}
                          >
                            <AdminIcon name="trash" size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* ── 상세 화면 ── */}
        {selected && (
          <>
            {/* 질문 카드 */}
            <article className="lf-p12-card">
              <div className="lf-p12-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="lf-p12-qa-badges">
                      <BrandBadge item={selected} />
                      <span className={`lf-p12-tag is-${ADMIN_TAG_TONE[selected.tag] || 'neutral'}`}>
                        {selected.tag}
                      </span>
                      {!selected.isPublic && (
                        <span className="lf-p12-tag is-danger">
                          <AdminIcon name="lock" size={12} />
                          우리 회사만
                        </span>
                      )}
                      {selected.authorUid === userInfo?.uid && (
                        <span className="lf-p12-tag is-ok">내 질문</span>
                      )}
                    </div>
                  </div>
                  {isSuperAdmin && (
                    <button type="button" className="lf-p12-b is-dng is-sm" onClick={() => deleteQna(selected.id)}>
                      <AdminIcon name="trash" size={14} />
                      <span>삭제</span>
                    </button>
                  )}
                </div>
                <h2 className="lf-p12-qa-h2">{selected.title}</h2>
                <div className="lf-p12-q-content">{selected.content}</div>
                <div className="lf-p12-qa-meta">
                  <span>
                    <AdminIcon name="pen" size={12} />
                    {' '}{selected.authorName}{selected.companyName ? ` · ${selected.companyName}` : ''}
                  </span>
                  <span style={{ marginLeft: 'auto' }}>
                    <AdminIcon name="calendar" size={12} /> {toDateStr(selected.createdAt)}
                  </span>
                </div>
              </div>
            </article>

            {/* 답변 목록 */}
            <div className="lf-p12-sec" style={{ gap: 8 }}>
              <div className="lf-p12-sec-t">
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AdminIcon name="message" size={16} /> 답변 {answers.length}개
                </h2>
              </div>
              {answers.length === 0 ? (
                <div className="lf-p12-card">
                  <div className="lf-p12-empty">
                    <span className="lf-p12-tile is-lg"><AdminIcon name="message" size={20} /></span>
                    <b>아직 답변이 없습니다.</b>
                    <span>첫 번째 답변을 남겨보세요!</span>
                  </div>
                </div>
              ) : (
                answers.map((ans, idx) => (
                  <div
                    key={ans.id}
                    className={`lf-p12-ans-card${ans.authorUid === userInfo?.uid ? ' mine' : ''}`}
                  >
                    <div className="lf-p12-ans-h">
                      <span className="lf-p12-ans-num">{idx + 1}</span>
                      <span className="lf-p12-ans-by">{ans.authorName}</span>
                      {ans.companyName && <span className="lf-p12-ans-who">· {ans.companyName}</span>}
                      {ans.authorUid === userInfo?.uid && <span className="lf-p12-tag is-ok">내 답변</span>}
                      <span className="lf-p12-ans-date">{toDateStr(ans.createdAt)}</span>
                    </div>
                    <div className="lf-p12-ans-body">{ans.content}</div>
                  </div>
                ))
              )}
            </div>

            {/* 답변 입력 */}
            <div className="lf-p12-card">
              <div className="lf-p12-card-h">
                <span className="lf-p12-tile is-sm"><AdminIcon name="pen" size={15} /></span>
                <h3>답변 작성</h3>
              </div>
              <div className="lf-p12-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <textarea
                  className="lf-p12-ta"
                  aria-label="답변 내용"
                  placeholder="고장 대응 경험이나 해결 방법을 공유해주세요..."
                  rows={4}
                  value={answerText}
                  onChange={e => setAnswerText(e.target.value)}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600 }}>
                    {myCompanyName} · {userInfo?.name}
                  </span>
                  <button
                    type="button"
                    className="lf-p12-b is-pri"
                    onClick={submitAnswer}
                    disabled={!answerText.trim() || submitting}
                  >
                    <AdminIcon name="check" size={16} />
                    <span>{submitting ? '등록 중...' : '답변 등록'}</span>
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* ── 질문 작성 모달 ── */}
      {showWrite && (
        <div className="lf-p12-mov" role="presentation" onClick={() => setShowWrite(false)}>
          <div
            className="lf-p12-mdl"
            role="dialog"
            aria-modal="true"
            aria-label="기술 질문하기"
            onClick={e => e.stopPropagation()}
          >
            <div className="lf-p12-mdl-h">
              <span className="lf-p12-tile"><AdminIcon name="wrench" size={18} /></span>
              <h2 className="lf-p12-mdl-t">기술 질문하기</h2>
              <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={() => setShowWrite(false)}>
                <AdminIcon name="x" size={20} />
              </button>
            </div>

            <div className="lf-p12-mdl-b">
              {/* 제조사 선택 */}
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">제조사 선택 <span className="lf-p12-req">*</span></span>
                <div className="lf-p12-optgrid c2">
                  {BRANDS.map(brand => (
                    <button
                      key={brand.id}
                      type="button"
                      className="lf-p12-opt is-brandopt"
                      aria-pressed={form.brand === brand.id}
                      onClick={() => setForm(f => ({ ...f, brand: brand.id, customBrandName: '' }))}
                    >
                      <BrandRing brand={brand.id} size={16} />
                      <span style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>{brand.full}</span>
                      {form.brand === brand.id && <AdminIcon name="check" size={15} />}
                    </button>
                  ))}
                </div>
              </div>

              {form.brand === 'other' && (
                <div className="lf-p12-fld">
                  <label className="lf-p12-flabel" htmlFor="qfCustom">
                    제조사명 <span className="lf-p12-req">*</span>
                  </label>
                  <input
                    id="qfCustom"
                    className="lf-p12-inp"
                    type="text"
                    value={form.customBrandName}
                    onChange={e => setForm(f => ({ ...f, customBrandName: e.target.value }))}
                    placeholder="예: 금성엘리베이터, 예스코 등"
                  />
                </div>
              )}

              {/* 기종/모델명 */}
              {form.brand && (
                <div className="lf-p12-fld">
                  <label className="lf-p12-flabel" htmlFor="qfModel">
                    기종 / 모델명 <span className="lf-p12-muted" style={{ fontWeight: 600 }}>(선택사항)</span>
                  </label>
                  <input
                    id="qfModel"
                    className="lf-p12-inp"
                    type="text"
                    value={form.modelName}
                    onChange={e => setForm(f => ({ ...f, modelName: e.target.value }))}
                    placeholder={modelPlaceholder}
                  />
                </div>
              )}

              {/* 태그 */}
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">태그 선택</span>
                <div className="lf-p12-optgrid c3">
                  {TAGS.filter(t => t !== '전체').map(tag => (
                    <button
                      key={tag}
                      type="button"
                      className="lf-p12-opt"
                      aria-pressed={form.tag === tag}
                      onClick={() => setForm(f => ({ ...f, tag }))}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              {/* 제목 */}
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="qfTitle">
                  제목 <span className="lf-p12-req">*</span>
                </label>
                <input
                  id="qfTitle"
                  className="lf-p12-inp"
                  type="text"
                  value={form.title}
                  onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                  placeholder="예) 도어가 중간에서 멈추고 다시 열려요"
                />
              </div>

              {/* 내용 */}
              <div className="lf-p12-fld">
                <label className="lf-p12-flabel" htmlFor="qfContent">
                  상세 내용 <span className="lf-p12-req">*</span>
                </label>
                <textarea
                  id="qfContent"
                  className="lf-p12-ta"
                  rows={5}
                  value={form.content}
                  onChange={e => setForm(f => ({ ...f, content: e.target.value }))}
                  placeholder="증상, 발생 상황, 시도해본 방법 등 자세히 적어주세요"
                />
              </div>

              {/* 공개 범위 */}
              <div className="lf-p12-fld">
                <span className="lf-p12-flabel">공개 범위</span>
                <div className="lf-p12-optgrid c2">
                  <button
                    type="button"
                    className="lf-p12-opt"
                    aria-pressed={form.isPublic}
                    onClick={() => setForm(f => ({ ...f, isPublic: true }))}
                  >
                    <AdminIcon name="globe" size={15} />
                    <span>전체 공개</span>
                  </button>
                  <button
                    type="button"
                    className="lf-p12-opt"
                    aria-pressed={!form.isPublic}
                    onClick={() => setForm(f => ({ ...f, isPublic: false }))}
                  >
                    <AdminIcon name="lock" size={15} />
                    <span>우리 회사만</span>
                  </button>
                </div>
                <p className="lf-p12-fhint">
                  {form.isPublic
                    ? '모든 Pro 이상 구독자가 볼 수 있습니다'
                    : `${myCompanyName} 소속 멤버만 볼 수 있습니다`}
                </p>
              </div>
            </div>

            {/* 등록 버튼 */}
            <div className="lf-p12-mdl-f">
              <button type="button" className="lf-p12-b is-sec" onClick={() => setShowWrite(false)}>
                취소
              </button>
              <button
                type="button"
                className="lf-p12-b is-pri"
                style={{ flex: 2 }}
                onClick={submitQuestion}
                disabled={!canSubmitQuestion}
              >
                <AdminIcon name="check" size={16} />
                <span>{submitting ? '등록 중...' : '질문 등록하기'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 사유 입력 다이얼로그 (P1-1) ── */}
      {reasonDlg.node}
    </div>

    {/* 기존 앱 레이아웃(TabBar) — .lf-p12 스코프 밖에 둬 토큰·검수 범위 간섭 0 */}
    <TabBar active="qna" />
    </>
  );
}
