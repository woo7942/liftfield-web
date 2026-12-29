'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Icon } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import { accountTypeOf } from '@/lib/account';
import SearchBar from '@/components/ui/SearchBar';
import UiButton from '@/components/ui/UiButton';
import PdfmIcon from '@/components/ui/PdfmIcon';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';
import { displaySiteName, shortSiteId } from '@/lib/site-name';
import { useBackClose } from '@/lib/useBackClose';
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

type PendingAction = {
  kind: 'status' | 'undo' | 'delete';
  item: MaterialRequest;
  nextStatus?: StatusKey;
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'primary' | 'danger';
  requireNote?: boolean;
};

export default function MaterialPage() {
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
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'error' } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ msg, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  };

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
      const { data: elevData, error: elevError } = await supabase
        .from('elevators')
        .select('id, site_id, dong, hogi_no, installation_place')
        .eq('company_id', targetCid);

      if (elevError) {
        console.error('엘리베이터 로딩 실패:', elevError);
      } else {
        setElevatorsAll(elevData || []);
      }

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
      if (toastTimer.current) clearTimeout(toastTimer.current);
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

  // ─── 상태 변경 확인 단계 ───
  const requestStatusChange = (item: MaterialRequest, next: StatusKey) => {
    if (next === '접수' && !canDispatch(item)) {
      showToast('접수 처리는 관리자만 할 수 있습니다.', 'error');
      return;
    }
    if ((next === '수령' || next === '교체완료') && !canReceive(item)) {
      showToast('이 현장의 팀원 또는 관리자만 처리할 수 있습니다.', 'error');
      return;
    }
    if (next === '반려' && !canReject(item)) {
      showToast('반려 처리는 관리자만 할 수 있습니다.', 'error');
      return;
    }
    const label = STATUS_LABEL[next] || next;
    const messages: Record<string, string> = {
      접수: '접수 처리하면 접수·분출 일시가 현재 시각으로 기록됩니다.',
      수령: '현장에서 자재를 수령했으면 처리해 주세요. 수령 일시가 현재 시각으로 기록됩니다.',
      교체완료: '자재 교체를 마쳤으면 완료 처리해 주세요. 교체 일시가 현재 시각으로 기록됩니다.',
      반려: '반려 사유를 입력하면 비고에 함께 저장됩니다.',
    };
    setRejectNote(next === '반려' ? (item.note || '') : '');
    setPendingAction({
      kind: 'status',
      item,
      nextStatus: next,
      title: next === '반려' ? '반려 처리할까요?' : `${label}(으)로 변경할까요?`,
      message: messages[next] || '상태를 변경할까요?',
      confirmLabel: next === '반려' ? '반려 처리' : `${label} 처리`,
      tone: next === '반려' ? 'danger' : 'primary',
      requireNote: next === '반려',
    });
  };

  const requestUndo = (item: MaterialRequest) => {
    if (!canUndoReplace(item)) {
      showToast('교체완료 되돌리기는 관리자만 할 수 있습니다.', 'error');
      return;
    }
    setPendingAction({
      kind: 'undo',
      item,
      title: '교체완료를 되돌릴까요?',
      message: '상태를 수령으로 되돌리고 교체 일시를 지웁니다. 접수·수령 일시는 그대로 남습니다.',
      confirmLabel: '되돌리기',
      tone: 'primary',
    });
  };

  const requestDelete = (item: MaterialRequest) => {
    if (!canDeleteItem(item)) {
      showToast('삭제 권한이 없습니다.', 'error');
      return;
    }
    setPendingAction({
      kind: 'delete',
      item,
      title: '자재신청을 삭제할까요?',
      message: '삭제하면 되돌릴 수 없습니다.',
      confirmLabel: '삭제',
      tone: 'danger',
    });
  };

  const executePending = async () => {
    const pa = pendingAction;
    if (!pa || actionLoading) return;
    if (pa.requireNote && !rejectNote.trim()) return;
    setActionLoading(true);
    try {
      if (pa.kind === 'delete') {
        const { error } = await supabase.from('material_requests').delete().eq('id', pa.item.id);
        if (error) throw error;
        setPendingAction(null);
        if (detailId === pa.item.id) setDetailId(null);
        await loadAll(undefined, undefined, { silent: true });
        showToast('자재신청을 삭제했습니다.');
      } else if (pa.kind === 'undo') {
        const { error } = await supabase
          .from('material_requests')
          .update({ status: '수령', replaced_at: null, updated_at: new Date().toISOString() })
          .eq('id', pa.item.id);
        if (error) throw error;
        // 상태 변경 알림 — 신청자 본인(관리자 본인이면 제외). 실패해도 저장은 그대로 완료.
        void notifyStatusChange({
          recipientIds: [pa.item.requester_uid],
          title: '[자재] 수령으로 되돌림',
          body: `${pa.item.site_name} ${pa.item.material_name}`.trim(),
          url: '/material',
          tag: `material-${pa.item.id}`,
          currentUserId: userInfo?.id,
        });
        setPendingAction(null);
        await loadAll(undefined, undefined, { silent: true });
        showToast('교체완료를 수령 상태로 되돌렸습니다.');
      } else if (pa.kind === 'status' && pa.nextStatus) {
        const nowIso = new Date().toISOString();
        const updateData: Record<string, unknown> = { status: pa.nextStatus, updated_at: nowIso };
        if (pa.nextStatus === '접수') updateData.dispatched_at = nowIso;
        if (pa.nextStatus === '수령') updateData.received_at = nowIso;
        if (pa.nextStatus === '교체완료') updateData.replaced_at = nowIso;
        if (pa.nextStatus === '반려') updateData.note = rejectNote.trim();
        const { error } = await supabase
          .from('material_requests')
          .update(updateData)
          .eq('id', pa.item.id);
        if (error) throw error;
        // 상태 변경 알림 — 신청자 본인(관리자 본인이면 제외). 실패해도 저장은 그대로 완료.
        void notifyStatusChange({
          recipientIds: [pa.item.requester_uid],
          title: `[자재] ${STATUS_LABEL[pa.nextStatus] || pa.nextStatus}`,
          body: `${pa.item.site_name} ${pa.item.material_name}${pa.nextStatus === '반려' && rejectNote.trim() ? ` · ${rejectNote.trim()}` : ''}`.trim(),
          url: '/material',
          tag: `material-${pa.item.id}`,
          currentUserId: userInfo?.id,
        });
        setPendingAction(null);
        await loadAll(undefined, undefined, { silent: true });
        showToast(`${STATUS_LABEL[pa.nextStatus]} 상태로 변경했습니다.`);
      }
    } catch (e) {
      console.error('처리 실패:', e);
      setPendingAction(null);
      showToast('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  // ─── 모달 공통: Esc 닫기 · body 스크롤 잠금 ───
  const anyModal = !!pendingAction || registerModal || pdfModal || !!detailItem;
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
      if (pendingAction) { if (!actionLoading) setPendingAction(null); return; }
      if (registerModal) { if (!registerLoading) closeRegister(); return; }
      if (pdfModal) { setPdfModal(false); return; }
      if (detailItem) setDetailId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyModal, pendingAction, registerModal, pdfModal, detailItem, actionLoading, registerLoading]);

  // 모바일 뒤로가기: 맨 위 모달 1개씩 닫기 (상세 위 확인 다이얼로그는 확인만 먼저 · 삭제 완료 시 두 레이어가 한 커밋에 닫혀 go(-2) 1회)
  useBackClose(!!detailId, () => setDetailId(null));
  useBackClose(pdfModal, () => setPdfModal(false));
  useBackClose(registerModal, () => { if (!registerLoading) closeRegister(); });
  useBackClose(!!pendingAction, () => { if (!actionLoading) setPendingAction(null); });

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
      showToast('현장과 자재명을 입력해주세요.', 'error');
      return;
    }
    const qty = Number(regQuantity);
    if (!Number.isInteger(qty) || qty < 1) {
      showToast('수량은 1 이상의 정수만 입력할 수 있습니다.', 'error');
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
      showToast(isPersonal ? '자재기록이 등록되었습니다.' : '자재신청이 등록되었습니다.');
    } catch (e) {
      console.error('등록 실패:', e);
      showToast('자재신청 등록에 실패했습니다.', 'error');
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

  const detailHasActions = !!detailItem && (
    (detailItem.status === '신청중' && canDispatch(detailItem)) ||
    (detailItem.status === '접수' && canReceive(detailItem)) ||
    (detailItem.status === '수령' && canReceive(detailItem)) ||
    canUndoReplace(detailItem) ||
    ((detailItem.status === '신청중' || detailItem.status === '접수') && canReject(detailItem)) ||
    canDeleteItem(detailItem)
  );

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

  const historySteps = detailItem ? [
    { key: 'req', label: '신청', at: detailItem.request_at || detailItem.created_at },
    { key: 'disp', label: '접수 · 분출', at: detailItem.dispatched_at },
    { key: 'recv', label: '수령', at: detailItem.received_at },
    { key: 'repl', label: '교체완료', at: detailItem.replaced_at },
  ] : [];

  return (
    <div className="lf-mat" style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 헤더 */}
      <PageHeader
        maxWidth={1180}
        eyebrow={isPersonal ? '자재 기록 현황' : '자재 신청 현황'}
        title={isPersonal ? '자재기록' : '자재신청 관리'}
        right={
          <>
            <UiButton variant="tonal" height={44} icon={Icon.fileText(14)} onClick={() => { setPdfBusy(false); setPdfModal(true); }}>PDF</UiButton>
            <UiButton variant="primary" height={44} onClick={() => setRegisterModal(true)}>{isPersonal ? '+ 자재기록' : '+ 자재신청'}</UiButton>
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

      {/* 상세 모달 */}
      {detailItem && (
        <div className="lf-mat-ov" onClick={e => { if (e.target === e.currentTarget) setDetailId(null); }}>
          <div className="lf-mat-sheet" role="dialog" aria-modal="true" aria-labelledby="lf-mat-detail-title">
            <div className="lf-mat-head">
              <h2 id="lf-mat-detail-title">자재신청 상세</h2>
              <button type="button" className="lf-mat-x" aria-label="닫기" onClick={() => setDetailId(null)}>×</button>
            </div>
            <div className="lf-mat-body">
              <div style={{ marginBottom: 14 }}>
                <span className={chipOf(detailItem.status)}>{labelOf(detailItem.status)}</span>
              </div>

              <div className="lf-mat-dgrid">
                <div><span className="lf-mat-dl">현장</span><p className="lf-mat-dv">{requestSiteLabel(detailItem)}</p></div>
                <div><span className="lf-mat-dl">호기</span><p className="lf-mat-dv">{formatHogi(detailItem.hogi_no)}</p></div>
                <div><span className="lf-mat-dl">계약종류</span><p className="lf-mat-dv">{detailItem.contract_type || '-'}</p></div>
                {!isPersonal && <div><span className="lf-mat-dl">팀</span><p className="lf-mat-dv">{detailItem.team || '-'}</p></div>}
                <div><span className="lf-mat-dl">자재명</span><p className="lf-mat-dv">{detailItem.material_name}</p></div>
                <div><span className="lf-mat-dl">수량</span><p className="lf-mat-dv">{detailItem.quantity}{detailItem.unit}</p></div>
                {detailItem.spec && <div><span className="lf-mat-dl">규격</span><p className="lf-mat-dv">{detailItem.spec}</p></div>}
                {detailItem.part_number && <div><span className="lf-mat-dl">파트넘버</span><p className="lf-mat-dv">{detailItem.part_number}</p></div>}
                <div><span className="lf-mat-dl">신청자</span><p className="lf-mat-dv">{detailItem.requester_name || '-'}</p></div>
                {detailItem.reason && <div className="lf-mat-dfull"><span className="lf-mat-dl">사유</span><p className="lf-mat-dv">{detailItem.reason}</p></div>}
                {detailItem.note && (
                  <div className="lf-mat-dfull">
                    <span className="lf-mat-dl">{detailItem.status === '반려' ? '반려 사유' : '비고'}</span>
                    <p className="lf-mat-dv">{detailItem.note}</p>
                  </div>
                )}
              </div>

              <div className="lf-mat-hist">
                <p className="lf-mat-hist-h">처리 이력</p>
                {historySteps.map(step => (
                  <div key={step.key} className={`lf-mat-hrow${step.at ? ' done' : ''}`}>
                    <span className="lf-mat-hk"><span className="lf-mat-hdot" aria-hidden="true" />{step.label}</span>
                    <span className="lf-mat-hv">{step.at ? fmtKST(step.at, 'datetime') : '-'}</span>
                  </div>
                ))}
              </div>
            </div>

            {detailHasActions && (
              <div className="lf-mat-foot lf-mat-stack">
                {detailItem.status === '신청중' && canDispatch(detailItem) && (
                  <button type="button" className="lf-mat-btn primary" disabled={actionLoading} onClick={() => requestStatusChange(detailItem, '접수')}>접수 처리</button>
                )}
                {detailItem.status === '접수' && canReceive(detailItem) && (
                  <button type="button" className="lf-mat-btn primary" disabled={actionLoading} onClick={() => requestStatusChange(detailItem, '수령')}>수령 처리</button>
                )}
                {detailItem.status === '수령' && canReceive(detailItem) && (
                  <button type="button" className="lf-mat-btn primary" disabled={actionLoading} onClick={() => requestStatusChange(detailItem, '교체완료')}>교체완료 처리</button>
                )}
                {canUndoReplace(detailItem) && (
                  <button type="button" className="lf-mat-btn primary" disabled={actionLoading} onClick={() => requestUndo(detailItem)}>교체완료 되돌리기</button>
                )}
                {(detailItem.status === '신청중' || detailItem.status === '접수') && canReject(detailItem) && (
                  <button type="button" className="lf-mat-btn soft-danger" disabled={actionLoading} onClick={() => requestStatusChange(detailItem, '반려')}>반려 처리</button>
                )}
                {canDeleteItem(detailItem) && (
                  <button type="button" className="lf-mat-btn danger-ghost" disabled={actionLoading} onClick={() => requestDelete(detailItem)}>삭제</button>
                )}
              </div>
            )}
          </div>
        </div>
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

      {/* 확인(2단계) 다이얼로그 — 상태 변경·되돌리기·삭제 공통 */}
      {pendingAction && (
        <div className="lf-mat-ov top" onClick={e => { if (e.target === e.currentTarget && !actionLoading) setPendingAction(null); }}>
          <div className="lf-mat-sheet sm" role="dialog" aria-modal="true" aria-labelledby="lf-mat-confirm-title">
            <div className="lf-mat-head">
              <h2 id="lf-mat-confirm-title">{pendingAction.title}</h2>
              <button type="button" className="lf-mat-x" aria-label="닫기" disabled={actionLoading} onClick={() => setPendingAction(null)}>×</button>
            </div>
            <div className="lf-mat-body">
              <p className="lf-mat-confirm-msg">{pendingAction.message}</p>
              <div className="lf-mat-confirm-target">
                {pendingAction.item.site_name} · {formatHogi(pendingAction.item.hogi_no)}<br />
                {pendingAction.item.material_name} {pendingAction.item.quantity}{pendingAction.item.unit}
              </div>
              {pendingAction.requireNote && (
                <div style={{ marginTop: 12 }}>
                  <label className="lf-mat-lbl" htmlFor="lf-mat-reject-note">
                    반려 사유 <span style={{ color: '#DC2626' }}>*</span>
                  </label>
                  <textarea
                    id="lf-mat-reject-note"
                    className="lf-mat-ta"
                    rows={3}
                    value={rejectNote}
                    onChange={e => setRejectNote(e.target.value)}
                    placeholder="반려 사유를 입력하세요 (비고에 저장됩니다)"
                  />
                </div>
              )}
            </div>
            <div className="lf-mat-foot">
              <button type="button" className="lf-mat-btn ghost" disabled={actionLoading} onClick={() => setPendingAction(null)}>취소</button>
              <button
                type="button"
                className={`lf-mat-btn ${pendingAction.tone === 'danger' ? 'danger' : 'primary'}`}
                disabled={actionLoading || (!!pendingAction.requireNote && !rejectNote.trim())}
                onClick={executePending}
              >
                {actionLoading ? '처리 중...' : pendingAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 토스트 안내 */}
      {toast && (
        <div className={`lf-mat-toast${toast.tone === 'error' ? ' err' : ''}`} role="status" aria-live="polite">{toast.msg}</div>
      )}

      <TabBar active="material" />
    </div>
  );
}
