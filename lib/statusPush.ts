// lib/statusPush.ts
// ─────────────────────────────────────────────────────────────
// 상태 변경 알림(웹 푸시) 공용 클라이언트 헬퍼 — 2단계
//
//  · 관리자가 자재·견적·휴가의 상태를 바꿨을 때 신청자에게 푸시를 보낸다.
//  · recipientIds 에서 빈값·중복·본인(currentUserId)을 제거한 뒤 비면 즉시 끝낸다
//    (관리자가 본인 요청을 처리할 때는 보내지 않는다).
//  · apiFetch 가 로그인 세션의 access_token 을 `Authorization: Bearer ...` 로 실어 보낸다.
//  · 실패해도 상태 저장 자체는 깨지지 않도록 예외를 삼키고 console.warn 만 남긴다.
// ─────────────────────────────────────────────────────────────
import { apiFetch } from '@/lib/apiClient';

export type StatusPushArgs = {
  recipientIds: Array<string | null | undefined>;
  title: string;
  body: string;
  url: string;
  tag?: string;
  currentUserId?: string | null;
};

export async function notifyStatusChange({
  recipientIds,
  title,
  body,
  url,
  tag,
  currentUserId,
}: StatusPushArgs): Promise<void> {
  try {
    const me = (currentUserId || '').trim();
    const userIds = Array.from(
      new Set(
        (recipientIds || [])
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim())
          .filter((v) => !!v && v !== me)
      )
    );
    if (userIds.length === 0) return;
    if (!title || !body || !url) return;

    const res = await apiFetch('/api/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userIds,
        title,
        body,
        url,
        ...(tag ? { tag } : {}),
      }),
    });
    if (!res.ok) {
      console.warn('[statusPush] 푸시 발송 실패', res.status);
    }
  } catch (err) {
    console.warn('[statusPush] 푸시 발송 예외', err);
  }
}
