import type { MetadataRoute } from 'next';

// 87단계(2027-01-02): 구글 검색 노출 — sitemap.xml (Next.js MetadataRoute)
//  · 로그인 없이 200 응답하는 공개 대표 페이지만 포함
const BASE = 'https://liftfield.co.kr';

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  return [
    { url: `${BASE}/`, lastModified, changeFrequency: 'weekly', priority: 1.0 },
    { url: `${BASE}/signup`, lastModified, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/login`, lastModified, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/terms`, lastModified, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE}/privacy`, lastModified, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE}/refund`, lastModified, changeFrequency: 'yearly', priority: 0.3 },
  ];
}
