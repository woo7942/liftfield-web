import type { NextConfig } from "next";

// ─────────────────────────────────────────────────────────────
// P2 보안 수정(2026-12-31): 보안 응답 헤더
//  · X-Frame-Options / CSP frame-ancestors 'self' → 클릭재킹 차단
//  · X-Content-Type-Options: nosniff
//  · Referrer-Policy: strict-origin-when-cross-origin
//  · Permissions-Policy: camera=(self), microphone=(), geolocation=(self)
//  · Content-Security-Policy(강제) 는 frame-ancestors·object-src 만 —
//    리소스 로딩 정책은 앱 기능(Supabase·카카오 지도 SDK·인라인 스크립트/스타일·
//    blob:/data: 등)을 깨뜨리지 않도록 Content-Security-Policy-Report-Only 로 먼저 관찰한다.
// ─────────────────────────────────────────────────────────────

function supabaseOrigins(): string[] {
  const raw = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  if (!raw) return [];
  try {
    const u = new URL(raw);
    return [u.origin, `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`];
  } catch {
    return [];
  }
}

const sbOrigins = supabaseOrigins();

const cspReportOnly = [
  "default-src 'self'",
  // 카카오 지도 SDK 는 '//dapi.kakao.com/...' 프로토콜 상대 URL 로 불러온다(로컬 http·운영 https 모두) → 스킴 생략 host-source
  // P3-9 후속(2026-12-31): SDK 가 추가로 부르는 https://t1.kakaocdn.net/mapjsapi/js/main/4.6.8/kakao.js 를 허용
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' dapi.kakao.com *.daumcdn.net https://*.kakaocdn.net",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: *.daumcdn.net *.kakao.com *.kakaocdn.net map.kakao.com${sbOrigins.length ? " " + sbOrigins.join(" ") : ""}`,
  "font-src 'self' data:",
  `connect-src 'self' dapi.kakao.com *.daumcdn.net${sbOrigins.length ? " " + sbOrigins.join(" ") : ""}`,
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-src 'self' *.kakao.com map.kakao.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self)" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'" },
  { key: "Content-Security-Policy-Report-Only", value: cspReportOnly },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
