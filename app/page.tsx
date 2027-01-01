'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { fetchUserProfile, accountTypeOf } from '@/lib/account';
import { pickStartPage } from '@/lib/userPrefs';
import { superAdminConsoleTarget } from '@/lib/superAdminLanding';

/* ------------------------------------------------------------------
   LiftField 랜딩 A안 — B2B SaaS 프리미엄 쇼케이스형 (2027-01-01 · 74단계)
   - 시안: work/ui-audit/landing-upgrade-mockup/a.html (시안 리본 제외)
   - 기존 Supabase 세션 확인 · 헤더 라벨 · 리다이렉트 로직은 그대로 보존.
   - 스타일은 전부 app/globals-landing.css 의 `.lf-lp` 스코프 안에만 적용된다.
   - 화면 속 회사·현장·이름·금액은 모두 가상 예시 · 실제 화면은 개인정보 블러 처리.
   ------------------------------------------------------------------ */

type UserInfo = {
  uid: string;
  name?: string;
  role?: string;
  company_id?: string | null;
  company_display_name?: string | null;
  team?: string | null;
  super_admin?: boolean;
  account_type?: 'personal' | 'company';
  subscription?: { plan?: string } | null;
};

type AcctKind = 'company' | 'personal';
type AddonKey = 'attendance' | 'expense' | 'tbm' | 'duty';

const SLIDES = [
  {
    key: 'work', url: '/work', img: '/landing/a_dashboard.png',
    alt: '관리자 홈 — 이번 달 점검률과 미처리 고장, 팀별 현황 (가상 예시)',
    w: 1390, h: 1094, title: '관리자 홈', sub: '오늘 점검률 · 미처리 고장 · 팀별 현황',
  },
  {
    key: 'error', url: '/error-search', img: '/landing/shot_error_search.png',
    alt: '에러검색 — 코드 1007의 원인과 처리법 (개인정보 블러 처리)',
    w: 1600, h: 1150, title: '에러검색', sub: '1007 — 승강로 도어 인터록 스위치 접점 불량 · 먼저 확인',
  },
  {
    key: 'inspect', url: '/inspect', img: '/landing/shot_inspect.png',
    alt: '검사·일정 — 기한초과·30일 이내·90일 이내 D-day (개인정보 블러 처리)',
    w: 1600, h: 1150, title: '검사·일정', sub: '기한초과 7대 · 30일 이내 9대 · D-day 자동 계산',
  },
  {
    key: 'quote', url: '/quote', img: '/landing/a_quote_calc.png',
    alt: '견적서 — 자재·인건비·경비·이윤 자동 계산 (가상 예시)',
    w: 1794, h: 1132, title: '견적서', sub: '자재·인건비·경비·이윤 자동 계산 → A4 PDF',
  },
];

const CORE_TABS = [
  { key: 'fault', no: '01', label: '고장접수' },
  { key: 'inspection', no: '02', label: '점검·일정' },
  { key: 'inspect', no: '03', label: '검사·일정' },
  { key: 'material', no: '04', label: '자재신청' },
  { key: 'quote', no: '05', label: '견적서·서류' },
  { key: 'error', no: '06', label: '에러검색·매뉴얼' },
];

const ADDON_TABS: { key: AddonKey; no: string; label: string }[] = [
  { key: 'attendance', no: 'A1', label: '출퇴근' },
  { key: 'expense', no: 'A2', label: '현장경비' },
  { key: 'tbm', no: 'A3', label: 'TBM 일지' },
  { key: 'duty', no: 'A4', label: '근무표·숙직' },
];

const ADDONS: { key: AddonKey; icon: string; name: string; sub: string }[] = [
  { key: 'attendance', icon: '🕒', name: '출퇴근 관리', sub: 'GPS 200m · 직출/직퇴 · 지각 08:30' },
  { key: 'expense', icon: '🧾', name: '현장 경비·영수증', sub: '무료 OCR · 승인·반려 · 월별 정산' },
  { key: 'tbm', icon: '🛡️', name: 'TBM 안전일지', sub: '체크 5항목 · 손글씨 서명 · PDF' },
  { key: 'duty', icon: '📅', name: '근무표·숙직표', sub: '맞교대·대타 · 야간 자동 배정' },
];

const MENU_BASE = [
  { icon: '🏢', label: '팀별현장' },
  { icon: '📋', label: '점검' },
  { icon: '🔍', label: '검사' },
  { icon: '🔧', label: '고장접수' },
  { icon: '📦', label: '자재' },
  { icon: '💳', label: '견적서' },
  { icon: '📄', label: '각종서류' },
  { icon: '⚡', label: '에러검색' },
  { icon: '📖', label: '매뉴얼' },
  { icon: '👥', label: '팀원·연차' },
];

const FAQS = [
  {
    q: '컴퓨터를 잘 몰라도 쓸 수 있나요?',
    a: <>설치할 프로그램이 없습니다. 휴대폰이나 PC에서 <b>브라우저만 열면</b> 되고, 현장에서 자주 쓰는 버튼만 크게 배치했습니다. 폰 홈 화면에 추가하면 앱처럼 열립니다.</>,
  },
  {
    q: '혼자 일하는데도 쓸 수 있나요?',
    a: <>네. <b>‘개인으로 시작’</b>을 고르면 회사명·초대코드 없이 바로 쓸 수 있습니다. 내 현장과 호기만 보이는 작업 홈이라 화면이 단순합니다.</>,
  },
  {
    q: '무료 체험 기간과 요금은 어떻게 되나요?',
    a: <><b>개인 계정은 14일</b>, <b>회사 계정은 1개월(30일)</b> 동안 무료로 체험하고, 체험 기간에는 카드 등록이 없습니다. 체험 후 유료 구독으로 전환되며, 요금과 기간은 이용 유형·회사 규모에 맞춰 별도로 안내해 드립니다.</>,
  },
  {
    q: '우리 회사 현장 정보가 다른 회사에 보이지 않나요?',
    a: <>데이터는 <b>회사별로 완전히 분리</b>되어 있습니다(행 수준 보안, RLS). 다른 회사의 현장·금액·이름은 조회되지 않으며, AI 연동 키도 발급한 회사의 범위 안에서만 동작합니다.</>,
  },
  {
    q: '애드온(선택 옵션)은 꼭 켜야 하나요?',
    a: <>아니요. 출퇴근·현장 경비·TBM 일지·근무표는 <b>필요한 회사만 추가 요금으로 열어 드리는 유료 선택 옵션</b>입니다. 신청한 회사의 관리자·팀원 메뉴에 함께 나타나며, 기본 메뉴 10종은 모든 회사에 기본 포함됩니다. 요금은 회사 규모에 맞춰 별도로 안내해 드립니다. 원하는 전용 메뉴가 따로 있으면 맞춤 제작도 가능합니다(별도 협의).</>,
  },
  {
    q: 'AI 비서 연동 키는 무엇인가요?',
    a: <>AI 비서나 자동화 도구가 LiftField를 대신 조회·기록할 수 있게 하는 열쇠입니다. <b>관리자 키(lf_adm_)</b>와 <b>현장 키(lf_fld_)</b>가 있고, 실행 전 <b>미리보기 → 확정 → 되돌리기</b>로만 동작하며 모든 호출이 감사 기록에 남습니다.</>,
  },
  {
    q: '스마트폰(폴드7)에서도 잘 보이나요?',
    a: <>PC와 모바일을 같은 화면으로 지원합니다. 갤럭시 폴드7처럼 접고 펴는 기기(<b>접힘 344px ~ 펼침 728px</b>)에서도 가로 넘침 없이 동작합니다.</>,
  },
  {
    q: '쓰던 개인 기록을 회사로 옮길 수 있나요?',
    a: <>네. <b>설정 › 회사 합류</b>에서 초대코드를 넣고 ‘기록도 함께 옮기기’를 고르면 쌓아 둔 현장·기록을 그대로 회사 계정으로 옮길 수 있습니다. 빈 계정으로 합류할 수도 있습니다.</>,
  },
];

export default function HomePage() {
  const router = useRouter();
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // ── auth (동일 로직 계승) ──
  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        const { data: userData, accountType } = await fetchUserProfile(session.user.id, 'name, role, company_id, company_display_name, team, super_admin, subscription');

        if (userData) {
          // 개발자(super_admin) + 활성 대리접속 아님 → 운영자 전용 콘솔(/admin)로 바로 (대리접속 중이면 회사 화면 그대로)
          if (await superAdminConsoleTarget(userData as UserInfo)) {
            router.replace('/admin');
            return;
          }
          setUserInfo({ ...(userData as UserInfo), uid: session.user.id, account_type: accountType });

          // 개인 계정은 회사 랜딩 대신 개인 작업 홈으로 (설정된 기본 시작 화면이 있으면 그곳으로)
          if (accountType === 'personal') {
            router.push(pickStartPage('/work'));
            return;
          }

          if (userData.company_id && userData.role !== 'admin' && !userData.super_admin) {
            router.push(pickStartPage('/work'));
            return;
          }
          const subPlan = userData.subscription?.plan || 'trial';
          const hasCompany = userData.company_id && String(userData.company_id).trim() !== '';
          if (!hasCompany && (subPlan === 'pro' || subPlan === 'company')) {
            router.push('/setup');
            return;
          }
          // 설정 › 현장 편의 › 기본 시작 화면 (비어 있으면 기존처럼 랜딩 표시)
          const startPref = pickStartPage('');
          if (startPref) {
            router.push(startPref);
            return;
          }
        }
      }
      setAuthLoading(false);
    };
    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_OUT') {
        setUserInfo(null);
        setAuthLoading(false);
      }
      if (event === 'SIGNED_IN' && session) {
        const { data: userData, accountType } = await fetchUserProfile(session.user.id, 'name, role, company_id, company_display_name, team, super_admin, subscription');

        if (userData) {
          // 개발자(super_admin) + 활성 대리접속 아님 → 운영자 전용 콘솔(/admin)로 바로
          if (await superAdminConsoleTarget(userData as UserInfo)) {
            router.replace('/admin');
            setAuthLoading(false);
            return;
          }
          setUserInfo({ ...(userData as UserInfo), uid: session.user.id, account_type: accountType });
          if (accountType === 'personal') {
            router.push(pickStartPage('/work'));
            setAuthLoading(false);
            return;
          }
          const subPlan = userData.subscription?.plan || 'trial';
          const hasCompany = userData.company_id && String(userData.company_id).trim() !== '';
          if (!hasCompany && (subPlan === 'pro' || subPlan === 'company')) {
            router.push('/setup');
          } else {
            const startPref = pickStartPage('');
            if (startPref) router.push(startPref);
          }
        }
        setAuthLoading(false);
      }
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasCompany = !!(userInfo?.company_id && String(userInfo.company_id).trim() !== '');
  const isSuperAdmin = userInfo?.super_admin === true;
  const isAdmin = userInfo?.role === 'admin';
  const isPersonal = accountTypeOf(userInfo) === 'personal';

  const handleLogout = useCallback(async () => {
    await supabase.auth.signOut();
    setUserInfo(null);
  }, []);

  // 헤더 라벨(기존 규칙 유지): SuperAdmin / 개인 / 회사명·팀 / Pro / 체험판
  const roleLabel = isSuperAdmin
    ? 'SuperAdmin'
    : isPersonal
      ? '개인'
      : hasCompany && userInfo?.company_display_name
        ? `${userInfo.company_display_name}${userInfo.team ? ` · ${userInfo.team}` : ''}`
        : hasCompany ? 'Pro' : '체험판';

  const goHome = useCallback(() => {
    if ((hasCompany && isAdmin) || isSuperAdmin) router.push('/dashboard');
    else router.push('/work');
  }, [router, hasCompany, isAdmin, isSuperAdmin]);
  const homeLabel = (hasCompany && isAdmin) || isSuperAdmin ? '관리자 홈' : '작업 홈';

  // ── 1) 히어로 개인/회사 토글 ──
  const [acct, setAcct] = useState<AcctKind>('company');
  const startNote = acct === 'company'
    ? (<>회사 계정 — <b>1개월(30일) 무료 체험</b> · 카드 등록 없음 → 유료 구독 · 관리자 가입 후 팀원 초대</>)
    : (<>개인 계정 — <b>14일 무료 체험</b> · 카드 등록 없음 → 유료 구독 · 회사명·초대코드 없이 바로 시작</>);

  // ── 2) 히어로 프리뷰 — 4개 화면 자동 순환 + 점 클릭 (hover 정지) ──
  const [slide, setSlide] = useState(0);
  const slideRef = useRef(0);
  const slideTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const reducedRef = useRef(false);
  const stopAuto = useCallback(() => {
    if (slideTimer.current) {
      clearInterval(slideTimer.current);
      slideTimer.current = null;
    }
  }, []);
  const startAuto = useCallback(() => {
    stopAuto();
    if (reducedRef.current) return;
    slideTimer.current = setInterval(() => {
      const next = (slideRef.current + 1) % SLIDES.length;
      slideRef.current = next;
      setSlide(next);
    }, 3400);
  }, [stopAuto]);
  const goSlide = useCallback((i: number) => {
    const next = ((i % SLIDES.length) + SLIDES.length) % SLIDES.length;
    slideRef.current = next;
    setSlide(next);
  }, []);
  useEffect(() => {
    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* noop */ }
    reducedRef.current = reduce;
    if (!reduce) startAuto();
    return () => stopAuto();
  }, [startAuto, stopAuto]);

  // ── 3) 기능 탭 (핵심 6 + 애드온 4) ──
  const [activeTab, setActiveTab] = useState('fault');
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const group = e.currentTarget.parentElement;
    if (!group) return;
    const list = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const i = list.indexOf(e.currentTarget);
    const n = list.length;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % n;
    else if (e.key === 'ArrowLeft') next = (i - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next < 0) return;
    e.preventDefault();
    list[next].focus();
    const k = list[next].getAttribute('data-key');
    if (k) setActiveTab(k);
  };

  // ── 4) 애드온 ON/OFF 미니 데모 ──
  const [addonOn, setAddonOn] = useState<Record<AddonKey, boolean>>({ attendance: false, expense: false, tbm: false, duty: false });
  const [flashAddon, setFlashAddon] = useState<AddonKey | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);
  const toggleAddon = (k: AddonKey) => {
    const nextVal = !addonOn[k];
    setAddonOn({ ...addonOn, [k]: nextVal });
    if (nextVal) {
      setFlashAddon(k);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashAddon(null), 800);
    }
  };
  const onAddons = ADDONS.filter((a) => addonOn[a.key]);
  const menuCount = 10 + onAddons.length;

  // ── 5) FAQ 아코디언 ──
  const [openFaq, setOpenFaq] = useState<Record<number, boolean>>({});
  const toggleFaq = (i: number) => setOpenFaq((prev) => ({ ...prev, [i]: !prev[i] }));

  // ── 6) 모바일 메뉴 ──
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="lf-lp">
      {/* ─────────── HEADER ─────────── */}
      <header className="a-nav" id="aNav">
        <div className="wrap a-nav-in">
          <Link className="a-brand" href="/" aria-label="LiftField 홈 (맨 위로)">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/lf-logo.png" alt="" width={32} height={32} />
            <b>LiftField</b>
          </Link>
          <nav className="a-links" aria-label="주요 메뉴">
            <a href="#features">주요 기능</a>
            <a href="#addons">애드온</a>
            <a href="#plans">개인 · 회사</a>
            <a href="#trust">보안 · AI 연동</a>
            <a href="#faq">자주 묻는 질문</a>
          </nav>
          <div className="a-cta">
            {!authLoading && userInfo ? (
              <>
                <div className="nav-user">
                  <b>{userInfo.name} 님</b>
                  <span>{roleLabel}</span>
                </div>
                <button type="button" className="a-user-btn" onClick={goHome}>{homeLabel}</button>
                <button type="button" className="a-user-logout" onClick={handleLogout}>로그아웃</button>
              </>
            ) : (
              <>
                <Link className="a-login" href="/login">로그인</Link>
                <Link className="a-nav-btn a-nav-btn--p" href="/signup?type=personal">개인으로 시작</Link>
                <Link className="a-nav-btn a-nav-btn--c" href="/signup?type=company">회사로 시작</Link>
              </>
            )}
            <button type="button" className="a-burger" id="aBurger" aria-label={menuOpen ? '메뉴 닫기' : '메뉴 열기'} aria-expanded={menuOpen} aria-controls="aMnav" onClick={() => setMenuOpen((v) => !v)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
          </div>
        </div>
        <div className={`a-mnav${menuOpen ? ' is-open' : ''}`} id="aMnav">
          <a className="ml" href="#features" onClick={closeMenu}>주요 기능</a>
          <a className="ml" href="#addons" onClick={closeMenu}>애드온(선택 옵션)</a>
          <a className="ml" href="#plans" onClick={closeMenu}>개인 · 회사</a>
          <a className="ml" href="#trust" onClick={closeMenu}>보안 · AI 연동</a>
          <a className="ml" href="#join" onClick={closeMenu}>초대코드 합류</a>
          <a className="ml" href="#faq" onClick={closeMenu}>자주 묻는 질문</a>
          {!authLoading && userInfo ? (
            <>
              <div className="mbtns">
                <button type="button" className="mc" onClick={() => { closeMenu(); goHome(); }}>{homeLabel}</button>
                <button type="button" className="mp" onClick={() => { closeMenu(); handleLogout(); }}>로그아웃</button>
              </div>
              <span className="mlogin" style={{ display: 'flex' }}>{userInfo.name} 님 · {roleLabel}</span>
            </>
          ) : (
            <>
              <div className="mbtns">
                <Link className="mp" href="/signup?type=personal" onClick={closeMenu}>개인으로 시작</Link>
                <Link className="mc" href="/signup?type=company" onClick={closeMenu}>회사로 시작</Link>
              </div>
              <Link className="mlogin" href="/login" onClick={closeMenu}>로그인</Link>
            </>
          )}
        </div>
      </header>

      <main id="top">
        {/* ─────────── HERO ─────────── */}
        <section className="a-hero">
          <div className="wrap a-hero-in">
            <div className="a-hero-copy">
              <span className="a-eyebrow"><i aria-hidden="true" />현장 20년차가 만든 승강기 업무 자동화 플랫폼</span>
              <h1>
                <span className="l">고장접수부터 견적서까지,</span>
                <span className="l">승강기 현장을 <em>한 화면</em>에.</span>
              </h1>
              <p className="a-lead">종이 점검표·엑셀·카톡·밴드에 흩어져 있던 승강기 업무를 하나로 모았습니다. <b>2시간 넘긴 고장은 자동으로 ‘미처리콜’</b>에 잡히고, 검사일·자재·견적서까지 이 화면에서 끝납니다. 설치 없이 브라우저에서 바로.</p>

              <div className="a-start" id="aStart" data-acct={acct}>
                <div className="a-seg" role="radiogroup" aria-label="계정 유형 선택">
                  <button type="button" role="radio" aria-checked={acct === 'company'} data-acct="company" onClick={() => setAcct('company')}>🏢 회사로 시작</button>
                  <button type="button" role="radio" aria-checked={acct === 'personal'} data-acct="personal" onClick={() => setAcct('personal')}>👤 개인으로 시작</button>
                </div>
                <div className="a-oauth">
                  <Link className="ob ob-kakao" data-provider="kakao" href={`/signup?type=${acct}`}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#191600" d="M12 3.2c-5.1 0-9.2 3.3-9.2 7.4 0 2.6 1.7 4.9 4.3 6.2l-1.1 4c-.1.4.3.7.6.4l4.6-3c.3 0 .5.1.8.1 5.1 0 9.2-3.3 9.2-7.4S17.1 3.2 12 3.2z" /></svg>카카오로 시작
                  </Link>
                  <Link className="ob ob-google" data-provider="google" href={`/signup?type=${acct}`}>
                    <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>Google로 시작
                  </Link>
                  <Link className="ob ob-email" data-provider="email" href={`/signup?type=${acct}`}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 7l8.5 6 8.5-6" /></svg>이메일로 시작
                  </Link>
                </div>
                <div className="a-start-row">
                  <p className="a-start-note" id="aStartNote">{startNote}</p>
                  <Link className="a-start-login" href="/login">이미 계정이 있으면 로그인 →</Link>
                </div>
              </div>

              <ul className="a-chips">
                <li><Check w={3} />설치 없이 브라우저</li>
                <li><Check w={3} />PC · 모바일(폴드7) 동시 지원</li>
                <li><Check w={3} />회사별 데이터 완전 분리</li>
                <li><Check w={3} />AI 비서 연동 키</li>
              </ul>
            </div>

            <div className="a-stage" id="aStage" onMouseEnter={stopAuto} onMouseLeave={startAuto}>
              <div className="a-frame">
                <div className="a-pc" role="img" aria-label="LiftField 실제 화면 미리보기 — 관리자 홈, 에러검색, 검사·일정, 견적서가 자동으로 바뀝니다">
                  <div className="a-pcbar">
                    <span className="a-pcdots" aria-hidden="true"><i /><i /><i /></span>
                    <span className="a-live" aria-hidden="true"><i />LIVE</span>
                    <span className="a-pcurl" id="aUrl">liftfield.co.kr{SLIDES[slide].url}</span>
                  </div>
                  <div className="a-pcbody">
                    {SLIDES.map((s, k) => (
                      <div key={s.key} className={`a-slide${k === slide ? ' is-on' : ''}`} data-url={s.url}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={s.img} alt={s.alt} width={s.w} height={s.h}
                          loading={k === 0 ? 'eager' : 'lazy'}
                          fetchPriority={k === 0 ? 'high' : undefined} />
                        <div className="a-slidecap"><b>{s.title}</b><span>{s.sub}</span></div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="a-phone">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/landing/shot_error_mobile.png" alt="휴대폰에서 연 LiftField 에러검색 화면 (개인정보 블러 처리)" width={688} height={1480} fetchPriority="high" />
                </div>

                <div className="a-fcard a-fcard--a">
                  <span className="fi" aria-hidden="true">🔧</span>
                  <span><b>새 고장접수 · 1팀 푸시</b><span>한빛타워 101동 1호기 · 도어 안 닫힘</span></span>
                </div>
                <div className="a-fcard a-fcard--b">
                  <span className="fi" aria-hidden="true">⏱</span>
                  <span><b>2시간 미처리콜 <em>1건</em></b><span>3시간 42분 경과 · 완료 처리 전</span></span>
                </div>
              </div>
              <div className="a-slidedots" aria-label="미리보기 화면 선택">
                {SLIDES.map((s, k) => (
                  <button
                    key={s.key}
                    type="button"
                    className={k === slide ? 'is-on' : ''}
                    aria-label={`${k + 1}번 화면 — ${s.title}`}
                    aria-pressed={k === slide}
                    onClick={() => { goSlide(k); stopAuto(); }}
                  />
                ))}
              </div>
              <p className="a-stage-note mocknote mocknote--ondark">
                <Lock />
                화면 속 회사·현장·이름·금액은 모두 가상 예시입니다. 실제 서비스 화면은 개인정보를 블러 처리했습니다.
              </p>
            </div>
          </div>
        </section>

        {/* ─────────── 핵심 숫자 띠 ─────────── */}
        <section className="a-stats" aria-label="LiftField 핵심 숫자">
          <div className="wrap a-stats-grid">
            <div className="a-stat"><b>20년<small>+</small></b><span>승강기 현장 경력</span></div>
            <div className="a-stat"><b>124<small>개 기종</small></b><span>9개 제조사 매뉴얼·에러코드 수록</span></div>
            <div className="a-stat"><b>2시간</b><span>넘긴 고장은 미처리콜로 자동 표시</span></div>
            <div className="a-stat"><b>10<small>종 + 선택 옵션 4종</small></b><span>기본 포함 10종 · 선택 옵션은 추가 요금(별도 안내)</span></div>
            <div className="a-stat"><b>14일 · 1개월</b><span>개인 14일 · 회사 1개월 무료 체험(카드 등록 없음)</span></div>
          </div>
        </section>

        {/* ─────────── 기능 쇼케이스 (탭 10) ─────────── */}
        <section id="features" className="a-feat">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker">주요 기능 10</div>
              <h2>현장에서 자주 쓰는 <em>핵심 6가지</em>와,<br />필요한 회사만 추가하는 <em>선택 옵션 4가지</em>.</h2>
              <p>탭을 누르면 실제 화면이 바로 바뀝니다. 애드온 4종은 신청한 회사에만 추가 요금으로 열어 드리는 유료 선택 옵션입니다. 모든 화면은 가상 예시이며, 실제 서비스 화면은 현장명·금액·이름을 블러 처리했습니다.</p>
            </div>

            <div className="a-tabs">
              <div className="a-tg">
                <div className="a-tgl">핵심 기능 <b>6</b></div>
                <div className="a-tgbtns" role="tablist" aria-label="핵심 기능 6">
                  {CORE_TABS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      className="a-tab"
                      role="tab"
                      id={`tab-${t.key}`}
                      aria-selected={activeTab === t.key}
                      aria-controls={`panel-${t.key}`}
                      data-key={t.key}
                      tabIndex={activeTab === t.key ? 0 : -1}
                      onClick={() => setActiveTab(t.key)}
                      onKeyDown={onTabKeyDown}
                    ><i>{t.no}</i>{t.label}</button>
                  ))}
                </div>
              </div>
              <div className="a-tg">
                <div className="a-tgl">선택 옵션 <b>4</b> <em>추가 요금 · 별도 안내</em></div>
                <div className="a-tgbtns" role="tablist" aria-label="선택 옵션(애드온) 4종">
                  {ADDON_TABS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      className="a-tab a-tab--addon"
                      role="tab"
                      id={`tab-${t.key}`}
                      aria-selected={activeTab === t.key}
                      aria-controls={`panel-${t.key}`}
                      data-key={t.key}
                      tabIndex={activeTab === t.key ? 0 : -1}
                      onClick={() => setActiveTab(t.key)}
                      onKeyDown={onTabKeyDown}
                    ><i>{t.no}</i>{t.label}</button>
                  ))}
                </div>
              </div>
            </div>

            <div className="a-panels">

              {/* 01 고장접수 */}
              <article className={`a-panel${activeTab === 'fault' ? ' is-on' : ''}`} role="tabpanel" id="panel-fault" aria-labelledby="tab-fault" data-key="fault">
                <div className="a-pvis">
                  <div className="a-vis a-vis--duo">
                    <figure className="a-vph a-vph--a">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/t_fault_quick.png" alt="고장접수 한 줄 빠른 접수 화면 — 카톡 문장을 붙여넣으면 현장·호기·증상이 자동으로 채워집니다" width={780} height={1212} loading="lazy" /></figure>
                    <figure className="a-vph a-vph--b">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/t_fault_unhandled.png" alt="미처리콜 화면 — 접수 후 2시간이 지난 고장이 경과 시간과 함께 표시됩니다" width={780} height={628} loading="lazy" /></figure>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 01 · 고장접수</span>
                  <h3>접수는 한 줄로, 2시간 넘긴 고장은 자동으로 ‘미처리콜’.</h3>
                  <p className="a-pdesc">카톡·밴드에 올라온 고장 문장을 그대로 붙여넣으면 현장·호기·증상이 자동으로 나뉩니다. 접수 즉시 담당 팀 전원에게 알림이 가고, 2시간이 지나도록 완료되지 않은 건은 ‘미처리콜’로 따로 모아 보여 줍니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>한 줄 빠른 접수</b> — “한빛타워 101동 1호기 도어 안 닫힘 010-0000-1234”를 붙여넣으면 현장·호기·증상·연락처가 자동으로 채워집니다.</span></li>
                    <li><Check /><span><b>담당 팀 전원에게 즉시 푸시</b> — 담당자를 고르지 않으면 팀 전체에 한 번에 발송합니다.</span></li>
                    <li><Check /><span><b>2시간 미처리콜</b> — 접수 후 120분이 지나면 경과 시간과 함께 빨간 배지로 자동 표시되고, 완료하면 바로 빠집니다.</span></li>
                    <li><Check /><span>고장 이력은 <b>현장·호기 타임라인</b>에 그대로 쌓이고, 고장 관리 목록을 PDF로 저장할 수 있습니다.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>한 줄 빠른 접수</span><span>팀 전원 푸시</span><span>120분 미처리콜</span><span>PDF 저장</span></div>
                </div>
              </article>

              {/* 02 점검·일정 */}
              <article className={`a-panel${activeTab === 'inspection' ? ' is-on' : ''}`} role="tabpanel" id="panel-inspection" aria-labelledby="tab-inspection" data-key="inspection">
                <div className="a-pvis">
                  <div className="a-vis a-vis-pad">
                    <span className="a-vtag">월간 캘린더</span>
                    <div className="a-vwide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/shot_schedule.png" alt="점검·일정 — 월간 캘린더에 점검·검사·공사 일정과 공휴일 표시 (개인정보 블러 처리)" width={1600} height={1150} loading="lazy" /></div>
                    <div className="a-vinlay">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/t_inspection.png" alt="점검 일정 목록 — 오늘 점검과 검사원 (가상 예시)" width={780} height={1068} loading="lazy" /></div>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 02 · 점검·일정</span>
                  <h3>한 달 점검을 캘린더 하나로. 주말·공휴일까지 색으로 구분.</h3>
                  <p className="a-pdesc">반복 점검·검사·공사 일정을 월간 캘린더에 모았습니다. 오늘 할 일과 다가오는 일정을 자동으로 정리하고, 주말과 법정공휴일은 색으로 구분해 헷갈리지 않습니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>월간 캘린더 · 목록 보기</b> 전환 — 점검·검사·공사·기타를 자동으로 집계합니다.</span></li>
                    <li><Check /><span><b>오늘 일정과 다가오는 일정</b>을 자동으로 모아 보여 줍니다.</span></li>
                    <li><Check /><span><b>주말 · 법정공휴일 색 구분</b> — 12월 25일 성탄절처럼 공휴일을 캘린더에 함께 표시합니다.</span></li>
                    <li><Check /><span>팀별·전체 일정 전환, 호기별 완료 체크와 <b>이번 달 점검률</b>.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>월간 캘린더</span><span>주말·공휴일 표시</span><span>오늘 일정</span><span>팀별 전환</span></div>
                </div>
              </article>

              {/* 03 검사·일정 */}
              <article className={`a-panel${activeTab === 'inspect' ? ' is-on' : ''}`} role="tabpanel" id="panel-inspect" aria-labelledby="tab-inspect" data-key="inspect">
                <div className="a-pvis">
                  <div className="a-vis a-vis-pad">
                    <span className="a-vtag">D-day 정렬</span>
                    <div className="a-vwide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/shot_inspect.png" alt="검사·일정 — 국가검사 예정 호기를 기한초과·D-day로 정리한 화면 (개인정보 블러 처리)" width={1600} height={1150} loading="lazy" /></div>
                    <div className="a-vinlay">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/t_work.png" alt="작업 홈 상단의 검사일정 D-3 ~ 오늘 알림 (가상 예시)" width={780} height={1338} loading="lazy" /></div>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 03 · 검사·일정</span>
                  <h3>국가 검사일정을 D-day로. 기한이 지난 호기부터 먼저 보입니다.</h3>
                  <p className="a-pdesc">국가승강기정보센터 검사일정을 불러와 현장별·호기별로 정리합니다. 기한초과·30일 이내·90일 이내로 나눠 보여 주고, D-3·D-1·당일 아침에 앱과 기기 알림으로 알려 드립니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>국가승강기정보센터 검사일정 동기화</b> — 검사 예정 호기의 D-day를 자동으로 계산합니다.</span></li>
                    <li><Check /><span><b>기한초과 · 30일 이내 · 90일 이내</b> 세 구역으로 나눠 급한 호기부터 보입니다.</span></li>
                    <li><Check /><span><b>D-3 · D-1 · 당일 아침</b> 앱 알림과 기기 알림(웹 푸시)으로 놓치지 않게.</span></li>
                    <li><Check /><span>검사원 지정, 지적사항·<b>조건부합격 유효기간</b> 추적, 합격증 보관까지.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>정보센터 동기화</span><span>D-day</span><span>D-3·D-1·당일 알림</span><span>지적사항</span></div>
                </div>
              </article>

              {/* 04 자재신청 */}
              <article className={`a-panel${activeTab === 'material' ? ' is-on' : ''}`} role="tabpanel" id="panel-material" aria-labelledby="tab-material" data-key="material">
                <div className="a-pvis">
                  <div className="a-vis a-vis-pad">
                    <span className="a-vtag">신청 → 접수 → 수령 → 교체완료</span>
                    <div className="a-vwide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/shot_material.png" alt="자재신청 관리 — 신청중·접수·수령·교체완료·반려 현황 (개인정보 블러 처리)" width={1600} height={1150} loading="lazy" /></div>
                    <div className="a-vinlay">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/a_material.png" alt="자재신청 카드 — 신청·접수(분출)·수령·교체완료 4단계 (가상 예시)" width={674} height={752} loading="lazy" /></div>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 04 · 자재신청</span>
                  <h3>현장에서 사진으로 신청하고, 교체완료까지 4단계로 따라갑니다.</h3>
                  <p className="a-pdesc">현장에서 필요한 자재를 사진과 함께 신청하면 신청 → 접수(분출) → 수령 → 교체완료 4단계로 상태가 이어집니다. 미완료 건은 팀별로 모아 볼 수 있습니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>현장 폰에서 사진 첨부</b>로 바로 신청 — 현장·호기·수량을 골라 접수합니다.</span></li>
                    <li><Check /><span><b>신청 → 접수(분출) → 수령 → 교체완료</b> 4단계 추적 · 반려 사유 기록.</span></li>
                    <li><Check /><span><b>미완료 건 팀별 추적</b> — 월별 신청·접수·수령·교체완료·반려를 한 화면에.</span></li>
                    <li><Check /><span>교체완료는 <b>호기 이력에 자동 연결</b> — 자재교체 내역 PDF 저장.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>사진 첨부 신청</span><span>4단계 추적</span><span>팀별 미완료</span><span>호기 이력 연결</span></div>
                </div>
              </article>

              {/* 05 견적서·각종서류 */}
              <article className={`a-panel${activeTab === 'quote' ? ' is-on' : ''}`} role="tabpanel" id="panel-quote" aria-labelledby="tab-quote" data-key="quote">
                <div className="a-pvis">
                  <div className="a-vis a-vis-pad">
                    <span className="a-vtag">A4 견적서 PDF</span>
                    <div className="a-vwide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/shot_quote.png" alt="견적서 PDF 미리보기 — 표준 A4 양식 (개인정보 블러 처리)" width={1600} height={1125} loading="lazy" /></div>
                    <div className="a-vinlay a-vinlay--wide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/a_hometax_excel.png" alt="홈택스 전자세금계산서 일괄발급 양식 엑셀 미리보기 (가상 예시)" width={1960} height={1322} loading="lazy" /></div>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 05 · 견적서·각종서류</span>
                  <h3>자재·인건비·경비·이윤을 자동 계산해 A4 견적서 PDF까지.</h3>
                  <p className="a-pdesc">품목과 수량만 넣으면 자재비·인건비·경비·기업이윤을 정해진 비율로 계산하고, 1,000원 미만은 버림 절사합니다. 회사 정보와 직인이 들어간 표준 A4 견적서를 PDF로 바로 뽑고, 홈택스 전자세금계산서 일괄발급용 엑셀도 원클릭입니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>자재비 · 인건비 · 경비(12%) · 기업이윤(10%)</b> 자동 계산 · 비율은 설정에서 변경.</span></li>
                    <li><Check /><span><b>합계금액 1,000원 미만 버림 절사</b> — 문서 표기와 같은 규칙으로 계산합니다.</span></li>
                    <li><Check /><span>회사 정보·직인이 들어간 <b>A4 견적서 PDF</b> · 승인 후 계산서 발급 상태 관리.</span></li>
                    <li><Check /><span><b>홈택스 일괄발급 양식 엑셀</b> 미리보기 → 다운로드 · 현장 사진으로 <b>소견서 등 각종서류 PDF</b>.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>자동 계산·절사</span><span>A4 PDF</span><span>홈택스 엑셀</span><span>소견서·각종서류</span></div>
                </div>
              </article>

              {/* 06 에러검색·매뉴얼 */}
              <article className={`a-panel${activeTab === 'error' ? ' is-on' : ''}`} role="tabpanel" id="panel-error" aria-labelledby="tab-error" data-key="error">
                <div className="a-pvis">
                  <div className="a-vis a-vis-pad">
                    <span className="a-vtag">에러코드 2,670건</span>
                    <div className="a-vwide">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/shot_error_search.png" alt="에러검색 — 코드 1007의 원인·처리법·먼저 확인 카드 (개인정보 블러 처리)" width={1600} height={1150} loading="lazy" /></div>
                    <div className="a-vinlay">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/t_error_search.png" alt="모바일 에러검색 — 증상으로 검색한 결과 (가상 예시)" width={780} height={926} loading="lazy" /></div>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge">핵심 06 · 에러검색·매뉴얼</span>
                  <h3>고장 코드를 넣으면 원인과 처리법이 먼저 보입니다.</h3>
                  <p className="a-pdesc">9개 제조사 124개 기종 매뉴얼에서 에러코드 2,670건을 찾습니다. ‘먼저 확인’ 카드가 가장 흔한 원인과 현장 조치를 보여 주고, 안전라인 점퍼 매뉴얼은 현장에서 위치 사진을 크게 펴 봅니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>코드 검색(1007) · 증상 검색(도어 접점)</b> 모두 지원 — 제조사·모델로 좁혀 볼 수 있습니다.</span></li>
                    <li><Check /><span><b>먼저 확인</b> — “38건 중 27건(71%) 승강로 도어 인터록 스위치 접점 불량”처럼 빈도와 조치를 요약합니다.</span></li>
                    <li><Check /><span><b>원인 · 처리법 · 체크포인트</b>, 재발 시 교체 권장까지 함께 안내합니다.</span></li>
                    <li><Check /><span><b>9개 제조사 124개 기종</b> · 안전라인 점퍼 매뉴얼 위치 사진 확대.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>9개 제조사 · 124기종</span><span>에러코드 2,670건</span><span>먼저 확인 카드</span><span>점퍼 매뉴얼</span></div>
                </div>
              </article>

              {/* A1 출퇴근 */}
              <article className={`a-panel${activeTab === 'attendance' ? ' is-on' : ''}`} role="tabpanel" id="panel-attendance" aria-labelledby="tab-attendance" data-key="attendance">
                <div className="a-pvis">
                  <div className="a-vis a-vis--duo">
                    <figure className="a-vph a-vph--a">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/addon_attendance.png" alt="출퇴근 관리 — GPS 200m 반경 안에서 출근 기록, 직출·직퇴, 최근 7일 기록 (가상 예시)" width={780} height={1132} loading="lazy" /></figure>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge a-pbadge--addon">애드온 A1 · 출퇴근 관리 · 선택 옵션(추가 요금)</span>
                  <h3>현장 반경 200m 안에서 찍힌 출퇴근만 인정합니다.</h3>
                  <p className="a-pdesc">출근 버튼 한 번이면 GPS로 위치를 확인해 기록합니다. 현장 밖에서 출발하면 ‘직출’, 일을 마치고 다른 곳에서 마치면 ‘직퇴’로 한 번에 남습니다. 기준 시각 08:30을 넘기면 지각으로 자동 판정합니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>현장 반경 200m 이내 → 정상 · 밖 → 확인 필요</b> — 거리와 함께 표시합니다.</span></li>
                    <li><Check /><span><b>직출·직퇴 한 번에</b> — 외근은 현장 이름과 거리로 기록합니다.</span></li>
                    <li><Check /><span><b>기준 시각 08:30 지각 자동 판정</b> · 연차·휴가 자동 연동.</span></li>
                    <li><Check /><span>관리자: 팀별 일별·월별 현황, 위치를 누르면 <b>미니 지도 핀</b>, CSV 다운로드.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>GPS 200m</span><span>직출·직퇴</span><span>지각 08:30</span><span>지도 핀</span></div>
                </div>
              </article>

              {/* A2 현장 경비·영수증 */}
              <article className={`a-panel${activeTab === 'expense' ? ' is-on' : ''}`} role="tabpanel" id="panel-expense" aria-labelledby="tab-expense" data-key="expense">
                <div className="a-pvis">
                  <div className="a-vis a-vis--duo">
                    <figure className="a-vph a-vph--a">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/addon_expense.png" alt="현장 경비·영수증 — 영수증 무료 OCR 자동 인식과 청구 내역 (가상 예시)" width={780} height={1090} loading="lazy" /></figure>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge a-pbadge--addon">애드온 A2 · 현장 경비·영수증 · 선택 옵션(추가 요금)</span>
                  <h3>영수증 사진 한 장, 무료 OCR이 날짜·항목·금액을 읽습니다.</h3>
                  <p className="a-pdesc">현장에서 쓴 주차비·소모품·식대를 영수증 사진으로 청구합니다. 글자는 기기 안에서만 읽습니다 — 서버로 보내지 않습니다. 승인·반려와 월별 정산까지 관리자가 한 화면에서 처리합니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>영수증 자동 인식</b> — 날짜·항목·금액을 무료 OCR로 채워 넣습니다.</span></li>
                    <li><Check /><span><b>기기 안에서만 읽습니다</b> · 서버 전송 0.</span></li>
                    <li><Check /><span>현장·호기 연결, 메모 첨부 · <b>직원별 청구 내역</b>.</span></li>
                    <li><Check /><span><b>승인·반려와 월별 정산 엑셀</b> — 이번 달 청구·승인·대기 합계.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>무료 OCR</span><span>기기 안 인식</span><span>승인·반려</span><span>월별 정산</span></div>
                </div>
              </article>

              {/* A3 TBM 안전일지 */}
              <article className={`a-panel${activeTab === 'tbm' ? ' is-on' : ''}`} role="tabpanel" id="panel-tbm" aria-labelledby="tab-tbm" data-key="tbm">
                <div className="a-pvis">
                  <div className="a-vis a-vis--duo">
                    <figure className="a-vph a-vph--a">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/addon_tbm.png" alt="TBM 안전일지 — 안전 체크리스트 5항목, 현장 사진, 손글씨 서명 (가상 예시)" width={780} height={1124} loading="lazy" /></figure>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge a-pbadge--addon">애드온 A3 · TBM 안전일지 · 선택 옵션(추가 요금)</span>
                  <h3>TBM 일지와 손글씨 서명, 점검용 PDF까지 한 번에.</h3>
                  <p className="a-pdesc">작업 전 안전 체크리스트 5항목을 확인하고, 현장 사진과 참석자 손글씨 서명을 받아 TBM 일지를 남깁니다. 미서명·사진 누락 건은 따로 표시됩니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>안전 체크리스트 5항목</b> — 개인보호구 · 전원 차단(LOTO) · 추락 방지 · 작업 구역 통제 · 위험요소 공유.</span></li>
                    <li><Check /><span><b>현장 사진 첨부 · 참석자 손글씨 서명</b>.</span></li>
                    <li><Check /><span><b>완료 · 미서명 · 사진 누락</b> 상태를 자동으로 표시합니다.</span></li>
                    <li><Check /><span>보관·점검용 <b>TBM 일지 PDF</b>.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>체크 5항목</span><span>현장 사진</span><span>손글씨 서명</span><span>점검용 PDF</span></div>
                </div>
              </article>

              {/* A4 근무표·숙직표 */}
              <article className={`a-panel${activeTab === 'duty' ? ' is-on' : ''}`} role="tabpanel" id="panel-duty" aria-labelledby="tab-duty" data-key="duty">
                <div className="a-pvis">
                  <div className="a-vis a-vis--duo">
                    <figure className="a-vph a-vph--a">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/landing/addon_duty.png" alt="근무표·숙직표 — 오늘 숙직자, 이번 주 근무표, 맞교대·대타 요청 (가상 예시)" width={780} height={1024} loading="lazy" /></figure>
                  </div>
                </div>
                <div className="a-pinfo">
                  <span className="a-pbadge a-pbadge--addon">애드온 A4 · 근무표·숙직표 · 선택 옵션(추가 요금)</span>
                  <h3>맞교대·대타를 챙기고, 야간·주말 고장은 당직자에게 자동 배정.</h3>
                  <p className="a-pdesc">주간 근무표를 캘린더로 짜고 맞교대·대타 요청을 관리자 승인으로 처리합니다. 평일 근무시간(08:30~17:30) 밖과 주말·공휴일에 들어온 고장은 당직·숙직자에게 자동으로 배정됩니다.</p>
                  <ul className="a-pbul">
                    <li><Check /><span><b>주간 근무표 · 오늘 숙직자</b> · 이번 달 당직·숙직표 인쇄·PDF.</span></li>
                    <li><Check /><span><b>맞교대 · 대타 요청 → 관리자 승인</b> · 연차 충돌 자동 경고.</span></li>
                    <li><Check /><span><b>평일 08:30~17:30 밖 · 주말 · 공휴일</b>에 들어온 고장은 당직·숙직자에게 자동 배정.</span></li>
                    <li><Check /><span>오늘 숙직자는 팀원 화면에 바로 표시 — <b>터치 한 번에 전화</b>.</span></li>
                  </ul>
                  <div className="a-pmeta"><span>맞교대·대타</span><span>야간·주말 자동 배정</span><span>연차 충돌 경고</span><span>월간 PDF</span></div>
                </div>
              </article>

            </div>

            <div className="a-pfoot">
              <span className="a-pfoot-hint">탭을 눌러 다른 기능도 확인해 보세요 — 핵심 6종 + 선택 옵션 4종.</span>
              <span className="mocknote"><Lock />모든 화면은 가상 예시입니다 · 실제 화면은 개인정보 블러 처리</span>
            </div>
          </div>
        </section>

        {/* ─────────── 애드온 ON/OFF 체험 데모 ─────────── */}
        <section id="addons" className="a-adm">
          <div className="wrap">
            <div className="a-adm-grid">
              <div>
                <div className="sec-head">
                  <div className="kicker">선택 옵션 · 추가 요금</div>
                  <h2>쓰는 회사만 추가합니다.<br />기본 메뉴 10종 위에 <em>필요한 옵션만</em>.</h2>
                  <p>출퇴근·현장 경비·TBM 일지·근무표는 신청하신 회사에만 추가 요금으로 열어 드립니다. 열면 해당 회사의 관리자·팀원 메뉴에 함께 나타나며, 기본 메뉴 10종은 모든 회사에 기본 포함됩니다.</p>
                </div>
                <ul className="a-adm-notes">
                  <li><Check /><span><b>스위치 4개는 서로 독립</b> — 하나를 켜도 다른 옵션 상태는 그대로입니다.</span></li>
                  <li><Check /><span><b>1인 기사부터 수십 명 업체까지</b> 같은 구조 — 직원 이름 기준으로 배정·기록합니다.</span></li>
                  <li><Check /><span>옵션을 열면 <b>관리자·팀원 메뉴에 함께 반영</b>됩니다.</span></li>
                  <li><Check /><span><b>회사별 전용 메뉴 맞춤 제작</b> — 우리 회사만의 업무 흐름이 있으면 별도 협의로 제작해 해당 회사에만 열어 드립니다.</span></li>
                </ul>
                <span className="a-try"><i aria-hidden="true" />오른쪽 스위치로 미리 체험해 보세요</span>
              </div>

              <div className="a-demo" id="aDemo">
                <div className="a-demo-top">
                  <span className="a-demo-co"><i aria-hidden="true" />㈜한결엘리베이터 <em>· 가상 회사</em></span>
                  <span className="a-demo-cnt">전체 메뉴 <b id="aCount">{menuCount}</b>개</span>
                </div>
                <div className="a-demo-body">
                  <div className="a-sws">
                    {ADDONS.map((a) => (
                      <div className="a-swrow" key={a.key}>
                        <span className="a-swic" aria-hidden="true">{a.icon}</span>
                        <span className="a-swt"><b>{a.name}</b><span>{a.sub}</span></span>
                        <button
                          type="button"
                          className="a-sw"
                          role="switch"
                          aria-checked={addonOn[a.key]}
                          aria-label={`${a.name} 애드온`}
                          data-addon={a.key}
                          onClick={() => toggleAddon(a.key)}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="a-side" aria-label="회사 사용 메뉴 미리보기">
                    <div className="a-side-t">전체 메뉴 (기본 10 + 옵션)</div>
                    <ul className="a-side-list" id="aMenu">
                      {MENU_BASE.map((m) => (
                        <li className="a-si" key={m.label}><i aria-hidden="true">{m.icon}</i>{m.label}</li>
                      ))}
                      {ADDONS.map((a) => (
                        <li
                          className={`a-si is-addon${flashAddon === a.key && addonOn[a.key] ? ' is-new' : ''}`}
                          key={a.key}
                          data-addon-row={a.key}
                          hidden={!addonOn[a.key]}
                        ><i aria-hidden="true">{a.icon}</i>{a.name}<em>유료 옵션</em></li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="a-demo-foot" id="aDemoStatus" role="status" aria-live="polite">
                  {onAddons.length
                    ? (<>선택 옵션 <b>{onAddons.length}개</b> 켜짐 — {onAddons.map((a) => a.name).join(', ')} 메뉴가 추가되었습니다.</>)
                    : '선택 옵션 0개 켜짐 — 기본 메뉴 10종만 표시됩니다.'}
                </div>
                <p className="a-demo-note">미리 체험해 보세요 — 신청 시 선택하신 옵션만 추가 요금으로 열어 드립니다.</p>
              </div>
            </div>
          </div>
        </section>

        {/* ─────────── 개인 vs 회사 ─────────── */}
        <section id="plans" className="a-plans">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker">개인 vs 회사</div>
              <h2>혼자 쓰는 기사님도,<br />팀을 이끄는 관리자님도.</h2>
              <p>가입할 때 고르는 계정 유형에 따라 화면과 이용 조건이 달라집니다. 개인은 가볍게, 회사는 관리자와 팀원이 함께 씁니다.</p>
            </div>

            <div className="a-plan-grid">
              <article className="a-pcard a-pcard--p">
                <span className="a-ptag">👤 개인</span>
                <h3>혼자 쓰는 1인 작업 공간</h3>
                <p className="a-psub">14일 무료 체험 · 카드 등록 없음 — 회사명·초대코드 없이 간편 로그인</p>
                <ul className="a-plist">
                  <li><Check /><span><b>기본 메뉴 10종 전부</b> — 고장·점검·검사·자재·견적서·각종서류·에러검색·매뉴얼</span></li>
                  <li><Check /><span><b>내 현장·호기</b>만 보이는 단순한 작업 홈</span></li>
                  <li><Check /><span>회사·팀 관리 메뉴는 숨겨 <b>내 업무에만 집중</b></span></li>
                  <li><Check /><span>자재 신청은 승인 없이 바로 접수, 견적서는 바로 저장</span></li>
                </ul>
                <div className="a-pprice">
                  <div className="a-pbox"><div><b>비용 · 체험</b><span>14일 무료 체험(카드 등록 없음) → 유료 구독. 요금은 이용 유형에 맞춰 별도로 안내해 드립니다 — 간편 로그인 3종(카카오·Google·이메일)</span></div></div>
                  <Link className="a-pcta" href="/signup?type=personal">👤 개인으로 시작</Link>
                  <p className="a-pfoot-note">나중에 초대코드로 회사에 합류할 수 있어요</p>
                </div>
              </article>

              <article className="a-pcard a-pcard--c">
                <span className="a-ptag">🏢 회사</span>
                <h3>관리자와 팀원이 함께 쓰는 통합 관리</h3>
                <p className="a-psub">1개월(30일) 무료 체험 · 카드 등록 없음 — 관리자 가입 후 팀원 초대</p>
                <ul className="a-plist">
                  <li><Check /><span><b>운영 대시보드</b> — 전체 현장·팀·기사 현황 통합</span></li>
                  <li><Check /><span><b>초대코드</b>로 팀원 합류 · 팀별 현장 배분</span></li>
                  <li><Check /><span>자재 신청 <b>접수·수령·교체완료 승인</b> 워크플로</span></li>
                  <li><Check /><span><b>선택 옵션 4종</b> — 필요한 회사만 추가 요금으로 열기(별도 안내) · 팀원·휴가·월간 일정 관리</span></li>
                </ul>
                <div className="a-pprice">
                  <div className="a-pbox"><div><b>비용 · 체험</b><span>1개월(30일) 무료 체험(카드 등록 없음) → 유료 구독. 기간·요금은 회사 규모에 맞춰 안내하며, 선택 옵션은 필요한 회사만 추가 요금으로 열어 드립니다(별도 안내).</span></div></div>
                  <Link className="a-pcta" href="/signup?type=company">🏢 회사로 시작</Link>
                  <p className="a-pfoot-note">체험 기간에는 결제 정보를 입력하지 않습니다</p>
                </div>
              </article>
            </div>

            <div className="a-cmp" role="table" aria-label="개인과 회사 이용 조건 비교">
              <div className="a-cmp-row a-cmp-head" role="row">
                <div role="columnheader">비교 항목</div>
                <div role="columnheader">👤 개인</div>
                <div role="columnheader">🏢 회사</div>
              </div>
              <div className="a-cmp-row" role="row">
                <div role="rowheader">누구에게</div>
                <div role="cell">혼자 일하는 기사님</div>
                <div role="cell">관리업체 · 팀 단위</div>
              </div>
              <div className="a-cmp-row" role="row">
                <div role="rowheader">시작 방법</div>
                <div role="cell">간편 로그인 3종, 회사명·초대 없이</div>
                <div role="cell">관리자 가입 → 초대코드로 팀원 합류</div>
              </div>
              <div className="a-cmp-row" role="row">
                <div role="rowheader">비용 · 체험</div>
                <div role="cell"><span className="a-strong">14일 무료 체험</span> · 카드 등록 없음 → 체험 후 유료 구독(요금은 이용 유형에 맞춰 별도 안내)</div>
                <div role="cell"><span className="a-strong">1개월(30일) 무료 체험</span> · 카드 등록 없음 → 체험 후 유료 구독(기간·요금은 회사 규모에 맞춰 안내)</div>
              </div>
              <div className="a-cmp-row" role="row">
                <div role="rowheader">메뉴</div>
                <div role="cell">기본 메뉴 10종 (회사·팀 관리 숨김)</div>
                <div role="cell">기본 10종 + 선택 옵션 4종(필요한 회사만 추가 요금 · 별도 안내)</div>
              </div>
              <div className="a-cmp-row" role="row">
                <div role="rowheader">데이터</div>
                <div role="cell">내 계정 전용 공간</div>
                <div role="cell">회사별 완전 분리(RLS)</div>
              </div>
            </div>
          </div>
        </section>

        {/* ─────────── 신뢰 · 보안 · AI 연동 키 ─────────── */}
        <section id="trust" className="a-trust">
          <div className="wrap">
            <div className="sec-head sec-head--ondark">
              <div className="kicker kicker--ondark">신뢰 · 보안 · 연동</div>
              <h2>회사 데이터는 회사 것만.<br /><em>AI 비서 연동 키</em>는 따로 통제합니다.</h2>
              <p>승강기 업체의 현장·거래처·금액은 민감한 정보입니다. LiftField는 회사별로 데이터를 완전히 분리하고, 외부 AI·자동화에는 범위가 정해진 키로만 접근을 허용합니다.</p>
            </div>

            <div className="a-trust-grid">
              <div className="a-tcards">
                <article className="a-tcard">
                  <span className="ti" aria-hidden="true">🔐</span>
                  <h3>회사별 데이터 완전 분리 (RLS)</h3>
                  <p>모든 데이터에 <b>회사 단위 행 수준 보안(RLS)</b>이 걸려 있습니다. 다른 회사의 현장·거래처·금액은 조회 자체가 되지 않습니다.</p>
                </article>
                <article className="a-tcard">
                  <span className="ti" aria-hidden="true">🔑</span>
                  <h3>AI 비서 연동 키 — 관리자 키 / 현장 키</h3>
                  <p><b>관리자 키(lf_adm_)</b>와 <b>현장 키(lf_fld_)</b>를 발급해 AI 비서·자동화 도구에 연결합니다. <b>MCP · REST · Webhook</b>을 지원합니다.</p>
                </article>
                <article className="a-tcard">
                  <span className="ti" aria-hidden="true">👁️</span>
                  <h3>미리보기 → 확정 → 되돌리기</h3>
                  <p>AI가 바로 지우지 않습니다. 실행 전 <b>미리보기(dry_run)</b>로 바뀔 내용을 확인하고 확정하며, <b>되돌리기</b>와 감사 기록이 남습니다. 영구 삭제는 잠겨 있습니다.</p>
                </article>
                <article className="a-tcard">
                  <span className="ti" aria-hidden="true">🚪</span>
                  <h3>카카오 · Google · 이메일 3종 간편 로그인</h3>
                  <p>비밀번호 없이 <b>카카오·Google</b>로 시작하거나 <b>이메일 인증</b>으로 가입합니다. 쓰던 계정은 그대로 로그인합니다.</p>
                </article>
              </div>

              <div className="a-term" aria-label="AI 비서 연동 키 사용 예시">
                <div className="a-term-top"><span className="tdots" aria-hidden="true"><i /><i /><i /></span>AI 비서 연동 예시<span className="tbadge">MCP · REST · Webhook</span></div>
                <pre><span className="c"># 1. AI 비서가 고장접수를 대신 기록하기 전에</span>{'\n'}
<span className="k">POST</span>{' https://liftfield.co.kr/api/ext/v1/mcp\n'}
<span className="k">Authorization:</span>{' Bearer lf_adm_9f3a••••••••7c21\n\n{\n  '}
<span className="s">&quot;tool&quot;</span>{': '}<span className="s">&quot;faults.create&quot;</span>{',\n  '}
<span className="s">&quot;input&quot;</span>{': { '}<span className="s">&quot;site&quot;</span>{': '}<span className="s">&quot;한빛타워 101동 1호기&quot;</span>{', '}<span className="s">&quot;symptom&quot;</span>{': '}<span className="s">&quot;도어 안 닫힘&quot;</span>{' },\n  '}
<span className="y">&quot;dry_run&quot;</span>{': '}<span className="y">true</span>{'\n}\n\n'}
<span className="c">→ ① 미리보기 : 새 고장접수 1건 · 1팀 알림 예정</span>{'\n'}
<span className="c">→ ② 확정(commit) → ③ 되돌리기(undo)</span>{'\n'}
<span className="c">→ 모든 호출은 감사 기록에 자동 저장</span></pre>
                <ul className="a-term-rows">
                  <li><b>관리자 키</b><span>회사 전체 도구 · 호출 한도 120회/분 · 만료 365일</span></li>
                  <li><b>현장 키</b><span>본인 팀 데이터만 · 관리자 전용 도구는 차단(403) · 30회/분 · 만료 90일</span></li>
                  <li><b>영구 삭제 없음</b><span>삭제 요청은 잠겨 있고, 모든 변경은 되돌릴 수 있습니다</span></li>
                </ul>
              </div>
            </div>

            <div className="a-tstrips">
              <div className="a-tstrip"><b>직원명 중심 유연 구조</b><span>1인 기사부터 수십 명 업체까지 같은 구조. 직원 이름 기준으로 배정·기록합니다.</span></div>
              <div className="a-tstrip"><b>PC · 모바일(폴드7) 동시 지원</b><span>접힘 344px부터 PC 1920px까지 같은 화면. 가로 넘침 없이 동작합니다.</span></div>
              <div className="a-tstrip"><b>설치 없음 · 항상 최신 버전</b><span>브라우저로 열면 끝. 폰 홈 화면에 추가하면 앱처럼 열립니다.</span></div>
            </div>
          </div>
        </section>

        {/* ─────────── 초대코드 합류 3단계 ─────────── */}
        <section id="join" className="a-join">
          <div className="wrap">
            <div className="sec-head sec-head--center a-join-head">
              <div className="kicker">초대코드로 합류</div>
              <h2>개인으로 시작했다가, 초대코드로 회사에 합류할 수 있어요</h2>
              <p>설정 › 회사 합류에서 초대코드를 넣으면 회사·팀을 확인한 뒤 — 쌓아 둔 기록을 그대로 옮기거나, 빈 계정으로 합류할 수 있습니다.</p>
            </div>
            <ol className="a-jsteps">
              <li className="a-jstep"><span className="n">1</span><h3>개인으로 시작</h3><p>이메일·카카오·Google 간편 로그인. 회사명·초대코드 없이 바로 내 작업 공간이 열립니다.</p></li>
              <li className="a-jarrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h13M13 6l6 6-6 6" /></svg></li>
              <li className="a-jstep"><span className="n">2</span><h3>설정 › 회사 합류에서 초대코드 입력</h3><p>관리자에게 받은 초대코드를 넣으면 회사와 팀, 남은 초대 인원을 먼저 보여 줍니다.</p></li>
              <li className="a-jarrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h13M13 6l6 6-6 6" /></svg></li>
              <li className="a-jstep"><span className="n">3</span><h3>기록을 그대로 옮기거나 빈 계정으로 합류</h3><p>쌓아 둔 현장·호기·기록을 회사 계정으로 그대로 옮길 수 있고, 빈 계정으로 합류할 수도 있습니다.</p></li>
            </ol>
          </div>
        </section>

        {/* ─────────── FAQ ─────────── */}
        <section id="faq" className="a-faq">
          <div className="wrap">
            <div className="sec-head sec-head--center">
              <div className="kicker">자주 묻는 질문</div>
              <h2>궁금한 점만 골라 보세요</h2>
            </div>
            <div className="a-qalist">
              {FAQS.map((f, i) => {
                const open = !!openFaq[i];
                return (
                  <div className={`a-qa${open ? ' is-open' : ''}`} key={f.q}>
                    <button type="button" className="a-q" id={`fq${i + 1}`} aria-expanded={open} aria-controls={`fa${i + 1}`} onClick={() => toggleFaq(i)}>
                      <span className="qn">Q{i + 1}</span><span className="qt">{f.q}</span><span className="qi" aria-hidden="true">+</span>
                    </button>
                    <div className="a-ans" id={`fa${i + 1}`} role="region" aria-labelledby={`fq${i + 1}`}>
                      <div className="a-ans-in"><p>{f.a}</p></div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ─────────── 최종 CTA ─────────── */}
        <section id="start" className="a-cta-sec">
          <div className="wrap">
            <div className="a-ctaband">
              <h2>지금, 종이 점검표를 덮고<br />LiftField를 켜세요.</h2>
              <p>고장접수부터 견적서까지 한 화면에서. 설치 없이 브라우저에서 바로 시작합니다.</p>
              <div className="a-cta-btns">
                <Link className="btn btn-white" href="/signup?type=personal"><span aria-hidden="true">👤</span>개인으로 시작</Link>
                <Link className="btn btn-ghost" href="/signup?type=company"><span aria-hidden="true">🏢</span>회사로 시작</Link>
                <Link className="btn-link" href="/login">로그인 <span aria-hidden="true">→</span></Link>
              </div>
              <ul className="a-cta-trust">
                <li><Check w={3} />설치 없이 웹에서 바로</li>
                <li><Check w={3} />개인 14일 · 회사 1개월 무료 체험 · 카드 등록 없음</li>
                <li><Check w={3} />데이터는 회사별로 분리</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      {/* ─────────── FOOTER ─────────── */}
      <footer className="foot">
        <div className="wrap">
          <div className="foot-top">
            <div className="foot-brand">
              <Link className="brand" href="/" aria-label="LiftField 홈 (맨 위로)">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/lf-logo.png" alt="" width={32} height={32} />
                <b>LiftField</b>
              </Link>
              <p>현장 20년차가 만든 승강기 업무 자동화 플랫폼.<br />고장접수·점검·검사·자재·견적을 하나의 화면에.</p>
            </div>
            <nav className="foot-nav" aria-label="바닥글 메뉴">
              <div className="foot-col">
                <h5>서비스</h5>
                <a href="#features">주요 기능</a>
                <a href="#addons">애드온(선택 옵션)</a>
                <a href="#plans">개인 vs 회사</a>
                <a href="#trust">보안 · AI 연동</a>
                <a href="#faq">자주 묻는 질문</a>
              </div>
              <div className="foot-col">
                <h5>계정</h5>
                <Link href="/login">로그인</Link>
                <Link href="/signup?type=personal">개인으로 시작</Link>
                <Link href="/signup?type=company">회사로 시작</Link>
              </div>
              <div className="foot-col">
                <h5>약관</h5>
                <Link href="/terms">이용약관</Link>
                <Link href="/privacy">개인정보처리방침</Link>
                <Link href="/refund">환불정책</Link>
              </div>
            </nav>
          </div>
          <div className="foot-bottom">
            <span>© 2027 LiftField · liftfield.co.kr</span>
            <span>화면 속 회사·현장·이름·금액은 모두 가상 예시이며, 실제 서비스 화면은 개인정보를 블러 처리했습니다.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/* ============================================================
   Inline icons
   ============================================================ */
function Check({ w = 2.8 }: { w?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" /></svg>
  );
}

function Lock() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></svg>
  );
}
