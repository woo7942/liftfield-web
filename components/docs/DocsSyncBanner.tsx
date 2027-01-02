'use client';

/* 96단계 — 각종서류 서버 동기화 이관 안내 배너
   · 로그인했는데 이 기기에만 저장된 서류가 있으면 보여 준다.
   · 버튼: 내 PC 저장본 → 서버로 올리기 (id 로 중복 방지 · 로컬 저장본은 지우지 않는다) */
import React from 'react';

export default function DocsSyncBanner({
  count, busy, progress, onMigrate,
}: {
  count: number;
  busy?: boolean;
  progress?: string;
  onMigrate: () => void;
}) {
  if (!count) return null;
  return (
    <div className="syncbar" role="status" data-testid="docs-syncbar">
      <span className="syncbar-tx">
        <b>이 기기에만 저장된 서류 {count}건</b>이 있어요. 로그인한 계정의 서버로 올리면 폰·PC 어디서나 같은 서류를 볼 수 있어요.{' '}
        <span>기존 이 PC 저장본은 그대로 남습니다.</span>
      </span>
      <button type="button" className="syncbar-btn" onClick={onMigrate} disabled={!!busy} data-testid="docs-migrate-btn">
        {busy ? (progress || '올리는 중…') : `내 PC 저장본 → 서버로 올리기 (${count}건)`}
      </button>
    </div>
  );
}
