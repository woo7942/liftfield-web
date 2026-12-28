// lib/pendingDefects.ts
// ─────────────────────────────────────────────────────────────
// 「미대응 검사 지적사항」 집계 — 관리자 미처리 업무 위젯 · /dashboard KPI · /inspect?filter=pending 공용
//
// safety_inspections 의 기존 컬럼만 조회한다 (새 컬럼·테이블·SQL 없음).
//   · 회사(company_id) 안에서 호기별 '가장 최근 검사 결과'(rows[0])가 '합격'이 아닌 호기만 본다.
//   · 그 호기의 지적사항(fail_detail)이 담긴 가장 최근 검사행(failRow)의 status 가 '미대응' 이면
//     아직 아무 항목도 처리하지 않은 지적사항으로 센다.
//     (/inspect 현장 지적사항의 '미처리' 필터와 같은 기준 — 모두 체크하면 status='완료', 일부만 체크하면 '대응중')
//   · 같은 호기의 오래된 검사행에 남은 지적은 세지 않는다 — /inspect 현장 화면도 호기별 최신 검사 기준만 보여준다.
// ─────────────────────────────────────────────────────────────

type Db = { from: (table: string) => any };

export type PendingDefect = {
  id: string;            // safety_inspections 행 id (지적사항이 담긴 failRow)
  site_id: string;
  site_name: string;
  elevator_id: string;
  hogi_no: string;
  elevator_no: string;
  inspct_de: string;     // YYYYMMDD
  inspct_kind_nm: string;
  disp_words: string;    // 호기 최신 검사 결과
  item_count: number;    // 지적 항목 수
  items: any[];
  status: string;        // '미대응'
  updated_at?: string;
};

// 실제 safety_inspections 에 있는 컬럼만 (app/inspect/page.tsx 가 읽고 쓰는 컬럼과 동일)
const COLS = 'id, site_id, site_name, elevator_id, hogi_no, elevator_no, inspct_de, inspct_kind_nm, disp_words, fail_cd, fail_detail, status, updated_at';
const PAGE = 1000;
const ELEV_CHUNK = 80; // URL 길이 제한을 피해 elevator_id in.(...) 를 나눠 조회

export const ymdKey = (v: any) => String(v || '').replace(/[^0-9]/g, '').slice(0, 8);
const failItems = (r: any): any[] => (Array.isArray(r?.fail_detail) ? r.fail_detail : []);

export async function loadPendingDefects(db: Db, companyId: string): Promise<{ data: PendingDefect[]; error: any }> {
  if (!companyId) return { data: [], error: null };

  // 1) 후보 호기 — 회사 안에서 '합격'이 아닌 검사행이 있는 호기 (보통 수십~수백 행)
  const nonPass: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('safety_inspections').select(COLS)
      .eq('company_id', companyId)
      .neq('disp_words', '합격')
      .order('inspct_de', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) return { data: [], error };
    nonPass.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  if (nonPass.length === 0) return { data: [], error: null };

  const elevIds: string[] = Array.from(new Set(nonPass.map((r) => String(r.elevator_id || '')).filter(Boolean)));

  // 2) 후보 호기들의 전체 검사행 (최신 검사 결과 · 지적사항 행 판정용)
  const rowsByElev: Record<string, any[]> = {};
  for (let i = 0; i < elevIds.length; i += ELEV_CHUNK) {
    const chunk = elevIds.slice(i, i + ELEV_CHUNK);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from('safety_inspections').select(COLS)
        .eq('company_id', companyId)
        .in('elevator_id', chunk)
        .order('inspct_de', { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) return { data: [], error };
      (data || []).forEach((r: any) => {
        const k = String(r.elevator_id || '');
        if (!k) return;
        (rowsByElev[k] = rowsByElev[k] || []).push(r);
      });
      if (!data || data.length < PAGE) break;
    }
  }

  // 3) 호기별 판정 — 최신 검사가 '합격'이 아니고, 지적사항이 있는 가장 최근 행이 '미대응'
  const out: PendingDefect[] = [];
  Object.keys(rowsByElev).forEach((eid) => {
    const rows = rowsByElev[eid].slice().sort((a, b) => ymdKey(b.inspct_de).localeCompare(ymdKey(a.inspct_de)));
    const latest = rows[0];
    if (!latest) return;
    if (!latest.disp_words || latest.disp_words === '합격') return;
    const failRow = rows.find((r) => failItems(r).length > 0);
    if (!failRow) return;
    if ((failRow.status || '미대응') !== '미대응') return;
    const items = failItems(failRow);
    out.push({
      id: String(failRow.id),
      site_id: String(failRow.site_id || ''),
      site_name: failRow.site_name || '',
      elevator_id: eid,
      hogi_no: String(failRow.hogi_no || ''),
      elevator_no: failRow.elevator_no || '',
      inspct_de: ymdKey(failRow.inspct_de),
      inspct_kind_nm: failRow.inspct_kind_nm || '',
      disp_words: latest.disp_words || '',
      item_count: items.length,
      items,
      status: failRow.status || '미대응',
      updated_at: failRow.updated_at,
    });
  });
  out.sort((a, b) => (b.inspct_de || '').localeCompare(a.inspct_de || ''));
  return { data: out, error: null };
}
