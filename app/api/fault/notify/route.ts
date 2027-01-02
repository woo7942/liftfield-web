// app/api/fault/notify/route.ts
// 고장 접수 알림 — 수신자 결정 + 발송 (서버에서 근무표 기준으로 결정)
//   · GET  /api/fault/notify?team=파주 2팀  → 지금 접수하면 누구에게 가는지 미리보기 (/fault 화면 표시용)
//   · POST /api/fault/notify { siteName, hogiNo, content, team?, userIds? } → 수신자 결정 + 웹 푸시 발송
//
// 규칙 (lib/faultNotify.ts):
//   · 주말·법정공휴일·업무시간 외 → 그날 숙직·당직 근무자 (숙직표 사용 ON — 기본 메뉴 「근무·휴가」 ON, 회사 무관)
//   · 평일 업무시간 / 숙직표 OFF / 규칙 OFF / 근무자 없음 → 현장 담당 팀
//   · userIds(팀원 고르기) 가 있으면 그 선택만 (같은 회사 가입자인지 확인)
import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/api-auth';
import { sendPushToUsers } from '@/lib/sendPush';
import { resolveFaultNotifyPlan, type FaultNotifyPlan } from '@/lib/faultNotify';
import { sanitizePushText } from '@/lib/pushGuard';
import { hitPushRateLimit } from '@/lib/pushRateLimit';
import { resolvePickedFaultTargets } from '@/lib/pushRecipients';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SITE_MAX = 80;
const HOGI_MAX = 60;
const CONTENT_MAX = 300;
const TEAM_MAX = 60;
const MAX_PICK = 150;

type PublicTarget = { name: string; team: string; label: string };

/** 응답용 — 내부 user id 는 내보내지 않는다 */
function publicPlan(plan: FaultNotifyPlan) {
  return {
    mode: plan.mode,
    ruleMode: plan.ruleMode,
    ruleLabel: plan.ruleLabel,
    holidayName: plan.holidayName,
    dutyActive: plan.mode === 'duty',
    dutySkip: plan.dutySkip,
    date: plan.date,
    weekday: plan.weekday,
    time: plan.time,
    team: plan.team,
    summary: plan.summary,
    names: plan.names,
    targets: plan.targets.map((t): PublicTarget => ({ name: t.name, team: t.team, label: t.label })),
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireApiUser(req);
    if (!auth.ok) return auth.response;
    const team = (req.nextUrl.searchParams.get('team') || '').trim().slice(0, TEAM_MAX);
    const plan = await resolveFaultNotifyPlan(auth.supabaseAdmin, auth.companyId, team, new Date());
    return NextResponse.json({ ok: true, ...publicPlan(plan) });
  } catch (err: any) {
    console.error('[fault/notify] GET 오류:', err?.message || err);
    return NextResponse.json({ error: '알림 대상을 확인하지 못했습니다.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireApiUser(req);
    if (!auth.ok) return auth.response;

    // 102단계 P2-3 — 푸시 발송 레이트리밋(팀원 분 3·일 20 / 관리자 분 20·일 200 · /api/push/send 와 같은 사용자 카운터)
    const rl = await hitPushRateLimit(auth.supabaseAdmin, auth.userId, auth);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: '알림을 너무 많이 보냈습니다. 잠시 후 다시 시도해 주세요.', code: 'push_rate_limited', reason: rl.reason },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec), 'Cache-Control': 'no-store' } }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
    }
    // 제어문자(줄바꿈 등) 제거 — 템플릿 제목·본문 줄바꿈 위조 차단
    const siteName = sanitizePushText((body as any).siteName).slice(0, SITE_MAX);
    const hogiNo = sanitizePushText((body as any).hogiNo).slice(0, HOGI_MAX);
    const content = sanitizePushText((body as any).content).slice(0, CONTENT_MAX);
    if (!siteName || !hogiNo || !content) {
      return NextResponse.json({ error: '필수 파라미터 누락' }, { status: 400 });
    }
    const team = sanitizePushText((body as any).team).slice(0, TEAM_MAX);
    const rawIds: unknown[] = Array.isArray((body as any).userIds) ? (body as any).userIds : [];
    const pickedIds = Array.from(new Set(
      rawIds.filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())
    ));
    if (pickedIds.length > MAX_PICK) {
      return NextResponse.json({ error: `한 번에 최대 ${MAX_PICK}명까지 발송할 수 있습니다.` }, { status: 400 });
    }

    let plan: FaultNotifyPlan | null = null;
    let targets: { id: string; name: string; team: string; label: string }[] = [];
    let mode: string = 'none';
    let summary = '';
    let names = '';

    if (pickedIds.length > 0) {
      // 팀원 고르기 — 같은 회사 · 활성 · 미삭제 회원만. 하나라도 타사·비활성이면 아무에게도 보내지 않고 403 (102단계)
      const picked = await resolvePickedFaultTargets(auth.supabaseAdmin, auth.companyId, pickedIds);
      if (!picked.ok) {
        return NextResponse.json({ error: picked.error }, { status: picked.status });
      }
      targets = picked.targets;
      mode = 'picked';
      names = targets.map((t) => t.name).join(' · ');
      summary = `${targets.length}명`;
    } else {
      plan = await resolveFaultNotifyPlan(auth.supabaseAdmin, auth.companyId, team, new Date());
      targets = plan.targets;
      mode = plan.mode;
      summary = plan.summary;
      names = plan.names;
    }

    let sent = 0;
    let failed = 0;
    if (targets.length > 0) {
      const res = await sendPushToUsers(targets.map((t) => t.id), {
        title: `🚨 ${siteName} 고장 접수`,
        body: `${hogiNo} - ${content}`,
        url: '/fault',
        // 매 건 별도 알림 — 같은 tag 가 이전 알림을 조용히 덮어쓰지 않게 고유 태그
        tag: `fault-${siteName}-${hogiNo}-${Date.now()}`,
      });
      sent = Number((res as any)?.sent ?? 0);
      failed = Number((res as any)?.failed ?? 0);
    }

    return NextResponse.json({
      ok: true,
      sent,
      failed,
      ...(plan ? publicPlan(plan) : {
        mode,
        ruleMode: null,
        ruleLabel: '',
        holidayName: '',
        dutyActive: false,
        dutySkip: null,
        date: '',
        weekday: '',
        time: '',
        team,
        summary,
        names,
      }),
      targets: targets.map((t): PublicTarget => ({ name: t.name, team: t.team, label: t.label })),
    });
  } catch (err: any) {
    console.error('[fault/notify] POST 오류:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'push notify failed' }, { status: 500 });
  }
}
