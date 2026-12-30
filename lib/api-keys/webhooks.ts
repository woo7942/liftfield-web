// lib/api-keys/webhooks.ts
// ─────────────────────────────────────────────────────────────
// Webhook (Phase 3) — 회사별 HTTPS 수신 URL · HMAC-SHA256 서명 · SSRF 차단 · 재시도 큐
//  · 이벤트 5종: fault.created · fault.status_changed · inspection.completed · material.requested · quote.approved
//  · 서명 헤더: X-LiftField-Signature: t=<unix>,v1=<hmac_sha256(secret, `${t}.${rawBody}`)>
//    추가 헤더: X-LiftField-Event · X-LiftField-Delivery · User-Agent: LiftField-Webhook/1.0
//  · 시크릿: whsec_ + 64 hex(32바이트) — 생성 응답에서 딱 1회만 표시. DB 에는 AES-256-GCM 암호문 + sha256 + 힌트만 저장.
//  · SSRF: https 만 · localhost/사설 IP/사설 도메인 차단 · DNS 사설 IP 해석 차단 · 리다이렉트 미추적(3xx 실패 처리) · 5초 타임아웃
//  · 발송 실패: 1분 → 5분 → 30분 간격 최대 4회 시도(총 3회 재시도). 실패 건은 webhook_deliveries 에 기록 후
//    기존 일일 크론(/api/cron/exam-alerts) 끝의 유지보수 훅(maintenance.ts)이 재시도한다.
//  · 로컬 검증 전용 예외: WEBHOOK_TEST_ORIGIN 환경변수가 정확히 같은 origin 일 때만 http 로컬 수신 허용
//    (Vercel 운영 환경에는 설정하지 않는다 → 운영에서는 항상 https·공인 IP 만).
// ─────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sha256Hex } from './crypto';

export const WEBHOOK_EVENTS = [
  { key: 'fault.created', label: '고장 접수', desc: '새 고장이 접수됐을 때' },
  { key: 'fault.status_changed', label: '고장 상태 변경', desc: '고장 상태가 접수·처리중·완료로 바뀔 때' },
  { key: 'inspection.completed', label: '점검 완료', desc: '호기 점검이 완료 처리됐을 때' },
  { key: 'material.requested', label: '자재 신청', desc: '자재 신청이 등록됐을 때' },
  { key: 'quote.approved', label: '견적 승인', desc: '견적이 승인됐을 때' },
] as const;

export type WebhookEventKey = (typeof WEBHOOK_EVENTS)[number]['key'];
export const WEBHOOK_EVENT_KEYS: string[] = WEBHOOK_EVENTS.map((e) => e.key);

/** 도구(감사 action) → Webhook 이벤트 매핑 */
export const ACTION_WEBHOOK_EVENT: Record<string, string> = {
  'faults.create': 'fault.created',
  'faults.update_status': 'fault.status_changed',
  'inspections.complete': 'inspection.completed',
  'materials.request': 'material.requested',
  'quotes.approve': 'quote.approved',
};

export const WEBHOOK_MAX_ENDPOINTS = 5;
export const WEBHOOK_MAX_ATTEMPTS = 4; // 최초 1 + 재시도 3
export const WEBHOOK_RETRY_DELAYS_SEC = [60, 300, 1800]; // 1분 · 5분 · 30분
export const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_PAYLOAD_MAX_BYTES = 64 * 1024;
export const WEBHOOK_SIGNATURE_TOLERANCE_SEC = 300; // 5분

export type WebhookEndpointRow = {
  id: string;
  company_id: string;
  url: string;
  description: string | null;
  events: string[] | null;
  secret_enc: string;
  secret_hash: string;
  secret_hint: string;
  active: boolean;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  last_delivery_at: string | null;
  last_status: number | null;
};

export type WebhookDeliveryRow = {
  id: number;
  endpoint_id: string;
  company_id: string;
  event: string;
  payload: any;
  status: 'pending' | 'delivered' | 'retrying' | 'failed';
  attempts: number;
  next_retry_at: string | null;
  last_error: string | null;
  response_status: number | null;
  delivered_at: string | null;
  created_at: string;
  updated_at?: string;
};

// ── 시크릿 ───────────────────────────────────────────────────
export function generateWebhookSecret(): { full: string; enc: string; hash: string; hint: string } {
  const full = 'whsec_' + crypto.randomBytes(32).toString('hex'); // whsec_ + 64 hex
  const hex = full.slice('whsec_'.length);
  return {
    full,
    enc: encryptSecret(full),
    hash: sha256Hex(full),
    hint: `whsec_${hex.slice(0, 4)}…${hex.slice(-4)}`,
  };
}

function secretKey(): Buffer {
  const src = (process.env.WEBHOOK_SECRET_ENC_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!src) throw new Error('webhook_secret_key_missing');
  return crypto.createHash('sha256').update('liftfield-webhook-secret:v1:' + src, 'utf8').digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
}

export function decryptSecret(enc: string): string {
  const parts = String(enc || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('webhook_secret_format');
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ct = Buffer.from(parts[3], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

// ── 서명 ─────────────────────────────────────────────────────
export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  const v1 = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

export function verifyWebhookSignature(secret: string, header: string | null | undefined, rawBody: string, nowSec?: number, toleranceSec = WEBHOOK_SIGNATURE_TOLERANCE_SEC): boolean {
  const s = String(header || '');
  const m = s.match(/^t=(\d+),v1=([0-9a-f]{64})$/i);
  if (!m) return false;
  const t = Number(m[1]);
  const v1 = m[2].toLowerCase();
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(t) || Math.abs(now - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1, 'utf8');
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ── URL · SSRF 검증 ──────────────────────────────────────────
export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

function testOrigin(): string {
  const v = (process.env.WEBHOOK_TEST_ORIGIN || '').trim();
  return v ? v.replace(/\/$/, '') : '';
}

function isPrivateIpv4(host: string): boolean {
  const p = host.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local · cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && p[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && p[2] === 100) return true;
  if (a === 203 && b === 0 && p[2] === 113) return true;
  if (a >= 224) return true; // multicast · reserved · broadcast
  return false;
}

/** IPv6 문자열을 8개 hextet 배열로 정규화 (:: 축약 · IPv4 꼬리표기 · %zone 지원). 해석 불가면 null */
function parseIpv6Hextets(host: string): number[] | null {
  let s = String(host || '').replace(/^\[|\]$/g, '').toLowerCase().split('%')[0].trim();
  if (!s || !s.includes(':')) return null;
  // IPv4 꼬리표기 (예: ::ffff:127.0.0.1) → 두 hextet 으로 변환
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const p = tail.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((p[0] << 8) | p[1]).toString(16);
    const lo = ((p[2] << 8) | p[3]).toString(16);
    s = s.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  if (parts.length === 1 && left.length !== 8) return null;
  if (left.length + right.length > 8) return null;
  const fill = parts.length === 2 ? 8 - left.length - right.length : 0;
  const all = [...left, ...Array.from({ length: fill }, () => '0'), ...right];
  if (all.length !== 8) return null;
  const out: number[] = [];
  for (const x of all) {
    if (!/^[0-9a-f]{1,4}$/.test(x)) return null;
    out.push(parseInt(x, 16));
  }
  return out;
}

// P3-3(2026-12-31): IPv6 특수 대역 강화 — NAT64(64:ff9b::/96) · 6to4(2002::/16) · Teredo(2001:0::/32) ·
// IPv4-mapped(::ffff:0:0/96) · IPv4-compatible(::a.b.c.d) · IPv4-translated(::ffff:0:a.b.c.d) 차단.
// 해석할 수 없는 IPv6 리터럴은 보수적으로 차단(true)한다.
export function isPrivateIpv6(host: string): boolean {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase().split('%')[0].trim();
  if (!h) return true;
  if (h === '::1' || h === '::') return true;
  const g = parseIpv6Hextets(h);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
  const embeddedV4 = () => `${(g6 >> 8) & 255}.${g6 & 255}.${(g7 >> 8) & 255}.${g7 & 255}`;
  // ::ffff:a.b.c.d — IPv4-mapped IPv6 → 내장 IPv4 로 판정
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return isPrivateIpv4(embeddedV4());
  // ::a.b.c.d — IPv4-compatible IPv6(폐기) → 내장 IPv4 로 판정
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIpv4(embeddedV4());
  // ::ffff:0:a.b.c.d — IPv4-translated(폐기) 차단
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true;
  // NAT64 — well-known 64:ff9b::/96 · local-use 64:ff9b:1::/48 차단
  if (g0 === 0x0064 && g1 === 0xff9b) return true;
  // 6to4 2002::/16 차단 (내장 IPv4 로 우회 가능)
  if (g0 === 0x2002) return true;
  // Teredo 2001:0000::/32 차단
  if (g0 === 0x2001 && g1 === 0x0000) return true;
  // 문서용 2001:db8::/32 차단
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  // discard 100::/64 차단
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // site-local fec0::/10 (폐기)
  if ((g0 & 0xffc0) === 0xfec0) return true;
  // multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;
  // benchmarking 2001:2::/48
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) return true;
  return false;
}

function isIpLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');
}

/** 등록·발송 시 URL 정적 검증 (HTTPS · 사설 IP/도메인 차단 · 계정정보 포함 금지) */
export function validateWebhookUrl(raw: string): UrlCheck {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, reason: 'Webhook URL 이 비어 있어요.' };
  if (s.length > 2048) return { ok: false, reason: 'URL 이 너무 길어요(최대 2048자).' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: 'URL 형식이 올바르지 않아요.' };
  }
  if (u.username || u.password) return { ok: false, reason: 'URL 에 계정 정보(user:pass)를 넣을 수 없어요.' };
  const to = testOrigin();
  if (to && u.origin === to) return { ok: true, url: u.toString() }; // 로컬 검증 전용 예외(환경변수 있을 때만)
  if (u.protocol !== 'https:') return { ok: false, reason: 'HTTPS URL 만 등록할 수 있어요.' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, reason: '호스트가 없어요.' };
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata' ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, reason: '내부 주소(localhost·사설 도메인)는 사용할 수 없어요.' };
  }
  if (isIpLiteral(host)) {
    const bare = host.replace(/^\[|\]$/g, '');
    if (bare.includes(':')) {
      if (isPrivateIpv6(bare)) return { ok: false, reason: '사설 IPv6 주소는 사용할 수 없어요.' };
    } else if (isPrivateIpv4(bare)) {
      return { ok: false, reason: '사설 IP 주소는 사용할 수 없어요.' };
    }
  }
  return { ok: true, url: u.toString() };
}

/** 발송 직전 DNS 해석까지 확인 (공인 IP 로만 풀려야 통과) */
export async function assertPublicHost(url: string): Promise<UrlCheck> {
  const check = validateWebhookUrl(url);
  if (!check.ok) return check;
  let u: URL;
  try {
    u = new URL(check.url);
  } catch {
    return { ok: false, reason: 'URL 형식이 올바르지 않아요.' };
  }
  const to = testOrigin();
  if (to && u.origin === to) return { ok: true, url: check.url };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIpLiteral(host)) return { ok: true, url: check.url };
  try {
    const addrs = await dns.lookup(host, { all: true, verbatim: true });
    if (!addrs.length) return { ok: false, reason: '호스트 주소를 찾지 못했어요.' };
    for (const a of addrs) {
      if (a.family === 4 && isPrivateIpv4(a.address)) return { ok: false, reason: '호스트가 사설 IP 로 풀려요(SSRF 차단).' };
      if (a.family === 6 && isPrivateIpv6(a.address)) return { ok: false, reason: '호스트가 사설 IPv6 로 풀려요(SSRF 차단).' };
    }
    return { ok: true, url: check.url };
  } catch {
    return { ok: false, reason: '호스트 주소를 찾지 못했어요.' };
  }
}

// ── payload 정리(민감 키 제거 · 64KB 제한) ───────────────────
const SENSITIVE_KEYS = new Set(['password', 'access_code', 'email', 'emergency_phone', 'emergency_phones', 'reporter_phone', 'secret', 'secret_enc', 'key_hash']);

export function sanitizeWebhookData(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeWebhookData(v));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(k)) continue;
    out[k] = sanitizeWebhookData(v);
  }
  return out;
}

function buildEnvelope(deliveryId: number, event: string, createdAt: string, data: unknown): { envelope: Record<string, unknown>; raw: string } {
  let payloadData = sanitizeWebhookData(data);
  let envelope: Record<string, unknown> = { id: deliveryId, event, created_at: createdAt, data: payloadData };
  let raw = JSON.stringify(envelope);
  if (Buffer.byteLength(raw, 'utf8') > WEBHOOK_PAYLOAD_MAX_BYTES) {
    const truncated = JSON.stringify(payloadData).slice(0, 16 * 1024);
    envelope = { id: deliveryId, event, created_at: createdAt, data: { truncated: true, preview: truncated } };
    raw = JSON.stringify(envelope);
  }
  return { envelope, raw };
}

// ── 발송 1건 ────────────────────────────────────────────────
export type DeliveryAttemptResult = {
  delivery_id: number | null;
  ok: boolean;
  status: WebhookDeliveryRow['status'];
  attempts: number;
  response_status: number | null;
  next_retry_at: string | null;
  last_error: string | null;
};

async function updateDelivery(supabase: SupabaseClient, id: number, patch: Record<string, unknown>): Promise<void> {
  try {
    await supabase.from('webhook_deliveries').update(patch).eq('id', id);
  } catch {
    /* 기록 실패가 발송 결과를 되돌리지 않는다 */
  }
}

async function touchEndpoint(supabase: SupabaseClient, endpointId: string, patch: Record<string, unknown>): Promise<void> {
  try {
    await supabase.from('webhook_endpoints').update(patch).eq('id', endpointId);
  } catch {
    /* 무시 */
  }
}

/** 이미 기록된 delivery 행에 대해 실제 HTTP 발송을 시도하고 결과를 기록한다. */
async function attemptDelivery(
  supabase: SupabaseClient,
  endpoint: WebhookEndpointRow,
  delivery: WebhookDeliveryRow,
  data: unknown
): Promise<DeliveryAttemptResult> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const attempts = (Number(delivery.attempts) || 0) + 1;

  const fail = async (error: string, responseStatus: number | null): Promise<DeliveryAttemptResult> => {
    const canRetry = attempts < WEBHOOK_MAX_ATTEMPTS;
    const delay = canRetry ? WEBHOOK_RETRY_DELAYS_SEC[Math.min(attempts - 1, WEBHOOK_RETRY_DELAYS_SEC.length - 1)] : 0;
    const nextRetry = canRetry ? new Date(now + delay * 1000).toISOString() : null;
    const status: WebhookDeliveryRow['status'] = canRetry ? 'retrying' : 'failed';
    await updateDelivery(supabase, delivery.id, {
      status,
      attempts,
      response_status: responseStatus,
      last_error: error.slice(0, 300),
      next_retry_at: nextRetry,
      updated_at: nowIso,
    });
    await touchEndpoint(supabase, endpoint.id, {
      last_delivery_at: nowIso,
      ...(responseStatus != null ? { last_status: responseStatus } : {}),
    });
    return { delivery_id: delivery.id, ok: false, status, attempts, response_status: responseStatus, next_retry_at: nextRetry, last_error: error.slice(0, 300) };
  };

  // SSRF: 발송 직전 URL·DNS 재확인
  const hostCheck = await assertPublicHost(endpoint.url);
  if (!hostCheck.ok) return fail(`blocked: ${hostCheck.reason}`, null);

  let secret: string;
  try {
    secret = decryptSecret(endpoint.secret_enc);
  } catch {
    // 복호화 불가 → 재시도 무의미
    await updateDelivery(supabase, delivery.id, { status: 'failed', attempts, last_error: 'secret_decrypt_failed', next_retry_at: null, updated_at: nowIso });
    return { delivery_id: delivery.id, ok: false, status: 'failed', attempts, response_status: null, next_retry_at: null, last_error: 'secret_decrypt_failed' };
  }

  const { raw } = buildEnvelope(delivery.id, delivery.event, delivery.created_at || nowIso, data);
  const ts = Math.floor(now / 1000);
  const signature = signWebhook(secret, ts, raw);

  try {
    const res = await fetch(hostCheck.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'LiftField-Webhook/1.0',
        'X-LiftField-Event': delivery.event,
        'X-LiftField-Delivery': String(delivery.id),
        'X-LiftField-Signature': signature,
      },
      body: raw,
    });
    if (res.status >= 200 && res.status < 300) {
      await updateDelivery(supabase, delivery.id, {
        status: 'delivered',
        attempts,
        response_status: res.status,
        delivered_at: nowIso,
        next_retry_at: null,
        last_error: null,
        updated_at: nowIso,
      });
      await touchEndpoint(supabase, endpoint.id, { last_delivery_at: nowIso, last_status: res.status });
      return { delivery_id: delivery.id, ok: true, status: 'delivered', attempts, response_status: res.status, next_retry_at: null, last_error: null };
    }
    if (res.status >= 300 && res.status < 400) {
      return fail(`redirect_blocked: HTTP ${res.status}`, res.status); // 리다이렉트 미추적(SSRF)
    }
    return fail(`HTTP ${res.status}`, res.status);
  } catch (e: any) {
    const msg = e?.name === 'TimeoutError' ? `timeout ${WEBHOOK_TIMEOUT_MS}ms` : `fetch_failed: ${e?.message || e}`;
    return fail(msg, null);
  }
}

/** 이벤트 1건을 회사 Webhook 엔드포인트들로 발송한다(실패해도 조용히 기록만). */
export async function emitCompanyWebhookEvent(supabase: SupabaseClient, companyId: string, event: string, data: unknown): Promise<{ queued: number; delivered: number; retrying: number; failed: number }> {
  const summary = { queued: 0, delivered: 0, retrying: 0, failed: 0 };
  try {
    const { data: eps, error } = await supabase
      .from('webhook_endpoints')
      .select('*')
      .eq('company_id', companyId)
      .eq('active', true)
      .limit(50);
    if (error || !eps?.length) return summary;
    const targets = (eps as WebhookEndpointRow[]).filter((ep) => Array.isArray(ep.events) && ep.events.includes(event));
    for (const ep of targets) {
      const res = await deliverToEndpoint(supabase, ep, event, data);
      summary.queued += 1;
      if (res.ok) summary.delivered += 1;
      else if (res.status === 'retrying' || res.status === 'pending') summary.retrying += 1;
      else summary.failed += 1;
    }
  } catch (e: any) {
    console.warn('[api-keys webhook] emit 예외:', e?.message || e);
  }
  return summary;
}

/** delivery 행 생성 + 첫 발송 시도 */
export async function deliverToEndpoint(supabase: SupabaseClient, endpoint: WebhookEndpointRow, event: string, data: unknown): Promise<DeliveryAttemptResult> {
  const nowIso = new Date().toISOString();
  const safeData = sanitizeWebhookData(data);
  let delivery: WebhookDeliveryRow | null = null;
  try {
    const { data: ins, error } = await supabase
      .from('webhook_deliveries')
      .insert({
        endpoint_id: endpoint.id,
        company_id: endpoint.company_id,
        event,
        payload: safeData as any,
        status: 'pending',
        attempts: 0,
        next_retry_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();
    if (error || !ins) {
      console.warn('[api-keys webhook] delivery 기록 실패:', error?.message || 'no row');
      return { delivery_id: null, ok: false, status: 'failed', attempts: 0, response_status: null, next_retry_at: null, last_error: 'delivery_insert_failed' };
    }
    delivery = ins as WebhookDeliveryRow;
  } catch (e: any) {
    console.warn('[api-keys webhook] delivery 기록 예외:', e?.message || e);
    return { delivery_id: null, ok: false, status: 'failed', attempts: 0, response_status: null, next_retry_at: null, last_error: 'delivery_insert_failed' };
  }
  return attemptDelivery(supabase, endpoint, delivery, safeData);
}

/** 재시도 예약이 도래한 발송 건을 처리 (일일 크론 훅에서 호출) */
export async function retryDueWebhooks(supabase: SupabaseClient, opts?: { limit?: number; nowMs?: number }): Promise<{ checked: number; delivered: number; retrying: number; failed: number }> {
  const limit = Math.max(1, Math.min(50, opts?.limit ?? 20));
  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const out = { checked: 0, delivered: 0, retrying: 0, failed: 0 };
  try {
    const { data: due, error } = await supabase
      .from('webhook_deliveries')
      .select('*')
      .in('status', ['pending', 'retrying'])
      .lte('next_retry_at', nowIso)
      .order('next_retry_at', { ascending: true })
      .limit(limit);
    if (error) {
      console.warn('[api-keys webhook] 재시도 조회 실패:', error.message);
      return out;
    }
    for (const d of (due || []) as WebhookDeliveryRow[]) {
      out.checked += 1;
      const { data: ep } = await supabase.from('webhook_endpoints').select('*').eq('id', d.endpoint_id).maybeSingle();
      const endpoint = ep as WebhookEndpointRow | null;
      if (!endpoint || endpoint.active === false) {
        await updateDelivery(supabase, d.id, { status: 'failed', last_error: endpoint ? 'endpoint_inactive' : 'endpoint_missing', next_retry_at: null, updated_at: nowIso });
        out.failed += 1;
        continue;
      }
      const res = await attemptDelivery(supabase, endpoint, d, d.payload);
      if (res.ok) out.delivered += 1;
      else if (res.status === 'retrying') out.retrying += 1;
      else out.failed += 1;
    }
  } catch (e: any) {
    console.warn('[api-keys webhook] 재시도 예외:', e?.message || e);
  }
  return out;
}

/** UI/API 표시용 — 시크릿 암호문·해시는 절대 내보내지 않는다 */
export function presentWebhookEndpoint(ep: WebhookEndpointRow) {
  return {
    id: ep.id,
    url: ep.url,
    description: ep.description || null,
    events: Array.isArray(ep.events) ? ep.events : [],
    active: ep.active !== false,
    secret_hint: ep.secret_hint,
    created_by_name: ep.created_by_name || null,
    created_at: ep.created_at,
    updated_at: ep.updated_at,
    last_delivery_at: ep.last_delivery_at || null,
    last_status: ep.last_status ?? null,
  };
}

export function presentWebhookDelivery(d: WebhookDeliveryRow, endpointUrl?: string | null) {
  return {
    id: d.id,
    endpoint_id: d.endpoint_id,
    endpoint_url: endpointUrl || null,
    event: d.event,
    status: d.status,
    attempts: d.attempts ?? 0,
    next_retry_at: d.next_retry_at || null,
    last_error: d.last_error || null,
    response_status: d.response_status ?? null,
    delivered_at: d.delivered_at || null,
    created_at: d.created_at,
  };
}

export function normalizeEvents(input: unknown): { ok: true; events: string[] } | { ok: false; reason: string } {
  let list: string[] = [];
  if (Array.isArray(input)) list = input.filter((v): v is string => typeof v === 'string').map((v) => v.trim());
  else if (input && typeof input === 'object') list = Object.entries(input as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k);
  const uniq = Array.from(new Set(list));
  if (uniq.length === 0) return { ok: false, reason: '받을 이벤트를 1개 이상 선택해 주세요.' };
  const invalid = uniq.filter((e) => !WEBHOOK_EVENT_KEYS.includes(e));
  if (invalid.length) return { ok: false, reason: `지원하지 않는 이벤트가 있어요: ${invalid.join(', ')}` };
  return { ok: true, events: WEBHOOK_EVENT_KEYS.filter((e) => uniq.includes(e)) };
}
