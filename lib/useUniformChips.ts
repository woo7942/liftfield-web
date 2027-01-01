'use client';

// lib/useUniformChips.ts
// ─────────────────────────────────────────────────────────────
// 전용 메뉴 애드온(출퇴근 · 경비·영수증 · TBM) 관리자 화면의 필터 칩 폭을 '글자 길이와 무관하게' 칼각으로 맞춘다.
//   · 반환된 ref 를 필터 묶음 래퍼(.filters / .filter-card)에 달면, 그 안의 `.chip` 들 중
//     가장 넓은 칩의 실제 렌더 폭을 재서 CSS 변수 `--chip-w` 로 넣는다.
//   · CSS 쪽은 `.chip { width: var(--chip-w, auto); justify-content: center; }` 한 줄로
//     모든 필터 칸(팀 · 상태 · 항목)이 같은 폭 · 같은 높이로 정렬된다.
//   · 측정은 마운트·deps 변경·창 크기 변경·웹폰트 로드 완료 시점에 한다(레이아웃 관찰 루프 없음).
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef } from 'react';

export function useUniformChips<T extends HTMLElement = HTMLDivElement>(deps: unknown[] = [], selector = '.chip') {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    let alive = true;

    const measure = () => {
      if (!alive) return;
      // ① 고정 폭을 잠시 풀고 각 칩의 '자연 폭'을 잰다
      el.style.removeProperty('--chip-w');
      const chips = Array.from(el.querySelectorAll<HTMLElement>(selector));
      let max = 0;
      for (const c of chips) {
        const w = c.getBoundingClientRect().width;
        if (Number.isFinite(w) && w > max) max = w;
      }
      // ② 가장 넓은 칩에 맞춰 모두 같은 폭으로 고정 (0 이면 아직 안 그려진 것 → 그대로 둠)
      if (max > 0) el.style.setProperty('--chip-w', `${Math.ceil(max)}px`);
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };

    measure();
    // 폰트가 늦게 붙으면 글자 폭이 달라지므로 한 번 더 잰다
    const t1 = window.setTimeout(measure, 60);
    const t2 = window.setTimeout(measure, 320);
    window.addEventListener('resize', schedule);
    try { document.fonts?.ready?.then(() => { if (alive) schedule(); }); } catch { /* noop */ }

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', schedule);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}
