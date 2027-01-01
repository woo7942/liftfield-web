'use client';

// components/auth/useAuthToast.ts — 인증 화면(A안) 하단 토스트 상태
//  · AuthShell 의 <div id="lf-auth-toast" role="status" aria-live="polite"> 에 문구를 띄운다
import { useCallback, useEffect, useRef, useState } from 'react';

export function useAuthToast(ms = 3600) {
  const [toast, setToast] = useState('');
  const timer = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(''), ms);
  }, [ms]);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  return { toast, showToast };
}
