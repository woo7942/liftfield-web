import type { MetadataRoute } from 'next';

// 87단계(2027-01-02): 구글 검색 노출 — robots.txt (Next.js MetadataRoute)
//  · 공개 페이지만 크롤링 허용, 로그인 후 업무 화면·API·관리자 경로는 차단
//  · sitemap.xml 위치 안내
const BASE = 'https://liftfield.co.kr';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/login', '/signup', '/privacy', '/terms', '/refund'],
      disallow: [
        '/api/',
        '/admin',
        '/attendance',
        '/auth/',
        '/dashboard',
        '/docs',
        '/duty',
        '/error-search',
        '/expense',
        '/fault',
        '/forgot-password',
        '/inspect',
        '/inspection',
        '/join',
        '/leave',
        '/manual',
        '/material',
        '/members',
        '/my-leave',
        '/qna',
        '/quote',
        '/reset-password',
        '/settings',
        '/setup',
        '/tbm',
        '/team',
        '/team-sites',
        '/work',
      ],
    },
    sitemap: `${BASE}/sitemap.xml`,
    host: BASE,
  };
}
