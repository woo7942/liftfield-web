// lib/pushRecipients.ts
// ─────────────────────────────────────────────────────────────
// 102단계 P2-3 — 푸시 수신자 검증(같은 회사 격리)
//  · 요청에 든 수신자 id 가 하나라도 같은 회사 소속이 아니면 **아무에게도 보내지 않고 403**.
//    (이전에는 타사 id 만 조용히 걸러내고 나머지에게 보냈다 → 부분 발송·타사 id 탐침 가능)
//  · 고장 알림의 '팀원 고르기'도 같은 회사 · 활성 · 미삭제 회원만 허용하며, 하나라도 어긋나면 403.
// ─────────────────────────────────────────────────────────────

type QueryCapableClient = {
  from: (table: string) => any;
};

export type RecipientsCheck =
  | { ok: true; ids: string[] }
  | { ok: false; status: number; error: string };

/** 같은 회사 회원 id 배열만 허용 — 하나라도 타사·없는 id 면 403(발송 0) */
export async function verifyCompanyRecipients(
  sb: QueryCapableClient,
  companyId: string,
  requestedIds: string[]
): Promise<RecipientsCheck> {
  const cid = String(companyId || '').trim();
  const ids = Array.from(new Set((requestedIds || []).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())));
  if (!cid) return { ok: false, status: 403, error: '회사 소속이 확인되지 않아 알림을 보낼 수 없습니다.' };
  if (ids.length === 0) return { ok: false, status: 400, error: '발송 대상이 없습니다.' };

  let data: any[] | null = null;
  let error: any = null;
  try {
    const res = await sb.from('users').select('id').eq('company_id', cid).in('id', ids);
    data = res?.data ?? null;
    error = res?.error ?? null;
  } catch (e: any) {
    console.error('[pushRecipients] 대상 조회 예외:', e?.message || e);
    return { ok: false, status: 500, error: '발송 대상 확인에 실패했습니다.' };
  }
  if (error) {
    console.error('[pushRecipients] 대상 조회 실패:', error);
    return { ok: false, status: 500, error: '발송 대상 확인에 실패했습니다.' };
  }

  const found = new Set((data || []).map((u: any) => String(u?.id ?? '')));
  const foreign = ids.filter((id) => !found.has(id));
  if (foreign.length > 0) {
    return {
      ok: false,
      status: 403,
      error: '발송 권한이 없는 대상자가 포함되어 있습니다. 같은 회사 소속 직원에게만 알림을 보낼 수 있습니다.',
    };
  }
  return { ok: true, ids };
}

export type PickedFaultTarget = { id: string; name: string; team: string; label: string };

export type PickedFaultCheck =
  | { ok: true; targets: PickedFaultTarget[] }
  | { ok: false; status: number; error: string };

/** 고장 알림 '팀원 고르기' — 같은 회사 · 활성 · 미삭제 회원 전원이 확인돼야 통과 */
export async function resolvePickedFaultTargets(
  sb: QueryCapableClient,
  companyId: string,
  pickedIds: string[]
): Promise<PickedFaultCheck> {
  const cid = String(companyId || '').trim();
  const ids = Array.from(new Set((pickedIds || []).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())));
  if (!cid) return { ok: false, status: 403, error: '회사 소속이 확인되지 않아 알림을 보낼 수 없습니다.' };
  if (ids.length === 0) return { ok: false, status: 400, error: '발송 대상이 없습니다.' };

  let data: any[] | null = null;
  let error: any = null;
  try {
    const res = await sb
      .from('users')
      .select('id, name, team, is_active, deleted_at')
      .eq('company_id', cid)
      .in('id', ids);
    data = res?.data ?? null;
    error = res?.error ?? null;
  } catch (e: any) {
    console.error('[pushRecipients] 팀원 조회 예외:', e?.message || e);
    return { ok: false, status: 500, error: '발송 대상 확인에 실패했습니다.' };
  }
  if (error) {
    console.error('[pushRecipients] 팀원 조회 실패:', error);
    return { ok: false, status: 500, error: '발송 대상 확인에 실패했습니다.' };
  }

  const valid = ((data || []) as any[]).filter((u) => u && u.is_active !== false && !u.deleted_at);
  const byId = new Map(valid.map((u) => [String(u.id), u]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    return {
      ok: false,
      status: 403,
      error: '발송 권한이 없는 대상자가 포함되어 있습니다. 같은 회사 소속 직원에게만 알림을 보낼 수 있습니다.',
    };
  }
  const targets: PickedFaultTarget[] = ids.map((id) => {
    const u = byId.get(id);
    return { id, name: String(u?.name || ''), team: String(u?.team || ''), label: '' };
  });
  return { ok: true, targets };
}
