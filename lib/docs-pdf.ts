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

  const name = autoFileName(doc, 'pdf');
  pdf.save(name);
  return name;
}
