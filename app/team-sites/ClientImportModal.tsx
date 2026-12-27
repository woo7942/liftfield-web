'use client';

// app/team-sites/ClientImportModal.tsx
// ─────────────────────────────────────────────────────────────────────────
//  관리자 전용 ① 거래처 엑셀·CSV 일괄 매칭 등록
//  · 파일은 브라우저에서만 읽는다 (서버 전송 0건 — 최종 저장 때만 Supabase sites update/insert)
//  · 열 자동 인식 9종 + 수동 매핑 드롭다운
//  · 매칭: ① 승강기번호 → ② 현장명 → ③ 주소 → 사업자번호 → ④ 유사 후보(확인 필요) → 못 찾음
//  · 확인 필요/못 찾음은 절대 자동 생성하지 않음 — 기본 '건너뛰기(보류)'
//  · 저장 완료 즉시 onApplied 콜백으로 /team-sites 목록 상태를 최신화
// ─────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { isMissingColumnError } from '@/lib/hometax-excel';
import { useBackClose } from '@/lib/useBackClose';
import {
  CLIENT_FIELDS,
  ClientFieldKey,
  ImportRow,
  ImportStatus,
  MATCH_BY_LABEL,
  ParsedSheet,
  SiteMatchTarget,
  STATUS_LABEL,
  buildImportPlan,
  classifyImportRows,
  linkRowToSite,
  markRowNew,
  parseImportFile,
  planRowSave,
  rowApplyCount,
  skipRow,
} from '@/lib/client-import';

export interface ImportAppliedUpdate {
  siteId: string;
  patch: Record<string, string>;
}

export interface ImportAppliedResult {
  updates: ImportAppliedUpdate[];
  created: any[];
  bizColumnsMissing: boolean;
}

interface Props {
  /** 관리자 전용 가드 — false면 렌더·조회·저장 전부 차단 */
  allowed: boolean;
  companyId: string;
  userId: string;
  teams: string[];
  /** 현재 팀 필터(또는 기본 팀) — 신규 현장의 기본 팀으로 사용, ''=미지정 */
  defaultTeam: string;
  sites: SiteMatchTarget[];
  /** 페이지가 biz_* 컬럼 없이(42703 fallback) 읽었는지 */
  bizColumnsReady?: boolean;
  onClose: () => void;
  onApplied: (result: ImportAppliedResult) => void | Promise<void>;
}

type FilterKey = 'all' | 'matched' | 'same' | 'diff' | 'check' | 'unmatched' | 'duplicate';

interface SaveSummary {
  updates: number;
  inserts: number;
  skipped: number;
  failed: string[];
  bizMissing: boolean;
}

const BIZ_COLS = ['biz_no', 'biz_ceo', 'biz_branch_no', 'biz_uptae', 'biz_jongmok', 'biz_email'];

function withoutBiz(patch: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(patch)) if (!BIZ_COLS.includes(k)) out[k] = patch[k];
  return out;
}

function pickBiz(patch: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of BIZ_COLS) if (patch[k]) out[k] = patch[k];
  return out;
}

const PAGE_SIZE = 60;

export default function ClientImportModal({
  allowed,
  companyId,
  userId,
  teams,
  defaultTeam,
  sites,
  bizColumnsReady = true,
  onClose,
  onApplied,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<ClientFieldKey, number>>>({});
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [teamSel, setTeamSel] = useState(defaultTeam || '');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [summary, setSummary] = useState<SaveSummary | null>(null);

  // Esc 닫기
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allowed, busy, onClose]);

  // 모바일 뒤로가기: 저장 중(busy)이 아니면 닫기
  useBackClose(allowed, () => { if (!busy) onClose(); });

  const siteById = useMemo(() => {
    const m = new Map<string, SiteMatchTarget>();
    sites.forEach((s) => m.set(s.id, s));
    return m;
  }, [sites]);

  const sortedSites = useMemo(
    () => [...sites].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko', { numeric: true })),
    [sites],
  );

  const counts = useMemo(() => {
    let auto = 0, same = 0, diff = 0, check = 0, unmatched = 0, dup = 0;
    for (const r of rows) {
      if (r.status === 'matched') { if (r.fills.length > 0) auto++; else same++; }
      else if (r.status === 'diff') diff++;
      else if (r.status === 'check') check++;
      else if (r.status === 'unmatched') unmatched++;
      else if (r.status === 'duplicate') dup++;
    }
    return { all: rows.length, auto, same, diff, check, unmatched, dup };
  }, [rows]);

  const plan = useMemo(() => buildImportPlan(rows), [rows]);
  const updateCount = plan.updates.length;
  const insertCount = plan.inserts.length;

  const filteredRows = useMemo(() => {
    const priority: Record<ImportStatus, number> = { diff: 0, matched: 1, check: 2, unmatched: 3, duplicate: 4 };
    const list = rows.filter((r) => {
      if (filter === 'all') return true;
      if (filter === 'matched') return r.status === 'matched' && r.fills.length > 0;
      if (filter === 'same') return r.status === 'matched' && r.fills.length === 0;
      if (filter === 'diff') return r.status === 'diff' || (r.status !== 'duplicate' && r.overwrite && r.diffs.length > 0);
      return r.status === filter;
    });
    return [...list].sort((a, b) => {
      if (filter !== 'all') return a.rowNo - b.rowNo;
      return priority[a.status] - priority[b.status] || a.rowNo - b.rowNo;
    });
  }, [rows, filter]);

  if (!allowed) return null;

  const patchRow = (rowNo: number, updater: (r: ImportRow) => ImportRow) => {
    setRows((prev) => prev.map((r) => (r.rowNo === rowNo ? updater(r) : r)));
    setConfirmOpen(false);
    setSummary(null);
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setError(null);
    setSummary(null);
    setReading(true);
    try {
      const sheet = await parseImportFile(file);
      if (sheet.rawRowCount === 0) {
        setError('파일에 데이터 행이 없어요. 헤더 아래에 거래처 행이 있는지 확인해 주세요.');
        setParsed(null);
        setRows([]);
        setFileName(file.name);
        return;
      }
      setFileName(file.name);
      setParsed(sheet);
      setMapping(sheet.mapping);
      setRows(classifyImportRows(sheet, sites));
      setFilter('all');
      setVisible(PAGE_SIZE);
      setConfirmOpen(false);
    } catch (e: any) {
      setError('파일을 읽지 못했어요: ' + (e?.message || e));
      setParsed(null);
      setRows([]);
    } finally {
      setReading(false);
    }
  };

  const changeMapping = (key: ClientFieldKey, raw: string) => {
    const next: Partial<Record<ClientFieldKey, number>> = { ...mapping };
    if (raw === '') delete next[key];
    else next[key] = Number(raw);
    setMapping(next);
    setConfirmOpen(false);
    setSummary(null);
    if (parsed) {
      setRows(classifyImportRows({ ...parsed, mapping: next }, sites));
      setVisible(PAGE_SIZE);
    }
  };

  const resetFile = () => {
    setFileName('');
    setParsed(null);
    setMapping({});
    setRows([]);
    setFilter('all');
    setError(null);
    setSummary(null);
    setConfirmOpen(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  const executeSave = async () => {
    if (busy) return;
    const currentPlan = buildImportPlan(rows);
    if (currentPlan.updates.length === 0 && currentPlan.inserts.length === 0) return;
    setBusy(true);
    setError(null);
    setConfirmOpen(false);
    const failures: string[] = [];
    const appliedUpdates: ImportAppliedUpdate[] = [];
    const created: any[] = [];
    let bizMissing = false;

    try {
      const nowIso = new Date().toISOString();

      // ── 1) 기존 현장 UPDATE ──
      for (const u of currentPlan.updates) {
        const patch = { ...u.patch, updated_at: nowIso };
        let res: any = await supabase
          .from('sites')
          .update(patch)
          .eq('id', u.siteId)
          .eq('company_id', companyId)
          .select('id');
        let applied: Record<string, string> = { ...u.patch };
        if (res.error && isMissingColumnError(res.error)) {
          // 새 컬럼(biz_*) 미적용 DB — 주소 등 기존 컬럼만 저장 재시도
          bizMissing = true;
          const legacy = withoutBiz(u.patch);
          if (Object.keys(legacy).length > 0) {
            res = await supabase
              .from('sites')
              .update({ ...legacy, updated_at: nowIso })
              .eq('id', u.siteId)
              .eq('company_id', companyId)
              .select('id');
            applied = legacy;
          } else {
            res = { error: null, data: [], skippedLegacy: true };
            applied = {};
          }
        }
        if (res.error) {
          failures.push(`${u.siteName || u.siteId}: ${res.error.message || res.error}`);
          continue;
        }
        if (!res.skippedLegacy && (!res.data || res.data.length === 0)) {
          failures.push(`${u.siteName || u.siteId}: 수정 권한이 없거나 저장된 행이 없어요`);
          continue;
        }
        if (Object.keys(applied).length > 0) appliedUpdates.push({ siteId: u.siteId, patch: applied });
      }

      // ── 2) 신규 현장 INSERT (사용자가 '신규 현장으로 등록'을 고른 행만) ──
      for (const ins of currentPlan.inserts) {
        const base: Record<string, any> = {
          name: ins.name,
          site_name: ins.name,
          address: ins.patch.address || '',
          team: teamSel || '',
          company_id: companyId,
          created_by: userId,
          source: 'excel_import',
          created_at: nowIso,
        };
        const biz = pickBiz(ins.patch);
        let res: any = await supabase.from('sites').insert({ ...base, ...biz }).select('*').single();
        if (res.error && isMissingColumnError(res.error)) {
          bizMissing = true;
          res = await supabase.from('sites').insert(base).select('*').single();
        }
        if (res.error && /source|check constraint|23514/i.test(`${res.error.code || ''} ${res.error.message || ''}`)) {
          // source 허용값 제약이 있는 DB — 기존 값 'team'으로 재시도
          const retryPayload: Record<string, any> = bizMissing ? { ...base, source: 'team' } : { ...base, ...biz, source: 'team' };
          res = await supabase.from('sites').insert(retryPayload).select('*').single();
        }
        if (res.error) {
          failures.push(`신규 ${ins.name}: ${res.error.message || res.error}`);
          continue;
        }
        created.push(res.data);
      }

      const result: ImportAppliedResult = { updates: appliedUpdates, created, bizColumnsMissing: bizMissing };
      // 저장 완료 즉시 /team-sites 목록·상세 상태를 최신으로 갱신
      await onApplied(result);

      setSummary({
        updates: appliedUpdates.length,
        inserts: created.length,
        skipped: currentPlan.skipped + failures.length,
        failed: failures,
        bizMissing,
      });
    } catch (e: any) {
      setError('저장 중 오류가 발생했어요: ' + (e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const onPrimarySave = () => {
    if (insertCount > 0) {
      setConfirmOpen(true);
      return;
    }
    void executeSave();
  };

  const filterChips: { key: FilterKey; label: string; n: number; cls: string }[] = [
    { key: 'all', label: '전체', n: counts.all, cls: 'gray' },
    { key: 'matched', label: '자동 매칭됨', n: counts.auto, cls: 'ok' },
    { key: 'diff', label: '기존 값 다름', n: counts.diff, cls: 'warn' },
    { key: 'check', label: '확인 필요', n: counts.check, cls: 'warn' },
    { key: 'unmatched', label: '못 찾음', n: counts.unmatched, cls: 'bad' },
    { key: 'duplicate', label: '중복', n: counts.dup, cls: 'gray' },
    { key: 'same', label: '변경 없음', n: counts.same, cls: 'gray' },
  ];

  const mapHits = Object.keys(mapping).length;

  const renderValueCell = (r: ImportRow) => {
    if (r.status === 'duplicate') {
      return <span className="imp-diff">같은 파일 {r.duplicateOfRowNo}행과 동일 — 첫 행만 반영돼요</span>;
    }
    const linked = r.status === 'check' || r.status === 'unmatched';
    if (linked && r.choice === 'skip') {
      return (
        <span className="imp-diff imp-dim">
          {r.candidates.length > 0
            ? '비슷한 현장 후보가 있어요 — 확인 후 기존 연결 또는 신규 등록을 고르세요 (기본: 건너뛰기)'
            : '일치하는 현장이 없어요 — 기존 연결 또는 신규 등록을 고르세요 (기본: 건너뛰기)'}
        </span>
      );
    }
    if (linked && r.choice === 'new') {
      const bits = [
        r.values.bizNo && `사업자번호 ${r.values.bizNo}`,
        r.values.ceo && `대표자 ${r.values.ceo}`,
        r.values.email && `이메일 ${r.values.email}`,
        r.values.address && `주소 ${r.values.address}`,
      ].filter(Boolean) as string[];
      return (
        <div className="imp-diff">
          <span className="imp-st new">신규 현장으로 등록</span>{' '}
          {bits.length ? bits.join(' · ') : '상호만 등록'}
        </div>
      );
    }
    if (r.fills.length === 0 && r.diffs.length === 0) {
      return <span className="imp-diff imp-dim">변경 없음 (이미 같은 값)</span>;
    }
    return (
      <div className="imp-diff">
        {r.fills.length > 0 && (
          <div>
            <b>빈칸 {r.fills.length}개 채움</b> —{' '}
            {r.fills.map((c) => `${c.label} ${c.to}`).join(' · ')}
          </div>
        )}
        {r.diffs.length > 0 && (
          <>
            <div>
              덮어쓸 값 <b>{r.diffs.length}개</b> —{' '}
              {r.diffs.map((c) => `${c.label} ${c.from} → ${c.to}`).join(' · ')}
            </div>
            <label className="imp-ow">
              <span className="imp-cbx">
                <input
                  type="checkbox"
                  checked={r.overwrite}
                  aria-label={`${r.rowNo}행 기존 값 덮어쓰기`}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    patchRow(r.rowNo, (row) => ({ ...row, overwrite: checked }));
                  }}
                />
                <span className="imp-cb" aria-hidden="true">✓</span>
              </span>
              <span>
                기존 값 덮어쓰기 <b>{r.overwrite ? '반영' : '안 함'}</b>
              </span>
            </label>
          </>
        )}
      </div>
    );
  };

  const renderLinkCell = (r: ImportRow) => {
    if (r.status === 'duplicate') return <span className="imp-diff imp-dim">—</span>;
    if (r.status === 'matched' || r.status === 'diff') {
      return (
        <div className="imp-site">
          <b>{r.siteName}</b>
          <span>{r.siteSub}</span>
          {r.matchBy && <span className="imp-st ok imp-match">{MATCH_BY_LABEL[r.matchBy]}</span>}
        </div>
      );
    }
    return (
      <RowLinkPicker
        row={r}
        sites={sortedSites}
        siteById={siteById}
        onPick={(siteId) => patchRow(r.rowNo, (row) => {
          if (!siteId) return skipRow(row);
          if (siteId === '__new__') return markRowNew(row);
          const target = siteById.get(siteId);
          if (!target) return row;
          return linkRowToSite(row, target);
        })}
      />
    );
  };

  const renderStatusBadge = (r: ImportRow) => {
    const map: Record<ImportStatus, string> = {
      matched: 'ok', diff: 'warn', check: 'warn', unmatched: 'bad', duplicate: 'gray',
    };
    const label = r.status === 'check' ? '확인 필요' : STATUS_LABEL[r.status];
    return (
      <div className="imp-stwrap">
        <span className={`imp-st ${map[r.status]}`}>{label}</span>
        {r.status === 'check' && <span className="imp-stsub">비슷한 현장 있음</span>}
      </div>
    );
  };

  const renderSaveState = (r: ImportRow) => {
    const p = planRowSave(r);
    const n = rowApplyCount(r);
    if (p) {
      return (
        <span className={`imp-save on`}>
          {p.kind === 'insert' ? '신규 등록' : '저장'}
          <b>{p.kind === 'insert' ? '' : ` ${n}개 항목`}</b>
        </span>
      );
    }
    if (r.status === 'matched' && r.fills.length === 0 && r.diffs.length === 0) {
      return <span className="imp-save off">변경 없음</span>;
    }
    return <span className="imp-save off">제외</span>;
  };

  return (
    <div
      className="lf-mo"
      id="lf-mo-imp"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="lf-mo-sheet" role="dialog" aria-modal="true" aria-label="거래처 엑셀 일괄 매칭 등록">
        <div className="lf-mo-head">
          <span className="lf-mo-ic" aria-hidden="true">📥</span>
          <div className="lf-mo-ht">
            <div className="lf-mo-eyebrow"><i></i>관리자 전용 · 거래처 일괄등록</div>
            <div className="lf-mo-title">거래처 엑셀 일괄 매칭 등록</div>
            <div className="lf-mo-sub">
              홈택스 거래처·세금계산서 엑셀, 사무실 관리 엑셀·CSV(.xlsx / .xls / .csv)를 올리면{' '}
              <b>승강기번호 → 현장명 → 주소 → 사업자번호</b> 순으로 자동 매칭해 사업자 정보를 채웁니다 · 파일은 브라우저에서만 읽습니다
            </div>
          </div>
          <button type="button" className="lf-mo-close" aria-label="닫기(ESC)" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="lf-mo-body">
          {/* 항상 존재하는 파일 입력 (숨김) */}
          <input
            ref={inputRef}
            id="imp-file-input"
            data-testid="imp-file-input"
            type="file"
            accept=".xlsx,.xls,.csv,text/csv"
            className="imp-fileinp"
            aria-label="거래처 엑셀·CSV 파일 선택"
            onChange={(e) => { const f = e.target.files?.[0]; void handleFile(f); }}
          />

          {!bizColumnsReady && (
            <div className="imp-banner amber" data-testid="imp-biz-missing-initial">
              ⚠ DB에 세금계산서 정보 컬럼(biz_no · 대표자 · 이메일 등)이 아직 없어요. 지금 저장하면 <b>주소·신규 현장만</b> 저장돼요.
              (SQL <code>supabase/migration_hometax_invoice_fields.sql</code> 실행 후 사업자 정보가 저장됩니다)
            </div>
          )}

          {!parsed && (
            <div className="imp-drop">
              <div className="imp-drop-ic" aria-hidden="true">📄</div>
              <div className="imp-drop-t">거래처 엑셀 파일을 고르세요</div>
              <div className="imp-drop-s">
                .xlsx · .xls · .csv · 첫 시트를 읽고 헤더 행은 상위 10행에서 자동으로 찾아요 · 파일 내용은 서버로 보내지 않아요
              </div>
              <label className="lf-mo-btn pri imp-drop-btn" htmlFor="imp-file-input">
                {reading ? '파일 읽는 중...' : '엑셀·CSV 파일 선택'}
              </label>
            </div>
          )}

          {error && <div className="imp-banner bad" role="alert" data-testid="imp-error">{error}</div>}

          {parsed && (
            <>
              <div className="imp-file">
                <span className="imp-file-ic">XLSX</span>
                <div className="imp-file-t">
                  <b>{fileName}</b>
                  <span>
                    시트 「{parsed.sheetName}」 · {parsed.headerRowNumber}행을 헤더로 인식 · <b>{parsed.rawRowCount}행</b> · 열 <b>{mapHits} / {CLIENT_FIELDS.length}</b> 자동 인식
                  </span>
                </div>
                <label className="imp-file-btn" htmlFor="imp-file-input">{reading ? '읽는 중...' : '다른 파일'}</label>
                <button type="button" className="imp-file-btn" onClick={resetFile} disabled={busy}>파일 빼기</button>
              </div>

              <div className="imp-sec">
                <b>열 매핑</b>
                <span>헤더 이름으로 자동 인식 · 잘못 잡힌 열은 드롭다운으로 바꿀 수 있어요</span>
                <em className="imp-auto">자동 인식 {mapHits} / {CLIENT_FIELDS.length}</em>
              </div>
              <div className="imp-map">
                {CLIENT_FIELDS.map((f) => (
                  <div className="imp-f" key={f.key}>
                    <label htmlFor={`imp-map-${f.key}`}>
                      {f.label}{' '}
                      <em className={f.required === '필수' ? '' : 'opt'}>{f.required}</em>
                      <span className="ln">{f.hint}</span>
                    </label>
                    <select
                      id={`imp-map-${f.key}`}
                      className="imp-sel2"
                      data-testid={`imp-map-${f.key}`}
                      aria-label={`${f.label} 열 매핑`}
                      value={mapping[f.key] == null ? '' : String(mapping[f.key])}
                      onChange={(e) => changeMapping(f.key, e.target.value)}
                      disabled={busy}
                    >
                      <option value="">— 사용 안 함 —</option>
                      {parsed.columns.map((c) => (
                        <option key={c.index} value={String(c.index)}>
                          {c.letter} · {c.header}{c.sample ? ` (예: ${c.sample})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="imp-sec">
                <b>매칭 결과</b>
                <span>승강기번호 → 현장명 정규화 → 주소 → 사업자번호 → 유사 후보 · 확인 필요·못 찾음은 기본 건너뛰기(보류)</span>
              </div>
              <div className="imp-chips" role="group" aria-label="매칭 결과 분류 필터">
                {filterChips.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    className={`imp-chip ${c.cls}${filter === c.key ? ' on' : ''}`}
                    aria-pressed={filter === c.key}
                    data-testid={`imp-filter-${c.key}`}
                    onClick={() => { setFilter(c.key); setVisible(PAGE_SIZE); }}
                  >
                    ● {c.label} <b>{c.n}</b>
                  </button>
                ))}
              </div>

              {/* 데스크톱·태블릿 표 */}
              <div className="imp-tblwrap">
                <div className="imp-tbl">
                  <table>
                    <colgroup>
                      <col style={{ width: 112 }} />
                      <col />
                      <col style={{ width: 236 }} />
                      <col />
                      <col style={{ width: 92 }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>상태</th>
                        <th>엑셀 행 (상호 · 사업자번호 · 대표자 · 이메일 · 주소)</th>
                        <th>연결 현장 / 선택</th>
                        <th>반영될 값</th>
                        <th>저장</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.slice(0, visible).map((r) => (
                        <tr key={r.rowNo} data-rowno={r.rowNo} data-status={r.status} className={`imp-tr ${r.status === 'diff' ? 'rw' : r.status === 'check' ? 'rw' : r.status === 'unmatched' ? 'rb' : ''}`}>
                          <td>{renderStatusBadge(r)}</td>
                          <td>
                            <div className="imp-ex">
                              <b>{r.values.name || '(상호 없음)'}</b>
                              <span>{[r.values.bizNo, r.values.ceo, r.values.email].filter(Boolean).join(' · ') || '사업자 정보 없음'}</span>
                              <span>{r.values.elevatorNo ? `승강기 ${r.values.elevatorNo} · ` : ''}{r.values.address || '주소 없음'}</span>
                            </div>
                          </td>
                          <td>{renderLinkCell(r)}</td>
                          <td className="imp-td-val">{renderValueCell(r)}</td>
                          <td>{renderSaveState(r)}</td>
                        </tr>
                      ))}
                      {filteredRows.length === 0 && (
                        <tr><td colSpan={5}><div className="imp-empty">이 분류에 해당하는 행이 없어요.</div></td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 모바일 카드 목록 (≤480px) */}
              <div className="imp-cards">
                {filteredRows.slice(0, visible).map((r) => (
                  <div key={r.rowNo} data-rowno={r.rowNo} data-status={r.status} className={`imp-card ${r.status === 'unmatched' ? 'rb' : r.status === 'diff' || r.status === 'check' ? 'rw' : ''}`}>
                    <div className="imp-card-top">
                      {renderStatusBadge(r)}
                      <span className="imp-card-no">{r.rowNo}행</span>
                      {renderSaveState(r)}
                    </div>
                    <div className="imp-ex">
                      <b>{r.values.name || '(상호 없음)'}</b>
                      <span>{[r.values.bizNo, r.values.ceo, r.values.email].filter(Boolean).join(' · ') || '사업자 정보 없음'}</span>
                      <span>{r.values.elevatorNo ? `승강기 ${r.values.elevatorNo} · ` : ''}{r.values.address || '주소 없음'}</span>
                    </div>
                    <div className="imp-card-blk">{renderLinkCell(r)}</div>
                    <div className="imp-card-blk">{renderValueCell(r)}</div>
                  </div>
                ))}
                {filteredRows.length === 0 && <div className="imp-empty">이 분류에 해당하는 행이 없어요.</div>}
              </div>

              {filteredRows.length > visible && (
                <div className="imp-more">
                  <button type="button" className="lf-mo-btn" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
                    더 보기 ({filteredRows.length - visible}행 남음)
                  </button>
                </div>
              )}
              <div className="imp-tablefoot">
                <span>표시 {Math.min(visible, filteredRows.length)} / {filteredRows.length}행 (전체 {rows.length}행)</span>
                <span>수정 <b>{updateCount}곳</b> · 신규 <b>{insertCount}곳</b> · 건너뛰기 <b>{plan.skipped}행</b></span>
              </div>

              {/* 신규 현장 기본 팀 */}
              <div className="imp-teamrow">
                <label htmlFor="imp-team">신규 현장 기본 팀</label>
                <select
                  id="imp-team"
                  className="imp-sel2"
                  data-testid="imp-team"
                  value={teamSel}
                  onChange={(e) => setTeamSel(e.target.value)}
                  disabled={busy}
                >
                  <option value="">미지정</option>
                  {teams.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <span className="imp-teamhint">'신규 현장으로 등록'을 고른 행에만 적용돼요 · 담당 팀은 나중에 현장 수정에서 바꿀 수 있어요</span>
              </div>

              {summary && (
                <div
                  className={`imp-banner ${summary.failed.length ? 'amber' : 'ok'}`}
                  role="status"
                  data-testid="imp-save-summary"
                  data-updates={summary.updates}
                  data-inserts={summary.inserts}
                >
                  {summary.failed.length === 0 ? '✅ 저장 완료' : '⚠ 일부만 저장됐어요'} —{' '}
                  <b>기존 현장 수정 {summary.updates}곳 · 신규 등록 {summary.inserts}곳</b>
                  {summary.skipped > 0 && <> · 건너뛰기 {summary.skipped}행</>}
                  {summary.failed.length === 0 ? ' · /team-sites 목록에 바로 반영했어요.' : ''}
                  {summary.failed.length > 0 && (
                    <ul className="imp-faillist">
                      {summary.failed.slice(0, 6).map((f, i) => <li key={i}>{f}</li>)}
                      {summary.failed.length > 6 && <li>… 외 {summary.failed.length - 6}건</li>}
                    </ul>
                  )}
                  {summary.bizMissing && (
                    <div className="imp-bizmiss">
                      세금계산서 정보 컬럼(biz_no · 대표자 · 이메일 등)이 DB에 아직 없어 <b>주소·신규 현장만</b> 저장됐어요.
                      <code>supabase/migration_hometax_invoice_fields.sql</code> 실행 후 다시 저장하면 사업자 정보까지 저장됩니다.
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="lf-mo-foot">
          {confirmOpen ? (
            <>
              <div className="lf-mo-note imp-confirm" data-testid="imp-new-confirm">
                <b>신규 {insertCount}곳</b>이 팀별현장에 새로 추가돼요. 맞나요?
                {updateCount > 0 && <span> (기존 현장 수정 {updateCount}곳은 그대로 저장돼요)</span>}
              </div>
              <div className="lf-mo-acts">
                <button type="button" className="lf-mo-btn" onClick={() => setConfirmOpen(false)} disabled={busy}>아니요</button>
                <button type="button" className="lf-mo-btn pri" data-testid="imp-save-confirm" onClick={() => void executeSave()} disabled={busy}>
                  {busy ? '저장 중...' : `네, 저장 (신규 ${insertCount})`}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="lf-mo-note">
                {parsed ? (
                  summary
                    ? <b>저장 완료 — 목록에 반영됐어요. 닫아도 됩니다.</b>
                    : (
                      <>
                        <b>저장 시 기존 현장 수정 {updateCount}곳 · 신규 {insertCount}곳</b> · 건너뛰기 {plan.skipped}행 · 빈칸은 덮어쓰지 않아요 · 신규는 선택한 행만 추가돼요
                      </>
                    )
                ) : (
                  <>파일을 고르면 브라우저에서만 읽고 매칭 결과를 미리 보여드려요 · 저장 전에는 아무것도 바뀌지 않아요</>
                )}
              </div>
              <div className="lf-mo-acts">
                <button type="button" className="lf-mo-btn" onClick={onClose} disabled={busy}>닫기</button>
                {parsed && !summary && (
                  <button
                    type="button"
                    className="lf-mo-btn pri"
                    data-testid="imp-save"
                    onClick={onPrimarySave}
                    disabled={busy || (updateCount === 0 && insertCount === 0)}
                  >
                    {busy ? '저장 중...' : `일괄 저장 (수정 ${updateCount} · 신규 ${insertCount})`}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
//  행별 '기존 현장 연결 ▼' — 유사 후보 칩 + 검색 + 유사도 순 드롭다운
//  · 기본값 '' = 건너뛰기(보류) · '__new__' = 신규 현장으로 등록(명시적 선택)
// ══════════════════════════════════════════════════════════════════════════
function RowLinkPicker({
  row,
  sites,
  siteById,
  onPick,
}: {
  row: ImportRow;
  sites: SiteMatchTarget[];
  siteById: Map<string, SiteMatchTarget>;
  onPick: (siteId: string) => void;
}) {
  const [query, setQuery] = useState('');

  const value = row.choice === 'new' ? '__new__' : (row.choice === 'link' && row.linkSiteId ? `site:${row.linkSiteId}` : '');

  const options = useMemo(() => {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const q = norm(query.trim());
    const candIds = new Set(row.candidates.map((c) => c.siteId));
    if (q) {
      const hits = sites.filter((s) => {
        if (candIds.has(s.id)) return true;
        return norm(s.name || '').includes(q) || norm(s.address || '').includes(q) || (s.elevatorNos || []).some((n) => norm(n).includes(q));
      });
      // 후보 먼저, 그 다음 이름 순
      hits.sort((a, b) => Number(candIds.has(b.id)) - Number(candIds.has(a.id)) || (a.name || '').localeCompare(b.name || '', 'ko', { numeric: true }));
      return hits.slice(0, 120);
    }
    const cands = row.candidates.map((c) => siteById.get(c.siteId)).filter(Boolean) as SiteMatchTarget[];
    const rest = sites.filter((s) => !candIds.has(s.id)).slice(0, 150);
    return [...cands, ...rest];
  }, [query, sites, row.candidates, siteById]);

  // 현재 연결된 현장이 목록 밖이면 옵션에 포함
  const linked = row.linkSiteId ? siteById.get(row.linkSiteId) : null;
  const hasLinked = linked && !options.some((s) => s.id === linked.id);

  return (
    <div className="imp-link">
      {row.candidates.length > 0 && (
        <div className="imp-cands" aria-label={`${row.rowNo}행 유사 후보`}>
          {row.candidates.map((c) => (
            <button
              key={c.siteId}
              type="button"
              className={`imp-cand${row.linkSiteId === c.siteId ? ' on' : ''}`}
              data-testid={`imp-cand-${row.rowNo}-${c.siteId}`}
              onClick={() => onPick(c.siteId)}
            >
              ★ {c.name} <small>{c.reason} {Math.round(c.score * 100)}%</small>
            </button>
          ))}
        </div>
      )}
      <input
        type="text"
        className="imp-search"
        placeholder="현장 검색 (이름 · 주소 · 승강기번호)"
        aria-label={`${row.rowNo}행 기존 현장 연결 검색`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <select
        className="imp-sitesel"
        aria-label={`${row.rowNo}행 기존 현장 연결`}
        data-testid={`imp-link-${row.rowNo}`}
        value={value}
        onChange={(e) => onPick(e.target.value)}
      >
        <option value="">건너뛰기 (보류)</option>
        <option value="__new__" disabled={!row.values.name.trim()}>＋ 신규 현장으로 등록</option>
        {hasLinked && linked && <option value={`site:${linked.id}`}>{linked.name} (연결됨)</option>}
        {options.map((s) => (
          <option key={s.id} value={`site:${s.id}`}>
            {row.candidates.some((c) => c.siteId === s.id) ? '★ ' : ''}{s.name}{s.teamName ? ` · ${s.teamName}` : ''}{s.address ? ` · ${s.address}` : ''}
          </option>
        ))}
      </select>
      {row.choice !== 'skip' && (
        <div className="imp-linkstate">
          {row.choice === 'new'
            ? '신규 현장으로 등록하기로 선택함'
            : `기존 현장에 연결: ${row.siteName}`}
        </div>
      )}
    </div>
  );
}
