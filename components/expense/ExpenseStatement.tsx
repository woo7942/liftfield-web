'use client';

// components/expense/ExpenseStatement.tsx
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 경비 정산서 (81단계 · PDF A안: 브라우저 인쇄 window.print() + A4 @media print)
//   · 화면: 정산서 미리보기 모달 (PC 760px 이상 A4 종이 미리보기 .sheet · 모바일 759px 이하 카드형 .m-doc)
//   · 인쇄/‘PDF로 저장’: @media print 에서는 A4 표(.sheet)만 출력 — @page 여백(12mm 11mm 15mm)과
//     margin box(@bottom-left/@bottom-right)로 러닝 푸터·쪽번호(1 / N)를 페이지마다 반복한다.
//   · 인쇄 전용 루트(#expPrintPortal)는 document.body 로 포털 — 화면에는 숨김, 인쇄에서만 본문(body)을 대신한다.
//   · 미리보기가 열린 동안 document.title 을 ‘경비정산_YYYY-MM_직원_상태’ 로 바꿔 브라우저 ‘PDF로 저장’ 기본 파일명에 쓴다.
//   · 추가 라이브러리 0 · 서버 요청 0 (모든 값은 화면 필터 결과 스냅샷)
// ─────────────────────────────────────────────────────────────
import { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import {
  buildExpenseStatement, catOf, expenseStatementFilename, num, payOf, statementScopeLabel, statusOf, won,
  type ExpenseStatementRow,
} from '@/lib/expense';
import { ExpIcon } from './parts';

export interface ExpenseStatementProps {
  companyName: string;
  /** '2027-01' */
  ym: string;
  /** '2027년 1월' */
  ymLabel: string;
  /** '2027-01-02 11:48' (KST) — 미리보기 연 시점 */
  printedAt: string;
  rows: ExpenseStatementRow[];
  empLabel: string;      // '전체' | '우경주'
  catLabel: string;      // '전체' | '식대'
  statusLabel: string;   // '전체' | '승인대기' | '승인완료' | '반려'
  onClose: () => void;
}

const DOC_BADGE: Record<string, string> = {
  approved: 'b-approved',
  pending: 'b-pending',
  rejected: 'b-rejected',
};

function cssq(s: string): string {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export default function ExpenseStatement({
  companyName, ym, ymLabel, printedAt, rows, empLabel, catLabel, statusLabel, onClose,
}: ExpenseStatementProps) {
  const sum = useMemo(() => buildExpenseStatement(rows), [rows]);
  const scope = statementScopeLabel(empLabel, catLabel, statusLabel);
  const filterLine = `${companyName} · ${ymLabel} · ${scope} · ${rows.length}건`;
  const filename = expenseStatementFilename(ym, empLabel === '전체' ? '전체직원' : empLabel, catLabel, statusLabel);

  // ── 인쇄 페이지 규칙 (@page 여백 + 러닝 푸터·쪽번호 margin box) ──
  const pageCss = useMemo(() => {
    const left = `LiftField · ${companyName} · ${ymLabel} 경비 정산서`;
    const right = `${scope} · 출력 ${printedAt} (KST) · `;
    return '@page { size: A4; margin: 12mm 11mm 15mm 11mm;' +
      ` @bottom-left { content: "${cssq(left)}"; font-size: 7.4pt; font-weight: 700; color: #64748B; letter-spacing: .01em; }` +
      ` @bottom-right { content: "${cssq(right)}" counter(page) " / " counter(pages); font-size: 7.4pt; font-weight: 700; color: #64748B; }` +
      ' }';
  }, [companyName, ymLabel, scope, printedAt]);

  // 모달: 배경 스크롤 잠금 · ESC · 모바일 뒤로가기 닫기
  useBodyScrollLock(true);
  const back = useBackClose(true, onClose);
  void back;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 인쇄 스타일 주입 · 인쇄 격리(body.exp-print-on) · 문서 제목(기본 PDF 파일명)
  useEffect(() => {
    const prevTitle = document.title;
    document.title = filename.replace(/\.pdf$/i, '');
    document.body.classList.add('exp-print-on');
    let el = document.getElementById('expPrintStyle') as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement('style');
      el.id = 'expPrintStyle';
      document.head.appendChild(el);
    }
    el.textContent = pageCss;
    return () => {
      document.title = prevTitle;
      document.body.classList.remove('exp-print-on');
      try { el?.remove(); } catch { /* noop */ }
    };
  }, [filename, pageCss]);

  const badgeCls = (st: string) => DOC_BADGE[st] || 'b-pending';
  const stLabel = (st: string) => statusOf(st).label;

  // ── A4 정산서 (.sheet) — 화면 미리보기 + 인쇄 공용 ──
  const sheet = (
    <>
      <header className="doc-head">
        <div className="doc-brand">
          <PageTitleLogo size={32} className="doc-logo" />
          <div className="doc-brandtxt"><b>LiftField</b><span>{companyName}</span></div>
        </div>
        <div className="doc-titlewrap">
          <div className="doc-title">경비 정산서</div>
          <div className="doc-period">{ymLabel}</div>
        </div>
      </header>
      <div className="doc-meta">
        <span><b>정산 범위</b> {scope}</span>
        <span><b>출력</b> {printedAt} (KST)</span>
      </div>
      <section className="doc-sum">
        <div className="ds-total">
          <span className="ds-lbl">합계 금액</span>
          <b>{won(sum.total)}</b>
          <em>총 {rows.length}건</em>
        </div>
        <div className="ds-block">
          <h4>상태별</h4>
          <ul>
            <li><i className="ds-dot c-ok" /><span className="ds-name">승인완료</span><span className="ds-n">{sum.approvedN}건</span><b>{won(sum.approvedAmt)}</b></li>
            <li><i className="ds-dot c-warn" /><span className="ds-name">승인대기</span><span className="ds-n">{sum.pendingN}건</span><b>{won(sum.pendingAmt)}</b></li>
            <li><i className="ds-dot c-rej" /><span className="ds-name">반려</span><span className="ds-n">{sum.rejectedN}건</span><b>{won(sum.rejectedAmt)}</b></li>
          </ul>
        </div>
        <div className="ds-block">
          <h4>결제수단별 소계</h4>
          <ul>
            <li><span className="ds-name">법인카드</span><b>{won(sum.corp)}</b></li>
            <li><span className="ds-name">개인카드</span><b>{won(sum.personal)}</b></li>
            <li><span className="ds-name">현금</span><b>{won(sum.cash)}</b></li>
          </ul>
        </div>
      </section>
      <table className="doc-table">
        <colgroup>
          <col style={{ width: '12%' }} /><col style={{ width: '11%' }} /><col style={{ width: '11%' }} />
          <col style={{ width: '10%' }} /><col style={{ width: '30%' }} /><col style={{ width: '11%' }} /><col style={{ width: '15%' }} />
        </colgroup>
        <thead>
          <tr>
            <th>사용일</th><th>직원명</th><th>항목</th><th>결제수단</th><th>내용</th><th>상태</th><th className="ta-r">금액</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.spent_on}-${i}`}>
              <td className="dt-date">{r.spent_on}</td>
              <td><span className="dt-name">{r.user_name || '이름 없음'}</span><span className="dt-sub">{r.team || ''}</span></td>
              <td>{catOf(r.category).label}</td>
              <td>{payOf(r.pay_method).label}</td>
              <td><b>{r.memo || catOf(r.category).label}</b><span className="dt-sub">{r.site_name || '현장 연결 없음'}</span></td>
              <td><span className={`dt-badge ${badgeCls(r.status)}`}>{stLabel(r.status)}</span></td>
              <td className="ta-r dt-amt">{num(r.amount)}</td>
            </tr>
          ))}
          <tr className="dt-total-row">
            <td colSpan={6}>합계 · {rows.length}건</td>
            <td className="ta-r dt-tot-a">{won(sum.total)}</td>
          </tr>
        </tbody>
      </table>
      <p className="doc-note">
        ※ 이 정산서는 위 <b>정산 범위</b>(화면 필터 결과) 기준으로 집계했습니다. 금액 단위는 원(₩)입니다.<br />
        LiftField 경비·영수증 청구 애드온 · {printedAt} (KST) 기준 자동 생성 · 회사 내부 정산용
      </p>
    </>
  );

  // ── 모바일 문서 카드 (.m-doc) — 화면 전용, 인쇄에는 A4 표가 나간다 ──
  const mobileDoc = (
    <>
      <header className="md-head">
        <div className="md-brand">
          <PageTitleLogo size={28} className="doc-logo" />
          <div><b>LiftField</b><span>{companyName}</span></div>
        </div>
        <span className="md-period">{ymLabel}</span>
      </header>
      <h2 className="md-title">경비 정산서</h2>
      <p className="md-meta"><b>정산 범위</b> {scope}<br /><b>출력</b> {printedAt} (KST)</p>
      <section className="md-total">
        <span className="mt-lbl">합계 금액</span>
        <div className="mt-val"><b>{won(sum.total)}</b><em>총 {rows.length}건</em></div>
        <div className="md-chips">
          <span className="md-chip b-approved">승인완료 {sum.approvedN}건 · {won(sum.approvedAmt)}</span>
          <span className="md-chip b-pending">승인대기 {sum.pendingN}건 · {won(sum.pendingAmt)}</span>
          <span className="md-chip b-rejected">반려 {sum.rejectedN}건 · {won(sum.rejectedAmt)}</span>
        </div>
        <div className="md-pay">
          <div><span>법인카드</span><b>{won(sum.corp)}</b></div>
          <div><span>개인카드</span><b>{won(sum.personal)}</b></div>
          <div><span>현금</span><b>{won(sum.cash)}</b></div>
        </div>
      </section>
      <ul className="md-list">
        {rows.map((r, i) => (
          <li className="md-item" key={`${r.spent_on}-${i}`}>
            <div className="mdi-top">
              <span className="mdi-date">{r.spent_on}</span>
              <span className={`dt-badge ${badgeCls(r.status)}`}>{stLabel(r.status)}</span>
            </div>
            <div className="mdi-who">
              <b>{r.user_name || '이름 없음'}</b>
              <span>{[r.team || '', catOf(r.category).label, payOf(r.pay_method).label].filter(Boolean).join(' · ')}</span>
            </div>
            <p className="mdi-memo">{r.memo || catOf(r.category).label}</p>
            <span className="mdi-site">{r.site_name || '현장 연결 없음'}</span>
            <div className="mdi-bot"><span>금액</span><b>{won(r.amount)}</b></div>
          </li>
        ))}
      </ul>
      <div className="md-total-row"><span>합계 · {rows.length}건</span><b>{won(sum.total)}</b></div>
      <p className="md-note">
        ※ 위 정산 범위(화면 필터 결과) 기준으로 집계했습니다. 금액 단위는 원(₩).<br />
        LiftField 경비·영수증 청구 애드온 · {printedAt} (KST) 기준 자동 생성 · 회사 내부 정산용
      </p>
      <p className="md-note" style={{ marginTop: 6 }}>인쇄 / PDF로 저장하면 이 내용이 A4 표 형식 정산서로 저장됩니다.</p>
    </>
  );

  const printBtn = (testId: string, extraClass = '') => (
    <button type="button" className={`pv-print${extraClass}`} data-testid={testId} onClick={() => window.print()}>
      <ExpIcon name="download" size={15} />
      <span className="pp-full">인쇄 / PDF로 저장</span>
      <span className="pp-short">PDF로 저장</span>
    </button>
  );

  return (
    <>
      <div className="pv-modal" id="pvModal" role="dialog" aria-modal="true" aria-label="정산서 미리보기" data-testid="exp-pdf-modal">
        <div className="pv-bar">
          <div className="pv-bar-l">
            <span className="pv-badge"><ExpIcon name="files" size={14} />정산서 미리보기</span>
            <span className="pv-filter" data-testid="exp-pdf-filter">{filterLine}</span>
          </div>
          <div className="pv-bar-r">
            {printBtn('exp-pdf-print')}
            <button type="button" className="pv-close" data-testid="exp-pdf-close" onClick={onClose}>닫기</button>
          </div>
        </div>
        <div className="pv-body" data-testid="exp-pdf-body">
          <article className="sheet pv-sheet" id="pvSheet" data-testid="exp-pdf-sheet">{sheet}</article>
          <article className="m-doc" id="pvMobile" data-testid="exp-pdf-mobile">{mobileDoc}</article>
        </div>
        <div className="pv-footbar">
          {printBtn('exp-pdf-print-m')}
          <button type="button" className="pv-close" data-testid="exp-pdf-close-m" onClick={onClose}>닫기</button>
        </div>
      </div>

      {typeof document !== 'undefined' && createPortal(
        <div className="lf-exp exp-print-portal" id="expPrintPortal" aria-hidden="true">
          <article className="sheet" id="expPrintRoot">{sheet}</article>
        </div>,
        document.body,
      )}
    </>
  );
}
