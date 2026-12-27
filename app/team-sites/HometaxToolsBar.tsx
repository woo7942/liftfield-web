'use client';

// app/team-sites/HometaxToolsBar.tsx
// ─────────────────────────────────────────────────────────────────────────
//  /team-sites 관리자 전용 상단 도구 바 — 거래처 엑셀 등록 · 월보수료 일괄 작성
//  · allowed=false(일반 팀원)면 아무것도 렌더하지 않는다 (버튼 0개)
// ─────────────────────────────────────────────────────────────────────────
interface Props {
  /** 관리자(isAdmin)일 때만 true — false면 버튼·안내 전부 비노출 */
  allowed: boolean;
  onOpenImport: () => void;
  onOpenMonthly: () => void;
}

export default function HometaxToolsBar({ allowed, onOpenImport, onOpenMonthly }: Props) {
  if (!allowed) return null;
  return (
    <div className="lf-adm-bar" id="lf-adm-bar" role="region" aria-label="관리자 전용 세금계산서 도구">
      <div className="lf-adm-lead">
        <span className="lf-adm-ico" aria-hidden="true">🧾</span>
        <div className="lf-adm-t">
          <div className="lf-adm-t1">세금계산서 도구 <span className="lf-adm-badge">관리자 전용</span></div>
          <div className="lf-adm-t2">거래처 사업자 정보를 한 번에 채우고 · 월보수료를 홈택스 59열 양식으로 내려받습니다</div>
        </div>
      </div>
      <div className="lf-adm-acts">
        <button type="button" className="lf-adm-btn sec" id="lf-adm-imp" onClick={onOpenImport}>
          <span className="ic" aria-hidden="true">📥</span>거래처 엑셀 등록
        </button>
        <button type="button" className="lf-adm-btn pri" id="lf-adm-mf" onClick={onOpenMonthly}>
          <span className="ic" aria-hidden="true">🧾</span>월보수료 일괄 작성
        </button>
      </div>
    </div>
  );
}
