"use client";

// components/PrefsSync.tsx — 저장된 화면 설정(테마·글자크기)을 DOM에 반영하고 시스템 테마 변화·다른 탭 변경을 동기화
import { useEffect } from "react";
import { initUserPrefs } from "@/lib/userPrefs";

export default function PrefsSync() {
  useEffect(() => {
    return initUserPrefs();
  }, []);
  return null;
}
