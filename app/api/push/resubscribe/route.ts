// app/api/push/resubscribe/route.ts
// 서비스워커의 pushsubscriptionchange 가 브라우저가 갈아끼운 새 구독을 알려오면
// 기존 endpoint 행(사용자 정보 보존)을 새 endpoint·키로 교체한다.
//  · P1 보안 수정(2026-12-31): 로그인 세션(Authorization: Bearer) 필수 — 무토큰 401.
//  · oldEndpoint 행이 호출자 본인(user_id) 소유일 때만 교체 허용 — 타인 행 403, 변경 0.
//  · 새 endpoint 가 다른 사람의 행으로 이미 있으면 지우지 않고 409 로 거부.
//  · endpoint 는 https:// 푸시 서비스 URL 만 허용.
import { NextRequest, NextResponse } from "next/server";
import { requireApiUser } from "@/lib/api-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const KEY_RE = /^[A-Za-z0-9_\-+=/]{1,256}$/;

function isHttpsEndpoint(v: string): boolean {
  if (v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !!u.hostname;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  try {
    // 1) 로그인 세션 필수 — 무토큰·위조 토큰 401
    const auth = await requireApiUser(req);
    if (!auth.ok) return auth.response;
    const sb = auth.supabaseAdmin;

    const body = (await req.json().catch(() => null)) || {};
    const oldEndpoint = String(body.oldEndpoint || "").trim();
    const endpoint = String(body.endpoint || "").trim();
    const p256dh = String(body.p256dh || "").trim();
    const authKey = String(body.auth || "").trim();
    if (!oldEndpoint || !endpoint || !p256dh || !authKey) {
      return NextResponse.json({ ok: false, error: "필수 값 누락" }, { status: 400 });
    }
    if (!isHttpsEndpoint(oldEndpoint) || !isHttpsEndpoint(endpoint)) {
      return NextResponse.json({ ok: false, error: "구독 주소가 올바르지 않습니다." }, { status: 400 });
    }
    if (!KEY_RE.test(p256dh) || !KEY_RE.test(authKey)) {
      return NextResponse.json({ ok: false, error: "구독 키가 올바르지 않습니다." }, { status: 400 });
    }

    const { data: old, error: oldErr } = await sb
      .from("push_subscriptions")
      .select("id, user_id, company_id, team")
      .eq("endpoint", oldEndpoint)
      .maybeSingle();
    if (oldErr) throw oldErr;
    if (!old) return NextResponse.json({ ok: false, error: "기존 구독을 찾지 못함" }, { status: 404 });

    // 2) 소유 확인 — 본인 구독이 아니면 아무것도 바꾸지 않고 403
    if (String((old as any).user_id || "") !== String(auth.userId)) {
      return NextResponse.json({ ok: false, error: "본인의 구독만 갱신할 수 있습니다." }, { status: 403 });
    }

    // 3) 새 endpoint 가 이미 다른 행으로 있는 경우:
    //    · 같은 사람의 중복 행이면 정리 후 교체
    //    · 다른 사람의 행이면 지우지 않고 409 로 거부 (남의 구독 삭제 방지)
    if (endpoint !== oldEndpoint) {
      const { data: dup, error: dupErr } = await sb
        .from("push_subscriptions")
        .select("id, user_id")
        .eq("endpoint", endpoint)
        .maybeSingle();
      if (dupErr) throw dupErr;
      if (dup) {
        if (String((dup as any).user_id || "") !== String(auth.userId)) {
          return NextResponse.json({ ok: false, error: "이미 다른 사용자의 구독으로 등록된 주소입니다." }, { status: 409 });
        }
        await sb.from("push_subscriptions").delete().eq("id", (dup as any).id).eq("user_id", auth.userId);
      }
    }

    const { error } = await sb
      .from("push_subscriptions")
      .update({ endpoint, p256dh, auth: authKey })
      .eq("id", (old as any).id)
      .eq("user_id", auth.userId);
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("push resubscribe error:", e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || "failed" }, { status: 500 });
  }
}
