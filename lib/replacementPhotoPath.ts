// lib/replacementPhotoPath.ts
// ─────────────────────────────────────────────────────────────
// 부품 교체기록 사진 경로 검증 — P2 보안 수정(2026-12-31)
//  · 업로드 경로는 HomeHistoryFlow 가 만드는
//      `{company_id}/part-replacements/{elevator_no}_{timestamp}_{uuid}.{ext}`
//    뿐이다. 교체기록 API 는 이 형태만 허용한다.
//  · 102단계 P2-4: 확장자도 이미지(jpg·jpeg·png·webp)만 허용한다(버킷 정책과 이중 방어).
//  · 같은 prefix({companyId}/) 아래의 회사 로고·도장·견적 이미지 등 다른 파일을
//    photo_path 로 지정해 스토리지 삭제를 유도하지 못하게 한다.
//  · '..'·'\'·다른 폴더·이중 슬래시는 즉시 거부.
// ─────────────────────────────────────────────────────────────

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isValidReplacementPhotoPath(path: string, companyId: string): boolean {
  if (!path || !companyId) return false;
  if (path.includes('..') || path.includes('\\')) return false;
  const re = new RegExp(`^${escapeRegExp(companyId)}/part-replacements/[A-Za-z0-9._-]+\\.(?:jpg|jpeg|png|webp)$`, 'i');
  return re.test(path);
}
