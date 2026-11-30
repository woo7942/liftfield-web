'use client';

/* 소견서 — A4 PDF 1장 (html2canvas → jsPDF, 파일명 자동)
   각종서류의 docs-pdf 와 같은 방식이고, 인쇄 루트만 다르다. */
import { safeName, fmtDateKR } from '@/lib/docs-store';

export function opinionFileName(doc: any): string {
  const parts: string[] = [safeName(doc?.site) || '현장'];
  const d = safeName(doc?.dong), h = safeName(doc?.ho);
  if (d && h) parts.push(`${d}동${h}호기`);
  else if (d) parts.push(d + '동');
  else if (h) parts.push(h + '호기');
  parts.push(safeName(doc?.part) || '부품');
  parts.push('소견서');
  if (doc?.date) parts.push(fmtDateKR(doc.date));
  return parts.filter(Boolean).join('_') + '.pdf';
}

export async function exportOpinionPDF(doc: any, key?: string, rootId = 'opinion-printroot'): Promise<string> {
  if (!doc) throw new Error('no-doc');
  const root = document.getElementById(rootId);
  if (!root) throw new Error('no-print-root');

  // React 렌더 대기 — data-opinion 이 대상 부품으로 바뀔 때까지
  const want = String(key || doc.partId || doc.id || '');
  for (let t = 0; t < 60; t++) {
    const wrap = root.querySelector('.doc-pagewrap') as HTMLElement | null;
    if (wrap && (wrap.getAttribute('data-opinion') || '') === want) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const [{ default: html2canvas }, jspdfMod] = await Promise.all([
    import('html2canvas'),
    import('jspdf'),
  ]);
  const jsPDF = (jspdfMod as any).jsPDF || (jspdfMod as any).default?.jsPDF;

  const page = root.querySelector('.doc-page') as HTMLElement | null;
  if (!page) throw new Error('no-page');

  const canvas = await html2canvas(page, {
    scale: 2,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false,
    width: 794,
    height: 1123,
    windowWidth: 794,
    windowHeight: 1123,
  });
  const img = canvas.toDataURL('image/jpeg', 0.94);

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');

  const name = opinionFileName(doc);
  pdf.save(name);
  return name;
}
