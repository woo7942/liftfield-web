'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { fetchUserProfile, accountTypeOf } from '@/lib/account';
import { pickStartPage } from '@/lib/userPrefs';
import { superAdminConsoleTarget } from '@/lib/superAdminLanding';

/* ------------------------------------------------------------------
   LiftField 랜딩 v3 (슬레이트 네이비 · 블러 벤토 6탭 · 개인/회사 비교)
   - 기존 Supabase 세션 확인 · 헤더 라벨 · 리다이렉트 로직은 그대로 보존.
   - 스타일은 전부 app/globals.css 의 `.lf-lp` 스코프 안에만 적용된다.
   - 스크린샷은 public/landing/ 의 "실제 화면 · 개인정보 블러" 이미지만 사용.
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

  return (
    <div className="lf-lp">
      {/* ─────────── HEADER ─────────── */}
      <header className="nav">
        <div className="wrap nav-in">
          <Link className="brand" href="/" aria-label="LiftField 홈">
            <img src="/lf-logo.png" alt="" width={32} height={32} className="logo" aria-hidden="true" draggable={false} />
            <span className="brand-name">LiftField</span>
          </Link>
          <nav className="nav-links" aria-label="주요 메뉴">
            <a href="#features">주요 기능</a>
            <a href="#plans">개인 · 회사</a>
            <a href="#join">초대코드 합류</a>
            <a href="#start">시작하기</a>
          </nav>
          <div className="nav-cta">
            {!authLoading && userInfo ? (
              <>
                <div className="nav-user">
                  <b>{userInfo.name} 님</b>
                  <span>{roleLabel}</span>
                </div>
                {!isPersonal && ((hasCompany && isAdmin) || isSuperAdmin) ? (
                  <button type="button" className="nav-start" onClick={() => router.push('/dashboard')}>
                    관리자 홈
                  </button>
                ) : (
                  <button type="button" className="nav-start" onClick={() => router.push('/work')}>
                    작업 홈
                  </button>
                )}
                <button type="button" className="nav-login" onClick={handleLogout}>
                  로그아웃
                </button>
              </>
            ) : (
              <>
                <Link className="nav-login" href="/login">로그인</Link>
                <Link className="nav-start" href="/signup?type=personal">개인으로 시작</Link>
                <Link className="nav-start" href="/signup?type=company">회사로 시작</Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="top">
        {/* ─────────── HERO ─────────── */}
        <section className="hero">
          <div className="wrap hero-in">
            <div className="hero-copy">
              <span className="eyebrow"><span className="dot" />현장에서 바로 쓰는 승강기 업무 도구</span>
              <h1>
                <span className="l">현장 20년차가 만든</span>
                <span className="l"><span className="hl">승강기 업무 자동화</span> 플랫폼</span>
              </h1>
              <p className="lead">고장접수·점검·검사·자재·견적까지. 종이 점검표와 카톡 스크롤 대신 하나의 화면에서 처리하세요. 설치 없이 브라우저에서 바로 동작합니다.</p>
              <div className="hero-cta">
                <Link className="btn btn-white" href="/signup?type=personal"><span className="em" aria-hidden="true">👤</span>개인으로 시작</Link>
                <Link className="btn btn-ghost" href="/signup?type=company"><span className="em" aria-hidden="true">🏢</span>회사로 시작</Link>
                <Link className="btn-link" href="/login">로그인 <span aria-hidden="true">→</span></Link>
              </div>
              <ul className="hero-chips">
                <li><CheckIcon />개인은 회사명·초대 없이 바로</li>
                <li><CheckIcon />회사는 14일 무료 체험 · 카드 등록 없음</li>
                <li><CheckIcon />PC · 모바일 동시 지원</li>
              </ul>
            </div>
            <div className="hero-visual">
              <div className="hv-stage">
                <div className="pc-frame">
                  <div className="pc-bar">
                    <span className="pc-dots"><i /><i /><i /></span>
                    <span className="pc-url">liftfield.co.kr/error-search</span>
                  </div>
                  <div className="pc-shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src="/landing/shot_error_search.png"
                      alt="LiftField 에러검색 화면 (실제 서비스, 개인정보 블러 처리)"
                      width={1600}
                      height={1150}
                      fetchPriority="high"
                    />
                    <span className="pc-tag"><LockIcon />실제 화면 · 개인정보 블러</span>
                  </div>
                </div>
                <div className="phone">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/landing/shot_error_mobile.png"
                    alt="LiftField 모바일 에러검색 화면"
                    width={688}
                    height={1480}
                    fetchPriority="high"
                  />
                </div>
                <span className="hv-badge hv-badge--top"><BoltIcon />PC · 폰에서 같은 화면</span>
                <span className="hv-badge hv-badge--bottom"><LockIcon />현장명·번호 자동 블러</span>
              </div>
            </div>
          </div>
        </section>

        {/* ─────────── STATS ─────────── */}
        <section className="stats" aria-label="주요 숫자">
          <div className="wrap stats-grid">
            <div className="stat"><b>20년<small>+</small></b><span>승강기 현장 경력</span></div>
            <div className="stat"><b>9<small>개 제조사</small></b><span>124개 기종 매뉴얼 탑재</span></div>
            <div className="stat"><b>11<small>개 탭</small></b><span>현장 업무 전부 한 곳에</span></div>
            <div className="stat"><b>A4</b><span>견적서·각종서류 PDF 출력</span></div>
          </div>
        </section>

        {/* ─────────── FEATURES (BENTO) ─────────── */}
        <section id="features" className="features">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker">주요 기능</div>
              <h2>현장에서 가장 자주 쓰는<br /><em>6개 탭</em>을 한 화면에.</h2>
              <p>실제 운영 중인 LiftField 화면 그대로입니다. 현장명·전화번호·금액·이름 등 개인정보만 흐리게 처리했습니다.</p>
            </div>

            <div className="bento">
              {/* A. 에러검색 */}
              <article className="bcard bcard--a">
                <div className="bcard-pad">
                  <div className="b-label"><span className="b-num">01</span>에러검색</div>
                  <h3>고장 코드를 넣으면, 원인과 처리법이 먼저 보입니다</h3>
                  <p className="desc">9개 제조사 124개 기종 매뉴얼에서 고장 코드를 찾고, ‘먼저 확인’ 카드로 가장 흔한 원인과 현장 조치를 바로 안내합니다.</p>
                </div>
                <div className="b-shot">
                  <div className="shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/landing/shot_error_search.png" alt="에러검색 — 코드 1007 결과 화면 (블러 처리)" width={1600} height={1150} loading="lazy" />
                  </div>
                </div>
              </article>

              {/* B. 매뉴얼 */}
              <article className="bcard bcard--b">
                <div className="bcard-pad">
                  <div className="b-label"><span className="b-num">02</span>안전라인 점퍼 매뉴얼</div>
                  <h3>현장에서 펴 보는 점퍼 매뉴얼</h3>
                  <p className="desc">제조사·기종별 점퍼 위치와 사진을 검색 한 번으로. 종이 매뉴얼을 들고 다니지 않아도 됩니다.</p>
                  <ul className="mini">
                    <li>기종·코드를 넣으면 바로 열리는 검색</li>
                    <li>점퍼 위치 사진을 원본 크기로 확대</li>
                    <li>9개 제조사 · 124개 기종 수록</li>
                  </ul>
                </div>
                <div className="b-shot">
                  <div className="shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/landing/shot_manual.png" alt="안전라인 점퍼 매뉴얼 — 제조사 홈 화면" width={1600} height={1150} loading="lazy" />
                  </div>
                </div>
              </article>

              {/* C. 현장/호기 관리 */}
              <article className="bcard bcard--c">
                <div className="bcard-pad">
                  <div className="b-label"><span className="b-num">03</span>현장 / 호기 관리</div>
                  <h3>내 현장·호기를 카드 한 장으로</h3>
                  <p className="desc">호기·계약·담당·전화번호를 카드로 정리. 팀별로 나눠 보고, 지도로 바로 길찾기.</p>
                </div>
                <div className="b-shot">
                  <div className="shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/landing/shot_team_sites.png" alt="현장·호기 관리 카드 화면 (블러 처리)" width={1600} height={1150} loading="lazy" />
                  </div>
                </div>
              </article>

              {/* D. 월간 점검/일정 */}
              <article className="bcard bcard--d">
                <div className="bcard-pad">
                  <div className="b-label"><span className="b-num">04</span>월간 점검 / 일정</div>
                  <h3>한 달 점검을 캘린더로</h3>
                  <p className="desc">반복 점검·공사·검사 일정을 월간 캘린더에. 오늘 할 일과 다가오는 일정을 자동으로 모아 줍니다.</p>
                </div>
                <div className="b-shot">
                  <div className="shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/landing/shot_schedule.png" alt="월간 점검 일정 캘린더 화면 (블러 처리)" width={1600} height={1150} loading="lazy" />
                  </div>
                </div>
              </article>

              {/* E. 국가검사 */}
              <article className="bcard bcard--e">
                <div className="bcard-pad">
                  <div className="b-label"><span className="b-num">05</span>국가검사</div>
                  <h3>검사 일정과 지적사항을 기한과 함께</h3>
                  <p className="desc">현장별 검사 예정 호기와 지적사항을 D-day로 정리. 기한이 지난 항목도 한눈에 보입니다.</p>
                </div>
                <div className="b-shot">
                  <div className="shot">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/landing/shot_inspect.png" alt="국가검사 관리 화면 (블러 처리)" width={1600} height={1150} loading="lazy" />
                  </div>
                </div>
              </article>

              {/* F. 견적서/자재 */}
              <article className="bcard bcard--f">
                <div className="b-body">
                  <div className="b-text">
                    <div className="b-label"><span className="b-num">06</span>견적서 / 자재신청</div>
                    <h3>자재 신청부터 A4 견적서 출력까지</h3>
                    <p className="desc">호기별 자재 신청·접수·교체완료를 기록하고, 표준 양식 견적서를 PDF로 바로 뽑습니다.</p>
                  </div>
                  <div className="f-visual">
                    <div className="shot">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/landing/shot_material.png" alt="자재신청 관리 화면 (블러 처리)" width={1600} height={1150} loading="lazy" />
                    </div>
                    <div className="q-inset">
                      <span className="q-tag">견적서 PDF</span>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/landing/shot_quote.png" alt="견적서 모달 화면 (블러 처리)" width={1600} height={1125} loading="lazy" />
                    </div>
                  </div>
                </div>
              </article>
            </div>

            <p className="blur-note">
              <LockIcon />
              모든 스크린샷은 실제 서비스 화면이며, 현장명·주소·전화번호·금액·이름 등은 식별할 수 없게 가우시안 블러 처리했습니다.
            </p>
          </div>
        </section>

        {/* ─────────── PERSONAL vs COMPANY ─────────── */}
        <section id="plans" className="plans">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker">개인 vs 회사</div>
              <h2>혼자 쓰는 기사님도,<br />팀을 이끄는 관리자님도.</h2>
              <p>시작할 때 고르는 계정 유형에 따라 화면이 달라집니다. 개인은 가볍게, 회사는 관리자와 팀원이 함께 씁니다.</p>
            </div>

            <div className="plans-grid">
              <article className="plan plan--personal">
                <span className="plan-badge">👤 개인</span>
                <h3>혼자 쓰는 깔끔한 현장 도구</h3>
                <p className="plan-sub">1인 기사를 위한 개인 작업 공간 — 회사명·팀원 초대 없이 바로 시작</p>
                <ul>
                  <li><span className="tick"><CheckIcon /></span><span><b>내 현장</b>과 호기만 보는 단순한 작업 홈</span></li>
                  <li><span className="tick"><CheckIcon /></span><span>고장기록·점검·검사·자재기록·견적서·매뉴얼·에러검색까지 <b>전부 사용</b></span></li>
                  <li><span className="tick"><CheckIcon /></span><span>회사·팀 관리 메뉴는 숨겨서 <b>내 업무에만 집중</b></span></li>
                  <li><span className="tick"><CheckIcon /></span><span>자재 신청은 바로 접수, 견적서는 바로 저장</span></li>
                </ul>
                <Link className="plan-cta" href="/signup?type=personal"><span aria-hidden="true">👤</span>개인으로 시작</Link>
                <span className="plan-foot">회사명·초대코드 없이 이메일로 바로 가입</span>
              </article>

              <article className="plan plan--company">
                <span className="plan-badge">🏢 회사</span>
                <h3>관리자와 팀원이 함께 쓰는 통합 관리</h3>
                <p className="plan-sub">관리업체·팀 단위 운영 — 회사 관리자 계정으로 시작해 팀원을 초대</p>
                <ul>
                  <li><span className="tick"><CheckIcon /></span><span><b>운영 대시보드</b> — 전체 현장·팀·기사 현황 통합</span></li>
                  <li><span className="tick"><CheckIcon /></span><span>팀을 만들고 <b>초대코드</b>로 팀원 합류</span></li>
                  <li><span className="tick"><CheckIcon /></span><span>자재 신청 <b>접수·수령·교체완료 승인</b> 워크플로</span></li>
                  <li><span className="tick"><CheckIcon /></span><span><b>팀별 현장 분배</b> · 팀원·휴가·월간 점검 일정 관리</span></li>
                </ul>
                <Link className="plan-cta" href="/signup?type=company"><span aria-hidden="true">🏢</span>회사로 시작</Link>
                <span className="plan-foot">14일 무료 체험 · 카드 등록 불필요</span>
              </article>
            </div>

            <div className="join" id="join">
              <div className="join-head">
                <span className="join-ic" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" width="20" height="20"><path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M19 8v6M22 11h-6" /></svg>
                </span>
                <div>
                  <h4>개인으로 시작했다가, 초대코드로 회사에 합류할 수 있어요</h4>
                  <p>설정 › 회사 합류에서 초대코드를 넣으면 회사·팀을 확인한 뒤 — 쌓아 둔 기록을 그대로 옮기거나, 빈 계정으로 합류할 수 있어요.</p>
                </div>
              </div>
              <ol className="join-steps" aria-label="회사 합류 순서">
                <li className="step"><b>1</b>개인으로 시작</li>
                <li className="step-arrow" aria-hidden="true">→</li>
                <li className="step"><b>2</b>설정 › 초대코드 입력</li>
                <li className="step-arrow" aria-hidden="true">→</li>
                <li className="step"><b>3</b>현장·기록 옮기기 또는 빈 계정으로 합류</li>
              </ol>
            </div>
          </div>
        </section>

        {/* ─────────── FINAL CTA ─────────── */}
        <section id="start" className="cta-sec">
          <div className="wrap">
            <div className="cta">
              <h2>지금, 종이 점검표를 덮고<br />LiftField를 켜세요.</h2>
              <p>고장접수부터 견적서까지 한 화면에서. 설치 없이 브라우저에서 바로 시작합니다.</p>
              <div className="cta-btns">
                <Link className="btn btn-white" href="/signup?type=personal"><span className="em" aria-hidden="true">👤</span>개인으로 시작</Link>
                <Link className="btn btn-ghost" href="/signup?type=company"><span className="em" aria-hidden="true">🏢</span>회사로 시작</Link>
                <Link className="btn-link" href="/login">로그인 <span aria-hidden="true">→</span></Link>
              </div>
              <ul className="cta-trust">
                <li><CheckIcon />설치 없이 웹에서 바로</li>
                <li><CheckIcon />회사는 14일 무료 체험 · 카드 등록 없음</li>
                <li><CheckIcon />데이터는 계정·회사별로 분리</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      {/* ─────────── FOOTER ─────────── */}
      <footer>
        <div className="wrap">
          <div className="foot-top">
            <div className="foot-brand">
              <Link className="brand" href="/" aria-label="LiftField 홈">
                <img src="/lf-logo.png" alt="" width={32} height={32} className="logo" aria-hidden="true" draggable={false} />
                <span className="brand-name">LiftField</span>
              </Link>
              <p>현장 20년차가 만든 승강기 업무 자동화 플랫폼.<br />고장접수·점검·검사·자재·견적을 하나의 화면에.</p>
            </div>
            <div className="foot-nav">
              <div className="foot-col">
                <h5>서비스</h5>
                <a href="#features">주요 기능</a>
                <a href="#plans">개인 vs 회사</a>
                <a href="#join">초대코드 합류</a>
                <a href="#start">시작하기</a>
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
            </div>
          </div>
          <div className="foot-bottom">
            <span>© 2027 LiftField · liftfield.co.kr</span>
            <span>화면 속 현장명·전화번호·금액은 개인정보 보호를 위해 블러 처리했습니다.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/* ============================================================
   Inline icons (mockup SVGs)
   ============================================================ */
function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 018 0v4" />
    </svg>
  );
}

function BoltIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
      <path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" />
    </svg>
  );
}
