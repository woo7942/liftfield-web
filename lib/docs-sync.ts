// lib/docs-sync.ts
// ─────────────────────────────────────────────────────────────
// 96단계 — 각종서류 3종(자재교체 사진철·고장처리 보고서·부품 교체 소견서) 서버 동기화 (브라우저)
//   · 로그인한 회사 멤버: public.site_documents (RLS · 같은 회사) 에 텍스트·메타 저장
//   · 사진 원본은 비공개 Storage 버킷 docs-photos ({company_id}/{doc_id}/p{칸}.jpg) — DB 에 base64 금지
//   · 로컬(IndexedDB) 은 그대로 캐시로 유지: 서버 실패·오프라인에서도 저장은 로컬에 남는다
//   · 내 PC 저장본 → 서버로 올리기(이관) 는 id 로 중복을 막고, 로컬 데이터는 절대 지우지 않는다
//   · 97단계 — docs-photos 업로드 직전 자동 압축(긴 변 1280px · WebP 우선 → JPEG · 품질 0.78 · 작은 사진 통과 · 실패 시 원본)
// ─────────────────────────────────────────────────────────────
import { supabase } from '@/lib/supabase';
import { docTitle, docNoOf, type Doc, type Photo } from '@/lib/docs-store';
import { compressImageDataUrl, dataUrlByteLength, dataUrlMime, DOCS_BUCKET_MAX_BYTES } from '@/lib/docs-image';

export const DOCS_TABLE = 'site_documents';
export const DOCS_BUCKET = 'docs-photos';
const DOC_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const PHOTO_MAX = 60;
const TEXT_MAX_MAP: Record<string, number> = {
  author: 60, authorTitle: 60, company: 120,
  reason: 1000, receivedAt: 40, doneAt: 40,
  symptom: 2000, cause: 2000, action: 3000, parts: 1000, checker: 60,
  note: 4000, partEn: 120, partKind: 4, partSec: 40, cycle: 40,
};
const DEFAULT_LABELS: Record<string, string[]> = {
  photo: ['자재 입고', '교체 전', '교체 후', '폐자재'],
  report: ['고장 부위', '조치 후'],
  opinion: ['부품 사진 1', '부품 사진 2'],
};

export type SyncPhoto = Photo & { path?: string; _hash?: string };
export type DocsSyncUser = { uid: string; name: string; companyId: string; team: string };

const typeOfDoc = (doc: Doc): 'photo' | 'report' | 'opinion' =>
  doc.type === 'report' ? 'report' : doc.type === 'opinion' ? 'opinion' : 'photo';

function quickHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ':' + s.length.toString(36);
}

function defaultPhotos(type: string): SyncPhoto[] {
  const labels = DEFAULT_LABELS[type] || DEFAULT_LABELS.photo;
  return labels.map((label) => ({ label, src: '', fit: 'cover', pos: '50% 50%', path: '', _hash: '' }));
}

export function normalizePhotos(type: string, photos: unknown): SyncPhoto[] {
  const arr = Array.isArray(photos) ? photos : [];
  const out: SyncPhoto[] = arr.slice(0, PHOTO_MAX).map((raw: any) => ({
    label: String(raw?.label ?? ''),
    src: typeof raw?.src === 'string' ? raw.src : '',
    fit: raw?.fit === 'contain' ? 'contain' : 'cover',
    pos: typeof raw?.pos === 'string' && raw.pos ? raw.pos : '50% 50%',
    path: typeof raw?.path === 'string' ? raw.path : '',
    _hash: typeof raw?._hash === 'string' ? raw._hash : '',
  }));
  if (!out.length) return defaultPhotos(type);
  return out;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read-fail'));
    fr.onload = () => resolve(String(fr.result || ''));
    fr.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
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

function extOfMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

function photoPath(companyId: string, docId: string, idx: number, mime: string): string {
  return `${companyId}/${docId}/p${idx}.${extOfMime(mime)}`;
}

/* 97단계 — 업로드 직전 사진 자동 압축(실패해도 throw 금지 · 원본 fallback) */
async function shrinkForUpload(dataUrl: string): Promise<{ dataUrl: string; bytes: number; mime: string; resized: boolean; fallback: boolean }> {
  try {
    const r = await compressImageDataUrl(dataUrl);
    if (r && typeof r.dataUrl === 'string' && r.dataUrl.startsWith('data:image/')) {
      return { dataUrl: r.dataUrl, bytes: r.bytes, mime: r.mime || dataUrlMime(r.dataUrl), resized: r.resized, fallback: r.fallback };
    }
  } catch { /* 아래 원본 fallback */ }
  return { dataUrl, bytes: dataUrlByteLength(dataUrl), mime: dataUrlMime(dataUrl) || 'image/jpeg', resized: false, fallback: true };
}

/* ── 로그인 사용자 (회사·팀) ─────────────────────────────── */
let _user: DocsSyncUser | null | undefined;

export function clearDocsSyncUserCache(): void {
  _user = undefined;
  _photoCache.clear();
}

export async function getDocsSyncUser(force = false): Promise<DocsSyncUser | null> {
  if (_user !== undefined && !force) return _user;
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data?.session?.user?.id;
    if (!uid) { _user = null; return null; }
    const { data: u, error } = await supabase.from('users').select('id, name, company_id, team').eq('id', uid).single();
    if (error || !u || !u.company_id) { _user = null; return null; }
    _user = {
      uid: String(u.id),
      name: String(u.name || ''),
      companyId: String(u.company_id),
      team: String(u.team || '').trim(),
    };
  } catch {
    _user = null;
  }
  return _user || null;
}

/* ── 서버 행 ↔ 화면 Doc ─────────────────────────────────── */
function dataOfDoc(doc: Doc): Record<string, any> {
  const data: Record<string, any> = {};
  for (const [k, max] of Object.entries(TEXT_MAX_MAP)) {
    const v = doc[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) data[k] = s.slice(0, max);
  }
  if (doc.evalData && typeof doc.evalData === 'object') {
    try {
      if (JSON.stringify(doc.evalData).length <= 8000) data.evalData = doc.evalData;
    } catch { /* 무시 */ }
  }
  return data;
}

function summaryOfDoc(doc: Doc, type: 'photo' | 'report' | 'opinion'): string {
  let s = '';
  if (type === 'report') s = String(doc.symptom || doc.action || doc.cause || '');
  else if (type === 'opinion') s = String(doc.note || '');
  else s = String(doc.reason || doc.part || '');
  return s.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function validIso(v: unknown): string | null {
  const s = String(v || '').trim();
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function rowFromDoc(doc: Doc, user: DocsSyncUser, photos: SyncPhoto[], nowIso: string): Record<string, any> {
  const type = typeOfDoc(doc);
  const dateRaw = String(doc.date || '').slice(0, 10);
  const docDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
  const dong = String(doc.dong || '').trim().slice(0, 20);
  const ho = String(doc.ho || '').trim().slice(0, 20);
  const part = String(doc.part || '').trim().slice(0, 100);
  const data = dataOfDoc(doc);
  const payloadPhotos = photos.map((p) => ({
    label: String(p.label || '사진').slice(0, 60),
    fit: p.fit === 'contain' ? 'contain' : 'cover',
    pos: String(p.pos || '50% 50%').slice(0, 20),
    path: p.path ? String(p.path).slice(0, 400) : null,
  }));
  return {
    id: String(doc.id),
    company_id: user.companyId,
    team_name: user.team || '',
    doc_type: type,
    title: docTitle(doc).slice(0, 200),
    site_id: doc.siteId ? String(doc.siteId).slice(0, 100) : null,
    site_name: String(doc.site || '').slice(0, 120),
    dong,
    ho,
    unit_label: [dong ? dong + '동' : '', ho ? ho + '호기' : ''].filter(Boolean).join(' '),
    part,
    part_id: doc.partId ? String(doc.partId).slice(0, 60) : null,
    doc_date: docDate,
    doc_no: String(doc.docNo || docNoOf(doc) || '').slice(0, 60),
    summary: summaryOfDoc(doc, type),
    payload: { data, photos: payloadPhotos },
    photo_count: photos.filter((p) => p.path || p.src).length,
    created_by: doc.createdBy ? String(doc.createdBy) : user.uid,
    updated_by: user.uid,
    created_at: validIso(doc.createdAt) || nowIso,
    updated_at: nowIso,
    deleted_at: null,
  };
}

export function rowToDoc(row: any): Doc {
  const type = row?.doc_type === 'report' ? 'report' : row?.doc_type === 'opinion' ? 'opinion' : 'photo';
  const payload = row?.payload && typeof row.payload === 'object' ? row.payload : {};
  const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data) ? payload.data : {};
  const photos = normalizePhotos(type, payload.photos);
  const doc: Doc = {
    ...data,
    id: String(row.id),
    type,
    site: String(row.site_name || ''),
    dong: String(row.dong || ''),
    ho: String(row.ho || ''),
    part: String(row.part || ''),
    partId: row.part_id ? String(row.part_id) : '',
    date: row.doc_date ? String(row.doc_date) : '',
    docNo: String(row.doc_no || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    photos,
    createdBy: row.created_by ? String(row.created_by) : '',
    _server: true,
  };
  return doc;
}

/* ── 사진 캐시 · 내려받기(서버 → 화면) ────────────────────── */
const _photoCache = new Map<string, string>();

export function clearDocsPhotoCache(): void {
  _photoCache.clear();
}

async function downloadPhoto(path: string): Promise<string | null> {
  const hit = _photoCache.get(path);
  if (hit) return hit;
  try {
    const { data, error } = await supabase.storage.from(DOCS_BUCKET).download(path);
    if (error || !data) return null;
    const url = await blobToDataUrl(data);
    if (url) _photoCache.set(path, url);
    return url || null;
  } catch {
    return null;
  }
}

/** 서버에서 받은 문서의 사진 경로를 실제 사진(data URL)으로 채운다 — 화면 열기·PDF 출력 직전에 호출 */
export async function hydrateDocPhotos(doc: Doc): Promise<Doc> {
  const photos: SyncPhoto[] = Array.isArray(doc.photos) ? doc.photos : [];
  if (!photos.some((p) => p && p.path && !p.src)) return doc;
  const next = await Promise.all(photos.map(async (p) => {
    if (!p || !p.path || p.src) return p;
    const src = await downloadPhoto(String(p.path));
    return src ? { ...p, src, _hash: quickHash(src) } : p;
  }));
  return { ...doc, photos: next };
}

/* ── 올리기(화면 → 서버) ──────────────────────────────────── */
async function uploadDocPhotos(doc: Doc, user: DocsSyncUser, id: string): Promise<{ photos: SyncPhoto[]; error?: string }> {
  const input = normalizePhotos(doc.type, doc.photos);
  const out: SyncPhoto[] = [];
  for (let i = 0; i < input.length; i++) {
    const p: SyncPhoto = { ...input[i] };
    if (p.src && p.src.startsWith('data:')) {
      /* 이미 같은 내용을 올려 둔 사진(해시 일치)은 압축도 다시 하지 않는다 */
      if (p.path && p._hash && p._hash === quickHash(p.src)) { out.push(p); continue; }
      /* 97단계 — 업로드 직전 자동 압축(긴 변 1280px · WebP 우선 · 0.78 · 작은 사진 통과 · 실패 시 원본) */
      const shrunk = await shrinkForUpload(p.src);
      const src = shrunk.dataUrl || p.src;
      const blob = dataUrlToBlob(src) || dataUrlToBlob(p.src);
      if (!blob) { out.push(p); continue; }
      const hash = quickHash(src);
      const mime = blob.type || shrunk.mime || 'image/jpeg';
      const target = photoPath(user.companyId, id, i, mime);
      if (p.path === target && p._hash === hash) { out.push({ ...p, src }); continue; } // 바뀌지 않은 사진은 다시 올리지 않는다
      if (blob.size > DOCS_BUCKET_MAX_BYTES) {
        return { photos: out, error: `사진 올리기 실패(${i + 1}번째 칸): 사진 용량이 5MB를 넘어요.` };
      }
      const up = await supabase.storage.from(DOCS_BUCKET).upload(target, blob, { upsert: true, contentType: mime });
      if (up.error) return { photos: out, error: `사진 올리기 실패(${i + 1}번째 칸): ${up.error.message}` };
      const old = p.path && p.path !== target ? p.path : '';
      if (old) { try { await supabase.storage.from(DOCS_BUCKET).remove([old]); } catch { /* 정리 실패 무시 */ } }
      p.src = src;   // 압축본을 로컬(IndexedDB)에도 남겨 저장 공간을 아낀다
      p.path = target;
      p._hash = hash;
      out.push(p);
    } else if (!p.src && p.path) {
      // 사용자가 사진을 지운 칸 → 저장소 사진도 정리(최선 노력)
      try { await supabase.storage.from(DOCS_BUCKET).remove([p.path]); } catch { /* 무시 */ }
      p.path = '';
      p._hash = '';
      out.push(p);
    } else {
      out.push(p);
    }
  }
  return { photos: out };
}

export async function saveDocToServer(
  doc: Doc,
  userArg?: DocsSyncUser | null
): Promise<{ ok: boolean; error?: string; doc?: Doc }> {
  const user = userArg === undefined ? await getDocsSyncUser() : userArg;
  if (!user) return { ok: false, error: 'not_logged_in' };
  const id = String(doc.id || '');
  if (!DOC_ID_RE.test(id)) return { ok: false, error: '문서 ID 형식이 올바르지 않아요.' };
  const up = await uploadDocPhotos(doc, user, id);
  if (up.error) return { ok: false, error: up.error };
  const now = new Date().toISOString();
  const row = rowFromDoc({ ...doc, photos: up.photos }, user, up.photos, now);
  try {
    const { data, error } = await supabase
      .from(DOCS_TABLE)
      .upsert(row, { onConflict: 'id' })
      .select('id, updated_at')
      .single();
    if (error) return { ok: false, error: error.message || '서버 저장에 실패했어요.' };
    const saved: Doc = {
      ...doc,
      photos: up.photos,
      createdAt: row.created_at,
      updatedAt: String((data as any)?.updated_at || now),
      _server: true,
    };
    return { ok: true, doc: saved };
  } catch (e: any) {
    return { ok: false, error: e?.message || '서버 저장에 실패했어요.' };
  }
}

/* ── 삭제(서버 소프트 삭제) ───────────────────────────────── */
export async function deleteDocOnServer(id: string, userArg?: DocsSyncUser | null): Promise<{ ok: boolean; error?: string }> {
  const user = userArg === undefined ? await getDocsSyncUser() : userArg;
  if (!user) return { ok: true }; // 로그인 전 = 서버에 아무것도 없음
  try {
    const { data, error } = await supabase
      .from(DOCS_TABLE)
      .update({ deleted_at: new Date().toISOString(), updated_by: user.uid })
      .eq('id', String(id))
      .eq('company_id', user.companyId)
      .is('deleted_at', null)
      .select('id');
    if (error) return { ok: false, error: error.message || '서버 삭제에 실패했어요.' };
    if (Array.isArray(data) && data.length) {
      try {
        const dir = `${user.companyId}/${id}`;
        const ls = await supabase.storage.from(DOCS_BUCKET).list(dir);
        if (!ls.error && ls.data?.length) {
          await supabase.storage.from(DOCS_BUCKET).remove(ls.data.map((f: any) => `${dir}/${f.name}`));
        }
      } catch { /* 사진 정리 실패는 삭제 성공을 막지 않는다 */ }
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || '서버 삭제에 실패했어요.' };
  }
}

/* ── 목록(서버 → 화면) ────────────────────────────────────── */
const ROW_COLS =
  'id, doc_type, title, site_id, site_name, dong, ho, unit_label, part, part_id, doc_date, doc_no, summary, payload, photo_count, created_at, updated_at, deleted_at';

export async function loadServerDocs(userArg?: DocsSyncUser | null): Promise<{ ok: true; docs: Doc[] } | { ok: false; error: string }> {
  const user = userArg === undefined ? await getDocsSyncUser() : userArg;
  if (!user) return { ok: true, docs: [] };
  try {
    const { data, error } = await supabase
      .from(DOCS_TABLE)
      .select(ROW_COLS)
      .eq('company_id', user.companyId)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(1000);
    if (error) return { ok: false, error: error.message || '서버 목록을 불러오지 못했어요.' };
    return { ok: true, docs: ((data || []) as any[]).map(rowToDoc) };
  } catch (e: any) {
    return { ok: false, error: e?.message || '서버 목록을 불러오지 못했어요.' };
  }
}

/** 로컬(이 PC) 문서와 서버 문서를 id 로 합친다 — 서버에 없는 로컬 문서(localOnly)는 이관 안내에 쓴다 */
export function mergeDocs(localDocs: Doc[], serverDocs: Doc[]): { docs: Doc[]; localOnly: Doc[] } {
  const localById = new Map<string, Doc>();
  for (const d of localDocs) localById.set(String(d.id), d);
  const serverIds = new Set(serverDocs.map((d) => String(d.id)));
  const out: Doc[] = [];
  for (const s of serverDocs) {
    const l = localById.get(String(s.id));
    if (l && String(l.updatedAt || '') >= String(s.updatedAt || '')) {
      out.push({ ...s, ...l, photos: Array.isArray(l.photos) && l.photos.length ? l.photos : s.photos, _server: true });
    } else {
      out.push({ ...s, _server: true });
    }
  }
  const localOnly: Doc[] = [];
  for (const l of localDocs) {
    if (!serverIds.has(String(l.id))) {
      out.push(l);
      localOnly.push(l);
    }
  }
  return { docs: out, localOnly };
}

/* ── 내 PC 저장본 → 서버로 올리기 (중복 방지 · 로컬은 지우지 않음) ── */
export async function migrateLocalDocsToServer(
  docs: Doc[],
  userArg?: DocsSyncUser | null,
  onProgress?: (done: number, total: number) => void
): Promise<{ ok: boolean; uploaded: number; skipped: number; failed: number; errors: string[]; docs: Doc[] }> {
  const user = userArg === undefined ? await getDocsSyncUser() : userArg;
  if (!user) return { ok: false, uploaded: 0, skipped: 0, failed: docs.length, errors: ['not_logged_in'], docs: [] };
  const existing = await loadServerDocs(user);
  const have = new Set((existing.ok ? existing.docs : []).map((d) => String(d.id)));
  let uploaded = 0;
  let skipped = 0;
  let failed = 0;
  const errors: string[] = [];
  const updated: Doc[] = [];
  let done = 0;
  for (const d of docs) {
    done += 1;
    if (have.has(String(d.id))) { skipped += 1; onProgress?.(done, docs.length); continue; }
    const r = await saveDocToServer(d, user);
    if (r.ok) {
      uploaded += 1;
      if (r.doc) updated.push(r.doc);
    } else {
      failed += 1;
      if (errors.length < 3) errors.push(`${d.site || '문서'}${r.error && r.error !== 'not_logged_in' ? ' — ' + r.error : ''}`);
    }
    onProgress?.(done, docs.length);
  }
  return { ok: failed === 0, uploaded, skipped, failed, errors, docs: updated };
}
