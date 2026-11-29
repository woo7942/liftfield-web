export type Photo = { label: string; src: string; fit?: 'cover' | 'contain'; pos?: string };

/* 문서 한 건 — 화면마다 쓰는 항목이 달라 자유 필드를 허용합니다. */
export type Doc = {
  id: string;
  type: 'photo' | 'report';
  createdAt?: string;
  updatedAt?: string;
  company?: string;
  author?: string;
  authorTitle?: string;
  site?: string;
  dong?: string;
  ho?: string;
  part?: string;
  date?: string;
  reason?: string;
  receivedAt?: string;
  doneAt?: string;
  symptom?: string;
  cause?: string;
  action?: string;
  parts?: string;
  checker?: string;
  photos?: Photo[];
  docNo?: string;
  [k: string]: any;
};

/* [lf-docs-fix] 각종서류 — 로컬 저장소(내 PC), 유형별 분리 저장, 이미지 압축, 파일명 자동 생성 */
export const DB_NAME = 'liftfield_docs';
export const DB_VER = 2;
const LEGACY_STORE = 'docs';
const MIG_KEY = 'lf_docs_migrated_v2';
const PROFILE_KEY = 'lf_docs_profile_v1';

/* 저장함 분리: 자재교체 사진철 / 고장처리 보고서 */
export const STORES: Record<'photo' | 'report', string> = { photo: 'photo_docs', report: 'report_docs' };

export const DEF_LABELS = ['자재 입고', '교체 전', '교체 후', '폐자재'];

let _db: IDBDatabase | null = null;
function openDB(): Promise<IDBDatabase> {
  if (_db) return Promise.resolve(_db);
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) return reject(new Error('no-idb'));
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      Object.values(STORES).forEach((s) => {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => { _db = req.result; resolve(req.result); };
    req.onerror = () => reject(req.error);
  });
}

const LS_KEY = 'lf_docs_fallback_v2';
function lsAll(): Doc[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(raw) ? (raw as Doc[]) : [];
  } catch { return []; }
}
function lsWrite(list: Doc[]) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(list)); } catch (e) {}
}

const storeOf = (type?: 'photo' | 'report' | string) => STORES[(type as 'photo' | 'report')] || STORES.photo;

function getAll(db: IDBDatabase, name: string): Promise<Doc[]> {
  return new Promise<Doc[]>((resolve) => {
    if (!db.objectStoreNames.contains(name)) return resolve([]);
    const tx = db.transaction(name, 'readonly');
    const req = tx.objectStore(name).getAll();
    req.onsuccess = () => resolve((req.result || []) as Doc[]);
    req.onerror = () => resolve([]);
  });
}

async function migrateLegacy(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return;
  if (localStorage.getItem(MIG_KEY) === '1') return;
  try {
    const rows = await getAll(db, LEGACY_STORE);
    for (const d of rows) {
      const t: 'photo' | 'report' = d.type === 'report' ? 'report' : 'photo';
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORES[t], 'readwrite');
        tx.objectStore(STORES[t]).put({ ...d, type: t });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
    localStorage.setItem(MIG_KEY, '1');
  } catch (e) {}
}

export async function loadDocs(): Promise<Doc[]> {
  try {
    const db = await openDB();
    await migrateLegacy(db);
    const [photo, report] = await Promise.all([getAll(db, STORES.photo), getAll(db, STORES.report)]);
    return [
      ...photo.map((d) => ({ ...d, type: 'photo' as const })),
      ...report.map((d) => ({ ...d, type: 'report' as const })),
    ];
  } catch (e) {
    return lsAll();
  }
}

export async function saveDoc(doc: Doc): Promise<boolean> {
  const t: 'photo' | 'report' = doc.type === 'report' ? 'report' : 'photo';
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORES[t], 'readwrite');
      tx.objectStore(STORES[t]).put({ ...doc, type: t });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    const list = lsAll().filter((d) => d.id !== doc.id);
    list.push({ ...doc, type: t });
    lsWrite(list);
    return true;
  }
}

export async function removeDoc(id: string, typeHint?: 'photo' | 'report') {
  const names = typeHint ? [storeOf(typeHint)] : Object.values(STORES);
  try {
    const db = await openDB();
    await Promise.all(names.map((name) => new Promise<void>((resolve) => {
      if (!db.objectStoreNames.contains(name)) return resolve();
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    })));
  } catch (e) {}
  lsWrite(lsAll().filter((d) => d.id !== id));
}

export async function clearDocs(type?: 'photo' | 'report') {
  const names = type ? [storeOf(type)] : Object.values(STORES);
  try {
    const db = await openDB();
    await Promise.all(names.map((name) => new Promise<void>((resolve) => {
      if (!db.objectStoreNames.contains(name)) return resolve();
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    })));
  } catch (e) {}
  lsWrite(type ? lsAll().filter((d) => d.type !== type) : []);
}

/* ── 기본값(회사명·작성자) — 최초 1회만 입력하면 계속 기억 ── */
export type Profile = { company: string; author: string; authorTitle: string };
export const DEF_PROFILE: Profile = { company: '', author: '', authorTitle: '' };

export function loadProfile(): Profile {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}');
    return { ...DEF_PROFILE, ...(saved && typeof saved === 'object' ? saved : {}) };
  } catch { return { ...DEF_PROFILE }; }
}
export function saveProfile(p: Profile) {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) {}
}

/* ── 이미지: 긴 변 기준 축소 + JPEG 압축 (A4 300dpi 인쇄에 충분) ── */
export function readImage(file: File, maxSide = 1500, quality = 0.86): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read-fail'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode-fail'));
      img.onload = () => {
        const r = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.round(img.width * r), h = Math.round(img.height * r);
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
        }
        resolve(cv.toDataURL('image/jpeg', quality));
      };
      img.src = String(fr.result);
    };
    fr.readAsDataURL(file);
  });
}

/* ── 파일명 자동 생성: 현장명_동호기_자재명_날짜 ── */
export function fmtDateKR(d?: string) {
  const s = String(d || '').replace(/[^0-9]/g, '');
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return d || '';
}

export function safeName(s?: string) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function donghoToken(doc: Doc) {
  const d = safeName(doc.dong).replace(/[^0-9가-힣]/g, '');
  const h = safeName(doc.ho).replace(/[^0-9가-힣]/g, '');
  if (d && h) return `${d}동${h}호기`;
  if (d) return d + '동';
  if (h) return h + '호기';
  return '';
}

export function autoFileName(doc: Doc | null | undefined, ext = 'pdf') {
  if (!doc) return '문서.' + ext;
  const parts = [safeName(doc.site) || '현장'];
  const dh = donghoToken(doc);
  if (dh) parts.push(dh);
  if (doc.type === 'report') {
    parts.push('고장처리보고서');
  } else {
    parts.push(safeName(doc.part) || '자재교체');
    parts.push('사진철');
  }
  if (doc.date) parts.push(fmtDateKR(doc.date));
  return parts.filter(Boolean).join('_') + '.' + ext;
}

export function docTitle(doc: Doc | null | undefined) {
  if (!doc) return '';
  if (doc.type === 'report') return `${doc.site || '현장'} ${doc.dong ? doc.dong + '동 ' : ''}${doc.ho ? doc.ho + '호기 ' : ''}고장처리 보고서`;
  return `${doc.site || '현장'} ${doc.dong ? doc.dong + '동 ' : ''}${doc.ho ? doc.ho + '호기 ' : ''}${doc.part || '자재교체'}`;
}

/* [lf-docs-batch-split] 화면에 보이는 이름은 줄이지 않고 정식 명칭으로 쓴다 */
export const DOC_TYPES = {
  photo: {
    key: 'photo', label: '자재교체 사진철', short: '자재교체 사진철', badge: '자재교체 사진철', en: 'PHOTO REPORT',
    desc: '앞장 표지 + 뒷장 사진 4칸. 사진철만 따로 모아 저장합니다.',
    saveLabel: '자재교체 사진철 저장함',
  },
  report: {
    key: 'report', label: '고장처리 보고서', short: '고장처리 보고서', badge: '고장처리 보고서', en: 'FAULT REPORT',
    desc: '증상·원인·조치를 A4 한 장에. 보고서만 따로 모아 저장합니다.',
    saveLabel: '고장처리 보고서 저장함',
  },
};

export const uid = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function emptyDoc(type: 'photo' | 'report', profile?: Partial<Profile>): Doc {
  const t: 'photo' | 'report' = type === 'report' ? 'report' : 'photo';
  const base: Doc = {
    id: uid(),
    type: t,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    company: profile?.company || DEF_PROFILE.company,
    author: profile?.author || '',
    authorTitle: profile?.authorTitle || '',
    site: '', dong: '', ho: '', part: '', date: todayStr(), reason: '',
    receivedAt: '', doneAt: '', symptom: '', cause: '', action: '', parts: '', checker: '',
    photos: [],
    docNo: '',
  };
  if (t === 'photo') {
    base.photos = DEF_LABELS.map((l) => ({ label: l, src: '', fit: 'cover', pos: '50% 50%' }));
  } else {
    base.photos = [
      { label: '고장 부위', src: '', fit: 'cover', pos: '50% 50%' },
      { label: '조치 후', src: '', fit: 'cover', pos: '50% 50%' },
    ];
  }
  base.docNo = docNoOf(base);
  return base;
}

export function docNoOf(d: Doc) {
  const ds = String(d.date || '').replace(/-/g, '') || '00000000';
  const dong = String(d.dong || '').replace(/[^0-9]/g, '');
  const ho = String(d.ho || '').replace(/[^0-9]/g, '');
  const key = dong || ho;
  return key ? `${ds}-${key}` : ds;
}
