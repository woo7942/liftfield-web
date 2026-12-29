'use client';

/* 공통 PDF 내보내기 모달(.lf-pdfm-*) 아이콘 — 24 그리드 선 아이콘 */

export type PdfmIconName =
  | 'fileText' | 'fileDown' | 'close' | 'calendar' | 'search' | 'searchEmpty'
  | 'chevron' | 'print' | 'sort' | 'info' | 'check' | 'sheet';

export default function PdfmIcon({ name, size = 20 }: { name: PdfmIconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'fileText':
      return (
        <svg {...common} strokeWidth={1.9}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8" />
          <path d="M8 17h5" />
        </svg>
      );
    case 'fileDown':
      return (
        <svg {...common} strokeWidth={1.9}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M12 12v6" />
          <path d="m9 15 3 3 3-3" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      );
    case 'calendar':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M16 3v4M8 3v4M3 10h18" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common} strokeWidth={2}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.6-3.6" />
        </svg>
      );
    case 'searchEmpty':
      return (
        <svg {...common} strokeWidth={1.7}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.6-3.6" />
          <path d="M8.5 11h5" />
        </svg>
      );
    case 'chevron':
      return (
        <svg {...common} strokeWidth={2.1}>
          <path d="m9 6 6 6-6 6" />
        </svg>
      );
    case 'print':
      return (
        <svg {...common} strokeWidth={1.9}>
          <path d="M6 9V3h12v6" />
          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
          <rect x="6" y="14" width="12" height="8" rx="1" />
        </svg>
      );
    case 'sort':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />
        </svg>
      );
    case 'info':
      return (
        <svg {...common} strokeWidth={1.9}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 8h.01" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common} strokeWidth={2.4}>
          <path d="m5 12 5 5 9-10" />
        </svg>
      );
    case 'sheet':
      return (
        <svg {...common} strokeWidth={1.9}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18M9 4v16" />
        </svg>
      );
    default:
      return null;
  }
}
