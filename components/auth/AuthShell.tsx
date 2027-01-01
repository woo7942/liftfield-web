'use client';

// components/auth/AuthShell.tsx
// 로그인 · 회원가입 A안(2단 스플릿 B2B SaaS형) 공용 껍데기
//  · PC: 좌측 다크 네이비 브랜드 패널 + 우측 인증 카드
//  · 모바일(≤900px): 상단 슬림 브랜드 헤더 + 인증 카드
//  · 브랜드 패널의 미리보기 카드는 전부 '가상 예시' — 실제 고객사·전화번호 노출 0
//  · 테마 버튼은 lib/userPrefs 의 setTheme 사용 (앱 전체 라이트/다크 설정과 같은 키 'lf_theme')
import { useEffect, useState, type ReactNode } from 'react';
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
            <span className="bp-chip">B2B 통합 관리 앱</span>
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
              <div className="v">애드온 ON/OFF</div>
              <div className="k">출퇴근·경비·TBM·숙직표</div>
            </div>
          </div>

          <div className="bp-preview" aria-label="실시간 현장 미리보기 (가상 예시)">
            <div className="pv-head">
              <span className="pv-live"><i aria-hidden="true"></i>실시간 현장 미리보기</span>
              <span className="pv-url">liftfield.co.kr/dashboard</span>
            </div>
            <div className="pv-card">
              <div className="pv-row-top">
                <span className="pv-tag">● 고장 접수</span>
                <span className="pv-now">방금</span>
              </div>
              <div className="pv-title">한빛타워 101동 1호기 <small>도어 안 닫힘</small></div>
              <div className="pv-desc"><b>담당 1팀</b>에게 즉시 알림 · 2시간 미처리 시 자동 표시</div>
            </div>
            <div className="pv-mini">
              <div className="pv-mini-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M8 3v4M16 3v4M3.5 10h17" /></svg>
                <span className="mm">검사일정</span><b>D-3 · 한빛타워 101동</b>
              </div>
              <div className="pv-mini-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" /><path d="M3 8l9 5 9-5M12 13v8" /></svg>
                <span className="mm">자재 요청</span><b>도어롤러 2EA · 승인 대기</b>
              </div>
            </div>
          </div>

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
