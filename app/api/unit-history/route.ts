// GET /api/unit-history?elevator_no=1234567
// 홈 화면(/work · /dashboard) 독립 기능 「자재교체 이력 및 고장 이력」 — 호기 이력 조회
//  · 로그인 사용자의 회사(company_id) 기준으로만 조회한다 (타사 호기 노출 0).
//  · ① 우리 회사 elevators 에 등록된 호기:
//       elevators + sites + 그 호기의 material_requests(자재신청) + part_replacements(현장 교체기록) + fault_reports(고장 이력)
//  · ② 미등록 호기: elevator_national_cache 제원(있으면) 반환 → 화면은 /api/inspect 로 공단 검사이력을 따로 조회.
//  · 기존 테이블 스키마·데이터 변경 없음 (읽기만).
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { displaySiteName } from '@/lib/site-name';
import { checkSimpleRateLimit } from '@/lib/simpleRateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };
// P3-6(2026-12-31): 7자리 번호 대량 대입으로 전국 캐시를 훑지 못하도록 사용자당 분당 조회 제한
const UNIT_HISTORY_RATE_PER_MIN = 60;

type Row = Record<string, any>;

function toYmdKst(v: any): string {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s.slice(0, 10);
  // timestamptz → 한국 시간(KST) 기준 날짜
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value || '';
  const m = parts.find((p) => p.type === 'month')?.value || '';
  const dd = parts.find((p) => p.type === 'day')?.value || '';
  return `${y}-${m}-${dd}`;
}

function uniqStrings(list: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of list) {
    const t = String(x ?? '').trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;
  const { supabaseAdmin: db, companyId, userId, role, isSuperAdmin } = auth;

  const rl = checkSimpleRateLimit(`unit-history:${userId}`, UNIT_HISTORY_RATE_PER_MIN, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const raw = new URL(req.url).searchParams.get('elevator_no') || '';
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length !== 7) {
    return NextResponse.json({ error: '승강기 번호 7자리를 찾지 못했어요.' }, { status: 400, headers: NO_STORE });
  }
  const plain = digits;
  const formatted = `${digits.slice(0, 4)}-${digits.slice(4)}`;
  const noVariants = [plain, formatted];

  try {
    const [{ data: meRow }, { data: coRow }] = await Promise.all([
      db.from('users').select('name').eq('id', userId).maybeSingle(),
      db.from('companies').select('company_name, name, ceo_name, address').eq('id', companyId).maybeSingle(),
    ]);
    const viewer = {
      userId,
      company_id: companyId,
      name: String((meRow as Row | null)?.name || '').trim() || '담당자',
      role: role || 'member',
      isSuperAdmin: isSuperAdmin === true,
      company_name: String((coRow as Row | null)?.company_name || (coRow as Row | null)?.name || '').trim(),
      ceo_name: String((coRow as Row | null)?.ceo_name || '').trim(),
      company_address: String((coRow as Row | null)?.address || '').trim(),
    };

    // ① 우리 회사 등록 호기 — elevator_no 는 7자리 숫자(text)로 저장되어 있다.
    const { data: elevRows, error: elevErr } = await db
      .from('elevators')
      .select('id, site_id, company_id, dong, hogi_no, unit_number, installation_place, elevator_no, type, elvtr_model, model, manufacturer_name, manufacturer, exam_date, install_date, inspection_date, last_result_nm, last_result, status, building')
      .eq('company_id', companyId)
      .in('elevator_no', noVariants)
      .limit(1);
    if (elevErr) {
      console.error('[unit-history] elevators 조회 실패:', elevErr.message);
      return NextResponse.json({ error: '호기 정보를 조회하지 못했어요.' }, { status: 500, headers: NO_STORE });
    }
    const e = (elevRows?.[0] || null) as Row | null;

    // 전국 캐시 (설치일 등 보완용 · 등록/미등록 모두)
    const { data: cacheRows } = await db
      .from('elevator_national_cache')
      .select('elevator_no, building, dong, hogi_no, installation_place, address1, address2, elvtr_model, manufacturer_name, install_date, exam_date, status, type, last_result_nm, rated_speed, live_load')
      .in('elevator_no', noVariants)
      .limit(1);
    const cache = (cacheRows?.[0] || null) as Row | null;

    if (!e) {
      // ② 미등록 호기 — 전국 승강기 정보(없으면 null)
      const national = cache
        ? {
            elevator_no: plain,
            elevator_no_fmt: formatted,
            building: String(cache.building || '').trim(),
            address: [cache.address1, cache.address2].map((x) => String(x || '').trim()).filter(Boolean).join(' '),
            dong: String(cache.dong || '').trim(),
            hogi_no: String(cache.hogi_no || '').trim(),
            hogi: [cache.dong, cache.hogi_no].map((x) => String(x || '').trim()).filter(Boolean).join(' '),
            model: String(cache.elvtr_model || '').trim(),
            maker: String(cache.manufacturer_name || '').trim(),
            install_date: String(cache.install_date || '').trim(),
            exam_date: String(cache.exam_date || '').trim(),
            status: String(cache.status || '').trim(),
            type: String(cache.type || '').trim(),
          }
        : null;
      return NextResponse.json({ ok: true, registered: false, national, viewer }, { headers: NO_STORE });
    }

    // 현장명
    const { data: siteRow } = await db
      .from('sites')
      .select('id, name, site_name, address, team')
      .eq('id', e.site_id)
      .eq('company_id', companyId)
      .maybeSingle();
    const siteName = siteRow ? displaySiteName(siteRow) : '';

    const dong = String(e.dong || '').trim();
    const hogiNo = String(e.hogi_no || '').trim();
    const unitNumber = String(e.unit_number || '').trim();
    const place = String(e.installation_place || '').trim();

    // 자재신청 매칭 후보 — material_requests 에는 elevator_id 가 없고 site_id + hogi_no 로만 연결된다.
    //   (호기 표기 관례가 제각각이라 hogi_no · 설치위치(예 917-1) · unit_number · '동 + 호기' 를 모두 후보로 본다)
    const matHogiCandidates = uniqStrings([
      hogiNo, place, unitNumber,
      dong && hogiNo ? `${dong} ${hogiNo}` : '', dong && hogiNo ? `${dong}${hogiNo}` : '', dong,
    ]);
    // 고장 이력 매칭 후보 — fault_reports.elevator_no(7자리) 우선, 옛 행은 site_id + hogi_no(설치위치 표기) 로 보완
    const faultHogiCandidates = uniqStrings([place, hogiNo, dong && hogiNo ? `${dong} ${hogiNo}` : '', unitNumber]);

    const matReqQ = matHogiCandidates.length
      ? db
          .from('material_requests')
          .select('id, site_id, hogi_no, material_name, part_number, quantity, unit, spec, status, request_at, requested_at, created_at, replaced_at, replace_at, updated_at, requester_name, worker_name, note, reason')
          .eq('company_id', companyId)
          .eq('site_id', e.site_id)
          .in('hogi_no', matHogiCandidates)
      : Promise.resolve({ data: [] as Row[], error: null as any });

    const [matRes, fieldRes, faultByNoRes, faultByHogiRes] = await Promise.all([
      matReqQ,
      db
        .from('part_replacements')
        .select('id, company_id, site_id, elevator_id, hogi_no, elevator_no, replaced_on, part_name, quantity, unit, memo, photo_path, created_by, created_by_name, created_at')
        .eq('company_id', companyId)
        .eq('elevator_id', e.id)
        .order('replaced_on', { ascending: false }),
      db
        .from('fault_reports')
        .select('id, site_id, site_name, hogi_no, elevator_no, content, fault_cause, fault_action, fault_note, assigned_name, status, created_at, completed_at')
        .eq('company_id', companyId)
        .in('elevator_no', noVariants),
      faultHogiCandidates.length
        ? db
            .from('fault_reports')
            .select('id, site_id, site_name, hogi_no, elevator_no, content, fault_cause, fault_action, fault_note, assigned_name, status, created_at, completed_at')
            .eq('company_id', companyId)
            .eq('site_id', e.site_id)
            .in('hogi_no', faultHogiCandidates)
        : Promise.resolve({ data: [] as Row[], error: null as any }),
    ]);

    if (matRes.error) console.warn('[unit-history] material_requests 조회 실패:', matRes.error.message);
    if (fieldRes.error) console.warn('[unit-history] part_replacements 조회 실패:', fieldRes.error.message);
    if (faultByNoRes.error) console.warn('[unit-history] fault_reports(elevator_no) 조회 실패:', faultByNoRes.error.message);
    if (faultByHogiRes.error) console.warn('[unit-history] fault_reports(hogi) 조회 실패:', faultByHogiRes.error.message);

    const PENDING = ['신청중', '접수', '수령'];
    const materials: Row[] = [];

    for (const m of (matRes.data || []) as Row[]) {
      const status = String(m.status || '').trim();
      const isDone = status === '교체완료';
      if (!isDone && !PENDING.includes(status)) continue; // 반려 등은 자재교체 이력에서 제외
      const requestAt = toYmdKst(m.request_at || m.requested_at || m.created_at);
      const replacedAt = isDone ? toYmdKst(m.replaced_at || m.replace_at || m.updated_at || m.request_at || m.created_at) : '';
      materials.push({
        id: String(m.id),
        source: 'request',
        status,
        name: String(m.material_name || '').trim() || '자재명 없음',
        qty: Number(m.quantity) > 0 ? Number(m.quantity) : 1,
        unit: String(m.unit || '').trim() || 'EA',
        request_at: requestAt,
        replaced_at: replacedAt || null,
        replaced_on: null,
        by: String(m.requester_name || m.worker_name || '').trim(),
        memo: String(m.note || m.reason || m.spec || '').trim(),
        part: String(m.part_number || '').trim(),
        photo_path: null,
        created_at: String(m.created_at || m.request_at || ''),
        can_delete: false,
      });
    }

    for (const r of (fieldRes.data || []) as Row[]) {
      const createdBy = String(r.created_by || '');
      const canDelete = isSuperAdmin || createdBy === userId || role === 'admin';
      materials.push({
        id: String(r.id),
        source: 'field',
        status: '현장교체',
        name: String(r.part_name || '').trim() || '부품명 없음',
        qty: Number(r.quantity) > 0 ? Number(r.quantity) : 1,
        unit: String(r.unit || '').trim() || 'EA',
        request_at: '',
        replaced_at: null,
        replaced_on: toYmdKst(r.replaced_on),
        by: String(r.created_by_name || '').trim(),
        memo: String(r.memo || '').trim(),
        part: '',
        photo_path: r.photo_path ? String(r.photo_path) : null,
        created_at: String(r.created_at || ''),
        created_by: createdBy,
        can_delete: canDelete,
      });
    }

    const faultMap = new Map<string, Row>();
    for (const f of [...((faultByNoRes.data || []) as Row[]), ...((faultByHogiRes.data || []) as Row[])]) {
      const id = String(f.id);
      if (!faultMap.has(id)) faultMap.set(id, f);
    }
    const faults = Array.from(faultMap.values()).map((f) => {
      const status = String(f.status || '').trim();
      const done = !!f.completed_at || ['완료', '처리완료', 'done', 'completed', 'complete', 'resolved'].includes(status.toLowerCase());
      return {
        id: String(f.id),
        content: String(f.content || '').trim() || '내용 없음',
        cause: String(f.fault_cause || '').trim(),
        action: String(f.fault_action || '').trim(),
        by: String(f.assigned_name || '').trim(),
        status: done ? '완료' : (status || '접수대기'),
        created_at: String(f.created_at || ''),
        completed_at: f.completed_at ? String(f.completed_at) : null,
      };
    });

    const installDate = String(e.install_date || cache?.install_date || e.inspection_date || '').trim();
    const elevator = {
      id: String(e.id),
      site_id: String(e.site_id || ''),
      site_name: siteName,
      dong,
      hogi_no: hogiNo,
      unit_number: unitNumber,
      installation_place: place,
      hogi: [dong, hogiNo].filter(Boolean).join(' '),
      elevator_no: plain,
      elevator_no_fmt: formatted,
      type: String(e.type || '').trim(),
      model: String(e.elvtr_model || e.model || cache?.elvtr_model || '').trim(),
      maker: String(e.manufacturer_name || e.manufacturer || cache?.manufacturer_name || '').trim(),
      exam_date: String(e.exam_date || cache?.exam_date || '').trim(),
      install_date: installDate,
      last_result: String(e.last_result_nm || e.last_result || cache?.last_result_nm || '').trim(),
      status: String(e.status || '').trim(),
      building: String(e.building || '').trim(),
    };

    return NextResponse.json(
      { ok: true, registered: true, elevator, materials, faults, viewer },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[unit-history] 조회 오류:', err?.message || err);
    return NextResponse.json({ error: '호기 이력을 조회하지 못했어요.' }, { status: 500, headers: NO_STORE });
  }
}
