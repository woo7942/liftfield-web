// lib/docs-image.ts
// ─────────────────────────────────────────────────────────────
// 97단계 — 각종서류 사진 자동 압축(공용 helper)
//   · 긴 변 최대 1280px (비율 유지) · image/webp 우선(브라우저 지원 시) → 없으면 image/jpeg · 품질 0.78
//   · 이미 긴 변 ≤ 1280px 이고 ≤ 250KB 인 사진은 원본 그대로 통과
//   · EXIF 회전: createImageBitmap(..., { imageOrientation: 'from-image' }) 우선, 없으면 <img> 자동 회전
//   · 실패 안전망: 디코드·변환이 실패하면 원본을 그대로 돌려준다(업로드를 막지 않는다)
//   · A4 인쇄/PDF 화질: 1280px 이면 한 면 4칸(약 9cm×7cm)에서 300dpi 이상 — 깨지지 않는다
//   · 의존성 0 (docs-store · docs-sync · 화면이 함께 쓴다 · 순환 import 없음)
// ─────────────────────────────────────────────────────────────

export const DOCS_IMG_MAX_SIDE = 1280;
export const DOCS_IMG_QUALITY = 0.78;
export const DOCS_IMG_PASS_BYTES = 250 * 1024;
/** docs-photos 버킷의 파일당 한도(5MB) — 압축이 실패해 원본으로 올라갈 때도 이 한도는 지킨다 */
export const DOCS_BUCKET_MAX_BYTES = 5 * 1024 * 1024;

export type CompressOptions = {
  maxSide?: number;
  quality?: number;
  passBytes?: number;
  preferWebp?: boolean;
};

export type CompressedImage = {
  dataUrl: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  /** 해상도를 줄이거나 다시 인코딩해 용량을 줄였는지 */
  resized: boolean;
  /** 원본 그대로 통과했는지(작은 사진 또는 원본이 더 작음) */
  passed: boolean;
  /** 변환 실패로 원본을 그대로 돌려줬는지 */
  fallback: boolean;
};

export function dataUrlMime(dataUrl: string): string {
  const m = /^data:([^;,]+)/i.exec(typeof dataUrl === 'string' ? dataUrl : '');
  return m ? m[1].toLowerCase() : '';
}

export function dataUrlByteLength(dataUrl: string): number {
  const s = typeof dataUrl === 'string' ? dataUrl : '';
  const i = s.indexOf(',');
  if (i < 0) return s.length;
  const head = s.slice(0, i);
  const body = s.slice(i + 1);
  if (!/;base64/i.test(head)) {
    try { return new Blob([decodeURIComponent(body)]).size; } catch { return body.length; }
  }
  const pad = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((body.length * 3) / 4) - pad);
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!m) return null;
  const mime = (m[1] || 'image/jpeg').toLowerCase();
  try {
    if (m[2]) {
      const bin = atob(m[3]);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime });
    }
    return new Blob([decodeURIComponent(m[3])], { type: mime });
  } catch {
    return null;
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read-fail'));
    fr.onload = () => resolve(String(fr.result || ''));
    fr.readAsDataURL(blob);
  });
}

type DecodedSource = { src: CanvasImageSource; width: number; height: number; close: () => void };

async function decodeImage(blob: Blob): Promise<DecodedSource> {
  const g: any = typeof globalThis !== 'undefined' ? globalThis : {};
  /* ① createImageBitmap — EXIF 회전을 from-image 로 명시해 적용 */
  if (typeof g.createImageBitmap === 'function') {
    try {
      const bmp = await g.createImageBitmap(blob, { imageOrientation: 'from-image' });
      const w = Number(bmp.width) || 0;
      const h = Number(bmp.height) || 0;
      if (w > 0 && h > 0) {
        return { src: bmp, width: w, height: h, close: () => { try { bmp.close?.(); } catch { /* 무시 */ } } };
      }
      try { bmp.close?.(); } catch { /* 무시 */ }
    } catch { /* 아래 <img> 경로로 */ }
  }
  /* ② <img> — 최신 브라우저는 EXIF 회전을 자동 적용(image-orientation: from-image 기본) */
  const ImageCtor = g.Image;
  const URLc = g.URL;
  if (typeof ImageCtor !== 'function' || !URLc?.createObjectURL) throw new Error('no-decoder');
  const url = URLc.createObjectURL(blob);
  try {
    const img: HTMLImageElement = await new Promise((resolve, reject) => {
      const el = new ImageCtor();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode-fail'));
      el.src = url;
    });
    const w = Number(img.naturalWidth || img.width) || 0;
    const h = Number(img.naturalHeight || img.height) || 0;
    if (!w || !h) throw new Error('decode-empty');
    return { src: img, width: w, height: h, close: () => { try { URLc.revokeObjectURL(url); } catch { /* 무시 */ } } };
  } catch (e) {
    try { URLc.revokeObjectURL(url); } catch { /* 무시 */ }
    throw e;
  }
}

function encodeCanvas(cv: HTMLCanvasElement, preferWebp: boolean, quality: number): { dataUrl: string; mime: string } {
  if (preferWebp) {
    try {
      const w = cv.toDataURL('image/webp', quality);
      if (w.startsWith('data:image/webp')) return { dataUrl: w, mime: 'image/webp' };
    } catch { /* webp 미지원 → jpeg */ }
  }
  return { dataUrl: cv.toDataURL('image/jpeg', quality), mime: 'image/jpeg' };
}

async function compressBlob(
  blob: Blob,
  originalDataUrl: string | null,
  originalMime: string,
  originalBytes: number,
  opts: CompressOptions
): Promise<CompressedImage> {
  const maxSide = Math.max(1, Number(opts.maxSide) || DOCS_IMG_MAX_SIDE);
  const quality = Math.min(1, Math.max(0.1, Number(opts.quality) || DOCS_IMG_QUALITY));
  const passBytes = Math.max(0, opts.passBytes === undefined ? DOCS_IMG_PASS_BYTES : Number(opts.passBytes));
  const preferWebp = opts.preferWebp !== false;
  const keepOriginal = async (flag: boolean, w = 0, h = 0): Promise<CompressedImage> => {
    let du = originalDataUrl;
    if (du === null || du === undefined) {
      try { du = await blobToDataUrl(blob); } catch { du = ''; }
    }
    return { dataUrl: du || '', mime: originalMime, bytes: originalBytes, width: w, height: h, resized: false, passed: !flag, fallback: flag };
  };

  let decoded: DecodedSource | null = null;
  try { decoded = await decodeImage(blob); } catch { decoded = null; }
  if (!decoded) return keepOriginal(true);   // 디코드 실패 → 원본 fallback

  try {
    const longSide = Math.max(decoded.width, decoded.height);
    /* 이미 작고(≤1280px) 가벼우면(≤250KB) 그대로 통과 */
    if (longSide <= maxSide && originalBytes <= passBytes) {
      return keepOriginal(false, decoded.width, decoded.height);
    }
    const scale = Math.min(1, maxSide / longSide);
    const w = Math.max(1, Math.round(decoded.width * scale));
    const h = Math.max(1, Math.round(decoded.height * scale));
    const doc: any = (globalThis as any).document;
    if (!doc?.createElement) throw new Error('no-document');
    const cv: HTMLCanvasElement = doc.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) throw new Error('no-canvas');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(decoded.src, 0, 0, w, h);
    const enc = encodeCanvas(cv, preferWebp, quality);
    if (!enc.dataUrl || enc.dataUrl.length < 32) throw new Error('encode-fail');
    const bytes = dataUrlByteLength(enc.dataUrl);
    /* 크기를 줄이지 않았는데 결과가 원본보다 크면 원본 유지(용량 역효과 방지) */
    if (scale === 1 && bytes >= originalBytes) {
      return keepOriginal(false, decoded.width, decoded.height);
    }
    return { dataUrl: enc.dataUrl, mime: enc.mime, bytes, width: w, height: h, resized: true, passed: false, fallback: false };
  } catch {
    return keepOriginal(true, decoded.width, decoded.height);
  } finally {
    try { decoded.close(); } catch { /* 무시 */ }
  }
}

/**
 * data URL 사진을 업로드·저장 직전에 자동 압축한다.
 * 실패해도 절대 throw 하지 않는다 — 원본 data URL 을 fallback: true 로 돌려준다.
 */
export async function compressImageDataUrl(dataUrl: string, opts: CompressOptions = {}): Promise<CompressedImage> {
  const original = typeof dataUrl === 'string' ? dataUrl : '';
  const originalMime = dataUrlMime(original) || 'image/jpeg';
  const originalBytes = dataUrlByteLength(original);
  if (!/^data:image\//i.test(original)) {
    return { dataUrl: original, mime: originalMime, bytes: originalBytes, width: 0, height: 0, resized: false, passed: true, fallback: false };
  }
  const blob = dataUrlToBlob(original);
  if (!blob) {
    return { dataUrl: original, mime: originalMime, bytes: originalBytes, width: 0, height: 0, resized: false, passed: true, fallback: true };
  }
  return compressBlob(blob, original, originalMime, originalBytes, opts);
}

/**
 * File/Blob 사진을 자동 압축해 data URL 로 돌려준다(사진 고르기·촬영 직후).
 * 변환이 실패하면 원본 파일의 data URL 로 fallback — 읽기 자체가 불가능할 때만 reject.
 */
export async function compressImageFile(file: Blob, opts: CompressOptions = {}): Promise<CompressedImage> {
  let originalDataUrl = '';
  try { originalDataUrl = await blobToDataUrl(file); } catch { originalDataUrl = ''; }
  const originalMime = (file as any)?.type || 'image/jpeg';
  const originalBytes = typeof file?.size === 'number' && file.size > 0 ? file.size : dataUrlByteLength(originalDataUrl);
  if (!originalDataUrl) {
    const r = await compressBlob(file, null, originalMime, originalBytes, opts);
    if (!r.dataUrl) throw new Error('read-fail');
    return r;
  }
  return compressBlob(file, originalDataUrl, originalMime, originalBytes, opts);
}

/** MIME → Storage 확장자 (허용 목록 밖이면 빈 문자열) */
export function uploadExtForMime(mime: string): string {
  const m = String(mime || '').toLowerCase();
  if (m === 'image/webp') return 'webp';
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
  if (m === 'image/png') return 'png';
  if (m === 'image/heic') return 'heic';
  if (m === 'image/heif') return 'heif';
  return '';
}

export type UploadImage = {
  /** Storage 에 그대로 올릴 Blob — 작은 사진·변환 실패 시 원본 파일 그대로 */
  blob: Blob;
  mime: string;
  /** Storage 경로에 붙일 확장자(모르면 빈 문자열 → 호출부의 기존 helper 로 폴백) */
  ext: string;
  bytes: number;
  width: number;
  height: number;
  resized: boolean;
  passed: boolean;
  fallback: boolean;
};

/**
 * Storage 업로드용 사진 압축 — compressImageFile(긴 변 1280px · WebP 우선/JPEG 0.78 · EXIF 회전 · ≤250KB 통과 ·
 * 실패 시 원본 fallback)을 그대로 재사용해 업로드할 Blob 을 돌려준다.
 * · 작은 사진(≤1280px·≤250KB)이나 변환 실패 시에는 원본 Blob 을 그대로 돌려준다(바이트 동일 · 재인코딩 0).
 * · 어떤 경우에도 throw 하지 않는다 — 원본 fallback: true. 호출부는 이걸 그대로 upload() 에 넘기면 된다.
 */
export async function compressImageForUpload(file: Blob, opts: CompressOptions = {}): Promise<UploadImage> {
  const origMime = String((file as any)?.type || '').toLowerCase();
  const origBytes = Number((file as any)?.size) || 0;
  const keepOriginal = (flag: boolean): UploadImage => {
    /* 브라우저가 타입을 안 준 파일(확장자만 있는 HEIC 등)은 mime·ext 를 비워 호출부의 기존 helper 가 확장자를 고르게 한다 */
    const mime = origMime && origMime.startsWith('image/') ? origMime : '';
    return {
      blob: file, mime, ext: uploadExtForMime(mime), bytes: origBytes,
      width: 0, height: 0, resized: false, passed: !flag, fallback: flag,
    };
  };
  if (!file) return { blob: file, mime: '', ext: '', bytes: 0, width: 0, height: 0, resized: false, passed: false, fallback: true };
  try {
    const r = await compressImageFile(file, opts);
    /* 작은 사진 통과 · 변환 실패 fallback → 원본 파일 그대로(바이트 동일) */
    if (!r || !r.dataUrl || r.passed || r.fallback || !r.resized) return keepOriginal(!!r?.fallback);
    const blob = dataUrlToBlob(r.dataUrl);
    if (!blob || !blob.size) return keepOriginal(true);
    const mime = (blob.type || r.mime || '').toLowerCase();
    const ext = uploadExtForMime(mime);
    if (!ext) return keepOriginal(true);
    return { blob, mime, ext, bytes: blob.size, width: r.width, height: r.height, resized: true, passed: false, fallback: false };
  } catch {
    return keepOriginal(true);
  }
}

/** data URL 길이(용량)가 기준을 넘는 사진인지 — 로컬 저장본 정리용 빠른 판정 */
export function isLargeImageDataUrl(src: unknown, bytes = DOCS_IMG_PASS_BYTES): boolean {
  return typeof src === 'string' && /^data:image\//i.test(src) && dataUrlByteLength(src) > bytes;
}

/**
 * 문서의 photos 배열에서 큰 data URL 사진만 골라 압축본으로 바꾼다(원본은 건드리지 않고 새 배열 반환).
 * 작은 사진(≤1280px·≤250KB)은 빠르게 그대로 통과한다.
 */
export async function compactPhotoList<T extends { src?: string }>(photos: T[], opts: CompressOptions = {}): Promise<{ photos: T[]; changed: number }> {
  const arr = Array.isArray(photos) ? photos : [];
  let changed = 0;
  const out: T[] = [];
  for (const p of arr) {
    if (p && typeof p.src === 'string' && /^data:image\//i.test(p.src) && isLargeImageDataUrl(p.src, opts.passBytes === undefined ? DOCS_IMG_PASS_BYTES : Number(opts.passBytes))) {
      try {
        const r = await compressImageDataUrl(p.src, opts);
        if (r.dataUrl && r.dataUrl !== p.src && r.bytes < dataUrlByteLength(p.src)) {
          out.push({ ...p, src: r.dataUrl });
          changed += 1;
          continue;
        }
      } catch { /* 원본 유지 */ }
    }
    out.push(p);
  }
  return { photos: out, changed };
}
