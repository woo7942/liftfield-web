import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { buildInspectUrl } from '@/lib/inspectParams';
import { checkSimpleRateLimit } from '@/lib/simpleRateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// P3-1(2026-12-31): 공공데이터 일일 쿼터 보호 — 로그인 사용자당 분당 호출 제한
const INSPECT_RATE_PER_MIN = 30;
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(req: NextRequest) {
  // 로그인 세션 검증 — 무토큰·만료 토큰은 401 (ELEVATOR_API_KEY 사용 방식은 그대로)
  const auth = await requireApiUser(req);
  if (!auth.ok) return auth.response;

  // P3-1: 사용자 기준 단순 레이트리밋 (초과 → 429 + Retry-After)
  const rl = checkSimpleRateLimit(`inspect:${auth.userId}`, INSPECT_RATE_PER_MIN, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const SERVICE_KEY = process.env.ELEVATOR_API_KEY;

  if (!SERVICE_KEY) {
    return NextResponse.json(
      { error: 'ELEVATOR_API_KEY 환경변수가 설정되지 않았습니다.' },
      { status: 500, headers: NO_STORE }
    );
  }

  const { searchParams } = new URL(req.url);
  const type = searchParams.get('type'); // 'history' | 'fail'
  const elevatorNo = searchParams.get('elevator_no');
  const failCd = searchParams.get('fail_cd');

  // P3-1: elevator_no(숫자 7자리 · 하이픈 허용) · fail_cd(화이트리스트) 검증 + encodeURIComponent
  const built = buildInspectUrl({ serviceKey: SERVICE_KEY, type, elevatorNo, failCd });
  if (!built.ok) {
    return NextResponse.json({ error: built.error }, { status: 400, headers: NO_STORE });
  }
  const targetUrl = built.url;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000); // 15초 타임아웃

  try {
    const res = await fetch(targetUrl, { signal: controller.signal });
    clearTimeout(timeout);

    if (!res.ok) {
      return NextResponse.json(
        { error: `공공데이터 API 오류 (status: ${res.status})` },
        { status: res.status }
      );
    }

    const text = await res.text();
    return new NextResponse(text, {
      status: 200,
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    });
  } catch (err: any) {
    clearTimeout(timeout);
    if (err.name === 'AbortError') {
      return NextResponse.json({ error: '공공데이터 API 응답 시간 초과(15초)' }, { status: 504 });
    }
    return NextResponse.json({ error: `요청 실패: ${err.message}` }, { status: 500 });
  }
}
