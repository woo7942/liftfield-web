'use client';

// components/auth/AuthShell.tsx
// 로그인 · 회원가입 A안(2단 스플릿 B2B SaaS형) 공용 껍데기
//  · PC: 좌측 다크 네이비 브랜드 패널 + 우측 인증 카드
//  · 모바일(≤900px): 상단 슬림 브랜드 헤더 + 인증 카드
//  · 브랜드 패널의 미리보기 카드는 전부 '가상 예시' — 실제 고객사·전화번호 노출 0
//  · 테마 버튼은 lib/userPrefs 의 setTheme 사용 (앱 전체 라이트/다크 설정과 같은 키 'lf_theme')
//  · 2027-01-01(73단계): 왼쪽 패널 상단·모바일 헤더에 `← 홈페이지로`(/ 복귀) +
//    정적 미리보기 카드를 클릭 전환 8탭 미니 소개(4초 자동 순환 · 클릭 시 정지 · ←/→ 키)로 교체
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { setTheme } from '@/lib/userPrefs';
import { OAUTH_TOAST_ID } from '@/lib/oauth';

function ThemeToggle({ className, showLabel }: { className?: string; showLabel?: boolean }) {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.dataset.theme === 'dark');
  }, []);

  const toggle = () => {
    const next = !dark;
    setTheme(next ? 'dark' : 'light');
    setDark(next);
  };

  return (
    <button
      type="button"
      className={`theme-btn${className ? ` ${className}` : ''}`}
      onClick={toggle}
      aria-pressed={dark}
      aria-label={dark ? '라이트 모드로 전환' : '다크 모드로 전환'}
      data-auth-theme-toggle=""
    >
      <svg className="ic-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 019.5 4 8.5 8.5 0 1020 14.5z" /></svg>
      <svg className="ic-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      {showLabel && <span data-theme-label="">{dark ? '라이트 모드' : '다크 모드'}</span>}
    </button>
  );
}

// ── 8탭 미니 소개 (전부 가상 예시 — 실제 고객사·현장 정보 아님) ──
type IntroTab = { id: string; label: string; tag: string; line1: string; line2: string };

const INTRO_TABS: IntroTab[] = [
  { id: 'fault',      label: '고장접수',   tag: '고장 접수', line1: '한빛타워 101동 1호기 · 도어 안 닫힘',          line2: '담당 1팀에 즉시 알림 · 2시간 미처리 시 자동 표시' },
  { id: 'inspection', label: '점검·일정', tag: '점검·일정', line1: '이번 달 점검 24 / 31대 완료',                  line2: '오늘 할 일 자동 정리 · 호기별 완료 체크 한 화면' },
  { id: 'inspect',    label: '검사·일정', tag: '검사·일정', line1: '검사일정 D-3 · 한빛타워 101동 1호기',          line2: '지적사항 미대응 1건 · 합격증 보관까지' },
  { id: 'material',   label: '자재신청',   tag: '자재 신청', line1: '도어롤러 2EA · 승인 대기',                     line2: '신청중 → 접수 → 분출 → 교체완료 5단계' },
  { id: 'quote',      label: '견적서',     tag: '견적서',   line1: '자재 신청 → A4 견적서 PDF',                   line2: '품목·수량 자동 계산 · 홈택스 엑셀 일괄' },
  { id: 'error',      label: '에러검색',   tag: '에러검색', line1: '1007 · 승강로 도어 인터록 스위치 접점 불량',  line2: '9개 제조사 124기종 에러코드 수록' },
  { id: 'manual',     label: '매뉴얼',     tag: '매뉴얼',   line1: '제조사 → 기종 → 매뉴얼 3단계 조회',           line2: '현장에서 폰으로 바로 여는 회로도·점검표' },
  { id: 'addon',      label: '유료 옵션 4종', tag: '유료 선택 옵션 4종', line1: '경비·영수증(무료 OCR) · 출퇴근(GPS)',        line2: 'TBM 서명 · 근무표 — 추가 요금 · 전용 메뉴 맞춤 제작(별도 협의)' },
];

const INTRO_ROTATE_MS = 4000;

function IntroTabs() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false); // 사용자가 직접 고르면 자동 순환 정지
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 4초 자동 순환 — 사용자 클릭·키 조작으로 정지 · 모션 최소화 설정이면 자동 순환 안 함
  useEffect(() => {
    if (paused) return;
    if (typeof window !== 'undefined' && window.matchMedia) {
      try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch { /* noop */ }
    }
    const t = window.setInterval(() => setActive((i) => (i + 1) % INTRO_TABS.length), INTRO_ROTATE_MS);
    return () => window.clearInterval(t);
  }, [paused]);

  const pick = (i: number, focus = false) => {
    setActive(i);
    setPaused(true);
    if (focus) tabRefs.current[i]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = INTRO_TABS.length;
    let next = -1;
    if (e.key === 'ArrowRight') next = (active + 1) % n;
    else if (e.key === 'ArrowLeft') next = (active - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next < 0) return;
    e.preventDefault();
    pick(next, true);
  };

  const cur = INTRO_TABS[active];
  return (
    <div className="bp-preview" aria-label="LiftField 메뉴 미니 소개 (가상 예시)">
      <div className="pv-head">
        <span className="pv-live"><i aria-hidden="true"></i>메뉴 미니 소개</span>
        <span className="pv-url">liftfield.co.kr</span>
      </div>
      <div className="pv-tabs" role="tablist" aria-label="LiftField 메뉴 소개" onKeyDown={onKeyDown}>
        {INTRO_TABS.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`bp-tab-${t.id}`}
            className={`pv-tab${i === active ? ' is-on' : ''}`}
            aria-selected={i === active}
            aria-controls={`bp-panel-${t.id}`}
            tabIndex={i === active ? 0 : -1}
            data-bp-tab={t.id}
            ref={(el) => { tabRefs.current[i] = el; }}
            onClick={() => pick(i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        className="pv-panel"
        role="tabpanel"
        id={`bp-panel-${cur.id}`}
        aria-labelledby={`bp-tab-${cur.id}`}
        tabIndex={0}
        key={cur.id}
        data-bp-panel={cur.id}
      >
        <div className="pv-ptag"><i aria-hidden="true"></i>{cur.tag}<span className="pv-pnow">가상 예시</span></div>
        <div className="pv-pl1">{cur.line1}</div>
        <div className="pv-pl2">{cur.line2}</div>
        <Link href="/#features" className="pv-more">자세히 →</Link>
      </div>
    </div>
  );
}

export default function AuthShell({ children, toast = '' }: { children: ReactNode; toast?: string }) {
  return (
    <div className="lf-auth">
      <div className="a-shell">

        {/* ══════════ 좌측 브랜드 패널 (PC) ══════════ */}
        <aside className="brand-panel" aria-label="LiftField 소개">
          <div className="bp-grid" aria-hidden="true"></div>
          <div className="bp-glow g1" aria-hidden="true"></div>
          <div className="bp-glow g2" aria-hidden="true"></div>

          <header className="bp-top">
            <div className="bp-brand">
              <img src="/lf-logo.png" alt="" width={46} height={46} />
              <div className="bp-brand-tx">
                <b>LiftField</b>
                <span>현장 20년차가 만든 승강기 업무 자동화 플랫폼</span>
              </div>
            </div>
            <div className="bp-top-r">
              <span className="bp-chip">B2B 통합 관리 앱</span>
              <Link href="/" className="bp-home" data-bp-home="pc">← 홈페이지로</Link>
            </div>
          </header>

          <div className="bp-hero">
            <span className="bp-eyebrow"><i aria-hidden="true"></i>승강기 유지보수 업체를 위한 통합 관리 앱</span>
            <h1 className="bp-h1">
              <span className="l1">승강기 현장 20년차가 만든</span>
              <span className="l2">통합 관리 앱, <em>LiftField</em></span>
            </h1>
            <p className="bp-sub">엑셀·카톡·밴드·종이 일지로 흩어지던 현장 업무,<br /><b>이제 폰 하나로 끝냅니다.</b></p>
          </div>

          <div className="bp-stats" aria-label="LiftField 핵심 숫자">
            <div className="bp-stat">
              <div className="v">9개 제조사</div>
              <div className="k">124기종 매뉴얼·에러코드 수록</div>
            </div>
            <div className="bp-stat">
              <div className="v">2시간 <small>미처리콜</small></div>
              <div className="k">넘기면 자동으로 표시</div>
            </div>
            <div className="bp-stat">
              <div className="v">유료 선택 옵션 <small>4종</small></div>
              <div className="k">추가 요금 · 전용 메뉴 맞춤 제작(별도 협의)</div>
            </div>
          </div>

          <IntroTabs />

          <p className="bp-foot">회사별 독립 공간 · 데이터 완전 분리 · 화면 속 회사·현장은 가상 예시</p>
        </aside>

        {/* ══════════ 우측 인증 패널 ══════════ */}
        <main className="auth-panel">
          <ThemeToggle className="auth-theme" showLabel />

          {/* 모바일 슬림 브랜드 헤더 */}
          <div className="m-brand">
            <img src="/lf-logo.png" alt="" width={30} height={30} />
            <b>LiftField</b>
            <span className="m-brand-sub">현장 통합 관리</span>
            <ThemeToggle showLabel />
            <Link href="/" className="m-home" data-bp-home="mobile">← 홈페이지로</Link>
          </div>

          <div className="auth-col">
            <div className="auth-card">
              {children}
            </div>
          </div>
        </main>
      </div>

      <div id={OAUTH_TOAST_ID} className={`toast${toast ? ' is-show' : ''}`} role="status" aria-live="polite">{toast}</div>
    </div>
  );
}
