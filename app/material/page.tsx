'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { accountTypeOf } from '@/lib/account';
import SearchBar from '@/components/ui/SearchBar';
import PdfmIcon from '@/components/ui/PdfmIcon';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';
import { displaySiteName, shortSiteId } from '@/lib/site-name';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';
import { notifyStatusChange } from '@/lib/statusPush';

const KST_TZ = 'Asia/Seoul';

/** UTC ISO 문자열 → Asia/Seoul 기준 'YYYY-MM-DD' (date) / 'YYYY-MM-DD HH:mm' (datetime) */
function fmtKST(iso?: string | null, mode: 'date' | 'datetime' = 'date'): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KST_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  if (mode === 'date') return date;
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${date} ${hour}:${get('minute')}`;
}

/** 이 순간이 속한 Asia/Seoul 연·월 (UTC 00~09시에도 서울 날짜 기준) */
function kstYearMonth(d: Date = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: KST_TZ, year: 'numeric', month: '2-digit' }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return { year: Number(get('year')), month: Number(get('month')) };
}

// ── 자재 신청 PDF 모달 — 기간 프리셋 (KST 날짜) ──
type PdfPresetKey = 'month' | 'prev' | '3m' | 'all' | 'custom';
const PDF_PRESETS: { key: 'month' | 'prev' | '3m' | 'all'; label: string }[] = [
  { key: 'month', label: '이번 달' },
  { key: 'prev', label: '지난 달' },
  { key: '3m', label: '최근 3개월' },
  { key: 'all', label: '전체' },
];
const pad2 = (n: number) => String(n).padStart(2, '0');
const daysInMonth = (y: number, m: number) => new Date(y, m, 0).getDate();
const prevYm = (ym: { year: number; month: number }, back: number) => {
  let y = ym.year, m = ym.month - back;
  while (m < 1) { m += 12; y -= 1; }
  return { year: y, month: m };
};
const pdfRangeOf = (key: string): { from: string; to: string } => {
  const now = kstYearMonth();
  if (key === 'month') return { from: `${now.year}-${pad2(now.month)}-01`, to: `${now.year}-${pad2(now.month)}-${pad2(daysInMonth(now.year, now.month))}` };
  if (key === 'prev') { const p = prevYm(now, 1); return { from: `${p.year}-${pad2(p.month)}-01`, to: `${p.year}-${pad2(p.month)}-${pad2(daysInMonth(p.year, p.month))}` }; }
  if (key === '3m') { const p = prevYm(now, 2); return { from: `${p.year}-${pad2(p.month)}-01`, to: `${now.year}-${pad2(now.month)}-${pad2(daysInMonth(now.year, now.month))}` }; }
  return { from: '', to: '' };
};

type StatusKey = '신청중' | '접수' | '수령' | '교체완료' | '반려';

const STATUS_KEYS: StatusKey[] = ['신청중', '접수', '수령', '교체완료', '반려'];
const STATUS_LABEL: Record<string, string> = {
  신청중: '신청중',
  접수: '접수',
  수령: '수령',
  교체완료: '교체완료',
  반려: '반려',
};
const STATUS_CHIP: Record<string, string> = {
  신청중: 'st-new',
  접수: 'st-step',
  수령: 'st-hold',
  교체완료: 'st-done',
  반려: 'st-rej',
};

const UNIT_OPTIONS = ['EA', 'SET', 'M'];

type MaterialRequest = {
  id: string;
  company_id: string;
  site_id: string;
  site_name: string;
  team?: string;
  contract_type?: string;
  hogi_no: string;
  material_name: string;
  part_number?: string;
  spec?: string;
  quantity: number;
  unit: string;
  reason?: string;
  requester_name?: string;
  requester_uid?: string;
  status: string;
  note?: string;
  request_at?: string;
  dispatched_at?: string;
  received_at?: string;
  replaced_at?: string;
  created_at?: string;
  updated_at?: string;
};

type Site = {
  id: string;
  site_name: string;
  name?: string;
  company_id: string;
  team?: string;
  contract_type?: string;
};

type Elevator = {
  id: string;
  site_id: string;
  dong?: string;
  hogi_no: string;
  installation_place?: string;
};

type UserInfo = {
  id: string;
  email: string;
  company_id: string;
  role: string;
  name?: string;
  team?: string;
  super_admin?: boolean;
};

// ── 상세 시트(.lf-mdt) 표시 도우미 ───────────────────────────────────────
type DetailStep = { key: string; label: string; at?: string | null; cls: 'done' | 'cur' | 'stop' | 'todo'; link: boolean };

/** 진행 단계 4단계: 신청 → 접수·분출 → 수령 → 교체완료 (완료 ✓ · 현재 링 · 반려는 대기 점선) */
function detailStepsOf(item: MaterialRequest): DetailStep[] {
  const raw = [
    { key: 'req', label: '신청', at: item.request_at || item.created_at },
    { key: 'disp', label: '접수·분출', at: item.dispatched_at },
    { key: 'recv', label: '수령', at: item.received_at },
    { key: 'repl', label: '교체완료', at: item.replaced_at },
  ];
  const curIdx = item.status === '신청중' ? 1 : item.status === '접수' ? 2 : item.status === '수령' ? 3 : -1;
  const steps: DetailStep[] = raw.map((s, i) => {
    let cls: DetailStep['cls'];
    if (s.at) cls = 'done';
    else if (i === curIdx && item.status !== '반려') cls = 'cur';
    else if (item.status === '반려') cls = 'stop';
    else cls = 'todo';
    return { ...s, cls, link: false };
  });
  return steps.map((s, i) => ({
    ...s,
    link: s.cls === 'done' && i < 3 && (steps[i + 1].cls === 'done' || steps[i + 1].cls === 'cur'),
  }));
}

function stateWordOf(status: string): string {
  if (status === '신청중') return '관리자 접수 대기';
  if (status === '접수') return '분출 완료 · 현장 수령 대기';
  if (status === '수령') return '수령 완료 · 교체 대기';
  if (status === '교체완료') return '교체 완료';
  return '반려된 신청';
}

function hintOf(status: string): string {
  if (status === '신청중') return '접수 처리하면 접수·분출 일시가 지금 시각으로 기록됩니다.';
  if (status === '접수') return '수령 처리하면 수령 일시가 지금 시각으로 기록됩니다.';
  if (status === '수령') return '교체완료 처리하면 교체 일시가 지금 시각으로 기록됩니다.';
  if (status === '교체완료') return '되돌리면 수령 상태로 돌아가고 교체 일시가 지워집니다.';
  return '반려된 신청입니다. 기록을 삭제할 수 있습니다.';
}

const shortStamp = (iso?: string | null): string => {
  const t = fmtKST(iso, 'datetime');
  return t === '-' ? '—' : t.slice(5);
};

export default function MaterialPage() {
  const confirm = useConfirm();
  const toast = useToast();
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [requests, setRequests] = useState<MaterialRequest[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [elevatorsAll, setElevatorsAll] = useState<Elevator[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [teamFilter, setTeamFilter] = useState('전체');
  const [page, setPage] = useState(1);

  // ✅ 이번 달 기준으로 자재신청 목록을 보여주기 위한 월 상태 (Asia/Seoul 기준)
  const [monthCursor, setMonthCursor] = useState(() => kstYearMonth());

  const PAGE_SIZE = 20;

  // 상세 모달은 id만 들고 있고, 실제 내용은 requests 에서 매번 최신으로 찾는다
  const [detailId, setDetailId] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  // 반려 사유 입력 시트 (P1-1 공통 ConfirmSheet 골격 .lf-fb-* + 필수 textarea)
  const [rejectTarget, setRejectTarget] = useState<MaterialRequest | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const [pdfModal, setPdfModal] = useState(false);
  const [pdfSiteId, setPdfSiteId] = useState('');
  const [pdfStart, setPdfStart] = useState('');
  const [pdfEnd, setPdfEnd] = useState('');
  const [pdfStatus, setPdfStatus] = useState('전체');
  const [pdfPreset, setPdfPreset] = useState<PdfPresetKey>('all');
  const [pdfBusy, setPdfBusy] = useState(false);

  // ✅ 자재신청 등록 모달 관련 상태
  const [registerModal, setRegisterModal] = useState(false);

  // 현장 검색(콤보박스)
  const [regSiteId, setRegSiteId] = useState('');
  const [regSiteQuery, setRegSiteQuery] = useState('');
  const [regSiteOpen, setRegSiteOpen] = useState(false);

  // 호기 검색(콤보박스)
  const [regHogi, setRegHogi] = useState('');
  const [regHogiOpen, setRegHogiOpen] = useState(false);

  const [regMaterial, setRegMaterial] = useState('');
  const [regPartNumber, setRegPartNumber] = useState('');
  const [regSpec, setRegSpec] = useState('');
  const [regQuantity, setRegQuantity] = useState(1);
  const [regUnit, setRegUnit] = useState('EA');
  const [regReason, setRegReason] = useState('');
  const [registerLoading, setRegisterLoading] = useState(false);

  const chanRef = useRef<any>(null);
  const rtTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ✅ 핵심: site_id 기준으로 조회
  const loadAll = async (uid?: string, cid?: string, opts?: { silent?: boolean }) => {
    const silent = !!opts?.silent;
    try {
      if (!silent) setLoading(true);
      const targetCid = cid || userInfo?.company_id;
      if (!targetCid) return;

      // 1. 내 회사 현장 목록 (team, contract_type 포함)
      const { data: siteData } = await supabase
        .from('sites')
        .select('id, site_name, name, company_id, team, contract_type')
        .eq('company_id', targetCid);
      setSites(siteData || []);

      // 2. 승강기(호기) 목록 - 등록 모달의 호기 검색용
      // ・Supabase(Data API)는 1회 최대 1,000행만 돌려준다(Max rows=1000) → .order('id') + .range() 로 끝까지 받는다
      //   (이 처리가 없으면 1,000대 이후 호기가 호기 검색에서 사라진다 — 2027-01-01)
      const elevData: Elevator[] = [];
      let elevFailed = false;
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data, error: elevError } = await supabase
          .from('elevators')
          .select('id, site_id, dong, hogi_no, installation_place')
          .eq('company_id', targetCid)
          .order('id')
          .range(from, from + PAGE - 1);
        if (elevError) {
          console.error('엘리베이터 로딩 실패:', elevError);
          elevFailed = true;
          break;
        }
        elevData.push(...((data || []) as Elevator[]));
        if (!data || data.length < PAGE) break;
      }
      if (!elevFailed) setElevatorsAll(elevData);

      // 3. company_id 기준으로 자재신청 조회 (site_id 매칭 실패로 누락되는 문제 방지)
      const { data: reqData, error: reqError } = await supabase
        .from('material_requests')
        .select('*')
        .eq('company_id', targetCid)
        .order('created_at', { ascending: false });

      if (reqError) throw reqError;
      setRequests(reqData || []);
    } catch (e) {
      console.error('로드 실패:', e);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: userData } = await supabase
        .from('users')
        .select('*')
        .eq('id', user.id)
        .single();
      if (userData) {
        setUserInfo(userData);
        await loadAll(user.id, userData.company_id);
        subscribeRealtime(userData.company_id);
      }
    };
    init();
    return () => {
      if (chanRef.current) supabase.removeChannel(chanRef.current);
      if (rtTimer.current) clearTimeout(rtTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 실시간 변경 → 화면 전체 깜빡임 없이(로딩 화면 없이) 조용히 다시 불러온다
  const subscribeRealtime = (cid: string) => {
    if (chanRef.current) supabase.removeChannel(chanRef.current);
    const chan = supabase
      .channel(`material-web-${cid}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'material_requests',
      }, () => {
        if (rtTimer.current) clearTimeout(rtTimer.current);
        rtTimer.current = setTimeout(() => { loadAll(undefined, cid, { silent: true }); }, 250);
      })
      .subscribe();
    chanRef.current = chan;
  };

  // ─── 권한 (관리자 또는 해당 팀 팀원 / 개인은 내 기록 전체를 혼자 처리) ───
  const isAdmin = !!userInfo && (userInfo.role === 'admin' || userInfo.super_admin === true);
  const isPersonal = accountTypeOf(userInfo) === 'personal';
  const myTeam = (userInfo?.team || '').trim();
  const sameTeam = (item: MaterialRequest) => {
    const t = (item.team || '').trim();
    return !!t && !!myTeam && t === myTeam;
  };
  const canDispatch = (item: MaterialRequest) => isAdmin || isPersonal;
  const canReceive = (item: MaterialRequest) => isAdmin || isPersonal || sameTeam(item);
  // 개인은 승인/반려 개념이 없다 (혼자 쓰는 기록)
  const canReject = (item: MaterialRequest) => isAdmin && !isPersonal;
  const canUndoReplace = (item: MaterialRequest) => (isAdmin || isPersonal) && item.status === '교체완료';
  const canDeleteItem = (item: MaterialRequest) => isAdmin || isPersonal || (!!userInfo && item.requester_uid === userInfo.id && item.status === '신청중');

  // 자재 신청 행의 현장명 — 스냅샷(site_name)이 비면 sites 행으로 보정
  const requestSiteLabel = (r: { site_id: string; site_name?: string | null }) => {
    const snap = String(r.site_name ?? '').trim();
    if (snap) return snap;
    const s = sites.find(x => x.id === r.site_id);
    return s ? displaySiteName(s) : `(현장명 없음 · ID ${shortSiteId(r.site_id)})`;
  };

  // 상세는 항상 requests 의 최신 행을 본다 (실시간/처리 후 자동 최신화)
  const detailItem = useMemo(
    () => (detailId ? requests.find(r => r.id === detailId) || null : null),
    [requests, detailId],
  );

  // ─── 상태 변경 확인 단계 (P1-1 공통 useConfirm/useToast) ───
  const confirmDetails = (item: MaterialRequest) => {
    const hogi = formatHogi(item.hogi_no);
    return [
      { label: '현장', value: `${requestSiteLabel(item)}${hogi ? ` · ${hogi}` : ''}` },
      { label: '자재', value: `${item.material_name} ${item.quantity}${item.unit}` },
    ];
  };

  // 실제 반영: 상태에 따라 일시·비고 기록 → 알림 → 조용히 새로고침 (기존 로직 100% 유지)
  const applyStatusChange = async (item: MaterialRequest, next: StatusKey, note = '') => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      const nowIso = new Date().toISOString();
      const updateData: Record<string, unknown> = { status: next, updated_at: nowIso };
      if (next === '접수') updateData.dispatched_at = nowIso;
      if (next === '수령') updateData.received_at = nowIso;
      if (next === '교체완료') updateData.replaced_at = nowIso;
      if (next === '반려') updateData.note = note.trim();
      const { error } = await supabase
        .from('material_requests')
        .update(updateData)
        .eq('id', item.id);
      if (error) throw error;
      // 상태 변경 알림 — 신청자 본인(관리자 본인이면 제외). 실패해도 저장은 그대로 완료.
      void notifyStatusChange({
        recipientIds: [item.requester_uid],
        title: `[자재] ${STATUS_LABEL[next] || next}`,
        body: `${item.site_name} ${item.material_name}${next === '반려' && note.trim() ? ` · ${note.trim()}` : ''}`.trim(),
        url: '/material',
        tag: `material-${item.id}`,
        currentUserId: userInfo?.id,
      });
      await loadAll(undefined, undefined, { silent: true });
      toast.success(`${STATUS_LABEL[next] || next} 상태로 변경했습니다.`);
    } catch (e) {
      console.error('처리 실패:', e);
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setActionLoading(false);
    }
  };

  const applyUndoReplace = async (item: MaterialRequest) => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      const { error } = await supabase
        .from('material_requests')
        .update({ status: '수령', replaced_at: null, updated_at: new Date().toISOString() })
        .eq('id', item.id);
      if (error) throw error;
      // 상태 변경 알림 — 신청자 본인(관리자 본인이면 제외). 실패해도 저장은 그대로 완료.
      void notifyStatusChange({
        recipientIds: [item.requester_uid],
        title: '[자재] 수령으로 되돌림',
        body: `${item.site_name} ${item.material_name}`.trim(),
        url: '/material',
        tag: `material-${item.id}`,
        currentUserId: userInfo?.id,
      });
      await loadAll(undefined, undefined, { silent: true });
      toast.success('교체완료를 수령 상태로 되돌렸습니다.');
    } catch (e) {
      console.error('처리 실패:', e);
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setActionLoading(false);
    }
  };

  const applyDelete = async (item: MaterialRequest) => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      const { error } = await supabase.from('material_requests').delete().eq('id', item.id);
      if (error) throw error;
      if (detailId === item.id) setDetailId(null);
      await loadAll(undefined, undefined, { silent: true });
      toast.success('자재신청을 삭제했습니다.');
    } catch (e) {
      console.error('처리 실패:', e);
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setActionLoading(false);
    }
  };

  const requestStatusChange = async (item: MaterialRequest, next: StatusKey) => {
    if (actionLoading) return;
    if (next === '접수' && !canDispatch(item)) {
      toast.error('접수 처리는 관리자만 할 수 있습니다.');
      return;
    }
    if ((next === '수령' || next === '교체완료') && !canReceive(item)) {
      toast.error('이 현장의 팀원 또는 관리자만 처리할 수 있습니다.');
      return;
    }
    if (next === '반려') {
      if (!canReject(item)) {
        toast.error('반려 처리는 관리자만 할 수 있습니다.');
        return;
      }
      // 위험 확인 시트 — 반려 사유 필수 입력 (첫 포커스 '취소')
      setRejectNote(item.note || '');
      setRejectTarget(item);
      return;
    }
    const label = STATUS_LABEL[next] || next;
    const bodies: Record<string, string> = {
      접수: '접수·분출 일시가 지금 시각으로 기록됩니다.',
      수령: '현장에서 자재를 수령했으면 처리해 주세요. 수령 일시가 지금 시각으로 기록됩니다.',
      교체완료: '자재 교체를 마쳤으면 완료 처리해 주세요. 교체 일시가 지금 시각으로 기록됩니다.',
    };
    const ok = await confirm({
      title: `${label} 처리할까요?`,
      body: bodies[next] || '상태를 변경할까요?',
      confirmLabel: `${label} 처리`,
      details: confirmDetails(item),
    });
    if (!ok) return;
    await applyStatusChange(item, next);
  };

  const requestUndo = async (item: MaterialRequest) => {
    if (actionLoading) return;
    if (!canUndoReplace(item)) {
      toast.error('교체완료 되돌리기는 관리자만 할 수 있습니다.');
      return;
    }
    const ok = await confirm({
      title: '교체완료를 되돌릴까요?',
      body: '상태를 수령으로 되돌리고 교체 일시를 지웁니다. 접수·수령 일시는 그대로 남습니다.',
      confirmLabel: '되돌리기',
      details: confirmDetails(item),
    });
    if (!ok) return;
    await applyUndoReplace(item);
  };

  const requestDelete = async (item: MaterialRequest) => {
    if (actionLoading) return;
    if (!canDeleteItem(item)) {
      toast.error('삭제 권한이 없습니다.');
      return;
    }
    const ok = await confirm({
      title: '자재신청을 삭제할까요?',
      body: '삭제하면 되돌릴 수 없습니다.',
      confirmLabel: '삭제',
      danger: true,
      details: confirmDetails(item),
    });
    if (!ok) return;
    await applyDelete(item);
  };

  const submitReject = async () => {
    const item = rejectTarget;
    if (!item || actionLoading) return;
    const note = rejectNote.trim();
    if (!note) return;
    setRejectTarget(null);
    setRejectNote('');
    await applyStatusChange(item, '반려', note);
  };

  // ─── 모달 공통: Esc 닫기 · body 스크롤 잠금 ───
  const anyModal = !!rejectTarget || registerModal || pdfModal || !!detailItem;
  useEffect(() => {
    if (!anyModal) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [anyModal]);

  useEffect(() => {
    if (!anyModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // P1-1 확인 시트(ConfirmSheet)·반려 사유 시트가 떠 있으면 그쪽 Esc 처리를 따른다
      if (document.querySelector('.lf-fb-ov')) return;
      if (registerModal) { if (!registerLoading) closeRegister(); return; }
      if (pdfModal) { setPdfModal(false); return; }
      if (detailItem) setDetailId(null);
    };
    // 캡처 단계 등록: 확인 시트(ConfirmSheet·RejectSheet)보다 먼저 떠 있는지 확인해
    // 시트 Esc 가 상세 모달까지 함께 닫아 버리지 않도록 한다
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyModal, registerModal, pdfModal, detailItem, registerLoading]);

  // 모바일 뒤로가기: 맨 위 모달 1개씩 닫기 (상세 위 확인 시트는 ConfirmSheet·RejectSheet 가 각자 등록)
  useBackClose(!!detailId, () => setDetailId(null));
  useBackClose(pdfModal, () => setPdfModal(false));
  useBackClose(registerModal, () => { if (!registerLoading) closeRegister(); });

  // ✅ 자재신청 등록 폼 초기화
  function resetRegisterForm() {
    setRegSiteId('');
    setRegSiteQuery('');
    setRegSiteOpen(false);
    setRegHogi('');
    setRegHogiOpen(false);
    setRegMaterial('');
    setRegPartNumber('');
    setRegSpec('');
    setRegQuantity(1);
    setRegUnit('EA');
    setRegReason('');
  }

  function closeRegister() {
    setRegisterModal(false);
    resetRegisterForm();
  }

  // ✅ 자재신청 등록 처리 (team, contract_type은 선택한 현장에서 자동으로 가져옴)
  const handleRegister = async () => {
    if (!regSiteId || !regMaterial.trim()) {
      toast.error('현장과 자재명을 입력해주세요.');
      return;
    }
    const qty = Number(regQuantity);
    if (!Number.isInteger(qty) || qty < 1) {
      toast.error('수량은 1 이상의 정수만 입력할 수 있습니다.');
      return;
    }
    setRegisterLoading(true);
    try {
      const site = sites.find(s => s.id === regSiteId);
      const nowIso = new Date().toISOString();
      // 개인은 승인 단계 없이 바로 '접수'로 저장 → 수령·교체완료만 누르면 된다.
      const { error } = await supabase.from('material_requests').insert({
        company_id: userInfo?.company_id,
        site_id: regSiteId,
        site_name: (site?.site_name || site?.name || '').trim(),
        team: isPersonal ? null : (site?.team || null),
        contract_type: site?.contract_type || null,
        hogi_no: regHogi,
        material_name: regMaterial.trim(),
        part_number: regPartNumber || null,
        spec: regSpec || null,
        quantity: qty,
        unit: regUnit,
        reason: regReason || null,
        requester_name: userInfo?.name || userInfo?.email,
        requester_uid: userInfo?.id,
        status: isPersonal ? '접수' : '신청중',
        ...(isPersonal ? { dispatched_at: nowIso } : {}),
        request_at: nowIso,
      });
      if (error) throw error;
      setRegisterModal(false);
      resetRegisterForm();
      await loadAll(undefined, undefined, { silent: true });
      toast.success(isPersonal ? '자재기록이 등록되었습니다.' : '자재신청이 등록되었습니다.');
    } catch (e) {
      console.error('등록 실패:', e);
      toast.error('자재신청 등록에 실패했습니다.');
    } finally {
      setRegisterLoading(false);
    }
  };

  // ✅ 관리자는 전체 현장, 팀원은 자기 팀 현장만
  const availableSites = useMemo(() => {
    return sites.filter(s => isAdmin ? true : s.team === userInfo?.team);
  }, [sites, userInfo, isAdmin]);

  // ✅ 입력한 검색어로 현장 목록 필터링 — 표시명(site_name || name || 방어) 기준
  const filteredSiteOptions = useMemo(() => {
    const list = availableSites;
    if (!regSiteQuery.trim()) return list;
    const q = regSiteQuery.toLowerCase();
    return list.filter(s => displaySiteName(s).toLowerCase().includes(q) || (s.name || '').toLowerCase().includes(q));
  }, [availableSites, regSiteQuery]);

  // ✅✅ 선택한 현장에 속한 호기 목록
  const getHogiNum = (h: string) =>
    parseInt((h || '').replace(/[^0-9]/g, '') || '0');

  const hogiOptions = useMemo(() => {
    const list = elevatorsAll.filter(e => e.site_id === regSiteId);

    const sorted = [...list].sort((a, b) => {
      const dongA = a.dong || '';
      const dongB = b.dong || '';
      if (dongA !== dongB) return dongA.localeCompare(dongB, 'ko', { numeric: true });
      return getHogiNum(a.hogi_no) - getHogiNum(b.hogi_no);
    });

    return sorted.map(e => ({
      id: e.id,
      label: e.installation_place
        ? e.installation_place
        : e.dong
        ? `${e.dong} ${e.hogi_no || '호기'}`
        : (e.hogi_no || '호기'),
    }));
  }, [elevatorsAll, regSiteId]);

  // ✅ 입력한 검색어로 호기 목록 필터링
  const filteredHogiOptions = useMemo(() => {
    if (!regHogi.trim()) return hogiOptions;
    const q = regHogi.toLowerCase();
    return hogiOptions.filter(o => o.label.toLowerCase().includes(q));
  }, [hogiOptions, regHogi]);

  // ✅ 선택된 달(monthCursor) 기준으로 자재신청만 먼저 걸러냄 — Asia/Seoul 날짜 기준
  const monthlyRequests = useMemo(() => {
    const ym = `${monthCursor.year}-${String(monthCursor.month).padStart(2, '0')}`;
    return requests.filter(r => {
      const dateStr = r.request_at || r.created_at;
      if (!dateStr) return false;
      return fmtKST(dateStr, 'date').slice(0, 7) === ym;
    });
  }, [requests, monthCursor]);

  // 필터링 (이번 달 목록 기준으로 상태/팀/검색 적용)
  const filtered = useMemo(() => {
    let list = monthlyRequests;
    if (statusFilter !== '전체') list = list.filter(r => r.status === statusFilter);
    if (teamFilter !== '전체') list = list.filter(r => r.team === teamFilter);
    if (search.trim()) {
      const s = search.trim().toLowerCase();
      list = list.filter(r =>
        requestSiteLabel(r).toLowerCase().includes(s) ||
        r.material_name?.toLowerCase().includes(s) ||
        r.hogi_no?.toLowerCase().includes(s) ||
        r.requester_name?.toLowerCase().includes(s)
      );
    }
    return list;
  }, [monthlyRequests, statusFilter, teamFilter, search]);

  const teams = useMemo(() => {
    const t = new Set(monthlyRequests.map(r => r.team).filter(Boolean));
    return ['전체', ...Array.from(t)] as string[];
  }, [monthlyRequests]);

  // 선택된 팀이 이번 달 목록에 없으면 '전체'로 되돌림 (선택값·목록 불일치 방지)
  useEffect(() => {
    if (teamFilter !== '전체' && !teams.includes(teamFilter)) setTeamFilter('전체');
  }, [teams, teamFilter]);

  // ✅ 월이 바뀌면 페이지 1로 초기화
  useEffect(() => { setPage(1); }, [monthCursor]);

  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);

  const formatHogi = (v?: string) => {
    if (!v) return '';
    return v.includes('호기') ? v : `${v}호기`;
  };

  // ✅ 이전/다음 달 이동 — 팀 필터는 '전체'로 초기화 (이전 달에 없는 팀 선택이 남아 0건 되는 문제 방지)
  const goPrevMonth = () => {
    setMonthCursor(({ year, month }) => {
      const m = month - 1;
      return m < 1 ? { year: year - 1, month: 12 } : { year, month: m };
    });
    setTeamFilter('전체');
  };
  const goNextMonth = () => {
    setMonthCursor(({ year, month }) => {
      const m = month + 1;
      return m > 12 ? { year: year + 1, month: 1 } : { year, month: m };
    });
    setTeamFilter('전체');
  };
  const goThisMonth = () => {
    setMonthCursor(kstYearMonth());
    setTeamFilter('전체');
  };

  const escHtml = (v: unknown) => String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // PDF 출력 — 기간 필터·표시 모두 Asia/Seoul 날짜 기준
  const exportPDF = () => {
    const dateOf = (r: MaterialRequest) => fmtKST(r.request_at || r.created_at, 'date');
    const cellDate = (v?: string | null) => (v ? fmtKST(v, 'date') : '-');

    let list = requests;
    if (pdfSiteId) list = list.filter(r => r.site_id === pdfSiteId);
    if (pdfStart) list = list.filter(r => { const d = dateOf(r); return d !== '-' && d >= pdfStart; });
    if (pdfEnd) list = list.filter(r => { const d = dateOf(r); return d !== '-' && d <= pdfEnd; });
    if (pdfStatus !== '전체') list = list.filter(r => r.status === pdfStatus);

    const rows = list.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${escHtml(dateOf(r) === '-' ? '' : dateOf(r))}</td>
        <td>${escHtml(requestSiteLabel(r))}</td>
        <td>${escHtml(r.contract_type || '-')}</td>
        <td>${escHtml(formatHogi(r.hogi_no))}</td>
        <td>${escHtml(r.material_name)}${r.spec ? ` (${escHtml(r.spec)})` : ''}</td>
        <td>${escHtml(r.part_number || '-')}</td>
        <td>${escHtml(`${r.quantity}${r.unit}`)}</td>
        <td>${escHtml(r.reason || '-')}</td>
        <td>${escHtml(STATUS_LABEL[r.status] || r.status)}</td>
        <td>${escHtml(r.requester_name || '-')}</td>
        <td>${escHtml(cellDate(r.dispatched_at))}</td>
        <td>${escHtml(cellDate(r.received_at))}</td>
        <td>${escHtml(cellDate(r.replaced_at))}</td>
      </tr>`).join('');

    const html = `
      <html><head><meta charset="utf-8">
            <style>
        @page { size: A4 landscape; margin: 10mm; }
        body { font-family: sans-serif; padding: 20px; }
        h1 { text-align: center; font-size: 20px; }
        table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-top: 16px; }
        th, td { border: 1px solid #ccc; padding: 5px 6px; text-align: center; word-break: keep-all; overflow-wrap: break-word; }
        th { background: #f3f4f6; font-weight: bold; white-space: nowrap; }
        tr:nth-child(even) { background: #f9fafb; }

        /* 짧은 값(번호, 신청일, 호기, 파트넘버, 수량, 상태, 신청자, 접수일, 수령일, 교체일)은 무조건 한 줄 고정 */
        th:nth-child(1), td:nth-child(1),
        th:nth-child(2), td:nth-child(2),
        th:nth-child(5), td:nth-child(5),
        th:nth-child(7), td:nth-child(7),
        th:nth-child(8), td:nth-child(8),
        th:nth-child(10), td:nth-child(10),
        th:nth-child(11), td:nth-child(11),
        th:nth-child(12), td:nth-child(12),
        th:nth-child(13), td:nth-child(13),
        th:nth-child(14), td:nth-child(14) {
          white-space: nowrap;
        }

        /* 긴 텍스트가 들어가는 열(현장, 자재명, 사유)만 어절 단위 줄바꿈 허용 */
        th:nth-child(3), td:nth-child(3),
        th:nth-child(6), td:nth-child(6),
        th:nth-child(9), td:nth-child(9) {
          white-space: normal;
        }
      </style></head>
      <body>
        <h1>자재신청 내역</h1>
        <p style="text-align:center;color:#666;">총 ${list.length}건</p>
        <table>
          <thead><tr>
            <th>#</th><th>신청일</th><th>현장</th><th>계약종류</th><th>호기</th><th>자재명</th>
            <th>파트넘버</th><th>수량</th><th>사유</th><th>상태</th><th>신청자</th>
            <th>접수·분출일</th><th>수령일</th><th>교체일</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </body></html>`;

    printHtml(html);
    setPdfModal(false);
  };

  const printHtml = (html: string) => {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => { w.print(); }, 500);
  };

  if (loading) {
    return (
      <div className="lf-mat" style={{ minHeight: '100vh', background: LF.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: LF.muted, fontSize: 14 }}>자재신청 내역 불러오는 중...</div>
      </div>
    );
  }

  const chipOf = (status: string) => `lf-mat-chip ${STATUS_CHIP[status] || 'st-step'}`;
  const labelOf = (status: string) => STATUS_LABEL[status] || status;

  // 목록 행/카드의 처리 버튼 — 권한(관리자 또는 해당 팀)에 맞는 것만 노출
  const actionButtons = (item: MaterialRequest) => {
    if (item.status === '신청중' && canDispatch(item)) {
      return (
        <button type="button" className="lf-mat-act pri" onClick={() => requestStatusChange(item, '접수')}>
          접수 처리
        </button>
      );
    }
    if (item.status === '접수' && canReceive(item)) {
      return (
        <button type="button" className="lf-mat-act pri" onClick={() => requestStatusChange(item, '수령')}>
          수령 처리
        </button>
      );
    }
    if (item.status === '수령' && canReceive(item)) {
      return (
        <button type="button" className="lf-mat-act pri" onClick={() => requestStatusChange(item, '교체완료')}>
          교체완료 처리
        </button>
      );
    }
    if (item.status === '교체완료') {
      return (
        <span className="lf-mat-done">
          교체완료 <span>{item.replaced_at ? fmtKST(item.replaced_at, 'date') : ''}</span>
        </span>
      );
    }
    return null;
  };

  const qtyInvalid = !Number.isInteger(Number(regQuantity)) || Number(regQuantity) < 1;
  // 개인은 반려 단계가 없다
  const visibleStatusKeys = isPersonal ? STATUS_KEYS.filter(k => k !== '반려') : STATUS_KEYS;

  // ── 자재 신청 PDF 모달 — 기간·상태·현장 선택 기준 건수 ──
  const matPdfDateOf = (r: MaterialRequest) => fmtKST(r.request_at || r.created_at, 'date');
  const matPdfMatches = (r: MaterialRequest) => {
    if (pdfSiteId && r.site_id !== pdfSiteId) return false;
    const d = matPdfDateOf(r);
    if (pdfStart && (d === '-' || d < pdfStart)) return false;
    if (pdfEnd && (d === '-' || d > pdfEnd)) return false;
    if (pdfStatus !== '전체' && r.status !== pdfStatus) return false;
    return true;
  };
  const matPdfList = requests.filter(matPdfMatches);
  const matPdfTotal = matPdfList.length;
  const matPdfSiteCount = new Set(matPdfList.map(r => r.site_id)).size;
  const matPdfPeriodLabel = (() => {
    if (pdfPreset === 'month') { const ym = kstYearMonth(); return `${ym.year}년 ${ym.month}월`; }
    if (pdfPreset === 'prev') { const p = prevYm(kstYearMonth(), 1); return `${p.year}년 ${p.month}월`; }
    if (pdfPreset === '3m') return '최근 3개월';
    if (pdfPreset === 'all') return '전체 기간';
    if (!pdfStart && !pdfEnd) return '전체 기간';
    return `${pdfStart || '시작'} ~ ${pdfEnd || '현재'}`;
  })();
  const matPdfSelectedSite = pdfSiteId ? sites.find(s => s.id === pdfSiteId) : null;
  const matPdfCtaTitle = matPdfSelectedSite ? `${displaySiteName(matPdfSelectedSite)} 내보내기` : '전체 현장 내보내기';
  const runMatExport = () => {
    if (pdfBusy || matPdfTotal === 0) return;
    setPdfBusy(true);
    exportPDF(); // 인쇄 창은 클릭 이벤트 안에서 동기로 연다(기존 동작 유지) · 모달은 exportPDF 가 닫는다
  };

  const detailSteps = detailItem ? detailStepsOf(detailItem) : [];
  const detailDoneCount = detailSteps.filter(st => st.cls === 'done').length;

  return (
    <div className="lf-mat" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 헤더 */}
      <PageHeader
        maxWidth={1180}
        eyebrow={isPersonal ? '자재 기록 현황' : '자재 신청 현황'}
        title={isPersonal ? '자재기록' : '자재신청 관리'}
        right={
          <>
            <HeaderButton variant="secondary" collapse icon="filetext" aria-label={isPersonal ? '자재 기록 현황 PDF 저장' : '자재 신청 현황 PDF 저장'} onClick={() => { setPdfBusy(false); setPdfModal(true); }}>PDF 저장</HeaderButton>
            <HeaderButton variant="primary" onClick={() => setRegisterModal(true)}>{isPersonal ? '+ 자재 기록' : '+ 자재 신청'}</HeaderButton>
          </>
        }
      />

      <div className="lf-mat-main">
        {/* 월 이동 네비게이션 */}
        <div className="lf-mat-month">
          <button type="button" className="lf-mat-monthnav" onClick={goPrevMonth} aria-label="이전 달">‹</button>
          <div className="lf-mat-monthlbl">{monthCursor.year}년 {monthCursor.month}월</div>
          <button type="button" className="lf-mat-monthnav" onClick={goNextMonth} aria-label="다음 달">›</button>
          <button type="button" className="lf-mat-todaybtn" onClick={goThisMonth}>이번달</button>
        </div>

        {/* 상태 요약 타일 */}
        <div className="lf-mat-tiles">
          {visibleStatusKeys.map(s => {
            const cnt = monthlyRequests.filter(r => r.status === s).length;
            const active = statusFilter === s;
            return (
              <button
                key={s}
                type="button"
                className={`lf-mat-tile ${STATUS_CHIP[s]}${active ? ' on' : ''}`}
                onClick={() => { setStatusFilter(s === statusFilter ? '전체' : s); setPage(1); }}
                aria-pressed={active}
                aria-label={`${labelOf(s)} ${cnt}건`}
              >
                <span className="lf-mat-tile-n">{cnt}</span>
                <span className="lf-mat-tile-l">{labelOf(s)}</span>
              </button>
            );
          })}
        </div>

        {/* 필터 */}
        <div className="lf-mat-filters">
          <SearchBar
            value={search}
            onChange={v => { setSearch(v); setPage(1); }}
            placeholder="현장명 · 자재명 · 호기 · 신청자 검색"
            style={{ flex: '1 1 160px' }}
          />
          <select
            className="lf-select"
            value={statusFilter}
            onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
            aria-label="상태 필터"
            style={{ ...lfSelectStyle, height: 48, borderRadius: 12 }}
          >
            <option value="전체">전체 상태</option>
            {visibleStatusKeys.map(k => (
              <option key={k} value={k}>{labelOf(k)}</option>
            ))}
          </select>
          {!isPersonal && (
          <select
            className="lf-select"
            value={teamFilter}
            onChange={e => { setTeamFilter(e.target.value); setPage(1); }}
            aria-label="팀 필터"
            style={{ ...lfSelectStyle, height: 48, borderRadius: 12 }}
          >
            {teams.map(t => <option key={t} value={t}>{t === '전체' ? '전체 팀' : t}</option>)}
          </select>
          )}
          <span className="lf-mat-count">총 {filtered.length}건</span>
        </div>

        {/* 목록: PC(≥1024px) 표 · 폴드7 펼침·모바일(<1024px) 카드 */}
        <div className="lf-mat-listwrap">
          <table className="lf-mat-table">
            <thead>
              <tr>
                <th>신청일</th>
                <th>현장 / 호기</th>
                <th>자재명</th>
                <th>수량</th>
                <th>신청자</th>
                <th>상태</th>
                <th>처리</th>
              </tr>
            </thead>
            <tbody>
              {paginated.length === 0 ? (
                <tr>
                  <td colSpan={7} className="lf-mat-empty">자재신청 내역이 없습니다.</td>
                </tr>
              ) : paginated.map(item => (
                <tr key={item.id} className="lf-mat-row" onClick={() => setDetailId(item.id)}>
                  <td className="lf-mat-cell-date">{fmtKST(item.request_at || item.created_at, 'date')}</td>
                  <td>
                    <div className="lf-mat-site">{requestSiteLabel(item)}</div>
                    <div className="lf-mat-sub">
                      <span>{formatHogi(item.hogi_no)}</span>
                      {item.team && <span>· {item.team}</span>}
                      {item.contract_type && <span className="lf-mat-ctype">{item.contract_type}</span>}
                    </div>
                  </td>
                  <td>
                    <div className="lf-mat-mat">{item.material_name}</div>
                    {item.spec && <div className="lf-mat-pn">{item.spec}</div>}
                    {item.part_number && <div className="lf-mat-pn">P/N: {item.part_number}</div>}
                  </td>
                  <td className="lf-mat-qty">{item.quantity}{item.unit}</td>
                  <td className="lf-mat-requester">{item.requester_name || '-'}</td>
                  <td><span className={chipOf(item.status)}>{labelOf(item.status)}</span></td>
                  <td onClick={e => e.stopPropagation()}>{actionButtons(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="lf-mat-cards">
            {paginated.length === 0 ? (
              <div className="lf-mat-empty">자재신청 내역이 없습니다.</div>
            ) : paginated.map(item => {
              const act = actionButtons(item);
              return (
                <div key={item.id} className="lf-mat-card" onClick={() => setDetailId(item.id)}>
                  <div className="lf-mat-card-top">
                    <span className="lf-mat-card-site">{requestSiteLabel(item)}</span>
                    <span className="lf-mat-card-hogi">{formatHogi(item.hogi_no)}</span>
                    <span className={chipOf(item.status)}>{labelOf(item.status)}</span>
                  </div>
                  <div className="lf-mat-card-body">
                    <span className="lf-mat-card-mat">{item.material_name}</span>
                    {item.spec && <span className="lf-mat-pn">{item.spec}</span>}
                    {item.part_number && <span className="lf-mat-pn">P/N: {item.part_number}</span>}
                    <span className="lf-mat-card-qty">수량 <b className="lf-mat-qty">{item.quantity}{item.unit}</b></span>
                  </div>
                  <div className="lf-mat-card-foot">
                    <span className="lf-mat-cell-date lf-mat-card-date">{fmtKST(item.request_at || item.created_at, 'date')}</span>
                    <span className="lf-mat-card-req">신청 {item.requester_name || '-'}</span>
                    {act && (
                      <div className="lf-mat-card-actions" onClick={e => e.stopPropagation()}>
                        {act}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 페이지네이션 */}
        {totalPages > 1 && (
          <div className="lf-mat-pager">
            <button
              type="button"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="lf-mat-page"
            >이전</button>
            {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
              const p = Math.max(1, Math.min(page - 2, totalPages - 4)) + i;
              const active = page === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPage(p)}
                  className={`lf-mat-page${active ? ' on' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >{p}</button>
              );
            })}
            <button
              type="button"
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="lf-mat-page"
            >다음</button>
          </div>
        )}
      </div>

      {/* 상세 모달 — 슬레이트 네이비 상세 시트 (.lf-mdt · 승인 시안 material-detail-redesign) */}
      {detailItem && (() => {
        const it = detailItem;
        const siteLabel = requestSiteLabel(it);
        const hogiLabel = formatHogi(it.hogi_no);
        const reqAt = fmtKST(it.request_at || it.created_at, 'datetime');
        const progText = it.status === '반려' ? '반려됨' : `${detailDoneCount} / 4 완료`;
        const nextStatus: StatusKey | null = it.status === '신청중' ? '접수' : it.status === '접수' ? '수령' : it.status === '수령' ? '교체완료' : null;
        const showNext = nextStatus !== null && (nextStatus === '접수' ? canDispatch(it) : canReceive(it));
        const showUndo = canUndoReplace(it);
        const showReject = (it.status === '신청중' || it.status === '접수') && canReject(it);
        const showDelete = canDeleteItem(it);
        const hasActions = showNext || showUndo || showReject || showDelete;
        const rejAt = it.status === '반려' ? fmtKST(it.updated_at, 'datetime') : '';
        return (
          <div className="lf-mdt lf-mdt-ov" onClick={e => { if (e.target === e.currentTarget) setDetailId(null); }}>
            <section className="dm-sheet" role="dialog" aria-modal="true" aria-labelledby="lf-mdt-title" aria-describedby="lf-mdt-sub">
              <div className="dm-grab" aria-hidden="true" />
              <header className="dm-head">
                <span className="dm-ic" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4.5 7.5l7.5 4 7.5-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /><path d="M4.8 7.4l6.5-3.1a1.6 1.6 0 0 1 1.4 0l6.5 3.1a1.5 1.5 0 0 1 .8 1.3v7.6c0 .9-.6 1.7-1.4 2l-5.8 2.2a1.6 1.6 0 0 1-1.6 0l-5.8-2.2a2.1 2.1 0 0 1-1.4-2V8.7c0-.6.3-1 .8-1.3z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
                </span>
                <div className="dm-tt">
                  <h2 className="dm-title" id="lf-mdt-title">자재신청 상세</h2>
                  <div className="dm-sub" id="lf-mdt-sub">신청 {reqAt} · {it.requester_name || '-'}</div>
                </div>
                <button type="button" className="dm-x" aria-label="닫기" onClick={() => setDetailId(null)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
                </button>
              </header>

              <div className="dm-body">
                <section className="dm-hero" aria-label="요약">
                  <div className="dm-herotop">
                    <span className={`dm-chip ${STATUS_CHIP[it.status] || 'st-step'}`}><i aria-hidden="true" />{labelOf(it.status)}</span>
                    <span className="dm-stateword">{stateWordOf(it.status)}</span>
                  </div>
                  <h3 className="dm-mat">{it.material_name}</h3>
                  <p className="dm-where">{siteLabel}{hogiLabel && (<><span>·</span>{hogiLabel}</>)}</p>
                  {(it.spec || it.part_number) && (
                    <div className="dm-tags">
                      {it.spec && <span className="dm-tag"><em>규격</em><b>{it.spec}</b></span>}
                      {it.part_number && <span className="dm-tag"><em>P/N</em><b>{it.part_number}</b></span>}
                    </div>
                  )}
                  <div className="dm-facts">
                    <div className="dm-fact qty"><span>수량</span><b>{it.quantity}<small>{it.unit}</small></b></div>
                    <div className="dm-fact"><span>계약종류</span><b>{it.contract_type || '-'}</b></div>
                    <div className="dm-fact"><span>팀</span><b>{it.team || '-'}</b></div>
                  </div>
                </section>

                <section className="dm-stepcard" aria-label="진행 단계">
                  <div className="dm-sech"><h3>진행 단계</h3><span>{progText}</span></div>
                  <ol className="dm-steps">
                    {detailSteps.map(st => (
                      <li key={st.key} className={`dm-step ${st.cls}${st.link ? ' link' : ''}`}>
                        <span className="dm-node">
                          {st.cls === 'done' && (
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2L18.5 7.8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                          )}
                        </span>
                        <span className="dm-steplbl">{st.label}</span>
                        <span className="dm-steptime">{st.cls === 'done' ? shortStamp(st.at) : st.cls === 'cur' ? '대기' : '—'}</span>
                      </li>
                    ))}
                  </ol>
                </section>

                {it.status === '반려' && (
                  <div className="dm-rej" role="note">
                    <span className="dm-rej-ic" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 6.5v7" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /><circle cx="12" cy="17.4" r="1.5" fill="currentColor" /></svg>
                    </span>
                    <span className="dm-rej-tx">
                      <b>반려됨{rejAt && rejAt !== '-' ? ` · ${rejAt}` : ''}</b>
                      <p>{it.note || '반려 사유가 기록되지 않았습니다.'}</p>
                    </span>
                  </div>
                )}

                <section className="dm-sec" aria-label="신청 정보">
                  <h3 className="dm-sec-h">신청 정보</h3>
                  <dl className="dm-dl">
                    <div className="dm-row"><dt>신청자</dt><dd>{it.requester_name || '-'}</dd></div>
                    <div className="dm-row"><dt>신청일</dt><dd>{reqAt}</dd></div>
                  </dl>
                  <div className="dm-block"><span className="dm-block-l">신청 사유</span><p>{it.reason || '입력된 사유가 없습니다.'}</p></div>
                  {it.note && it.status !== '반려' && (
                    <div className="dm-block"><span className="dm-block-l">비고</span><p>{it.note}</p></div>
                  )}
                </section>
              </div>

              {hasActions && (
                <footer className="dm-foot">
                  <p className="dm-hint">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" /><path d="M12 11v5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="12" cy="7.8" r="1.25" fill="currentColor" /></svg>
                    <span>{hintOf(it.status)}</span>
                  </p>
                  <div className="dm-actions">
                    {showDelete && (
                      <button type="button" className="dm-btn dangertext" data-act="delete" disabled={actionLoading} onClick={() => requestDelete(it)}>삭제</button>
                    )}
                    <span className="dm-spacer" />
                    {showReject && (
                      <button type="button" className="dm-btn dangerline" data-act="reject" disabled={actionLoading} onClick={() => requestStatusChange(it, '반려')}>반려 처리</button>
                    )}
                    {showNext && nextStatus && (
                      <button type="button" className="dm-btn primary" data-act="next" disabled={actionLoading} onClick={() => requestStatusChange(it, nextStatus)}>
                        <span>{nextStatus} 처리</span>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.5 12h12M12.5 6.5l5.5 5.5-5.5 5.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </button>
                    )}
                    {showUndo && (
                      <button type="button" className="dm-btn primary" data-act="undo" disabled={actionLoading} onClick={() => requestUndo(it)}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8.5 7.5L4.5 11.5l4 4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /><path d="M4.8 11.5h8.7a5.5 5.5 0 0 1 0 11h-1.3" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                        <span>교체완료 되돌리기</span>
                      </button>
                    )}
                  </div>
                </footer>
              )}
            </section>
          </div>
        );
      })()}

      {/* 반려 사유 입력 시트 — P1-1 공통 시트 골격(.lf-fb-*) + 필수 사유 textarea */}
      {rejectTarget && (
        <RejectSheet
          item={rejectTarget}
          siteLabel={requestSiteLabel(rejectTarget)}
          hogiLabel={formatHogi(rejectTarget.hogi_no)}
          note={rejectNote}
          busy={actionLoading}
          onChange={setRejectNote}
          onCancel={() => { if (!actionLoading) { setRejectTarget(null); setRejectNote(''); } }}
          onConfirm={submitReject}
        />
      )}

      {/* PDF 모달 */}
      {pdfModal && (
        <div className="lf-pdfm lf-pdfm-ov" onClick={e => { if (e.target === e.currentTarget) setPdfModal(false); }}>
          <section className="lf-pdfm-sheet" role="dialog" aria-modal="true" aria-labelledby="lf-mat-pdf-title">
            <div className="lf-pdfm-head">
              <div className="lf-pdfm-ic" aria-hidden="true"><PdfmIcon name="sheet" size={20} /></div>
              <div className="lf-pdfm-tt">
                <div className="lf-pdfm-title" id="lf-mat-pdf-title">자재 신청 PDF</div>
                <div className="lf-pdfm-sub">신청 {matPdfTotal}건 기준 · {matPdfPeriodLabel}</div>
              </div>
              <button type="button" className="lf-pdfm-x" aria-label="닫기" onClick={() => setPdfModal(false)}>
                <PdfmIcon name="close" size={20} />
              </button>
            </div>

            <div className="lf-pdfm-body">
              <div>
                <div className="lf-pdfm-dates">
                  <div>
                    <label className="lf-pdfm-lab" htmlFor="lf-mat-pdf-start">시작일</label>
                    <div className="lf-pdfm-datewrap">
                      <input id="lf-mat-pdf-start" type="date" aria-label="시작일" className="lf-pdfm-date" value={pdfStart} onChange={e => { setPdfStart(e.target.value); setPdfPreset('custom'); }} />
                      <span className="lf-pdfm-cal" aria-hidden="true"><PdfmIcon name="calendar" size={17} /></span>
                    </div>
                  </div>
                  <div>
                    <label className="lf-pdfm-lab" htmlFor="lf-mat-pdf-end">종료일</label>
                    <div className="lf-pdfm-datewrap">
                      <input id="lf-mat-pdf-end" type="date" aria-label="종료일" className="lf-pdfm-date" value={pdfEnd} onChange={e => { setPdfEnd(e.target.value); setPdfPreset('custom'); }} />
                      <span className="lf-pdfm-cal" aria-hidden="true"><PdfmIcon name="calendar" size={17} /></span>
                    </div>
                  </div>
                </div>
                <div className="lf-pdfm-chips" role="group" aria-label="기간 빠른 선택">
                  {PDF_PRESETS.map(p => (
                    <button
                      key={p.key}
                      type="button"
                      className="lf-pdfm-chip"
                      aria-pressed={pdfPreset === p.key}
                      onClick={() => { const r = pdfRangeOf(p.key); setPdfStart(r.from); setPdfEnd(r.to); setPdfPreset(p.key); }}
                    >{p.label}</button>
                  ))}
                </div>
              </div>

              <div>
                <div className="lf-pdfm-sec">
                  <div className="lf-pdfm-sec-t"><span className="dot" aria-hidden="true" />상태 필터</div>
                </div>
                <div className="lf-pdfm-chips" role="group" aria-label="상태 필터" style={{ marginTop: 6 }}>
                  {['전체', ...visibleStatusKeys].map(k => (
                    <button
                      key={k}
                      type="button"
                      className="lf-pdfm-chip sm"
                      data-status={k}
                      aria-pressed={pdfStatus === k}
                      onClick={() => setPdfStatus(k)}
                    >{labelOf(k)}</button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                id="lf-mat-pdf-cta"
                className="lf-pdfm-cta"
                onClick={runMatExport}
                disabled={matPdfTotal === 0 || pdfBusy}
                aria-busy={pdfBusy ? 'true' : undefined}
              >
                <span className="lf-pdfm-cta-ic" aria-hidden="true">
                  {pdfBusy ? <span className="lf-pdfm-spin" /> : <PdfmIcon name="fileDown" size={21} />}
                </span>
                <span className="lf-pdfm-cta-tx">
                  <span className="lf-pdfm-cta-t">{pdfBusy ? 'PDF 만드는 중…' : matPdfCtaTitle}</span>
                  <span className="lf-pdfm-cta-s">
                    {pdfBusy
                      ? '잠시만 기다려 주세요'
                      : matPdfTotal === 0
                        ? '선택한 조건의 자재 신청이 없어요'
                        : `자재 ${matPdfTotal}건 · ${matPdfPeriodLabel}`}
                  </span>
                </span>
                {matPdfTotal > 0 && <span className="lf-pdfm-cta-badge">{matPdfTotal}건</span>}
                <span className="lf-pdfm-cta-chev" aria-hidden="true"><PdfmIcon name="chevron" size={19} /></span>
              </button>

              <div className="lf-pdfm-sec">
                <div className="lf-pdfm-sec-t"><span className="dot" aria-hidden="true" />현장별 내보내기</div>
                <span className="lf-pdfm-count" id="lf-mat-pdf-count">{matPdfSiteCount}곳 · {matPdfTotal}건</span>
              </div>

              <div className="lf-pdfm-field">
                <label className="lf-pdfm-lab" htmlFor="lf-mat-pdf-site">현장 선택 (선택 안 하면 전체)</label>
                <select id="lf-mat-pdf-site" className="lf-pdfm-sel" value={pdfSiteId} onChange={e => setPdfSiteId(e.target.value)}>
                  <option value="">전체 현장</option>
                  {[...sites]
                    .sort((a, b) => displaySiteName(a).localeCompare(displaySiteName(b), 'ko', { numeric: true }))
                    .map(s => <option key={s.id} value={s.id}>{displaySiteName(s)}</option>)}
                </select>
              </div>

              <p className="lf-pdfm-note">
                <PdfmIcon name="info" size={15} />
                <span>신청일 기준 한국 시간(KST) 날짜로 적용됩니다.</span>
              </p>
            </div>
          </section>
        </div>
      )}

      {/* ✅ 자재신청 등록 모달 */}
      {registerModal && (
        <div className="lf-mat-ov" onClick={e => { if (e.target === e.currentTarget && !registerLoading) closeRegister(); }}>
          <div className="lf-mat-sheet" role="dialog" aria-modal="true" aria-labelledby="lf-mat-reg-title">
            <div className="lf-mat-head">
              <h2 id="lf-mat-reg-title">자재신청 등록</h2>
              <button
                type="button"
                onClick={closeRegister}
                className="lf-mat-x"
                aria-label="닫기"
              >×</button>
            </div>

            <div className="lf-mat-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="lf-mat-box">
                <p className="lf-mat-box-t">현장 정보</p>

                <div className="lf-mat-combo">
                  <label className="lf-mat-lbl" htmlFor="lf-mat-reg-site">
                    현장 선택 <span style={{ color: '#DC2626' }}>*</span>
                  </label>
                  <input
                    id="lf-mat-reg-site"
                    type="text"
                    className="lf-mat-inp"
                    value={regSiteQuery}
                    onChange={e => {
                      setRegSiteQuery(e.target.value);
                      setRegSiteOpen(true);
                      if (regSiteId) { setRegSiteId(''); setRegHogi(''); }
                    }}
                    onFocus={() => setRegSiteOpen(true)}
                    onBlur={() => setTimeout(() => setRegSiteOpen(false), 150)}
                    placeholder="현장명을 검색하세요"
                  />
                  {regSiteOpen && filteredSiteOptions.length > 0 && (
                    <div className="lf-mat-combo-list">
                      {filteredSiteOptions.map(s => (
                        <div
                          key={s.id}
                          role="option"
                          aria-selected={regSiteId === s.id}
                          onMouseDown={() => {
                            setRegSiteId(s.id);
                            setRegSiteQuery(displaySiteName(s));
                            setRegSiteOpen(false);
                            setRegHogi('');
                          }}
                          className="lf-mat-combo-item"
                        >
                          {displaySiteName(s)}
                        </div>
                      ))}
                    </div>
                  )}
                  {regSiteOpen && filteredSiteOptions.length === 0 && (
                    <div className="lf-mat-combo-list">
                      <div className="lf-mat-combo-empty">일치하는 현장이 없습니다.</div>
                    </div>
                  )}

                  {regSiteId && (() => {
                    const site = sites.find(s => s.id === regSiteId);
                    return (
                      <p className="lf-mat-hint" style={{ marginTop: 4 }}>
                        소속팀: {site?.team || '미지정'} · 계약종류: {site?.contract_type || '미지정'}
                      </p>
                    );
                  })()}
                </div>

                <div className="lf-mat-combo">
                  <label className="lf-mat-lbl" htmlFor="lf-mat-reg-hogi">호기</label>
                  <input
                    id="lf-mat-reg-hogi"
                    type="text"
                    className="lf-mat-inp"
                    value={regHogi}
                    onChange={e => { setRegHogi(e.target.value); setRegHogiOpen(true); }}
                    onFocus={() => setRegHogiOpen(true)}
                    onBlur={() => setTimeout(() => setRegHogiOpen(false), 150)}
                    disabled={!regSiteId}
                    placeholder={regSiteId ? '호기 검색 (예: 901동 1호기)' : '먼저 현장을 선택하세요'}
                    style={{ opacity: regSiteId ? 1 : 0.55 }}
                  />
                  {regHogiOpen && regSiteId && filteredHogiOptions.length > 0 && (
                    <div className="lf-mat-combo-list">
                      {filteredHogiOptions.map(o => (
                        <div
                          key={o.id}
                          role="option"
                          aria-selected={regHogi === o.label}
                          onMouseDown={() => { setRegHogi(o.label); setRegHogiOpen(false); }}
                          className="lf-mat-combo-item"
                        >
                          {o.label}
                        </div>
                      ))}
                    </div>
                  )}
                  {regHogiOpen && regSiteId && filteredHogiOptions.length === 0 && (
                    <div className="lf-mat-combo-list">
                      <div className="lf-mat-combo-empty">일치하는 호기가 없습니다. 직접 입력한 값으로 등록됩니다.</div>
                    </div>
                  )}
                </div>
              </div>

              <div className="lf-mat-box">
                <p className="lf-mat-box-t">자재 정보</p>

                <div>
                  <label className="lf-mat-lbl" htmlFor="lf-mat-reg-mat">
                    자재명 <span style={{ color: '#DC2626' }}>*</span>
                  </label>
                  <input
                    id="lf-mat-reg-mat"
                    type="text"
                    className="lf-mat-inp"
                    value={regMaterial}
                    onChange={e => setRegMaterial(e.target.value)}
                    placeholder="예: 비상구출배터리"
                  />
                </div>

                <div className="lf-mat-grid2">
                  <div>
                    <label className="lf-mat-lbl" htmlFor="lf-mat-reg-pn">파트넘버</label>
                    <input
                      id="lf-mat-reg-pn"
                      type="text"
                      className="lf-mat-inp"
                      value={regPartNumber}
                      onChange={e => setRegPartNumber(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="lf-mat-lbl" htmlFor="lf-mat-reg-spec">규격</label>
                    <input
                      id="lf-mat-reg-spec"
                      type="text"
                      className="lf-mat-inp"
                      value={regSpec}
                      onChange={e => setRegSpec(e.target.value)}
                    />
                  </div>
                </div>

                <div className="lf-mat-grid2">
                  <div>
                    <label className="lf-mat-lbl" htmlFor="lf-mat-reg-qty">수량</label>
                    <input
                      id="lf-mat-reg-qty"
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      className="lf-mat-inp"
                      value={regQuantity}
                      aria-invalid={qtyInvalid}
                      aria-describedby={qtyInvalid ? 'lf-mat-reg-qty-err' : undefined}
                      onChange={e => {
                        const v = e.target.value;
                        setRegQuantity(v === '' ? 0 : Number(v));
                      }}
                    />
                    {qtyInvalid && (
                      <p id="lf-mat-reg-qty-err" className="lf-mat-parr">수량은 1 이상의 정수로 입력해 주세요.</p>
                    )}
                  </div>
                  <div>
                    <label className="lf-mat-lbl" htmlFor="lf-mat-reg-unit">단위</label>
                    <select
                      id="lf-mat-reg-unit"
                      className="lf-mat-sel"
                      value={regUnit}
                      onChange={e => setRegUnit(e.target.value)}
                    >
                      {UNIT_OPTIONS.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label className="lf-mat-lbl" htmlFor="lf-mat-reg-reason">신청 사유</label>
                <textarea
                  id="lf-mat-reg-reason"
                  className="lf-mat-ta"
                  value={regReason}
                  onChange={e => setRegReason(e.target.value)}
                  rows={3}
                  placeholder="자재가 필요한 이유를 입력하세요 (선택)"
                  style={{ resize: 'none' }}
                />
              </div>
            </div>

            <div className="lf-mat-foot">
              <button type="button" className="lf-mat-btn ghost" disabled={registerLoading} onClick={closeRegister}>취소</button>
              <button
                type="button"
                className="lf-mat-btn primary"
                onClick={handleRegister}
                disabled={registerLoading || !regSiteId || !regMaterial.trim()}
                style={{ flex: 2 }}
              >
                {registerLoading ? '등록 중...' : '자재신청 등록'}
              </button>
            </div>
          </div>
        </div>
      )}

      <TabBar active="material" />
    </div>
  );
}

// ── 반려 사유 입력 시트 ────────────────────────────────────────────────
// P1-1 공통 확인 시트(.lf-fb-*)와 같은 골격 · 모바일 바텀시트 / PC 중앙 모달
// · 위험(반려) 확인 → 첫 포커스 '취소' · 사유가 비면 확인 비활성(필수) · Esc/배경/X/뒤로 닫기
function RejectSheet({
  item, siteLabel, hogiLabel, note, busy, onChange, onCancel, onConfirm,
}: {
  item: MaterialRequest;
  siteLabel: string;
  hogiLabel: string;
  note: string;
  busy: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const noteId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useBackClose(true, onCancel);
  useBodyScrollLock(true);

  // 첫 포커스: 위험 확인은 '취소'(오조작 방지) · 닫힐 때 이전 포커스 복원
  useEffect(() => {
    const prev = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      try { prev?.focus?.({ preventScroll: true } as FocusOptions); } catch { /* noop */ }
    };
  }, []);

  // Escape 닫기 + Tab 포커스 트랩 (상세 모달 Esc 보다 먼저 처리)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const list = Array.from(nodes).filter((el) => el.offsetParent !== null);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onCancel]);

  return (
    <div
      className="lf-fb-ov lf-mdt-cf"
      data-lf-fb="reject"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}
    >
      <div
        ref={panelRef}
        className="lf-fb-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <div className="lf-fb-grab" aria-hidden="true" />
        <div className="lf-fb-head">
          <span className="lf-fb-ic is-danger" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 7h16M9.5 7V4.8c0-.4.3-.8.8-.8h3.4c.5 0 .8.4.8.8V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M6.5 7l.9 12.2c.1.9.8 1.8 1.8 1.8h5.6c1 0 1.7-.9 1.8-1.8L17.5 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 11v6M14 11v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
          <h2 id={titleId} className="lf-fb-title">반려 처리할까요?</h2>
          <button type="button" className="lf-fb-x" aria-label="닫기" disabled={busy} onClick={onCancel}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
          </button>
        </div>

        <p id={bodyId} className="lf-fb-body">반려 사유를 입력하면 비고에 함께 저장됩니다.</p>

        <dl className="lf-fb-details">
          <div className="lf-fb-detail"><dt>현장</dt><dd>{siteLabel}{hogiLabel ? ` · ${hogiLabel}` : ''}</dd></div>
          <div className="lf-fb-detail"><dt>자재</dt><dd>{item.material_name} {item.quantity}{item.unit}</dd></div>
        </dl>

        <div className="lf-fb-field">
          <label className="lf-fb-label" htmlFor={noteId}>반려 사유 *</label>
          <textarea
            id={noteId}
            className="lf-fb-input"
            rows={3}
            value={note}
            onChange={(e) => onChange(e.target.value)}
            placeholder="반려 사유를 입력하세요 (비고에 저장됩니다)"
          />
        </div>

        <div className="lf-fb-actions">
          <button ref={cancelRef} type="button" className="lf-fb-btn lf-fb-btn--ghost" disabled={busy} onClick={onCancel}>취소</button>
          <button
            type="button"
            className="lf-fb-btn lf-fb-btn--danger"
            disabled={busy || !note.trim()}
            onClick={onConfirm}
          >
            {busy ? '처리 중...' : '반려 처리'}
          </button>
        </div>
      </div>
    </div>
  );
}
