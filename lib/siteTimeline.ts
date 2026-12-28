// lib/siteTimeline.ts
// ─────────────────────────────────────────────────────────────
// 현장 통합 이력 타임라인 — /team-sites 현장 상세 모달 「이력」 탭 공용 조회·정규화 헬퍼
//
// 기존 6개 테이블만 site_id + company_id 로 읽는다 (새 테이블·새 컬럼·SQL 없음).
//   1. fault_reports          (고장)
//   2. site_inspection_units  (월별 점검 완료)
//   3. safety_inspections     (법정 검사 · 지적사항)
//   4. material_requests      (자재 신청/처리)
//   5. quotes                 (견적서 — site_id 기준)
//   6. schedule_events        (일정 — 점검 블루 / 검사 퍼플)
//
// 6개 조회는 Promise.allSettled 로 병렬 실행 → 1개 테이블이 실패(400 등)해도 나머지 5개는 정상 표시.
// ─────────────────────────────────────────────────────────────

type Db = { from: (table: string) => any };

export type TimelineKind = 'fault' | 'inspection' | 'exam' | 'material' | 'quote' | 'schedule';

export type TimelineTone =
  | 'ok' | 'warn' | 'danger' | 'info' | 'navy'
  | 'blue' | 'purple' | 'amber' | 'gray';

export interface TimelineItem {
  id: string;
  kind: TimelineKind;
  date: string;          // ISO 8601 (최신순 정렬용)
  title: string;
  subtitle: string;
  badge: string;
  badgeTone: TimelineTone;
  hogi?: string;         // 표시용 호기 (예: 101동 1호기)
  hogiKey?: string;      // 호기 필터 키 (elevators.id 또는 raw:...)
  hasTime?: boolean;     // true면 날짜 옆에 HH:mm 표시
  href?: string;         // 해당 화면으로 이동하는 가벼운 링크 (옵션)
}

export interface TimelineElevator {
  id: string;
  dong?: string;
  hogiNo?: string;
  installationPlace?: string;
}

export interface TimelineFailure {
  kind: TimelineKind;
  label: string;
  message?: string;
}

export interface SiteTimelineResult {
  items: TimelineItem[];
  failed: TimelineFailure[];
}

export const TIMELINE_KINDS: TimelineKind[] = ['fault', 'inspection', 'exam', 'material', 'quote', 'schedule'];

export const TIMELINE_KIND_LABEL: Record<TimelineKind, string> = {
  fault: '고장',
  inspection: '점검',
  exam: '검사',
  material: '자재',
  quote: '견적',
  schedule: '일정',
};

// 일정(schedule_events.kind) 4종 — /inspection/schedule MonthGrid 의 KIND 색과 동일
//   점검 = 블루(#1F5C99) / 검사 = 퍼플(#7C3AED) / 공사 = 앰버(#D97706) / 기타 = 그레이(#64748B)
export const SCHEDULE_KIND_META: Record<string, { label: string; tone: TimelineTone }> = {
  inspection: { label: '점검', tone: 'blue' },
  exam: { label: '검사', tone: 'purple' },
  work: { label: '공사', tone: 'amber' },
  etc: { label: '기타', tone: 'gray' },
};

export const TIMELINE_PAGE_SIZE = 25;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// ── 문자열 유틸 ──────────────────────────────────────────────
function clip(v: any, max = 120): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function withHogiSuffix(v: any): string {
  const s = clip(v, 40);
  if (!s) return '';
  return s.includes('호기') ? s : `${s}호기`;
}

function pickId(v: any, fallback: string): string {
  return v !== undefined && v !== null && String(v).trim() !== '' ? String(v) : fallback;
}

/** 'YYYYMMDD' / 'YYYY-MM-DD' / Date 문자열 → 'YYYY-MM-DD' (KST 기준). 실패 시 '' */
function toYmd(v: any): string {
  if (!v) return '';
  const s = String(v).trim();
  let y = 0, m = 0, d = 0;
  let mt = s.match(/^(\d{4})[-./]?(\d{2})[-./]?(\d{2})/);
  if (!mt) {
    const dt = new Date(s);
    if (isNaN(dt.getTime())) return '';
    const k = new Date(dt.getTime() + KST_OFFSET_MS);
    y = k.getUTCFullYear(); m = k.getUTCMonth() + 1; d = k.getUTCDate();
  } else {
    y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]);
  }
  if (!y || !m || !d || m > 12 || d > 31) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 날짜만 있는 값 → KST 자정 ISO ('YYYY-MM-DDT00:00:00+09:00') */
function dateOnlyIso(v: any): string {
  const ymd = toYmd(v);
  return ymd ? `${ymd}T00:00:00+09:00` : '';
}

/** 날짜+시간 값(타임스탬프) → ISO(UTC). 날짜만 있으면 KST 자정 ISO. 실패 시 '' */
function toIso(v: any): { iso: string; hasTime: boolean } {
  if (!v) return { iso: '', hasTime: false };
  const s = String(v).trim();
  if (!s) return { iso: '', hasTime: false };
  if (/^\d{4}[-./]\d{2}[-./]\d{2}$/.test(s) || /^\d{8}$/.test(s)) {
    return { iso: dateOnlyIso(s), hasTime: false };
  }
  const dt = new Date(s);
  if (isNaN(dt.getTime())) return { iso: '', hasTime: false };
  return { iso: dt.toISOString(), hasTime: true };
}

function fmtAmount(n: any): string {
  const num = Number(n);
  if (!Number.isFinite(num) || num === 0) return '';
  return Math.round(num).toLocaleString('ko-KR');
}

/** 표시용 날짜 'YYYY.MM.DD' (KST) */
export function formatTimelineYmd(iso: string): string {
  const t = Date.parse(iso);
  if (isNaN(t)) return '';
  const k = new Date(t + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}.${String(k.getUTCMonth() + 1).padStart(2, '0')}.${String(k.getUTCDate()).padStart(2, '0')}`;
}

/** 표시용 시각 'HH:mm' (KST) */
export function formatTimelineHm(iso: string): string {
  const t = Date.parse(iso);
  if (isNaN(t)) return '';
  const k = new Date(t + KST_OFFSET_MS);
  return `${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
}

// ── 호기 정규화 ──────────────────────────────────────────────
function normHogi(v: any): string {
  return String(v ?? '').toLowerCase().replace(/\s+/g, '').replace(/호기/g, '').replace(/[()]/g, '');
}

type ResolvedHogi = { hogi?: string; hogiKey?: string };
type HogiResolver = (elevatorId?: any, rawHogi?: any) => ResolvedHogi;

function buildHogiResolver(elevators: TimelineElevator[]): HogiResolver {
  const list = (elevators || []).filter(e => e && e.id).map(e => {
    const hogiNo = String(e.hogiNo || '').trim();
    const dong = String(e.dong || '').trim();
    const place = String(e.installationPlace || '').trim();
    const hogiTxt = hogiNo ? (hogiNo.includes('호기') ? hogiNo : `${hogiNo}호기`) : '';
    const label = place || [dong, hogiTxt].filter(Boolean).join(' ') || hogiNo || e.id;
    const keys = new Set<string>();
    if (hogiNo) { keys.add(normHogi(hogiNo)); keys.add(normHogi(hogiTxt)); }
    if (place) keys.add(normHogi(place));
    if (dong && hogiTxt) keys.add(normHogi(`${dong} ${hogiTxt}`));
    return { id: String(e.id), dong, label, keys };
  });

  return (elevatorId?: any, rawHogi?: any): ResolvedHogi => {
    const eid = elevatorId ? String(elevatorId).trim() : '';
    if (eid) {
      // schedule_events.elevator_id 는 여러 호기를 콤마로 담을 수 있다 → 단일 id 일 때만 매칭
      if (!eid.includes(',')) {
        const hit = list.find(x => x.id === eid);
        if (hit) return { hogi: hit.label, hogiKey: hit.id };
      }
    }
    const raw = clip(rawHogi, 60);
    if (!raw) return {};
    const n = normHogi(raw);
    if (!n) return {};
    const exact = list.filter(x => x.keys.has(n));
    if (exact.length === 1) return { hogi: exact[0].label, hogiKey: exact[0].id };
    if (exact.length > 1) {
      const withDong = exact.filter(x => x.dong && n.includes(normHogi(x.dong)));
      if (withDong.length === 1) return { hogi: withDong[0].label, hogiKey: withDong[0].id };
    } else {
      const part = list.filter(x => {
        const k = normHogi(x.label);
        return k && (n.includes(k) || k.includes(n));
      });
      if (part.length === 1) return { hogi: part[0].label, hogiKey: part[0].id };
    }
    // 현장 호기 목록과 매칭되지 않으면 원문 기준 칩으로
    const label = withHogiSuffix(raw);
    return { hogi: label, hogiKey: `raw:${normHogi(label)}` };
  };
}

// ── 배지 톤 ──────────────────────────────────────────────────
function faultTone(status: string): TimelineTone {
  if (status === '완료') return 'ok';
  if (status === '처리중' || status === '접수') return 'info';
  return 'warn';
}

function examTone(result: string): TimelineTone {
  if (result === '합격') return 'ok';
  if (result.includes('불합격')) return 'danger';
  if (result.includes('조건') || result.includes('시정') || result.includes('보완')) return 'warn';
  return 'info';
}

function materialTone(status: string): TimelineTone {
  if (status === '교체완료') return 'ok';
  if (status === '접수' || status === '수령') return 'info';
  if (status === '반려') return 'danger';
  return 'warn';
}

function quoteTone(status: string): TimelineTone {
  if (status === '승인') return 'ok';
  if (status === '반려') return 'danger';
  return 'warn';
}

// ── 각 테이블 행 → TimelineItem ──────────────────────────────

function normalizeFault(r: any, resolveHogi: HogiResolver): TimelineItem | null {
  const { iso, hasTime } = toIso(r.created_at || r.received_at || r.arrived_at);
  if (!iso) return null;
  const status = clip(r.status || '접수대기', 20);
  const h = resolveHogi(undefined, r.hogi_no || r.elevator_no);
  const sub: string[] = [];
  if (h.hogi) sub.push(h.hogi);
  if (r.team) sub.push(clip(r.team, 30));
  if (status === '완료' && r.fault_action) sub.push(clip(r.fault_action, 70));
  else if (r.fault_cause) sub.push(clip(r.fault_cause, 70));
  return {
    id: `fault-${pickId(r.id, `${iso}-${r.hogi_no || ''}`)}`,
    kind: 'fault',
    date: iso,
    title: clip(r.content || r.fault_cause || '', 110) || '고장 접수',
    subtitle: sub.join(' · '),
    badge: status === '접수' ? '접수중' : status,
    badgeTone: faultTone(status),
    ...h,
    hasTime,
    href: '/fault',
  };
}

function normalizeInspectionUnit(r: any, resolveHogi: HogiResolver): TimelineItem | null {
  const y = Number(r.year);
  const m = Number(r.month);
  let iso = '';
  let hasTime = false;
  if (r.inspection_date) {
    iso = dateOnlyIso(r.inspection_date);
  }
  if (!iso && r.completed_at) {
    const t = toIso(r.completed_at);
    iso = t.iso; hasTime = t.hasTime;
  }
  if (!iso && y && m) {
    iso = dateOnlyIso(`${y}-${String(m).padStart(2, '0')}-01`);
  }
  if (!iso) return null;

  let h: ResolvedHogi;
  if (r.elevator_id) {
    h = resolveHogi(r.elevator_id, undefined);
  } else if (r.unit_no) {
    const label = `${r.unit_no}호기`;
    h = { hogi: label, hogiKey: `raw:${normHogi(label)}` };
  } else {
    h = {};
  }
  const sub: string[] = [];
  if (h.hogi) sub.push(h.hogi);
  if (r.completed_by) sub.push(`${clip(r.completed_by, 20)} 완료`);
  const period = y && m ? `${y}년 ${m}월` : '';
  return {
    id: `inspection-${pickId(r.id, `${r.elevator_id || r.unit_no || ''}-${y}-${m}`)}`,
    kind: 'inspection',
    date: iso,
    title: period ? `${period} 점검 완료` : '점검 완료',
    subtitle: sub.join(' · '),
    badge: '완료',
    badgeTone: 'ok',
    ...h,
    hasTime,
    href: '/inspection',
  };
}

function normalizeSafety(r: any, resolveHogi: HogiResolver): TimelineItem | null {
  const deIso = r.inspct_de ? dateOnlyIso(r.inspct_de) : '';
  let iso = deIso;
  let hasTime = false;
  if (!iso) {
    const t = toIso(r.updated_at);
    iso = t.iso; hasTime = t.hasTime;
  }
  if (!iso) return null;

  const kindNm = clip(r.inspct_kind_nm || '', 20) || '정기';
  const result = clip(r.disp_words || '', 20);
  const fails = Array.isArray(r.fail_detail) ? r.fail_detail : [];
  const h = resolveHogi(r.elevator_id, r.hogi_no);
  const sub: string[] = [];
  if (h.hogi) sub.push(h.hogi);
  else if (r.elevator_no) sub.push(clip(r.elevator_no, 30));
  if (fails.length > 0) {
    const first = fails[0] || {};
    const firstTxt = clip(first.failDesc || first.standardTitle1 || first.standardArticle || '', 36);
    const statusTxt = clip(r.status || '', 12);
    sub.push(`지적 ${fails.length}건${firstTxt ? ` · ${firstTxt}${fails.length > 1 ? ` 외 ${fails.length - 1}건` : ''}` : ''}${statusTxt ? ` · ${statusTxt}` : ''}`);
  }
  return {
    id: `exam-${pickId(r.id, `${r.inspct_de || iso}-${r.elevator_id || r.hogi_no || ''}`)}`,
    kind: 'exam',
    date: iso,
    title: `${kindNm} 검사${result ? ` · ${result}` : ''}`,
    subtitle: clip(sub.join(' · '), 140),
    badge: result || '검사',
    badgeTone: examTone(result),
    ...h,
    hasTime,
    href: '/inspect',
  };
}

function normalizeMaterial(r: any, resolveHogi: HogiResolver): TimelineItem | null {
  const { iso, hasTime } = toIso(r.created_at || r.request_at || r.dispatched_at);
  if (!iso) return null;
  const status = clip(r.status || '신청중', 20);
  const h = resolveHogi(undefined, r.hogi_no);
  const qty = Number(r.quantity);
  const qtyTxt = Number.isFinite(qty) && qty > 0 ? ` ×${qty}${clip(r.unit || '', 6)}` : '';
  const sub: string[] = [];
  if (h.hogi) sub.push(h.hogi);
  if (r.requester_name) sub.push(clip(r.requester_name, 20));
  if (status === '반려' && r.note) sub.push(`사유: ${clip(r.note, 50)}`);
  else if (r.reason) sub.push(clip(r.reason, 50));
  else if (r.note) sub.push(clip(r.note, 50));
  return {
    id: `material-${pickId(r.id, `${iso}-${r.material_name || ''}`)}`,
    kind: 'material',
    date: iso,
    title: `${clip(r.material_name || '', 80) || '자재 신청'}${qtyTxt}`,
    subtitle: sub.join(' · '),
    badge: status,
    badgeTone: materialTone(status),
    ...h,
    hasTime,
    href: '/material',
  };
}

function normalizeQuote(r: any): TimelineItem | null {
  const { iso, hasTime } = toIso(r.created_at || r.updated_at);
  if (!iso) return null;
  const status = clip(r.status || '승인대기', 20);
  const sub: string[] = [];
  const amount = fmtAmount(r.amount);
  if (amount) sub.push(`${amount}원`);
  if (r.team_id) sub.push(clip(r.team_id, 24));
  if (status === '반려' && r.rejected_reason) sub.push(`사유: ${clip(r.rejected_reason, 50)}`);
  return {
    id: `quote-${pickId(r.id, iso)}`,
    kind: 'quote',
    date: iso,
    title: clip(r.title || '', 110) || '견적서',
    subtitle: sub.join(' · '),
    badge: status,
    badgeTone: quoteTone(status),
    hasTime,
    href: '/quote',
  };
}

function normalizeSchedule(r: any, resolveHogi: HogiResolver): TimelineItem | null {
  const kindKey = SCHEDULE_KIND_META[r.kind] ? String(r.kind) : 'inspection';
  const meta = SCHEDULE_KIND_META[kindKey];
  const allDay = r.all_day !== false;
  const startYmd = toYmd(r.start_date);
  let iso = '';
  let hasTime = false;
  if (startYmd) {
    if (!allDay && r.start_time) {
      const t = toIso(`${startYmd}T${clip(r.start_time, 8)}:00+09:00`);
      if (t.iso) { iso = t.iso; hasTime = true; }
    }
    if (!iso) iso = `${startYmd}T00:00:00+09:00`;
  }
  if (!iso) {
    const t = toIso(r.created_at);
    iso = t.iso; hasTime = t.hasTime;
  }
  if (!iso) return null;

  const elevIds = String(r.elevator_id || '').split(',').map(s => s.trim()).filter(Boolean);
  let h: ResolvedHogi = {};
  let hogiText = '';
  if (elevIds.length === 1) {
    h = resolveHogi(elevIds[0], undefined);
    hogiText = h.hogi || '';
  } else if (elevIds.length > 1) {
    // 여러 호기에 걸친 일정 — 특정 호기 필터로는 좁히지 않고 부제에 호기 목록만 표시
    hogiText = elevIds.map(id => resolveHogi(id, undefined).hogi || '').filter(Boolean).join(', ') || `호기 ${elevIds.length}대`;
  }
  const endYmd = toYmd(r.end_date);
  const sub: string[] = [];
  if (hogiText) sub.push(clip(hogiText, 60));
  if (r.assignee) sub.push(clip(r.assignee, 20));
  if (r.team) sub.push(clip(r.team, 24));
  if (endYmd && startYmd && endYmd !== startYmd) sub.push(`${startYmd.replace(/-/g, '.')} ~ ${endYmd.replace(/-/g, '.')}`);
  if (r.memo) sub.push(clip(r.memo, 60));
  return {
    id: `schedule-${pickId(r.id, `${iso}-${r.title || ''}`)}`,
    kind: 'schedule',
    date: iso,
    title: clip(r.title || '', 110) || `${meta.label} 일정`,
    subtitle: sub.join(' · '),
    badge: meta.label,
    badgeTone: meta.tone,
    ...h,
    hasTime,
    href: '/inspection/schedule',
  };
}

// ── 공개 조회 함수 ────────────────────────────────────────────

export async function loadSiteTimeline(
  db: Db,
  companyId: string,
  siteId: string,
  elevators: TimelineElevator[] = [],
): Promise<SiteTimelineResult> {
  if (!companyId || !siteId) return { items: [], failed: [] };

  const resolveHogi = buildHogiResolver(Array.isArray(elevators) ? elevators : []);

  const run = async (build: () => any): Promise<any[]> => {
    const { data, error } = await build();
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  // 6개 테이블 병렬 조회 — 각각 독립 실행(1개 실패해도 나머지 유지)
  const jobs: { kind: TimelineKind; run: () => Promise<any[]> }[] = [
    {
      kind: 'fault',
      run: () => run(() => db.from('fault_reports').select('*')
        .eq('company_id', companyId).eq('site_id', siteId)
        .order('created_at', { ascending: false }).limit(100)),
    },
    {
      kind: 'inspection',
      run: () => run(() => db.from('site_inspection_units').select('*')
        .eq('company_id', companyId).eq('site_id', siteId).eq('completed', true)
        .order('year', { ascending: false }).order('month', { ascending: false }).limit(200)),
    },
    {
      kind: 'exam',
      run: () => run(() => db.from('safety_inspections').select('*')
        .eq('company_id', companyId).eq('site_id', siteId)
        .order('inspct_de', { ascending: false }).limit(100)),
    },
    {
      kind: 'material',
      run: () => run(() => db.from('material_requests').select('*')
        .eq('company_id', companyId).eq('site_id', siteId)
        .order('created_at', { ascending: false }).limit(100)),
    },
    {
      kind: 'quote',
      // quotes 는 company_id 컬럼 없이 site_id 로만 연결된다 (현장 id 는 회사별 유일)
      run: () => run(() => db.from('quotes').select('*')
        .eq('site_id', siteId)
        .order('created_at', { ascending: false }).limit(100)),
    },
    {
      kind: 'schedule',
      run: () => run(() => db.from('schedule_events').select('*')
        .eq('company_id', companyId).eq('site_id', siteId)
        .order('start_date', { ascending: false }).limit(100)),
    },
  ];

  const settled = await Promise.allSettled(jobs.map(j => j.run()));
  const failed: TimelineFailure[] = [];
  const items: TimelineItem[] = [];

  settled.forEach((res, i) => {
    const { kind } = jobs[i];
    if (res.status === 'rejected') {
      const reason: any = res.reason;
      failed.push({
        kind,
        label: TIMELINE_KIND_LABEL[kind],
        message: clip(reason?.message || reason?.details || String(reason || ''), 120),
      });
      return;
    }
    const rows = Array.isArray(res.value) ? res.value : [];
    rows.forEach((r: any) => {
      try {
        let item: TimelineItem | null = null;
        if (kind === 'fault') item = normalizeFault(r, resolveHogi);
        else if (kind === 'inspection') item = normalizeInspectionUnit(r, resolveHogi);
        else if (kind === 'exam') item = normalizeSafety(r, resolveHogi);
        else if (kind === 'material') item = normalizeMaterial(r, resolveHogi);
        else if (kind === 'quote') item = normalizeQuote(r);
        else if (kind === 'schedule') item = normalizeSchedule(r, resolveHogi);
        if (item) items.push(item);
      } catch {
        // 행 하나가 깨져도 나머지 기록은 그대로 표시
      }
    });
  });

  items.sort((a, b) => {
    const tb = Date.parse(b.date) || 0;
    const ta = Date.parse(a.date) || 0;
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });

  return { items, failed };
}
