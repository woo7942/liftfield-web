// lib/useBackClose.ts
"use client";

// ─────────────────────────────────────────────────────────────────────────
//  모바일(안드로이드) 뒤로가기로 모달·시트·라이트박스 닫기 — 공용 훅
//
//  원리
//   · open 이 false→true : URL 은 그대로인 더미 히스토리 엔트리 1개를 push
//                          (Next 16 App Router 호환을 위해 pushState 2인자 — URL 인자 생략)
//   · 사용자 뒤로가기     : popstate 가 오면 맨 위 레이어 1개만 onClose() 호출
//                          (브라우저가 이미 back 을 했으므로 추가 history.back() 금지)
//   · 프로그램으로 닫기   : 이펙트 정리에서 history.go(-k) 로 더미 엔트리를 깔끔히 제거
//                          (한 커밋에서 여러 개가 닫히면 go(-k) 한 번으로 처리)
//   · 레이어는 모듈 레벨 LIFO 스택 → 중첩 모달(상세→확인 등)에서 맨 위 1개만 닫힌다
//
//  가드
//   · popped        : popstate 로 이미 빠진 레이어는 다시 history.back() 하지 않는다
//   · pendingGo     : 우리가 부른 history.go(-k) 의 popstate 는 닫지 않고 동기화만
//   · queued        : history.go(-k) 가 진행 중일 때 새 레이어 push 는 popstate 후로 미룸
//                     (모달→모달 교체: 상세 닫기 + 수정 열기 같은 커밋)
//   · held / rAF    : onClose 가 busy/saving 때문에 무시되면 더미를 다시 쌓아 페이지 이탈 방지
//   · 언마운트 구분 : 페이지 이탈·리다이렉트로 컴포넌트가 사라질 때는 history.go 를 부르지 않는다
//   · replaceState  : 현재 더미 엔트리의 상태를 다른 코드가 replaceState(null, …) 로 덮어써
//                     __lfBack 태그가 지워져도 "landed 태그가 없으면 위 레이어 모두 닫기" 로 동작
// ─────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef } from "react";

export type BackCloseControls = {
  /** 페이지 이동(router.replace)으로 닫을 때: 히스토리 되돌림 없이 레이어만 해제 */
  leave: () => void;
};

const KEY = "__lfBack";

type Layer = {
  id: number;
  close: () => void;
  /** 스택에 살아 있는(뒤로가기로 닫을 대상) 레이어인가 */
  active: boolean;
  /** 사용자 뒤로가기로 이미 히스토리에서 빠졌는가 */
  popped: boolean;
  /** leave()/언마운트 — history.go 없이 버린 레이어인가 */
  neutralized: boolean;
  /** 훅의 이펙트가 아직 살아 있는가(컴포넌트가 열린 채 마운트 중) */
  held: boolean;
};

let seq = 0;
const stack: Layer[] = [];     // 열린 순서(아래→위)
const entries: number[] = [];  // 더미 엔트리가 실제로 남아 있는 레이어 id(쌓인 순서, 끝=현재 엔트리)
const queued: number[] = [];   // history.go(-k) 완료 후로 미뤄 둔 push 대기 id
let pendingGo = 0;             // 우리가 부른 history.go(-k) 의 popstate 대기
let listening = false;

function pushEntry(id: number) {
  // Next 16 App Router 는 pushState 를 패치한다.
  // · URL 인자(3번째)를 주지 않아 라우터 액션(ACTION_RESTORE)이 일어나지 않게 한다
  // · data 에 __NA 를 직접 넣지 않는다 — Next 가 현재 엔트리의 __NA·__PRIVATE_NEXTJS_INTERNALS_TREE 를 복사해 준다
  window.history.pushState({ [KEY]: id }, "");
  entries.push(id);
}

function sync() {
  if (pendingGo > 0) return; // history.go 진행 중 → popstate 가 오면 다시 sync
  const activeIds = new Set<number>();
  for (const l of stack) if (l.active) activeIds.add(l.id);

  // 꼬리의 "활성 레이어가 없는" 더미 엔트리 개수 → 한 번의 traversal 로 제거
  let k = 0;
  for (let i = entries.length - 1; i >= 0 && !activeIds.has(entries[i]); i--) k++;
  if (k > 0) {
    entries.length -= k;
    pendingGo = k;
    window.history.go(-k);
    return;
  }

  // 대기 중인 push 실행(교체·StrictMode 이중 이펙트 대응)
  while (queued.length) {
    const id = queued.shift()!;
    const l = stack.find((x) => x.id === id);
    if (l && l.active && !l.popped && !l.neutralized) pushEntry(id);
  }
}

/** 저장 중(busy) 가드로 닫기가 거부돼 컴포넌트가 여전히 열려 있으면 더미를 다시 쌓는다 */
function rearmIfHeld(layer: Layer) {
  // 이중 rAF: React 가 닫힘을 커밋하고 이펙트 정리(held=false)를 끝낸 뒤에 판정한다
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (layer.held && !layer.active && !layer.neutralized) {
        layer.popped = false;
        layer.active = true;
        stack.push(layer);
        queued.push(layer.id);
        sync();
      }
    });
  });
}

function onPopState(e: PopStateEvent) {
  const st = e.state as Record<string, unknown> | null;
  const landed = st && typeof st === "object" ? (st as Record<string, unknown>)[KEY] : undefined;

  if (pendingGo > 0) {
    // ① 우리가 부른 history.go(-k) 의 결과 → 닫지 말고 동기화만
    pendingGo = 0;
    sync();
    return;
  }

  // ② 사용자 뒤로가기: landed 엔트리 "위"에 있던 레이어를 모두 닫는다(보통 1개)
  while (entries.length && entries[entries.length - 1] !== landed) {
    const id = entries.pop()!;
    const idx = stack.findIndex((l) => l.id === id);
    if (idx < 0) continue;
    const layer = stack[idx];
    if (!layer.active) continue;
    layer.popped = true;
    layer.active = false;
    stack.splice(idx, 1);
    try { layer.close(); } catch { /* noop */ }
    rearmIfHeld(layer);
  }
  sync();
}

function register(close: () => void): Layer {
  const layer: Layer = { id: ++seq, close, active: true, popped: false, neutralized: false, held: true };
  stack.push(layer);
  queued.push(layer.id);
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
  sync();
  return layer;
}

function neutralize(layer: Layer) {
  layer.neutralized = true;
  layer.active = false;
  layer.popped = false;
  const i = stack.indexOf(layer);
  if (i >= 0) stack.splice(i, 1);
  const j = entries.indexOf(layer.id);
  if (j >= 0) entries.splice(j, 1);
  const q = queued.indexOf(layer.id);
  if (q >= 0) queued.splice(q, 1);
}

function release(layer: Layer) {
  layer.held = false;
  layer.active = false;
  const i = stack.indexOf(layer);
  if (i >= 0) stack.splice(i, 1);
  if (layer.popped) return;     // ② 에서 이미 히스토리가 빠졌다
  if (layer.neutralized) {      // leave()/언마운트 — history.go 하지 않음
    const j = entries.indexOf(layer.id);
    if (j >= 0) entries.splice(j, 1);
    return;
  }
  sync();
}

/**
 * open 이 true 인 동안 뒤로가기(popstate) 1회를 onClose 로 소비한다.
 * 컴포넌트가 열려 있는 동안만 마운트되도록 조건부 렌더되는 모달은 useBackClose(true, onClose) 로 쓴다.
 */
export function useBackClose(open: boolean, onClose: () => void): BackCloseControls {
  const closeRef = useRef(onClose);
  // 최신 onClose 를 항상 참조(레이어는 등록 당시 콜백을 잡아 두지 않는다)
  useEffect(() => {
    closeRef.current = onClose;
  });

  const layerRef = useRef<Layer | null>(null);

  // ① 언마운트 전용 이펙트(먼저 선언 → 언마운트 정리 때 ② 보다 먼저 실행)
  useEffect(() => {
    return () => {
      const layer = layerRef.current;
      if (!layer || !layer.held) return;
      // 현재 히스토리 엔트리가 아직 이 레이어의 더미인가?
      //  · 맞다   → 조건부 렌더 모달이 프로그램으로 닫혀 언마운트된 경우 → ② cleanup 의 release 가 정상 정리(go -1)
      //  · 아니다 → 페이지 이동·리다이렉트로 컴포넌트가 사라진 경우(Next 가 새 엔트리를 push/replace 함)
      //             → history.go 를 부르면 이동을 취소하므로 레이어만 버린다
      //  · state 가 null 이면 replaceState(null, …) 로 URL 동기화한 화면(manual 등) → 아직 우리 엔트리
      const st = window.history.state as Record<string, unknown> | null;
      const stillCurrent = !st || (typeof st === "object" && st[KEY] === layer.id);
      if (!stillCurrent) neutralize(layer);
    };
  }, []);

  // ② open 변화 이펙트
  useEffect(() => {
    if (!open) return;
    const layer = register(() => closeRef.current());
    layerRef.current = layer;
    return () => {
      if (layerRef.current === layer) layerRef.current = null;
      release(layer);
    };
  }, [open]);

  const leave = useCallback(() => {
    const layer = layerRef.current;
    if (layer && !layer.neutralized && !layer.popped) neutralize(layer);
  }, []);

  return { leave };
}

export default useBackClose;
