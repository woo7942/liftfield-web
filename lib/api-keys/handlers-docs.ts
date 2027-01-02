// lib/api-keys/handlers-docs.ts
// ─────────────────────────────────────────────────────────────
// 96단계 — 각종서류 3종 외부 API 핸들러
//   · 자재교체 사진철(photo) · 고장처리 보고서(report) · 부품 교체 소견서(opinion)
//   · site_documents 테이블(텍스트·메타만 저장 — 사진 base64 금지 · 사진 원본은 비공개 Storage 버킷 docs-photos)
//   · 격리: service_role 로 접근하고 company_id 로 고정 · 현장 키(lf_fld_…)는 본인 팀(team_name) 문서만.
//   · tools: docs.list(GET /docs) · docs.get(GET /docs/{id}) · docs.create(POST /docs · dry_run) · docs.update(PATCH /docs/{id} · dry_run · 되돌리기)
//   · 삭제 도구 없음(영구 삭제 잠금 유지). 웹 화면의 삭제는 소프트 삭제(deleted_at).
// ─────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { ExtCtx } from './auth';
import {
  type HandlerResult, ok, created, fail, readJsonBody, str, optStr, intParam, isField,
  loadSiteForCtx, YMD_RE, kstYmd, type SiteRow,
} from './handlers';
import { rawSiteName } from '@/lib/site-name';
import type { ExtErrorCode } from './respond';

export const DOC_TYPES = ['photo', 'report', 'opinion'] as const;
export type DocType = (typeof DOC_TYPES)[number];

const DOC_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const DOC_COLS =
  'id, company_id, team_name, doc_type, title, site_id, site_name, dong, ho, unit_label, part, part_id, doc_date, doc_no, summary, payload, photo_count, created_by, updated_by, created_at, updated_at, deleted_at';
/** DB CHECK(octet_length(payload::text) <= 65536) 보다 여유 있게 — 요청 본문 자체도 16KB 제한(readJsonBody) */
const MAX_PAYLOAD_BYTES = 60000;

/** data 객체에 받을 수 있는 글(텍스트) 필드와 최대 길이 — 목록 밖 키는 조용히 무시한다 */
const TEXT_MAX: Record<string, number> = {
  author: 60, authorTitle: 60, company: 120,
  reason: 1000, receivedAt: 40, doneAt: 40,
  symptom: 2000, cause: 2000, action: 3000, parts: 1000, checker: 60,
  note: 4000, partEn: 120, partKind: 4, partSec: 40, cycle: 40,
};

const DEFAULT_LABELS: Record<DocType, string[]> = {
  photo: ['자재 입고', '교체 전', '교체 후', '폐자재'],
  report: ['고장 부위', '조치 후'],
  opinion: ['부품 사진 1', '부품 사진 2'],
};

const isDocType = (v: string): v is DocType => (DOC_TYPES as readonly string[]).includes(v);
const isYmd = (v: string): boolean => YMD_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const nowIso = (): string => new Date().toISOString();

function unitLabelOf(dong: string, ho: string): string {
  return [dong ? `${dong}동` : '', ho ? `${ho}호기` : ''].filter(Boolean).join(' ');
}

/** 웹의 docNoOf 와 같은 규칙 — 날짜 8자리-동(없으면 호) 숫자 */
function docNoOf(date: string | null, dong: string, ho: string): string {
  const ds = String(date || '').replace(/[^0-9]/g, '') || '00000000';
  const d = String(dong || '').replace(/[^0-9]/g, '');
  const h = String(ho || '').replace(/[^0-9]/g, '');
  const key = d || h;
  return key ? `${ds}-${key}` : ds;
}

/** 웹의 docTitle 과 같은 규칙 (자동 제목) */
function titleOf(type: DocType, site: string, dong: string, ho: string, part: string): string {
  const head = `${site || '현장'} ${dong ? dong + '동 ' : ''}${ho ? ho + '호기 ' : ''}`.replace(/\s+/g, ' ').trim();
  if (type === 'report') return `${head} 고장처리 보고서`.trim().slice(0, 200);
  if (type === 'opinion') return `${head} ${part || '부품'} 소견서`.trim().slice(0, 200);
  return `${head} ${part || '자재교체'}`.trim().slice(0, 200);
}

function deriveSummary(type: DocType, data: Record<string, any>, part: string): string {
  let s = '';
  if (type === 'report') s = String(data.symptom || data.action || data.cause || '');
  else if (type === 'opinion') s = String(data.note || '');
  else s = String(data.reason || part || '');
  return s.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function defaultPhotos(type: DocType): any[] {
  return (DEFAULT_LABELS[type] || []).map((label) => ({ label, fit: 'cover', pos: '50% 50%', path: null }));
}

/** payload.photos → 안전한 메타 배열(경로만 · src(base64) 는 절대 저장하지 않는다) */
function readPhotos(payload: any, type: DocType): any[] {
  const arr = payload && Array.isArray(payload.photos) ? payload.photos : [];
  const out = arr.slice(0, 60).map((p: any) => ({
    label: str(p?.label, 60) || '사진',
    fit: p?.fit === 'contain' ? 'contain' : 'cover',
    pos: typeof p?.pos === 'string' ? p.pos.slice(0, 20) : '50% 50%',
    path: typeof p?.path === 'string' && p.path ? p.path.slice(0, 400) : null,
  }));
  if (!out.length) return defaultPhotos(type);
  return out;
}

function readData(payload: any): Record<string, any> {
  const d = payload && payload.data;
  return d && typeof d === 'object' && !Array.isArray(d) ? { ...(d as Record<string, any>) } : {};
}

function payloadSize(p: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(p), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** 요청 data 객체를 허용 목록·길이 제한으로 정리 (prev 위에 덮어쓰기 · null/'' 은 비움) */
function mergeData(input: unknown, prev: Record<string, any>): { ok: true; data: Record<string, any> } | { ok: false; result: HandlerResult } {
  const out: Record<string, any> = { ...(prev || {}) };
  if (input === undefined) return { ok: true, data: out };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, result: fail(422, 'validation_failed', 'data 는 JSON 객체여야 해요.') };
  }
  for (const [k, raw] of Object.entries(input as Record<string, any>)) {
    if (k === 'evalData') {
      if (raw === null || raw === undefined || raw === '') {
        delete out.evalData;
        continue;
      }
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, result: fail(422, 'validation_failed', 'data.evalData 는 객체여야 해요.') };
      }
      let s = '';
      try {
        s = JSON.stringify(raw);
      } catch {
        s = 'x'.repeat(999999);
      }
      if (s.length > 8000) return { ok: false, result: fail(422, 'validation_failed', 'data.evalData 가 너무 커요(8KB 이하).') };
      out.evalData = raw;
      continue;
    }
    if (!(k in TEXT_MAX)) continue; // 허용 목록 밖 키는 무시
    if (raw === null || raw === undefined) {
      out[k] = '';
      continue;
    }
    if (typeof raw !== 'string' && typeof raw !== 'number') {
      return { ok: false, result: fail(422, 'validation_failed', `data.${k} 는 문자열이어야 해요.`) };
    }
    out[k] = String(raw).trim().slice(0, TEXT_MAX[k]);
  }
  return { ok: true, data: out };
}

function listView(r: any) {
  return {
    id: String(r.id),
    doc_type: String(r.doc_type || ''),
    title: String(r.title || ''),
    site_id: r.site_id ?? null,
    site_name: String(r.site_name || ''),
    dong: String(r.dong || ''),
    ho: String(r.ho || ''),
    unit_label: String(r.unit_label || ''),
    part: String(r.part || ''),
    part_id: r.part_id ?? null,
    doc_date: r.doc_date ?? null,
    doc_no: String(r.doc_no || ''),
    summary: String(r.summary || ''),
    photo_count: Number(r.photo_count || 0),
    created_by: r.created_by ?? null,
    updated_by: r.updated_by ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
  };
}

function detailView(r: any) {
  const type = (isDocType(String(r.doc_type || '')) ? r.doc_type : 'photo') as DocType;
  const photos = readPhotos(r.payload, type);
  return {
    ...listView(r),
    team_name: r.team_name ? String(r.team_name) : null,
    photos: photos.map((p: any) => ({ label: p.label, fit: p.fit, pos: p.pos, has_photo: !!p.path })),
    data: readData(r.payload),
  };
}

/** 되돌리기 비교용 스냅샷 — 수정 가능한 컬럼만 */
function snapshotOf(r: any): Record<string, any> {
  return {
    doc_type: r.doc_type ?? null,
    title: r.title ?? '',
    site_id: r.site_id ?? null,
    site_name: r.site_name ?? '',
    dong: r.dong ?? '',
    ho: r.ho ?? '',
    unit_label: r.unit_label ?? '',
    part: r.part ?? '',
    part_id: r.part_id ?? null,
    doc_date: r.doc_date ?? null,
    doc_no: r.doc_no ?? '',
    summary: r.summary ?? '',
    payload: r.payload ?? {},
    photo_count: Number(r.photo_count || 0),
  };
}

function canon(v: any): any {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}
function sameVal2(a: any, b: any): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  return String(a) === String(b);
}

async function loadDocForCtx(ctx: ExtCtx, id: string, includeDeleted = false): Promise<{ row: any | null; error?: any }> {
  let q = ctx.supabase.from('site_documents').select(DOC_COLS).eq('id', id).eq('company_id', ctx.companyId);
  if (!includeDeleted) q = q.is('deleted_at', null);
  if (isField(ctx)) q = q.eq('team_name', ctx.teamName || '__none__');
  const { data, error } = await q.maybeSingle();
  if (error) return { row: null, error };
  return { row: (data as any) || null };
}

// ═════════════════════════════════════════════════════════════
// 1) docs.list — GET /api/ext/v1/docs
// ═════════════════════════════════════════════════════════════
export async function handleDocsList(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const sp = new URL(req.url).searchParams;
  const typeRaw = (sp.get('type') || '').trim();
  if (typeRaw && !isDocType(typeRaw)) {
    return fail(422, 'validation_failed', `type 은 ${DOC_TYPES.join(' / ')} 중 하나여야 해요.`);
  }
  const limit = intParam(sp.get('limit'), 50, 1, 200);
  const siteId = str(sp.get('site_id'), 100);
  const qRaw = (sp.get('q') || '').trim().slice(0, 60);
  const q = qRaw.replace(/[(),%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const from = (sp.get('from') || '').trim();
  const to = (sp.get('to') || '').trim();
  if (from && !isYmd(from)) return fail(422, 'validation_failed', 'from 은 YYYY-MM-DD 형식이어야 해요.');
  if (to && !isYmd(to)) return fail(422, 'validation_failed', 'to 는 YYYY-MM-DD 형식이어야 해요.');
  if (from && to && from > to) return fail(422, 'validation_failed', 'from 은 to 보다 빠르거나 같아야 해요.');

  const filters = {
    type: typeRaw || null, site_id: siteId || null, q: qRaw || null, from: from || null, to: to || null, limit,
  };

  if (isField(ctx) && !ctx.teamName) {
    return ok({ count: 0, filters, docs: [] }, { target_type: 'document' });
  }

  let query = ctx.supabase
    .from('site_documents')
    .select(DOC_COLS)
    .eq('company_id', ctx.companyId)
    .is('deleted_at', null);
  if (isField(ctx)) query = query.eq('team_name', ctx.teamName);
  if (typeRaw) query = query.eq('doc_type', typeRaw);
  if (siteId) query = query.eq('site_id', siteId);
  if (from) query = query.gte('doc_date', from);
  if (to) query = query.lte('doc_date', to);
  if (q) {
    query = query.or(`site_name.ilike.%${q}%,title.ilike.%${q}%,part.ilike.%${q}%,summary.ilike.%${q}%,dong.ilike.%${q}%,ho.ilike.%${q}%`);
  }
  const { data, error } = await query.order('updated_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const docs = ((data || []) as any[]).map(listView);
  return ok({ count: docs.length, filters, docs }, { target_type: 'document' });
}

// ═════════════════════════════════════════════════════════════
// 2) docs.get — GET /api/ext/v1/docs/{id}
// ═════════════════════════════════════════════════════════════
export async function handleDocsGet(ctx: ExtCtx, docIdRaw: string): Promise<HandlerResult> {
  const id = String(docIdRaw || '').trim();
  if (!DOC_ID_RE.test(id)) return fail(404, 'not_found');
  const { row, error } = await loadDocForCtx(ctx, id);
  if (error) throw error;
  if (!row) return fail(404, 'not_found');
  return ok({ doc: detailView(row) }, { target_type: 'document', target_id: id });
}

// ═════════════════════════════════════════════════════════════
// 3) docs.create — POST /api/ext/v1/docs (dry_run 지원)
// ═════════════════════════════════════════════════════════════
export type DocCreatePlan = { mode: 'insert'; row: Record<string, any>; after: Record<string, any> };
export type DocUpdatePlan = {
  mode: 'update'; id: string; updates: Record<string, any>;
  before: Record<string, any>; after: Record<string, any>;
};

export async function applyDocsCreate(ctx: ExtCtx, plan: DocCreatePlan): Promise<HandlerResult> {
  const { data, error } = await ctx.supabase.from('site_documents').insert(plan.row).select(DOC_COLS).single();
  if (error) throw error;
  const row = data as any;
  return created(
    { ok: true, action: 'created', doc: detailView(row) },
    { target_type: 'document', target_id: String(row.id), snapshot_after: plan.after }
  );
}

export async function handleDocsCreate(ctx: ExtCtx, req: NextRequest): Promise<HandlerResult> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;

  const typeRaw = str(b.doc_type, 20);
  if (!isDocType(typeRaw)) {
    return fail(422, 'validation_failed', `doc_type 은 ${DOC_TYPES.join(' / ')} 중 하나여야 해요.`);
  }
  const docType: DocType = typeRaw;

  // 현장 연결(선택) — 같은 회사(+현장 키는 본인 팀) 현장만
  const siteIdRaw = str(b.site_id, 100);
  let site: SiteRow | null = null;
  if (siteIdRaw) {
    const r = await loadSiteForCtx(ctx, siteIdRaw);
    if (r.error) throw r.error;
    if (!r.site) return fail(404, 'not_found');
    site = r.site;
  }

  const siteName = (str(b.site_name, 120) || (site ? rawSiteName(site) : '')).slice(0, 120);
  const dong = str(b.dong, 20);
  const ho = str(b.ho, 20);
  const part = str(b.part, 100);
  const partId = optStr(b.part_id, 60);

  // doc_date — 생략 시 오늘(KST) · '' / null 이면 날짜 없음
  let docDate: string | null;
  if (b.doc_date === undefined) docDate = kstYmd();
  else if (b.doc_date === null || b.doc_date === '') docDate = null;
  else {
    const dv = str(b.doc_date, 10);
    if (!isYmd(dv)) return fail(422, 'validation_failed', 'doc_date 는 YYYY-MM-DD 형식이어야 해요.');
    docDate = dv;
  }

  const teamName = isField(ctx)
    ? String(ctx.teamName || '')
    : (optStr(b.team_name, 60) || (site ? String(site.team ?? '').trim() : '') || '');

  const merged = mergeData(b.data, {});
  if (!merged.ok) return merged.result;
  const data = merged.data;

  const title = str(b.title, 200) || titleOf(docType, siteName, dong, ho, part);
  const summary = str(b.summary, 1000) || deriveSummary(docType, data, part);
  const payload = { data, photos: defaultPhotos(docType) };
  if (payloadSize(payload) > MAX_PAYLOAD_BYTES) {
    return fail(422, 'validation_failed', '문서 내용이 너무 커요(본문 16KB 초과).');
  }

  const now = nowIso();
  const row: Record<string, any> = {
    id: crypto.randomUUID(),
    company_id: ctx.companyId,
    team_name: teamName,
    doc_type: docType,
    title,
    site_id: site ? String(site.id) : null,
    site_name: siteName,
    dong,
    ho,
    unit_label: unitLabelOf(dong, ho),
    part,
    part_id: partId,
    doc_date: docDate,
    doc_no: docNoOf(docDate, dong, ho),
    summary,
    payload,
    photo_count: 0,
    created_by: ctx.actorUserId,
    updated_by: ctx.actorUserId,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const after = snapshotOf(row);
  const plan: DocCreatePlan = { mode: 'insert', row, after };

  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'docs.create', target: { document: { id: null, doc_type: docType, title } }, before: null, after },
      preview: { tool: 'docs.create', target_type: 'document', target_id: null, payload: plan as any, snapshot_before: null },
    };
  }
  return applyDocsCreate(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 4) docs.update — PATCH /api/ext/v1/docs/{id} (dry_run · 되돌리기)
// ═════════════════════════════════════════════════════════════
export async function applyDocsUpdate(ctx: ExtCtx, plan: DocUpdatePlan): Promise<HandlerResult> {
  let q = ctx.supabase
    .from('site_documents')
    .update(plan.updates)
    .eq('id', plan.id)
    .eq('company_id', ctx.companyId)
    .is('deleted_at', null);
  if (isField(ctx)) q = q.eq('team_name', ctx.teamName || '__none__');
  const { data, error } = await q.select(DOC_COLS).single();
  if (error) {
    if ((error as any).code === 'PGRST116') return fail(404, 'not_found');
    throw error;
  }
  const row = data as any;
  return ok(
    { ok: true, action: 'updated', doc: detailView(row) },
    {
      target_type: 'document',
      target_id: plan.id,
      undoable: true,
      snapshot_before: plan.before,
      snapshot_after: plan.after,
    }
  );
}

export async function handleDocsUpdate(ctx: ExtCtx, docIdRaw: string, req: NextRequest): Promise<HandlerResult> {
  const id = String(docIdRaw || '').trim();
  if (!DOC_ID_RE.test(id)) return fail(404, 'not_found');
  const loaded = await loadDocForCtx(ctx, id);
  if (loaded.error) throw loaded.error;
  const row = loaded.row;
  if (!row) return fail(404, 'not_found');

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.result;
  const b = parsed.body;
  const docType = String(row.doc_type || '') as DocType;
  if (!isDocType(docType)) return fail(422, 'validation_failed', '문서 종류가 올바르지 않아요.');

  // doc_type 은 바꿀 수 없다
  if (b.doc_type !== undefined && String(b.doc_type) !== docType) {
    return fail(422, 'validation_failed', 'doc_type 은 바꿀 수 없어요.');
  }

  const prevSiteName = String(row.site_name || '');
  const prevDong = String(row.dong || '');
  const prevHo = String(row.ho || '');
  const prevPart = String(row.part || '');
  const prevData = readData(row.payload);
  const prevPhotos = readPhotos(row.payload, docType);

  // 현장 연결 변경
  let newSiteId: string | null = row.site_id ?? null;
  let newSiteName = prevSiteName;
  if (b.site_id !== undefined) {
    const sid = str(b.site_id, 100);
    if (!sid) {
      newSiteId = null;
      if (b.site_name !== undefined) newSiteName = str(b.site_name, 120);
    } else {
      const r = await loadSiteForCtx(ctx, sid);
      if (r.error) throw r.error;
      if (!r.site) return fail(404, 'not_found');
      newSiteId = String(r.site.id);
      newSiteName = str(b.site_name, 120) || rawSiteName(r.site);
    }
  } else if (b.site_name !== undefined) {
    newSiteName = str(b.site_name, 120);
  }

  const newDong = b.dong !== undefined ? str(b.dong, 20) : prevDong;
  const newHo = b.ho !== undefined ? str(b.ho, 20) : prevHo;
  const newPart = b.part !== undefined ? str(b.part, 100) : prevPart;
  const newPartId = b.part_id !== undefined ? optStr(b.part_id, 60) : (row.part_id ?? null);

  let newDate: string | null = row.doc_date ?? null;
  if (b.doc_date !== undefined) {
    if (b.doc_date === null || b.doc_date === '') newDate = null;
    else {
      const dv = str(b.doc_date, 10);
      if (!isYmd(dv)) return fail(422, 'validation_failed', 'doc_date 는 YYYY-MM-DD 형식이어야 해요.');
      newDate = dv;
    }
  }

  const mergedData = mergeData(b.data, prevData);
  if (!mergedData.ok) return mergedData.result;
  const newData = mergedData.data;

  const newPayload = { data: newData, photos: prevPhotos };
  if (payloadSize(newPayload) > MAX_PAYLOAD_BYTES) {
    return fail(422, 'validation_failed', '문서 내용이 너무 커요(본문 16KB 초과).');
  }

  const autoTitleOld = titleOf(docType, prevSiteName, prevDong, prevHo, prevPart);
  const autoTitleNew = titleOf(docType, newSiteName, newDong, newHo, newPart);
  const prevTitle = String(row.title || '');
  let newTitle = prevTitle || autoTitleOld;
  if (b.title !== undefined) newTitle = str(b.title, 200) || autoTitleNew;
  else if (prevTitle === autoTitleOld) newTitle = autoTitleNew;

  const autoSummaryOld = deriveSummary(docType, prevData, prevPart);
  const autoSummaryNew = deriveSummary(docType, newData, newPart);
  const prevSummary = String(row.summary || '');
  let newSummary = prevSummary;
  if (b.summary !== undefined) newSummary = str(b.summary, 1000);
  else if (!prevSummary || prevSummary === autoSummaryOld) newSummary = autoSummaryNew;

  const photoCount = prevPhotos.filter((p: any) => !!p.path).length;
  const nextSnapshot: Record<string, any> = {
    doc_type: docType,
    title: newTitle,
    site_id: newSiteId,
    site_name: newSiteName,
    dong: newDong,
    ho: newHo,
    unit_label: unitLabelOf(newDong, newHo),
    part: newPart,
    part_id: newPartId,
    doc_date: newDate,
    doc_no: docNoOf(newDate, newDong, newHo),
    summary: newSummary,
    payload: newPayload,
    photo_count: photoCount,
  };

  const prevSnapshot = snapshotOf(row);
  const changedKeys = Object.keys(nextSnapshot).filter((k) => !sameVal2(prevSnapshot[k], nextSnapshot[k]));
  if (!changedKeys.length && b.dry_run !== true) {
    return ok({ ok: true, action: 'unchanged', doc: detailView(row), changed: [] }, { target_type: 'document', target_id: id });
  }

  const before: Record<string, any> = {};
  const after: Record<string, any> = {};
  for (const k of changedKeys) {
    before[k] = prevSnapshot[k];
    after[k] = nextSnapshot[k];
  }
  const updates: Record<string, any> = { ...after, updated_by: ctx.actorUserId, updated_at: nowIso() };
  const plan: DocUpdatePlan = { mode: 'update', id, updates, before, after };

  if (b.dry_run === true) {
    return {
      status: 200,
      body: { tool: 'docs.update', target: { document: { id, doc_type: docType, title: newTitle } }, before, after },
      preview: { tool: 'docs.update', target_type: 'document', target_id: id, payload: plan as any, snapshot_before: before },
    };
  }
  return applyDocsUpdate(ctx, plan);
}

// ═════════════════════════════════════════════════════════════
// 5) 되돌리기 — audit.undo 가 docs.update 로그에 대해 호출
// ═════════════════════════════════════════════════════════════
export type DocUndoOutcome =
  | { ok: true; restored: Record<string, any>; target_type: string; target_id: string; tool: string }
  | { ok: false; status: number; code: ExtErrorCode; message: string };

export async function undoDocsUpdate(ctx: ExtCtx, log: any): Promise<DocUndoOutcome> {
  const sb = log.snapshot_before;
  const sa = log.snapshot_after || {};
  if (!sb || typeof sb !== 'object' || !log.target_id) {
    return { ok: false, status: 409, code: 'not_undoable', message: '이 문서 생성은 되돌릴 수 없어요(변경만 되돌리기 가능).' };
  }
  const { row, error } = await loadDocForCtx(ctx, String(log.target_id));
  if (error) throw error;
  if (!row) return { ok: false, status: 404, code: 'not_found', message: '대상 문서를 찾을 수 없어요.' };
  for (const k of Object.keys(sa)) {
    if (!sameVal2(row[k] ?? null, sa[k] ?? null)) {
      return { ok: false, status: 409, code: 'conflict', message: '이 작업 이후 문서가 바뀌어 되돌릴 수 없어요(충돌).' };
    }
  }
  const restore: Record<string, any> = {};
  for (const k of Object.keys(sb)) restore[k] = sb[k] ?? null;
  const { error: upErr } = await ctx.supabase
    .from('site_documents')
    .update({ ...restore, updated_by: ctx.actorUserId, updated_at: nowIso() })
    .eq('id', log.target_id)
    .eq('company_id', ctx.companyId)
    .is('deleted_at', null);
  if (upErr) throw upErr;
  return { ok: true, restored: restore, target_type: 'document', target_id: String(log.target_id), tool: log.action };
}
