'use client';

/* 각종서류 — A4 문서 렌더러 (미리보기 = PDF 출력 동일 컴포넌트) */
import React from 'react';
import { docNoOf } from '@/lib/docs-store';

const chk = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? '—' : v);
const noOf = (d: any) => String(docNoOf(d)).replace(/-+$/, '');

export type Photo = { label: string; src: string; fit?: 'cover' | 'contain'; pos?: string };
export type Doc = any;

function PageFrame({ children, cls }: { children: React.ReactNode; cls?: string }) {
  return (
    <div className={'doc-page ' + (cls || '')}>
      <div className="doc-frame">{children}</div>
    </div>
  );
}

/* 1장 · 표지 */
function CoverPage({ doc, pageNo, total }: { doc: Doc; pageNo: number; total: number }) {
  const dongho = [doc.dong && doc.dong + '동', doc.ho && doc.ho + '호기'].filter(Boolean).join('  /  ');
  const head = [doc.dong && doc.dong + '동', doc.ho && doc.ho + '호기', doc.part].filter(Boolean).join(' ');
  return (
    <PageFrame cls="pg-cover">
      <div className="p1">
        <div className="doc-pbar">{chk(doc.company)}</div>
        <div className="doc-docno">DOC. NO.&nbsp;&nbsp;{noOf(doc)}</div>

        <div className="doc-htitle">사 진 철</div>
        <div className="doc-hen">PHOTO REPORT</div>
        <div className="doc-hrule" />

        <div className="doc-dname">{head || '—'}</div>

        <table className="doc-info">
          <tbody>
            <tr><th>현 장 명</th><td>{chk(doc.site)}</td></tr>
            <tr><th>교체 동/호기</th><td>{dongho || '—'}</td></tr>
            <tr><th>교 체 자 재</th><td>{chk(doc.part)}</td></tr>
            <tr><th>교 체 날 짜</th><td>{chk(doc.date)}</td></tr>
            <tr><th>교 체 사 유</th><td className="wrapcell">{chk(doc.reason)}</td></tr>
          </tbody>
        </table>

        <div className="doc-sign">
          <div className="lb">작 성 자</div>
          <div className="val">{[doc.author, doc.authorTitle].filter(Boolean).join(' ') || '—'}</div>
        </div>

        <div className="doc-pfoot">
          <span>{chk(doc.company)}</span>
          <span>Page {pageNo} / {total}</span>
        </div>
      </div>
    </PageFrame>
  );
}

/* 2장~ · 사진면 (A4 한 장에 4칸, 사진은 칸에 맞춰 자동 조정) */
function PhotoPage({ doc, photos, pageNo, total }: { doc: Doc; photos: Photo[]; pageNo: number; total: number }) {
  return (
    <PageFrame cls="pg-photo">
      <div className="p2">
        <div className="doc-pbar">
          <span>{doc.part ? doc.part + ' 사진철' : '사진철'}</span>
          <span>{chk(doc.date)}</span>
        </div>
        <div className="doc-meta">
          <b>{chk(doc.site)}</b>
          <span>{[doc.dong && doc.dong + '동', doc.ho && doc.ho + '호기'].filter(Boolean).join(' ') || '—'}</span>
        </div>

        <div className={'doc-grid n' + photos.length}>
          {photos.map((p, i) => (
            <figure className="doc-cell" key={i}>
              <figcaption>{chk(p.label)}</figcaption>
              <div className="ph">
                {p.src ? (
                  <img src={p.src} alt="" draggable={false} style={{ objectFit: p.fit || 'cover', objectPosition: p.pos || '50% 50%' }} />
                ) : (
                  <span className="empty">사진 없음</span>
                )}
              </div>
            </figure>
          ))}
        </div>

        <div className="doc-pfoot">
          <span>{chk(doc.company)}</span>
          <span>Page {pageNo} / {total}</span>
        </div>
      </div>
    </PageFrame>
  );
}

/* 고장처리 보고서 · 1장 */
function ReportPage({ doc, pageNo, total }: { doc: Doc; pageNo: number; total: number }) {
  const photos = (doc.photos || []).filter((p: Photo) => p.src);
  return (
    <PageFrame cls="pg-report">
      <div className="p3">
        <div className="doc-pbar">{chk(doc.company)}</div>
        <div className="doc-docno">DOC. NO.&nbsp;&nbsp;{noOf(doc)}</div>

        <div className="doc-rtitle">고 장 처 리 보 고 서</div>
        <div className="doc-hen">FAULT REPORT</div>
        <div className="doc-hrule" />

        <table className="doc-info tight">
          <tbody>
            <tr>
              <th>현 장 명</th><td>{chk(doc.site)}</td>
              <th className="narrow">호 기</th>
              <td>{[doc.dong && doc.dong + '동', doc.ho && doc.ho + '호기'].filter(Boolean).join(' ') || '—'}</td>
            </tr>
            <tr>
              <th>접 수 일 시</th><td>{chk(doc.receivedAt)}</td>
              <th className="narrow">처 리 일 시</th>
              <td>{chk(doc.doneAt)}</td>
            </tr>
          </tbody>
        </table>

        <div className="doc-sec grow-9">
          <h4>1. 고장 증상</h4>
          <p>{chk(doc.symptom)}</p>
        </div>
        <div className="doc-sec grow-8">
          <h4>2. 원인 분석</h4>
          <p>{chk(doc.cause)}</p>
        </div>
        <div className="doc-sec grow-11">
          <h4>3. 조치 내용</h4>
          <p>{chk(doc.action)}</p>
        </div>
        <div className="doc-sec parts">
          <h4>4. 소요 자재</h4>
          <p>{chk(doc.parts)}</p>
        </div>

        {photos.length > 0 && (
          <div className="doc-rstrip">
            {photos.slice(0, 3).map((p: Photo, i: number) => (
              <figure key={i}>
                <figcaption>{chk(p.label)}</figcaption>
                <div className="ph">
                  <img src={p.src} alt="" draggable={false} style={{ objectFit: p.fit || 'cover', objectPosition: p.pos || '50% 50%' }} />
                </div>
              </figure>
            ))}
          </div>
        )}

        <div className="doc-signrow">
          <div className="doc-sign">
            <div className="lb">작 성 자</div>
            <div className="val">{chk(doc.author)}</div>
          </div>
          <div className="doc-sign">
            <div className="lb">확 인 자</div>
            <div className="val">{chk(doc.checker)}</div>
          </div>
        </div>

        <div className="doc-pfoot">
          <span>{chk(doc.company)}</span>
          <span>Page {pageNo} / {total}</span>
        </div>
      </div>
    </PageFrame>
  );
}

const chunk = (arr: any[], n: number) => {
  const out: any[] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out.length ? out : [[]];
};

export function pageCount(doc: Doc) {
  if (!doc) return 1;
  if (doc.type === 'report') return 1;
  return 1 + Math.max(1, chunk(doc.photos || [], 4).length);
}

export default function DocsSheet({ doc, scale = 1 }: { doc: Doc; scale?: number }) {
  if (!doc) return null;
  const total = pageCount(doc);
  const photos: Photo[] = doc.photos || [];
  const pages: React.ReactNode[] = [];

  if (doc.type === 'report') {
    pages.push(<ReportPage key="r" doc={doc} pageNo={1} total={1} />);
  } else {
    pages.push(<CoverPage key="c" doc={doc} pageNo={1} total={total} />);
    chunk(photos, 4).forEach((g, i) => {
      pages.push(<PhotoPage key={'p' + i} doc={doc} photos={g} pageNo={2 + i} total={total} />);
    });
  }

  return (
    <div className="doc-sheet" style={{ ['--s' as any]: scale }}>
      {pages.map((p, i) => (
        <div className="doc-pagewrap" key={i}>{p}</div>
      ))}
    </div>
  );
}

