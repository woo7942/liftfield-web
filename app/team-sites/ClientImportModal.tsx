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
  applyHometaxOverwriteAll,
  buildHometaxSheet,
  buildImportPlan,
  classifyImportRows,
  linkRowToSite,
  markRowNew,
  parseImportFile,
  planRowSave,
  resolveMaskedId,
  rowApplyCount,
  skipRow,
  validateMaskedId,
} from '@/lib/client-import';
import {
  formatBizNo10,
  parseHometaxIssuedFiles,
} from '@/lib/hometax-issued-list';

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
  /** 우리 회사 사업자번호(companies.biz_no) — 홈택스 발급목록 매출/매입 판별 기준 */
  companyBizNo?: string;
  companyName?: string;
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
  companyBizNo = '',
  companyName = '',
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
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [summary, setSummary] = useState<SaveSummary | null>(null);
  // 홈택스 발급목록 모드 UI 상태
  const [overwriteAll, setOverwriteAll] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(true);
  const [idInputs, setIdInputs] = useState<Record<number, string>>({});
  const [idErrors, setIdErrors] = useState<Record<number, string>>({});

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

  const ht = parsed?.source === 'hometax-issued' && parsed.hometax ? parsed.hometax : null;
  const heldCount = useMemo(
    () => rows.filter((r) => r.hometax?.idMasked && !r.hometax.idResolved).length,
    [rows],
  );

  if (!allowed) return null;

  const patchRow = (rowNo: number, updater: (r: ImportRow) => ImportRow) => {
    setRows((prev) => prev.map((r) => (r.rowNo === rowNo ? updater(r) : r)));
    setConfirmOpen(false);
    setSummary(null);
  };

  const applySheet = (sheet: ParsedSheet, name: string) => {
    setFileName(name);
    setParsed(sheet);
    setMapping(sheet.mapping);
    setRows(classifyImportRows(sheet, sites));
    setFilter('all');
    setVisible(PAGE_SIZE);
    setConfirmOpen(false);
    setOverwriteAll(false);
    setMergeOpen(true);
    setIdInputs({});
    setIdErrors({});
  };

  /** 다중 파일: 홈택스 발급목록이면 합쳐서 통합, 아니면 첫 파일을 기존 일반 엑셀 모드로 */
  const handleFiles = async (fileList: FileList | File[] | null | undefined) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) return;
    setError(null);
    setInfoMsg(null);
    setSummary(null);
    setReading(true);
    try {
      const htRes = await parseHometaxIssuedFiles(files, companyBizNo || '', companyName || '');
      if (htRes && htRes.isHometax) {
        const displayName = files.length > 1 ? `${files[0].name} 외 ${files.length - 1}개` : files[0].name;
        applySheet(buildHometaxSheet(htRes, displayName), displayName);
        return;
      }
      // 홈택스 발급목록이 아님 — 기존 일반 엑셀·CSV 모드 (한 번에 1개 파일)
      if (files.length > 1) {
        setInfoMsg(`홈택스 발급목록이 아닌 파일 ${files.length}개 중 첫 번째 파일만 일반 엑셀로 읽었어요 — 일반 엑셀은 한 번에 1개 파일만 올려 주세요.`);
      }
      const sheet = await parseImportFile(files[0]);
      if (sheet.rawRowCount === 0) {
        setError('파일에 데이터 행이 없어요. 헤더 아래에 거래처 행이 있는지 확인해 주세요.');
        setParsed(null);
        setRows([]);
        setFileName(files[0].name);
        return;
      }
      applySheet(sheet, files[0].name);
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
    setInfoMsg(null);
    setSummary(null);
    setConfirmOpen(false);
    setOverwriteAll(false);
    setMergeOpen(true);
    setIdInputs({});
    setIdErrors({});
    if (inputRef.current) inputRef.current.value = '';
  };

  /** 전역 덮어쓰기 세그먼트 — 빈칸만 채우기(기본) ↔ 최신 정보로 덮어쓰기 */
  const setOverwriteMode = (on: boolean) => {
    setOverwriteAll(on);
    setRows((prev) => applyHometaxOverwriteAll(prev, on));
    setConfirmOpen(false);
    setSummary(null);
  };

  /** 가림 주민번호 행에 13자리를 입력하면 보류 해제 (검증 실패 시 경고만) */
  const onIdInput = (row: ImportRow, raw: string) => {
    const rowNo = row.rowNo;
    setIdInputs((prev) => ({ ...prev, [rowNo]: raw }));
    if (!raw.replace(/\D/g, '')) {
      setIdErrors((prev) => { const n = { ...prev }; delete n[rowNo]; return n; });
      return;
    }
    const v = validateMaskedId(row, raw);
    if (v.ok) {
      setIdErrors((prev) => { const n = { ...prev }; delete n[rowNo]; return n; });
      const site = row.linkSiteId ? siteById.get(row.linkSiteId) : undefined;
      patchRow(rowNo, (r) => {
        const resolved = resolveMaskedId(r, raw, site);
        return overwriteAll && resolved.diffs.length > 0 ? { ...resolved, overwrite: true } : resolved;
      });
      setIdInputs((prev) => { const n = { ...prev }; delete n[rowNo]; return n; });
    } else {
      setIdErrors((prev) => ({ ...prev, [rowNo]: v.error }));
    }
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

  const renderMaskedBlock = (r: ImportRow) => {
    const h = r.hometax;
    if (!h || !h.idMasked || h.idResolved) return null;
    const val = idInputs[r.rowNo] || '';
    const err = idErrors[r.rowNo] || '';
    return (
      <div className="imp-ht-warn" data-testid={`imp-ht-masked-${r.rowNo}`}>
        <div>
          ⚠ <b>주민번호 뒷자리 가림</b> — 재발급용 엑셀에 그대로 쓰면 반려돼요. biz_no에는 저장하지 않고{' '}
          <b>13자리 입력 전까지 이 행은 저장 보류</b>
        </div>
        <div className="imp-ht-idrow">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className={`imp-ht-idinput${err ? ' bad' : ''}`}
            placeholder="주민번호 13자리 (예: 7208281234567)"
            aria-label={`${r.values.name || `${r.rowNo}행`} 주민번호 13자리`}
            data-testid={`imp-ht-idinput-${r.rowNo}`}
            value={val}
            maxLength={14}
            disabled={busy}
            onChange={(e) => onIdInput(r, e.target.value)}
          />
          <span className="imp-ht-idhint">
            엑셀 가림번호 {h.idDisplay}{h.idVisible ? ` · 앞자리 ${h.idVisible}` : ''}
          </span>
        </div>
        {err && <div className="imp-ht-iderr" data-testid={`imp-ht-iderr-${r.rowNo}`}>{err}</div>}
      </div>
    );
  };

  const renderValueBody = (r: ImportRow) => {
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
      const bizText = r.hometax ? (r.values.bizNo ? formatBizNo10(r.values.bizNo) : r.hometax.idDisplay) : r.values.bizNo;
      const bits = [
        bizText && `사업자번호 ${bizText}`,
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

  const renderValueCell = (r: ImportRow) => {
    if (r.status === 'duplicate') {
      return <span className="imp-diff">같은 파일 {r.duplicateOfRowNo}행과 동일 — 첫 행만 반영돼요</span>;
    }
    const masked = renderMaskedBlock(r);
    if (!masked) return renderValueBody(r);
    return (<>{masked}{renderValueBody(r)}</>);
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
    const lockNew = !!(r.hometax?.idMasked && !r.hometax.idResolved);
    return (
      <RowLinkPicker
        row={r}
        lockNew={lockNew}
        sites={sortedSites}
        siteById={siteById}
        onPick={(siteId) => patchRow(r.rowNo, (row) => {
          if (!siteId) return skipRow(row);
          if (siteId === '__new__') return markRowNew(row);
          const target = siteById.get(siteId);
          if (!target) return row;
          const linked = linkRowToSite(row, target);
          return overwriteAll && linked.diffs.length > 0 ? { ...linked, overwrite: true } : linked;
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
        {r.status === 'check' && (
          <span className="imp-stsub">
            {r.hometax?.sameSiteConflict ? '같은 현장 다른 거래처' : '비슷한 현장 있음'}
          </span>
        )}
      </div>
    );
  };

  const renderSaveState = (r: ImportRow) => {
    if (r.hometax?.idMasked && !r.hometax.idResolved) {
      return <span className="imp-save hold">보류 · 주민번호 입력</span>;
    }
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

  const renderRowEx = (r: ImportRow) => {
    const h = r.hometax;
    if (!h) {
      return (
        <div className="imp-ex">
          <b>{r.values.name || '(상호 없음)'}</b>
          <span>{[r.values.bizNo, r.values.ceo, r.values.email].filter(Boolean).join(' · ') || '사업자 정보 없음'}</span>
          <span>{r.values.elevatorNo ? `승강기 ${r.values.elevatorNo} · ` : ''}{r.values.address || '주소 없음'}</span>
        </div>
      );
    }
    const idText = r.values.bizNo ? formatBizNo10(r.values.bizNo) : h.idDisplay;
    const itemText = h.items.length
      ? ` · 품목 ${h.items.slice(0, 2).join(', ')}${h.items.length > 2 ? ` 외 ${h.items.length - 2}` : ''}`
      : '';
    return (
      <div className="imp-ex ht">
        <b>
          {r.values.name || '(상호 없음)'}{' '}
          <span className={`imp-ht-dir ${h.direction}`}>{h.direction === 'sales' ? '매출' : '매입'}</span>
        </b>
        <span>{[idText, r.values.ceo, r.values.email].filter(Boolean).join(' · ') || '사업자 정보 없음'}</span>
        <span className="imp-ht-agg">
          통합 {h.invoiceCount}건{h.sourceRowCount > h.invoiceCount ? `(원본 ${h.sourceRowCount}행)` : ''} · 최근 {h.lastDate} · 공급가액 {h.supplyTotal.toLocaleString('ko-KR')}원{itemText}
        </span>
        <span>
          {h.branchNo ? `종사업장 ${h.branchNo} · ` : '종사업장 없음(본점) · '}{r.values.address || '주소 없음'}
        </span>
      </div>
    );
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
            multiple
            accept=".xlsx,.xls,.csv,text/csv"
            className="imp-fileinp"
            aria-label="거래처 엑셀·CSV 파일 선택 (여러 파일 가능)"
            onChange={(e) => { const fl = e.target.files; void handleFiles(fl); e.target.value = ''; }}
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
                홈택스 <b>발급목록 엑셀(.xls / .xlsx, 분할 파일 여러 개 동시 선택)</b> 또는 사무실 관리 엑셀·CSV · 파일은 브라우저에서만 읽고 서버로 보내지 않아요
              </div>
              <label className="lf-mo-btn pri imp-drop-btn" htmlFor="imp-file-input">
                {reading ? '파일 읽는 중...' : '엑셀·CSV 파일 선택'}
              </label>
            </div>
          )}

          {infoMsg && <div className="imp-banner amber" data-testid="imp-info">ℹ {infoMsg}</div>}
          {error && <div className="imp-banner bad" role="alert" data-testid="imp-error">{error}</div>}

          {parsed && (
            <>
              {ht ? (
                <>
                  {ht.stats.clients > 0 && (
                  <div className="imp-ht-banner" data-testid="imp-ht-banner">
                    <div className="t">
                      ✅ 홈택스 발급목록 원본 감지됨 (
                      {[
                        ht.stats.salesInvoices > 0 ? `매출 ${ht.stats.salesInvoices}건` : '',
                        ht.stats.purchaseInvoices > 0 ? `매입 ${ht.stats.purchaseInvoices}건` : '',
                      ].filter(Boolean).join(' · ') || '0건'}
                      {' '}→ 중복 통합 거래처 {ht.stats.clients}곳)
                    </div>
                    <div className="sub">
                      {[
                        `원본 ${ht.stats.rawRows}행`,
                        ht.files.length > 1 ? `파일 ${ht.files.length}개` : '',
                        ht.stats.dupItemRows > 0 ? `품목 여러 줄 ${ht.stats.dupItemRows}행 합침` : '',
                        ht.stats.biz > 0 ? `사업자 ${ht.stats.biz}곳` : '',
                        ht.stats.masked > 0 ? `개인 ${ht.stats.masked}곳(주민번호 가림)` : (ht.stats.person > 0 ? `개인 ${ht.stats.person}곳` : ''),
                        `총 공급가액 ${ht.stats.supplyTotal.toLocaleString('ko-KR')}원`,
                      ].filter(Boolean).join(' · ')}
                    </div>
                    {ht.stats.masked > 0 && (
                      <div className="warn">⚠ 개인 {ht.stats.masked}곳은 주민번호 뒷자리가 가려져 있어요 — 재발급 전 주민번호 확인 필요</div>
                    )}
                  </div>
                  )}

                  {ht.warnings.map((w, i) => (
                    w.type === 'companyMismatch' || w.type === 'unknownDirection' ? (
                      <div className="imp-banner bad" role="alert" key={`${w.type}-${i}`} data-testid={`imp-ht-blocked-${i}`}>
                        ⛔ {w.file ? <b>{w.file}</b> : null}{w.file ? ' — ' : ''}{w.message} · 처리하지 않았어요
                      </div>
                    ) : (
                      <div className="imp-banner amber" key={`${w.type}-${i}`} data-testid={`imp-ht-warn-${i}`}>
                        ⚠ {w.message}
                      </div>
                    )
                  ))}

                  <div className="imp-ht-files">
                    {ht.files.map((f, i) => (
                      <div className={`imp-ht-file${f.blocked ? ' bad' : ''}`} key={`${f.fileName}-${i}`} data-testid={`imp-ht-file-${i}`}>
                        <span className="imp-file-ic">{/\.xlsx$/i.test(f.fileName) ? 'XLSX' : 'XLS'}</span>
                        <div className="imp-ht-file-t">
                          <b>{f.fileName}</b>
                          <span>
                            {f.blocked
                              ? `⛔ 차단됨 — ${f.blockReason}`
                              : `${f.rowCount}행 · ${f.direction === 'sales' ? '매출' : '매입'} · 시트 「${f.sheetName}」 · 헤더 ${f.headerRowNumber}행 · ${f.columnCount}열`}
                          </span>
                        </div>
                        {!f.blocked && f.direction && (
                          <em className={`imp-ht-dir ${f.direction}`}>{f.direction === 'sales' ? '매출' : '매입'}</em>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="imp-ht-fileacts">
                    {ht.files.length > 1 && (
                      <span className="imp-ht-split">파일 {ht.files.length}개 동시 선택 — 한 목록으로 합쳐 통합했어요</span>
                    )}
                    <label className="imp-file-btn" htmlFor="imp-file-input">{reading ? '읽는 중...' : '다른 파일'}</label>
                    <button type="button" className="imp-file-btn" onClick={resetFile} disabled={busy}>파일 빼기</button>
                  </div>
                  <div className="imp-ht-dirnote">
                    방향 판별: 공급자사업자등록번호(E) == {companyName || '우리 회사'}{' '}
                    {companyBizNo ? formatBizNo10(companyBizNo) : '(사업자번호 미설정)'} → 매출(거래처=공급받는자) · 공급받는자(J) == 회사 → 매입(거래처=공급자) · 제목·파일명은 보조
                  </div>

                  {(() => {
                    const firstGood = ht.files.find((f) => !f.blocked && f.traderCols);
                    const tc = firstGood?.traderCols;
                    if (!tc) return null;
                    const dirLabel = firstGood?.direction === 'purchase' ? '매입 파일 기준(공급자)' : '매출 파일 기준(공급받는자)';
                    const maps = [
                      { label: '상호(현장명)', req: '필수', val: tc.name, missing: false },
                      { label: '사업자등록번호', req: '필수', val: tc.bizNo, missing: false },
                      { label: '대표자(성명)', req: '필수', val: tc.ceo, missing: false },
                      { label: '이메일', req: '권장', val: tc.email || '— 없음', missing: !tc.email },
                      { label: '주소', req: '선택', val: tc.address || '— 없음', missing: !tc.address },
                      { label: '종사업장번호', req: '선택', val: tc.branchNo || '— 없음', missing: !tc.branchNo },
                      { label: '업태', req: '선택', val: '— 원본 없음 · 기존 값 유지', missing: true },
                      { label: '종목', req: '선택', val: '— 원본 없음 · 기존 값 유지', missing: true },
                      { label: '승강기번호', req: '선택', val: '— 원본 없음 · 이름·주소·번호로 매칭', missing: true },
                    ];
                    return (
                      <>
                        <div className="imp-sec">
                          <b>홈택스 발급목록 자동 매핑</b>
                          <span>{firstGood?.columnCount}열 머리글 이름·블록 순서로 인식 · {dirLabel}</span>
                          <em className="imp-auto">자동 인식 9 / 9</em>
                        </div>
                        <div className="imp-ht-summary" data-testid="imp-ht-mapping">
                          {maps.map((m) => (
                            <div className={`imp-ht-map${m.missing ? ' missing' : ''}`} key={m.label}>
                              <div className="lb">
                                {m.label} <em className={m.req === '필수' ? '' : 'opt'}>{m.req}</em>
                              </div>
                              <div className="val">{m.missing ? m.val : `✓ ${m.val}`}</div>
                            </div>
                          ))}
                        </div>
                      </>
                    );
                  })()}

                  {ht.clients.length > 0 && (
                    <div className="imp-ht-merge" data-testid="imp-ht-merge">
                      <button type="button" onClick={() => setMergeOpen((v) => !v)} aria-expanded={mergeOpen}>
                        <b>{mergeOpen ? '▼' : '▶'} 중복 통합 내역 — 원본 {ht.stats.rawRows}행 → {ht.stats.clients}곳</b>
                        <span>승인번호 중복 {ht.stats.dupItemRows}행 합침 · 최신 작성일자/전송일자 행 우선 · 빈칸은 이전 행 값으로 보충</span>
                        <em>{mergeOpen ? '접기 ▲' : '자세히 ▼'}</em>
                      </button>
                      {mergeOpen && (
                        <div className="imp-ht-merge-b">
                          {ht.clients.map((c) => {
                            const bits = [`원본 ${c.sourceRowCount}건 → 1곳`];
                            if (c.invoices < c.sourceRowCount) bits.push(`같은 승인번호 ${c.sourceRowCount - c.invoices}행 합침(품목 여러 줄)`);
                            if (c.sourceRowCount > 1) {
                              bits.push(c.firstDate && c.firstDate !== c.lastDate
                                ? `최신 ${c.lastDate} (기간 ${c.firstDate} ~ ${c.lastDate})`
                                : `최신 ${c.lastDate}`);
                            }
                            if (c.emailFilledFrom) bits.push(`최신 행 이메일 빈칸 → 이전 행 ${c.email} 보충`);
                            if (c.taxKind === 'personMasked') bits.push('주민번호 가림 · 13자리 입력 전 저장 보류');
                            if (c.branchNo) bits.push(`종사업장 ${c.branchNo}`);
                            return (
                              <div className="imp-ht-merge-i" key={c.key}>
                                <b>
                                  {c.name || '(상호 없음)'}{c.taxKind === 'personMasked' ? ' · 개인' : ''}{' '}
                                  <small>{c.idDisplay}</small>
                                </b>
                                <span>{bits.join(' · ')}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {ht.clients.length === 0 && ht.blockedFiles.length > 0 && (
                    <div className="imp-banner bad" data-testid="imp-ht-allblocked">
                      ⛔ 처리할 수 있는 홈택스 발급목록 파일이 없어요 — 우리 회사({companyName || '회사'}
                      {companyBizNo ? ` ${formatBizNo10(companyBizNo)}` : ''}) 사업자등록번호로 발급된 발급목록 파일을 올려 주세요.
                    </div>
                  )}
                </>
              ) : (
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
                </>
              )}

              {rows.length > 0 && (
                <>
              <div className="imp-sec">
                <b>매칭 결과</b>
                <span>
                  {ht
                    ? '현장명 정규화 → 주소 → 사업자번호 → 유사 후보 · 홈택스 발급목록에는 승강기번호가 없어 ① 단계를 건너뜁니다 · 확인 필요·못 찾음은 기본 건너뛰기(보류)'
                    : '승강기번호 → 현장명 정규화 → 주소 → 사업자번호 → 유사 후보 · 확인 필요·못 찾음은 기본 건너뛰기(보류)'}
                </span>
              </div>
              <div className="imp-chips" role="group" aria-label="매칭 결과 분류 필터">
                {filterChips.filter((c) => !(ht && c.key === 'duplicate')).map((c) => (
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
                {ht && (
                  <span className="imp-ht-count" data-testid="imp-ht-count">통합 거래처 {counts.all}곳 · 중복 0</span>
                )}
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
                        <th>{ht ? '홈택스 통합 거래처 (상호 · 등록번호 · 대표자 · 이메일 · 통합 건수)' : '엑셀 행 (상호 · 사업자번호 · 대표자 · 이메일 · 주소)'}</th>
                        <th>연결 현장 / 선택</th>
                        <th>반영될 값</th>
                        <th>저장</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.slice(0, visible).map((r) => (
                        <tr key={r.rowNo} data-rowno={r.rowNo} data-status={r.status} className={`imp-tr ${r.status === 'diff' ? 'rw' : r.status === 'check' ? 'rw' : r.status === 'unmatched' ? 'rb' : ''}`}>
                          <td>{renderStatusBadge(r)}</td>
                          <td>{renderRowEx(r)}</td>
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
                      <span className="imp-card-no">{r.rowNo}{ht ? '번' : '행'}</span>
                      {renderSaveState(r)}
                    </div>
                    {renderRowEx(r)}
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
                <span>표시 {Math.min(visible, filteredRows.length)} / {filteredRows.length}{ht ? '곳' : '행'} (전체 {rows.length}{ht ? '곳' : '행'})</span>
                <span>수정 <b>{updateCount}곳</b> · 신규 <b>{insertCount}곳</b> · 건너뛰기 <b>{plan.skipped}{ht ? '곳' : '행'}</b></span>
              </div>

              {/* 전역 덮어쓰기 세그먼트 — 기본: 빈칸만 채우기 */}
              <div className="imp-ht-owrow" data-testid="imp-ht-owrow">
                <div className="lb">
                  <b>기존 값이 있는 현장</b>
                  <span>기본: 빈칸만 채우기 — 기존 값 다름 {counts.diff}곳은 체크해야 반영</span>
                </div>
                <div className="imp-ht-seg" role="group" aria-label="기존 값 덮어쓰기 모드">
                  <button
                    type="button"
                    className={!overwriteAll ? 'on' : ''}
                    aria-pressed={!overwriteAll}
                    data-testid="imp-ht-seg-fill"
                    onClick={() => setOverwriteMode(false)}
                  >
                    빈칸만 채우기 (기본)
                  </button>
                  <button
                    type="button"
                    className={overwriteAll ? 'on' : ''}
                    aria-pressed={overwriteAll}
                    data-testid="imp-ht-seg-over"
                    onClick={() => setOverwriteMode(true)}
                  >
                    최신 정보로 덮어쓰기
                  </button>
                </div>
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
                </>
              )}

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
                        <b>저장 시 기존 현장 수정 {updateCount}곳 · 신규 {insertCount}곳</b> · 건너뛰기 {plan.skipped}{ht ? '곳' : '행'} · 빈칸은 덮어쓰지 않아요 · 신규는 선택한 행만 추가돼요
                        {heldCount > 0 && (
                          <span className="imp-ht-heldnote"> · ⚠ 가림 주민번호 {heldCount}곳은 13자리 입력 전까지 보류</span>
                        )}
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
  lockNew = false,
}: {
  row: ImportRow;
  sites: SiteMatchTarget[];
  siteById: Map<string, SiteMatchTarget>;
  onPick: (siteId: string) => void;
  /** 가림 주민번호 13자리 입력 전에는 신규 현장 등록 잠금 */
  lockNew?: boolean;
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
        <option value="__new__" disabled={!row.values.name.trim() || lockNew}>
          ＋ 신규 현장으로 등록{lockNew ? ' (주민번호 13자리 입력 후 가능)' : ''}
        </option>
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
