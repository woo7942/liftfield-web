// app/api/push/send/route.ts
import { NextRequest, NextResponse } from "next/server";
import { sendPushToUsers } from "@/lib/sendPush";
import { requireApiUser } from "@/lib/api-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// P2 보안 수정(2026-12-31): 알림 payload 길이·대상 수·링크 검증
const MAX_USER_IDS = 150;
const TITLE_MAX = 80;
const BODY_MAX = 300;
const TAG_MAX = 120;
const INTERNAL_URL_RE = /^\/[A-Za-z0-9/_\-.?=&%#]*$/;

/** 알림 클릭 시 이동할 링크는 내부 상대경로(/...)만 허용 — 외부 스킴·//·\ 차단 */
function isInternalPushUrl(v: string): boolean {
  if (!v || v.length > 300) return false;
  if (!v.startsWith('/') || v.startsWith('//')) return false;
  if (v.includes('\\') || v.includes('://')) return false;
  return INTERNAL_URL_RE.test(v);
}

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
    if (userIds.length > MAX_USER_IDS) {
      return NextResponse.json({ error: `한 번에 최대 ${MAX_USER_IDS}명까지 발송할 수 있습니다.` }, { status: 400 });
    }

    // P2 보안 수정: 링크는 내부 상대경로만 · 제목/본문/태그는 과도한 길이 차단(truncate)
    const safeUrl = typeof url === "string" ? url.trim() : "";
    if (!isInternalPushUrl(safeUrl)) {
      return NextResponse.json({ error: "알림 링크(url)는 내부 경로(/...)만 사용할 수 있습니다." }, { status: 400 });
    }
    const safeTitle = String(title).trim().slice(0, TITLE_MAX);
    const safeBody = String(message).trim().slice(0, BODY_MAX);
    if (!safeTitle || !safeBody) {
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
      title: safeTitle,
      body: safeBody,
      url: safeUrl,
      ...(typeof tag === "string" && tag.trim() ? { tag: tag.trim().slice(0, TAG_MAX) } : {}),
    });

    return NextResponse.json({ ok: true, ...result, blocked: blockedCount });
  } catch (err: any) {
    console.error("push send route error:", err);
    return NextResponse.json({ error: err?.message || "push send failed" }, { status: 500 });
  }
}
