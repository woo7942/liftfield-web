'use client';

// components/tbm/TbmModal.tsx
// ─────────────────────────────────────────────────────────────
// 안전교육 · TBM 일지 + 서명 애드온 — 상세 모달 껍데기 (관리자 상세 · 팀원 최근 기록 공용)
//   · ESC · 배경 클릭 · X 버튼으로 닫힘 · 모바일 뒤로가기(useBackClose) · 배경 스크롤 잠금
// ─────────────────────────────────────────────────────────────
import { useEffect } from 'react';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { TbmIcon } from './parts';

export default function TbmModal({
  kicker, title, onClose, children, testId = 'tbm-modal', busy = false,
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

  void back;

  return (
    <div
      className="modal-ov"
      data-testid={testId}
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="tbm-modal-title">
        <div className="mm-head">
          <div style={{ minWidth: 0 }}>
            <div className="mm-kicker">{kicker}</div>
            <h2 className="mm-title" id="tbm-modal-title">{title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn mm-x"
            aria-label="닫기"
            data-testid="tbm-modal-x"
            disabled={busy}
            onClick={onClose}
          >
            <TbmIcon name="close" size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
