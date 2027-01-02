// app/api/push/send/route.ts
import { NextRequest, NextResponse } from "next/server";
import { sendPushToUsers } from "@/lib/sendPush";
import { requireApiUser } from "@/lib/api-auth";
import {
  authorizePushSend,
  isInternalPushUrl,
  sanitizePushText,
  PUSH_TITLE_MAX,
  PUSH_BODY_MAX,
  PUSH_TAG_MAX,
} from "@/lib/pushGuard";
import { hitPushRateLimit } from "@/lib/pushRateLimit";
import { verifyCompanyRecipients } from "@/lib/pushRecipients";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 102단계 P2-3 — 웹푸시 스푸핑·스팸 방지
//  · 로그인(requireApiUser: 미토큰 401 · suspended 403) + 같은 회사 수신자만(타사 id 포함 시 403 · 발송 0)
//  · 링크는 내부 상대경로(/fault · /material · /quote · /my-leave …)만
//  · 팀원은 업무 템플릿(고장 접수 · 자재 수령/교체완료)만 — 임의 제목·전체 공지는 관리자만
//  · 사용자당 레이트리밋(팀원 분 3·일 20 / 관리자 분 20·일 200) — DB 원자적 카운터
const MAX_USER_IDS = 150;

export async function POST(req: NextRequest) {
  try {
    // 1) 로그인 세션 + 소속 회사 확인 (무토큰·정지 계정·타사 계정 → 401/403)
    const auth = await requireApiUser(req);
    if (!auth.ok) return auth.response;

    // 2) 레이트리밋 — 도배·반복 발송 차단(원자적 DB 카운터 · 실패 시 메모리 폴백)
    const rl = await hitPushRateLimit(auth.supabaseAdmin, auth.userId, auth);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "알림을 너무 많이 보냈습니다. 잠시 후 다시 시도해 주세요.", code: "push_rate_limited", reason: rl.reason },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec), "Cache-Control": "no-store" } }
      );
    }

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

    // 3) 링크 검증 — 같은 오리진 상대경로만(javascript: · 외부 도메인 · // · .. · 공백/줄바꿈 차단)
    const rawUrl = typeof url === "string" ? url : "";
    if (!isInternalPushUrl(rawUrl)) {
      return NextResponse.json({ error: "알림 링크(url)는 내부 경로(/...)만 사용할 수 있습니다." }, { status: 400 });
    }
    const safeUrl = rawUrl.trim();

    // 4) 제목/본문 정제(제어문자 제거 후 길이 제한)
    const safeTitle = sanitizePushText(title).slice(0, PUSH_TITLE_MAX);
    const safeBody = sanitizePushText(message).slice(0, PUSH_BODY_MAX);
    if (!safeTitle || !safeBody) {
      return NextResponse.json({ error: "필수 파라미터 누락" }, { status: 400 });
    }

    // 5) 역할/업무별 발송 권한 — 팀원은 실제 UI 흐름의 업무 템플릿만, 임의 제목·공지는 관리자만
    const policy = authorizePushSend({ role: auth.role, isSuperAdmin: auth.isSuperAdmin }, safeTitle, safeUrl);
    if (!policy.allowed) {
      return NextResponse.json(
        { error: "이 알림은 관리자만 발송할 수 있습니다.", code: "push_template_forbidden" },
        { status: 403 }
      );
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

    // 6) 같은 회사 수신자만 — 타사 id 가 하나라도 있으면 아무에게도 보내지 않고 403
    const recipients = await verifyCompanyRecipients(auth.supabaseAdmin, auth.companyId, requestedIds);
    if (!recipients.ok) {
      return NextResponse.json({ error: recipients.error }, { status: recipients.status });
    }

    const safeTag = typeof tag === "string" && tag.trim() ? sanitizePushText(tag).slice(0, PUSH_TAG_MAX) : "";
    const result = await sendPushToUsers(recipients.ids, {
      title: safeTitle,
      body: safeBody,
      url: safeUrl,
      ...(safeTag ? { tag: safeTag } : {}),
    });

    return NextResponse.json({ ok: true, ...result, template: policy.template });
  } catch (err: any) {
    console.error("push send route error:", err);
    return NextResponse.json({ error: err?.message || "push send failed" }, { status: 500 });
  }
}
