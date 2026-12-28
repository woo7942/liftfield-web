// app/api/push/send/route.ts
import { NextRequest, NextResponse } from "next/server";
import { sendPushToUsers } from "@/lib/sendPush";
import { requireApiUser } from "@/lib/api-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    // 1) 로그인 세션 + 소속 회사 확인 (무토큰·타사 계정 → 401)
    const auth = await requireApiUser(req);
    if (!auth.ok) return auth.response;

    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "잘못된 요청입니다." }, { status: 400 });
    }
    const { userIds, title, body: message, url, tag } = body as {
      userIds: string[];
      title: string;
      body: string;
      url: string;
      tag?: string;
    };

    if (!Array.isArray(userIds) || userIds.length === 0 || !title || !message || !url) {
      return NextResponse.json({ error: "필수 파라미터 누락" }, { status: 400 });
    }

    const requestedIds = Array.from(
      new Set(
        userIds
          .filter((v: any) => typeof v === "string" && v.trim())
          .map((v: string) => v.trim())
      )
    );
    if (requestedIds.length === 0) {
      return NextResponse.json({ error: "발송 대상이 없습니다." }, { status: 400 });
    }

    // 2) 호출자 본인의 company_id 에 속한 사용자만 발송 허용 (타사 userId 필터링·차단)
    const { data: companyUsers, error: lookupError } = await auth.supabaseAdmin
      .from("users")
      .select("id")
      .eq("company_id", auth.companyId)
      .in("id", requestedIds);

    if (lookupError) {
      console.error("push send 대상 조회 실패:", lookupError);
      return NextResponse.json({ error: "발송 대상 확인에 실패했습니다." }, { status: 500 });
    }

    const allowedSet = new Set((companyUsers || []).map((u: any) => String(u.id)));
    const allowedIds = requestedIds.filter((id) => allowedSet.has(id));
    const blockedCount = requestedIds.length - allowedIds.length;

    if (allowedIds.length === 0) {
      return NextResponse.json(
        { error: "발송 권한이 없는 대상자입니다. 같은 회사 소속 직원에게만 알림을 보낼 수 있습니다." },
        { status: 403 }
      );
    }

    const result = await sendPushToUsers(allowedIds, {
      title,
      body: message,
      url,
      ...(typeof tag === "string" && tag.trim() ? { tag: tag.trim() } : {}),
    });

    return NextResponse.json({ ok: true, ...result, blocked: blockedCount });
  } catch (err: any) {
    console.error("push send route error:", err);
    return NextResponse.json({ error: err?.message || "push send failed" }, { status: 500 });
  }
}
