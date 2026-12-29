'use client';

/* 각종서류 — A4 PDF 생성 (html2canvas → jsPDF, 파일명 자동) */
import { autoFileName } from '@/lib/docs-store';

export async function exportDocPDF(doc: any, rootId = 'docs-printroot'): Promise<string> {
  if (!doc) throw new Error('no-doc');
  const root = document.getElementById(rootId);
  if (!root) throw new Error('no-print-root');

  // React 렌더 대기
  for (let t = 0; t < 40; t++) {
    if (root.getAttribute('data-doc') === (doc.id || 'tmp')) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const [{ default: html2canvas }, jspdfMod] = await Promise.all([
    import('html2canvas'),
    import('jspdf'),
  ]);
  const jsPDF = (jspdfMod as any).jsPDF || (jspdfMod as any).default?.jsPDF;

  const pages = Array.from(root.querySelectorAll('.doc-pagewrap')) as HTMLElement[];
  if (!pages.length) throw new Error('no-pages');

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });

  /* [lf-docs-metric-fix] html2canvas 는 글자 기준선을 잴 때 원본 문서에 숨은 1×1 이미지를 잠깐 만드는데,
     Tailwind preflight(img{display:block}) 때문에 기준선이 밀려 서명 글자가 밑줄을 관통하고
     사진 번호 배지가 잘렸다. 캡처하는 동안만 그 측정용 이미지를 인라인 baseline 으로 되돌린다.
     (lib/opinion-pdf.ts 의 lf-opinion-metric-fix 와 같은 패턴 · 클래스명은 분리) */
  const metricFix = document.createElement('style');
  metricFix.id = 'lf-docs-metric-fix';
  metricFix.textContent = 'body > div > img[width="1"][height="1"]{display:inline !important;vertical-align:baseline !important;max-width:none !important;width:1px !important;height:1px !important;}';
  document.head.appendChild(metricFix);
  try {
    for (let i = 0; i < pages.length; i++) {
      const canvas = await html2canvas(pages[i], {
        scale: 2.4,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        width: 794,
        height: 1123,
        windowWidth: 794,
        windowHeight: 1123,
      });
      const img = canvas.toDataURL('image/jpeg', 0.92);
      if (i > 0) pdf.addPage();
      pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
  } finally {
    metricFix.remove();
  }

  const name = autoFileName(doc, 'pdf');
  pdf.save(name);
  return name;
}
