// lib/api-keys/handlers-phase2.ts
// ─────────────────────────────────────────────────────────────
// 외부 API Phase 2 — 관리자 운영 도구 + dry_run/commit 적용 + 감사 이력/되돌리기
//  · 모든 쿼리는 ctx.companyId 로 고정. 현장 키(lf_fld_)는 관리자 전용 도구에서 403(field_key_admin_scope).
//  · quotes 는 company_id 컬럼이 없다 → sites.company_id 경유(site_id ∈ 이 회사 현장) 로만 격리한다.
//  · 쓰기 도구는 (검증 → 계획) 과 (실행 apply*) 을 분리한다 — dry_run=true 는 계획만 api_previews 에 저장(쓰기 0),
//    POST /previews/{id}/commit 이 apply* 를 호출한다.
//  · 되돌리기(audit.undo)는 snapshot_before 를 복원한다. snapshot_after 와 현재 DB 가 다르면 409 conflict.
//  · delete:permanent / 영구 삭제 도구는 존재하지 않는다.
// ─────────────────────────────────────────────────────────────
import type { NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExtCtx } from './auth';
import {
  type HandlerResult, ok, created, fail, readJsonBody, str, optStr, intParam, isField,
  fetchAllRows, loadSiteForCtx, YMD_RE, addDaysYmd, kstYmd, type SiteRow,
  applyFaultCreate, applyFaultUpdate, applyInspectionComplete, applyMaterialRequest,
} from './handlers';
import { displaySiteName, rawSiteName } from '@/lib/site-name';
import { collectWeeklySummary } from '@/lib/weeklySummary';
import { loadPendingDefects } from '@/lib/pendingDefects';
import type { ExtErrorCode } from './respond';
import { applyDocsCreate, applyDocsUpdate, undoDocsUpdate } from './handlers-docs';

export const SCHEDULE_KINDS = ['inspection', 'exam', 'work', 'etc'] as const;
export const LEAVE_TYPES = ['연차', '반차', '휴가', '병가', '경조사', '기타'] as const;
export const QUOTE_STATUSES = ['승인대기', '승인', '반려'] as const;
export const DEFECT_STATUSES = ['미대응', '대응중', '완료'] as const;

const isYmd = (v: string): boolean => YMD_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isHm = (v: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
function nowIso(): string { return new Date().toISOString(); }

// ── 공용: 이 회사 현장 id → SiteRow 맵 ──────────────────────────
async function loadCompanySiteMap(ctx: ExtCtx): Promise<Map<string, SiteRow>> {
  const rows = (await fetchAllRows(ctx.supabase, 'sites', 'id, site_name, name, team, team_id, company_id', (q) => q.eq('company_id', ctx.companyId), 1000, 5)) as SiteRow[];
  const m = new Map<string, SiteRow>();
  for (const r of rows) if (r && r.id) m.set(String(r.id), r);
  return m;
}

// ═════════════════════════════════════════════════════════════
// 1) 검사일정 — exams.list / schedules.upsert
// ═════════════════════════════════════════════════════════════
const SCHEDULE_COLS = 'id, kind, title, start_date, end_date, all_day, start_time, end_time, site_id, site_name, team, elevator_id, assignee, memo, repeat_rule, repeat_until';

function scheduleView(r: any) {
  return {
    id: r.id,
    kind: r.kind ?? null,
    title: r.title ?? null,
    start_date: r.start_date ?? null,
    end_date: r.end_date ?? null,
    all_day: r.all_day === true,
    start_time: r.start_time ?? null,
    end_time: r.end_time ?? null,
    site_id: r.site_id ?? null,
    site_name: r.site_name ?? null,
    team: r.team ?? null,
    elevator_id: r.elevator_id ?? null,
    assignee: r.assignee ?? null,
    memo: r.memo ?? null,
    repeat_rule: r.repeat_rule ?? null,
    repeat_until: r.repeat_until ?? null,
  };
}

export async function handleExamsList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const today = kstYmd();
  const fromRaw = (sp.get('from') || '').trim();
  const toRaw = (sp.get('to') || '').trim();
  const from = fromRaw || today;
  const to = toRaw || addDaysYmd(from, 30);
  if (!isYmd(from)) return fail(422, 'validation_failed', 'from 은 YYYY-MM-DD 형식이어야 해요.');
  if (!isYmd(to)) return fail(422, 'validation_failed', 'to 는 YYYY-MM-DD 형식이어야 해요.');
  if (from > to) return fail(422, 'validation_failed', 'from 은 to 보다 빠르거나 같아야 해요.');
  const kind = (sp.get('kind') || '').trim();
  if (kind && !(SCHEDULE_KINDS as readonly string[]).includes(kind)) {
    return fail(422, 'validation_failed', `kind 는 ${SCHEDULE_KINDS.join(' / ')} 중 하나여야 해요.`);
  }
  const limit = intParam(sp.get('limit'), 100, 1, 200);

  let q = ctx.supabase
    .from('schedule_events')
    .select(SCHEDULE_COLS)
    .eq('company_id', ctx.companyId)
    .lte('start_date', to)
    .order('start_date', { ascending: true })
    .limit(1000);
  if (kind) q = q.eq('kind', kind);
  const { data, error } = await q;
  if (error) throw error;
  const rows = ((data || []) as any[])
    .filter((r) => {
      const s = String(r.start_date || '');
      const e = String(r.end_date || r.start_date || '');
      return s >= from || (!!e && e >= from);
    })
    .slice(0, limit)
    .map(scheduleView);
  return ok({ from, to, count: rows.length, schedules: rows }, { target_type: 'schedule' });
}

export type ScheduleUpsertPlan = {
  mode: 'insert' | 'update';
  id?: string;
  payload: Record<string, any>;
  before: Record<string, any> | null;
  after: Record<string, any>;
};

export async function applySchedulesUpsert(ctx: ExtCtx, plan: ScheduleUpsertPlan): Promise<HandlerResult> {
  if (plan.mode === 'update' && plan.id) {
    const { error } = await ctx.supabase.from('schedule_events').update(plan.payload).eq('id', plan.id).eq('company_id', ctx.companyId);
    if (error) throw error;
    return ok(
      { ok: true, action: 'updated', schedule: { id: plan.id, ...plan.after } },
      { target_type: 'schedule', target_id: plan.id, undoable: true, snapshot_before: plan.before, snapshot_after: plan.after }
    );
  }
  const { data, error } = await ctx.supabase.from('schedule_events').insert(plan.payload).select('id').single();
  if (error) throw error;
  const id = (data as any)?.id ?? null;
  return created(
    { ok: true, action: 'created', schedule: { id, ...plan.after } },
    { target_type: 'schedule', target_id: id != null ? String(id) : null, snapshot_after: plan.after }
  );
}

export async function handleSchedulesUpsert(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const idRaw = str(b.id, 60);
  const kind = str(b.kind, 20) || 'inspection';
  if (!(SCHEDULE_KINDS as readonly string[]).includes(kind)) {
    return fail(422, 'validation_failed', `kind 는 ${SCHEDULE_KINDS.join(' / ')} 중 하나여야 해요.`);
  }
  const title = str(b.title, 120);
  if (!title) return fail(422, 'validation_failed', 'title(일정 제목)이 필요해요.');
  const startDate = str(b.start_date, 10);
  if (!isYmd(startDate)) return fail(422, 'validation_failed', 'start_date 는 YYYY-MM-DD 형식이어야 해요.');
  const endRaw = str(b.end_date, 10);
  const endDate = endRaw || startDate;
  if (!isYmd(endDate)) return fail(422, 'validation_failed', 'end_date 는 YYYY-MM-DD 형식이어야 해요.');
  if (endDate < startDate) return fail(422, 'validation_failed', 'end_date 는 start_date 보다 빠를 수 없어요.');
  const repeatUntilRaw = str(b.repeat_until, 10);
  if (repeatUntilRaw && !isYmd(repeatUntilRaw)) return fail(422, 'validation_failed', 'repeat_until 은 YYYY-MM-DD 형식이어야 해요.');
  const startTime = optStr(b.start_time, 5);
  const endTime = optStr(b.end_time, 5);
  if (startTime && !isHm(startTime)) return fail(422, 'validation_failed', 'start_time 은 HH:MM 형식이어야 해요.');
  if (endTime && !isHm(endTime)) return fail(422, 'validation_failed', 'end_time 은 HH:MM 형식이어야 해요.');
  if (startTime && endTime && endTime < startTime) return fail(422, 'validation_failed', 'end_time 은 start_time 보다 빠를 수 없어요.');
  const allDay = b.all_day === undefined ? !startTime : b.all_day === true;

  const siteIdRaw = str(b.site_id, 100);
  let site: SiteRow | null = null;
  if (siteIdRaw) {
    const r = await loadSiteForCtx(ctx, siteIdRaw);
    if (r.error) throw r.error;
    if (!r.site) return fail(404, 'not_found');
    site = r.site;
  }
  const now = nowIso();
  const fields: Record<string, any> = {
    kind,
    title,
    start_date: startDate,
    end_date: endDate,
    all_day: allDay,
    start_time: startTime,
    end_time: endTime,
    site_id: site ? site.id : (siteIdRaw || null),
    site_name: site ? rawSiteName(site) : optStr(b.site_name, 120),
    team: site ? (String(site.team ?? '').trim() || null) : optStr(b.team, 60),
    elevator_id: optStr(b.elevator_id, 200),
    assignee: optStr(b.assignee, 60),
    memo: optStr(b.memo, 500),
    repeat_rule: str(b.repeat_rule, 20) || 'none',
    repeat_until: repeatUntilRaw || null,
  };

  if (idRaw) {
    if (!/^[0-9a-fA-F-]{8,40}$/.test(idRaw)) return fail(404, 'not_found');
    const { data: rowData, error } = await ctx.supabase
      .from('schedule_events')
      .select(SCHEDULE_COLS)
      .eq('id', idRaw)
      .eq('company_id', ctx.companyId)
      .maybeSingle();
    if (error) throw error;
    const row = rowData as any;
    if (!row) return fail(404, 'not_found');
    const before: Record<string, any> = {};
    for (const k of Object.keys(fields)) before[k] = row[k] ?? null;
    const plan: ScheduleUpsertPlan = { mode: 'update', id: String(row.id), payload: { ...fields, updated_at: now }, before, after: { ...fields } };
    if (b.dry_run === true) {
      return {
        status: 200,
        body: { tool: 'schedules.upsert', target: { schedule: { id: row.id, title: row.title ?? null } }, before, after: fields },
        preview: { tool: 'schedules.upsert', target_type: 'schedule', target_id: String(row.id), payload: plan as any, snapshot_before: before },
      };
    }
    return applySchedulesUpsert(ctx, plan);
  }

  const plan: ScheduleUpsertPlan = {
    mode: 'insert',
    payload: { ...fields, company_id: ctx.companyId, created_by: ctx.actorUserId, created_at: now, updated_at: now },
    before: null,
    after: { ...fields },
  };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'schedules.upsert', target: { schedule: { id: null, title } }, before: null, after: fields },
      preview: { tool: 'schedules.upsert', target_type: 'schedule', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applySchedulesUpsert(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 2) 검사 지적사항 — defects.list / defects.update_status
// ═════════════════════════════════════════════════════════════
export async function handleDefectsList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const limit = intParam(sp.get('limit'), 50, 1, 200);
  const res = await loadPendingDefects(ctx.supabase as any, ctx.companyId);
  if (res.error) throw res.error;
  const defects = (res.data || []).slice(0, limit).map((d) => ({
    id: d.id,
    site_id: d.site_id,
    site_name: d.site_name,
    elevator_id: d.elevator_id,
    hogi_no: d.hogi_no,
    elevator_no: d.elevator_no,
    inspct_de: d.inspct_de,
    inspct_kind_nm: d.inspct_kind_nm,
    disp_words: d.disp_words,
    item_count: d.item_count,
    items: d.items,
    status: d.status,
    updated_at: (d as any).updated_at ?? null,
  }));
  return ok({ count: defects.length, defects }, { target_type: 'defect' });
}

const defectItemKey = (f: any, i: number): string => `${i}|${f?.standardArticle || ''}|${String(f?.failDesc || '').slice(0, 30)}`;

export type DefectUpdatePlan = {
  defect_id: string;
  upd: Record<string, any>;
  before: { status: string; item_checks: Record<string, any> };
  after: { status: string; item_checks: Record<string, any> };
  site_name?: string | null;
  hogi_no?: string | null;
  item_count: number;
  done_count: number;
};

export async function applyDefectsUpdate(ctx: ExtCtx, plan: DefectUpdatePlan): Promise<HandlerResult> {
  const { error } = await ctx.supabase
    .from('safety_inspections')
    .update(plan.upd)
    .eq('id', plan.defect_id)
    .eq('company_id', ctx.companyId);
  if (error) throw error;
  return ok(
    {
      ok: true,
      defect: {
        id: plan.defect_id,
        site_name: plan.site_name ?? null,
        hogi_no: plan.hogi_no ?? null,
        status: plan.after.status,
        item_count: plan.item_count,
        done_count: plan.done_count,
        item_checks: plan.after.item_checks,
      },
    },
    { target_type: 'defect', target_id: plan.defect_id, undoable: true, snapshot_before: plan.before, snapshot_after: plan.after }
  );
}

export async function handleDefectsUpdate(ctx: ExtCtx, defectId: string, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  if (!defectId) return fail(404, 'not_found');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  if (b.item_index === undefined && b.status === undefined) {
    return fail(422, 'validation_failed', 'item_index(0부터) 또는 status 중 하나가 필요해요.');
  }
  const { data: rowData, error } = await ctx.supabase
    .from('safety_inspections')
    .select('id, company_id, site_id, site_name, elevator_id, hogi_no, fail_detail, item_checks, status')
    .eq('id', defectId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) throw error;
  const row = rowData as any;
  if (!row) return fail(404, 'not_found');
  const failItems: any[] = Array.isArray(row.fail_detail) ? row.fail_detail : [];
  if (failItems.length === 0) return fail(422, 'validation_failed', '이 검사에는 지적사항 항목이 없어요.');
  const oldChecks: Record<string, any> = row.item_checks && typeof row.item_checks === 'object' ? { ...row.item_checks } : {};
  const oldStatus = String(row.status || '미대응');
  const checks: Record<string, any> = { ...oldChecks };
  let newStatus = oldStatus;

  if (b.item_index !== undefined) {
    const idx = Number(b.item_index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= failItems.length) {
      return fail(422, 'validation_failed', `item_index 는 0~${failItems.length - 1} 사이 정수여야 해요.`);
    }
    const key = defectItemKey(failItems[idx], idx);
    const cur = checks[key] || { done: false, note: '' };
    const done = b.done === true;
    const note = b.note !== undefined ? str(b.note, 500) : String(cur.note || '');
    const next: Record<string, any> = { ...cur, done, note };
    if (done && cur.done !== true) next.at = nowIso();
    if (!done) delete next.at;
    checks[key] = next;
    const doneCnt = failItems.reduce((n, f, i) => n + (checks[defectItemKey(f, i)]?.done === true ? 1 : 0), 0);
    newStatus = doneCnt === failItems.length ? '완료' : doneCnt > 0 ? '대응중' : '미대응';
  }
  if (b.status !== undefined) {
    const st = str(b.status, 10);
    if (!(DEFECT_STATUSES as readonly string[]).includes(st)) {
      return fail(422, 'validation_failed', `status 는 ${DEFECT_STATUSES.join(' / ')} 중 하나여야 해요.`);
    }
    newStatus = st;
  }
  const doneCount = failItems.reduce((n, f, i) => n + (checks[defectItemKey(f, i)]?.done === true ? 1 : 0), 0);
  const before = { status: oldStatus, item_checks: oldChecks };
  const after = { status: newStatus, item_checks: checks };
  const plan: DefectUpdatePlan = {
    defect_id: String(row.id),
    upd: { item_checks: checks, status: newStatus, updated_at: nowIso() },
    before,
    after,
    site_name: row.site_name ?? null,
    hogi_no: row.hogi_no ?? null,
    item_count: failItems.length,
    done_count: doneCount,
  };

  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'defects.update_status', target: { defect: { id: row.id, site_name: row.site_name ?? null, hogi_no: row.hogi_no ?? null } }, before, after: { status: newStatus, done_count: doneCount, item_count: failItems.length } },
      preview: { tool: 'defects.update_status', target_type: 'defect', target_id: String(row.id), payload: plan as any, snapshot_before: before },
    };
  }
  return applyDefectsUpdate(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 3) 견적 — quotes.list / quotes.create_draft / quotes.approve
//    quotes 에는 company_id 가 없다 → sites.company_id 경유로만 격리한다.
// ═════════════════════════════════════════════════════════════
const QUOTE_COLS = 'id, site_id, title, amount, status, team_id, created_by, approved_by, approved_at, rejected_reason, payment_confirmed, invoice_issued, items, created_at, updated_at';

export async function handleQuotesList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const status = (sp.get('status') || '').trim();
  if (status && !(QUOTE_STATUSES as readonly string[]).includes(status)) {
    return fail(422, 'validation_failed', `status 는 ${QUOTE_STATUSES.join(' / ')} 중 하나여야 해요.`);
  }
  const limit = intParam(sp.get('limit'), 50, 1, 200);
  const siteMap = await loadCompanySiteMap(ctx);
  const siteIds = Array.from(siteMap.keys());
  if (siteIds.length === 0) return ok({ count: 0, quotes: [] }, { target_type: 'quote' });

  let quotes: any[] = [];
  for (let i = 0; i < siteIds.length; i += 80) {
    const chunk = siteIds.slice(i, i + 80);
    let q = ctx.supabase.from('quotes').select(QUOTE_COLS).in('site_id', chunk);
    if (status) q = q.eq('status', status);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
    if (error) throw error;
    quotes = quotes.concat(data || []);
  }
  quotes.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const out = quotes.slice(0, limit).map((q) => {
    const site = siteMap.get(String(q.site_id || ''));
    return { ...q, site_name: site ? displaySiteName(site) : null };
  });
  return ok({ count: out.length, quotes: out }, { target_type: 'quote' });
}

export type QuoteDraftPlan = {
  payload: Record<string, any>;
  site_id: string;
  site_name: string;
  title: string;
  amount: number;
};

function itemAmount(it: any): number {
  const a = Number(it?.amount);
  if (Number.isFinite(a) && a >= 0) return a;
  const qty = Number(it?.qty ?? it?.quantity ?? 1);
  const up = Number(it?.unit_price ?? it?.unitPrice ?? it?.price ?? 0);
  if (Number.isFinite(qty) && Number.isFinite(up) && qty >= 0 && up >= 0) return qty * up;
  return NaN;
}

export async function applyQuotesCreateDraft(ctx: ExtCtx, plan: QuoteDraftPlan): Promise<HandlerResult> {
  const { data, error } = await ctx.supabase.from('quotes').insert(plan.payload).select('id').single();
  if (error) throw error;
  const id = (data as any)?.id ?? null;
  return created(
    {
      ok: true,
      action: 'created',
      quote: {
        id,
        site_id: plan.site_id,
        site_name: plan.site_name,
        title: plan.title,
        amount: plan.amount,
        status: plan.payload.status,
        team_id: plan.payload.team_id ?? null,
        created_by: ctx.actorUserId,
        created_by_name: ctx.actorName,
        items: plan.payload.items,
        created_at: plan.payload.created_at,
      },
    },
    { target_type: 'quote', target_id: id != null ? String(id) : null, snapshot_after: { status: plan.payload.status, title: plan.title, amount: plan.amount, site_id: plan.site_id } }
  );
}

export async function handleQuotesCreateDraft(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const siteId = str(b.site_id, 100);
  if (!siteId) return fail(422, 'validation_failed', 'site_id 가 필요해요.');
  const title = str(b.title, 120);
  if (!title) return fail(422, 'validation_failed', 'title(견적 제목)이 필요해요.');
  const items = Array.isArray(b.items) ? b.items : null;
  if (!items || items.length === 0) return fail(422, 'validation_failed', 'items(품목 배열)가 1개 이상 필요해요.');
  if (items.length > 100) return fail(422, 'validation_failed', 'items 는 100개 이하여야 해요.');
  if (items.some((it: any) => !it || typeof it !== 'object' || Array.isArray(it))) {
    return fail(422, 'validation_failed', 'items 의 각 항목은 객체여야 해요.');
  }
  let amount: number;
  if (b.amount !== undefined && b.amount !== null && b.amount !== '') {
    amount = Number(b.amount);
  } else {
    amount = items.reduce((s: number, it: any) => s + itemAmount(it), 0);
  }
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) {
    return fail(422, 'validation_failed', 'amount(견적 금액)가 올바르지 않아요. amount 를 보내거나 각 품목에 amount/qty·unit_price 를 넣어 주세요.');
  }
  const { site, error } = await loadSiteForCtx(ctx, siteId);
  if (error) throw error;
  if (!site) return fail(404, 'not_found');

  const now = nowIso();
  const siteName = displaySiteName(site);
  // 이 앱의 견적 초안 상태 = '승인대기' (app/quote/page.tsx — 승인 전 상태이며 승인/반려만 존재)
  const payload: Record<string, any> = {
    site_id: site.id,
    team_id: (site as any).team_id || null,
    title,
    amount,
    status: '승인대기',
    created_by: ctx.actorUserId,
    items,
    approved_by: null,
    approved_at: null,
    rejected_reason: null,
    created_at: now,
    updated_at: now,
  };
  const plan: QuoteDraftPlan = { payload, site_id: site.id, site_name: siteName, title, amount };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'quotes.create_draft', target: { site: { id: site.id, name: siteName }, title }, before: null, after: { status: '승인대기', title, amount, item_count: items.length } },
      preview: { tool: 'quotes.create_draft', target_type: 'quote', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applyQuotesCreateDraft(ctx, plan);
}

export type QuoteApprovePlan = {
  quote_id: string;
  upd: Record<string, any>;
  before: { status: string | null; approved_by: string | null; approved_at: string | null; rejected_reason: string | null };
  quote_label: string;
};

export async function applyQuotesApprove(ctx: ExtCtx, plan: QuoteApprovePlan): Promise<HandlerResult> {
  const { error } = await ctx.supabase.from('quotes').update(plan.upd).eq('id', plan.quote_id);
  if (error) throw error;
  return ok(
    {
      ok: true,
      quote: {
        id: plan.quote_id,
        title: plan.quote_label,
        status: '승인',
        approved_by: plan.upd.approved_by,
        approved_at: plan.upd.approved_at,
        rejected_reason: null,
      },
    },
    { target_type: 'quote', target_id: plan.quote_id, undoable: false, snapshot_before: plan.before, snapshot_after: { status: '승인', approved_by: plan.upd.approved_by, approved_at: plan.upd.approved_at, rejected_reason: null } }
  );
}

export async function handleQuotesApprove(ctx: ExtCtx, quoteId: string, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  if (!quoteId) return fail(404, 'not_found');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const { data: qData, error } = await ctx.supabase
    .from('quotes')
    .select('id, site_id, title, status, approved_by, approved_at, rejected_reason')
    .eq('id', quoteId)
    .maybeSingle();
  if (error) throw error;
  const q = qData as any;
  if (!q) return fail(404, 'not_found');
  // quotes 에는 company_id 가 없다 → site_id 가 이 회사 현장인지 확인(타 회사 견적은 404)
  const { site, error: sErr } = await loadSiteForCtx(ctx, String(q.site_id || ''));
  if (sErr) throw sErr;
  if (!site) return fail(404, 'not_found');

  const cur = String(q.status || '');
  if (cur !== '승인대기') {
    return fail(409, 'conflict', `승인대기 상태의 견적만 승인할 수 있어요(현재: ${cur || '없음'}).`);
  }
  const now = nowIso();
  const before = {
    status: q.status ?? null,
    approved_by: q.approved_by ?? null,
    approved_at: q.approved_at ?? null,
    rejected_reason: q.rejected_reason ?? null,
  };
  const upd = { status: '승인', approved_by: ctx.actorName, approved_at: now, rejected_reason: null, updated_at: now };
  const plan: QuoteApprovePlan = { quote_id: String(q.id), upd, before, quote_label: String(q.title || '') };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'quotes.approve', target: { quote: { id: q.id, title: q.title ?? null, site_name: displaySiteName(site) } }, before, after: { status: '승인', approved_by: ctx.actorName, approved_at: now, rejected_reason: null } },
      preview: { tool: 'quotes.approve', target_type: 'quote', target_id: String(q.id), payload: plan as any, snapshot_before: before },
    };
  }
  return applyQuotesApprove(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 4) 자재 조회 — materials.list (관리자 키 전용 · materials:read)
// ═════════════════════════════════════════════════════════════
export async function handleMaterialsList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const limit = intParam(sp.get('limit'), 20, 1, 100);
  const status = (sp.get('status') || '').trim();
  const siteId = (sp.get('site_id') || '').trim();
  let q = ctx.supabase
    .from('material_requests')
    .select('id, site_id, site_name, team, hogi_no, material_name, part_number, spec, quantity, unit, reason, requester_name, status, request_at, created_at')
    .eq('company_id', ctx.companyId);
  if (status) q = q.eq('status', status);
  if (siteId) q = q.eq('site_id', siteId);
  const { data, error } = await q.order('request_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const rows = (data || []) as any[];
  return ok({ count: rows.length, materials: rows }, { target_type: 'material_request' });
}

// ═════════════════════════════════════════════════════════════
// 5) 연차/휴가 — leave.list / leave.request
// ═════════════════════════════════════════════════════════════
export async function handleLeaveList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const status = (sp.get('status') || '').trim();
  if (status && !['pending', 'approved', 'rejected'].includes(status)) {
    return fail(422, 'validation_failed', 'status 는 pending / approved / rejected 중 하나여야 해요.');
  }
  const year = (sp.get('year') || '').trim();
  if (year && !/^\d{4}$/.test(year)) return fail(422, 'validation_failed', 'year 는 YYYY 4자리여야 해요.');
  const userId = (sp.get('user_id') || '').trim();
  const limit = intParam(sp.get('limit'), 50, 1, 200);
  let q = ctx.supabase
    .from('leave_requests')
    .select('id, user_id, user_name, type, start_date, end_date, reason, status, created_at')
    .eq('company_id', ctx.companyId);
  if (status) q = q.eq('status', status);
  if (userId) q = q.eq('user_id', userId);
  const { data, error } = await q.order('start_date', { ascending: false }).limit(500);
  if (error) throw error;
  let rows = ((data || []) as any[]).map((r) => ({
    id: r.id,
    user_id: r.user_id ?? null,
    user_name: r.user_name ?? null,
    type: r.type ?? null,
    start_date: r.start_date ?? null,
    end_date: r.end_date ?? null,
    reason: r.reason ?? null,
    status: r.status ?? null,
    created_at: r.created_at ?? null,
  }));
  if (year) rows = rows.filter((r) => String(r.start_date || '').startsWith(year));
  rows = rows.slice(0, limit);
  return ok({ count: rows.length, leaves: rows }, { target_type: 'leave_request' });
}

export type LeaveRequestPlan = {
  payload: Record<string, any>;
  target: { id: string; name: string };
};

export async function applyLeaveRequest(ctx: ExtCtx, plan: LeaveRequestPlan): Promise<HandlerResult> {
  const { data, error } = await ctx.supabase.from('leave_requests').insert(plan.payload).select('id').single();
  if (error) throw error;
  const id = (data as any)?.id ?? null;
  return created(
    {
      ok: true,
      id,
      user: plan.target,
      type: plan.payload.type,
      start_date: plan.payload.start_date,
      end_date: plan.payload.end_date,
      reason: plan.payload.reason,
      status: 'pending',
      created_at: plan.payload.created_at,
    },
    { target_type: 'leave_request', target_id: id != null ? String(id) : null, snapshot_after: { status: 'pending', type: plan.payload.type, start_date: plan.payload.start_date, end_date: plan.payload.end_date } }
  );
}

export async function handleLeaveRequest(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const type = str(b.type, 10);
  if (!(LEAVE_TYPES as readonly string[]).includes(type)) {
    return fail(422, 'validation_failed', `type 은 ${LEAVE_TYPES.join(' / ')} 중 하나여야 해요.`);
  }
  const startDate = str(b.start_date, 10);
  if (!isYmd(startDate)) return fail(422, 'validation_failed', 'start_date 는 YYYY-MM-DD 형식이어야 해요.');
  const endRaw = str(b.end_date, 10);
  const endDate = endRaw || startDate;
  if (!isYmd(endDate)) return fail(422, 'validation_failed', 'end_date 는 YYYY-MM-DD 형식이어야 해요.');
  if (endDate < startDate) return fail(422, 'validation_failed', 'end_date 는 start_date 보다 빠를 수 없어요.');
  if (type === '반차' && startDate !== endDate) return fail(422, 'validation_failed', '반차는 하루만 신청할 수 있어요.');
  const reason = str(b.reason, 300);

  // 대상: 기본값 = 키 소유자(관리자 본인). user_id 를 주면 같은 회사의 활성 사용자만.
  let targetId = ctx.actorUserId;
  let targetName = ctx.actorName;
  const wantUser = str(b.user_id, 100);
  if (wantUser && wantUser !== ctx.actorUserId) {
    const { data: uData, error } = await ctx.supabase
      .from('users')
      .select('id, name, company_id, is_active, deleted_at')
      .eq('id', wantUser)
      .eq('company_id', ctx.companyId)
      .maybeSingle();
    if (error) throw error;
    const u = uData as any;
    if (!u || u.deleted_at || u.is_active === false) return fail(404, 'not_found');
    targetId = String(u.id);
    targetName = String(u.name || '');
  }

  const now = nowIso();
  const payload: Record<string, any> = {
    company_id: ctx.companyId,
    user_id: targetId,
    user_name: targetName,
    type,
    start_date: startDate,
    end_date: endDate,
    reason,
    status: 'pending',
    created_at: now,
  };
  const plan: LeaveRequestPlan = { payload, target: { id: targetId, name: targetName } };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'leave.request', target: { user: plan.target }, before: null, after: { type, start_date: startDate, end_date: endDate, reason, status: 'pending' } },
      preview: { tool: 'leave.request', target_type: 'leave_request', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applyLeaveRequest(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 6) 주간 운영 요약 — summary.weekly_overview
// ═════════════════════════════════════════════════════════════
export async function handleSummaryWeekly(ctx: ExtCtx): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const today = kstYmd();
  const metrics = await collectWeeklySummary(ctx.supabase as any, ctx.companyId, today);
  return ok({ date: today, ...metrics }, { target_type: 'summary' });
}

// ═════════════════════════════════════════════════════════════
// 7) 현장 메모 수정 — sites.update_memo
// ═════════════════════════════════════════════════════════════
export type SiteMemoPlan = { site_id: string; upd: Record<string, any>; before: { memo: string }; after: { memo: string } };

export async function applySitesUpdateMemo(ctx: ExtCtx, plan: SiteMemoPlan): Promise<HandlerResult> {
  const { error } = await ctx.supabase.from('sites').update(plan.upd).eq('id', plan.site_id).eq('company_id', ctx.companyId);
  if (error) throw error;
  return ok(
    { ok: true, site_id: plan.site_id, memo: plan.after.memo },
    { target_type: 'site', target_id: plan.site_id, undoable: true, snapshot_before: plan.before, snapshot_after: plan.after }
  );
}

export async function handleSiteMemoUpdate(ctx: ExtCtx, siteId: string, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  if (!siteId) return fail(404, 'not_found');
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  if (typeof b.memo !== 'string') return fail(422, 'validation_failed', 'memo(문자열)가 필요해요.');
  const memo = str(b.memo, 1000);
  const { data: rowData, error } = await ctx.supabase
    .from('sites')
    .select('id, site_name, name, memo, team')
    .eq('id', siteId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) throw error;
  const row = rowData as any;
  if (!row) return fail(404, 'not_found');
  const before = { memo: String(row.memo ?? '') };
  const after = { memo };
  const plan: SiteMemoPlan = { site_id: String(row.id), upd: { memo, updated_at: nowIso() }, before, after };
  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'sites.update_memo', target: { site: { id: row.id, name: displaySiteName(row) } }, before, after },
      preview: { tool: 'sites.update_memo', target_type: 'site', target_id: String(row.id), payload: plan as any, snapshot_before: before },
    };
  }
  return applySitesUpdateMemo(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 8) 감사 이력 조회 — audit.list (이 키의 기록만 · 관리자 키 전용)
// ═════════════════════════════════════════════════════════════
const AUDIT_LIST_COLS =
  'id, created_at, source, action, method, endpoint, status_code, error_code, duration_ms, target_type, target_id, dry_run, undoable, undone_at, undo_of_log_id, actor_name, team_name, snapshot_before, snapshot_after';

export async function handleAuditList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  const sp = new URL(req.url).searchParams;
  const limit = intParam(sp.get('limit'), 50, 1, 200);
  const action = (sp.get('action') || '').trim();
  const targetType = (sp.get('target_type') || '').trim();
  const targetId = (sp.get('target_id') || '').trim();
  const undoable = (sp.get('undoable') || '').trim();
  const dryRun = (sp.get('dry_run') || '').trim();

  let q = ctx.supabase
    .from('api_audit_logs')
    .select(AUDIT_LIST_COLS)
    .eq('company_id', ctx.companyId)
    .eq('key_id', ctx.key.id);
  if (action) q = q.eq('action', action);
  if (targetType) q = q.eq('target_type', targetType);
  if (targetId) q = q.eq('target_id', targetId);
  if (undoable === 'true') q = q.eq('undoable', true);
  if (undoable === 'false') q = q.eq('undoable', false);
  if (dryRun === 'true') q = q.eq('dry_run', true);
  if (dryRun === 'false') q = q.eq('dry_run', false);
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw error;
  const logs = ((data || []) as any[]).map((l) => ({
    id: l.id,
    created_at: l.created_at ?? null,
    source: l.source ?? null,
    action: l.action ?? null,
    method: l.method ?? null,
    endpoint: l.endpoint ?? null,
    status_code: l.status_code ?? null,
    error_code: l.error_code ?? null,
    duration_ms: l.duration_ms ?? null,
    target_type: l.target_type ?? null,
    target_id: l.target_id ?? null,
    dry_run: l.dry_run === true,
    undoable: l.undoable === true,
    undone_at: l.undone_at ?? null,
    undo_of_log_id: l.undo_of_log_id ?? null,
    actor_name: l.actor_name ?? null,
    team_name: l.team_name ?? null,
    snapshot_before: l.snapshot_before ?? null,
    snapshot_after: l.snapshot_after ?? null,
    can_undo: l.undoable === true && l.undone_at == null && Number(l.status_code) < 400 && l.dry_run !== true,
  }));
  return ok({ key_id: ctx.key.id, key: `${ctx.key.key_prefix}••••••••${ctx.key.key_last4}`, count: logs.length, logs }, { target_type: 'audit' });
}

// ═════════════════════════════════════════════════════════════
// 9) 되돌리기 — audit.undo (snapshot_before 복원 · 충돌 409)
// ═════════════════════════════════════════════════════════════
type UndoOk = { ok: true; restored: Record<string, any>; target_type: string; target_id: string; tool: string };
type UndoFail = { ok: false; status: number; code: ExtErrorCode; message: string };
type UndoOutcome = UndoOk | UndoFail;

const ufail = (status: number, code: ExtErrorCode, message: string): UndoFail => ({ ok: false, status, code, message });

function canon(v: any): any {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}
function stableStr(v: any): string { return JSON.stringify(canon(v ?? null)); }
function sameVal(a: any, b: any): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'object' || typeof b === 'object') return stableStr(a) === stableStr(b);
  const sa = String(a);
  const sb = String(b);
  if (sa === sb) return true;
  if (/^\d{4}-\d{2}-\d{2}T/.test(sa) && /^\d{4}-\d{2}-\d{2}T/.test(sb)) {
    const ta = Date.parse(sa);
    const tb = Date.parse(sb);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta === tb;
  }
  return false;
}

async function undoFaultUpdate(ctx: ExtCtx, log: any): Promise<UndoOutcome> {
  const sb = log.snapshot_before || {};
  const sa = log.snapshot_after || {};
  if (!log.target_id) return ufail(404, 'not_found', undefined as any);
  const { data, error } = await ctx.supabase
    .from('fault_reports')
    .select('id, status, received_at, arrived_at, completed_at, fault_cause, fault_action, fault_note')
    .eq('id', log.target_id)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) throw error;
  const row = data as any;
  if (!row) return ufail(404, 'not_found', '대상 고장 접수를 찾을 수 없어요.');
  for (const k of Object.keys(sa)) {
    if (!sameVal(row[k], sa[k])) return ufail(409, 'conflict', '이 작업 이후 고장 접수가 바뀌어 되돌릴 수 없어요(충돌).');
  }
  const restore: Record<string, any> = {
    status: sb.status,
    received_at: sb.received_at ?? null,
    arrived_at: sb.arrived_at ?? null,
    completed_at: sb.completed_at ?? null,
    fault_cause: sb.fault_cause ?? '',
    fault_action: sb.fault_action ?? '',
    fault_note: sb.fault_note ?? '',
  };
  const { error: upErr } = await ctx.supabase.from('fault_reports').update(restore).eq('id', log.target_id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'fault_report', target_id: String(log.target_id), tool: log.action };
}

async function undoInspectionComplete(ctx: ExtCtx, log: any): Promise<UndoOutcome> {
  const sb = log.snapshot_before;
  const sa = log.snapshot_after || {};
  const siteId = sa.site_id;
  const year = Number(sa.year);
  const month = Number(sa.month);
  if (!siteId || !year || !month) return ufail(409, 'not_undoable', '스냅샷에 대상 정보가 없어 되돌릴 수 없어요.');
  let q = ctx.supabase
    .from('site_inspection_units')
    .select('id, completed, completed_by, completed_at, inspection_date')
    .eq('company_id', ctx.companyId)
    .eq('site_id', siteId)
    .eq('year', year)
    .eq('month', month);
  if (sa.elevator_id) q = q.eq('elevator_id', sa.elevator_id);
  else q = q.is('elevator_id', null).eq('unit_no', sa.unit_no);
  const { data, error } = await q.limit(1);
  if (error) throw error;
  const row = (data && data[0]) as any;
  if (!row) return ufail(404, 'not_found', '대상 점검 기록을 찾을 수 없어요.');
  if (row.completed !== true || !sameVal(row.completed_at, sa.completed_at)) {
    return ufail(409, 'conflict', '이 작업 이후 점검 기록이 바뀌어 되돌릴 수 없어요(충돌).');
  }
  const restore = sb
    ? { completed: sb.completed === true, completed_by: sb.completed_by ?? null, completed_at: sb.completed_at ?? null, inspection_date: sb.inspection_date ?? null }
    : { completed: false, completed_by: null, completed_at: null, inspection_date: null };
  const { error: upErr } = await ctx.supabase.from('site_inspection_units').update({ ...restore, updated_at: nowIso() }).eq('id', row.id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'site_inspection_unit', target_id: String(row.id), tool: log.action };
}

async function undoSiteMemo(ctx: ExtCtx, log: any): Promise<UndoOutcome> {
  const sb = log.snapshot_before || {};
  const sa = log.snapshot_after || {};
  if (!log.target_id) return ufail(404, 'not_found', '대상 현장을 찾을 수 없어요.');
  const { data, error } = await ctx.supabase.from('sites').select('id, memo').eq('id', log.target_id).eq('company_id', ctx.companyId).maybeSingle();
  if (error) throw error;
  const row = data as any;
  if (!row) return ufail(404, 'not_found', '대상 현장을 찾을 수 없어요.');
  if (!sameVal(String(row.memo ?? ''), String(sa.memo ?? ''))) {
    return ufail(409, 'conflict', '이 작업 이후 현장 메모가 바뀌어 되돌릴 수 없어요(충돌).');
  }
  const restore = { memo: String(sb.memo ?? '') };
  const { error: upErr } = await ctx.supabase.from('sites').update({ ...restore, updated_at: nowIso() }).eq('id', log.target_id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'site', target_id: String(log.target_id), tool: log.action };
}

async function undoDefectUpdate(ctx: ExtCtx, log: any): Promise<UndoOutcome> {
  const sb = log.snapshot_before || {};
  const sa = log.snapshot_after || {};
  if (!log.target_id) return ufail(404, 'not_found', '대상 지적사항을 찾을 수 없어요.');
  const { data, error } = await ctx.supabase
    .from('safety_inspections')
    .select('id, status, item_checks')
    .eq('id', log.target_id)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) throw error;
  const row = data as any;
  if (!row) return ufail(404, 'not_found', '대상 지적사항을 찾을 수 없어요.');
  if (String(row.status ?? '') !== String(sa.status ?? '') || stableStr(row.item_checks || {}) !== stableStr(sa.item_checks || {})) {
    return ufail(409, 'conflict', '이 작업 이후 지적사항이 바뀌어 되돌릴 수 없어요(충돌).');
  }
  const restore = { status: String(sb.status ?? '미대응'), item_checks: sb.item_checks || {} };
  const { error: upErr } = await ctx.supabase.from('safety_inspections').update({ ...restore, updated_at: nowIso() }).eq('id', log.target_id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'defect', target_id: String(log.target_id), tool: log.action };
}

async function undoScheduleUpdate(ctx: ExtCtx, log: any): Promise<UndoOutcome> {
  const sb = log.snapshot_before;
  const sa = log.snapshot_after || {};
  if (!sb || !log.target_id) return ufail(409, 'not_undoable', '이 일정 등록은 되돌릴 수 없어요(변경만 되돌리기 가능).');
  const { data, error } = await ctx.supabase.from('schedule_events').select(SCHEDULE_COLS).eq('id', log.target_id).eq('company_id', ctx.companyId).maybeSingle();
  if (error) throw error;
  const row = data as any;
  if (!row) return ufail(404, 'not_found', '대상 일정을 찾을 수 없어요.');
  for (const k of Object.keys(sa)) {
    if (k === 'updated_at') continue;
    if (!sameVal(row[k] ?? null, sa[k] ?? null)) {
      return ufail(409, 'conflict', '이 작업 이후 일정이 바뀌어 되돌릴 수 없어요(충돌).');
    }
  }
  const restore: Record<string, any> = {};
  for (const k of Object.keys(sb)) restore[k] = sb[k] ?? null;
  const { error: upErr } = await ctx.supabase.from('schedule_events').update({ ...restore, updated_at: nowIso() }).eq('id', log.target_id).eq('company_id', ctx.companyId);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'schedule', target_id: String(log.target_id), tool: log.action };
}

export async function handleAuditUndo(ctx: ExtCtx, logIdRaw: string): Promise<HandlerResult> {
  if (isField(ctx)) return fail(403, 'field_key_admin_scope');
  if (!/^\d{1,18}$/.test(logIdRaw)) return fail(404, 'not_found');
  const logId = Number(logIdRaw);
  const { data: logData, error } = await ctx.supabase
    .from('api_audit_logs')
    .select('id, company_id, key_id, action, status_code, dry_run, target_type, target_id, undoable, undone_at, snapshot_before, snapshot_after')
    .eq('id', logId)
    .eq('company_id', ctx.companyId)
    .maybeSingle();
  if (error) throw error;
  const log = logData as any;
  if (!log) return fail(404, 'not_found');
  if (log.dry_run === true) return fail(409, 'not_undoable', '미리보기(dry_run) 기록은 되돌릴 대상이 아니에요.');
  if (log.undone_at) return fail(409, 'conflict', '이미 되돌린 작업이에요.');
  if (Number(log.status_code) >= 400) return fail(409, 'not_undoable', '실패한 호출은 되돌릴 대상이 아니에요.');
  if (log.undoable !== true) return fail(409, 'not_undoable', '이 작업은 되돌릴 수 없어요.');

  let outcome: UndoOutcome;
  switch (log.action) {
    case 'faults.update_status': outcome = await undoFaultUpdate(ctx, log); break;
    case 'inspections.complete': outcome = await undoInspectionComplete(ctx, log); break;
    case 'sites.update_memo': outcome = await undoSiteMemo(ctx, log); break;
    case 'defects.update_status': outcome = await undoDefectUpdate(ctx, log); break;
    case 'schedules.upsert': outcome = await undoScheduleUpdate(ctx, log); break;
    case 'docs.update': outcome = await undoDocsUpdate(ctx, log); break;
    default: outcome = ufail(409, 'not_undoable', '이 작업은 되돌릴 수 없어요.');
  }
  if (!outcome.ok) return fail(outcome.status, outcome.code, outcome.message);

  // 원래 로그에 undone_at 표시 (되돌리기 자체는 sendResult 가 audit.undo 행으로 새로 기록)
  try {
    await ctx.supabase.from('api_audit_logs').update({ undone_at: nowIso() }).eq('id', logId).eq('company_id', ctx.companyId);
  } catch { /* 표시 실패가 복원을 되돌리지 않는다 */ }

  return ok(
    {
      ok: true,
      undone: {
        log_id: logId,
        tool: log.action,
        target_type: outcome.target_type,
        target_id: outcome.target_id,
        restored: outcome.restored,
      },
      audit_before: log.snapshot_after ?? null,
    },
    {
      target_type: outcome.target_type,
      target_id: outcome.target_id,
      snapshot_before: log.snapshot_after ?? null,
      snapshot_after: outcome.restored,
      undoable: false,
      audit_action: 'audit.undo',
      undo_of_log_id: logId,
    }
  );
}

// ═════════════════════════════════════════════════════════════
// 10) preview commit — api_previews.payload(tool) → apply*
// ═════════════════════════════════════════════════════════════
export async function applyPlan(ctx: ExtCtx, tool: string, payload: any): Promise<HandlerResult> {
  switch (tool) {
    case 'faults.create': return applyFaultCreate(ctx, payload);
    case 'faults.update_status': return applyFaultUpdate(ctx, payload);
    case 'inspections.complete': return applyInspectionComplete(ctx, payload);
    case 'materials.request': return applyMaterialRequest(ctx, payload);
    case 'schedules.upsert': return applySchedulesUpsert(ctx, payload);
    case 'quotes.create_draft': return applyQuotesCreateDraft(ctx, payload);
    case 'quotes.approve': return applyQuotesApprove(ctx, payload);
    case 'defects.update_status': return applyDefectsUpdate(ctx, payload);
    case 'sites.update_memo': return applySitesUpdateMemo(ctx, payload);
    case 'leave.request': return applyLeaveRequest(ctx, payload);
    case 'docs.create': return applyDocsCreate(ctx, payload);
    case 'docs.update': return applyDocsUpdate(ctx, payload);
    default: return fail(404, 'not_found');
  }
}
