"use client";

// components/ui/UiFeedbackProvider.tsx
// LiftField P1-1 — 전역 피드백 프로바이더 (Toast · ConfirmSheet · PromptSheet)
//
// 사용법
//   // app/layout.tsx (body 안)
//   <UiFeedbackProvider>{children}</UiFeedbackProvider>
//
//   // 컴포넌트
//   const toast = useToast();
//   toast.success('처리 완료가 저장되었습니다!');
//   toast.error('저장 실패: ' + e.message);
//   toast.info('현장을 선택하세요');
//
//   const confirm = useConfirm();
//   const ok = await confirm({ title: '현장을 삭제할까요?', body: '…', confirmLabel: '삭제', danger: true });
//   if (!ok) return;
//
//   const prompt = usePrompt();
//   const link = await prompt({ title: '아래 링크를 복사하세요', defaultValue: url, readOnly: true });
//
// · 네이티브 alert/confirm/prompt 를 한 줄씩 바꿔 끼울 수 있게 Promise 기반.
// · 토스트: success/info 3초 · error 4.5초 + 닫기 버튼 · 최대 3개 표시.
// · 확인/입력 시트: 동시에 여러 개가 요청되면 큐로 순서대로 표시.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ToastViewport, TOAST_DURATION, TOAST_MAX_VISIBLE, type ToastItem, type ToastTone } from "./Toast";
import ConfirmSheet, { type ConfirmOptions } from "./ConfirmSheet";
import PromptSheet, { type PromptOptions } from "./PromptSheet";
import "./ui-feedback.css";

export type ToastOptions = { duration?: number };

export type ToastApi = {
  success: (message: string, options?: ToastOptions) => number;
  error: (message: string, options?: ToastOptions) => number;
  info: (message: string, options?: ToastOptions) => number;
  /** id 생략 시 현재 토스트 모두 닫기 */
  dismiss: (id?: number) => void;
};

export type ConfirmFn = (options: ConfirmOptions | string) => Promise<boolean>;
export type PromptFn = (options: PromptOptions | string) => Promise<string | null>;

type FeedbackContextValue = {
  toast: ToastApi;
  confirm: ConfirmFn;
  prompt: PromptFn;
};

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

type ConfirmReq = { opts: ConfirmOptions; resolve: (ok: boolean) => void };
type PromptReq = { opts: PromptOptions; resolve: (value: string | null) => void };

export function UiFeedbackProvider({ children }: { children: React.ReactNode }) {
  // ── Toast ────────────────────────────────────────────────────────────
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  const toastTimers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id?: number) => {
    if (id === undefined) {
      toastTimers.current.forEach((t) => clearTimeout(t));
      toastTimers.current.clear();
      setToasts([]);
      return;
    }
    const timer = toastTimers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (tone: ToastTone, message: string, options?: ToastOptions) => {
      const id = ++toastSeq.current;
      const duration = options?.duration ?? TOAST_DURATION[tone];
      setToasts((prev) => {
        const next = [...prev, { id, tone, message, duration }];
        // 오래된 것부터 잘라낸다 (최대 3개)
        const cut = next.length > TOAST_MAX_VISIBLE ? next.slice(next.length - TOAST_MAX_VISIBLE) : next;
        if (cut.length < next.length) {
          for (const dropped of next.slice(0, next.length - TOAST_MAX_VISIBLE)) {
            const t = toastTimers.current.get(dropped.id);
            if (t) {
              clearTimeout(t);
              toastTimers.current.delete(dropped.id);
            }
          }
        }
        return cut;
      });
      const timer = setTimeout(() => {
        toastTimers.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, duration);
      toastTimers.current.set(id, timer);
      return id;
    },
    []
  );

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  const toast = useMemo<ToastApi>(
    () => ({
      success: (message, options) => pushToast("success", message, options),
      error: (message, options) => pushToast("error", message, options),
      info: (message, options) => pushToast("info", message, options),
      dismiss,
    }),
    [pushToast, dismiss]
  );

  // ── Confirm (Promise<boolean>) ───────────────────────────────────────
  const [confirmView, setConfirmView] = useState<{ opts: ConfirmOptions } | null>(null);
  const confirmCur = useRef<ConfirmReq | null>(null);
  const confirmQueue = useRef<ConfirmReq[]>([]);

  const confirm = useCallback<ConfirmFn>((options) => {
    const opts: ConfirmOptions = typeof options === "string" ? { title: options } : options;
    return new Promise<boolean>((resolve) => {
      const req: ConfirmReq = { opts, resolve };
      if (confirmCur.current) {
        confirmQueue.current.push(req);
      } else {
        confirmCur.current = req;
        setConfirmView({ opts });
      }
    });
  }, []);

  const settleConfirm = useCallback((ok: boolean) => {
    const cur = confirmCur.current;
    confirmCur.current = null;
    cur?.resolve(ok);
    const next = confirmQueue.current.shift();
    if (next) {
      confirmCur.current = next;
      setConfirmView({ opts: next.opts });
    } else {
      setConfirmView(null);
    }
  }, []);

  // ── Prompt (Promise<string | null>) ──────────────────────────────────
  const [promptView, setPromptView] = useState<{ opts: PromptOptions } | null>(null);
  const promptCur = useRef<PromptReq | null>(null);
  const promptQueue = useRef<PromptReq[]>([]);

  const prompt = useCallback<PromptFn>((options) => {
    const opts: PromptOptions = typeof options === "string" ? { title: options } : options;
    return new Promise<string | null>((resolve) => {
      const req: PromptReq = { opts, resolve };
      if (promptCur.current) {
        promptQueue.current.push(req);
      } else {
        promptCur.current = req;
        setPromptView({ opts });
      }
    });
  }, []);

  const settlePrompt = useCallback((value: string | null) => {
    const cur = promptCur.current;
    promptCur.current = null;
    cur?.resolve(value);
    const next = promptQueue.current.shift();
    if (next) {
      promptCur.current = next;
      setPromptView({ opts: next.opts });
    } else {
      setPromptView(null);
    }
  }, []);

  const value = useMemo<FeedbackContextValue>(() => ({ toast, confirm, prompt }), [toast, confirm, prompt]);

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
      {confirmView ? (
        <ConfirmSheet
          {...confirmView.opts}
          onConfirm={() => settleConfirm(true)}
          onCancel={() => settleConfirm(false)}
        />
      ) : null}
      {promptView ? (
        <PromptSheet
          {...promptView.opts}
          onConfirm={(v) => settlePrompt(v)}
          onCancel={() => settlePrompt(null)}
        />
      ) : null}
    </FeedbackContext.Provider>
  );
}

function useFeedback(): FeedbackContextValue {
  const ctx = useContext(FeedbackContext);
  if (!ctx) {
    throw new Error("useToast/useConfirm/usePrompt 는 <UiFeedbackProvider> 안에서만 사용할 수 있습니다.");
  }
  return ctx;
}

/** 토스트 — const toast = useToast(); toast.success('저장되었습니다.') */
export function useToast(): ToastApi {
  return useFeedback().toast;
}

/** 확인 시트 — const confirm = useConfirm(); const ok = await confirm({ title, body, confirmLabel, danger }); */
export function useConfirm(): ConfirmFn {
  return useFeedback().confirm;
}

/** 입력/복사 시트 — const prompt = usePrompt(); const v = await prompt({ title, defaultValue, readOnly }); */
export function usePrompt(): PromptFn {
  return useFeedback().prompt;
}

export default UiFeedbackProvider;
