// lib/tbm.ts
// ─────────────────────────────────────────────────────────────
// 안전교육 · TBM 일지 + 서명 애드온 — 공용 순수 헬퍼 (DB·네트워크 없음)
//   · 기본 OFF 애드온(companies.feature_flags.addons.tbm) — 이 파일은 아무 것도 자동 실행하지 않는다
//   · 안전 체크리스트 5항목(ppe/loto/fall/zone/share) · 현장 사진 1~2장 · 참석자 손글씨 서명
//   · 작업 내용 한 줄 48자 · 작업팀명 자유 입력 30자(선택 — 비워도 저장) · 참석자 이름 10자
//   · 상태 3종: done(서명완료) / unsig(미서명) / nophoto(사진누락) — 서명·사진에서 계산된다
//   · 날짜 유틸은 출퇴근 애드온의 공용 헬퍼(lib/attendance.ts)를 그대로 재사용한다
// ─────────────────────────────────────────────────────────────
import { kstDateStr, pad2, ymAdd, ymLabel, ymOf } from './attendance';

export { kstDateStr, pad2, ymAdd, ymLabel, ymOf };

/** 94단계 — 작업팀명 ‘빠른 선택’ 칩 목록: 그 회사의 실제 팀 이름만(빈 이름·중복 제거).
 *  예전에는 회사와 무관한 팀 이름 하나가 늘 첫 칩으로 고정돼 있었다 → 타 회사에도 그 팀이 생겨 보였다. 팀이 없으면 빈 배열. */
export function tbmQuickTeams(teamNames: string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const t of teamNames || []) {
    const name = String(t == null ? '' : t).trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export const TBM_CONTENT_MAX = 48;
/** 작업팀명 자유 입력 최대 글자 수 (DB tbm_logs_team_len ≤ 40 안쪽 · 선택 입력이라 빈 문자열 '' 허용) */
export const TBM_TEAM_MAX = 30;
export const TBM_PHOTO_MAX = 2;
export const TBM_NAME_MAX = 10;
export const TBM_ATTENDEE_MAX = 20;
export const TBM_BUCKET = 'tbm-assets';
export const TBM_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const TBM_SIGNED_URL_TTL = 600;

export type TbmCheckKey = 'ppe' | 'loto' | 'fall' | 'zone' | 'share';

export interface TbmCheckItem {
  id: TbmCheckKey;
  label: string;
  note: string;
}

/** 안전 체크리스트 5항목 (순서 고정) */
export const TBM_CHECK_ITEMS: TbmCheckItem[] = [
  { id: 'ppe', label: '개인보호구 착용', note: '안전모 · 안전화 · 장갑 확인' },
  { id: 'loto', label: '전원 차단 / LOTO', note: '차단기 잠금 · 표지판 부착' },
  { id: 'fall', label: '추락 방지', note: '안전대 착용 · 고소 작업 걸이' },
  { id: 'zone', label: '작업 구역 통제', note: '라바콘 · 안내 표지 · 출입 제한' },
  { id: 'share', label: '작업 전 위험요소 공유', note: '오늘 작업 · 위험 · 대책 함께 확인' },
];

export const TBM_CHECK_KEYS: TbmCheckKey[] = TBM_CHECK_ITEMS.map((c) => c.id);

export type TbmChecks = Record<TbmCheckKey, boolean>;

export function emptyChecks(): TbmChecks {
  return { ppe: false, loto: false, fall: false, zone: false, share: false };
}

/** DB checks(JSON) → 체크맵 (없는 키는 false) */
export function checksOf(raw: unknown): TbmChecks {
  let obj: any = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { obj = null; }
  }
  const out = emptyChecks();
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const k of TBM_CHECK_KEYS) out[k] = (obj as any)[k] === true;
  return out;
}

export function checkedCount(checks: TbmChecks): number {
  return TBM_CHECK_KEYS.filter((k) => checks[k]).length;
}

export function allChecked(checks: TbmChecks): boolean {
  return checkedCount(checks) === TBM_CHECK_ITEMS.length;
}

export type TbmStatus = 'done' | 'unsig' | 'nophoto';

export interface TbmStatusDef {
  key: TbmStatus;
  label: string;
  cls: string;
  icon: 'check' | 'pen' | 'camera';
}

export const TBM_STATUS: Record<TbmStatus, TbmStatusDef> = {
  done: { key: 'done', label: '서명완료', cls: 'b-done', icon: 'check' },
  unsig: { key: 'unsig', label: '미서명', cls: 'b-unsig', icon: 'pen' },
  nophoto: { key: 'nophoto', label: '사진누락', cls: 'b-nophoto', icon: 'camera' },
};

export function statusOf(key: string | null | undefined): TbmStatusDef {
  return TBM_STATUS[(key || 'done') as TbmStatus] || TBM_STATUS.done;
}

export interface TbmLog {
  id: string;
  company_id: string;
  writer_id: string;
  writer_name: string | null;
  team: string | null;
  site_id: string | null;
  site_name: string | null;
  work_date: string;
  content: string;
  checks: unknown;
  photo_paths: string[] | null;
  status: TbmStatus;
  created_at: string | null;
  updated_at: string | null;
}

export interface TbmSignature {
  id: string;
  log_id: string;
  company_id: string;
  attendee_name: string;
  attendee_role: string | null;
  sort_order: number | null;
  signed: boolean;
  signature_path: string | null;
  signed_at: string | null;
  created_at: string | null;
}

export function photoPathsOf(log: Pick<TbmLog, 'photo_paths'> | null | undefined): string[] {
  const p: any = log?.photo_paths;
  if (Array.isArray(p)) return p.filter((x) => typeof x === 'string' && x.trim()).slice(0, TBM_PHOTO_MAX);
  return [];
}

export function sortSignatures(sigs: TbmSignature[]): TbmSignature[] {
  return [...sigs].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || String(a.attendee_name || '').localeCompare(String(b.attendee_name || ''), 'ko'));
}

export function signedCountOf(sigs: TbmSignature[]): number {
  return sigs.filter((s) => s.signed === true && !!s.signature_path).length;
}

/**
 * 화면에 보여 줄 상태 — 저장된 값 대신 서명·사진에서 다시 계산한다(DB 트리거와 같은 규칙).
 *   · 서명 행이 없거나 미서명 참석자가 있으면  → unsig
 *   · 전원 서명했지만 현장 사진이 0장이면        → nophoto
 *   · 모두 충족하면                              → done
 * sigs 가 아직 없으면(불러오기 전/실패) 저장된 status 를 그대로 쓴다.
 */
export function deriveStatus(log: Pick<TbmLog, 'status' | 'photo_paths'>, sigs: TbmSignature[] | undefined | null): TbmStatus {
  if (!sigs) return (log.status || 'done') as TbmStatus;
  if (sigs.length === 0 || signedCountOf(sigs) < sigs.length) return 'unsig';
  if (photoPathsOf(log as Pick<TbmLog, 'photo_paths'>).length === 0) return 'nophoto';
  return 'done';
}

// ─── 날짜 ───

const WD = ['일', '월', '화', '수', '목', '금', '토'] as const;

/** '2026-12-31' → '12.31 (목)' */
export function dateShort(s: string | null | undefined): string {
  const v = String(s || '');
  const p = v.split('-');
  if (p.length < 3) return v;
  const dow = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))).getUTCDay();
  return `${pad2(Number(p[1]))}.${pad2(Number(p[2]))} (${WD[dow]})`;
}

/** '2026-12-31' → '12월 31일 (목)' */
export function dateLabel(s: string | null | undefined): string {
  const v = String(s || '');
  const p = v.split('-');
  if (p.length < 3) return v;
  const dow = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))).getUTCDay();
  return `${Number(p[1])}월 ${Number(p[2])}일 (${WD[dow]})`;
}

/** '2027-01-01' → '2027.01.01 (금)' */
export function dateFull(ds: string): string {
  const p = ds.split('-').map(Number);
  const dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return `${ds.replace(/-/g, '.')} (${WD[dow]})`;
}

/** timestamptz → KST 'HH:mm' */
export function kstHHmm(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const k = new Date(t.getTime() + 9 * 60 * 60 * 1000);
  return `${pad2(k.getUTCHours())}:${pad2(k.getUTCMinutes())}`;
}

/** timestamptz → KST 'YYYY-MM-DD HH:mm' */
export function kstDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const k = new Date(t.getTime() + 9 * 60 * 60 * 1000);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())} ${pad2(k.getUTCHours())}:${pad2(k.getUTCMinutes())}`;
}

/** 그 달의 평일(월~금) 날짜 목록 'YYYY-MM-DD' */
export function workdaysInMonth(ym: string): string[] {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= last; d++) {
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow >= 1 && dow <= 5) out.push(`${ym}-${pad2(d)}`);
  }
  return out;
}

/**
 * 기준일 — '미작성 팀' 을 판정하는 날.
 *   · 이번 달이면: 오늘(주말이면 그 전 금요일)까지 중 마지막 평일
 *   · 지난달 이전이면: 그 달 마지막 평일
 */
export function tbmBaseDate(ym: string, today?: string): string {
  const t = today || kstDateStr(new Date());
  const days = workdaysInMonth(ym);
  if (days.length === 0) return `${ym}-01`;
  if (ym === t.slice(0, 7)) {
    const past = days.filter((d) => d <= t);
    return past.length ? past[past.length - 1] : days[0];
  }
  if (ym > t.slice(0, 7)) return days[0];
  return days[days.length - 1];
}

/** 그 달 기준일까지의 경과 평일 목록 */
export function elapsedWorkdays(ym: string, today?: string): string[] {
  const t = today || kstDateStr(new Date());
  const days = workdaysInMonth(ym);
  if (ym === t.slice(0, 7)) return days.filter((d) => d <= t);
  if (ym > t.slice(0, 7)) return [];
  return days;
}

// ─── 검증 ───

/** 현장 사진 파일 검사 — 문제가 있으면 문구, 없으면 null */
export function validatePhotoFile(file: { type?: string; size?: number; name?: string } | null | undefined): string | null {
  if (!file) return '현장 사진 파일을 골라 주세요.';
  const type = String(file.type || '');
  const name = String(file.name || '');
  const looksImage = type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  if (!looksImage) return '현장 사진은 이미지 파일(jpg·png·webp·heic)만 첨부할 수 있어요.';
  if (Number(file.size || 0) > TBM_ASSET_MAX_BYTES) return '현장 사진은 10MB 이하만 첨부할 수 있어요.';
  return null;
}

/** 파일 이름 → 확장자(소문자, 허용 목록 밖이면 jpg) */
export function photoExt(file: { name?: string; type?: string } | null | undefined): string {
  const name = String(file?.name || '');
  const m = name.match(/\.([a-zA-Z0-9]+)$/);
  let ext = m ? m[1].toLowerCase() : '';
  if (ext === 'jpeg') ext = 'jpg';
  if (!/^(jpg|png|webp|heic|heif)$/.test(ext)) {
    const t = String(file?.type || '').toLowerCase();
    if (t === 'image/png') ext = 'png';
    else if (t === 'image/webp') ext = 'webp';
    else if (t === 'image/heic') ext = 'heic';
    else if (t === 'image/heif') ext = 'heif';
    else ext = 'jpg';
  }
  return ext;
}

function uuidLike(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Storage 경로 — {company_id}/{user_id}/{uuid}.{ext} (버킷 RLS 폴더 규칙과 동일) */
export function tbmAssetPath(companyId: string, userId: string, ext: string, prefix = ''): string {
  return `${companyId}/${userId}/${prefix}${uuidLike()}.${ext}`;
}

/** DB 오류 → 사용자 문구 */
export function tbmDbError(error: any): string {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === '42501' || /row-level security/i.test(msg)) {
    return '이 회사는 TBM 일지 애드온이 꺼져 있거나 권한이 없어 저장할 수 없어요. 관리자에게 문의해 주세요.';
  }
  if (code === '23514' || /violates check constraint/i.test(msg)) {
    return '입력 값이 올바르지 않아요. 체크리스트 5항목·사진·서명을 다시 확인해 주세요.';
  }
  return '저장하지 못했어요: ' + (msg || '알 수 없는 오류');
}

// ─── 인쇄(점검용 PDF) ───

function escHtml(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

const PRINT_CSS = `
  @page { size: A4; margin: 12mm 11mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: 'Pretendard','Noto Sans KR','Noto Sans CJK KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif; color: #0F172A; font-size: 11px; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .ph { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; border-bottom: 2px solid #2B4257; padding-bottom: 7px; margin-bottom: 10px; }
  .ph h1 { font-size: 18px; font-weight: 800; letter-spacing: -.02em; margin: 0; }
  .ph .meta { text-align: right; font-size: 10px; color: #334155; font-weight: 600; line-height: 1.5; }
  .ph .meta b { color: #0F172A; }
  .sum { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
  .sum span { border: 1px solid #CBD5E1; border-radius: 6px; padding: 4px 8px; font-size: 10px; font-weight: 700; background: #F8FAFC; }
  .sum b { font-weight: 800; }
  table.list { width: 100%; border-collapse: collapse; }
  table.list th { background: #EEF2F6; border: 1px solid #CBD5E1; padding: 5px 6px; font-size: 9.5px; font-weight: 800; text-align: left; }
  table.list td { border: 1px solid #CBD5E1; padding: 5px 6px; font-size: 9.8px; vertical-align: top; }
  table.list td.c, table.list th.c { text-align: center; white-space: nowrap; }
  .st { font-weight: 800; }
  .st-done { color: #166534; } .st-unsig { color: #991B1B; } .st-nophoto { color: #92400E; }
  .meta4 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 5px; margin-bottom: 10px; }
  .meta4 div { border: 1px solid #CBD5E1; border-radius: 6px; padding: 5px 8px; }
  .meta4 span { display: block; font-size: 8.5px; color: #526075; font-weight: 800; }
  .meta4 b { font-size: 11px; font-weight: 800; }
  .warn { border: 1.5px solid #FCA5A5; background: #FEE2E2; color: #991B1B; border-radius: 6px; padding: 6px 8px; font-size: 10px; font-weight: 800; margin-bottom: 10px; }
  h2 { font-size: 12px; font-weight: 800; margin: 12px 0 5px; padding-left: 6px; border-left: 3px solid #2B4257; }
  .chk { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px; }
  .chk div { border: 1px solid #86EFAC; background: #DCFCE7; color: #166534; border-radius: 5px; padding: 4px 7px; font-size: 10px; font-weight: 800; }
  .chk div.no { border-color: #FCA5A5; background: #FEE2E2; color: #991B1B; }
  .photos { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
  .photos figure { margin: 0; border: 1px solid #CBD5E1; border-radius: 6px; overflow: hidden; }
  .photos img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
  .photos figcaption { padding: 3px 6px; font-size: 8.5px; color: #526075; font-weight: 700; }
  .sigs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
  .sig { border: 1px solid #CBD5E1; border-radius: 6px; padding: 4px 7px 5px; break-inside: avoid; }
  .sig.miss { border-color: #FCA5A5; background: #FEE2E2; }
  .sig .h { display: flex; justify-content: space-between; font-size: 9.5px; font-weight: 800; }
  .sig .h i { font-style: normal; color: #526075; font-weight: 700; }
  .sig img { display: block; width: 100%; height: 52px; object-fit: contain; margin-top: 2px; }
  .sig .none { display: flex; align-items: center; justify-content: center; height: 52px; color: #991B1B; font-weight: 800; font-size: 10px; border: 1px dashed #FCA5A5; border-radius: 5px; margin-top: 2px; }
  .foot { margin-top: 12px; padding-top: 6px; border-top: 1px solid #CBD5E1; font-size: 8.5px; color: #526075; display: flex; justify-content: space-between; }
  .empty { padding: 26px; border: 1px dashed #CBD5E1; border-radius: 8px; text-align: center; color: #526075; font-weight: 700; }
`;

export interface TbmPrintRow {
  date: string;
  team: string;
  site: string;
  content: string;
  writer: string;
  total: number;
  signed: number;
  photos: number;
  status: TbmStatus;
}

/** 점검용 목록 보고서 HTML (A4 세로 · 현재 월/필터 기준) */
export function buildTbmPrintListHtml(o: {
  companyName: string;
  ym: string;
  team: string;
  statusLabel: string;
  rows: TbmPrintRow[];
  summary: string;
  printedAt: string;
}): string {
  const rows = o.rows.map((r) => {
    const st = statusOf(r.status);
    return `<tr>
      <td class="c">${escHtml(r.date)}</td>
      <td class="c">${escHtml(r.team)}</td>
      <td><b>${escHtml(r.content)}</b><br>${escHtml(r.site)}</td>
      <td class="c">${escHtml(r.writer)}</td>
      <td class="c">${r.total}명</td>
      <td class="c">${r.signed}/${r.total}</td>
      <td class="c">${r.photos}장</td>
      <td class="c st st-${st.key}">${escHtml(st.label)}</td>
    </tr>`;
  }).join('');
  const body = o.rows.length
    ? `<table class="list">
        <thead><tr><th class="c">일자</th><th class="c">팀</th><th>현장 · 작업 내용</th><th class="c">작성자</th><th class="c">인원</th><th class="c">서명</th><th class="c">사진</th><th class="c">상태</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`
    : `<div class="empty">조건에 맞는 TBM 일지가 없습니다.</div>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>TBM 일지 점검 보고서 ${escHtml(o.ym)}</title><style>${PRINT_CSS}</style></head><body>
    <div class="ph">
      <div><h1>TBM 일지 점검 보고서</h1><div style="font-size:10.5px;font-weight:700;color:#334155;margin-top:2px">${escHtml(o.companyName)} · ${escHtml(ymLabel(o.ym))}</div></div>
      <div class="meta">조회 조건 <b>${escHtml(o.team)} · ${escHtml(o.statusLabel)}</b><br>인쇄일 ${escHtml(o.printedAt)}</div>
    </div>
    <div class="sum">${o.summary}</div>
    ${body}
    <div class="foot"><span>LiftField 안전교육 · TBM 일지 + 서명 (애드온)</span><span>공단·노동부 점검 대응용 · ${o.rows.length}건</span></div>
  </body></html>`;
}

export interface TbmPrintDetailInput {
  companyName: string;
  log: TbmLog;
  sigs: TbmSignature[];
  status: TbmStatus;
  photoUrls: string[];
  sigUrls: Record<string, string>;
  printedAt: string;
}

/** 점검용 상세 1건 HTML (체크리스트 · 현장 사진 · 서명 원본) */
export function buildTbmPrintDetailHtml(o: TbmPrintDetailInput): string {
  const { log, sigs, status } = o;
  const st = statusOf(status);
  const checks = checksOf(log.checks);
  const photos = photoPathsOf(log);
  const signed = signedCountOf(sigs);
  const missing = sigs.filter((s) => !(s.signed && s.signature_path)).map((s) => s.attendee_name);
  const warn = status === 'unsig'
    ? `<div class="warn">미서명 ${sigs.length - signed}명 — ${escHtml(missing.join(', '))} 서명이 빠져 있습니다. 공단·노동부 점검 시 지적 대상이 됩니다.</div>`
    : status === 'nophoto'
      ? `<div class="warn">현장 사진 누락 — 사진 없이 서명만 있는 일지는 점검 대비가 약합니다.</div>`
      : '';
  const chk = TBM_CHECK_ITEMS.map((c) => `<div class="${checks[c.id] ? '' : 'no'}">${checks[c.id] ? '✓' : '✕'} ${escHtml(c.label)}</div>`).join('');
  const photoHtml = photos.length
    ? `<div class="photos">${photos.map((p, i) => o.photoUrls[i] ? `<figure><img src="${escHtml(o.photoUrls[i])}" alt="현장 사진 ${i + 1}"><figcaption>현장 사진 ${i + 1}</figcaption></figure>` : '').join('')}</div>`
    : `<div class="warn">현장 사진 없음 — 사진 누락</div>`;
  const sigHtml = sigs.length
    ? `<div class="sigs">${sigs.map((s) => {
        const okay = s.signed && s.signature_path && o.sigUrls[s.id];
        return `<div class="sig${s.signed ? '' : ' miss'}">
          <div class="h"><span>${escHtml(s.attendee_name)} <i>${escHtml(s.attendee_role || '')}</i></span><span>${s.signed ? '서명 완료' : '미서명'}</span></div>
          ${okay ? `<img src="${escHtml(o.sigUrls[s.id])}" alt="${escHtml(s.attendee_name)} 서명">` : `<div class="none">서명 없음</div>`}
        </div>`;
      }).join('')}</div>`
    : `<div class="warn">참석자 서명 없음</div>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>TBM 일지 ${escHtml(log.work_date)} ${escHtml(log.team || '')}</title><style>${PRINT_CSS}</style></head><body>
    <div class="ph">
      <div><h1>TBM 일지 (안전교육)</h1><div style="font-size:10.5px;font-weight:700;color:#334155;margin-top:2px">${escHtml(o.companyName)} · ${escHtml(log.content)}</div></div>
      <div class="meta">상태 <b class="st st-${st.key}">${escHtml(st.label)}</b><br>인쇄일 ${escHtml(o.printedAt)}</div>
    </div>
    <div class="meta4">
      <div><span>작업일 · 팀</span><b>${escHtml(log.work_date)} (${escHtml(dateLabel(log.work_date))}) · ${escHtml(log.team || '팀 미지정')}</b></div>
      <div><span>현장</span><b>${escHtml(log.site_name || '현장 미지정')}</b></div>
      <div><span>작성자</span><b>${escHtml(log.writer_name || '이름 없음')}</b></div>
      <div><span>참석 · 서명</span><b>${sigs.length}명 · ${signed}/${sigs.length} 서명</b></div>
    </div>
    ${warn}
    <h2>작업 내용</h2>
    <div style="font-size:12px;font-weight:800;margin-bottom:2px">${escHtml(log.content)}</div>
    <h2>안전 체크리스트 ${TBM_CHECK_ITEMS.length}항목</h2>
    <div class="chk">${chk}</div>
    <h2>현장 사진 ${photos.length}장</h2>
    ${photoHtml}
    <h2>참석자 서명 ${signed} / ${sigs.length} (손글씨 원본)</h2>
    ${sigHtml}
    <div class="foot"><span>LiftField 안전교육 · TBM 일지 + 서명 (애드온)</span><span>공단·노동부 점검 대응용 · 1건</span></div>
  </body></html>`;
}

/**
 * 전용 iframe 에 인쇄용 문서만 담아 인쇄 대화상자를 연다(브라우저 'PDF로 저장' → 점검용 PDF).
 * 앱 화면·스크립트·CSS 와 완전히 분리되어 결과물이 깨지지 않는다.
 */
export function printTbmHtml(html: string, title: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.tabIndex = -1;
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      const win = iframe.contentWindow;
      if (!doc || !win) { iframe.remove(); resolve(false); return; }
      doc.open();
      doc.write(html);
      doc.close();
      let done = false;
      const cleanup = () => {
        try { iframe.remove(); } catch { /* noop */ }
        try { window.focus(); } catch { /* noop */ }
      };
      const fire = () => {
        if (done) return;
        done = true;
        try {
          win.focus();
          try { win.addEventListener('afterprint', cleanup); } catch { /* noop */ }
          win.print();
        } catch { /* noop */ }
        // 인쇄 대화상자를 닫은 뒤 포커스를 앱 창으로 돌려놓는다 (키보드·ESC 가 앱으로 오게)
        try { window.focus(); } catch { /* noop */ }
        window.setTimeout(cleanup, 60000);
        resolve(true);
      };
      const imgs = Array.from(doc.images || []);
      let pending = imgs.filter((im) => !im.complete).length;
      if (pending === 0) {
        window.setTimeout(fire, 120);
      } else {
        let waited = 0;
        const timer = window.setInterval(() => {
          waited += 100;
          const left = imgs.filter((im) => !im.complete).length;
          if (left === 0 || waited >= 2500) { window.clearInterval(timer); fire(); }
        }, 100);
      }
      void title;
      window.setTimeout(() => { if (!done) fire(); }, 4000);
    } catch {
      resolve(false);
    }
  });
}
