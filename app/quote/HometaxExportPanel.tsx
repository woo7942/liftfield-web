'use client';

// app/quote/HometaxExportPanel.tsx
// ─────────────────────────────────────────────────────────────────────────
//  홈택스 전자세금계산서 일괄발급 엑셀 — 목록 선택 바 · 누락 항목 빠른 입력 시트 · 미리보기/다운로드 확인
//  · 슬레이트 네이비(#2B4257) 통일
//  · 엑셀 파일은 브라우저에서 xlsx 로 바로 생성 (서버 전송 0건)
//  · 다운로드만으로 invoice_issued 를 바꾸지 않는다 — 사용자가 [발행 완료로 표시]를 눌러야 바뀜
// ─────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from 'react';
import { useBackClose } from '@/lib/useBackClose';
import { supabase } from '@/lib/supabase';
import { saveCompanyRecord } from '@/lib/companySave';
import {
  BuyerDraft,
  SupplierDraft,
  HometaxOptions,
  HOMETAX_DEFAULT_OPTIONS,
  HOMETAX_MAX_ROWS_PER_FILE,
  HOMETAX_SHEET_NAME,
  HOMETAX_COLUMN_COUNT,
  HOMETAX_DATA_START_ROW,
  buildHometaxRows,
  downloadHometaxExcel,
  hometaxFileName,
  collectHometaxMissing,
  normalizeBizNo,
  formatBizNo,
  isValidSupplierBizNo,
  isValidBuyerTaxId,
  isValidEmail,
  buyerRequiredMissing,
  buyerRecommendedMissing,
  supplierRequiredMissing,
  supplierRecommendedMissing,
  isMissingColumnError,
} from '@/lib/hometax-excel';

const won = (n: number) => Math.round(Number(n) || 0).toLocaleString('ko-KR');

const XLS_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v11" />
    <path d="m7.5 10 4.5 4.5L16.5 10" />
    <path d="M4.5 19.5h15" />
  </svg>
);

const CHECK_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12.5 4.5 4.5L19 7" />
  </svg>
);

// ══════════════════════════════════════════════════════════════════════════
//  ① 목록 다중 선택 바
// ══════════════════════════════════════════════════════════════════════════
export interface HometaxToolbarProps {
  eligibleCount: number;
  selectedCount: number;
  selectedAmount: number;
  unissuedOnly: boolean;
  onToggleUnissuedOnly: () => void;
  onDownload: () => void;
}

export function HometaxToolbar({
  eligibleCount,
  selectedCount,
  selectedAmount,
  unissuedOnly,
  onToggleUnissuedOnly,
  onDownload,
}: HometaxToolbarProps) {
  return (
    <div className="lf-hx-bar" role="region" aria-label="홈택스 엑셀 일괄발급">
      <span className="lf-hx-ico" aria-hidden="true">{XLS_ICON}</span>
      <div className="lf-hx-bt">
        <div className="lf-hx-bt-title">홈택스 엑셀 일괄발급</div>
        <div className="lf-hx-bt-sub">승인된 견적을 전자세금계산서 일괄발급 양식으로 · 발급은 홈택스에서</div>
      </div>
      <button
        type="button"
        className={`lf-hx-toggle${unissuedOnly ? ' on' : ''}`}
        aria-pressed={unissuedOnly}
        onClick={onToggleUnissuedOnly}
      >
        <span className="box" aria-hidden="true">{unissuedOnly ? CHECK_ICON : null}</span>
        미발행만 <b>{eligibleCount}</b>
      </button>
      <div className="lf-hx-act">
        <div className="lf-hx-sumt">
          <span><b>{selectedCount}건</b> 선택</span>
          <span> · {won(selectedAmount)}원</span>
        </div>
        <button
          type="button"
          className="lf-hx-btn"
          onClick={onDownload}
          disabled={selectedCount === 0}
          aria-label={`홈택스 엑셀 다운로드 ${selectedCount}건`}
        >
          {XLS_ICON}
          홈택스 엑셀 다운로드 <span className="cnt">{selectedCount}</span>
        </button>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
//  ② 누락 항목 빠른 입력 시트 + ③ 미리보기/다운로드 확인
// ══════════════════════════════════════════════════════════════════════════
export interface HometaxExportDialogProps {
  /** 관리자 전용 가드 — false면 시트·미리보기·엑셀 생성을 아예 열지 않는다 */
  allowed: boolean;
  quoteIds: string[];
  quotes: any[];
  company: any | null;
  /** 내 워크스페이스 company_id — companies 행이 아직 없을 때 upsert 로 만들 id (91단계) */
  companyId?: string | null;
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
  onCompanyLocalPatch: (patch: Record<string, any>) => void;
  onSitesLocalPatch: (patch: Record<string, any>) => void;
}

type Step = 'loading' | 'missing' | 'preview';

function OptGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="lf-hxo-optgrp" role="radiogroup" aria-label={label}>
      <span className="lf-hxo-optlabel">{label}</span>
      <div className="lf-hxo-optbtns">{children}</div>
    </div>
  );
}

function OptBtn({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`lf-hxo-radio${on ? ' on' : ''}`}
      onClick={onClick}
    >
      <span className="lf-hxo-dot" aria-hidden="true" />
      {children}
    </button>
  );
}

export function HometaxExportDialog({
  allowed,
  quoteIds,
  quotes,
  company,
  companyId,
  onClose,
  onRefresh,
  onCompanyLocalPatch,
  onSitesLocalPatch,
}: HometaxExportDialogProps) {
  const [step, setStep] = useState<Step>('loading');
  const [buyers, setBuyers] = useState<BuyerDraft[]>([]);
  const [supplier, setSupplier] = useState<SupplierDraft | null>(null);
  const [effectiveSites, setEffectiveSites] = useState<Record<string, any> | null>(null);
  const [companyDraft, setCompanyDraft] = useState<any>(null);
  const [options, setOptions] = useState<HometaxOptions>(HOMETAX_DEFAULT_OPTIONS);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [exportSaved, setExportSaved] = useState<boolean | null>(null);
  const [marking, setMarking] = useState(false);
  const [markedDone, setMarkedDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedQuotes = useMemo(() => {
    const idSet = new Set(quoteIds);
    return quotes.filter((q: any) => idSet.has(q.id));
  }, [quotes, quoteIds]);

  // 시트 열기 시 거래처(현장) 세금계산서 정보 읽기 — 새 컬럼이 없어도 select * 는 그대로 동작
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    (async () => {
      const idSet = new Set(quoteIds);
      const qs = quotes.filter((q: any) => idSet.has(q.id));
      const siteIds = Array.from(new Set(qs.map((q: any) => q.site_id).filter(Boolean)));
      const map: Record<string, any> = {};
      if (siteIds.length) {
        const { data, error } = await supabase.from('sites').select('*').in('id', siteIds);
        if (!error && Array.isArray(data)) {
          data.forEach((s: any) => { if (s?.id) map[String(s.id)] = s; });
        } else if (error && isMissingColumnError(error)) {
          const retry = await supabase
            .from('sites')
            .select('id, name, site_name, address, phone, manager_name, team')
            .in('id', siteIds);
          if (!retry.error && Array.isArray(retry.data)) {
            retry.data.forEach((s: any) => { if (s?.id) map[String(s.id)] = s; });
          }
        }
      }
      if (!alive) return;
      const summary = collectHometaxMissing(qs, map, company);
      setBuyers(summary.buyers);
      setSupplier(summary.supplier);
      setEffectiveSites(map);
      setCompanyDraft({ ...(company || {}) });
      setStep(summary.hasMissing ? 'missing' : 'preview');
    })();
    return () => { alive = false; };
    // 최초 1회만 — 이후 갱신은 시트 안에서 직접 관리한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc 로 닫기 (아래 상세 모달의 Esc 리스너까지 닫히지 않게 캡처 단계에서 멈춘다)
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (!saving) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, saving, allowed]);

  // 모바일 뒤로가기: 저장 중(saving)이 아니면 닫기 (상세 모달 위에 떠 있으면 이 시트만 먼저 닫힘)
  useBackClose(allowed, () => { if (!saving) onClose(); });

  const backdrop = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget && !saving) onClose();
  };

  const updateBuyer = (key: string, field: 'name' | 'bizNo' | 'branchNo' | 'ceo' | 'address' | 'uptae' | 'jongmok' | 'email', value: string) => {
    setBuyers((prev) => prev.map((b) => (b.key === key ? { ...b, [field]: value } : b)));
    setErrors((prev) => { const n = { ...prev }; delete n[`${key}:${field}`]; return n; });
  };

  const updateSupplier = (field: 'name' | 'bizNo' | 'branchNo' | 'ceo' | 'address' | 'uptae' | 'jongmok' | 'email', value: string) => {
    setSupplier((prev) => (prev ? { ...prev, [field]: value } : prev));
    setErrors((prev) => { const n = { ...prev }; delete n[`supplier:${field}`]; return n; });
  };

  // ── 누락 입력 시트: 검증 → DB 저장(실패해도 계속) → 미리보기 ──
  const handleSaveAndPreview = async () => {
    if (!supplier || !effectiveSites) return;
    const errs: Record<string, string> = {};
    if (!supplier.name.trim()) errs['supplier:name'] = '상호를 입력해 주세요';
    if (!isValidSupplierBizNo(supplier.bizNo)) errs['supplier:bizNo'] = '사업자등록번호 10자리를 입력해 주세요';
    if (!supplier.ceo.trim()) errs['supplier:ceo'] = '대표자 성명을 입력해 주세요';
    if (supplier.email.trim() && !isValidEmail(supplier.email)) errs['supplier:email'] = '이메일 형식을 확인해 주세요';
    buyers.forEach((b) => {
      if (!b.name.trim()) errs[`${b.key}:name`] = '상호를 입력해 주세요';
      if (!isValidBuyerTaxId(b.bizNo)) errs[`${b.key}:bizNo`] = '사업자등록번호 10자리(개인은 주민번호 13자리)를 입력해 주세요';
      if (!b.ceo.trim()) errs[`${b.key}:ceo`] = '대표자 성명을 입력해 주세요';
      if (b.email.trim() && !isValidEmail(b.email)) errs[`${b.key}:email`] = '이메일 형식을 확인해 주세요';
    });
    if (Object.keys(errs).length) {
      setErrors(errs);
      setFormError(`입력값을 확인해 주세요 (${Object.keys(errs).length}칸)`);
      return;
    }
    setErrors({});
    setFormError(null);
    setSaving(true);
    let dbFailed = false;
    try {
      const nextSites: Record<string, any> = { ...effectiveSites };
      const siteLocalPatch: Record<string, any> = {};

      // 1) 공급받는자(현장) — 새 컬럼이 없으면(42703) 기존 컬럼만 재시도하고 계속 진행
      for (const b of buyers) {
        const existing = nextSites[b.key] || {};
        const payload: Record<string, any> = {
          biz_no: normalizeBizNo(b.bizNo),
          biz_ceo: b.ceo.trim(),
          biz_branch_no: b.branchNo.trim(),
          biz_uptae: b.uptae.trim(),
          biz_jongmok: b.jongmok.trim(),
          biz_email: b.email.trim(),
        };
        const addr = b.address.trim();
        if (addr && addr !== String(existing.address || '').trim()) payload.address = addr;
        const merged: any = {
          ...existing,
          ...payload,
          site_name: b.name.trim() || existing.site_name || '',
          name: existing.name || b.name.trim() || '',
        };
        siteLocalPatch[b.key] = merged;
        nextSites[b.key] = merged;

        // 이미 같은 값이면 DB 쓰기 생략 (변경된 현장만 저장)
        const changed =
          ['biz_no', 'biz_ceo', 'biz_branch_no', 'biz_uptae', 'biz_jongmok', 'biz_email'].some(
            (k) => String(existing[k] ?? '') !== String(payload[k] ?? ''),
          ) || !!payload.address;

        if (changed && b.siteId && b.key === b.siteId) {
          const { error } = await supabase.from('sites').update(payload).eq('id', b.siteId);
          if (error) {
            dbFailed = true;
            if (isMissingColumnError(error) && payload.address) {
              const r2 = await supabase.from('sites').update({ address: payload.address }).eq('id', b.siteId);
              if (r2.error) dbFailed = true;
            }
          }
        }
      }

      // 2) 공급자(회사)
      const cBase = companyDraft || company || {};
      const cPayloadAll: Record<string, any> = {
        company_name: supplier.name.trim(),
        ceo_name: supplier.ceo.trim(),
        biz_no: normalizeBizNo(supplier.bizNo),
        branch_no: supplier.branchNo.trim(),
        address: supplier.address.trim(),
        uptae: supplier.uptae.trim(),
        jongmok: supplier.jongmok.trim(),
        email: supplier.email.trim(),
      };
      // 행이 있으면 갱신, 없으면 새로 만든다(upsert) — 신규 회사·개인 워크스페이스 첫 입력도 공급자 정보가 DB에 저장된다(91단계)
      const cid = String(cBase?.id || companyId || '').trim();
      const cMerged = cid ? { ...cBase, id: cid, ...cPayloadAll } : { ...cBase, ...cPayloadAll };
      setCompanyDraft(cMerged);
      if (cid) {
        const saved = await saveCompanyRecord(supabase, {
          companyId,
          existingId: cBase?.id,
          payload: cPayloadAll,
          legacyPayload: {
            company_name: cPayloadAll.company_name,
            ceo_name: cPayloadAll.ceo_name,
            biz_no: cPayloadAll.biz_no,
            address: cPayloadAll.address,
          },
          isMissingColumnError,
        });
        if (!saved.ok || saved.missingNewColumns) dbFailed = true;
      } else {
        // 회사 id 자체를 모르면 이번 세션 값으로만 사용
        dbFailed = true;
      }

      // 3) 페이지 상태에도 이번 세션 값 반영 → 미리보기·엑셀에 그대로 사용
      onSitesLocalPatch(siteLocalPatch);
      onCompanyLocalPatch(cMerged);
      setEffectiveSites(nextSites);
      if (dbFailed) {
        setNotice('DB에는 일부 저장하지 못했어요(새 컬럼 미적용). 이번 엑셀에는 입력한 값이 그대로 들어가요.');
      } else {
        setNotice(null);
      }
      setStep('preview');
    } finally {
      setSaving(false);
    }
  };

  const build = useMemo(() => {
    if (step !== 'preview' || !effectiveSites || !companyDraft) return null;
    return buildHometaxRows({
      quotes: selectedQuotes,
      sitesById: effectiveSites,
      company: companyDraft,
      options,
      now: new Date(),
    });
  }, [step, effectiveSites, companyDraft, selectedQuotes, options]);

  // ── 실제 엑셀 다운로드 → 발행대기(invoice_exported_at) 기록 → 확인 배너 ──
  const handleDownload = async () => {
    if (!effectiveSites || !companyDraft || !build) return;
    if (build.blockers.length > 0) {
      setFormError(`필수 항목이 비어 있어요: ${build.blockers.join(', ')}`);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      downloadHometaxExcel({
        quotes: selectedQuotes,
        sitesById: effectiveSites,
        company: companyDraft,
        options,
        now: new Date(),
      });
      setDownloaded(true);
      const nowIso = new Date().toISOString();
      let allOk = true;
      for (const q of selectedQuotes) {
        const { error } = await supabase
          .from('quotes')
          .update({ invoice_exported_at: nowIso })
          .eq('id', q.id);
        if (error) allOk = false;
      }
      setExportSaved(allOk);
      if (allOk) {
        setNotice(null);
        await onRefresh();
      } else {
        setNotice('엑셀 파일은 정상으로 받았어요. 다만 "엑셀 내려받음·발행대기" 표시는 DB 마이그레이션(SQL 실행) 후부터 저장돼요.');
      }
    } catch (e: any) {
      setFormError('엑셀 생성 실패: ' + (e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const handleMarkIssued = async () => {
    if (marking) return;
    setMarking(true);
    const nowIso = new Date().toISOString();
    let failed = 0;
    for (const q of selectedQuotes) {
      const { error } = await supabase
        .from('quotes')
        .update({ invoice_issued: true, invoice_issued_at: nowIso })
        .eq('id', q.id);
      if (error) failed += 1;
    }
    await onRefresh();
    setMarking(false);
    if (failed) {
      setNotice(`${failed}건은 발행 완료로 표시하지 못했어요. 잠시 후 다시 시도해 주세요.`);
      return;
    }
    setNotice(null);
    setMarkedDone(true);
  };

  // ── 관리자 전용 가드: 비관리자는 어떤 상태로 열려도 시트·미리보기·엑셀 생성을 차단 ──
  if (!allowed) return null;

  // ── 로딩 ──
  if (step === 'loading') {
    return (
      <div className="lf-hxo" onClick={backdrop}>
        <div key="loading" className="lf-hxo-sheet" role="dialog" aria-modal="true" aria-label="홈택스 엑셀 일괄발급" onClick={(e) => e.stopPropagation()}>
          <div className="lf-hxo-head">
            <div>
              <div className="lf-hxo-eyebrow"><i />홈택스 엑셀 일괄발급</div>
              <div className="lf-hxo-title">거래처 정보를 확인하고 있어요…</div>
            </div>
            <button type="button" className="lf-hxo-close" aria-label="닫기" onClick={onClose}>✕</button>
          </div>
          <div className="lf-hxo-loading">잠시만 기다려 주세요.</div>
        </div>
      </div>
    );
  }

  // ── 누락 항목 빠른 입력 시트 ──
  if (step === 'missing' && supplier) {
    const sReq = supplierRequiredMissing(supplier);
    const sRec = supplierRecommendedMissing(supplier);
    // 어떤 카드를 보여 줄지는 처음 열었을 때의 누락 여부로 고정 — 입력을 마쳐도 카드가 사라지지 않게
    const missingBuyers = buyers.filter((b) => b.requiredMissing.length > 0 || b.recommendedMissing.length > 0);
    const supplierMissing = supplier.requiredMissing.length > 0 || supplier.recommendedMissing.length > 0;
    const needCount = buyers.filter((b) => buyerRequiredMissing(b).length > 0).length + (sReq.length ? 1 : 0);
    const fldCls = (key: string, base = '') => `${base}${errors[key] ? ' bad' : ''}`.trim();
    return (
      <div className="lf-hxo" onClick={backdrop}>
        <div key="missing" className="lf-hxo-sheet" role="dialog" aria-modal="true" aria-label="홈택스 발행 전 누락 항목 입력" onClick={(e) => e.stopPropagation()}>
          <div className="lf-hxo-head">
            <div>
              <div className="lf-hxo-eyebrow"><i />홈택스 발행 전 확인</div>
              <div className="lf-hxo-title">빠진 거래처 정보를 채워 주세요</div>
              <div className="lf-hxo-sub">
                선택한 {selectedQuotes.length}건 중 {needCount}곳에 홈택스 양식에 필요한 값이 비어 있어요. 한 번 입력하면 다음 발급 때는 그대로 써요.
              </div>
            </div>
            <button type="button" className="lf-hxo-close" aria-label="닫기" onClick={onClose}>✕</button>
          </div>
          <div className="lf-hxo-body">
            {missingBuyers.map((b) => {
              const req = buyerRequiredMissing(b);
              const rec = buyerRecommendedMissing(b);
              return (
                <div className="lf-hxo-card" key={b.key}>
                  <div className="lf-hxo-cardh">
                    <span className="lf-hxo-tag">공급받는자</span>
                    <b>{b.name || '상호 미입력'}</b>
                    {req.length > 0 ? (
                      <span className="lf-hxo-pill">필수 {req.length}칸 비어 있음</span>
                    ) : rec.length > 0 ? (
                      <span className="lf-hxo-pill">권장 {rec.length}칸 비어 있음</span>
                    ) : (
                      <span className="lf-hxo-pill ok">입력 완료</span>
                    )}
                  </div>
                  {req.length > 0 && (
                    <div className="lf-hxo-alert lf-hxo-inline">
                      <span className="chip">{b.name || '거래처'}</span>
                      <span><b>{req.join('·')}</b>이(가) 비어 있어 발급할 수 없어요</span>
                    </div>
                  )}
                  <div className="lf-hxo-grid">
                    <label className="lf-hxo-f">
                      <span>상호 <em className="opt">현장명으로 채움</em></span>
                      <input className={fldCls(`${b.key}:name`, 'prefill')} value={b.name} placeholder="사업자등록증의 상호"
                        onChange={(e) => updateBuyer(b.key, 'name', e.target.value)} />
                      {errors[`${b.key}:name`] && <small className="lf-hxo-err">{errors[`${b.key}:name`]}</small>}
                    </label>
                    <label className="lf-hxo-f">
                      <span>사업자등록번호 <em>필수</em></span>
                      <input className={fldCls(`${b.key}:bizNo`, !b.bizNo ? 'empty' : '')} value={b.bizNo} placeholder="000-00-00000" inputMode="numeric"
                        onChange={(e) => updateBuyer(b.key, 'bizNo', normalizeBizNo(e.target.value))} />
                      {errors[`${b.key}:bizNo`] ? <small className="lf-hxo-err">{errors[`${b.key}:bizNo`]}</small> : <small>숫자 10자리(개인은 주민번호 13자리) · 하이픈 자동 제거</small>}
                    </label>
                    <label className="lf-hxo-f">
                      <span>대표자 성명 <em>필수</em></span>
                      <input className={fldCls(`${b.key}:ceo`, !b.ceo ? 'empty' : '')} value={b.ceo} placeholder="사업자등록증의 대표자"
                        onChange={(e) => updateBuyer(b.key, 'ceo', e.target.value)} />
                      {errors[`${b.key}:ceo`] && <small className="lf-hxo-err">{errors[`${b.key}:ceo`]}</small>}
                    </label>
                    <label className="lf-hxo-f">
                      <span>이메일 <em className="rec">권장</em></span>
                      <input className={fldCls(`${b.key}:email`, !b.email ? 'empty' : '')} value={b.email} placeholder="tax@example.kr" inputMode="email"
                        onChange={(e) => updateBuyer(b.key, 'email', e.target.value)} />
                      {errors[`${b.key}:email`] ? <small className="lf-hxo-err">{errors[`${b.key}:email`]}</small> : <small>국세청 전자세금계산서가 이 주소로 발송돼요</small>}
                    </label>
                    <label className="lf-hxo-f span2">
                      <span>사업장주소 <em className="opt">선택</em></span>
                      <input className="prefill" value={b.address} placeholder="사업자등록증 주소"
                        onChange={(e) => updateBuyer(b.key, 'address', e.target.value)} />
                    </label>
                    <label className="lf-hxo-f">
                      <span>업태 <em className="opt">선택</em></span>
                      <input value={b.uptae} placeholder="예: 부동산" onChange={(e) => updateBuyer(b.key, 'uptae', e.target.value)} />
                    </label>
                    <label className="lf-hxo-f">
                      <span>종목 <em className="opt">선택</em></span>
                      <input value={b.jongmok} placeholder="예: 아파트 관리" onChange={(e) => updateBuyer(b.key, 'jongmok', e.target.value)} />
                    </label>
                  </div>
                </div>
              );
            })}

            {supplierMissing ? (
            <div className="lf-hxo-card lf-hxo-supcard">
              <div className="lf-hxo-cardh">
                <span className="lf-hxo-tag gray">공급자</span>
                <b>{supplier.name || '우리 회사'}</b>
                {sReq.length > 0 ? (
                  <span className="lf-hxo-pill">필수 {sReq.length}칸 비어 있음</span>
                ) : sRec.length > 0 ? (
                  <span className="lf-hxo-pill">권장 {sRec.length}칸 비어 있음</span>
                ) : (
                  <span className="lf-hxo-pill ok">입력 완료</span>
                )}
              </div>
              {sReq.length > 0 && (
                <div className="lf-hxo-alert lf-hxo-inline">
                  <span className="chip">공급자</span>
                  <span><b>{sReq.join('·')}</b>이(가) 비어 있어 발급할 수 없어요</span>
                </div>
              )}
              <div className="lf-hxo-grid">
                <label className="lf-hxo-f">
                  <span>상호 <em>필수</em></span>
                  <input className={fldCls('supplier:name', !supplier.name ? 'empty' : '')} value={supplier.name} placeholder="예: 동성엘리베이터"
                    onChange={(e) => updateSupplier('name', e.target.value)} />
                  {errors['supplier:name'] && <small className="lf-hxo-err">{errors['supplier:name']}</small>}
                </label>
                <label className="lf-hxo-f">
                  <span>대표자 성명 <em>필수</em></span>
                  <input className={fldCls('supplier:ceo', !supplier.ceo ? 'empty' : '')} value={supplier.ceo} placeholder="대표자"
                    onChange={(e) => updateSupplier('ceo', e.target.value)} />
                  {errors['supplier:ceo'] && <small className="lf-hxo-err">{errors['supplier:ceo']}</small>}
                </label>
                <label className="lf-hxo-f">
                  <span>사업자등록번호 <em>필수</em></span>
                  <input className={fldCls('supplier:bizNo', !supplier.bizNo ? 'empty' : '')} value={supplier.bizNo} placeholder="000-00-00000" inputMode="numeric"
                    onChange={(e) => updateSupplier('bizNo', normalizeBizNo(e.target.value))} />
                  {errors['supplier:bizNo'] ? <small className="lf-hxo-err">{errors['supplier:bizNo']}</small> : <small>숫자 10자리 · 하이픈 자동 제거</small>}
                </label>
                <label className="lf-hxo-f">
                  <span>종사업장번호 <em className="opt">선택</em></span>
                  <input value={supplier.branchNo} placeholder="없으면 비움" onChange={(e) => updateSupplier('branchNo', e.target.value)} />
                </label>
                <label className="lf-hxo-f span2">
                  <span>사업장주소 <em className="opt">선택</em></span>
                  <input value={supplier.address} placeholder="사업장 주소" onChange={(e) => updateSupplier('address', e.target.value)} />
                </label>
                <label className="lf-hxo-f">
                  <span>업태 <em className="rec">권장</em></span>
                  <input className={fldCls('supplier:uptae', !supplier.uptae ? 'empty' : '')} value={supplier.uptae} placeholder="예: 승강기 유지관리"
                    onChange={(e) => updateSupplier('uptae', e.target.value)} />
                </label>
                <label className="lf-hxo-f">
                  <span>종목 <em className="rec">권장</em></span>
                  <input className={fldCls('supplier:jongmok', !supplier.jongmok ? 'empty' : '')} value={supplier.jongmok} placeholder="예: 승강기"
                    onChange={(e) => updateSupplier('jongmok', e.target.value)} />
                </label>
                <label className="lf-hxo-f span2">
                  <span>이메일 <em className="rec">권장</em></span>
                  <input className={fldCls('supplier:email', !supplier.email ? 'empty' : '')} value={supplier.email} placeholder="tax@example.kr" inputMode="email"
                    onChange={(e) => updateSupplier('email', e.target.value)} />
                  {errors['supplier:email'] ? <small className="lf-hxo-err">{errors['supplier:email']}</small> : <small>공급자 이메일 — 비어 있어도 홈택스 변환은 가능하지만 채워 두길 권장</small>}
                </label>
              </div>
            </div>
            ) : (
              <div className="lf-hxo-supcard lf-hxo-supmeta" style={{ marginTop: 4, padding: '10px 12px', border: '1px solid #E2E8F0', borderRadius: 12, background: '#fff' }}>
                <span className="lf-hxo-tag gray" style={{ marginRight: 8 }}>공급자</span>
                {supplier.name || '우리 회사'} · {formatBizNo(supplier.bizNo)}{supplier.ceo ? ` · ${supplier.ceo}` : ''} · 입력 완료
              </div>
            )}
            {supplier.bizNo && (
              <div className="lf-hxo-supmeta" style={{ marginTop: 6 }}>
                공급자 {formatBizNo(supplier.bizNo)} · {supplier.ceo || '대표자'} · 선택한 {selectedQuotes.length}건 모두 같은 값
              </div>
            )}
          </div>
          <div className="lf-hxo-foot">
            {formError && <div className="lf-hxo-formerr" role="alert">{formError}</div>}
            <div className="lf-hxo-note">
              <b>필수</b> 사업자등록번호 · 대표자 성명 · 공급가액·세액(견적에서 자동) · <b>권장</b> 이메일 · <b>선택</b> 주소·업태·종목은 비어도 홈택스 변환 가능
            </div>
            <div className="lf-hxo-actions">
              <button type="button" className="lf-hxo-btn" onClick={onClose} disabled={saving}>나중에</button>
              <button type="button" className="lf-hxo-btn pri" onClick={handleSaveAndPreview} disabled={saving}>
                {saving ? '저장 중...' : '저장하고 엑셀 받기'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── 미리보기 + 다운로드 확인 ──
  if (step === 'preview' && build && build.results.length > 0) {
    const ex = build.results[0];
    const exMeta = ex.meta;
    const mergedItem = exMeta.mergedCount > 0 ? exMeta.items[3] : null;
    const filename = hometaxFileName(build.writeDate);
    const receiptLabel = exMeta.receipt === '01' ? '영수(01)' : '청구(02)';
    const hasBlockers = build.blockers.length > 0;
    const setOpt = <K extends keyof HometaxOptions>(k: K, v: HometaxOptions[K]) =>
      setOptions((o) => ({ ...o, [k]: v }));
    const itemWord = options.itemStyle === 'summary' ? '1줄 요약' : '품목 최대 4줄';

    return (
      <div className="lf-hxo" onClick={backdrop}>
        <div key="preview" className="lf-hxo-sheet wide" role="dialog" aria-modal="true" aria-label="생성될 엑셀 미리보기" onClick={(e) => e.stopPropagation()}>
          <div className="lf-hxo-head">
            <div>
              <div className="lf-hxo-eyebrow"><i />홈택스 전자세금계산서 일괄발급 · 엑셀업로드양식</div>
              <div className="lf-hxo-title">생성될 엑셀 미리보기</div>
              <div className="lf-hxo-sub">국세청 홈택스 일괄발급 양식(59열 · A~BG) 그대로 · 5행 머리글 고정, 7행부터 한 줄에 한 장</div>
            </div>
            <button type="button" className="lf-hxo-close" aria-label="닫기" onClick={onClose}>✕</button>
          </div>
          <div className="lf-hxo-body">
            {notice && (
              <div className="lf-hxo-alert" role="status"><span className="chip">안내</span><span>{notice}</span></div>
            )}
            {formError && <div className="lf-hxo-formerr" role="alert">{formError}</div>}

            <div className="lf-hxo-chips">
              <span className="lf-hxo-chip">파일 <b>{filename}</b></span>
              <span className="lf-hxo-chip">시트 <b>{HOMETAX_SHEET_NAME}</b></span>
              <span className="lf-hxo-chip">데이터 <b>{HOMETAX_DATA_START_ROW}행부터</b></span>
              <span className="lf-hxo-chip">열 <b>{HOMETAX_COLUMN_COUNT}개 (A~BG)</b></span>
              <span className="lf-hxo-chip">이번 파일 <b>{build.count}건</b> · {itemWord}</span>
            </div>

            <div className="lf-hxo-groups">
              <div className="lf-hxo-grp"><div className="lt">A–B</div><div className="nm">종류 · 작성일자</div><div className="ds">01 일반 · 02 영세율 / YYYYMMDD</div></div>
              <div className="lf-hxo-grp"><div className="lt">C–J</div><div className="nm">공급자</div><div className="ds">등록번호·종사업장·상호·성명·주소·업태·종목·이메일</div></div>
              <div className="lf-hxo-grp key"><div className="lt">K–S</div><div className="nm">공급받는자</div><div className="ds">등록번호·종사업장·상호·성명·주소·업태·종목·이메일1·2</div></div>
              <div className="lf-hxo-grp"><div className="lt">T–V</div><div className="nm">공급가액·세액·비고</div><div className="ds">품목 합과 일치해야 함</div></div>
              <div className="lf-hxo-grp key"><div className="lt">W–BB</div><div className="nm">품목 1 ~ 4 (4줄 × 8칸)</div><div className="ds">일자·품목·규격·수량·단가·공급가액·세액·품목비고</div></div>
              <div className="lf-hxo-grp"><div className="lt">BC–BG</div><div className="nm">결제 · 영수/청구</div><div className="ds">현금·수표·어음·외상미수금 · 01 영수 / 02 청구</div></div>
            </div>

            {/* 옵션 */}
            <div className="lf-hxo-opts">
              <OptGroup label="금액 기준">
                <OptBtn on={options.amountBasis === 'total'} onClick={() => setOpt('amountBasis', 'total')}>합계금액 기준</OptBtn>
                <OptBtn on={options.amountBasis === 'supply'} onClick={() => setOpt('amountBasis', 'supply')}>견적 공급가액 그대로</OptBtn>
              </OptGroup>
              <OptGroup label="작성일자">
                <OptBtn on={options.dateBasis === 'today'} onClick={() => setOpt('dateBasis', 'today')}>오늘</OptBtn>
                <OptBtn on={options.dateBasis === 'quote'} onClick={() => setOpt('dateBasis', 'quote')}>견적일</OptBtn>
                <OptBtn on={options.dateBasis === 'monthend'} onClick={() => setOpt('dateBasis', 'monthend')}>말일</OptBtn>
              </OptGroup>
              <OptGroup label="영수/청구">
                <OptBtn on={options.receiptMode === 'auto'} onClick={() => setOpt('receiptMode', 'auto')}>자동 (결제확인=영수)</OptBtn>
                <OptBtn on={options.receiptMode === '01'} onClick={() => setOpt('receiptMode', '01')}>영수(01)</OptBtn>
                <OptBtn on={options.receiptMode === '02'} onClick={() => setOpt('receiptMode', '02')}>청구(02)</OptBtn>
              </OptGroup>
              <OptGroup label="품목 방식">
                <OptBtn on={options.itemStyle === 'detail'} onClick={() => setOpt('itemStyle', 'detail')}>상세 최대 4줄</OptBtn>
                <OptBtn on={options.itemStyle === 'summary'} onClick={() => setOpt('itemStyle', 'summary')}>1줄 요약</OptBtn>
              </OptGroup>
            </div>

            <div className="lf-hxo-sec">품목 미리보기 <span>{exMeta.siteName || '거래처'} · {exMeta.title} · 작성일자 {exMeta.writeDate} · {receiptLabel}</span></div>
            <div className="lf-hxo-tbl">
              <table>
                <colgroup><col style={{ width: '30%' }} /><col style={{ width: '9%' }} /><col style={{ width: '8%' }} /><col style={{ width: '13%' }} /><col style={{ width: '15%' }} /><col style={{ width: '13%' }} /></colgroup>
                <thead>
                  <tr>
                    <th><em>X</em>품목</th><th><em>Y</em>규격</th><th style={{ textAlign: 'right' }}><em>Z</em>수량</th>
                    <th style={{ textAlign: 'right' }}><em>AA</em>단가</th><th style={{ textAlign: 'right' }}><em>AB</em>공급가액</th><th style={{ textAlign: 'right' }}><em>AC</em>세액</th>
                  </tr>
                </thead>
                <tbody>
                  {exMeta.items.map((it, i) => (
                    <tr key={i}>
                      <td><em>품목{i + 1}</em>{it.name}</td>
                      <td>{it.spec}</td>
                      <td className="num">{it.qty.toLocaleString('ko-KR')}</td>
                      <td className="num">{won(it.unitPrice)}</td>
                      <td className="num">{won(it.amount)}</td>
                      <td className="num">{won(it.tax)}</td>
                    </tr>
                  ))}
                  <tr className="sum">
                    <td>합계 (T · U열)</td><td /><td /><td />
                    <td className="num">{won(exMeta.supply)}</td>
                    <td className="num">{won(exMeta.vat)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="lf-hxo-warn">
              <span aria-hidden="true">ⓘ</span>
              <div>
                {options.amountBasis === 'total' ? (
                  <>
                    <b>합계금액 기준으로 변환했어요.</b> 견적 합계 {won(exMeta.total)}원(1,000원 미만 절사) → 공급가액 {won(exMeta.supply)} + 세액 {won(exMeta.vat)} = {won(exMeta.supply + exMeta.vat)}원.
                    공급가액+세액이 견적 합계와 항상 일치해요.
                  </>
                ) : (
                  <>
                    <b>견적 공급가액 그대로.</b> 공급가액 {won(exMeta.supply)} + 세액 {won(exMeta.vat)} = {won(exMeta.supply + exMeta.vat)}원
                    (견적 합계 {won(exMeta.total)}원{exMeta.supply + exMeta.vat !== exMeta.total ? `과 ${won(Math.abs(exMeta.supply + exMeta.vat - exMeta.total))}원 차이` : '과 일치'}).
                    합계금액 기준을 고르면 항상 일치해요.
                  </>
                )}
              </div>
            </div>

            <div className="lf-hxo-sec" style={{ marginTop: 12 }}>품목이 4개를 넘으면 <span>4번째 줄에 &lsquo;외 N건&rsquo;으로 합산 · 수량 1 · 단가 = 합산 공급가액</span></div>
            {mergedItem ? (
              <>
                <div className="lf-hxo-tbl">
                  <table>
                    <colgroup><col style={{ width: '30%' }} /><col style={{ width: '9%' }} /><col style={{ width: '8%' }} /><col style={{ width: '13%' }} /><col style={{ width: '15%' }} /><col style={{ width: '13%' }} /></colgroup>
                    <thead>
                      <tr>
                        <th><em>AV</em>품목4</th><th><em>AW</em>규격</th><th style={{ textAlign: 'right' }}><em>AX</em>수량</th>
                        <th style={{ textAlign: 'right' }}><em>AY</em>단가</th><th style={{ textAlign: 'right' }}><em>AZ</em>공급가액</th><th style={{ textAlign: 'right' }}><em>BA</em>세액</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><em>품목4</em>{mergedItem.name}</td>
                        <td>{mergedItem.spec}</td>
                        <td className="num">{mergedItem.qty.toLocaleString('ko-KR')}</td>
                        <td className="num">{won(mergedItem.unitPrice)}</td>
                        <td className="num">{won(mergedItem.amount)}</td>
                        <td className="num">{won(mergedItem.tax)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="lf-hxo-note" style={{ marginTop: 6 }}>
                  이 견적은 품목 {exMeta.itemCount}줄이라 앞 3줄을 그대로 두고 나머지 {exMeta.mergedCount}줄을 4번째 줄 <b>{mergedItem.name}</b>(으)로 합산했어요. 품목 합계는 T·U열과 같아요.
                </div>
              </>
            ) : (
              <div className="lf-hxo-note" style={{ marginBottom: 0 }}>
                이 견적은 품목 {exMeta.itemCount}줄 — 4줄 이하라 그대로 들어가요. 4줄을 넘으면 4번째 줄에 &lsquo;외 N건&rsquo;으로 합산해요.
              </div>
            )}

            {build.count > 1 && (
              <>
                <div className="lf-hxo-sec" style={{ marginTop: 12 }}>이번 파일 {build.count}건 <span>한 줄에 한 장 · 7행부터 차례로 기록</span></div>
                <div className="lf-hxo-tbl lf-hxo-files">
                  <table>
                    <colgroup><col style={{ width: '53%' }} /><col style={{ width: '17%' }} /><col style={{ width: '17%' }} /><col style={{ width: '13%' }} /></colgroup>
                    <thead>
                      <tr>
                        <th>거래처 · 공사명</th><th style={{ textAlign: 'right' }}>공급가액 (T)</th><th style={{ textAlign: 'right' }}>세액 (U)</th><th style={{ textAlign: 'right' }}>영수/청구</th>
                      </tr>
                    </thead>
                    <tbody>
                      {build.results.map((r) => (
                        <tr key={r.meta.quoteId || r.meta.title}>
                          <td>{r.meta.siteName ? `${r.meta.siteName} · ` : ''}{r.meta.title}</td>
                          <td className="num">{won(r.meta.supply)}</td>
                          <td className="num">{won(r.meta.vat)}</td>
                          <td style={{ textAlign: 'right' }}>{r.meta.receipt === '01' ? '영수' : '청구'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {exMeta.warnings.length > 0 && (
              <div className="lf-hxo-warn" style={{ marginTop: 10 }}>
                <span aria-hidden="true">!</span>
                <div>{exMeta.warnings.join(' · ')}</div>
              </div>
            )}
            {build.warnings.map((w, i) => (
              <div className="lf-hxo-warn" style={{ marginTop: 10 }} key={i}>
                <span aria-hidden="true">!</span>
                <div><b>건수 안내</b> {w} (한 파일 권장 {HOMETAX_MAX_ROWS_PER_FILE}건 이하)</div>
              </div>
            ))}
            {hasBlockers && (
              <div className="lf-hxo-warn" style={{ marginTop: 10, background: '#FEF2F2', borderColor: '#FCA5A5', color: '#7F1D1D' }}>
                <span aria-hidden="true">!</span>
                <div>
                  <b>필수 항목이 비어 있어 다운로드할 수 없어요:</b> {build.blockers.join(', ')}
                  <div style={{ marginTop: 8 }}>
                    <button type="button" className="lf-hxo-btn" onClick={() => setStep('missing')}>누락 항목 입력하기</button>
                  </div>
                </div>
              </div>
            )}

            <div className="lf-hxo-sec" style={{ marginTop: 12 }}>다운로드 후 상태 흐름 <span>다운로드만으로는 발급이 아니에요 — 홈택스에서 [일괄발급]까지 눌러야 발행됩니다</span></div>
            <div className="lf-hxo-flow">
              <div className="lf-hxo-step"><div className="k">1 · 지금</div><div className="t">승인 · 계산서 미발행</div><div className="d">목록에 [계산서 미발행]으로 표시</div></div>
              <div className="lf-hxo-arrow" aria-hidden="true">→</div>
              <div className="lf-hxo-step now"><div className="k">2 · 엑셀 내려받음</div><div className="t">발행대기 (invoice_exported_at)</div><div className="d">파일만 만든 상태 · 아직 발급 아님</div></div>
              <div className="lf-hxo-arrow" aria-hidden="true">→</div>
              <div className="lf-hxo-step done"><div className="k">3 · 홈택스 발급 완료</div><div className="t">계산서 발행 (invoice_issued)</div><div className="d">홈택스에서 승인번호 확인 후 [계산서 발급]</div></div>
            </div>

            {markedDone ? (
              <div className="lf-hxo-done" role="status">
                <div><b>발행 완료로 표시했어요.</b> 목록에서 &lsquo;계산서 발행&rsquo;으로 바뀐 걸 확인하세요.</div>
                <button type="button" className="lf-hxo-btn" onClick={onClose}>닫기</button>
              </div>
            ) : downloaded ? (
              <div className="lf-hxo-prompt" role="status">
                <div className="q">
                  홈택스에서 발급을 마치셨나요?
                  <span>
                    발급을 마쳤으면 [발행 완료로 표시]를 눌러 목록 상태를 바꿔 주세요. 아직이면 &lsquo;발행대기&rsquo;로 남아요.
                    {exportSaved === false ? ' (발행대기 표시는 DB 마이그레이션 후 저장돼요)' : ''}
                  </span>
                </div>
                <button type="button" className="b1" onClick={onClose}>아직이에요</button>
                <button type="button" className="b2" onClick={handleMarkIssued} disabled={marking}>
                  {marking ? '표시 중...' : '발행 완료로 표시'}
                </button>
              </div>
            ) : null}
          </div>
          <div className="lf-hxo-foot wide">
            <div className="lf-hxo-note"><b>미리보기 전용</b> · 실제 파일은 이 열 순서 그대로, 셀 수식 없이 값만 기록합니다.</div>
            <div className="lf-hxo-actions">
              <button type="button" className="lf-hxo-btn" onClick={onClose}>닫기</button>
              <button type="button" className="lf-hxo-btn pri" onClick={handleDownload} disabled={busy || hasBlockers || markedDone}>
                {busy ? '만드는 중...' : downloaded ? `다시 다운로드 (${build.count}건)` : `홈택스 엑셀 다운로드 (${build.count}건)`}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 선택한 견적이 없으면 조용히 닫는다
  return null;
}
