// lib/companyAssets.ts
// ─────────────────────────────────────────────────────────────
// 102단계 P2-4 — company-assets 버킷 업로드 검증 공용 helper
//  · 회사 로고·직인(/quote) · 부품 교체사진(HomeHistoryFlow) 업로드가 모두 이 검증을 거친다.
//  · 허용: JPG · PNG · WebP 만 · 파일당 5MB 이하 · **매직바이트(실제 내용)** 로 이미지 여부 확인
//      → .svg/.html/.js 등 스크립트가 도는 파일·확장자만 바꾼 위장 파일 차단.
//  · 파일명은 UUID 난수 — 기존 타임스탬프 예측 가능 경로를 없앤다(기존 파일·URL 은 그대로).
//  · DB 쪽에도 버킷 allowed_mime_types · file_size_limit(5MB) · storage.objects RLS(회사 폴더 격리)가 함께 걸린다.
// ─────────────────────────────────────────────────────────────

export const COMPANY_ASSET_BUCKET = 'company-assets';
export const COMPANY_ASSET_MAX_BYTES = 5 * 1024 * 1024;
export const COMPANY_ASSET_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type CompanyAssetMime = (typeof COMPANY_ASSET_MIMES)[number];

export type AssetBlobLike = {
  size: number;
  type?: string;
  slice: (start?: number, end?: number) => { arrayBuffer: () => Promise<ArrayBuffer> };
};

/** 매직바이트로 실제 이미지 형식 판별 — JPG/PNG/WebP 이외(빈 값 포함)는 '' */
export function detectImageMime(bytes: Uint8Array | ArrayLike<number>): CompanyAssetMime | '' {
  const b = bytes as ArrayLike<number>;
  const n = Number((b as any)?.length || 0);
  if (n >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    n >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) return 'image/png';
  if (
    n >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return 'image/webp';
  return '';
}

export function extForCompanyAssetMime(mime: CompanyAssetMime | string): 'jpg' | 'png' | 'webp' {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export type AssetValidation = { ok: true; mime: CompanyAssetMime; ext: 'jpg' | 'png' | 'webp' } | { ok: false; error: string };

/** 업로드 전 파일 검증 — 크기 · 허용 형식(선언 MIME + 매직바이트) */
export async function validateCompanyAssetBlob(file: AssetBlobLike | null | undefined): Promise<AssetValidation> {
  if (!file) return { ok: false, error: '이미지 파일이 없어요.' };
  const size = Number(file.size) || 0;
  if (size <= 0) return { ok: false, error: '빈 파일은 업로드할 수 없어요.' };
  if (size > COMPANY_ASSET_MAX_BYTES) return { ok: false, error: '이미지는 5MB 이하만 업로드할 수 있어요.' };

  const declared = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (declared) {
    const normalized = declared === 'image/jpg' ? 'image/jpeg' : declared;
    if (!(COMPANY_ASSET_MIMES as readonly string[]).includes(normalized)) {
      return { ok: false, error: 'JPG · PNG · WebP 이미지만 업로드할 수 있어요.' };
    }
  }

  let bytes: Uint8Array;
  try {
    const buf = await file.slice(0, 16).arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch {
    return { ok: false, error: '이미지 파일을 읽지 못했어요.' };
  }
  const mime = detectImageMime(bytes);
  if (!mime) return { ok: false, error: 'JPG · PNG · WebP 이미지만 업로드할 수 있어요.' };
  return { ok: true, mime, ext: extForCompanyAssetMime(mime) };
}

/** UUID 난수 토큰(파일명 예측 방지) — crypto.randomUUID 우선, 없으면 getRandomValues */
export function randomAssetToken(): string {
  try {
    const c = (globalThis as any).crypto;
    if (c && typeof c.randomUUID === 'function') return String(c.randomUUID());
    if (c && typeof c.getRandomValues === 'function') {
      const arr = new Uint8Array(16);
      c.getRandomValues(arr);
      return Array.from(arr, (x) => x.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* 아래 fallback */ }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function safeCompanyFolder(companyId: string): string {
  const cid = String(companyId || '').trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(cid) ? cid : '';
}

/** 회사 로고·직인 경로 : {company_id}/{kind}-{uuid}.{ext} */
export function buildCompanyAssetPath(companyId: string, kind: 'logo' | 'stamp', mime: CompanyAssetMime): string {
  const cid = safeCompanyFolder(companyId);
  if (!cid) throw new Error('회사 정보를 확인할 수 없어 업로드할 수 없어요.');
  return `${cid}/${kind}-${randomAssetToken()}.${extForCompanyAssetMime(mime)}`;
}

/** 부품 교체사진 경로 : {company_id}/part-replacements/{elevator_no}_{ts}_{uuid}.{ext} */
export function buildReplacementPhotoPath(companyId: string, elevatorNo: string, mime: CompanyAssetMime): string {
  const cid = safeCompanyFolder(companyId);
  if (!cid) throw new Error('회사 정보를 확인할 수 없어 업로드할 수 없어요.');
  const plain = String(elevatorNo || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 24) || 'unit';
  return `${cid}/part-replacements/${plain}_${Date.now()}_${randomAssetToken()}.${extForCompanyAssetMime(mime)}`;
}
