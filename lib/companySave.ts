// lib/companySave.ts
// ─────────────────────────────────────────────────────────────
// 공급자(회사) 정보 저장 헬퍼 — 홈택스 누락 항목 시트의 companies 저장을 맡는다 (91단계 · P1-2)
//
//  · 예전에는 companies.update(...).eq('id', ...) 라 회사 행이 아직 없으면(신규 가입 직후·개인 워크스페이스)
//    저장에 실패하고 세션 값으로만 엑셀에 들어갔다.
//  · 이제 upsert(onConflict 'id') 로 행이 없으면 만들고 있으면 갱신한다.
//  · 새 컬럼(email·uptae·jongmok·branch_no)이 아직 DB에 없으면(42703) 기존 컬럼만으로 한 번 더 upsert 한다
//    (달라진 점: 재시도도 update 가 아니라 upsert 라 행이 없어도 저장된다).
//  · DB·네트워크 없이 가짜 supabase 로 단위 테스트한다(work/ui-audit/third-party-fix-91/unit_test.js)
// ─────────────────────────────────────────────────────────────

export interface CompanySaveResult {
  /** 최종 저장 성공 여부 */
  ok: boolean;
  /** 저장에 쓴(만든) companies.id — id 를 모르면 '' */
  cid: string;
  /** 새 컬럼이 없어 기존 컬럼만으로 저장했는지(안내 문구용) */
  missingNewColumns: boolean;
}

export interface CompanySaveArgs {
  /** 내 워크스페이스 company_id (users.company_id) */
  companyId?: string | null;
  /** 이미 읽어 둔 companies 행 id (있으면 우선) */
  existingId?: string | null;
  /** 새 컬럼 포함 페이로드 (company_name·ceo_name·biz_no·branch_no·address·uptae·jongmok·email) */
  payload: Record<string, any>;
  /** 새 컬럼이 없을 때 재시도할 기존 컬럼만의 페이로드 */
  legacyPayload: Record<string, any>;
  isMissingColumnError: (error: any) => boolean;
}

export async function saveCompanyRecord(db: any, args: CompanySaveArgs): Promise<CompanySaveResult> {
  const cid = String(args.existingId || args.companyId || '').trim();
  if (!cid) return { ok: false, cid: '', missingNewColumns: false };

  const res = await db.from('companies').upsert({ id: cid, ...args.payload }, { onConflict: 'id' });
  if (!res || !res.error) return { ok: true, cid, missingNewColumns: false };

  if (args.isMissingColumnError(res.error)) {
    const r2 = await db.from('companies').upsert({ id: cid, ...args.legacyPayload }, { onConflict: 'id' });
    if (r2 && !r2.error) return { ok: true, cid, missingNewColumns: true };
    return { ok: false, cid, missingNewColumns: true };
  }
  return { ok: false, cid, missingNewColumns: false };
}
