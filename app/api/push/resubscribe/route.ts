// app/api/push/resubscribe/route.ts
// 서비스워커의 pushsubscriptionchange 가 브라우저가 갈아끼운 새 구독을 알려오면
// 기존 endpoint 행(사용자 정보 보존)을 새 endpoint·키로 교체한다.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) || {};
    const oldEndpoint = String(body.oldEndpoint || "").trim();
    const endpoint = String(body.endpoint || "").trim();
    const p256dh = String(body.p256dh || "").trim();
    const auth = String(body.auth || "").trim();
    if (!oldEndpoint || !endpoint || !p256dh || !auth) {
      return NextResponse.json({ ok: false, error: "필수 값 누락" }, { status: 400 });
    }

    const sb = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );

    const { data: old } = await sb
      .from("push_subscriptions")
      .select("id, user_id, company_id, team")
      .eq("endpoint", oldEndpoint)
      .maybeSingle();
    if (!old) return NextResponse.json({ ok: false, error: "기존 구독을 찾지 못함" }, { status: 404 });

    // 새 endpoint 가 이미 다른 행으로 있다면 그 행을 지우고(중복) 기존 사용자 정보로 교체한다.
    if (endpoint !== oldEndpoint) {
      await sb.from("push_subscriptions").delete().eq("endpoint", endpoint);
    }
    const { error } = await sb
      .from("push_subscriptions")
      .update({ endpoint, p256dh, auth })
      .eq("id", old.id);
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("push resubscribe error:", e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || "failed" }, { status: 500 });
  }
}
