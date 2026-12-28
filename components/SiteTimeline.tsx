'use client';

// components/SiteTimeline.tsx
// ─────────────────────────────────────────────────────────────
// /team-sites 현장 상세 모달 「이력」 탭 — 6종 기록(고장·점검·검사·자재·견적·일정) 통합 타임라인
//   · 탭을 누를 때 마운트되어 그때만 조회(lazy fetch) — 평소 모달 오픈 속도 무영향
//   · 유형 필터 칩(전체 | 고장 | 점검 | 검사 | 자재 | 견적 | 일정) + 호기 필터(호기가 있을 때만 자동 노출)
//   · 기본 25건 표시 + 「더 보기」 · 로딩 스켈레톤 · 빈 상태 · 부분 실패 안내
//   · 슬레이트 네이비(#2B4257) 톤 통일 — .lf-tl-* (app/globals.css)
// ─────────────────────────────────────────────────────────────

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import {
  loadSiteTimeline,
  TIMELINE_KINDS,
  TIMELINE_KIND_LABEL,
  TIMELINE_PAGE_SIZE,
  formatTimelineYmd,
  formatTimelineHm,
  type TimelineFailure,
  type TimelineItem,
  type TimelineKind,
  type TimelineElevator,
} from '@/lib/siteTimeline';

type KindFilter = 'all' | TimelineKind;

// 호기 칩은 처음 6개만 — 호기가 많은 현장(예: 45대)에서 필터가 타임라인을 가리지 않게 「더 보기」로 펼침
const HOGI_VISIBLE = 6;

export default function SiteTimeline({
  companyId,
  siteId,
  elevators = [],
}: {
  companyId: string;
  siteId: string;
  elevators?: TimelineElevator[];
}) {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [failed, setFailed] = useState<TimelineFailure[]>([]);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [hogiFilter, setHogiFilter] = useState<string>('all');
  const [hogiOpen, setHogiOpen] = useState(false);
  const [limit, setLimit] = useState(TIMELINE_PAGE_SIZE);
  const [reloadKey, setReloadKey] = useState(0);

  // elevators 배열은 렌더마다 새 참조일 수 있어 내용 기준 키로 effect 의존성 관리
  const elevKey = useMemo(
    () => (elevators || []).map(e => `${e.id}:${e.dong || ''}:${e.hogiNo || ''}:${e.installationPlace || ''}`).join('|'),
    [elevators],
  );

  // 현장이 바뀌면 필터 초기화
  useEffect(() => {
    setKindFilter('all');
    setHogiFilter('all');
    setHogiOpen(false);
    setLimit(TIMELINE_PAGE_SIZE);
  }, [siteId]);

  // 필터가 바뀌면 25건부터 다시
  useEffect(() => {
    setLimit(TIMELINE_PAGE_SIZE);
  }, [kindFilter, hogiFilter]);

  useEffect(() => {
    let cancelled = false;
    if (!companyId || !siteId) {
      setItems([]);
      setFailed([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    (async () => {
      try {
        const res = await loadSiteTimeline(supabase as any, companyId, siteId, elevators);
        if (cancelled) return;
        setItems(res.items);
        setFailed(res.failed);
      } catch (e: any) {
        if (cancelled) return;
        setItems([]);
        setFailed(TIMELINE_KINDS.map(k => ({
          kind: k,
          label: TIMELINE_KIND_LABEL[k],
          message: String(e?.message || e || ''),
        })));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // elevators 는 elevKey 로 대표 (내용이 바뀔 때만 재조회)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, siteId, elevKey, reloadKey]);

  // 호기 필터 목록 — 이력에 호기 정보가 있을 때만 노출
  const hogiOptions = useMemo(() => {
    const map = new Map<string, { key: string; label: string }>();
    items.forEach(it => {
      if (it.hogiKey && it.hogi) map.set(it.hogiKey, { key: it.hogiKey, label: it.hogi });
    });
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'ko', { numeric: true }));
  }, [items]);

  // 선택한 호기가 새 목록에 없으면 전체로 복귀
  useEffect(() => {
    if (hogiFilter !== 'all' && !hogiOptions.some(o => o.key === hogiFilter)) setHogiFilter('all');
  }, [hogiOptions, hogiFilter]);

  const hogiFiltered = useMemo(
    () => (hogiFilter === 'all' ? items : items.filter(it => it.hogiKey === hogiFilter)),
    [items, hogiFilter],
  );

  const kindCounts = useMemo(() => {
    const c: Record<string, number> = { all: hogiFiltered.length };
    TIMELINE_KINDS.forEach(k => { c[k] = 0; });
    hogiFiltered.forEach(it => { c[it.kind] = (c[it.kind] || 0) + 1; });
    return c;
  }, [hogiFiltered]);

  const filtered = useMemo(
    () => (kindFilter === 'all' ? hogiFiltered : hogiFiltered.filter(it => it.kind === kindFilter)),
    [hogiFiltered, kindFilter],
  );

  // 접힘 상태에서는 앞 6개 + (선택된 호기가 뒤에 있으면 그 칩도)
  const visibleHogiOptions = useMemo(() => {
    if (hogiOpen || hogiOptions.length <= HOGI_VISIBLE) return hogiOptions;
    const head = hogiOptions.slice(0, HOGI_VISIBLE);
    if (hogiFilter !== 'all' && !head.some(o => o.key === hogiFilter)) {
      const sel = hogiOptions.find(o => o.key === hogiFilter);
      if (sel) return [...head, sel];
    }
    return head;
  }, [hogiOptions, hogiOpen, hogiFilter]);

  const visible = filtered.slice(0, limit);
  const remaining = filtered.length - visible.length;
  const allFailed = failed.length >= TIMELINE_KINDS.length && items.length === 0;
  const rootState = loading ? 'loading' : allFailed ? 'error' : items.length === 0 ? 'empty' : 'ready';
  const filteredBySomething = kindFilter !== 'all' || hogiFilter !== 'all';

  return (
    <section className="lf-tl" data-state={rootState} aria-label="현장 통합 이력" aria-busy={loading}>
      <div className="lf-tl-head">
        <h3 className="lf-tl-headt">현장 통합 이력</h3>
        {!loading && (
          <span className="lf-tl-count">
            <b>{filtered.length}</b>건{filteredBySomething ? ` · 전체 ${items.length}건` : ''}
          </span>
        )}
      </div>

      {loading ? (
        <>
          <span className="lf-tl-loading" role="status">이력을 불러오는 중…</span>
          <div className="lf-tl-skel" aria-hidden="true">
            {[0, 1, 2, 3].map(i => (
              <div key={i} className="lf-tl-sk" style={{ animationDelay: `${i * 0.09}s` }} />
            ))}
          </div>
        </>
      ) : (
        <>
          {failed.length > 0 && (
            <div className="lf-tl-warn" role="status">
              <span className="lf-tl-warnt">
                {allFailed ? '이력을 불러오지 못했어요' : '일부 기록을 불러오지 못했어요'}
                {' · '}{failed.map(f => f.label).join(', ')}
              </span>
              <button type="button" className="lf-tl-retry" onClick={() => setReloadKey(k => k + 1)}>
                다시 시도
              </button>
            </div>
          )}

          {items.length > 0 && (
            <div className="lf-tl-filters">
              <div className="lf-tl-frow" role="group" aria-label="유형 필터">
                <button
                  type="button"
                  className={`lf-tl-chip lf-tl-chip--all${kindFilter === 'all' ? ' on' : ''}`}
                  data-kind="all"
                  aria-pressed={kindFilter === 'all'}
                  onClick={() => setKindFilter('all')}
                >
                  <span className="lf-tl-chipl">전체</span>
                  <span className="lf-tl-chipn">{kindCounts.all}</span>
                </button>
                {TIMELINE_KINDS.map(k => (
                  <button
                    key={k}
                    type="button"
                    className={`lf-tl-chip${kindFilter === k ? ' on' : ''}`}
                    data-kind={k}
                    aria-pressed={kindFilter === k}
                    onClick={() => setKindFilter(k)}
                  >
                    <span className="lf-tl-chipl">{TIMELINE_KIND_LABEL[k]}</span>
                    <span className="lf-tl-chipn">{kindCounts[k] || 0}</span>
                  </button>
                ))}
              </div>

              {hogiOptions.length > 0 && (
                <div className="lf-tl-frow lf-tl-frow--hogi" role="group" aria-label="호기 필터">
                  <span className="lf-tl-flabel">호기</span>
                  <button
                    type="button"
                    className={`lf-tl-chip lf-tl-chip--hogi${hogiFilter === 'all' ? ' on' : ''}`}
                    data-hogi="all"
                    aria-pressed={hogiFilter === 'all'}
                    onClick={() => setHogiFilter('all')}
                  >
                    <span className="lf-tl-chipl">전체 호기</span>
                  </button>
                  {visibleHogiOptions.map(o => (
                    <button
                      key={o.key}
                      type="button"
                      className={`lf-tl-chip lf-tl-chip--hogi${hogiFilter === o.key ? ' on' : ''}`}
                      data-hogi={o.key}
                      aria-pressed={hogiFilter === o.key}
                      onClick={() => setHogiFilter(o.key)}
                    >
                      <span className="lf-tl-chipl">{o.label}</span>
                    </button>
                  ))}
                  {hogiOptions.length > HOGI_VISIBLE && (
                    <button
                      type="button"
                      className="lf-tl-chip lf-tl-chip--more-hogi"
                      data-hogi-toggle="1"
                      aria-expanded={hogiOpen}
                      onClick={() => setHogiOpen(v => !v)}
                    >
                      <span className="lf-tl-chipl">{hogiOpen ? '호기 접기' : `호기 더 보기 +${hogiOptions.length - HOGI_VISIBLE}`}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {!allFailed && filtered.length === 0 ? (
            <div className="lf-tl-empty">
              <span className="lf-tl-emptyic" aria-hidden="true">🗂️</span>
              <p>{items.length === 0 ? '기록된 이력이 없어요' : '선택한 조건의 기록이 없어요'}</p>
            </div>
          ) : (
            <>
              {visible.length > 0 && (
                <ol className="lf-tl-list">
                  {visible.map(it => {
                    const hm = it.hasTime ? formatTimelineHm(it.date) : '';
                    return (
                      <li key={it.id} className="lf-tl-item" data-kind={it.kind} data-tone={it.badgeTone}>
                        <div className="lf-tl-rail" aria-hidden="true"><span className="lf-tl-dot" /></div>
                        <div className="lf-tl-card">
                          <div className="lf-tl-meta">
                            <span className="lf-tl-date">{formatTimelineYmd(it.date)}</span>
                            {hm && <span className="lf-tl-time">{hm}</span>}
                            <span className={`lf-tl-kind k-${it.kind}`}>{TIMELINE_KIND_LABEL[it.kind]}</span>
                            <span className={`lf-tl-badge t-${it.badgeTone}`}>{it.badge}</span>
                          </div>
                          <div className="lf-tl-title">{it.title}</div>
                          {it.subtitle && <div className="lf-tl-sub">{it.subtitle}</div>}
                          {it.href && (
                            <Link className="lf-tl-link" href={it.href} prefetch={false}>
                              해당 화면 보기 <span aria-hidden="true">→</span>
                            </Link>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
              {remaining > 0 && (
                <button
                  type="button"
                  className="lf-tl-more"
                  onClick={() => setLimit(l => l + TIMELINE_PAGE_SIZE)}
                >
                  더 보기 <span className="lf-tl-more-n">남은 {remaining}건</span>
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
