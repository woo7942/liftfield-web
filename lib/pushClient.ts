// lib/pushClient.ts
// ─────────────────────────────────────────────────────────────
// 웹 푸시 구독 공용 클라이언트 헬퍼 (B안 선행 보수)
//
//  · 로그인한 회사 계정이 앱을 열 때마다 조용히 구독을 보증한다:
//        getSubscription() ?? subscribe()   → push_subscriptions upsert
//    (예전 /fault 전용 코드는 permission==='granted' 면 재구독을 건너뛰어
//     폰을 바꾸거나 브라우저가 구독을 갈아도 영영 안 오는 갭이 있었다.)
//  · 권한이 'default' 일 때는 스스로 묻지 않는다 — 사용자가 [켜기] 같은
//    버튼을 누른 제스처 안에서만 Notification.requestPermission() 을 요청한다.
//  · 권한이 'denied' / 미지원 브라우저면 조용히 상태만 돌려준다.
// ─────────────────────────────────────────────────────────────

import { supabase } from "@/lib/supabase";

export type PushUserInfo = { userId: string; companyId: string; team?: string };

export type PushResult = {
  ok: boolean;
  /** ok=false 인 이유: unsupported | default | denied | error */
  reason?: "unsupported" | "default" | "denied" | "error";
  /** 이번 호출에서 서버(push_subscriptions)에 구독을 저장했는지 */
  saved?: boolean;
  /** 새로 subscribe() 했는지(기존 구독이 없었는지) */
  created?: boolean;
  message?: string;
};

export type PushStatus =
  | "unsupported"
  | "default"
  | "denied"
  | "subscribed"
  | "unsubscribed"
  | "error";

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

export function isPushSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return false;
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return false;
  return true;
}

function vapidKey(): Uint8Array {
  return urlBase64ToUint8Array(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "");
}

async function getRegistration(): Promise<ServiceWorkerRegistration | null> {
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    return reg || (await navigator.serviceWorker.getRegistration("/")) || null;
  } catch (e) {
    // P2-7: 서비스워커 등록 실패도 조용히 사라지지 않게 남긴다
    console.warn("[push] 서비스워커 등록 실패:", e);
    return null;
  }
}

async function upsertSubscription(user: PushUserInfo, sub: PushSubscription): Promise<boolean> {
  try {
    const subJson: any = typeof sub.toJSON === "function" ? sub.toJSON() : sub;
    const endpoint = subJson?.endpoint || (sub as any).endpoint;
    const p256dh = subJson?.keys?.p256dh || (sub as any).getKey?.("p256dh");
    const auth = subJson?.keys?.auth || (sub as any).getKey?.("auth");
    if (!endpoint || !p256dh || !auth) return false;
    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        user_id: user.userId,
        company_id: user.companyId,
        team: user.team || "",
        endpoint,
        p256dh,
        auth,
      },
      { onConflict: "endpoint" }
    );
    if (error) {
      console.warn("[pushClient] 구독 저장 실패", error.message || error);
      return false;
    }
    return true;
  } catch (e: any) {
    console.warn("[pushClient] 구독 저장 예외", e?.message || e);
    return false;
  }
}

/**
 * 조용한 구독 보증 — 앱을 열 때 / 권한이 이미 granted 일 때 호출.
 *  · permission === 'default' 이면 아무것도 묻지 않고 reason:'default' 반환.
 *  · permission === 'granted' 이면 기존 구독을 쓰거나, 없으면 새로 subscribe() 해서 upsert.
 *  · requestPermission:true (사용자 제스처 안에서만!) 이면 default 일 때 권한을 요청한다.
 */
export async function ensurePushSubscription(
  user: PushUserInfo,
  opts: { requestPermission?: boolean } = {}
): Promise<PushResult> {
  if (!user?.userId || !user?.companyId) return { ok: false, reason: "error", message: "사용자 정보 없음" };
  if (!isPushSupported()) return { ok: false, reason: "unsupported" };

  let permission: NotificationPermission = Notification.permission;
  if (permission === "default" && opts.requestPermission) {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = "default";
    }
  }
  if (permission === "default") return { ok: false, reason: "default" };
  if (permission !== "granted") return { ok: false, reason: "denied" };

  try {
    const reg = await getRegistration();
    if (!reg?.pushManager) return { ok: false, reason: "error", message: "서비스워커 준비 실패" };

    let sub = await reg.pushManager.getSubscription();
    let created = false;
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKey() as any,
      });
      created = true;
    }
    if (!sub) return { ok: false, reason: "error", message: "구독 생성 실패" };
    const saved = await upsertSubscription(user, sub);
    return { ok: true, saved, created };
  } catch (e: any) {
    console.warn("[pushClient] 구독 실패", e?.message || e);
    return { ok: false, reason: "error", message: e?.message || String(e) };
  }
}

/** 사용자 제스처([켜기] 버튼 등)에서 권한 요청 + 구독 저장 */
export async function requestPushPermission(user: PushUserInfo): Promise<PushResult> {
  return ensurePushSubscription(user, { requestPermission: true });
}

/** 시트 하단 안내용 현재 기기 푸시 상태 */
export async function getPushStatus(): Promise<PushStatus> {
  if (!isPushSupported()) return "unsupported";
  if (Notification.permission === "default") return "default";
  if (Notification.permission !== "granted") return "denied";
  try {
    const reg = await getRegistration();
    if (!reg?.pushManager) return "error";
    const sub = await reg.pushManager.getSubscription();
    return sub ? "subscribed" : "unsubscribed";
  } catch {
    return "error";
  }
}

/** iOS 여부 + 홈 화면(PWA) 실행 여부 — iPhone 웹 푸시 안내 문구용 */
export function isIOSDevice(): { ios: boolean; standalone: boolean } {
  if (typeof window === "undefined" || typeof navigator === "undefined") return { ios: false, standalone: false };
  const ua = navigator.userAgent || "";
  const ios =
    /iPhone|iPad|iPod/i.test(ua) ||
    ((navigator as any).platform === "MacIntel" && (navigator as any).maxTouchPoints > 1);
  const standalone =
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) ||
    (navigator as any).standalone === true;
  return { ios, standalone };
}
