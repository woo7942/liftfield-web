'use client';

/**
 * components/fault/FaultInsight.tsx
 * 고장처리 모달 안 — 에러 분석 요약 (보기 전용 · 퍼센티지 전용)
 *  - 과거 처리기록은 전 회사 공유(fetchCodedFaults 'all') 기준으로 집계하되, 화면에는 원인·처리 비율(%)만 보여줌
 *  - 회사 구분 · 건수 · 호기/과거 사례 원문은 표시하지 않음
 * 자세한 검색은 [에러검색] 메뉴(/error-search)에서
 */

import { useEffect, useMemo, useState } from 'react';
import { analyze, fetchCodedFaults, errorSearchUrl, type FaultRow } from './faultAnalysis';
import { normalizeModel } from './MakerModelPicker';

// 같은 화면에서 모달을 여러 번 열어도 한 번만 불러오기
const cache: Record<string, { at: number; rows: FaultRow[] }> = {};

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

export default function FaultInsight({
  companyId, maker, model, codes, currentId,
}: {
  companyId?: string; maker: string; model: string; codes: string[];
  currentId?: string; siteId?: string; hogiNo?: string;
}) {
  const [rows, setRows] = useState<FaultRow[] | null>(null);
  const hasCode = codes.some((c) => c.trim());

  useEffect(() => {
    if (!companyId || !hasCode) return;
    const c = cache[companyId];
    if (c && Date.now() - c.at < 5 * 60e3) { setRows(c.rows); return; }
    let alive = true;
    fetchCodedFaults(companyId, 'all').then((r) => { cache[companyId] = { at: Date.now(), rows: r }; if (alive) setRows(r); });
    return () => { alive = false; };
  }, [companyId, hasCode]);

  const a = useMemo(() => rows && analyze(rows, { codes, maker, model, excludeId: currentId }),
    [rows, codes.join('|'), maker, model, currentId]);

  if (!hasCode) {
    return (
      <div className="lf-fi lf-fi-empty">
        🔎 에러코드를 입력하면 현장 처리기록의 원인·처리 비율을 보여드려요.
      </div>
    );
  }

  const levelText = a?.level === 1 ? `${maker} ${normalizeModel(model)}` : a?.level === 2 ? `${maker} 전체 모델` : '전체 제조사';
  const codeList = a ? a.wanted : codes.map((c) => c.trim()).filter(Boolean);

  return (
    <section className="lf-fi" aria-label="에러 분석">
      <div className="fi-head">
        <div className="fi-title">
          <span className="fi-t">🔎 에러 분석</span>
          {codeList.length > 0 && (
            <span className="fi-codes">
              {codeList.map((c, i) => <span key={i} className="fi-code">{c}</span>)}
            </span>
          )}
        </div>
        <a href={errorSearchUrl({ maker, model, codes })} target="_blank" rel="noreferrer" className="fi-more">
          에러검색에서 자세히 ↗
        </a>
      </div>

      {!a ? (
        <p className="fi-msg">기록을 불러오는 중...</p>
      ) : a.pool.length === 0 ? (
        <p className="fi-msg">이 에러코드로 처리한 기록이 아직 없어요. 이번 기록이 다음 분석에 쓰여요.</p>
      ) : (
        <div className="fi-body">
          <p className="fi-basis">
            현장 처리 비율
            <span className="fi-sub">{levelText} 기준{a.level === 3 ? ' · 같은 제조사 기록이 부족해 넓혔어요' : ''}</span>
          </p>

          <div className="fi-stats">
            <div className="fi-st">
              <h5>자주 나온 원인</h5>
              {a.causes.length === 0 && <p className="fi-none">기록된 원인이 없어요.</p>}
              {a.causes.slice(0, 3).map((c, i) => {
                const p = pct(c.count, a.pool.length);
                return (
                  <div key={i} className="fi-row">
                    <div className="fi-brow">
                      <span className="fi-tx" title={c.text}>{c.text}</span>
                      <span className="fi-pc">{p}%</span>
                    </div>
                    <div className="fi-bar"><i style={{ width: `${p}%` }} /></div>
                  </div>
                );
              })}
            </div>
            <div className="fi-st act">
              <h5>주로 한 처리</h5>
              {a.actions.length === 0 && <p className="fi-none">기록된 처리가 없어요.</p>}
              {a.actions.slice(0, 3).map((x, i) => {
                const p = pct(x.count, a.pool.length);
                return (
                  <div key={i} className="fi-row">
                    <div className="fi-brow">
                      <span className="fi-tx" title={x.text}>{x.text}</span>
                      <span className="fi-pc">{p}%</span>
                    </div>
                    <div className="fi-bar"><i style={{ width: `${p}%` }} /></div>
                  </div>
                );
              })}
            </div>
          </div>

          {a.pool.length < 3 && <p className="fi-low">표본이 적어 비율은 참고용이에요.</p>}
        </div>
      )}
    </section>
  );
}
