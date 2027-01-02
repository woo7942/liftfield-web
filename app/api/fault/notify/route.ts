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

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
    }
    const siteName = String((body as any).siteName ?? '').trim().slice(0, SITE_MAX);
    const hogiNo = String((body as any).hogiNo ?? '').trim().slice(0, HOGI_MAX);
    const content = String((body as any).content ?? '').trim().slice(0, CONTENT_MAX);
    if (!siteName || !hogiNo || !content) {
      return NextResponse.json({ error: '필수 파라미터 누락' }, { status: 400 });
    }
    const team = String((body as any).team ?? '').trim().slice(0, TEAM_MAX);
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
      // 팀원 고르기 — 같은 회사 가입자인지 확인
      const { data, error } = await auth.supabaseAdmin
        .from('users')
        .select('id, name, team, is_active, deleted_at')
        .eq('company_id', auth.companyId)
        .in('id', pickedIds);
      if (error) {
        console.error('[fault/notify] 팀원 조회 실패:', error);
        return NextResponse.json({ error: '발송 대상 확인에 실패했습니다.' }, { status: 500 });
      }
      const valid = ((data || []) as any[]).filter((u) => u && u.is_active !== false && !u.deleted_at);
      const byId = new Map(valid.map((u) => [String(u.id), u]));
      for (const id of pickedIds) {
        const u = byId.get(id);
        if (u) targets.push({ id, name: String(u.name || ''), team: String(u.team || ''), label: '' });
      }
      if (targets.length === 0) {
        return NextResponse.json(
          { error: '발송 권한이 없는 대상자입니다. 같은 회사 소속 직원에게만 알림을 보낼 수 있습니다.' },
          { status: 403 }
        );
      }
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
