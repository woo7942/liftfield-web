'use client';

// components/expense/ExpModal.tsx
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 영수증 상세 모달 껍데기 (팀원 읽기 전용 · 관리자 승인/반려 공용)
//   · ESC · 배경 클릭 · X 버튼으로 닫힘 · 모바일 뒤로가기(useBackClose) · 배경 스크롤 잠금
//   · 본문(영수증 이미지·정보·버튼)은 각 페이지가 children 으로 넣는다
// ─────────────────────────────────────────────────────────────
import { useEffect } from 'react';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { ExpIcon } from './parts';

export default function ExpModal({
  kicker, title, onClose, children, testId = 'exp-modal', busy = false,
}: {
  kicker: string;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  testId?: string;
  busy?: boolean;
}) {
  const back = useBackClose(true, () => { if (!busy) onClose(); });
  useBodyScrollLock(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  // useBackClose 의 leave() 는 쓰지 않지만(모달만 닫고 페이지 유지) 참조를 유지한다
  void back;

  return (
    <div
      className="modal-ov"
      data-testid={testId}
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="exp-modal-title">
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <div className="modal-kicker">{kicker}</div>
            <h2 className="modal-title" id="exp-modal-title">{title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn modal-x"
            aria-label="닫기"
            data-testid="exp-modal-x"
            disabled={busy}
            onClick={onClose}
          >
            <ExpIcon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
