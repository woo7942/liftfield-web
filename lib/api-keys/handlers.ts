// lib/api-keys/handlers.ts
// ─────────────────────────────────────────────────────────────
// 외부 API Phase 1 도구 11개 핸들러 + 응답 화이트리스트
//  · 모든 조회·쓰기는 ctx.companyId 로 고정(다중 테넌트) · 현장 키는 ctx.teamName 범위로 서버 강제(타 팀·타사 404).
//  · sites.access_code(현관 비밀번호)는 sites:read 조회 응답(sites.search·sites.get)에만 포함한다 — 같은 회사, 현장 키는 본인 팀 현장만.
//  · sites.password / email / emergency_phone(s) / memo 는 응답에 절대 넣지 않는다.
//  · reporter_phone 은 관리자 키에만 마스킹(010-****-5678), 현장 키에는 미제공.
// ─────────────────────────────────────────────────────────────
import { after, type NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExtCtx } from './auth';
import { ACTION_WEBHOOK_EVENT, emitCompanyWebhookEvent } from './webhooks';
import { queueAudit, maskPhone } from './audit';
import { extError, extOk, type ExtErrorCode } from './respond';
import { displaySiteName, rawSiteName } from '@/lib/site-name';
import { buildQuickSites, parseQuickFault } from '@/lib/quick-fault-parse';
import { collectExamOccurrences } from '@/lib/examAlerts';
import { sendPushToUsers } from '@/lib/sendPush';
import { resolveFaultNotifyPlan } from '@/lib/faultNotify';
import { createPreviewRow, PREVIEW_TTL_SECONDS } from './previewStore';

export type PreviewPlan = {
  tool: string;
  target_type: string;
  target_id?: string | null;
  /** 확정 실행(applyPlan)에 그대로 넘길 계획 */
  payload: Record<string, any>;
  /** undo 용 스냅샷 */
  snapshot_before?: unknown;
};

export type HandlerResult = {
  status: number;
  body?: unknown;
  error_code?: ExtErrorCode;
  error_message?: string;
  headers?: Record<string, string>;
  target_type?: string | null;
  target_id?: string | null;
  snapshot_before?: unknown;
  snapshot_after?: unknown;
  undoable?: boolean;
  audit_action?: string;
  /** 있으면 dry_run 미리보기로 저장하고 DB 쓰기 없이 응답한다 */
  preview?: PreviewPlan;
  /** 되돌리기(audit.undo) 감사 행에 원본 로그 id 연결 */
  undo_of_log_id?: number | null;
};

export const ok = (body: unknown, extra?: Partial<HandlerResult>): HandlerResult => ({ status: 200, body, ...extra });
export const created = (body: unknown, extra?: Partial<HandlerResult>): HandlerResult => ({ status: 201, body, ...extra });
export const fail = (status: number, code: ExtErrorCode, message?: string, extra?: Partial<HandlerResult>): HandlerResult => ({
  status, error_code: code, error_message: message, ...extra,
});

export async function sendResult(ctx: ExtCtx, r: HandlerResult): Promise<Response> {
  // dry_run=true — DB 쓰기 0. 계획만 api_previews(10분 TTL)에 저장하고 미리보기를 돌려준다.
  if (r.preview) {
    const row = await createPreviewRow(ctx.supabase, ctx.companyId, ctx.key.id, r.preview);
    if (!row) {
      queueAudit(ctx, { status_code: 500, error_code: 'internal_error', dry_run: true, target_type: r.preview.target_type, target_id: r.preview.target_id ?? null, action: r.preview.tool });
      return extError(ctx, 500, 'internal_error', { message: '미리보기를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    }
    queueAudit(ctx, {
      status_code: 200,
      dry_run: true,
      target_type: r.preview.target_type,
      target_id: r.preview.target_id ?? null,
      snapshot_before: r.preview.snapshot_before ?? null,
      snapshot_after: null,
      undoable: false,
      action: r.preview.tool,
    });
    return extOk(ctx, {
      dry_run: true,
      wrote: false,
      preview: {
        id: row.id,
        tool: r.preview.tool,
        expires_at: row.expires_at,
        expires_in_seconds: PREVIEW_TTL_SECONDS,
        commit_method: 'POST',
        commit_endpoint: `/api/ext/v1/previews/${row.id}/commit`,
      },
      planned: r.body,
    }, 200);
  }
  const auditAction = r.audit_action || ctx.tool.name;
  // 감사 로그·last_used_at 은 응답을 돌려준 뒤(after) 기록한다 — 응답 경로에서 왕복 1회 제거
  queueAudit(ctx, {
    status_code: r.status,
    error_code: r.error_code ?? null,
    target_type: r.target_type ?? null,
    target_id: r.target_id ?? null,
    snapshot_before: r.snapshot_before,
    snapshot_after: r.snapshot_after,
    undoable: r.undoable,
    action: r.audit_action,
    undo_of_log_id: r.undo_of_log_id ?? null,
  });
  // Phase 3 Webhook — 쓰기 도구 성공 시 주요 이벤트 5종을 회사 Webhook 으로 발송(응답을 막지 않도록 after() · 실패는 기록만)
  if (r.status < 400) {
    const eventKey = ACTION_WEBHOOK_EVENT[auditAction];
    if (eventKey) {
      const eventData = r.body;
      try {
        after(() => {
          void emitCompanyWebhookEvent(ctx.supabase, ctx.companyId, eventKey, eventData);
        });
      } catch {
        void emitCompanyWebhookEvent(ctx.supabase, ctx.companyId, eventKey, eventData);
      }
    }
  }
  if (r.status >= 400) {
    return extError(ctx, r.status, r.error_code || 'invalid_body', { message: r.error_message, headers: r.headers });
  }
  return extOk(ctx, r.body, r.status, r.headers);
}

// ── 공통 유틸 ────────────────────────────────────────────────
const KST_MS = 9 * 3600 * 1000;

export function kstParts(now: Date = new Date()): { y: number; m: number; d: number } {
  const t = new Date(now.getTime() + KST_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
export function kstYmd(now: Date = new Date()): string {
  const p = kstParts(now);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}
export const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
export { addDaysYmd };

export async function readJsonBody(req: NextRequest): Promise<{ ok: true; body: Record<string, any> } | { ok: false; result: HandlerResult }> {
  const text = await req.text().catch(() => '');
  if (text.length > 16384) return { ok: false, result: fail(400, 'body_too_large') };
  if (!text.trim()) return { ok: true, body: {} };
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, result: fail(400, 'invalid_json') };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, result: fail(400, 'invalid_body') };
  }
  return { ok: true, body: parsed };
}

export function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
export function intParam(v: string | null, def: number, min: number, max: number): number {
  if (v == null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
export function optStr(v: unknown, max: number): string | null {
  const s = str(v, max);
  return s ? s : null;
}
export function isField(ctx: ExtCtx): boolean {
  return ctx.role === 'field';
}

/** 현장 키의 팀 조건을 쿼리에 적용 (관리자 키는 회사 전체) */
export function scopeSitesQuery(ctx: ExtCtx, q: any): any {
  let out = q.eq('company_id', ctx.companyId);
  if (isField(ctx)) {
    out = ctx.teamName ? out.eq('team', ctx.teamName) : out.eq('team_id', ctx.teamId || '__none__');
  }
  return out;
}

export async function fetchAllRows(supabase: SupabaseClient, table: string, cols: string, apply: (q: any) => any, page = 1000, maxPages = 10): Promise<any[]> {
  const all: any[] = [];
  for (let p = 0; p < maxPages; p++) {
    const from = p * page;
    const { data, error } = await apply(supabase.from(table).select(cols)).range(from, from + page - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < page) break;
  }
  return all;
}

export type SiteRow = {
  id: string; site_name?: string | null; name?: string | null; address?: string | null;
  team?: string | null; team_id?: string | null; elevator_count?: number | null;
  phone?: string | null; contract_type?: string | null; company_id?: string | null;
  access_code?: string | null;
};

/** 현관 비밀번호(access_code) — 빈 값·공백은 null */
function siteAccessCode(s: SiteRow): string | null {
  const v = String(s.access_code ?? '').trim();
  return v || null;
}

function siteBrief(s: SiteRow) {
  return {
    id: s.id,
    name: displaySiteName(s),
    site_name: String(s.site_name ?? '').trim(),
    address: String(s.address ?? '').trim(),
    team: String(s.team ?? '').trim(),
    elevator_count: typeof s.elevator_count === 'number' ? s.elevator_count : null,
    phone: String(s.phone ?? '').trim() || null,
    contract_type: String(s.contract_type ?? '').trim() || null,
    // 현관 비밀번호 — sites:read 로만 내려가며 ctx.company_id(+현장 키는 본인 팀) 범위 안에서만 조회된다
    access_code: siteAccessCode(s),
  };
}

export async function loadSiteForCtx(ctx: ExtCtx, siteId: string): Promise<{ site: SiteRow | null; forbidden: boolean; error?: any }> {
  const { data, error } = await ctx.supabase
    .from('sites')
    .select('id, site_name, name, address, team, team_id, elevator_count, phone, contract_type, company_id, access_code')
    .eq('id', siteId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) return { site: null, forbidden: false, error };
  const site = (data as SiteRow) || null;
  if (!site) return { site: null, forbidden: false };
  if (isField(ctx)) {
    const t = String(site.team ?? '').trim();
    if (ctx.teamName ? t !== ctx.teamName : String(site.team_id ?? '') !== String(ctx.teamId ?? '')) {
      return { site: null, forbidden: true };
    }
  }
  return { site, forbidden: false };
}

// ── 1) sites.search ──────────────────────────────────────────
export async function handleSitesSearch(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const sp = new URL(req.url).searchParams;
  const qRaw = (sp.get('q') || '').trim().slice(0, 60);
  const q = qRaw.replace(/[(),%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const limit = intParam(sp.get('limit'), 20, 1, 100);
  let query = scopeSitesQuery(ctx, ctx.supabase.from('sites').select('id, site_name, name, address, team, team_id, elevator_count, phone, contract_type, access_code'));
  if (q) {
    query = query.or(`site_name.ilike.%${q}%,name.ilike.%${q}%,address.ilike.%${q}%`);
  }
  const { data, error } = await query.order('site_name', { ascending: true }).limit(limit);
  if (error) throw error;
  const sites = ((data || []) as SiteRow[]).map(siteBrief);
  return ok({ count: sites.length, query: qRaw || null, sites }, { target_type: 'site' });
}

// ── 2) sites.get ─────────────────────────────────────────────
export async function handleSiteGet(ctx: ExtCtx, siteId: string): Promise<HandlerResult> {
  const { site, forbidden, error } = await loadSiteForCtx(ctx, siteId);
  if (error) throw error;
  if (!site) return fail(404, 'not_found', forbidden ? '이 현장은 이 키로 볼 수 없어요.' : undefined);
  const [evRes, faultRes] = await Promise.all([
    ctx.supabase
      .from('elevators')
      .select('id, elevator_no, hogi_no, dong, building, unit_number, model, type, status, exam_date, inspection_date')
      .eq('site_id', siteId)
      .eq('company_id', ctx.companyId)
      .limit(200),
    ctx.supabase
      .from('fault_reports')
      .select('id, hogi_no, content, status, created_at, arrived_at, completed_at, fault_cause, fault_action')
      .eq('site_id', siteId)
      .eq('company_id', ctx.companyId)
      .order('created_at', { ascending: false })
      .limit(10),
  ]);
  if (evRes.error) throw evRes.error;
  if (faultRes.error) throw faultRes.error;
  const elevators = (evRes.data || []).map((e: any) => ({
    id: e.id,
    elevator_no: e.elevator_no ?? null,
    hogi_no: e.hogi_no ?? null,
    dong: e.dong ?? null,
    building: e.building ?? null,
    unit_number: e.unit_number ?? null,
    model: e.model ?? null,
    type: e.type ?? null,
    status: e.status ?? null,
    exam_date: e.exam_date ?? null,
    inspection_date: e.inspection_date ?? null,
  }));
  const recent_faults = (faultRes.data || []).map((f: any) => ({
    id: f.id,
    hogi_no: f.hogi_no ?? null,
    content: f.content ?? null,
    status: f.status ?? null,
    created_at: f.created_at ?? null,
    arrived_at: f.arrived_at ?? null,
    completed_at: f.completed_at ?? null,
    fault_cause: f.fault_cause ?? null,
    fault_action: f.fault_action ?? null,
  }));
  return ok({ site: siteBrief(site), elevators, recent_faults }, { target_type: 'site', target_id: site.id });
}

// ── 3) units.get ─────────────────────────────────────────────
export async function handleUnitGet(ctx: ExtCtx, elevatorId: string): Promise<HandlerResult> {
  const { data: evData, error: evErr } = await ctx.supabase
    .from('elevators')
    .select('id, site_id, elevator_no, hogi_no, dong, building, unit_number, model, type, status, exam_date, inspection_date, install_date, last_result, manufacturer')
    .eq('id', elevatorId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (evErr) throw evErr;
  const ev = evData as any;
  if (!ev) return fail(404, 'not_found');
  const { site, forbidden, error } = await loadSiteForCtx(ctx, String(ev.site_id || ''));
  if (error) throw error;
  if (!site) return fail(404, 'not_found', forbidden ? '이 호기는 이 키로 볼 수 없어요.' : undefined);

  const [safetyRes, unitRes] = await Promise.all([
    ctx.supabase
      .from('safety_inspections')
      .select('id, applc_en_dt, inspct_de, inspct_kind_nm, disp_words, status, inspct_instt_nm')
      .eq('site_id', site.id)
      .eq('hogi_no', ev.hogi_no || '')
      .order('applc_en_dt', { ascending: false })
      .limit(10),
    ctx.supabase
      .from('site_inspection_units')
      .select('year, month, completed, completed_at, inspection_date, completed_by')
      .eq('company_id', ctx.companyId)
      .eq('elevator_id', elevatorId)
      .order('year', { ascending: false })
      .order('month', { ascending: false })
      .limit(12),
  ]);
  const safety_inspections = (safetyRes.error ? [] : safetyRes.data || []).map((r: any) => ({
    id: r.id,
    date: r.applc_en_dt ?? r.inspct_de ?? null,
    kind: r.inspct_kind_nm ?? null,
    result: r.disp_words ?? null,
    status: r.status ?? null,
    agency: r.inspct_instt_nm ?? null,
  }));
  const inspection_history = (unitRes.error ? [] : unitRes.data || []).map((r: any) => ({
    year: r.year,
    month: r.month,
    completed: r.completed === true,
    completed_at: r.completed_at ?? null,
    completed_by: r.completed_by ?? null,
    inspection_date: r.inspection_date ?? null,
  }));
  return ok(
    {
      unit: {
        id: ev.id,
        elevator_no: ev.elevator_no ?? null,
        hogi_no: ev.hogi_no ?? null,
        dong: ev.dong ?? null,
        building: ev.building ?? null,
        unit_number: ev.unit_number ?? null,
        model: ev.model ?? null,
        type: ev.type ?? null,
        status: ev.status ?? null,
        exam_date: ev.exam_date ?? null,
        inspection_date: ev.inspection_date ?? null,
        install_date: ev.install_date ?? null,
        last_result: ev.last_result ?? null,
        manufacturer: ev.manufacturer ?? null,
      },
      site: { id: site.id, name: displaySiteName(site), team: String(site.team ?? '').trim() },
      safety_inspections,
      inspection_history,
    },
    { target_type: 'elevator', target_id: elevatorId }
  );
}

// ── 4) faults.parse (DB 쓰기 0) ──────────────────────────────
export async function handleFaultsParse(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const text = str(parsed.body.text, 500);
  if (!text) return fail(422, 'validation_failed', 'text(한 줄 고장 설명)가 필요해요.');

  const siteRows = await fetchAllRows(ctx.supabase, 'sites', 'id, site_name, name, address, team', (q) => scopeSitesQuery(ctx, q), 1000, 5) as SiteRow[];
  const siteIds = siteRows.map((s) => s.id);
  let evRows: any[] = [];
  if (siteIds.length > 0) {
    for (let i = 0; i < siteIds.length; i += 80) {
      const chunk = siteIds.slice(i, i + 80);
      const { data, error } = await ctx.supabase
        .from('elevators')
        .select('id, site_id, dong, hogi_no, elevator_no, installation_place, type')
        .in('site_id', chunk)
        .range(0, 4999);
      if (error) throw error;
      evRows = evRows.concat(data || []);
    }
  }
  const quickSites = buildQuickSites(siteRows as any, evRows as any);
  const p = parseQuickFault(text, quickSites);
  const siteOut = p.site ? { id: p.site.id, name: p.site.name, team: p.site.team || null, address: p.site.address || null } : null;
  const unitOut = p.unit
    ? { id: p.unit.id, code: p.unit.code, label: p.unit.label, hogi_no: p.unit.hogiNo, elevator_no: p.unit.elevatorNo || null }
    : null;
  const candidates = (p.candidates || []).slice(0, 8).map((c: any) => ({
    site: { id: c.site.id, name: c.site.name, team: c.site.team || null },
    unit: c.unit ? { id: c.unit.id, code: c.unit.code, label: c.unit.label } : null,
  }));
  return ok(
    {
      status: p.state, // ok | ambiguous | unit_missing | site_missing | empty
      text,
      site: siteOut,
      unit: unitOut,
      symptom: p.symptom || '',
      phone: p.phone || '',
      team: p.site?.team || null,
      candidates,
      unit_candidates: (p.unitCandidates || []).slice(0, 8).map((u: any) => ({
        id: u.id, code: u.code, label: u.label, hogi_no: u.hogiNo, elevator_no: u.elevatorNo || null,
      })),
      wrote: false,
    },
    { target_type: 'parse' }
  );
}

// ── 5) faults.list ───────────────────────────────────────────
const FAULT_STATUSES = ['접수대기', '접수', '처리중', '완료'];
export async function handleFaultsList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const sp = new URL(req.url).searchParams;
  const status = (sp.get('status') || '').trim();
  const fromRaw = (sp.get('from') || '').trim();
  const toRaw = (sp.get('to') || '').trim();
  const limit = intParam(sp.get('limit'), 20, 1, 100);
  if (status && !FAULT_STATUSES.includes(status)) {
    return fail(422, 'validation_failed', `status 는 ${FAULT_STATUSES.join(' / ')} 중 하나여야 해요.`);
  }
  const toIso = (v: string, end: boolean): string | null => {
    if (!v) return null;
    if (YMD_RE.test(v)) return `${v}T${end ? '23:59:59.999' : '00:00:00.000'}+09:00`;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  };
  const fromIso = fromRaw ? toIso(fromRaw, false) : null;
  const toIsoV = toRaw ? toIso(toRaw, true) : null;
  if (fromRaw && !fromIso) return fail(422, 'validation_failed', 'from 날짜 형식이 올바르지 않아요.');
  if (toRaw && !toIsoV) return fail(422, 'validation_failed', 'to 날짜 형식이 올바르지 않아요.');

  let q = ctx.supabase
    .from('fault_reports')
    .select('id, site_id, site_name, hogi_no, content, status, team, created_at, received_at, arrived_at, completed_at, fault_cause, fault_action, reporter_phone, assigned_name')
    .eq('company_id', ctx.companyId);
  if (isField(ctx)) q = q.eq('team', ctx.teamName || '__none__');
  if (status) q = q.eq('status', status);
  if (fromIso) q = q.gte('created_at', fromIso);
  if (toIsoV) q = q.lte('created_at', toIsoV);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const faults = (data || []).map((f: any) => ({
    id: f.id,
    site_id: f.site_id ?? null,
    site_name: f.site_name ?? null,
    hogi_no: f.hogi_no ?? null,
    content: f.content ?? null,
    status: f.status ?? null,
    team: f.team ?? null,
    created_at: f.created_at ?? null,
    received_at: f.received_at ?? null,
    arrived_at: f.arrived_at ?? null,
    completed_at: f.completed_at ?? null,
    fault_cause: f.fault_cause ?? null,
    fault_action: f.fault_action ?? null,
    assigned_name: f.assigned_name ?? null,
    // 현장 키에는 전화번호를 싣지 않고, 관리자 키에는 마스킹해서만 싣는다
    ...(ctx.role === 'admin' ? { reporter_phone: maskPhone(f.reporter_phone) } : {}),
  }));
  return ok({ count: faults.length, faults }, { target_type: 'fault_report' });
}

// ── 6) faults.create ─────────────────────────────────────────
export type FaultCreatePlan = {
  site_id: string;
  site_name: string;
  team: string;
  hogi_no: string;
  content: string;
  payload: Record<string, any>;
};

/** 바로 실행 또는 preview commit 에서 호출 — fault_reports insert + 담당 팀 푸시 */
export async function applyFaultCreate(ctx: ExtCtx, plan: FaultCreatePlan): Promise<HandlerResult> {
  const { site_id: siteId, site_name: siteName, team, hogi_no: hogiNo, content, payload } = plan;
  const { data: ins, error: insErr } = await ctx.supabase.from('fault_reports').insert(payload).select('id').single();
  if (insErr) throw insErr;
  const faultId = ins?.id ?? null;

  // 알림 수신자 — 앱(/fault)과 같은 규칙(lib/faultNotify): 주말·법정공휴일·업무시간 외 → 그날 숙직·당직 근무자,
  // 평일 업무시간 · 숙직표 OFF · 그날 근무자 없음 → 현장 담당 팀 (기존 동작)
  let notified = 0;
  let notifyMode = 'none';
  let notifiedTo: string[] = [];
  try {
    const plan = await resolveFaultNotifyPlan(ctx.supabase, ctx.companyId, team, new Date());
    let targets = plan.targets;
    notifyMode = plan.mode;
    // 현장 키로 접수한 본인이 구독 중이면 팀 폴백일 때는 본인에게는 보내지 않는다(앱 접수와 달리 현장 AI 대행이므로).
    // 숙직·당직 근무자에게 가는 경우는 그 사람이 곧 수신 대상이므로 빼지 않는다.
    if (isField(ctx) && plan.mode === 'team') targets = targets.filter((t) => t.id !== ctx.actorUserId);
    notifiedTo = targets.map((t) => t.name);
    if (targets.length > 0) {
      const res = await sendPushToUsers(targets.map((t) => t.id), {
        title: `🚨 ${siteName} 고장 접수`,
        body: `${hogiNo} - ${content}`,
        url: '/fault',
        tag: `fault-${siteName}-${hogiNo}-${Date.now()}`,
      });
      notified = Number(res?.sent ?? 0);
    }
  } catch (e: any) {
    console.warn('[api-keys] 고장 접수 푸시 예외:', e?.message || e);
  }
  return created(
    {
      id: faultId,
      site: { id: siteId, name: siteName, team: team || null },
      hogi_no: hogiNo,
      content,
      status: '접수대기',
      team: team || null,
      notified,
      notify_mode: notifyMode,
      notified_to: notifiedTo,
    },
    { target_type: 'fault_report', target_id: faultId != null ? String(faultId) : null, snapshot_after: { status: '접수대기', hogi_no: hogiNo, site_id: siteId } }
  );
}

export async function handleFaultsCreate(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const siteId = str(b.site_id, 100);
  const hogiNo = str(b.hogi_no, 50);
  const content = str(b.content, 500);
  if (!siteId) return fail(422, 'validation_failed', 'site_id 가 필요해요.');
  if (!hogiNo) return fail(422, 'validation_failed', 'hogi_no(예: 1호기)가 필요해요.');
  if (!content) return fail(422, 'validation_failed', 'content(고장 내용)가 필요해요.');

  const { site, error } = await loadSiteForCtx(ctx, siteId);
  if (error) throw error;
  if (!site) return fail(404, 'not_found');

  const now = new Date().toISOString();
  const siteName = rawSiteName(site);
  const team = String(site.team ?? '').trim();
  const payload = {
    site_id: site.id,
    site_name: siteName,
    hogi_no: hogiNo,
    elevator_no: str(b.elevator_no, 50),
    equip_type: str(b.equip_type, 30),
    content,
    reporter_phone: str(b.reporter_phone, 30),
    extra: str(b.extra, 500),
    error_codes: [] as string[],
    assigned_to: '',
    assigned_name: '',
    team,
    company_id: ctx.companyId,
    status: '접수대기',
    created_at: now,
    received_at: null,
    arrived_at: null,
    completed_at: null,
    fault_cause: '',
    fault_action: '',
    fault_note: '',
  };
  const plan: FaultCreatePlan = { site_id: site.id, site_name: siteName, team, hogi_no: hogiNo, content, payload };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: {
        tool: 'faults.create',
        target: { site: { id: site.id, name: siteName, team: team || null }, hogi_no: hogiNo },
        before: null,
        after: { status: '접수대기', content, hogi_no: hogiNo, team: team || null },
      },
      preview: { tool: 'faults.create', target_type: 'fault_report', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applyFaultCreate(ctx, plan);
}

// ── 7) faults.update_status ──────────────────────────────────
const FAULT_TRANSITIONS: Record<string, string[]> = {
  '접수대기': ['접수', '처리중'],
  '접수': ['처리중'],
  '처리중': ['완료'],
  '완료': [],
};
export type FaultUpdatePlan = {
  fault_id: string;
  upd: Record<string, any>;
  before: Record<string, any>;
  after_status: string;
};

export async function applyFaultUpdate(ctx: ExtCtx, plan: FaultUpdatePlan): Promise<HandlerResult> {
  const { fault_id, upd, before, after_status } = plan;
  const { data: curRow, error: curErr } = await ctx.supabase
    .from('fault_reports')
    .select('id, site_id, site_name, hogi_no, status, received_at, arrived_at, completed_at, fault_cause, fault_action, fault_note')
    .eq('id', fault_id)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (curErr) throw curErr;
  const cur = curRow as any;
  if (!cur) return fail(404, 'not_found');
  const { error: upErr } = await ctx.supabase.from('fault_reports').update(upd).eq('id', fault_id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return ok(
    {
      ok: true,
      fault: {
        id: cur.id,
        site_id: cur.site_id ?? null,
        site_name: cur.site_name ?? null,
        hogi_no: cur.hogi_no ?? null,
        status: after_status,
        received_at: upd.received_at ?? cur.received_at ?? null,
        arrived_at: upd.arrived_at ?? cur.arrived_at ?? null,
        completed_at: upd.completed_at ?? cur.completed_at ?? null,
        fault_cause: upd.fault_cause ?? cur.fault_cause ?? null,
        fault_action: upd.fault_action ?? cur.fault_action ?? null,
        fault_note: upd.fault_note ?? cur.fault_note ?? null,
      },
    },
    {
      target_type: 'fault_report',
      target_id: String(cur.id),
      undoable: true,
      snapshot_before: before,
      snapshot_after: {
        status: after_status,
        received_at: upd.received_at ?? cur.received_at ?? null,
        arrived_at: upd.arrived_at ?? cur.arrived_at ?? null,
        completed_at: upd.completed_at ?? cur.completed_at ?? null,
        fault_cause: upd.fault_cause ?? cur.fault_cause ?? null,
        fault_action: upd.fault_action ?? cur.fault_action ?? null,
        fault_note: upd.fault_note ?? cur.fault_note ?? null,
      },
    }
  );
}

export async function handleFaultUpdate(ctx: ExtCtx, faultId: string, req: NextRequest): Promise<HandlerResult> {
  if (!/^\d{1,18}$/.test(faultId)) return fail(404, 'not_found');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const target = str(b.status, 20);
  if (!FAULT_STATUSES.includes(target)) {
    return fail(422, 'validation_failed', `status 는 접수 / 처리중 / 완료 중 하나여야 해요.`);
  }
  const { data: fData, error: fErr } = await ctx.supabase
    .from('fault_reports')
    .select('id, company_id, team, site_id, site_name, hogi_no, content, status, received_at, arrived_at, completed_at, fault_cause, fault_action, fault_note')
    .eq('id', faultId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (fErr) throw fErr;
  const f = fData as any;
  if (!f) return fail(404, 'not_found');
  if (isField(ctx) && String(f.team ?? '').trim() !== (ctx.teamName || '__none__')) return fail(404, 'not_found');

  const cur = String(f.status ?? '접수대기');
  const allowedNext = FAULT_TRANSITIONS[cur] ?? [];
  if (target !== cur && !allowedNext.includes(target)) {
    return fail(422, 'validation_failed', `'${cur}' 에서 '${target}' 로는 바꿀 수 없어요. 가능한 상태: ${allowedNext.join(', ') || '없음(완료)'}`);
  }
  const now = new Date().toISOString();
  const upd: Record<string, any> = { status: target };
  if (target === '접수' && !f.received_at) upd.received_at = now;
  if ((target === '처리중' || target === '완료') && !f.arrived_at) upd.arrived_at = now;
  if (target === '완료' && !f.completed_at) upd.completed_at = now;
  if (b.fault_cause !== undefined) upd.fault_cause = str(b.fault_cause, 500);
  if (b.fault_action !== undefined) upd.fault_action = str(b.fault_action, 500);
  if (b.fault_note !== undefined) upd.fault_note = str(b.fault_note, 500);
  const before = {
    status: cur,
    received_at: f.received_at ?? null,
    arrived_at: f.arrived_at ?? null,
    completed_at: f.completed_at ?? null,
    fault_cause: f.fault_cause ?? null,
    fault_action: f.fault_action ?? null,
    fault_note: f.fault_note ?? null,
  };
  const plan: FaultUpdatePlan = { fault_id: String(f.id), upd, before, after_status: target };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: {
        tool: 'faults.update_status',
        target: { fault_report: { id: f.id, site_name: f.site_name ?? null, hogi_no: f.hogi_no ?? null } },
        before,
        after: { status: target, ...('received_at' in upd ? { received_at: upd.received_at } : {}), ...('arrived_at' in upd ? { arrived_at: upd.arrived_at } : {}), ...('completed_at' in upd ? { completed_at: upd.completed_at } : {}) },
      },
      preview: { tool: 'faults.update_status', target_type: 'fault_report', target_id: String(f.id), payload: plan as any, snapshot_before: before },
    };
  }
  return applyFaultUpdate(ctx, plan);
}

// ── 점검 대기 계산 공용 ──────────────────────────────────────
type PendingCompute = {
  year: number;
  month: number;
  total_units: number;
  completed_units: number;
  pending_count: number;
  pending: any[];
  sites: any[];
};

async function computePendingInspections(ctx: ExtCtx, year: number, month: number): Promise<PendingCompute> {
  const siteRows = await fetchAllRows(ctx.supabase, 'sites', 'id, site_name, name, team, team_id, elevator_count', (q) => scopeSitesQuery(ctx, q), 1000, 5) as SiteRow[];
  const siteIds = siteRows.map((s) => s.id);
  const siteMap = new Map<string, SiteRow>();
  siteRows.forEach((s) => siteMap.set(s.id, s));
  let elevators: any[] = [];
  if (siteIds.length > 0) {
    for (let i = 0; i < siteIds.length; i += 80) {
      const chunk = siteIds.slice(i, i + 80);
      const { data, error } = await ctx.supabase
        .from('elevators')
        .select('id, site_id, dong, hogi_no, elevator_no, installation_place')
        .in('site_id', chunk)
        .range(0, 4999);
      if (error) throw error;
      elevators = elevators.concat(data || []);
    }
  }
  const evBySite = new Map<string, any[]>();
  for (const e of elevators) {
    const k = String(e.site_id || '');
    if (!evBySite.has(k)) evBySite.set(k, []);
    evBySite.get(k)!.push(e);
  }
  // 이 달 site_inspection_units (회사 범위 · 현장 키는 사이트 범위가 이미 좁혀짐)
  let units: any[];
  if (isField(ctx)) {
    if (siteIds.length === 0) units = [];
    else {
      units = await fetchAllRows(ctx.supabase, 'site_inspection_units', 'site_id, elevator_id, unit_no, completed', (q) => q.eq('company_id', ctx.companyId).eq('year', year).eq('month', month).in('site_id', siteIds.slice(0, 80)), 1000, 10);
    }
  } else {
    units = await fetchAllRows(ctx.supabase, 'site_inspection_units', 'site_id, elevator_id, unit_no, completed', (q) => q.eq('company_id', ctx.companyId).eq('year', year).eq('month', month), 1000, 10);
  }
  const doneByEv = new Set<string>();
  const doneByUnitNo = new Set<string>();
  for (const u of units) {
    if (u.completed !== true) continue;
    if (u.elevator_id) doneByEv.add(String(u.elevator_id));
    else if (u.site_id && u.unit_no != null) doneByUnitNo.add(`${u.site_id}:${u.unit_no}`);
  }
  let totalUnits = 0;
  let completedUnits = 0;
  const pending: any[] = [];
  const sitesOut: any[] = [];
  for (const s of siteRows) {
    const evs = evBySite.get(s.id) || [];
    let total = 0;
    let done = 0;
    const siteName = displaySiteName(s);
    const team = String(s.team ?? '').trim();
    if (evs.length > 0) {
      const sorted = [...evs].sort((a, b) => {
        const da = String(a.dong || ''); const db = String(b.dong || '');
        if (da !== db) return da.localeCompare(db, 'ko', { numeric: true });
        return parseInt(String(a.hogi_no || '').replace(/\D/g, '') || '0', 10) - parseInt(String(b.hogi_no || '').replace(/\D/g, '') || '0', 10);
      });
      for (const e of sorted) {
        total++;
        if (doneByEv.has(String(e.id))) { done++; continue; }
        pending.push({
          site_id: s.id, site_name: siteName, team: team || null,
          elevator_id: e.id, unit_no: null,
          hogi_no: e.hogi_no ?? null, dong: e.dong ?? null,
          label: e.installation_place || (e.dong ? `${e.dong} ${e.hogi_no || '호기'}` : (e.hogi_no || '호기')),
        });
      }
    } else {
      const cnt = Math.max(Number(s.elevator_count || 0), 0) || 1;
      for (let i = 1; i <= cnt; i++) {
        total++;
        if (doneByUnitNo.has(`${s.id}:${i}`)) { done++; continue; }
        pending.push({
          site_id: s.id, site_name: siteName, team: team || null,
          elevator_id: null, unit_no: i, hogi_no: `${i}호기`, dong: null, label: `${i}호기`,
        });
      }
    }
    totalUnits += total;
    completedUnits += done;
    sitesOut.push({ site_id: s.id, site_name: siteName, team: team || null, total_units: total, completed_units: done, pending_units: total - done });
  }
  return { year, month, total_units: totalUnits, completed_units: completedUnits, pending_count: pending.length, pending: pending.slice(0, 500), sites: sitesOut };
}

// ── 8) inspections.pending_list ──────────────────────────────
export async function handleInspectionsPending(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const sp = new URL(req.url).searchParams;
  const nowP = kstParts();
  const year = intParam(sp.get('year'), nowP.y, 2000, 2100);
  const month = intParam(sp.get('month'), nowP.m, 1, 12);
  const r = await computePendingInspections(ctx, year, month);
  return ok(r, { target_type: 'inspection' });
}

// ── 9) inspections.complete ──────────────────────────────────
export async function handleInspectionsComplete(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const siteId = str(b.site_id, 100);
  if (!siteId) return fail(422, 'validation_failed', 'site_id 가 필요해요.');
  const nowP = kstParts();
  const year = Number.isFinite(Number(b.year)) && b.year != null ? Math.floor(Number(b.year)) : nowP.y;
  const month = Number.isFinite(Number(b.month)) && b.month != null ? Math.floor(Number(b.month)) : nowP.m;
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return fail(422, 'validation_failed', 'year/month 가 올바르지 않아요.');
  const inspDateRaw = str(b.inspection_date, 10);
  if (inspDateRaw && !YMD_RE.test(inspDateRaw)) return fail(422, 'validation_failed', 'inspection_date 는 YYYY-MM-DD 형식이어야 해요.');
  const inspectionDate = inspDateRaw || kstYmd();

  const { site, error } = await loadSiteForCtx(ctx, siteId);
  if (error) throw error;
  if (!site) return fail(404, 'not_found');

  const { data: evRows, error: evErr } = await ctx.supabase
    .from('elevators')
    .select('id, site_id, dong, hogi_no, elevator_no, installation_place')
    .eq('site_id', siteId)
    .eq('company_id', ctx.companyId)
    .limit(500);
  if (evErr) throw evErr;
  const elevators = (evRows || []) as any[];
  const now = new Date().toISOString();

  let elevatorId: string | null = null;
  let unitNo: number | null = null;
  let hogiLabel = '';

  const wantElevId = str(b.elevator_id, 100);
  const wantHogi = str(b.hogi_no, 50);
  if (wantElevId) {
    const hit = elevators.find((e) => String(e.id) === wantElevId);
    if (!hit) return fail(404, 'not_found', '이 현장에 없는 호기예요.');
    elevatorId = String(hit.id);
    hogiLabel = hit.hogi_no || hit.elevator_no || '';
  } else if (elevators.length > 0) {
    if (wantHogi) {
      const hit = elevators.find((e) =>
        String(e.hogi_no || '') === wantHogi || String(e.elevator_no || '') === wantHogi || String(e.installation_place || '') === wantHogi);
      if (!hit) return fail(422, 'validation_failed', `이 현장에서 '${wantHogi}' 호기를 찾지 못했어요.`);
      elevatorId = String(hit.id);
      hogiLabel = hit.hogi_no || hit.elevator_no || '';
    } else if (elevators.length === 1) {
      elevatorId = String(elevators[0].id);
      hogiLabel = elevators[0].hogi_no || elevators[0].elevator_no || '';
    } else {
      return fail(422, 'validation_failed', 'elevator_id 또는 hogi_no 로 호기를 지정해 주세요.');
    }
  } else {
    // 승강기 미등록 현장 → unit_no(순번) 방식
    if (b.unit_no != null && Number.isFinite(Number(b.unit_no))) unitNo = Math.max(1, Math.floor(Number(b.unit_no)));
    else if (wantHogi) {
      const n = parseInt(wantHogi.replace(/[^0-9]/g, ''), 10);
      unitNo = Number.isFinite(n) && n >= 1 ? n : 1;
    } else unitNo = 1;
    hogiLabel = `${unitNo}호기`;
  }

  // 기존 상태 스냅샷
  let existing: any = null;
  if (elevatorId) {
    const { data } = await ctx.supabase
      .from('site_inspection_units')
      .select('id, completed, completed_by, completed_at, inspection_date')
      .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month).eq('elevator_id', elevatorId)
      .limit(1);
    existing = (data && data[0]) || null;
  } else {
    const { data } = await ctx.supabase
      .from('site_inspection_units')
      .select('id, completed, completed_by, completed_at, inspection_date')
      .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month).is('elevator_id', null).eq('unit_no', unitNo)
      .limit(1);
    existing = (data && data[0]) || null;
  }
  const wasCompleted = existing?.completed === true;
  const unitPayload: Record<string, any> = {
    company_id: ctx.companyId,
    site_id: siteId,
    elevator_id: elevatorId,
    ...(elevatorId ? {} : { unit_no: unitNo }),
    year, month,
    completed: true,
    completed_by: wasCompleted && existing?.completed_by ? existing.completed_by : ctx.actorName,
    completed_at: wasCompleted && existing?.completed_at ? existing.completed_at : now,
    inspection_date: wasCompleted ? (existing?.inspection_date ?? inspectionDate) : inspectionDate,
    updated_at: now,
  };

  // 현장 점검 노트(site_inspections) 미리 읽기 — 기존 비고·점검일 보존, 새로 완료된 경우에만 점검일 갱신
  let prevNote: any = null;
  try {
    const { data: noteRows } = await ctx.supabase
      .from('site_inspections')
      .select('id, note, inspection_date')
      .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month)
      .limit(1);
    prevNote = (noteRows && noteRows[0]) || null;
  } catch { prevNote = null; }
  const noteVal = b.note !== undefined ? str(b.note, 500) : (prevNote?.note ?? '');
  const siteInspectDate = !wasCompleted ? inspectionDate : (prevNote?.inspection_date ?? inspectionDate);

  const snapshotBefore = existing
    ? { completed: existing.completed === true, completed_by: existing.completed_by ?? null, completed_at: existing.completed_at ?? null, inspection_date: existing.inspection_date ?? null }
    : null;
  const snapshotAfter = {
    site_id: siteId, elevator_id: elevatorId, unit_no: unitNo, year, month,
    completed: true, completed_by: unitPayload.completed_by, completed_at: unitPayload.completed_at, inspection_date: unitPayload.inspection_date,
  };
  const plan: InspectionCompletePlan = {
    site_id: siteId, site_name: displaySiteName(site), elevator_id: elevatorId, unit_no: unitNo, hogi_no: hogiLabel,
    year, month, unitPayload,
    note: { prevNoteId: prevNote?.id ?? null, noteVal, siteInspectDate },
    existing_id: existing?.id ?? null,
    snapshot_before: snapshotBefore,
    snapshot_after: snapshotAfter,
  };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: {
        tool: 'inspections.complete',
        target: { site_id: siteId, site_name: displaySiteName(site), hogi_no: hogiLabel || null, year, month },
        before: snapshotBefore,
        after: snapshotAfter,
      },
      preview: { tool: 'inspections.complete', target_type: 'site_inspection_unit', target_id: existing?.id ?? null, payload: plan as any, snapshot_before: snapshotBefore },
    };
  }
  return applyInspectionComplete(ctx, plan);
}

export type InspectionCompletePlan = {
  site_id: string;
  site_name: string;
  elevator_id: string | null;
  unit_no: number | null;
  hogi_no: string;
  year: number;
  month: number;
  unitPayload: Record<string, any>;
  note: { prevNoteId: string | null; noteVal: string; siteInspectDate: string };
  existing_id: string | null;
  snapshot_before: Record<string, any> | null;
  snapshot_after: Record<string, any>;
};

/** 바로 실행 또는 preview commit 에서 호출 — site_inspection_units upsert + site_inspections 비고 갱신 */
export async function applyInspectionComplete(ctx: ExtCtx, plan: InspectionCompletePlan): Promise<HandlerResult> {
  const { site_id: siteId, elevator_id: elevatorId, unit_no: unitNo, year, month, unitPayload, note, snapshot_before, snapshot_after } = plan;
  const now = new Date().toISOString();
  if (elevatorId) {
    const { error: upErr } = await ctx.supabase.from('site_inspection_units').upsert(unitPayload, { onConflict: 'elevator_id,year,month' });
    if (upErr) {
      const del = await ctx.supabase.from('site_inspection_units').delete()
        .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month).eq('elevator_id', elevatorId);
      if (del.error) throw upErr;
      const { error: insErr } = await ctx.supabase.from('site_inspection_units').insert(unitPayload);
      if (insErr) throw insErr;
    }
  } else {
    const { error: upErr } = await ctx.supabase.from('site_inspection_units').upsert(unitPayload, { onConflict: 'site_id,year,month,unit_no' });
    if (upErr) {
      const del = await ctx.supabase.from('site_inspection_units').delete()
        .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month).is('elevator_id', null).eq('unit_no', unitNo);
      if (del.error) throw upErr;
      const { error: insErr } = await ctx.supabase.from('site_inspection_units').insert(unitPayload);
      if (insErr) throw insErr;
    }
  }

  try {
    if (note.prevNoteId) {
      await ctx.supabase.from('site_inspections').update({
        note: note.noteVal, inspection_date: note.siteInspectDate, updated_at: now,
      }).eq('id', note.prevNoteId).eq('company_id', ctx.companyId);
    } else {
      await ctx.supabase.from('site_inspections').insert({
        company_id: ctx.companyId, site_id: siteId, year, month,
        note: note.noteVal, inspection_date: note.siteInspectDate, updated_at: now,
      });
    }
  } catch (e: any) {
    console.warn('[api-keys] site_inspections 갱신 예외:', e?.message || e);
  }

  // 현장 진행률
  const { count: totalUnits } = await ctx.supabase
    .from('site_inspection_units')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', ctx.companyId).eq('site_id', siteId).eq('year', year).eq('month', month).eq('completed', true);

  return ok(
    {
      ok: true,
      site_id: siteId,
      site_name: plan.site_name,
      elevator_id: elevatorId,
      unit_no: unitNo,
      hogi_no: plan.hogi_no || null,
      year, month,
      completed: true,
      completed_by: unitPayload.completed_by,
      completed_at: unitPayload.completed_at,
      inspection_date: unitPayload.inspection_date,
      completed_units_in_month: countOrZero(totalUnits),
    },
    {
      target_type: 'site_inspection_unit',
      target_id: plan.existing_id || `${siteId}:${elevatorId || `unit${unitNo}`}:${year}-${month}`,
      undoable: true,
      snapshot_before,
      snapshot_after,
    }
  );
}

function countOrZero(c: number | null): number { return typeof c === 'number' ? c : 0; }

// ── 10) materials.request ────────────────────────────────────
export type MaterialRequestPlan = {
  payload: Record<string, any>;
  site: { id: string; name: string; team: string | null };
};

/** 바로 실행 또는 preview commit 에서 호출 — material_requests insert */
export async function applyMaterialRequest(ctx: ExtCtx, plan: MaterialRequestPlan): Promise<HandlerResult> {
  const { payload } = plan;
  const { data: ins, error: insErr } = await ctx.supabase.from('material_requests').insert(payload).select('id').single();
  if (insErr) throw insErr;
  return created(
    {
      id: ins?.id ?? null,
      site: plan.site,
      hogi_no: payload.hogi_no || null,
      material_name: payload.material_name,
      quantity: payload.quantity,
      unit: payload.unit,
      status: '신청중',
      requester_name: payload.requester_name,
      request_at: payload.request_at,
    },
    { target_type: 'material_request', target_id: ins?.id != null ? String(ins.id) : null, snapshot_after: { status: '신청중', material_name: payload.material_name, quantity: payload.quantity } }
  );
}

export async function handleMaterialsRequest(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const siteId = str(b.site_id, 100);
  const materialName = str(b.material_name, 100);
  const qty = Number(b.quantity);
  if (!siteId) return fail(422, 'validation_failed', 'site_id 가 필요해요.');
  if (!materialName) return fail(422, 'validation_failed', 'material_name(자재명)가 필요해요.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 9999) return fail(422, 'validation_failed', 'quantity 는 1~9999 정수여야 해요.');

  const { site, error } = await loadSiteForCtx(ctx, siteId);
  if (error) throw error;
  if (!site) return fail(404, 'not_found');

  const now = new Date().toISOString();
  const payload = {
    company_id: ctx.companyId,
    site_id: site.id,
    site_name: rawSiteName(site),
    team: String(site.team ?? '').trim() || null,
    team_id: (site as any).team_id || null,
    contract_type: (site as any).contract_type || null,
    hogi_no: str(b.hogi_no, 50),
    material_name: materialName,
    part_number: optStr(b.part_number, 100),
    spec: optStr(b.spec, 200),
    quantity: qty,
    unit: str(b.unit, 20) || 'EA',
    reason: optStr(b.reason, 300),
    requester_name: ctx.actorName || null,
    requester_uid: ctx.actorUserId,
    status: '신청중',
    request_at: now,
  };
  const plan: MaterialRequestPlan = {
    payload,
    site: { id: site.id, name: rawSiteName(site), team: payload.team },
  };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: {
        tool: 'materials.request',
        target: { site: plan.site, hogi_no: payload.hogi_no || null },
        before: null,
        after: { status: '신청중', material_name: materialName, quantity: qty, unit: payload.unit, hogi_no: payload.hogi_no || null },
      },
      preview: { tool: 'materials.request', target_type: 'material_request', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applyMaterialRequest(ctx, plan);
}

// ── 11) summary.morning_briefing ─────────────────────────────
export async function handleSummaryMorning(ctx: ExtCtx): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const today = kstYmd();
  const { y: year, m: month } = kstParts();

  const pending = await computePendingInspections(ctx, year, month);

  const { data: faultRows, error: fErr } = await ctx.supabase
    .from('fault_reports')
    .select('id, site_id, site_name, hogi_no, content, status, team, created_at, arrived_at')
    .eq('company_id', ctx.companyId)
    .neq('status', '완료')
    .order('created_at', { ascending: false })
    .limit(50);
  if (fErr) throw fErr;
  const nowMs = Date.now();
  const openFaults = (faultRows || []).map((f: any) => {
    const hours = f.created_at ? (nowMs - new Date(f.created_at).getTime()) / 3600000 : 0;
    return { ...f, urgent: f.status === '접수대기' && hours >= 2 };
  });
  const urgentCount = openFaults.filter((f: any) => f.urgent).length;

  // 검사 D-3 (schedule_events kind='exam' → collectExamOccurrences 재사용)
  let exams: any[] = [];
  try {
    const until = addDaysYmd(today, 3);
    const { data: evRows } = await ctx.supabase
      .from('schedule_events')
      .select('id, company_id, kind, title, start_date, end_date, all_day, start_time, end_time, site_id, site_name, team, elevator_id, repeat_rule, repeat_until, day_plans, group_key')
      .eq('company_id', ctx.companyId)
      .lte('start_date', until)
      .order('start_date', { ascending: true })
      .limit(500);
    const { data: siteRows } = await ctx.supabase
      .from('sites')
      .select('id, team')
      .eq('company_id', ctx.companyId)
      .limit(1000);
    const teamMap: Record<string, string> = {};
    (siteRows || []).forEach((s: any) => { if (s?.id && String(s.team || '').trim()) teamMap[String(s.id)] = String(s.team).trim(); });
    const occs = collectExamOccurrences((evRows || []).filter((r: any) => !r.kind || r.kind === 'exam'), teamMap, today, 3);
    exams = occs.map((o) => ({
      date: o.occurrence_date,
      d: o.d,
      milestone: o.milestone,
      title: o.title,
      site_id: o.site_id || null,
      site_name: o.site_label,
      team: o.team_label,
      hogi: o.hogi || null,
      time: o.time_label || null,
    }));
  } catch (e: any) {
    console.warn('[api-keys] 아침 요약 검사 D-3 계산 예외:', e?.message || e);
  }

  let materialsPending = 0;
  try {
    const { count } = await ctx.supabase
      .from('material_requests')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', ctx.companyId)
      .neq('status', '교체완료');
    materialsPending = countOrZero(count);
  } catch { /* 선택 항목 — 실패해도 요약은 반환 */ }

  return ok(
    {
      date: today,
      faults: {
        open_count: openFaults.length,
        urgent_count: urgentCount,
        items: openFaults.slice(0, 10).map((f: any) => ({
          id: f.id, site_name: f.site_name ?? null, hogi_no: f.hogi_no ?? null, content: f.content ?? null,
          status: f.status ?? null, team: f.team ?? null, created_at: f.created_at ?? null, urgent: f.urgent === true,
        })),
      },
      inspections: {
        year, month,
        total_units: pending.total_units,
        completed_units: pending.completed_units,
        pending_units: pending.pending_count,
        pending_sites: pending.sites.filter((s: any) => s.pending_units > 0).slice(0, 20),
      },
      exams_d3: exams,
      materials_pending_count: materialsPending,
    },
    { target_type: 'summary' }
  );
}
