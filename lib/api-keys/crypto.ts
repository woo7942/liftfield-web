// lib/api-keys/crypto.ts
// ─────────────────────────────────────────────────────────────
// API 키 원문 생성 · SHA-256 해시 · 마스킹 · 상수 시간 비교
//  · 원문은 발급/claim-first 응답에서 딱 1회만 반환한다. DB·로그·오류 메시지에 저장 금지.
// ─────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import type { KeyRole } from './scopes';

export const KEY_PREFIX: Record<KeyRole, string> = { admin: 'lf_adm_', field: 'lf_fld_' };
export const KEY_FORMAT_RE = /^lf_(adm|fld)_([0-9a-f]{32})$/;

export type GeneratedKey = {
  /** 평문 전체 키 (lf_adm_ + 32 hex = 39자) — 응답 1회 반환용 */
  full: string;
  /** 화면 표시용 앞자리 (예: lf_adm_9f3a) */
  prefix: string;
  /** 마지막 4 hex */
  last4: string;
  /** 마스킹 표시 (lf_adm_9f3a••••••••7c21) */
  masked: string;
  /** sha256(full) lowercase hex 64자 — DB 저장값 */
  hash: string;
};

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function maskKey(prefix: string, last4: string): string {
  return `${prefix}••••••••${last4}`;
}

export function generateApiKey(role: KeyRole): GeneratedKey {
  const hex = crypto.randomBytes(16).toString('hex'); // 128bit = 32 hex
  const pre = KEY_PREFIX[role];
  const full = pre + hex;
  const prefix = pre + hex.slice(0, 4);
  const last4 = hex.slice(-4);
  return { full, prefix, last4, masked: maskKey(prefix, last4), hash: sha256Hex(full) };
}

/** Authorization 헤더에서 Bearer 키 추출. 없거나 형식 불일치면 null */
export function extractBearerKey(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = String(header).match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const token = m[1].trim();
  return token || null;
}

/** 키 형식 검사 — lf_adm_/lf_fld_ + 32 hex */
export function keyRoleOfFormat(key: string): KeyRole | null {
  const m = KEY_FORMAT_RE.exec(key);
  if (!m) return null;
  return m[1] === 'adm' ? 'admin' : 'field';
}

/** 상수 시간 비교 (hex 64자 고정 길이) */
export function timingSafeEqualHex(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length === 0 || ab.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}
