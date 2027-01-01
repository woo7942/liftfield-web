// components/legal/LegalShell.tsx
// 2027-01-01(73단계): /terms · /privacy · /refund 정적 약관 페이지 공용 껍데기
//  · 슬레이트 네이비(#2B4257) 브랜드 톤 · 전 규칙은 app/globals-legal.css 의 .lf-legal 스코프 안에만 적용
//  · 상단·하단 모두 홈(/)으로 돌아가는 링크 제공 · 로그인·회원가입 없이 누구나 열람(서버 컴포넌트)
import Link from 'next/link';
import type { ReactNode } from 'react';

export type LegalCode = 'terms' | 'privacy' | 'refund';

const LEGAL_LINKS: { code: LegalCode; href: string; label: string }[] = [
  { code: 'terms', href: '/terms', label: '이용약관' },
  { code: 'privacy', href: '/privacy', label: '개인정보처리방침' },
  { code: 'refund', href: '/refund', label: '환불정책' },
];

const EFFECTIVE_DATE = '2027-01-01';

export default function LegalShell({
  code,
  kicker,
  title,
  lead,
  children,
}: {
  code: LegalCode;
  kicker: string;
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="lf-legal" data-legal={code}>
      <header className="lg-top">
        <div className="lg-top-in">
          <Link href="/" className="lg-brand" aria-label="LiftField 홈페이지">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/lf-logo.png" alt="" width={30} height={30} />
            <b>LiftField</b>
            <span>약관 · 정책</span>
          </Link>
          <Link href="/" className="lg-home" data-legal-home="top">← 홈페이지로</Link>
        </div>
      </header>

      <main className="lg-main">
        <article className="lg-card">
          <div className="lg-kicker">{kicker}</div>
          <h1>{title}</h1>
          <div className="lg-meta">
            <span>시행일 <b>{EFFECTIVE_DATE}</b></span>
            <span>최종 개정 {EFFECTIVE_DATE}</span>
            <span>서비스 LiftField (liftfield.co.kr)</span>
          </div>
          {lead && <p className="lg-lead">{lead}</p>}

          {children}

          <div className="lg-foot">
            <nav className="lg-links" aria-label="약관 및 정책">
              {LEGAL_LINKS.map((l) => (
                <Link key={l.code} href={l.href} className={l.code === code ? 'is-current' : ''} aria-current={l.code === code ? 'page' : undefined}>
                  {l.label}
                </Link>
              ))}
            </nav>
            <Link href="/" className="lg-back" data-legal-home="bottom">← 홈페이지로 돌아가기</Link>
          </div>
        </article>
      </main>
    </div>
  );
}
