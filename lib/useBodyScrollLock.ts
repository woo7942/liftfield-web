// lib/useBodyScrollLock.ts
"use client";

// ─────────────────────────────────────────────────────────────────────────
//  모달·시트가 열려 있는 동안 뒤 배경 문서(body/html) 스크롤 잠금 — 공용 훅
//
//  Android Chrome / WebView 는 모달 위를 드래그하면 스크롤 체인이 걸려
//  뒤 배경 목록이 같이 움직인다. 열려 있는 동안 body 를
//  position:fixed; top:-scrollY 로 고정하고 html 도 overflow:hidden 으로 잠근다.
//  닫을 때 원래 scrollY 로 정확히 되돌린다.
//
//  · 여러 모달이 겹쳐 열려도 카운트로 1번만 잠그고, 마지막 1개가 닫힐 때 해제
//  · useBackClose(뒤로가기 닫기)와 독립 — 히스토리는 건드리지 않는다
// ─────────────────────────────────────────────────────────────────────────

import { useEffect } from "react";

type Saved = {
  scrollY: number;
  body: { position: string; top: string; left: string; right: string; width: string; overflow: string; paddingRight: string; overscrollBehavior: string };
  html: { overflow: string; overscrollBehavior: string; scrollBehavior: string };
};

let lockCount = 0;
let saved: Saved | null = null;

function lock() {
  const body = document.body;
  const html = document.documentElement;
  const scrollY = window.scrollY || window.pageYOffset || 0;
  // PC 스크롤바가 사라지며 본문이 옆으로 튀지 않게 그 폭만큼 padding-right 보정
  const scrollbarW = Math.max(0, window.innerWidth - html.clientWidth);

  saved = {
    scrollY,
    body: {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
      overscrollBehavior: body.style.overscrollBehavior,
    },
    html: {
      overflow: html.style.overflow,
      overscrollBehavior: html.style.overscrollBehavior,
      scrollBehavior: html.style.scrollBehavior,
    },
  };

  body.style.position = "fixed";
  body.style.top = `-${scrollY}px`;
  body.style.left = "0";
  body.style.right = "0";
  body.style.width = "100%";
  body.style.overflow = "hidden";
  body.style.overscrollBehavior = "none";
  if (scrollbarW > 0) body.style.paddingRight = `${scrollbarW}px`;
  html.style.overflow = "hidden";
  html.style.overscrollBehavior = "none";
}

function unlock() {
  const s = saved;
  saved = null;
  if (!s) return;
  const body = document.body;
  const html = document.documentElement;

  body.style.position = s.body.position;
  body.style.top = s.body.top;
  body.style.left = s.body.left;
  body.style.right = s.body.right;
  body.style.width = s.body.width;
  body.style.overflow = s.body.overflow;
  body.style.paddingRight = s.body.paddingRight;
  body.style.overscrollBehavior = s.body.overscrollBehavior;
  html.style.overflow = s.html.overflow;
  html.style.overscrollBehavior = s.html.overscrollBehavior;

  // 원래 위치로 즉시 복원 (CSS 에 scroll-behavior:smooth 가 있어도 순간이동)
  html.style.scrollBehavior = "auto";
  window.scrollTo(0, s.scrollY);
  html.style.scrollBehavior = s.html.scrollBehavior;
}

/**
 * locked 가 true 인 동안 배경 문서 스크롤을 잠근다.
 * 닫히면(또는 언마운트되면) 잠그기 직전 scrollY 로 되돌린다.
 */
export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked || typeof document === "undefined") return;
    if (lockCount === 0) lock();
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) unlock();
    };
  }, [locked]);
}

export default useBodyScrollLock;
