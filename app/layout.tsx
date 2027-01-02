import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./globals-attendance.css"; // 출퇴근 관리 애드온(기본 OFF) — 전 규칙 .lf-att 스코프
import "./globals-expense.css"; // 현장 경비·영수증 청구 애드온(기본 OFF) — 전 규칙 .lf-exp 스코프
import "./globals-tbm.css"; // 안전교육 · TBM 일지 + 서명 애드온(기본 OFF) — 전 규칙 .lf-tbm 스코프
import "./globals-duty.css"; // 근무표 · 숙직표 애드온(기본 OFF) — 전 규칙 .lf-duty 스코프
import "./globals-auth.css"; // 로그인 · 회원가입 A안(2단 스플릿) — 전 규칙 .lf-auth 스코프
import "./globals-legal.css"; // 이용약관·개인정보처리방침·환불정책 정적 페이지 — 전 규칙 .lf-legal 스코프
import "./globals-landing.css"; // 랜딩 A안(2027-01-01) — 전 규칙 .lf-lp 스코프
import RecoveryRedirect from '@/components/RecoveryRedirect'; // lf-auth-reset-v1
import PrefsSync from '@/components/PrefsSync'; // lf-user-prefs-v1
import UiFeedbackProvider from '@/components/ui/UiFeedbackProvider'; // lf-feedback-p1-1

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "LiftField",
  description: "엘리베이터 현장 관리 시스템",
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
  // Google Search Console 소유권 확인 (URL 접두사 속성 https://liftfield.co.kr/ · HTML 태그 방식 · 87단계)
  verification: {
    google: "GNJD5Z3V9sxkQzichFDouq6tMYUz9gBL0ZuWj1vfkK8",
  },
};

// 첫 페인트 전에 저장된 테마/글자크기를 즉시 반영 (다크모드 깜빡임 방지)
// · lib/userPrefs.ts 의 LS_THEME('lf_theme') / LS_FONT_SCALE('lf_font_scale') 와 같은 키를 읽는다.
const PREPAINT_PREFS = `(function(){try{var d=document.documentElement;var t=null,f=null;try{t=localStorage.getItem('lf_theme');f=localStorage.getItem('lf_font_scale');}catch(e){}if(t!=='dark'&&t!=='light'&&t!=='system')t='light';var r='light';if(t==='dark')r='dark';else if(t==='system'){try{r=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';}catch(e){}}d.dataset.theme=r;d.dataset.themePref=t;d.dataset.fontScale=(f==='large')?'large':'normal';}catch(e){try{var d2=document.documentElement;d2.dataset.theme='light';d2.dataset.fontScale='normal';}catch(e2){}}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ko"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREPAINT_PREFS }} />
      </head>
      <body className="min-h-full flex flex-col"><RecoveryRedirect />{/* lf-auth-reset-v1 */}<PrefsSync /><UiFeedbackProvider>{children}</UiFeedbackProvider></body>
    </html>
  );
}
