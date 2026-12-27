'use client';

// app/team-sites/MonthlyFeeExportModal.tsx
// ─────────────────────────────────────────────────────────────────────────
//  관리자 전용 ② 월보수료 홈택스 59열 일괄 작성
//  · 대상 월 · 작성일자(월말/오늘/지정일) · 영수(01)/청구(02) · 팀 필터 · VAT 포함(기본)/별도
//  · 계약 중 & 월보수료 > 0원 자동 체크 (계약만료 · 0원 자동 제외)
//  · 누락(사업자번호/대표자/이메일) ⚠ 배지 → 자동 해제 + '거래처 엑셀 등록으로 채우기' 이동
//  · 100건/파일 자동 분할 — 홈택스_월보수료_YYYY-MM_1ofN.xlsx (브라우저 생성 · 서버 전송 0건)
// ─────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from 'react';
import { useBackClose } from '@/lib/useBackClose';
import {
  HFX,
  HOMETAX_COLUMN_COUNT,
  HOMETAX_DATA_START_ROW,
  HOMETAX_HEADER_ROW,
  HOMETAX_SHEET_NAME,
  MonthlyFeeOptions,
  MonthlyVatMode,
  buildMonthlyFeeFiles,
  defaultMonthlyItemName,
  downloadMonthlyFeeExcel,
  isValidBuyerTaxId,
  isValidEmail,
  kstTodayYmd,
  monthEndYmdFor,
  monthlyFeeAmounts,
} from '@/lib/hometax-excel';

export interface MonthlyFeeSite {
  id: string;
  name: string;
  address?: string;
  contractStart?: string;
  contractEnd?: string;
  teamName?: string;
  maintenanceFee?: number;
  bizNo?: string;
  bizCeo?: string;
  bizBranchNo?: string;
  bizUptae?: string;
  bizJongmok?: string;
  bizEmail?: string;
}

interface Props {
  /** 관리자 전용 가드 — false면 아무것도 렌더하지 않는다 */
  allowed: boolean;
  company: any | null;
  sites: MonthlyFeeSite[];
  teams: string[];
  /** 현재 팀 필터(없으면 전체) */
  defaultTeam: string;
  onClose: () => void;
  /** 누락 항목을 채우러 ① 거래처 엑셀 등록 모달로 이동 */
  onOpenImport: () => void;
}

const won = (n: number) => Math.round(Number(n) || 0).toLocaleString('ko-KR');
const pad2 = (n: number) => String(n).padStart(2, '0');

function kstNow(): Date {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

function kstTodayDash(): string {
  const k = kstNow();
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())}`;
}

function monthOptions(): { key: string; year: number; month: number; label: string }[] {
  const k = kstNow();
  const y = k.getUTCFullYear();
  const m = k.getUTCMonth() + 1;
  const out: { key: string; year: number; month: number; label: string }[] = [];
  for (let d = -2; d <= 1; d++) {
    const dt = new Date(Date.UTC(y, m - 1 + d, 1));
    const yy = dt.getUTCFullYear();
    const mm = dt.getUTCMonth() + 1;
    out.push({ key: `${yy}-${mm}`, year: yy, month: mm, label: `${yy}년 ${mm}월` });
  }
  return out;
}

function periodLabel(s: MonthlyFeeSite): string {
  if (s.contractStart && s.contractEnd) return `${s.contractStart.slice(0, 10)} ~ ${s.contractEnd.slice(0, 10)}`;
  if (s.contractEnd) return `~ ${s.contractEnd.slice(0, 10)}`;
  return '기간 미입력';
}

function missingOf(s: MonthlyFeeSite): string[] {
  const out: string[] = [];
  if (!isValidBuyerTaxId(s.bizNo)) out.push('사업자번호');
  if (!(s.bizCeo || '').trim()) out.push('대표자');
  if (!isValidEmail(s.bizEmail)) out.push('이메일');
  return out;
}

const LIST_PAGE = 120;

/** /team-sites SiteItem(camelCase) → 홈택스 생성기 입력(sites DB 컬럼 모양) */
function toDbLikeSite(s: MonthlyFeeSite) {
  return {
    id: s.id,
    name: s.name,
    address: s.address || '',
    biz_no: s.bizNo || '',
    biz_ceo: s.bizCeo || '',
    biz_branch_no: s.bizBranchNo || '',
    biz_uptae: s.bizUptae || '',
    biz_jongmok: s.bizJongmok || '',
    biz_email: s.bizEmail || '',
    maintenance_fee: Number(s.maintenanceFee) || 0,
    contract_end: s.contractEnd || '',
  };
}

export default function MonthlyFeeExportModal({
  allowed,
  company,
  sites,
  teams,
  defaultTeam,
  onClose,
  onOpenImport,
}: Props) {
  const months = useMemo(() => monthOptions(), []);
  const nowKey = months[2]?.key || months[0].key; // 현재 달 (d=0)
  const [monthKey, setMonthKey] = useState(nowKey);
  const selectedMonth = months.find((m) => m.key === monthKey) || months[2] || months[0];
  const year = selectedMonth.year;
  const month = selectedMonth.month;

  const [writeMode, setWriteMode] = useState<'monthend' | 'today' | 'custom'>('monthend');
  const [writeCustom, setWriteCustom] = useState(kstTodayDash());
  const [receipt, setReceipt] = useState<'01' | '02'>('02');
  const [teamSel, setTeamSel] = useState(defaultTeam || '전체');
  const [vatMode, setVatMode] = useState<MonthlyVatMode>('included');
  const [itemName, setItemName] = useState(defaultMonthlyItemName(year, month));
  const [itemEdited, setItemEdited] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showPreview, setShowPreview] = useState(false);
  const [visible, setVisible] = useState(LIST_PAGE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState<{ files: { filename: string; count: number }[]; count: number } | null>(null);

  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allowed, busy, onClose]);

  // 모바일 뒤로가기: 생성 중(busy)이 아니면 닫기
  useBackClose(allowed, () => { if (!busy) onClose(); });

  useEffect(() => {
    if (!itemEdited) setItemName(defaultMonthlyItemName(year, month));
  }, [year, month, itemEdited]);

  const monthEndDash = useMemo(() => {
    const ymd = monthEndYmdFor(year, month);
    return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
  }, [year, month]);

  const teamNames = useMemo(() => {
    const set = new Set<string>();
    teams.forEach((t) => { const v = (t || '').trim(); if (v) set.add(v); });
    sites.forEach((s) => { const v = (s.teamName || '').trim(); if (v) set.add(v); });
    return Array.from(set).sort();
  }, [teams, sites]);

  // 계약 중 & 보수료 > 0
  const { eligible, expiredCount, zeroCount, eligibleByTeam, missingAny, noBiz, noCeo, noMail } = useMemo(() => {
    const elig: MonthlyFeeSite[] = [];
    let expired = 0;
    let zero = 0;
    for (const s of sites) {
      const end = (s.contractEnd || '').slice(0, 10);
      const isExpired = !!end && end < monthEndDash;
      const fee = Number(s.maintenanceFee) || 0;
      if (isExpired) expired++;
      if (!isExpired && fee <= 0) zero++;
      if (!isExpired && fee > 0) elig.push(s);
    }
    elig.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko', { numeric: true }));
    const byTeam = teamSel === '전체' ? elig : elig.filter((s) => (s.teamName || '') === teamSel);
    let miss = 0, nb = 0, nc = 0, nm = 0;
    for (const s of byTeam) {
      const m = missingOf(s);
      if (m.length) miss++;
      if (m.includes('사업자번호')) nb++;
      if (m.includes('대표자')) nc++;
      if (m.includes('이메일')) nm++;
    }
    return { eligible: elig, expiredCount: expired, zeroCount: zero, eligibleByTeam: byTeam, missingAny: miss, noBiz: nb, noCeo: nc, noMail: nm };
  }, [sites, monthEndDash, teamSel]);

  const exportableByTeam = useMemo(
    () => eligibleByTeam.filter((s) => missingOf(s).length === 0),
    [eligibleByTeam],
  );
  const exportableKey = exportableByTeam.map((s) => s.id).join('|');

  // 대상 월·팀이 바뀌면 내려받기 가능한 현장 전체를 자동 체크 (누락은 자동 제외)
  useEffect(() => {
    setSelected(new Set(exportableByTeam.map((s) => s.id)));
    setVisible(LIST_PAGE);
    setDownloaded(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthKey, teamSel, exportableKey]);

  useEffect(() => {
    // 팀 필터가 사라진 팀이면 전체로
    if (teamSel !== '전체' && !teamNames.includes(teamSel)) setTeamSel('전체');
  }, [teamNames, teamSel]);

  if (!allowed) return null;

  const writeDate =
    writeMode === 'today'
      ? kstTodayYmd()
      : writeMode === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(writeCustom)
        ? writeCustom.replace(/-/g, '')
        : monthEndYmdFor(year, month);

  const options: MonthlyFeeOptions = {
    year,
    month,
    writeDate,
    receipt,
    vatMode,
    itemName: itemName.trim() || defaultMonthlyItemName(year, month),
  };

  const selectedSites = eligibleByTeam.filter((s) => selected.has(s.id) && missingOf(s).length === 0);

  // 빌드는 다운로드/미리보기와 같은 함수 — 미리보기·합계가 실제 엑셀과 항상 일치
  const built = useMemo(
    () => buildMonthlyFeeFiles({ sites: selectedSites.map(toDbLikeSite), company, options }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedSites.map((s) => s.id).join('|'), company, year, month, writeDate, receipt, vatMode, options.itemName],
  );

  const supplierBlockers = built.blockers.filter((b) => b.startsWith('공급자'));
  const canDownload = selectedSites.length > 0 && supplierBlockers.length === 0 && !busy;
  const allChecked = exportableByTeam.length > 0 && exportableByTeam.every((s) => selected.has(s.id));
  const signCount = Math.ceil(selectedSites.length / 50);

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setDownloaded(null);
  };

  const toggleAll = () => {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(exportableByTeam.map((s) => s.id)));
    setDownloaded(null);
  };

  const handleDownload = () => {
    if (!canDownload) return;
    setBusy(true);
    setError(null);
    try {
      const res = downloadMonthlyFeeExcel({ sites: selectedSites.map(toDbLikeSite), company, options });
      setDownloaded({ files: res.files.map((f) => ({ filename: f.filename, count: f.count })), count: res.count });
    } catch (e: any) {
      setError('엑셀 생성 실패: ' + (e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const previewRows = built.files[0]?.results.slice(0, 12) || [];
  const supplier = {
    name: company?.company_name || company?.name || '',
    ceo: company?.ceo_name || company?.ceo || '',
    bizNo: String(company?.biz_no || '').replace(/\D/g, ''),
    address: company?.address || '',
    uptae: company?.uptae || '',
    jongmok: company?.jongmok || '',
    email: company?.email || '',
  };

  return (
    <div
      className="lf-mo"
      id="lf-mo-mf"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="lf-mo-sheet" role="dialog" aria-modal="true" aria-label="월보수료 홈택스 일괄 작성">
        <div className="lf-mo-head">
          <span className="lf-mo-ic" aria-hidden="true">🧾</span>
          <div className="lf-mo-ht">
            <div className="lf-mo-eyebrow"><i></i>관리자 전용 · 월보수료 세금계산서</div>
            <div className="lf-mo-title">월보수료 홈택스 일괄 작성</div>
            <div className="lf-mo-sub">
              계약 중이고 월보수료가 있는 현장을 모아 <b>홈택스 전자세금계산서 일괄발급 양식(엑셀업로드양식 · 59열 A~BG)</b>으로 내려받습니다 · 엑셀은 브라우저에서만 만들어 서버로 보내지 않습니다
            </div>
          </div>
          <button type="button" className="lf-mo-close" aria-label="닫기(ESC)" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="lf-mo-body">
          <div className="mf-ctl">
            <div className="mf-f">
              <label htmlFor="mf-month">대상 월</label>
              <select id="mf-month" data-testid="mf-month" value={monthKey} onChange={(e) => setMonthKey(e.target.value)} disabled={busy}>
                {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
            </div>
            <div className="mf-f">
              <label htmlFor="mf-date">작성일자</label>
              <select id="mf-date" data-testid="mf-date" value={writeMode} onChange={(e) => setWriteMode(e.target.value as any)} disabled={busy}>
                <option value="monthend">월말 · {monthEndDash}</option>
                <option value="today">오늘 · {kstTodayDash()}</option>
                <option value="custom">지정일…</option>
              </select>
            </div>
            <div className="mf-f">
              <label id="mf-receipt-lb">영수/청구</label>
              <div className="mf-seg" role="radiogroup" aria-labelledby="mf-receipt-lb">
                <button type="button" role="radio" aria-checked={receipt === '01'} className={receipt === '01' ? 'on' : ''} onClick={() => setReceipt('01')} disabled={busy}>영수 01</button>
                <button type="button" role="radio" aria-checked={receipt === '02'} className={receipt === '02' ? 'on' : ''} onClick={() => setReceipt('02')} disabled={busy}>청구 02</button>
              </div>
            </div>
            <div className="mf-f">
              <label htmlFor="mf-team">팀</label>
              <select id="mf-team" data-testid="mf-team" value={teamSel} onChange={(e) => setTeamSel(e.target.value)} disabled={busy}>
                <option value="전체">전체 팀</option>
                {teamNames.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>

          {writeMode === 'custom' && (
            <div className="mf-f mf-customdate">
              <label htmlFor="mf-date-custom">지정일 (작성일자)</label>
              <input id="mf-date-custom" type="date" value={writeCustom} onChange={(e) => setWriteCustom(e.target.value)} disabled={busy} />
            </div>
          )}

          <div className="mf-vat">
            <span className="lb">부가세</span>
            <div className="mf-seg" role="radiogroup" aria-label="VAT 포함 별도">
              <button type="button" role="radio" aria-checked={vatMode === 'included'} data-testid="mf-vat-included" className={vatMode === 'included' ? 'on' : ''} onClick={() => { setVatMode('included'); setDownloaded(null); }} disabled={busy}>VAT 포함</button>
              <button type="button" role="radio" aria-checked={vatMode === 'excluded'} data-testid="mf-vat-excluded" className={vatMode === 'excluded' ? 'on' : ''} onClick={() => { setVatMode('excluded'); setDownloaded(null); }} disabled={busy}>VAT 별도</button>
            </div>
            <span className="mf-hint" data-testid="mf-vat-hint">
              {vatMode === 'included'
                ? <><b>VAT 포함</b> = 월보수료를 부가세 포함 합계금액으로 보고 공급가액 <b>round(합계 ÷ 1.1)</b> · 세액 <b>합계 − 공급가액</b></>
                : <><b>VAT 별도</b> = 월보수료가 공급가액 · 세액 <b>round(공급가액 × 0.1)</b> · 합계 = 공급가액 + 세액</>}
            </span>
          </div>

          <div className="mf-sum">
            <span className="t">자동 선택 <b>{exportableByTeam.length}곳</b> / {teamSel === '전체' ? sites.length : sites.filter((s) => (s.teamName || '') === teamSel).length}곳 — 계약 중 &amp; 월보수료 &gt; 0원</span>
            <span className="ex">제외: 계약만료 {expiredCount}곳 · 월보수료 0원 {zeroCount}곳{missingAny > 0 ? ` · 누락 ${missingAny}곳` : ''}</span>
            <div className="mf-total">
              <span>공급가액<b data-testid="mf-sum-supply">{won(built.supplyTotal)}원</b></span>
              <span>세액<b data-testid="mf-sum-vat">{won(built.vatTotal)}원</b></span>
              <span>합계금액<b data-testid="mf-sum-total">{won(built.totalTotal)}원</b></span>
            </div>
          </div>

          {supplierBlockers.length > 0 && (
            <div className="mf-alert" role="alert" data-testid="mf-supplier-missing">
              <span>⚠ 공급자(우리 회사) 정보가 비어 있어요: <b>{supplierBlockers.join(' · ')}</b> — 회사정보 설정에서 채운 뒤 다시 시도해 주세요</span>
            </div>
          )}

          {/* 데스크톱·태블릿 표 */}
          <div className="mf-tbl">
            <table>
              <colgroup>
                <col style={{ width: 48 }} />
                <col />
                <col className="mf-col-period" style={{ width: 168 }} />
                <col style={{ width: 100 }} />
                <col style={{ width: 112 }} />
                <col className="mf-col-vat" style={{ width: 92 }} />
                <col style={{ width: 136 }} />
              </colgroup>
              <thead>
                <tr>
                  <th style={{ textAlign: 'center' }}>
                    <label className="imp-cbx mf-cbxh">
                      <input type="checkbox" aria-label="내려받기 가능한 현장 전체 선택" checked={allChecked} onChange={toggleAll} disabled={busy || exportableByTeam.length === 0} />
                      <span className="imp-cb" aria-hidden="true">✓</span>
                    </label>
                  </th>
                  <th>현장명<span className="mf-th-sub"> (팀 · 계약기간)</span></th>
                  <th className="mf-col-period">계약기간</th>
                  <th style={{ textAlign: 'right' }}>월보수료</th>
                  <th style={{ textAlign: 'right' }}>공급가액</th>
                  <th className="mf-col-vat" style={{ textAlign: 'right' }}>세액</th>
                  <th>비고</th>
                </tr>
              </thead>
              <tbody>
                {eligibleByTeam.slice(0, visible).map((s) => {
                  const miss = missingOf(s);
                  const a = monthlyFeeAmounts(Number(s.maintenanceFee) || 0, vatMode);
                  const checked = selected.has(s.id) && miss.length === 0;
                  return (
                    <tr key={s.id} data-site-id={s.id} className={checked ? '' : 'off'}>
                      <td style={{ textAlign: 'center' }}>
                        <label className="imp-cbx mf-cbxh">
                          <input
                            type="checkbox"
                            aria-label={`${s.name} 선택`}
                            data-testid={`mf-cb-${s.id}`}
                            checked={checked}
                            disabled={busy || miss.length > 0}
                            onChange={() => toggleOne(s.id)}
                          />
                          <span className="imp-cb" aria-hidden="true">✓</span>
                        </label>
                      </td>
                      <td>
                        <div className="mf-nm">
                          <b>{s.name}</b>
                          <span><i>{s.teamName || '팀 미지정'}</i><i className="mf-nm-per"> · {periodLabel(s)}</i></span>
                        </div>
                      </td>
                      <td className="mf-col-period">{periodLabel(s)}</td>
                      <td style={{ textAlign: 'right' }}>{won(Number(s.maintenanceFee) || 0)}</td>
                      <td style={{ textAlign: 'right' }}>{won(a.supply)}</td>
                      <td className="mf-col-vat" style={{ textAlign: 'right' }}>{won(a.vat)}</td>
                      <td className="mf-td-note">
                        {miss.length > 0
                          ? <span className="mf-badge miss">⚠ {miss.join('·')} 없음</span>
                          : !s.contractEnd
                            ? <span className="mf-badge period">기간 미입력</span>
                            : <span className="mf-badge ok">대상</span>}
                      </td>
                    </tr>
                  );
                })}
                {eligibleByTeam.length === 0 && (
                  <tr><td colSpan={7}><div className="imp-empty">이 조건에 해당하는 현장이 없어요. (대상 월·팀을 바꿔 보세요)</div></td></tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 모바일 카드 목록 */}
          <div className="mf-cards">
            {eligibleByTeam.slice(0, visible).map((s) => {
              const miss = missingOf(s);
              const a = monthlyFeeAmounts(Number(s.maintenanceFee) || 0, vatMode);
              const checked = selected.has(s.id) && miss.length === 0;
              return (
                <div key={s.id} data-site-id={s.id} className={`mf-card${checked ? '' : ' off'}`}>
                  <div className="mf-cbd">
                    <label className="imp-cbx mf-cbxh">
                      <input
                        type="checkbox"
                        aria-label={`${s.name} 선택`}
                        checked={checked}
                        disabled={busy || miss.length > 0}
                        onChange={() => toggleOne(s.id)}
                      />
                      <span className="imp-cb" aria-hidden="true">✓</span>
                    </label>
                  </div>
                  <div className="mf-cmain">
                    <div className="mf-cnm">{s.name}</div>
                    <div className="mf-cmeta">{s.teamName || '팀 미지정'} · {periodLabel(s)}</div>
                    <div className="mf-crow"><span>월보수료</span><b>{won(Number(s.maintenanceFee) || 0)}원</b></div>
                    <div className="mf-crow sub"><span>공급가액 {won(a.supply)}</span><b>세액 {won(a.vat)}</b></div>
                    <div className="mf-cbadge">
                      {miss.length > 0
                        ? <span className="mf-badge miss">⚠ {miss.join('·')} 없음</span>
                        : !s.contractEnd
                          ? <span className="mf-badge period">기간 미입력</span>
                          : <span className="mf-badge ok">대상</span>}
                    </div>
                  </div>
                </div>
              );
            })}
            {eligibleByTeam.length === 0 && <div className="imp-empty">이 조건에 해당하는 현장이 없어요.</div>}
          </div>

          {eligibleByTeam.length > visible && (
            <div className="imp-more">
              <button type="button" className="lf-mo-btn" onClick={() => setVisible((v) => v + LIST_PAGE)}>
                더 보기 ({eligibleByTeam.length - visible}곳 남음)
              </button>
            </div>
          )}

          <div className="mf-tablefoot">
            <span>표시 {Math.min(visible, eligibleByTeam.length)} / {eligibleByTeam.length}곳 (계약 중 &amp; 보수료 &gt; 0)</span>
            <span>선택 <b data-testid="mf-selected-count">{selectedSites.length}곳</b> · 내려받기 가능 <b>{exportableByTeam.length}곳</b> = 대상 {eligibleByTeam.length} − 누락 {missingAny}곳</span>
          </div>

          <div className="mf-opts">
            <div className="mf-item">
              <label htmlFor="mf-item">품목명 (1줄)</label>
              <input
                id="mf-item"
                data-testid="mf-item"
                value={itemName}
                onChange={(e) => { setItemName(e.target.value); setItemEdited(true); }}
                disabled={busy}
              />
              <small>1줄 · 수량 1 · 단가 = 공급가액 · 품목 공급가액·세액 합계는 T열·U열과 자동 일치</small>
            </div>
            <div className="mf-split" data-testid="mf-split-info">
              <b>100건/파일 자동 분할</b>
              <span>{selectedSites.length}건 → <b>{built.files.length}개 파일</b> (100건씩) · 홈택스 1회 전자서명 50건 기준 <b>{signCount}회</b></span>
            </div>
          </div>

          {missingAny > 0 && (
            <div className="mf-alert" data-testid="mf-missing-alert">
              <span>⚠ 누락 <b>{missingAny}곳</b> (사업자번호 {noBiz} · 대표자 {noCeo} · 이메일 {noMail})은 엑셀에 넣을 수 없어 선택에서 빠집니다</span>
              <button type="button" className="b" data-testid="mf-goto-import" onClick={onOpenImport}>📥 거래처 엑셀 등록으로 채우기</button>
            </div>
          )}

          {showPreview && (
            <div className="mf-preview" data-testid="mf-preview">
              <div className="mf-preview-h">
                <b>홈택스 59열 미리보기</b>
                <span>시트 「{HOMETAX_SHEET_NAME}」 · 1~4행 안내문 · {HOMETAX_HEADER_ROW}행 머리글({HOMETAX_COLUMN_COUNT}열 A~BG) · 6행 공백 · {HOMETAX_DATA_START_ROW}행부터 데이터 · 수식 없이 값만</span>
              </div>
              <div className="mf-preview-sup">
                <b>공급자 (A~J)</b> {supplier.name || '(상호 없음)'} · {supplier.ceo || '(대표자 없음)'} · {supplier.bizNo || '(사업자번호 없음)'} · {supplier.address || '(주소 없음)'} · {supplier.uptae || '(업태 없음)'} / {supplier.jongmok || '(종목 없음)'} · {supplier.email || '(이메일 없음)'}
              </div>
              <div className="mf-preview-tbl">
                <table>
                  <thead>
                    <tr>
                      <th>행</th><th>종류 A</th><th>작성일자 B</th><th>등록번호 K</th><th>상호 M</th><th>대표자 N</th><th>주소 O</th><th>업태 P</th><th>종목 Q</th><th>이메일1 R</th><th>공급가액 T</th><th>세액 U</th><th>품목1 X</th><th>수량 Z</th><th>단가 AA</th><th>영수/청구 BG</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((r, i) => {
                      const c = r.row;
                      return (
                        <tr key={r.meta.siteId || i}>
                          <td>{HOMETAX_DATA_START_ROW + i}</td>
                          <td>{c[HFX.TYPE]}</td>
                          <td>{c[HFX.WRITE_DATE]}</td>
                          <td>{c[HFX.BUY_BIZ]}</td>
                          <td>{c[HFX.BUY_NAME]}</td>
                          <td>{c[HFX.BUY_CEO]}</td>
                          <td>{c[HFX.BUY_ADDR]}</td>
                          <td>{c[HFX.BUY_UPTAE]}</td>
                          <td>{c[HFX.BUY_JONGMOK]}</td>
                          <td>{c[HFX.BUY_EMAIL1]}</td>
                          <td>{won(Number(c[HFX.SUPPLY]) || 0)}</td>
                          <td>{won(Number(c[HFX.VAT]) || 0)}</td>
                          <td>{c[HFX.ITEM1 + 1]}</td>
                          <td>{c[HFX.ITEM1 + 3]}</td>
                          <td>{won(Number(c[HFX.ITEM1 + 4]) || 0)}</td>
                          <td>{c[HFX.RECEIPT]}</td>
                        </tr>
                      );
                    })}
                    {previewRows.length === 0 && <tr><td colSpan={16}>선택한 현장이 없어요.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="mf-preview-foot">
                {built.files.length > 1
                  ? `파일 ${built.files.length}개: ${built.files.map((f) => f.filename).join(', ')}`
                  : built.files[0]?.filename ? `파일 1개: ${built.files[0].filename}` : ''}
                {built.count > previewRows.length ? ` · 아래 표는 앞 ${previewRows.length}건만 표시` : ''}
              </div>
            </div>
          )}

          {error && <div className="imp-banner bad" role="alert">{error}</div>}

          {downloaded && (
            <div className="imp-banner ok" role="status" data-testid="mf-downloaded" data-files={downloaded.files.length}>
              ✅ 엑셀 {downloaded.files.length}개 파일을 내려받았어요 — <b>합계 {downloaded.count}건</b> ·{' '}
              {downloaded.files.map((f) => `${f.filename}(${f.count}건)`).join(', ')}
              <div>홈택스 일괄발급에 올려 인증서로 서명해야 발행됩니다. (다운로드 ≠ 발행)</div>
            </div>
          )}
        </div>

        <div className="lf-mo-foot">
          <div className="lf-mo-note">
            <b>{selectedSites.length}건 · {built.files.length}개 파일</b>로 내려받기 · 홈택스 일괄발급에 올려 인증서 서명만 하면 발행 (엑셀 다운로드 ≠ 발행)
          </div>
          <div className="lf-mo-acts">
            <button type="button" className="lf-mo-btn" onClick={onClose} disabled={busy}>닫기</button>
            <button type="button" className="lf-mo-btn" data-testid="mf-preview-btn" aria-pressed={showPreview} onClick={() => setShowPreview((v) => !v)} disabled={busy}>
              {showPreview ? '미리보기 닫기' : '미리보기 (59열)'}
            </button>
            <button type="button" className="lf-mo-btn pri" data-testid="mf-download" onClick={handleDownload} disabled={!canDownload}>
              {busy ? '만드는 중...' : <>홈택스 59열 엑셀 다운로드 <span className="cnt">{selectedSites.length}건 · {built.files.length}파일</span></>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
