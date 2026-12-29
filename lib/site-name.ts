/* 현장 표시명 공통 해석
   sites 행마다 이름이 sites.site_name 에만 있거나 sites.name 에만 있는 경우가 있다.
   화면·검색·정렬·PDF 제목·파일명은 모두 이 해석 결과(site_name → name → 방어 문구)를 써야
   빈 이름 행이 생기지 않는다. DB 값은 바꾸지 않는다(표시 전용). */

export type SiteNameKind = 'normal' | 'mapped' | 'defense';

/** 짧은 현장 ID — 방어 문구용 (대문자 앞 6자) */
export function shortSiteId(id: unknown): string {
  const s = String(id ?? '').trim().toUpperCase();
  return s ? s.slice(0, 6) : '????';
}

export function siteNameKind(site: any): SiteNameKind {
  const a = String(site?.site_name ?? '').trim();
  if (a) return 'normal';
  const b = String(site?.name ?? '').trim();
  if (b) return 'mapped';
  return 'defense';
}

/** 저장·스냅샷·문서 필드용 원본 현장명 — site_name → name → '' (방어 문구를 넣지 않는다) */
export function rawSiteName(site: any): string {
  const a = String(site?.site_name ?? '').trim();
  if (a) return a;
  return String(site?.name ?? '').trim();
}

/** site_name || name || (현장명 없음 · ID XXXXXX) */
export function displaySiteName(site: any): string {
  const a = String(site?.site_name ?? '').trim();
  if (a) return a;
  const b = String(site?.name ?? '').trim();
  if (b) return b;
  return `(현장명 없음 · ID ${shortSiteId(site?.id)})`;
}

/** 스냅샷 문자열(site_name)이 비었을 때 원본 sites 행으로 보정한 표시명 */
export function resolveSiteLabel(snapshotName: string | null | undefined, site: any, fallbackId?: unknown): string {
  const snap = String(snapshotName ?? '').trim();
  if (snap) return snap;
  if (site) return displaySiteName(site);
  return `(현장명 없음 · ID ${shortSiteId(fallbackId)})`;
}
