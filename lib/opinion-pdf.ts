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

  /* [lf-opinion-a4fix] html2canvas 는 글자 기준선을 잴 때 원본 문서에 숨은 1×1 이미지를 잠깐 만들는데,
     Tailwind preflight(img{display:block}) 때문에 기준선이 밑줄 높이만큼 밀려
     서명 글자가 밑줄을 관통하고 사진 번호 배지가 잘렸다.
     캡처하는 동안만 그 측정용 이미지를 인라인 baseline 으로 되돌린다. */
  const metricFix = document.createElement('style');
  metricFix.id = 'lf-opinion-metric-fix';
  metricFix.textContent = 'body > div > img[width="1"][height="1"]{display:inline !important;vertical-align:baseline !important;max-width:none !important;width:1px !important;height:1px !important;}';
  document.head.appendChild(metricFix);
  let canvas: HTMLCanvasElement;
  try {
    canvas = await html2canvas(page, {
      scale: 2,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
      width: 794,
      height: 1123,
      windowWidth: 794,
      windowHeight: 1123,
    });
  } finally {
    metricFix.remove();
  }
  const img = canvas.toDataURL('image/jpeg', 0.94);

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');

  const name = opinionFileName(doc);
  pdf.save(name);
  return name;
}
