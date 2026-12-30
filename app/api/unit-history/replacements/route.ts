// POST /api/unit-history/replacements — 현장 교체기록(part_replacements) 저장
//  · 로그인 사용자의 회사(company_id) 기준으로 고정 저장한다 (본문의 company_id 는 무시).
//  · elevator_id 가 우리 회사 elevators 소속인지 서버에서 확인 → 타사 호기는 404.
//  · part_name·quantity·unit·replaced_on·memo·photo_path 만 받는다.
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { isValidReplacementPhotoPath } from '@/lib/replacementPhotoPath';
import { checkSimpleRateLimit } from '@/lib/simpleRateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };
// P3-6(2026-12-31): 교체기록 생성 남용 방지 — 사용자당 분당 등록 제한
const REPLACEMENTS_RATE_PER_MIN = 30;
const UNIT_OPTIONS = ['EA', '개', 'SET', '조', 'm'];

function isValidYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === s;
}
function todayKst(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
}

export async function POST(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;
  const { supabaseAdmin: db, companyId, userId, role, isSuperAdmin } = auth;

  const rl = checkSimpleRateLimit(`unit-history-repl:${userId}`, REPLACEMENTS_RATE_PER_MIN, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: '요청 본문이 올바르지 않아요.' }, { status: 400, headers: NO_STORE });
  }

  const elevatorId = typeof body.elevator_id === 'string' ? body.elevator_id.trim() : '';
  if (!elevatorId) {
    return NextResponse.json({ error: 'elevator_id 가 필요해요.' }, { status: 400, headers: NO_STORE });
  }

  const partName = typeof body.part_name === 'string' ? body.part_name.trim().slice(0, 80) : '';
  if (!partName) {
    return NextResponse.json({ error: '품명을 입력해 주세요.' }, { status: 422, headers: NO_STORE });
  }
  const qtyRaw = Number(body.quantity ?? 1);
  const quantity = Number.isFinite(qtyRaw) ? Math.floor(qtyRaw) : 1;
  if (quantity < 1 || quantity > 99) {
    return NextResponse.json({ error: '수량은 1~99 사이로 입력해 주세요.' }, { status: 422, headers: NO_STORE });
  }
  const unit = typeof body.unit === 'string' && UNIT_OPTIONS.includes(body.unit.trim()) ? body.unit.trim() : 'EA';
  const replacedOn = typeof body.replaced_on === 'string' ? body.replaced_on.trim() : '';
  if (!isValidYmd(replacedOn)) {
    return NextResponse.json({ error: '교체일을 올바른 날짜로 입력해 주세요.' }, { status: 422, headers: NO_STORE });
  }
  if (replacedOn > todayKst()) {
    return NextResponse.json({ error: '교체일은 오늘 이후로 설정할 수 없어요.' }, { status: 422, headers: NO_STORE });
  }
  const memo = typeof body.memo === 'string' ? body.memo.trim().slice(0, 500) : '';
  const photoPathRaw = typeof body.photo_path === 'string' ? body.photo_path.trim() : '';
  const photoPath = photoPathRaw ? photoPathRaw.slice(0, 300) : null;
  if (photoPath && !isValidReplacementPhotoPath(photoPath, companyId)) {
    return NextResponse.json({ error: '사진 경로가 올바르지 않아요.' }, { status: 400, headers: NO_STORE });
  }

  try {
    // 타사 호기 차단 — 우리 회사 elevators 에서만 찾는다.
    const { data: elev, error: elevErr } = await db
      .from('elevators')
      .select('id, company_id, site_id, dong, hogi_no, elevator_no')
      .eq('id', elevatorId)
      .eq('company_id', companyId)
      .maybeSingle();
    if (elevErr) {
      console.error('[unit-history/replacements] elevators 확인 실패:', elevErr.message);
      return NextResponse.json({ error: '호기 정보를 확인하지 못했어요.' }, { status: 500, headers: NO_STORE });
    }
    if (!elev) {
      return NextResponse.json({ error: '우리 회사 등록 호기가 아니에요.' }, { status: 404, headers: NO_STORE });
    }

    const { data: meRow } = await db.from('users').select('name').eq('id', userId).maybeSingle();
    const createdByName = String((meRow as any)?.name || '').trim() || '담당자';

    const dong = String((elev as any).dong || '').trim();
    const hogi = String((elev as any).hogi_no || '').trim();
    const plain = String((elev as any).elevator_no || '').replace(/[^0-9]/g, '');

    const payload = {
      company_id: companyId,
      site_id: (elev as any).site_id || null,
      elevator_id: elevatorId,
      hogi_no: [dong, hogi].filter(Boolean).join(' ') || null,
      elevator_no: plain || null,
      replaced_on: replacedOn,
      part_name: partName,
      quantity,
      unit,
      memo,
      photo_path: photoPath,
      created_by: userId,
      created_by_name: createdByName,
    };
    const { data: ins, error: insErr } = await db
      .from('part_replacements')
      .insert(payload)
      .select('id, company_id, site_id, elevator_id, hogi_no, elevator_no, replaced_on, part_name, quantity, unit, memo, photo_path, created_by, created_by_name, created_at')
      .single();
    if (insErr || !ins) {
      console.error('[unit-history/replacements] insert 실패:', insErr?.message);
      return NextResponse.json({ error: '교체 기록을 저장하지 못했어요.' }, { status: 500, headers: NO_STORE });
    }

    const canDelete = isSuperAdmin || role === 'admin' || userId === (ins as any).created_by;
    const record = {
      id: String((ins as any).id),
      source: 'field',
      status: '현장교체',
      name: String((ins as any).part_name || ''),
      qty: Number((ins as any).quantity) || 1,
      unit: String((ins as any).unit || 'EA'),
      request_at: '',
      replaced_at: null,
      replaced_on: String((ins as any).replaced_on || '').slice(0, 10),
      by: String((ins as any).created_by_name || ''),
      memo: String((ins as any).memo || ''),
      part: '',
      photo_path: (ins as any).photo_path || null,
      created_at: String((ins as any).created_at || ''),
      created_by: String((ins as any).created_by || ''),
      can_delete: canDelete,
    };
    return NextResponse.json({ ok: true, record }, { status: 201, headers: NO_STORE });
  } catch (err: any) {
    console.error('[unit-history/replacements] 저장 오류:', err?.message || err);
    return NextResponse.json({ error: '교체 기록을 저장하지 못했어요.' }, { status: 500, headers: NO_STORE });
  }
}
