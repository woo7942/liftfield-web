'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useRef, useMemo, type ReactNode } from 'react';

import { supabase } from '@/lib/supabase';
import { apiFetch } from '@/lib/apiClient';
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escapeHtml';
import { decodeHtmlEntities } from '@/lib/html-entities';
import { C, Icon, pick } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import SearchBar from '@/components/ui/SearchBar';
import FilterChips from '@/components/ui/FilterChips';
import UiCard from '@/components/ui/UiCard';
import UiButton from '@/components/ui/UiButton';
import { LF, LFH, lfSelectStyle } from '@/lib/ui-tokens';
import { accountTypeOf } from '@/lib/account';
import { ensurePushSubscription, requestPushPermission } from '@/lib/pushClient';
import { useBackClose } from '@/lib/useBackClose';
import {
  isEscalatorType,
  ELEVATOR_CAUSE_GROUPS,
  ESCALATOR_CAUSE_GROUPS,
  ACTION_GROUPS,
} from '@/lib/fault-taxonomy';
import ChipAccordion from '@/components/fault/ChipAccordion';
import ErrorCodeList from '@/components/fault/ErrorCodeList';
import PdfmIcon from '@/components/ui/PdfmIcon';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';
import { displaySiteName, siteNameKind, shortSiteId } from '@/lib/site-name';
import { FAULT_SPEECH, playVoice, VOICE_FILES, unlockVoices, unlockSpeech } from '@/components/FaultAlerts';
import MakerModelPicker, { normalizeMaker } from '@/components/fault/MakerModelPicker';
import FaultInsight from '@/components/fault/FaultInsight';
import { parseCodes } from '@/components/fault/faultAnalysis';
import FaultResultForm, { emptyResult, composeResult, isWaitingParts, type FaultResultValue } from '@/components/fault/FaultResultForm';
import {
  buildQuickSites,
  parseQuickFault,
  resolveQuickEffective,
  quickStatusOf,
  unitQueryText,
  type QuickSiteInput,
  type QuickElevatorInput,
  type QuickChoice,
  type QuickEffective,
} from '@/lib/quick-fault-parse';



interface FaultReport {
  id: string;
  site_id: string;
  site_name: string;
  hogi_no: string;
  elevator_no: string;
  equip_type: string;
  content: string;
  reporter_phone: string;
  extra: string;
  assigned_to: string;
  assigned_name: string;
  team: string;
  company_id: string;
  status: '접수대기' | '접수' | '처리중' | '완료';
  created_at: string | null;
  received_at: string | null;
  arrived_at: string | null;
  completed_at: string | null;
  fault_cause: string;
  fault_action: string;
  fault_note: string;
  error_codes: string[];
  maker?: string | null;
  model?: string | null;
}

const toDateStr = (v: string | null): string => {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}. ${pad(d.getMonth()+1)}. ${pad(d.getDate())}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const toDateObj = (v: string | null): Date => {
  if (!v) return new Date();
  const d = new Date(v);
  return isNaN(d.getTime()) ? new Date() : d;
};
const formatKoDate = (d: Date) => `${d.getFullYear()}년 ${d.getMonth()+1}월 ${d.getDate()}일`;

// ── 고장처리 내역 PDF 모달 — 기간 프리셋 ──
type PdfPresetKey = 'month' | 'prev' | '3m' | 'all' | 'custom';
const PDF_PRESETS: { key: 'month' | 'prev' | '3m' | 'all'; label: string }[] = [
  { key: 'month', label: '이번 달' },
  { key: 'prev', label: '지난 달' },
  { key: '3m', label: '최근 3개월' },
  { key: 'all', label: '전체' },
];
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pdfRangeOf = (key: PdfPresetKey): { from: string; to: string } => {
  const n = new Date();
  if (key === 'month') return { from: ymdLocal(new Date(n.getFullYear(), n.getMonth(), 1)), to: ymdLocal(new Date(n.getFullYear(), n.getMonth() + 1, 0)) };
  if (key === 'prev') return { from: ymdLocal(new Date(n.getFullYear(), n.getMonth() - 1, 1)), to: ymdLocal(new Date(n.getFullYear(), n.getMonth(), 0)) };
  if (key === '3m') return { from: ymdLocal(new Date(n.getFullYear(), n.getMonth() - 2, 1)), to: ymdLocal(new Date(n.getFullYear(), n.getMonth() + 1, 0)) };
  return { from: '', to: '' };
};
const formatShort = (v: string | null): string => {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(2);
  return `${yy}.${pad(d.getMonth()+1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const toDatetimeLocal = (v: string | null): string => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const parseDatetimeInput = (s: string): string | null => {
  if (!s.trim()) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString();
};

const STATUS_LABEL: Record<string, string> = {
  '접수대기': '접수대기', '접수': '접수중', '처리중': '처리중', '완료': '완료',
};

// ── 상태별 색상 (메인화면 팔레트 기준) ──
const STATUS_COLOR: Record<string, string> = {
  '접수대기': LF.warn,
  '접수':     LF.warn,
  '처리중':   LF.accent,
  '완료':     LF.ok,
};
// 색 토큰의 알파 배경 — 라이트에서는 기존 hex+알파(#hex12)와 같은 합성 결과, 다크에서는 다크 토큰에 맞춰 자동 보정
const tint = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;

const printHtml = (html: string) => {
  const win = window.open('', '_blank');
  if (!win) return;
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 500);
};

const ALL_TEAMS = '전체';
// 팀 이름 표시: 이미 '팀'으로 끝나면 그대로 ('파주 1팀'), 아니면 '팀'을 붙임
const teamLabel = (t?: string) => (!t ? '' : /팀$/.test(t.trim()) ? t.trim() : `${t.trim()}팀`);

// ── 미처리콜 v2 — 규칙 딱 1개: status !== '완료' AND 접수(created_at) 후 2시간(120분) 초과 ──
// 딱 120분은 제외하고 121분부터 포함. 접수 확인·현장 도착만으로는 빠지지 않고 '완료'가 되어야 빠진다.
const UNHANDLED_MIN = 120;
const UNHANDLED_MS = UNHANDLED_MIN * 60 * 1000;
const isUnhandledFault = (f: FaultReport, nowMs: number): boolean => {
  if (f.status === '완료' || !f.created_at) return false;
  const t = new Date(f.created_at).getTime();
  if (isNaN(t)) return false;
  return nowMs - t > UNHANDLED_MS;
};
const unhandledElapsedMin = (f: FaultReport, nowMs: number): number => {
  const t = f.created_at ? new Date(f.created_at).getTime() : NaN;
  if (isNaN(t)) return 0;
  return Math.max(0, Math.floor((nowMs - t) / 60000));
};
const fmtUnhandledElapsed = (mins: number): string => {
  const m = Math.max(0, Math.floor(mins));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}분 경과`;
  return r ? `${h}시간 ${r}분 경과` : `${h}시간 경과`;
};
const UNHANDLED_STATUS_LABEL: Record<string, string> = { '접수대기': '접수대기', '접수': '접수', '처리중': '처리중' };
const UNHANDLED_STATUS_CLS: Record<string, string> = { '접수대기': 'is-wait', '접수': 'is-acc', '처리중': 'is-prog' };

export default function FaultPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [userInfo, setUserInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [faults, setFaults] = useState<FaultReport[]>([]);
  const [sites, setSites] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [elevators, setElevators] = useState<any[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState(ALL_TEAMS);
  const [statusFilter, setStatusFilter] = useState('전체');
  // ── 상단 탭 2개: 전체 고장 / 미처리콜 (v2) ──
  const [faultView, setFaultView] = useState<'all' | 'unhandled'>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    // 페이지를 오래 열어 둬도 2시간 경계가 제때 넘어오도록 1분마다 기준 시각만 갱신 (DB 요청 0)
    const id = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);
  // ── 월별 보기 ──
  const [ym, setYm] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1 }; });
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [reportModal, setReportModal] = useState(false);
  const [detailModal, setDetailModal] = useState(false);
  const [selectedFault, setSelectedFault] = useState<FaultReport | null>(null);
  const [pdfModal, setPdfModal] = useState(false);
  const [pdfSiteSearch, setPdfSiteSearch] = useState('');
  const [pdfDateFrom, setPdfDateFrom] = useState('');
  const [pdfDateTo, setPdfDateTo] = useState('');
  const [pdfPreset, setPdfPreset] = useState<PdfPresetKey>('all');
  const [pdfSort, setPdfSort] = useState<'name' | 'count'>('name');
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  const [pdfToast, setPdfToast] = useState('');
  const pdfToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [unseenCount, setUnseenCount] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('fault_sound_on');
    if (saved === 'true') setSoundOn(true);
  }, []);

  const [siteSearch, setSiteSearch] = useState('');
  const [elevSearch, setElevSearch] = useState('');
  const [manualHogi, setManualHogi] = useState(false);
  const [pickMembers, setPickMembers] = useState(false);
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  // ── 지금 고장을 접수하면 누구에게 알림이 가는지 — 서버(/api/fault/notify)가 근무표 기준으로 계산한 미리보기 ──
  const [notifyPreview, setNotifyPreview] = useState<any | null>(null);
  const [form, setForm] = useState({
    siteId: '', siteName: '', hogiNo: '', elevatorNo: '', equipType: '',
    content: '', reporterPhone: '', extra: '',
  });

  // ── ⚡ 한 줄 빠른 접수 (A안 · 0원 로컬 분석) ──
  // quickRaw 에 글이 있을 때만 동작한다. 비어 있으면 아래 수동 접수 흐름은 기존과 100% 동일.
  const [quickRaw, setQuickRaw] = useState('');
  const [quickChoice, setQuickChoice] = useState<QuickChoice | null>(null);
  const [quickSiteEdit, setQuickSiteEdit] = useState(false);
  const [quickUnitEdit, setQuickUnitEdit] = useState(false);
  // 92단계 — 후보가 여러 대일 때 '전체 호기 보기' 펼침 상태
  const [quickUnitShowAll, setQuickUnitShowAll] = useState(false);
  const quickInputRef = useRef<HTMLTextAreaElement | null>(null);


  const [faultCause, setFaultCause] = useState('');
  const [faultAction, setFaultAction] = useState('');
  const [faultNote, setFaultNote] = useState('');
  const [resultForm, setResultForm] = useState<FaultResultValue>(emptyResult());
  const [receiveTarget, setReceiveTarget] = useState<FaultReport | null>(null); // 접수 확인 카드
  const [arrivedAtInput, setArrivedAtInput] = useState('');
  const [completedAtInput, setCompletedAtInput] = useState('');
  const [errorCodesInput, setErrorCodesInput] = useState<string[]>([]);
  const [makerModel, setMakerModel] = useState({ maker: '', model: '' });
  const [makerAuto, setMakerAuto] = useState(false);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session) { router.push('/login'); return; }
      const { data: userData, error: userError } = await supabase
        .from('users').select('*').eq('id', session.user.id).single();
      if (userError || !userData) { router.push('/login'); return; }
      const plan = userData.subscription_plan;
      const status = userData.subscription_status;
      const isCompany = plan === 'company' && status === 'active';
      const isPro = plan === 'pro' && status === 'active';
      if (!userData.super_admin && userData.role !== 'admin' && userData.role !== 'member' && !isPro && !isCompany) {
        router.push('/login'); return;
      }
      setUserInfo({ uid: session.user.id, ...userData });
      await loadData(userData);
    });
    return () => subscription.unsubscribe();
  }, []);
  useEffect(() => {
    audioRef.current = new Audio('/sounds/alert.mp3');
    const unlock = () => { unlockSpeech(); unlockVoices([VOICE_FILES.fault]); window.removeEventListener('pointerdown', unlock); };
    window.addEventListener('pointerdown', unlock);
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);
  useEffect(() => {
    if (!userInfo) return;
    // 개인 계정은 팀·푸시 알림이 없다
    if (accountTypeOf(userInfo) === 'personal') return;
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    // 예전 while (!confirmed) window.confirm(...) 무한 루프는 제거했다.
    //  · 권한이 이미 granted 이면 조용히 구독을 보증한다(구독이 없으면 재등록 · lib/pushClient)
    //  · 권한이 default 이면 스스로 묻지 않는다 — [켜기] 버튼 같은 사용자 제스처에서만 요청
    if (Notification.permission === 'granted') {
      setSoundOn(true);
      localStorage.setItem('fault_sound_on', 'true');
      if (userInfo.uid && userInfo.company_id) {
        ensurePushSubscription({
          userId: userInfo.uid,
          companyId: userInfo.company_id,
          team: userInfo.team,
        })
          .then((res) => {
            if (res.ok) setPushEnabled(true);
            // P2-7: 구독 보증 실패를 조용히 삼키지 않는다(원인 추적용 로그)
            else if (res.reason === 'error') console.warn('[push] 고장 알림 구독 보증 실패:', res.message || res.reason);
          })
          .catch((err) => console.warn('[push] 고장 알림 구독 보증 예외:', err));
      }
    }
  }, [userInfo]);

  useEffect(() => {
    if (!userInfo?.company_id) return;

    const channel = supabase
      .channel('fault-reports-realtime')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'fault_reports' },
        (payload) => {
          const newFault = payload.new as FaultReport;
          if (newFault.company_id !== userInfo.company_id) return;

          setFaults(prev => [newFault, ...prev]);
          setUnseenCount(prev => prev + 1);

          console.log('새 고장 접수 감지, soundOn:', soundOn);
          // 내 팀 고장이거나 관리자일 때만 소리 + 음성 안내
          const isAdminUser = userInfo.role === 'admin' || userInfo.super_admin === true;
          const myTeamFault = isAdminUser || !newFault.team || newFault.team === userInfo.team;
          if (soundOn && myTeamFault) {
            audioRef.current?.play()
              .then(() => setTimeout(() => playVoice(VOICE_FILES.fault, FAULT_SPEECH), 900))
              .catch((err) => { console.error('알림음 재생 실패:', err.name, err.message); playVoice(VOICE_FILES.fault, FAULT_SPEECH); });
          }
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [userInfo, soundOn]);

  useEffect(() => {
    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible') {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) {
          router.push('/login');
          return;
        }
        const expiresAt = data.session.expires_at;
        const now = Math.floor(Date.now() / 1000);
        if (expiresAt && expiresAt - now < 60) {
          await supabase.auth.refreshSession();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  const loadData = async (info: any) => {
    const cid = info.company_id || '';
    if (!cid) { setLoading(false); return; }
    try {
      const faultQuery = supabase
        .from('fault_reports')
        .select('*')
        .eq('company_id', cid)
        .order('created_at', { ascending: false });

      const { data: faultData } = await faultQuery;
      const faultList = (faultData || []) as FaultReport[];
      setFaults(faultList);

      const { data: siteData } = await supabase
        .from('sites')
        .select('*')
        .eq('company_id', cid)
        .order('name');
      setSites(siteData || []);

      const siteIds = (siteData || []).map((s: any) => s.id);
      if (siteIds.length > 0) {
        // ・현장 id 를 한 번에 .in() 에 넣으면 주소가 길어져 조회가 실패할 수 있어 150곳씩 나눠 조회
        // ・Supabase(Data API)는 1회 최대 1,000행만 돌려준다(Max rows=1000) → 1,000행 단위로 끝까지 받는다
        //   (이 처리가 없으면 1,000대 이후 호기가 고장등록 설비 목록에서 사라진다 — 예: LCD파크 A동-1·2 · 2027-01-01)
        const PAGE = 1000;
        const elevRows: any[] = [];
        for (let i = 0; i < siteIds.length; i += 150) {
          const chunk = siteIds.slice(i, i + 150);
          for (let from = 0; ; from += PAGE) {
            const { data, error } = await supabase
              .from('elevators')
              .select('*')
              .in('site_id', chunk)
              .order('id')
              .range(from, from + PAGE - 1);
            if (error) { console.error('[fault] elevators 조회 실패', error); break; }
            elevRows.push(...(data || []));
            if (!data || data.length < PAGE) break;
          }
        }
        // 공단에서 들어온 동·설치위치에 'R&amp;D동' 처럼 HTML 엔티티가 남아 있어(17대) 표시 전에 되돌린다
        setElevators(elevRows.map((e: any) => ({
          ...e,
          dong: decodeHtmlEntities(e.dong),
          hogi_no: decodeHtmlEntities(e.hogi_no),
          installation_place: decodeHtmlEntities(e.installation_place),
          building: decodeHtmlEntities(e.building),
        })));
      } else {
        setElevators([]);
      }

      const { data: userData } = await supabase.from('users').select('*').eq('company_id', cid).or('super_admin.is.null,super_admin.eq.false');
      const userList = userData || [];
      setUsers(userList);

      const teamFromUsers = userList.map((u: any) => u.team).filter(Boolean);
      const teamFromFaults = faultList.map((f) => f.team).filter(Boolean);
      const teamSet = new Set([...teamFromUsers, ...teamFromFaults]);
      setTeams([ALL_TEAMS, ...Array.from(teamSet)]);
    } catch (e) {
      console.error('loadData error:', e);
    } finally {
      setLoading(false);
    }
  };

  // ── 고장 접수 시 알림 발송 — 서버 알림 경로(/api/fault/notify)가 실패했을 때만 쓰는 폴백(기존 /api/push/send) ──
  //    평소에는 submitReport 가 /api/fault/notify 로 보내고, 서버가 주말·공휴일·야간이면 그날 숙직·당직 근무자에게 보낸다.
  const sendFaultPush = async (recipients: any[], siteName: string, hogiNo: string, content: string) => {
    const userIds = recipients.map((u) => u.id).filter(Boolean);
    if (userIds.length === 0) return;
    try {
      // apiFetch: 현재 로그인 세션의 access_token 을 Authorization: Bearer 로 실어 보낸다.
      await apiFetch('/api/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userIds,
          title: `🚨 ${siteName} 고장 접수`,
          body: `${hogiNo} - ${content}`,
          url: '/fault',
          // 매 건 별도 알림 — 같은 tag 가 이전 알림을 조용히 덮어쓰지 않게 고유 태그
          tag: `fault-${siteName}-${hogiNo}-${Date.now()}`,
        }),
      });
    } catch (err) {
      console.error('푸시 발송 요청 실패:', err);
    }
  };

  const submitReport = async () => {
    if (isSubmitting) return;
    if (!form.siteId) { toast.info('현장을 선택하세요'); return; }
    if (!form.hogiNo.trim()) { toast.info('승강기(설비)를 선택하거나 호기를 입력하세요'); return; }
    if (!form.content.trim()) { toast.info('고장 내용을 입력하세요'); return; }
    if (pickMembers && selectedMemberIds.length === 0) {
      { toast.info('문자를 받을 팀원을 한 명 이상 선택하세요'); return; }
    }

    setIsSubmitting(true);
    try {
      const personal = accountTypeOf(userInfo) === 'personal';
      const siteTeam = personal ? '' : (sites.find(s => s.id === form.siteId)?.team || '');
      const now = new Date().toISOString();
      const { error } = await supabase.from('fault_reports').insert({
        site_id: form.siteId, site_name: form.siteName,
        hogi_no: form.hogiNo, elevator_no: form.elevatorNo || '', equip_type: form.equipType || '',
        content: form.content, reporter_phone: form.reporterPhone, extra: form.extra,
        error_codes: [],

        assigned_to: '', assigned_name: '',
        team: siteTeam, company_id: userInfo?.company_id || '',
        status: '접수대기', created_at: now,
        received_at: null, arrived_at: null, completed_at: null,
        fault_cause: '', fault_action: '', fault_note: '',
      });
      if (error) throw error;

      if (personal) {
        // 개인: 팀원 선택·푸시 알림 없이 내 기록으로만 저장
        await loadData(userInfo);
        setReportModal(false);
        resetForm();
        toast.success('고장기록이 저장되었습니다.');
        return;
      }

      // ── 알림 수신 대상 — 서버(/api/fault/notify)가 정한다 ──
      //  · 팀원 고르기(pickMembers) → 고른 팀원만
      //  · 아니면: 주말·법정공휴일·업무시간 외 → 그날 숙직·당직 근무자(숙직표 사용 ON — 기본 메뉴 「근무·휴가」 ON 인 모든 회사)
      //             평일 업무시간 · 숙직표 OFF · 규칙 OFF · 그날 근무자 없음 → 현장 담당 팀(기존 규칙)
      let notify: any = null;
      try {
        const res = await apiFetch('/api/fault/notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            siteName: form.siteName,
            hogiNo: form.hogiNo,
            content: form.content,
            team: siteTeam,
            ...(pickMembers ? { userIds: selectedMemberIds } : {}),
          }),
        });
        if (res.ok) notify = await res.json().catch(() => null);
      } catch (err) {
        console.error('고장 알림 요청 실패:', err);
      }

      if (!notify || !notify.ok) {
        // 서버 알림 경로 실패 → 기존 방식(브라우저에서 팀·선택 팀원에게 /api/push/send)으로 폴백해 알림이 빠지지 않게
        const recipients = pickMembers
          ? users.filter(u => selectedMemberIds.includes(u.id))
          : users.filter(u => u.team === siteTeam);
        await sendFaultPush(recipients, form.siteName, form.hogiNo, form.content);
        await loadData(userInfo);
        setReportModal(false);
        resetForm();
        toast.success(
          pickMembers
            ? `고장신고가 접수되었습니다! 선택하신 팀원 ${recipients.length}명에게 알림이 전송됩니다.`
            : '고장신고가 접수되었습니다! 해당 팀 전체에게 알림이 전송됩니다.'
        );
        return;
      }

      if (!pickMembers) setNotifyPreview(notify);
      const sentCount = Array.isArray(notify.targets) ? notify.targets.length : 0;
      await loadData(userInfo);
      setReportModal(false);
      resetForm();
      toast.success(
        pickMembers
          ? `고장신고가 접수되었습니다! 선택하신 팀원 ${sentCount}명에게 알림이 전송됩니다.`
          : notify.mode === 'duty'
            ? `근무시간 외 고장접수 — 오늘 ${notify.summary}에게 알림을 전송했습니다.`
            : notify.mode === 'team'
              ? `고장신고가 접수되었습니다! 현장 담당 팀(${notify.team || siteTeam}) ${sentCount}명에게 알림이 전송됩니다.`
              : '고장신고가 접수되었습니다! (알림 대상이 없어 푸시는 보내지 않았습니다.)'
      );
    } catch (e: any) {
      toast.error('오류: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  async function enablePushNotification(silent = false) {
    // 사용자 제스처 안에서만 호출한다 (권한 요청 + 구독 보증 + push_subscriptions upsert)
    if (!userInfo?.uid || !userInfo?.company_id) return;
    const res = await requestPushPermission({
      userId: userInfo.uid,
      companyId: userInfo.company_id,
      team: userInfo.team,
    });
    if (res.ok) {
      setPushEnabled(true);
      if (!silent) toast.success('푸시 알림이 활성화되었습니다.');
      return;
    }
    if (!silent) {
      if (res.reason === 'unsupported') toast.error('이 브라우저는 푸시 알림을 지원하지 않습니다.');
      else if (res.reason === 'denied' || res.reason === 'default') toast.error('알림 권한이 거부되었습니다.');
      else toast.error('푸시 알림 등록에 실패했습니다.');
    }
  }

  // 접수하기 → 고장 내용 요약 카드를 먼저 보여주고 [확인]을 누르면 접수
  const handleReceive = (fault: FaultReport) => setReceiveTarget(fault);

  const confirmReceive = async (fault: FaultReport) => {
    try {
      const { data, error } = await supabase
        .from('fault_reports')
        .update({
          status: '접수',
          received_at: new Date().toISOString(),
          assigned_to: userInfo?.uid || '',
          assigned_name: userInfo?.name || '',
        })
        .eq('id', fault.id)
        .eq('status', '접수대기')
        .select();
      if (error) throw error;
      if (!data || data.length === 0) {
        setReceiveTarget(null);
        toast.info('이미 다른 팀원이 접수를 완료했습니다.');
        await loadData(userInfo);
        return;
      }
      setReceiveTarget(null);
      await loadData(userInfo);
    } catch (e: any) {
      toast.error('오류: ' + e.message);
    }
  };

  const handleSetInProgress = async (fault: FaultReport) => {
    try {
      const now = new Date().toISOString();
      const { error } = await supabase.from('fault_reports').update({ status: '처리중', arrived_at: now }).eq('id', fault.id);
      if (error) throw error;
      setSelectedFault(prev => prev ? { ...prev, status: '처리중', arrived_at: now } : prev);
      setArrivedAtInput(toDatetimeLocal(now));
      await loadData(userInfo);
    } catch (e: any) {
      toast.error('오류: ' + e.message);
    }
  };

  const submitComplete = async () => {
    if (!selectedFault) return;
    const composed = composeResult(resultForm);
    if (!resultForm.cause.trim()) { toast.info('고장 원인을 입력하세요'); return; }
    if (!resultForm.action.trim()) { toast.info('처리 내용을 입력하세요'); return; }
    const arrivedDate = parseDatetimeInput(arrivedAtInput) ?? selectedFault.arrived_at ?? new Date().toISOString();
    const completedDate = parseDatetimeInput(completedAtInput) ?? new Date().toISOString();
    try {
      const { error } = await supabase.from('fault_reports').update({
        fault_cause: composed.fault_cause, fault_action: composed.fault_action, fault_note: composed.fault_note,
        // 한 칸에 '71,72' / '71 72' / '에러 71.72' 처럼 써도 코드별로 나눠 저장
        error_codes: parseCodes(errorCodesInput || []),
        maker: makerModel.maker || null,
        model: makerModel.model.trim() || null,

        arrived_at: arrivedDate, completed_at: completedDate,
        status: isWaitingParts(resultForm) ? '처리중' : '완료',
      }).eq('id', selectedFault.id);
      if (error) throw error;
      await loadData(userInfo);
      setDetailModal(false);
      resetDetailFields();
      toast.success('처리 완료가 저장되었습니다!');
    } catch (e: any) {
      toast.error('오류: ' + e.message);
    }
  };

  const deleteFault = async (fault: FaultReport, closeModal = false) => {
    const ok = await confirm({
      title: '고장 기록을 삭제할까요?',
      body: '정말 삭제하시겠습니까? 삭제한 기록은 되돌릴 수 없어요.',
      details: [
        { label: '현장', value: fault.site_name || '-' },
        { label: '호기', value: fault.hogi_no || '-' },
      ],
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    try {
      const { error } = await supabase.from('fault_reports').delete().eq('id', fault.id);
      if (error) throw error;
      if (closeModal) setDetailModal(false);
      await loadData(userInfo);
      toast.success('삭제되었습니다.');
    } catch (e: any) {
      toast.error('오류: ' + e.message);
    }
  };

  const openDetail = (fault: FaultReport) => {
    setSelectedFault(fault);
    setFaultCause(fault.fault_cause || '');
    setFaultAction(fault.fault_action || '');
    setFaultNote(fault.fault_note || '');
    setArrivedAtInput(fault.arrived_at ? toDatetimeLocal(fault.arrived_at) : '');
    setCompletedAtInput(fault.completed_at ? toDatetimeLocal(fault.completed_at) : '');
    setErrorCodesInput(fault.error_codes || []);
    // 제조사·모델: 이미 저장된 값 → 없으면 승강기 대장(elevators)에서 자동으로
    {
      const ev = elevators.find((e: any) => e.site_id === fault.site_id && (
        (fault.elevator_no && e.elevator_no === fault.elevator_no) || e.hogi_no === fault.hogi_no));
      if (fault.maker) { setMakerModel({ maker: fault.maker, model: fault.model || '' }); setMakerAuto(false); }
      else if (ev && (ev.manufacturer_name || ev.elvtr_model)) {
        setMakerModel({ maker: normalizeMaker(ev.manufacturer_name), model: (ev.elvtr_model || '').trim() }); setMakerAuto(true);
      } else { setMakerModel({ maker: '', model: '' }); setMakerAuto(false); }
    }
    setResultForm({ ...emptyResult(), cause: fault.fault_cause || '', action: (fault.fault_action || '').replace(/\s*\(부품 대기\)$/, ''), note: fault.fault_note || '' });
    setDetailModal(true);
  };

  const resetForm = () => {
    setForm({ siteId: '', siteName: '', hogiNo: '', elevatorNo: '', equipType: '', content: '', reporterPhone: '', extra: '' });
    setSiteSearch(''); setElevSearch(''); setManualHogi(false);
    setPickMembers(false); setSelectedMemberIds([]);
    // ⚡ 한 줄 빠른 접수 상태도 함께 초기화
    setQuickRaw(''); setQuickChoice(null); setQuickSiteEdit(false); setQuickUnitEdit(false); setQuickUnitShowAll(false);
  };

    const resetDetailFields = () => {
    setFaultCause(''); setFaultAction(''); setFaultNote(''); setResultForm(emptyResult());
    setArrivedAtInput(''); setCompletedAtInput(''); setErrorCodesInput([]);
    setMakerModel({ maker: '', model: '' }); setMakerAuto(false);
  };


  const safeFileTitle = (s: string) => s.replace(/[\\/:*?"<>|]/g, '').trim();

  const exportSinglePDF = (fault: FaultReport) => {
    const reportDate = toDateObj(fault.created_at);
    const todayStr = formatKoDate(new Date());
    const docNo = `LF-${reportDate.getFullYear()}${String(reportDate.getMonth()+1).padStart(2,'0')}${String(reportDate.getDate()).padStart(2,'0')}-${fault.id.toString().slice(-4).toUpperCase()}`;
    const site = sites.find(s => s.id === fault.site_id);
    const docTitle = safeFileTitle(`${fault.site_name} ${fault.hogi_no} 고장처리보고서`);

    // P2 보안 수정(2026-12-31): 인쇄 HTML 에 들어가는 모든 동적 값은 escapeHtml 로 escape
    printHtml(`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"/><title>${escapeHtml(docTitle)}</title>
<style>
  @page { size: A4 portrait; margin: 20mm 15mm; }
  * { box-sizing: border-box; }
  body { font-family:'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif; color:#111; font-size:10pt; line-height:1.5; margin:0; padding:0; }
  .header { text-align:center; border-bottom:3px double #111; padding-bottom:12px; margin-bottom:18px; }
  .company { font-size:10pt; color:#555; letter-spacing:4px; margin-bottom:4px; }
  .title { font-size:22pt; font-weight:bold; letter-spacing:8px; margin:6px 0; }
  .doc-info { display:flex; justify-content:space-between; font-size:9pt; color:#444; margin-bottom:14px; }
  table.main { width:100%; border-collapse:collapse; margin-bottom:14px; }
  table.main th,table.main td { border:1px solid #333; padding:7px 10px; vertical-align:middle; font-size:10pt; }
  table.main th { background:#f3f4f6; text-align:center; font-weight:600; width:22%; }
  table.main td { text-align:left; }
  .time-table { width:100%; border-collapse:collapse; margin-bottom:14px; }
  .time-table th { background:#1f2937; color:#fff; padding:7px 10px; font-size:9pt; text-align:center; border:1px solid #333; }
  .time-table td { border:1px solid #333; padding:7px 10px; font-size:9pt; text-align:center; }
  .section-title { font-size:11pt; font-weight:bold; border-left:4px solid #111; padding-left:8px; margin:14px 0 8px; }
  .content-box { border:1px solid #333; padding:10px 12px; min-height:55px; white-space:pre-wrap; margin-bottom:10px; font-size:10pt; }
  .badge { display:inline-block; padding:2px 10px; border-radius:4px; font-weight:bold; font-size:9pt; color:#fff;
    background:${fault.status==='완료'?'#16a34a':fault.status==='처리중'?'#2563eb':'#ea580c'}; }
  .footer { margin-top:20px; border-top:1px solid #999; padding-top:8px; font-size:8pt; color:#666; text-align:center; }
  .signature { margin-top:30px; text-align:right; }
</style></head><body>
  <div class="header">
    <div class="company">L I F T &nbsp; F I E L D</div>
    <div class="title">고 장 처 리 보 고 서</div>
  </div>
  <div class="doc-info">
    <div>문서번호: <strong>${escapeHtml(docNo)}</strong></div>
    <div>출력일자: <strong>${escapeHtml(todayStr)}</strong></div>
  </div>
  <table class="main">
    <tr><th>현장명</th><td>${escapeHtml(fault.site_name||'-')}</td><th>호기</th><td>${escapeHtml(fault.hogi_no||'-')}${fault.elevator_no?` (${escapeHtml(fault.elevator_no)})`:''}</td></tr>
    <tr><th>주소</th><td colspan="3">${escapeHtml(site?.address||'-')}</td></tr>
    <tr><th>담당자</th><td>${escapeHtml(fault.assigned_name||'-')}</td><th>처리상태</th><td><span class="badge">${escapeHtml(STATUS_LABEL[fault.status]||fault.status)}</span></td></tr>
    ${fault.reporter_phone?`<tr><th>신고자 연락처</th><td colspan="3">${escapeHtml(fault.reporter_phone)}</td></tr>`:''}
    ${fault.maker ? `<tr><th>제조사·모델</th><td colspan="3">${escapeHtml(fault.maker)} ${escapeHtml(fault.model || '')}</td></tr>` : ''}
     ${fault.error_codes && fault.error_codes.length > 0 ? `<tr><th>에러코드</th><td colspan="3">${escapeHtml(fault.error_codes.join(', '))}</td></tr>` : ''}
  </table>
  <div class="section-title">📋 시간 내역</div>
  <table class="time-table">
    <thead><tr><th>고장 발생</th><th>접수</th><th>현장 도착</th><th>처리 완료</th></tr></thead>
    <tbody><tr>
      <td>${escapeHtml(toDateStr(fault.created_at))}</td>
      <td>${escapeHtml(toDateStr(fault.received_at))}</td>
      <td>${escapeHtml(toDateStr(fault.arrived_at))}</td>
      <td>${escapeHtml(toDateStr(fault.completed_at))}</td>
    </tr></tbody>
  </table>
  <div class="section-title">1. 고장 내용</div>
  <div class="content-box">${escapeHtmlMultiline(fault.content||'내용 없음')}</div>
  <div class="section-title">2. 고장 원인</div>
  <div class="content-box">${fault.fault_cause?escapeHtmlMultiline(fault.fault_cause):'<span style="color:#999">미입력</span>'}</div>
  <div class="section-title">3. 처리 내용</div>
  <div class="content-box">${fault.fault_action?escapeHtmlMultiline(fault.fault_action):'<span style="color:#999">미입력</span>'}</div>
  <div class="section-title">4. 비고</div>
  <div class="content-box">${fault.fault_note?escapeHtmlMultiline(fault.fault_note):'<span style="color:#999">-</span>'}</div>
  <div class="signature">
    <div style="font-size:10pt;margin-bottom:20px;">${escapeHtml(formatKoDate(reportDate))}</div>
    <div style="font-size:14pt;font-weight:bold;letter-spacing:6px;">리 프 트 필 드</div>
  </div>
  <div class="footer">본 문서는 LiftField 시스템에서 자동 생성된 공식 문서입니다. (Doc No. ${escapeHtml(docNo)})</div>
</body></html>`);
  };

  // 현장명 보정 — 스냅샷(site_name)이 비면 sites.name 으로, 둘 다 없으면 방어 문구
  const faultSiteLabel = (f: { site_id: string; site_name?: string | null }) => {
    const snap = String(f.site_name ?? '').trim();
    if (snap) return snap;
    const s = sites.find(x => x.id === f.site_id);
    return s ? displaySiteName(s) : `(현장명 없음 · ID ${shortSiteId(f.site_id)})`;
  };

  const exportListPDF = (siteId?: string) => {
    let targetFaults = siteId
      ? faults.filter(f => f.site_id === siteId && f.status === '완료')
      : faults.filter(f => f.status === '완료');
    if (pdfDateFrom) {
      const from = new Date(pdfDateFrom); from.setHours(0,0,0,0);
      targetFaults = targetFaults.filter(f => toDateObj(f.created_at) >= from);
    }
    if (pdfDateTo) {
      const to = new Date(pdfDateTo); to.setHours(23,59,59,999);
      targetFaults = targetFaults.filter(f => toDateObj(f.created_at) <= to);
    }
    if (targetFaults.length === 0) { toast.info('해당 기간에 완료된 고장신고가 없습니다'); return; }

    const targetSite = siteId ? (sites.find(s => s.id === siteId) || { id: siteId }) : null;
    const siteName = targetSite ? displaySiteName(targetSite) : '전체 현장';
    const todayStr = formatKoDate(new Date());
    const now = new Date();
    const docNo = `LF-LIST-${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}`;
    const periodStr = pdfDateFrom || pdfDateTo ? `${pdfDateFrom||'시작'} ~ ${pdfDateTo||'현재'}` : '전체 기간';
    const titleBase = targetSite && siteNameKind(targetSite) === 'defense' ? '' : siteName;
    const docTitle = safeFileTitle(`${titleBase} 고장처리내역서`.trim());

    const rows = targetFaults.map((f, idx) => `
      <tr>
        <td class="c">${idx+1}</td>
        <td class="c nw">${escapeHtml(formatShort(f.created_at))}</td>
        <td class="c nw">${escapeHtml(formatShort(f.received_at))}</td>
        <td class="c nw">${escapeHtml(formatShort(f.arrived_at))}</td>
        <td class="c nw">${escapeHtml(formatShort(f.completed_at))}</td>
        <td class="l">${escapeHtml(faultSiteLabel(f)||'-')}</td>
        <td class="c">${escapeHtml(f.hogi_no||'-')}</td>
        <td class="l">${escapeHtmlMultiline(f.content||'-')}</td>
        <td class="l">${escapeHtmlMultiline(f.fault_cause||'-')}</td>
        <td class="l">${escapeHtmlMultiline(f.fault_action||'-')}</td>
        <td class="c">${escapeHtml(f.assigned_name||'-')}</td>
        <td class="l">${escapeHtmlMultiline(f.fault_note||'-')}</td>
      </tr>`).join('');

    // P2 보안 수정(2026-12-31): 인쇄 HTML 에 들어가는 모든 동적 값은 escapeHtml 로 escape
    printHtml(`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"/><title>${escapeHtml(docTitle)}</title>
<style>
  @page { size: A4 landscape; margin: 12mm 8mm; }
  * { box-sizing: border-box; }
  body { font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif; color:#111; font-size:8pt; padding:10px; margin:0; }
  .header { text-align:center; border-bottom:3px double #111; padding-bottom:10px; margin-bottom:12px; }
  .title { font-size:18pt; font-weight:bold; letter-spacing:8px; }
  .doc-info { display:flex; justify-content:space-between; font-size:8pt; color:#444; margin-bottom:8px; }
  table { width:100%; border-collapse:collapse; }
  th,td { border:1px solid #333; padding:4px 3px; vertical-align:middle; font-size:7.5pt; word-break:keep-all; }
  th { background:#1f2937; color:#fff; text-align:center; }
  td.c { text-align:center; } td.l { text-align:left; vertical-align:top; }
  td.nw { white-space:nowrap; font-size:7pt; }
  .footer { margin-top:12px; border-top:1px solid #999; padding-top:6px; font-size:7.5pt; color:#666; text-align:center; }
</style></head><body>
  <div class="header">
    <div style="font-size:9pt;color:#555;letter-spacing:4px;margin-bottom:4px;">L I F T &nbsp; F I E L D</div>
    <div class="title">고 장 처 리 내 역 서</div>
  </div>
  <div class="doc-info">
    <div>문서번호: <strong>${escapeHtml(docNo)}</strong> &nbsp;|&nbsp; 대상: <strong>${escapeHtml(siteName)}</strong> &nbsp;|&nbsp; 기간: <strong>${escapeHtml(periodStr)}</strong> &nbsp;|&nbsp; 총 <strong>${targetFaults.length}건</strong></div>
    <div>출력일자: <strong>${escapeHtml(todayStr)}</strong></div>
  </div>
  <table>
    <colgroup>
      <col style="width:3%"/><col style="width:8%"/><col style="width:8%"/>
      <col style="width:8%"/><col style="width:8%"/><col style="width:10%"/>
      <col style="width:4%"/><col style="width:13%"/><col style="width:11%"/>
      <col style="width:13%"/><col style="width:6%"/><col style="width:8%"/>
    </colgroup>
    <thead><tr>
      <th>No.</th><th>고장발생</th><th>접수</th><th>도착</th><th>완료</th>
      <th>현장</th><th>호기</th><th>고장내용</th><th>고장원인</th>
      <th>처리내용</th><th>담당자</th><th>비고</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div style="margin-top:12px;text-align:right;">
    <div style="font-size:9pt;margin-bottom:10px;">${escapeHtml(todayStr)}</div>
    <div style="font-size:12pt;font-weight:bold;letter-spacing:5px;">리 프 트 필 드</div>
  </div>
  <div class="footer">본 문서는 LiftField 시스템에서 자동 생성된 공식 문서입니다. (Doc No. ${escapeHtml(docNo)})</div>
</body></html>`);
  };

  // ── 월별 범위 ──
  const nowD = new Date();
  const isThisMonth = ym.y === nowD.getFullYear() && ym.m === nowD.getMonth() + 1;
  const monthStart = new Date(ym.y, ym.m - 1, 1);
  const inMonthOf = (v: string | null, y: number, m: number) => {
    if (!v) return false; const d = new Date(v);
    return !isNaN(d.getTime()) && d.getFullYear() === y && d.getMonth() + 1 === m;
  };
  const isPersonal = accountTypeOf(userInfo) === 'personal';
  const teamFaults = faults.filter(f => isPersonal || teamFilter === ALL_TEAMS || f.team === teamFilter);
  // 이번 달을 볼 때는 지난 달에 접수됐지만 아직 미처리인 건(이월)도 함께 표시
  const isCarry = (f: FaultReport) => isThisMonth && f.status !== '완료' && !!f.created_at && new Date(f.created_at) < monthStart;
  const monthFaults = teamFaults.filter(f => inMonthOf(f.created_at, ym.y, ym.m) || isCarry(f));
  const monthOnly = teamFaults.filter(f => inMonthOf(f.created_at, ym.y, ym.m));
  const carryCount = monthFaults.filter(isCarry).length;
  // ── 미처리콜 v2: 규칙 하나(status !== '완료' AND created_at 후 120분 초과) → 오래된 순 ──
  // 팀·월 필터와 무관하게 회사 전체 고장에서 찾는다 (월을 넘겨 남은 건이야말로 미처리콜).
  const unhandledFaults = faults
    .filter(f => isUnhandledFault(f, nowMs))
    .sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
  const unhandledCount = unhandledFaults.length;
  const moveMonth = (n: number) => setYm(c => { const d = new Date(c.y, c.m - 1 + n, 1); return { y: d.getFullYear(), m: d.getMonth() + 1 }; });

  // 월 요약
  const mDone = monthOnly.filter(f => f.status === '완료');
  const mRate = monthOnly.length ? Math.round((mDone.length / monthOnly.length) * 100) : 0;
  const durs = mDone.map(f => {
    const a = new Date(f.received_at || f.created_at || ''), b = new Date(f.completed_at || '');
    return isNaN(a.getTime()) || isNaN(b.getTime()) ? null : (b.getTime() - a.getTime()) / 60000;
  }).filter((x): x is number => x !== null && x >= 0);
  const avgMin = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null;
  const fmtDur = (m: number | null) => m === null ? '-' : m < 60 ? `${Math.round(m)}분` : m < 1440 ? `${(m / 60).toFixed(1)}시간` : `${(m / 1440).toFixed(1)}일`;
  const prevD = new Date(ym.y, ym.m - 2, 1);
  const prevCount = teamFaults.filter(f => inMonthOf(f.created_at, prevD.getFullYear(), prevD.getMonth() + 1)).length;
  const diff = monthOnly.length - prevCount;

  // 최근 6개월 추이 (선택한 달 기준)
  const trend = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(ym.y, ym.m - 6 + i, 1); const y = d.getFullYear(), m = d.getMonth() + 1;
    const list = teamFaults.filter(f => inMonthOf(f.created_at, y, m));
    return { y, m, total: list.length, done: list.filter(f => f.status === '완료').length };
  });
  const trendMax = Math.max(1, ...trend.map(t => t.total));

  // 많이 난 현장/호기, 고장 원인
  const topBy = (key: (f: FaultReport) => string) => {
    const m: Record<string, number> = {};
    monthOnly.forEach(f => { const k = key(f); if (k) m[k] = (m[k] || 0) + 1; });
    return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 5);
  };
  const topUnits = topBy(f => [f.site_name, f.hogi_no].filter(Boolean).join(' '));
  const topCauses = topBy(f => (f.fault_cause || '').split(/[,\n]/)[0].trim());

  const filteredFaults = monthFaults.filter(f => {
    const matchTeam = teamFilter === ALL_TEAMS || f.team === teamFilter;
    const matchStatus = statusFilter === '전체' || f.status === statusFilter;
    const matchSearch =
      f.site_name?.includes(search) || f.hogi_no?.includes(search) ||
      f.assigned_name?.includes(search) || f.content?.includes(search);
    return matchTeam && matchStatus && matchSearch;
  });

  const filteredSites = siteSearch.trim()
    ? sites.filter(s =>
        s.name?.toLowerCase().includes(siteSearch.toLowerCase()) ||
        s.address?.toLowerCase().includes(siteSearch.toLowerCase()))
    : sites;

  const siteElevators = form.siteId ? elevators.filter(e => e.site_id === form.siteId) : [];
const filteredElevators = elevSearch.trim()
  ? siteElevators.filter(e =>
      e.hogi_no?.toLowerCase().includes(elevSearch.toLowerCase()) ||
      e.elevator_no?.toLowerCase().includes(elevSearch.toLowerCase()) ||
      e.dong?.toLowerCase().includes(elevSearch.toLowerCase()))
  : siteElevators;

// 🏢 동별 그룹핑 (InspectionPage와 동일한 정렬 규칙)
const getHogiNum = (h?: string) => parseInt((h || '').replace(/[^0-9]/g, '') || '0');
const groupedElevators = useMemo(() => {
  const map: Record<string, any[]> = {};
  filteredElevators.forEach(e => {
    const key = e.dong || '동 미지정';
    if (!map[key]) map[key] = [];
    map[key].push(e);
  });
  Object.values(map).forEach(arr =>
    arr.sort((a, b) => getHogiNum(a.hogi_no) - getHogiNum(b.hogi_no))
  );
  return Object.entries(map).sort(([a], [b]) => a.localeCompare(b, 'ko', { numeric: true }));
}, [filteredElevators]);

  // ── ⚡ 한 줄 빠른 접수 파생값 (현재 계정의 sites · elevators 만 사용 · 외부 API 0) ──
  const quickSites = useMemo(
    () => buildQuickSites((sites || []) as QuickSiteInput[], (elevators || []) as QuickElevatorInput[]),
    [sites, elevators],
  );
  const quickParse = useMemo(() => parseQuickFault(quickRaw, quickSites), [quickRaw, quickSites]);
  const quickEff: QuickEffective = useMemo(
    () => resolveQuickEffective(quickParse, quickChoice, quickSites),
    [quickParse, quickChoice, quickSites],
  );
  const quickActive = quickRaw.trim().length > 0;
  const quickStatus = quickStatusOf(quickEff);

  useEffect(() => {
    const el = quickInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 30), 56)}px`;
  }, [quickRaw, reportModal]);

  // ── 오늘 고장 알림 대상 미리보기 — 서버(/api/fault/notify)가 지금 시각·근무표 기준으로 계산 ──
  //    · 주말·공휴일·업무시간 외 + 근무표에 근무자 있음 → '숙직 우경주 · 황인호' 처럼 표시
  //    · 평일 업무시간·근무자 없음·숙직표 OFF → 담당 팀 기준 (접수 창의 기존 안내 문구 그대로)
  //    · nowMs(1분마다 갱신)로 08:30·17:30 경계를 넘어가면 다시 계산한다
  useEffect(() => {
    if (!userInfo || accountTypeOf(userInfo) === 'personal') { setNotifyPreview(null); return; }
    let alive = true;
    const team = sites.find((s: any) => s.id === form.siteId)?.team || '';
    apiFetch(`/api/fault/notify${team ? `?team=${encodeURIComponent(team)}` : ''}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (alive && json && json.ok) setNotifyPreview(json); })
      .catch(() => { /* 미리보기 실패 → 기존 안내 문구 유지 */ });
    return () => { alive = false; };
  }, [userInfo, form.siteId, sites, reportModal, nowMs]);

  const applyQuickEffToForm = (eff: QuickEffective) => {
    if (eff.kind === 'empty') return;
    const qSite = eff.kind === 'ok' || eff.kind === 'unit_missing' ? eff.site : null;
    const qUnit = eff.kind === 'ok' ? eff.unit : null;
    setForm(prev => ({
      ...prev,
      siteId: qSite ? qSite.id : '',
      siteName: qSite ? qSite.name : '',
      hogiNo: qUnit ? qUnit.hogiNo : '',
      elevatorNo: qUnit ? qUnit.elevatorNo : '',
      equipType: qUnit ? qUnit.equipType : '',
      content: eff.p.symptom || '',
      reporterPhone: eff.p.phone || '',
    }));
  };

  const applyQuickInput = (raw: string, choice: QuickChoice | null = null) => {
    setQuickRaw(raw);
    setQuickChoice(choice);
    const p = parseQuickFault(raw, quickSites);
    const eff = resolveQuickEffective(p, choice, quickSites);
    applyQuickEffToForm(eff);
  };

  const onQuickInput = (value: string) => {
    setQuickSiteEdit(false); setQuickUnitEdit(false); setQuickUnitShowAll(false);
    setManualHogi(false); setSiteSearch(''); setElevSearch('');
    applyQuickInput(value, null);
  };

  const clearQuick = () => {
    setQuickSiteEdit(false); setQuickUnitEdit(false); setQuickUnitShowAll(false);
    setQuickRaw(''); setQuickChoice(null);
    resetForm();
  };

  const pickQuickSite = (siteId: string) => {
    setQuickSiteEdit(false); setQuickUnitEdit(false); setQuickUnitShowAll(false);
    setManualHogi(false); setSiteSearch(''); setElevSearch('');
    applyQuickInput(quickRaw, { forRaw: quickRaw, kind: 'site', siteId });
  };

  const pickQuickUnit = (siteId: string, unitId: string) => {
    setQuickUnitEdit(false); setQuickUnitShowAll(false); setManualHogi(false);
    applyQuickInput(quickRaw, { forRaw: quickRaw, kind: 'unit', siteId, unitId });
  };

  const toggleManualHogi = () => {
    if (!quickActive) { setManualHogi(v => !v); return; }
    if (!manualHogi) {
      // 등록 호기 칩 → 직접 입력으로 전환 (호기 칸을 비우고 입력을 기다린다)
      setManualHogi(true); setQuickUnitEdit(false); setQuickUnitShowAll(false); setQuickChoice(null);
      setForm(prev => ({ ...prev, hogiNo: '', elevatorNo: '', equipType: '' }));
    } else {
      setManualHogi(false); setQuickUnitEdit(false); setQuickUnitShowAll(false); setQuickChoice(null);
      const p = parseQuickFault(quickRaw, quickSites);
      applyQuickEffToForm(resolveQuickEffective(p, null, quickSites));
    }
  };

  const setManualUnitField = (key: 'hogiNo' | 'elevatorNo' | 'equipType', value: string) => {
    const next = { ...form, [key]: value };
    setForm(next);
    if (quickActive) {
      if (next.hogiNo.trim()) {
        setQuickChoice({
          forRaw: quickRaw, kind: 'manual', siteId: next.siteId,
          hogiNo: next.hogiNo.trim(), elevatorNo: next.elevatorNo.trim(), equipType: next.equipType || '승강기',
        });
      } else {
        setQuickChoice(null);
      }
    }
  };

  // 빠른 접수 안전 잠금 — 잠금 사유가 있으면 발송 버튼을 잠근다
  const quickLockMsg: string | null = (() => {
    if (!quickActive) return null;
    if (quickEff.kind === 'ambiguous') return '후보를 선택하면 발송할 수 있어요';
    if (quickEff.kind === 'unit_missing') return '호기를 선택하면 발송할 수 있어요';
    if (quickEff.kind === 'site_missing') return '현장을 선택하면 발송할 수 있어요';
    if (quickEff.kind === 'ok') {
      if (!form.siteId) return '현장을 선택하면 발송할 수 있어요';
      if (!form.hogiNo.trim()) return '호기를 선택하면 발송할 수 있어요';
      if (!form.content.trim()) return '고장 내용을 입력하면 발송할 수 있어요';
    }
    return null;
  })();
  const quickCtaLocked = !!quickLockMsg;
  const quickCtaLabel = isSubmitting
    ? '접수 중...'
    : quickCtaLocked
      ? (quickLockMsg as string)
      : (quickActive && quickEff.kind === 'ok' && !isPersonal ? '접수 + 팀원 알림 발송' : '고장 접수하기');

  const quickEquipSite = quickActive && (quickEff.kind === 'ok' || quickEff.kind === 'unit_missing') ? quickEff.site : null;
  const quickUnitMissingMsg = quickEff.kind === 'unit_missing'
    ? (quickEff.unitQuery
        ? (quickEff.unitCandidates.length > 1
            ? `‘${unitQueryText(quickEff.unitQuery)}’가 여러 대예요 — 등록된 호기 중 선택`
            : `‘${unitQueryText(quickEff.unitQuery)}’는 이 현장에 없어요 — 등록된 호기 중 선택`)
        : '등록된 호기 중 선택하세요')
    : '';

  // 92단계 — ‘N호기’가 여러 대일 때: 호기 번호 + 감지 기종(E/L·E/S…)으로 좁힌 추천 후보만 위에 크게,
  // 나머지 호기는 '전체 호기 보기' 접기 아래로 숨긴다.
  const quickUnitRec = quickEff.kind === 'unit_missing' ? quickEff.unitCandidates : [];
  const quickShowRec = quickEff.kind === 'unit_missing' && quickUnitRec.length > 1;
  const quickUnitRest = quickEquipSite
    ? quickEquipSite.units.filter((u) => !quickUnitRec.some((r) => r.id === u.id))
    : [];

  const quickChips: ReactNode[] = [];
  if (quickActive) {
    if (quickEff.kind === 'ok') {
      quickChips.push(<span key="site" className="lf-qk-hl site"><b>현장</b>{quickEff.site.name}</span>);
      quickChips.push(<span key="unit" className="lf-qk-hl unit"><b>호기</b>{quickEff.unit.code || quickEff.unit.label}</span>);
    } else if (quickEff.kind === 'ambiguous') {
      quickChips.push(<span key="site" className="lf-qk-hl site"><b>현장</b>{quickParse.siteKey || ''} · 후보 {quickEff.candidates.length}곳</span>);
      if (quickParse.unitQuery) quickChips.push(<span key="unit" className="lf-qk-hl unit"><b>호기</b>{unitQueryText(quickParse.unitQuery)}</span>);
    } else if (quickEff.kind === 'unit_missing') {
      quickChips.push(<span key="site" className="lf-qk-hl site"><b>현장</b>{quickEff.site.name}</span>);
      quickChips.push(quickEff.unitQuery
        ? <span key="unit" className="lf-qk-hl warn"><b>호기</b>{unitQueryText(quickEff.unitQuery)} · {quickEff.unitCandidates.length > 1 ? '여러 대' : '미발견'}</span>
        : <span key="unit" className="lf-qk-hl warn"><b>호기</b>미입력</span>);
    } else if (quickEff.kind === 'site_missing') {
      quickChips.push(<span key="site" className="lf-qk-hl bad"><b>현장</b>미매칭</span>);
      if (quickParse.unitQuery) quickChips.push(<span key="unit" className="lf-qk-hl unit"><b>호기</b>{unitQueryText(quickParse.unitQuery)}</span>);
    }
    const qSym = quickEff.kind === 'ok' ? quickEff.symptom : quickParse.symptom;
    const qPhone = quickEff.kind === 'ok' ? quickEff.phone : quickParse.phone;
    if (qSym) quickChips.push(<span key="sym" className="lf-qk-hl sym"><b>증상</b>{qSym}</span>);
    if (qPhone) quickChips.push(<span key="phone" className="lf-qk-hl phone"><b>연락처</b>{qPhone}</span>);
  }


  // ⚠️ 수정 1: form.equipType이 아니라 selectedFault.equip_type을 기준으로 판단해야 합니다.
  // (form.equipType은 "새 고장 접수" 모달 전용 값이라 처리 모달에서는 항상 비어있어서
  //  에스컬레이터 고장을 처리할 때도 승강기 원인 목록만 보이는 버그가 있었습니다.)
  const activeCauseGroups = isEscalatorType(selectedFault?.equip_type)
    ? ESCALATOR_CAUSE_GROUPS
    : ELEVATOR_CAUSE_GROUPS;

  // ── 고장처리 내역 PDF 모달 — 기간·정렬·검색(표시명 기준)·건수 ──
  const pdfFromDate = pdfDateFrom ? new Date(`${pdfDateFrom}T00:00:00`) : null;
  const pdfToDate = pdfDateTo ? new Date(`${pdfDateTo}T23:59:59.999`) : null;
  const pdfInRange = (v: string | null) => {
    const d = toDateObj(v);
    if (pdfFromDate && d < pdfFromDate) return false;
    if (pdfToDate && d > pdfToDate) return false;
    return true;
  };
  const pdfCompleted = faults.filter(f => f.status === '완료' && pdfInRange(f.created_at));
  const pdfTotalCompleted = pdfCompleted.length;
  const pdfCountBySite: Record<string, number> = {};
  pdfCompleted.forEach(f => { pdfCountBySite[f.site_id] = (pdfCountBySite[f.site_id] || 0) + 1; });
  const pdfSiteRows = sites
    .map(s => ({ s, name: displaySiteName(s), kind: siteNameKind(s), count: pdfCountBySite[s.id] || 0 }))
    .filter(r => r.count > 0)
    .filter(r => {
      const q = pdfSiteSearch.trim().toLowerCase();
      if (!q) return true;
      return r.name.toLowerCase().includes(q)
        || String(r.s.site_name || '').toLowerCase().includes(q)
        || String(r.s.name || '').toLowerCase().includes(q);
    });
  const pdfShownSites = [...pdfSiteRows].sort((a, b) => pdfSort === 'count'
    ? (b.count - a.count || a.name.localeCompare(b.name, 'ko', { numeric: true }))
    : a.name.localeCompare(b.name, 'ko', { numeric: true }));
  const pdfPeriodLabel = (() => {
    if (pdfPreset === 'month') return `${nowD.getFullYear()}년 ${nowD.getMonth() + 1}월`;
    if (pdfPreset === 'prev') { const d = new Date(nowD.getFullYear(), nowD.getMonth() - 1, 1); return `${d.getFullYear()}년 ${d.getMonth() + 1}월`; }
    if (pdfPreset === '3m') return '최근 3개월';
    if (pdfPreset === 'all') return '전체 기간';
    if (!pdfDateFrom && !pdfDateTo) return '전체 기간';
    return `${pdfDateFrom || '시작'} ~ ${pdfDateTo || '현재'}`;
  })();
  const showPdfToast = (msg: string) => {
    setPdfToast(msg);
    if (pdfToastTimer.current) clearTimeout(pdfToastTimer.current);
    pdfToastTimer.current = setTimeout(() => setPdfToast(''), 2200);
  };
  // 인쇄 창은 클릭 이벤트 안에서 바로 열어야 팝업 차단에 걸리지 않는다 → exportListPDF 동기 호출 유지
  const runListExport = (siteId?: string) => {
    if (pdfBusy) return;
    const cnt = siteId ? (pdfCountBySite[siteId] || 0) : pdfTotalCompleted;
    if (cnt === 0) return;
    setPdfBusy(siteId || 'all');
    exportListPDF(siteId);
    if (pdfToastTimer.current) clearTimeout(pdfToastTimer.current);
    pdfToastTimer.current = setTimeout(() => {
      setPdfBusy(null);
      if (siteId) {
        const s = sites.find(x => x.id === siteId) || { id: siteId };
        showPdfToast(`현장 PDF 준비 완료 · ${displaySiteName(s)}`);
      } else {
        showPdfToast(`전체 현장 PDF 준비 완료 · ${cnt}건`);
      }
    }, 900);
  };

  const stats = [
    { label: '전체', count: monthFaults.length, color: C.inkDim },
    { label: '접수대기', count: monthFaults.filter(f => f.status === '접수대기').length, color: LF.warn },
    { label: '접수', count: monthFaults.filter(f => f.status === '접수').length, color: LF.warn },
    { label: '처리중', count: monthFaults.filter(f => f.status === '처리중').length, color: LF.accent },
    { label: '완료', count: monthFaults.filter(f => f.status === '완료').length, color: LF.ok },
  ];

  // ─── 모바일 뒤로가기 + Esc: 겹쳐 열린 모달을 맨 위부터 1개씩 닫기 ───
  useBackClose(pdfModal, () => setPdfModal(false));
  useBackClose(!!receiveTarget, () => setReceiveTarget(null));
  useBackClose(detailModal, () => setDetailModal(false));
  useBackClose(reportModal, () => { if (!isSubmitting) { setReportModal(false); resetForm(); } });

  useEffect(() => {
    if (!reportModal && !receiveTarget && !detailModal && !pdfModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pdfModal) { setPdfModal(false); return; }
      if (receiveTarget) { setReceiveTarget(null); return; }
      if (detailModal) { setDetailModal(false); return; }
      if (reportModal && !isSubmitting) { setReportModal(false); resetForm(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportModal, receiveTarget, detailModal, pdfModal, isSubmitting]);

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: C.inkDim, fontSize: 16 }}>로딩 중...</div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {/* 상단 헤더 (통일 PageHeader) */}
      <PageHeader
        maxWidth={920}
        eyebrow={isPersonal ? `고장기록 · ${ym.y}년 ${ym.m}월` : `고장접수 · ${ym.y}년 ${ym.m}월${teamFilter !== ALL_TEAMS ? ` · ${teamLabel(teamFilter)}` : ''}`}
        title={isPersonal ? '고장기록' : '고장 관리'}
        right={
          <>
            <HeaderButton
              variant="secondary"
              collapse
              onClick={() => { setPdfBusy(null); setPdfModal(true); }}
              icon="filetext"
              aria-label="고장 보고서 PDF 저장"
            >
              PDF 저장
            </HeaderButton>
            <HeaderButton
              variant="primary"
              onClick={() => setReportModal(true)}
              aria-label="고장 등록"
            >
              + 고장등록
            </HeaderButton>
          </>
        }
      />

      {/* ── 오늘 고장 알림 대상 — 주말·공휴일·업무시간 외에는 담당 팀 대신 그날 숙직·당직 근무자에게 간다 ── */}
      {!isPersonal && notifyPreview?.mode === 'duty' && (
        <div style={{ maxWidth: 920, margin: '0 auto', padding: '0 16px 10px' }}>
          <div
            data-duty-notice="1"
            role="status"
            style={{
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              padding: '9px 12px', borderRadius: 12,
              background: tint(LF.accent, 10), border: `1px solid ${tint(LF.accent, 32)}`,
              color: LF.text, fontSize: 12.5, fontWeight: 700, lineHeight: 1.45,
            }}
          >
            <span aria-hidden="true">🌙</span>
            <span>{notifyPreview.ruleLabel} · 오늘 고장 알림 대상</span>
            <b style={{ color: LF.text, fontWeight: 800 }}>{notifyPreview.summary}</b>
          </div>
        </div>
      )}

      {/* ── 상단 탭 2개만: 전체 고장 / 미처리콜 (v2) ── */}
      <div className="lf-fu2-tabbar" role="tablist" aria-label="고장 보기">
        <button
          type="button"
          role="tab"
          aria-selected={faultView === 'all'}
          className="lf-fu2-tab"
          onClick={() => setFaultView('all')}
        >
          <svg className="lf-fu2-ic" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></svg>
          전체 고장
          <b className="lf-fu2-tabn">{monthFaults.length}</b>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={faultView === 'unhandled'}
          className="lf-fu2-tab"
          onClick={() => setFaultView('unhandled')}
        >
          <svg className="lf-fu2-ic" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
          미처리콜
          <b className="lf-fu2-tabn is-dng">{unhandledCount}</b>
        </button>
      </div>

      <div style={{ maxWidth: 920, margin: '0 auto' }}>
      {faultView === 'all' ? (
        <>
        {/* ── 월 선택 ── */}
        <div style={{ padding: '0 16px 10px', display: 'flex', alignItems: 'center', gap: 6 }}>
          <button onClick={() => moveMonth(-1)} style={{ width: 34, height: 34, borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.muted, fontWeight: 800, cursor: 'pointer' }}>‹</button>
          <div style={{ fontSize: 16, fontWeight: 800, color: LF.text, minWidth: 108, textAlign: 'center' }}>{ym.y}년 {ym.m}월</div>
          <button onClick={() => moveMonth(1)} disabled={isThisMonth} style={{ width: 34, height: 34, borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.muted, fontWeight: 800, cursor: isThisMonth ? 'default' : 'pointer', opacity: isThisMonth ? 0.35 : 1 }}>›</button>
          {!isThisMonth && (
            <button onClick={() => { const d = new Date(); setYm({ y: d.getFullYear(), m: d.getMonth() + 1 }); }} style={{ background: 'none', border: 'none', color: LF.accent, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>이번 달</button>
          )}
          <button onClick={() => setShowAnalysis(v => !v)} style={{ marginLeft: 'auto', padding: '7px 12px', borderRadius: 10, border: `1px solid ${LF.border}`, background: showAnalysis ? C.ink : LF.surface, color: showAnalysis ? '#fff' : LF.textSoft, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
            월별 분석 {showAnalysis ? '▴' : '▾'}
          </button>
        </div>

        {/* ── 월 요약 ── */}
        <UiCard padding="14px 16px" style={{ margin: '0 16px 10px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 6 }}>
            {[
              ['접수', `${monthOnly.length}`, '건', prevCount || monthOnly.length ? (diff === 0 ? '전월과 동일' : `전월 대비 ${diff > 0 ? '+' : ''}${diff}`) : '', diff > 0 ? LF.danger : LF.faint],
              ['처리 완료', `${mDone.length}`, '건', `미처리 ${monthOnly.length - mDone.length}건`, LF.faint],
              ['처리율', `${mRate}`, '%', '', LF.faint],
              ['평균 처리', fmtDur(avgMin), '', '접수→완료', LF.faint],
            ].map(([k, v, u, foot, fc]) => (
              <div key={k as string} style={{ minWidth: 0 }}>
                <div style={{ fontSize: 11, color: LF.muted, fontWeight: 700, whiteSpace: 'nowrap' }}>{k}</div>
                <div style={{ fontSize: 19, fontWeight: 800, color: LF.text, fontFamily: C.mono, whiteSpace: 'nowrap', marginTop: 2 }}>
                  {v}<span style={{ fontSize: 11.5, color: LF.faint, fontWeight: 600, marginLeft: 1 }}>{u}</span>
                </div>
                {foot && <div style={{ fontSize: 10.5, color: fc as string, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{foot}</div>}
              </div>
            ))}
          </div>
          <div style={{ height: 6, borderRadius: 3, background: LF.bg, overflow: 'hidden', marginTop: 12 }}>
            <div style={{ width: `${mRate}%`, height: '100%', background: LF.ok, borderRadius: 3 }} />
          </div>
          {carryCount > 0 && (
            <div style={{ marginTop: 10, fontSize: 12, color: LF.danger, fontWeight: 700 }}>
              지난 달에서 넘어온 미처리 {carryCount}건이 목록에 함께 표시돼요
            </div>
          )}
        </UiCard>

        {/* ── 월별 분석 (펼침) ── */}
        {showAnalysis && (
          <div style={{ margin: '0 16px 12px', display: 'grid', gap: 10 }}>
            <div style={{ background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 14, padding: '14px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
                <b style={{ fontSize: 13.5, color: LF.text }}>최근 6개월</b>
                <span style={{ marginLeft: 'auto', fontSize: 11, color: LF.faint, display: 'flex', gap: 10 }}>
                  <span><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: LF.border, marginRight: 4 }} />접수</span>
                  <span><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: LF.ok, marginRight: 4 }} />완료</span>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 120 }}>
                {trend.map(t => {
                  const sel = t.y === ym.y && t.m === ym.m;
                  return (
                    <button key={`${t.y}-${t.m}`} onClick={() => setYm({ y: t.y, m: t.m })} style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: 4, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                      <span style={{ fontSize: 10.5, fontWeight: 800, color: sel ? LF.text : LF.faint, fontFamily: C.mono }}>{t.total}</span>
                      <div style={{ width: '100%', maxWidth: 30, height: Math.max(3, (t.total / trendMax) * 80), background: sel ? tint(LF.accent, 20) : LF.border, borderRadius: '5px 5px 2px 2px', position: 'relative', overflow: 'hidden' }}>
                        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: t.total ? `${(t.done / t.total) * 100}%` : 0, background: LF.ok }} />
                      </div>
                      <span style={{ fontSize: 11, fontWeight: sel ? 800 : 600, color: sel ? LF.accent : LF.muted }}>{t.m}월</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {[['고장 많은 호기', topUnits], ['고장 원인', topCauses]].map(([title, rows]) => (
                <div key={title as string} style={{ background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 14, padding: '12px 14px', minWidth: 0 }}>
                  <b style={{ fontSize: 13, color: LF.text }}>{title as string}</b>
                  {(rows as [string, number][]).length === 0 && <div style={{ fontSize: 12, color: LF.faint, padding: '10px 0' }}>데이터 없음</div>}
                  {(rows as [string, number][]).map(([k, n], i) => (
                    <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 12 }}>
                      <span style={{ width: 16, color: i === 0 ? LF.danger : LF.faint, fontWeight: 800 }}>{i + 1}</span>
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: LF.textSoft, fontWeight: 600 }}>{k}</span>
                      <b style={{ color: LF.text, fontFamily: C.mono }}>{n}</b>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 통계 필터 칩 */}
        <div style={{ padding: '0 16px 12px' }}>
          <FilterChips
            ariaLabel="고장 상태 필터"
            value={statusFilter}
            onChange={(key) => setStatusFilter(key)}
            options={stats.map((s) => ({
              key: s.label,
              label: s.label === '접수' ? '접수중' : s.label,
              count: s.count,
              dot: s.color,
            }))}
          />
        </div>

        {/* 검색/필터 */}
        <div style={{ padding: '0 16px 14px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="현장명 · 호기 · 담당자 · 내용 검색"
            style={{ flex: '1 1 220px' }}
          />
          {!isPersonal && (
          <select
            className="lf-select"
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            aria-label="팀 선택"
            style={{ ...lfSelectStyle, minWidth: 104, height: 48, borderRadius: 14 }}
          >
            {teams.map((t) => (
              <option key={t} value={t}>{t === ALL_TEAMS ? '전체 팀' : teamLabel(t)}</option>
            ))}
          </select>
          )}
        </div>

        {/* 목록 */}
        <div style={{ padding: '0 16px' }}>
          {filteredFaults.length === 0 && (
            <p style={{ textAlign: 'center', color: C.inkFaint, padding: '60px 0', fontSize: 13 }}>
              {ym.y}년 {ym.m}월 고장신고 내역이 없습니다
            </p>
          )}

          {filteredFaults.map((f) => {
            const color = STATUS_COLOR[f.status] || LF.faint;
            const hoursAgo = f.created_at ? (Date.now() - new Date(f.created_at).getTime()) / 3600000 : 0;
            const urgent = f.status === '접수대기' && hoursAgo >= 2;
            const chipColor = urgent ? LF.danger : color;
            const unhandled = isUnhandledFault(f, nowMs);
            return (
              <UiCard key={f.id} data-fault-id={f.id} data-unhandled-card={unhandled ? '1' : '0'} accent={chipColor} padding="12px 14px" style={{ marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <div
                    style={{
                      width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                      background: tint(chipColor, 7), color: chipColor,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      border: `1px solid ${tint(chipColor, 12)}`,
                    }}
                  >
                    {Icon.wrench(18)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 7px', borderRadius: 6, background: tint(chipColor, 8), color: chipColor, fontSize: 11, fontWeight: 800 }}>
                        {urgent ? '긴급' : STATUS_LABEL[f.status] || f.status}
                      </span>
                      {unhandled && (
                        <span data-unhandled="1" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 6, background: 'var(--lf-danger-soft)', color: 'var(--lf-danger-text)', border: '1px solid var(--lf-danger-line)', fontSize: 11, fontWeight: 800 }}>
                          <span aria-hidden style={{ width: 6, height: 6, borderRadius: '50%', background: 'currentColor' }} />미처리콜
                        </span>
                      )}
                      {isCarry(f) && <span style={{ padding: '2px 7px', borderRadius: 6, background: tint(LF.danger, 7), color: LF.danger, fontSize: 11, fontWeight: 800 }}>이월</span>}
                      {f.team && <span style={{ fontSize: 11.5, color: LF.faint, fontWeight: 600 }}>{teamLabel(f.team)}</span>}
                      {f.equip_type && <span style={{ fontSize: 11.5, color: LF.faint }}>· {f.equip_type}</span>}
                    </div>
                    <div style={{ fontSize: 14.5, fontWeight: 700, color: LF.text, marginBottom: 2 }}>
                      {f.site_name} · {f.hogi_no}
                      {f.elevator_no && <span style={{ color: LF.faint, fontWeight: 500, fontSize: 12 }}> ({f.elevator_no})</span>}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 500, color: LF.muted, marginBottom: 6 }}>{f.content}</div>
                    <div style={{ fontSize: 11, color: LF.faint, fontFamily: C.mono }}>{toDateStr(f.created_at)}</div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', borderTop: `1px solid ${LF.border}`, marginTop: 12, paddingTop: 10 }}>
                  <div style={{ fontSize: 11.5, color: LF.muted }}>
                    담당: <span style={{ fontWeight: 700, color: LF.textSoft }}>{f.assigned_name || '미배정'}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {f.status === '접수대기' && (
                      <UiButton size="sm" variant="primary" onClick={() => handleReceive(f)}>접수하기</UiButton>
                    )}
                    {f.status === '접수' && (
                      <UiButton size="sm" variant="primary" onClick={() => handleSetInProgress(f)}>현장 도착</UiButton>
                    )}
                    {f.status === '처리중' && (
                      <UiButton size="sm" variant="secondary" onClick={() => openDetail(f)}>처리 결과 입력</UiButton>
                    )}
                    {f.status === '완료' && (
                      <>
                        <UiButton size="sm" variant="secondary" onClick={() => openDetail(f)}>상세보기</UiButton>
                        <UiButton size="sm" variant="tonal" onClick={() => exportSinglePDF(f)}>보고서</UiButton>
                      </>
                    )}
                    <UiButton size="sm" variant="danger" onClick={() => deleteFault(f)}>삭제</UiButton>
                  </div>
                </div>
              </UiCard>
            );
          })}
        </div>
        </>
      ) : (
        /* ── 미처리콜 탭 (v2 초간단) — 타일 0 · 분류 칩 0 · 안내 한 줄 + 카드만 ── */
        <div className="lf-fu2-ulist" role="tabpanel" aria-label="미처리콜">
          <p className="lf-fu2-guide">
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></svg>
            접수 후 2시간 넘도록 완료 안 된 건 · 오래된 순
          </p>
          {unhandledFaults.length === 0 ? (
            <div className="lf-fu2-empty">
              <span className="lf-fu2-em-ic" aria-hidden="true">
                <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
              </span>
              <b>미처리콜이 없어요</b>
              <span>접수 후 2시간 넘도록 완료 안 된 건이 없습니다.</span>
            </div>
          ) : (
            unhandledFaults.map((f) => (
              <article key={f.id} className={`lf-fu2-card ${UNHANDLED_STATUS_CLS[f.status] || 'is-acc'}`} data-id={f.id} data-status={f.status}>
                <div className="lf-fu2-top">
                  <span className="lf-fu2-st">{UNHANDLED_STATUS_LABEL[f.status] || f.status}</span>
                  {f.team && <span className="lf-fu2-team">{teamLabel(f.team)}</span>}
                  <span className="lf-fu2-elapsed">{fmtUnhandledElapsed(unhandledElapsedMin(f, nowMs))}</span>
                </div>
                <h3 className="lf-fu2-title">{f.site_name} · {f.hogi_no}</h3>
                <p className="lf-fu2-content">{f.content}</p>
                <div className="lf-fu2-foot">
                  <div className="lf-fu2-assign">담당 <b>{f.assigned_name || '미배정'}</b></div>
                  {f.status === '접수대기' && (
                    <UiButton variant="primary" height={44} onClick={() => handleReceive(f)}>접수 확인</UiButton>
                  )}
                  {f.status === '접수' && (
                    <UiButton variant="primary" height={44} onClick={() => handleSetInProgress(f)}>현장 도착</UiButton>
                  )}
                  {f.status === '처리중' && (
                    <UiButton variant="primary" height={44} onClick={() => openDetail(f)}>처리내용 입력</UiButton>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      )}
      </div>

      {/* ===================== 고장 접수 모달 ===================== */}
      {reportModal && (
        <div className="lf-fault-modal-ov fixed inset-0 bg-black/50 flex items-center justify-center p-4" style={{ zIndex: 70 }}>
          <div className="bg-white rounded-2xl w-full max-w-lg max-h-[calc(90vh-90px)] overflow-y-auto lf-qk-scope">

            <div className="sticky top-0 bg-white border-b px-5 py-4 flex items-center justify-between">
              <h2 className="text-lg font-bold">고장 접수</h2>
              <button
                onClick={() => { setReportModal(false); resetForm(); }}
                className="text-gray-400 text-xl"
              >✕</button>
            </div>

            <div className="p-5 space-y-4">
              {/* ⚡ 한 줄 빠른 접수 (A안) — 0원 로컬 분석 · 외부 API 0 */}
              <section className="lf-qk" aria-label="한 줄 빠른 접수">
                <div className="lf-qk-r1">
                  <span className="lf-qk-bolt" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>
                  </span>
                  <span className="lf-qk-title">한 줄 빠른 접수</span>
                  <span className={`lf-qk-status st-${quickStatus.cls}`} role="status" aria-live="polite">{quickStatus.text}</span>
                  <button type="button" className="lf-qk-clear" onClick={clearQuick} disabled={!quickActive}>지우기</button>
                </div>
                <p className="lf-qk-guide">두서없이 치거나 카톡·문자를 붙여넣으면 아래가 자동으로 채워집니다 (0원 로컬 분석)</p>
                <div className="lf-qk-box">
                  <textarea
                    ref={quickInputRef}
                    className="lf-qk-input"
                    rows={1}
                    value={quickRaw}
                    onChange={(e) => onQuickInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) e.preventDefault(); }}
                    placeholder="예: OO아파트 101동 2호기 도어 안열림 010-0000-0000"
                    aria-label="한 줄 빠른 접수 입력"
                    spellCheck={false}
                  />
                </div>
                {quickChips.length > 0 && <div className="lf-qk-chips">{quickChips}</div>}
              </section>

              {/* ── 현장 선택 : 빠른 접수 결과(후보/선택/미매칭)에 따라 모양이 바뀐다 ── */}
              {quickActive && quickEff.kind === 'ambiguous' && !quickSiteEdit ? (
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">현장 선택 *</label>
                  <div className="lf-qk-cand-hint"><span aria-hidden="true">⚠</span>현장 후보 {quickEff.candidates.length}곳 — 하나를 선택하세요</div>
                  <div className="lf-qk-cand-list">
                    {quickEff.candidates.map((c) => {
                      const members = !isPersonal && c.site.team ? users.filter((u: any) => u.team === c.site.team) : [];
                      return (
                        <button key={c.site.id} type="button" className="lf-qk-cand" onClick={() => pickQuickSite(c.site.id)}>
                          <span className="lf-qk-cand-top">
                            <span className="lf-qk-cand-name">{c.site.name}</span>
                            <span className="lf-qk-cand-meta">{c.site.team ? teamLabel(c.site.team) : '담당 팀 없음'}{c.site.team ? ` · ${members.length}명` : ''}</span>
                            <span className="lf-qk-cand-chev" aria-hidden="true">›</span>
                          </span>
                          <span className="lf-qk-cand-sub">
                            {c.unit
                              ? `${c.unit.label} · ${c.unit.equipType}${c.unit.elevatorNo ? ` · 등록번호 ${c.unit.elevatorNo}` : ''}`
                              : (c.site.units.length ? '호기 확인 필요 — 선택 후 등록 호기에서 고르기' : '등록된 호기 없음')}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <button type="button" className="lf-qk-more-link" onClick={() => { setQuickSiteEdit(true); setSiteSearch(''); }}>목록에서 직접 선택</button>
                </div>
              ) : quickActive && (quickEff.kind === 'ok' || quickEff.kind === 'unit_missing') && !quickSiteEdit ? (
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">현장 선택 *</label>
                  <div className="lf-qk-site-sel">
                    <div className="lf-qk-site-sel-t">
                      <div className="lf-qk-sel-name">{quickEff.site.name}</div>
                      <div className="lf-qk-sel-sub">{quickEff.site.address || '주소 미등록'}</div>
                    </div>
                    <button type="button" className="lf-qk-link" onClick={() => { setQuickSiteEdit(true); setSiteSearch(''); }}>변경</button>
                  </div>
                </div>
              ) : !quickActive && form.siteId ? (
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">현장 선택 *</label>
                  <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                    <div>
                      <div className="font-semibold text-sm">{form.siteName}</div>
                      <div className="text-xs text-gray-500">
                        {sites.find((s) => s.id === form.siteId)?.address}
                      </div>
                    </div>
                    <button
                      onClick={() => setForm({ ...form, siteId: '', siteName: '', hogiNo: '', elevatorNo: '', equipType: '' })}
                      className="text-xs text-blue-600 font-semibold"
                    >
                      변경
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">현장 선택 *</label>
                  {quickActive && (
                    <div className={`lf-qk-strip ${quickEff.kind === 'site_missing' ? 'bad' : 'info'}`}>
                      {quickEff.kind === 'site_missing' ? '현장을 못 찾았어요 — 아래에서 선택하세요' : '현장을 다시 선택하세요'}
                    </div>
                  )}
                  <input
                    value={siteSearch}
                    onChange={(e) => setSiteSearch(e.target.value)}
                    placeholder="현장명 또는 주소 검색"
                    className="w-full px-3 py-2 border rounded-lg text-sm mb-2 outline-none focus:border-blue-400"
                  />
                  <div className="max-h-40 overflow-y-auto border rounded-lg divide-y">
                    {filteredSites.length === 0 && (
                      <div className="text-center text-gray-400 text-sm py-4">검색 결과가 없습니다</div>
                    )}
                    {filteredSites.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          if (quickActive) { pickQuickSite(s.id); return; }
                          setForm({ ...form, siteId: s.id, siteName: s.name || s.address || '이름 미등록 현장', hogiNo: '', elevatorNo: '', equipType: '' });
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-gray-50 text-sm"
                      >
                        <div className="font-medium">
                          {s.name
                            ? s.name
                            : <span className="text-red-500">⚠ 현장명 미등록 (운영자 페이지에서 확인 필요)</span>}
                        </div>
                        <div className="text-xs text-gray-400">{s.address || '주소 미등록'}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {form.siteId && quickActive && quickEquipSite ? (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-sm font-semibold text-gray-700">설비(승강기·에스컬레이터·무빙워크) 선택 *</label>
                    <button
                      type="button"
                      onClick={toggleManualHogi}
                      className="text-xs text-blue-600 font-semibold"
                    >
                      {manualHogi ? '목록에서 선택' : '직접 입력'}
                    </button>
                  </div>

                  {manualHogi ? (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        value={form.hogiNo}
                        onChange={(e) => setManualUnitField('hogiNo', e.target.value)}
                        placeholder="호기 (예: 101동 1호기)"
                        aria-label="호기 직접 입력"
                        className="col-span-2 px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                      />
                      <input
                        value={form.elevatorNo}
                        onChange={(e) => setManualUnitField('elevatorNo', e.target.value)}
                        placeholder="등록번호 (선택)"
                        aria-label="등록번호 (선택)"
                        className="px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                      />
                      <select
                        value={form.equipType}
                        onChange={(e) => setManualUnitField('equipType', e.target.value)}
                        aria-label="설비 종류"
                        className="px-3 py-2 border rounded-lg text-sm bg-white"
                      >
                        <option value="">설비 종류 선택</option>
                        <option value="승강기">승강기</option>
                        <option value="에스컬레이터">에스컬레이터</option>
                        <option value="무빙워크">무빙워크</option>
                      </select>
                    </div>
                  ) : quickEff.kind === 'ok' && !quickUnitEdit ? (
                    <div className="lf-qk-eq-sel">
                      <span className="lf-qk-eq-check" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5 10 17.5 19 7.5"/></svg>
                      </span>
                      <div className="lf-qk-eq-txt">
                        <div className="lf-qk-sel-name">{quickEff.unit.label}</div>
                        <div className="lf-qk-sel-sub">{quickEff.unit.equipType}{quickEff.unit.elevatorNo ? ` · 등록번호 ${quickEff.unit.elevatorNo}` : ''}</div>
                      </div>
                      {quickEquipSite.units.length > 0 && (
                        <button type="button" className="lf-qk-link" onClick={() => { setQuickUnitShowAll(false); setQuickUnitEdit(true); }}>변경</button>
                      )}
                    </div>
                  ) : (
                    <>
                      {quickEff.kind === 'unit_missing' && quickUnitMissingMsg && (
                        <div className="lf-qk-strip warn">{quickUnitMissingMsg}</div>
                      )}
                      {quickEquipSite.units.length > 0 ? (
                        quickShowRec ? (
                          <div className="lf-qk-rec-box">
                            <div className="lf-qk-rec-head">추천 후보 ({quickUnitRec.length}대)</div>
                            <div className="lf-qk-u-grid">
                              {quickUnitRec.map((u) => (
                                <button
                                  key={u.id}
                                  type="button"
                                  className="lf-qk-u-chip rec"
                                  onClick={() => pickQuickUnit(u.siteId, u.id)}
                                >
                                  <b>{u.label}</b><span>{u.equipType}</span>
                                </button>
                              ))}
                            </div>
                            {quickUnitRest.length > 0 && (
                              <>
                                <button
                                  type="button"
                                  className="lf-qk-rec-toggle"
                                  aria-expanded={quickUnitShowAll}
                                  onClick={() => setQuickUnitShowAll((v) => !v)}
                                >
                                  {quickUnitShowAll
                                    ? `전체 호기 접기 (${quickUnitRest.length}대)`
                                    : `전체 호기 보기 (${quickUnitRest.length}대)`}
                                </button>
                                {quickUnitShowAll && (
                                  <div className="lf-qk-u-grid lf-qk-u-rest">
                                    {quickUnitRest.map((u) => (
                                      <button
                                        key={u.id}
                                        type="button"
                                        className="lf-qk-u-chip"
                                        onClick={() => pickQuickUnit(u.siteId, u.id)}
                                      >
                                        <b>{u.label}</b><span>{u.equipType}</span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        ) : (
                          <div className="lf-qk-u-grid">
                            {quickEquipSite.units.map((u) => (
                              <button
                                key={u.id}
                                type="button"
                                className={`lf-qk-u-chip${quickEff.kind === 'ok' && quickEff.unit.id === u.id ? ' sel' : ''}`}
                                onClick={() => pickQuickUnit(u.siteId, u.id)}
                              >
                                <b>{u.label}</b><span>{u.equipType}</span>
                              </button>
                            ))}
                          </div>
                        )
                      ) : (
                        <div className="lf-qk-empty-note">이 현장에 등록된 호기가 없어요 — 직접 입력을 이용하세요.</div>
                      )}
                    </>
                  )}
                </div>
              ) : form.siteId ? (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-sm font-semibold text-gray-700">설비(승강기·에스컬레이터·무빙워크) 선택 *</label>
                    <button
                      onClick={() => setManualHogi(!manualHogi)}
                      className="text-xs text-blue-600 font-semibold"
                    >
                      {manualHogi ? '목록에서 선택' : '직접 입력'}
                    </button>
                  </div>

                  {!manualHogi ? (
                    <>
                      <input
                        value={elevSearch}
                        onChange={(e) => setElevSearch(e.target.value)}
                        placeholder="호기 또는 등록번호 검색"
                        className="w-full px-3 py-2 border rounded-lg text-sm mb-2 outline-none focus:border-blue-400"
                      />
                      <div className="max-h-40 overflow-y-auto border rounded-lg divide-y">
  {filteredElevators.length === 0 && (
    <div className="text-center text-gray-400 text-sm py-4">등록된 설비가 없습니다. 직접 입력을 이용하세요.</div>
  )}
  {groupedElevators.map(([dong, list]) => (
    <div key={dong}>
      {dong !== '동 미지정' && (
        <div className="px-3 py-1.5 bg-gray-50 text-xs font-bold text-indigo-500">📍 {dong}</div>
      )}
      {list.map((e) => {
        
        const hogiDisplay = e.installation_place ? e.installation_place : (e.hogi_no || '');
const composedHogi = hogiDisplay.trim();

        const isSelected = form.hogiNo === composedHogi;
        return (
          <button
            key={e.id}
            onClick={() =>
              setForm({
                ...form,
                hogiNo: composedHogi,
                elevatorNo: e.elevator_no || '',
                equipType: e.type || e.equip_type || '승강기',
              })
            }
            className={`w-full text-left px-3 py-2 hover:bg-gray-50 text-sm ${isSelected ? 'bg-blue-50' : ''}`}
          >
            <div className="font-medium">
              {e.installation_place ? `(${e.installation_place})` : (e.hogi_no || '호기')}
              <span className="text-xs text-gray-400 font-normal"> · {e.type || e.equip_type}</span>
            </div>
            {e.elevator_no && <div className="text-xs text-gray-400">등록번호 {e.elevator_no}</div>}
          </button>
        );
      })}
    </div>
  ))}
</div>

                    </>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        value={form.hogiNo}
                        onChange={(e) => setForm({ ...form, hogiNo: e.target.value })}
                        placeholder="호기 (예: 101동 1호기)"
                        className="col-span-2 px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                      />
                      <input
                        value={form.elevatorNo}
                        onChange={(e) => setForm({ ...form, elevatorNo: e.target.value })}
                        placeholder="등록번호 (선택)"
                        className="px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                      />
                      <select
                        value={form.equipType}
                        onChange={(e) => setForm({ ...form, equipType: e.target.value })}
                        className="px-3 py-2 border rounded-lg text-sm bg-white"
                      >
                        <option value="">설비 종류 선택</option>
                        <option value="승강기">승강기</option>
                        <option value="에스컬레이터">에스컬레이터</option>
                        <option value="무빙워크">무빙워크</option>
                      </select>
                    </div>
                  )}

                  {form.hogiNo && (
                    <div className="mt-2 text-xs text-green-600 font-semibold">
                      선택됨: {form.hogiNo} {form.elevatorNo && `(${form.elevatorNo})`} · {form.equipType || '종류 미지정'}
                    </div>
                  )}
                </div>
              ) : null}

              <div>
                <label className="text-sm font-semibold text-gray-700 mb-1 block">고장 내용 *</label>
                <textarea
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                  placeholder="예: 3층에서 문이 안 열림 / 이상 소음 발생 등"
                  rows={3}
                  className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400 resize-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">신고자 연락처</label>
                  <input
                    value={form.reporterPhone}
                    onChange={(e) => setForm({ ...form, reporterPhone: e.target.value })}
                    placeholder="010-0000-0000"
                    className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-gray-700 mb-1 block">추가 메모</label>
                  <input
                    value={form.extra}
                    onChange={(e) => setForm({ ...form, extra: e.target.value })}
                    placeholder="특이사항"
                    className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-400"
                  />
                </div>
              </div>

              {!isPersonal && (
              <div className="border-t pt-3">
                <label className="flex items-center gap-2 text-sm font-semibold text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pickMembers}
                    onChange={(e) => {
                      setPickMembers(e.target.checked);
                      setSelectedMemberIds([]);
                    }}
                  />
                  팀원 고르기
                </label>
                {(() => {
                  const siteTeam = sites.find(s => s.id === form.siteId)?.team || '';
                  const teamMembers = users.filter(u => siteTeam && u.team === siteTeam);
                  const dutyNow = notifyPreview && notifyPreview.mode === 'duty' ? notifyPreview : null;
                  return pickMembers ? (
                    <div className="mt-2 rounded-lg bg-blue-50 text-blue-700 text-xs font-medium px-3 py-2">
                      📩 체크한 팀원 <b>{selectedMemberIds.length}명</b>에게만 고장 문자(알림)가 발송됩니다.
                    </div>
                  ) : dutyNow ? (
                    <div className="mt-2 rounded-lg bg-indigo-50 text-indigo-800 text-xs font-medium px-3 py-2 leading-relaxed">
                      🌙 <b>{dutyNow.ruleLabel}</b> — 팀원을 선택하지 않으면 오늘 <b>{dutyNow.summary}</b>에게 고장 문자(알림)가 발송됩니다.
                      <div className="mt-1 text-indigo-700 font-normal">
                        {siteTeam ? `지금은 담당 팀(${siteTeam})이 아니라 그날 숙직·당직 근무자에게 발송돼요.` : '지금은 담당 팀이 아니라 그날 숙직·당직 근무자에게 발송돼요.'}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 rounded-lg bg-amber-50 text-amber-800 text-xs font-medium px-3 py-2 leading-relaxed">
                      📩 팀원을 선택하지 않으면 <b>현장 담당 팀{siteTeam ? `(${siteTeam})` : ''} 전원{teamMembers.length ? ` ${teamMembers.length}명` : ''}</b>에게 고장 문자(알림)가 발송됩니다.
                      {form.siteId && teamMembers.length > 0 && (
                        <div className="mt-1 text-amber-700 font-normal">{teamMembers.map(u => u.name).join(', ')}</div>
                      )}
                      {notifyPreview?.dutySkip === 'no_duty' && (
                        <div className="mt-1 text-amber-700 font-normal">오늘 등록된 숙직·당직 근무자가 없어 담당 팀으로 발송돼요.</div>
                      )}
                      {form.siteId && !siteTeam && <div className="mt-1 text-red-600">⚠ 이 현장은 담당 팀이 없어요. 팀원을 직접 선택해 주세요.</div>}
                    </div>
                  );
                })()}

                {pickMembers && (
                  <div className="max-h-40 overflow-y-auto border rounded-lg divide-y mt-2">
                    {users.length === 0 && (
                      <div className="text-center text-gray-400 text-sm py-4">등록된 팀원이 없습니다</div>
                    )}
                    {users.map((u) => {
                      const checked = selectedMemberIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          className="flex items-center justify-between px-3 py-2 text-sm cursor-pointer hover:bg-gray-50"
                        >
                          <span>
                            {u.name}
                            <span className="text-xs text-gray-400 ml-1">
                              {u.team ? `· ${teamLabel(u.team)}` : ''}
                            </span>
                          </span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedMemberIds((prev) =>
                                e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                              );
                            }}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-white border-t px-5 py-3 flex gap-2">
              <button
                type="button"
                onClick={() => { setReportModal(false); resetForm(); }}
                className="lf-qk-cancel"
              >
                취소
              </button>
              <button
                type="button"
                onClick={submitReport}
                disabled={isSubmitting || quickCtaLocked}
                aria-disabled={isSubmitting || quickCtaLocked}
                data-state={quickCtaLocked ? 'locked' : 'ready'}
                className={`lf-qk-cta${quickCtaLocked ? ' locked' : ''}`}
              >
                {quickCtaLocked && (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg>
                )}
                <span>{quickCtaLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== 접수 확인 카드 ===================== */}
      {receiveTarget && (
        <div className="lf-fault-modal-ov fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center" style={{ zIndex: 70 }} onClick={() => setReceiveTarget(null)}>
          <div className="bg-white w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-3">
              <span className="px-2 py-0.5 rounded-md text-xs font-bold" style={{ background: tint(LF.warn, 12), color: LF.warn }}>접수대기</span>
              <span className="text-xs text-gray-400">{toDateStr(receiveTarget.created_at)}</span>
            </div>
            <div className="text-lg font-extrabold text-gray-900">{receiveTarget.site_name}</div>
            <div className="text-sm font-semibold text-gray-600">
              {receiveTarget.hogi_no}{receiveTarget.equip_type ? ` · ${receiveTarget.equip_type}` : ''}{receiveTarget.team ? ` · ${receiveTarget.team}` : ''}
            </div>
            <div className="mt-3 rounded-xl bg-red-50 text-red-700 px-3 py-2.5 text-sm font-semibold whitespace-pre-wrap">{receiveTarget.content}</div>
            {(receiveTarget.reporter_phone || receiveTarget.extra) && (
              <div className="mt-2 space-y-1 text-sm text-gray-600">
                {receiveTarget.reporter_phone && (
                  <a href={`tel:${receiveTarget.reporter_phone}`} className="flex items-center gap-1.5 text-blue-600 font-semibold">📞 {receiveTarget.reporter_phone}</a>
                )}
                {receiveTarget.extra && <div className="whitespace-pre-wrap">📝 {receiveTarget.extra}</div>}
              </div>
            )}
            <div className="mt-3 text-xs text-gray-400">확인을 누르면 <b className="text-gray-600">{userInfo?.name}</b> 님이 담당자로 접수되고, 현장 도착 버튼이 활성화돼요.</div>
            <div className="flex gap-2 mt-4">
              <button onClick={() => setReceiveTarget(null)} className="flex-1 py-3 rounded-xl bg-gray-100 font-semibold text-gray-700">취소</button>
              <button onClick={() => confirmReceive(receiveTarget)} className="flex-[2] py-3 rounded-xl text-white font-bold" style={{ background: C.amber }}>확인 · 접수</button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== 상세/처리 모달 ===================== */}
      {detailModal && selectedFault && (
        <div className="lf-fault-modal-ov fixed inset-0 bg-black/50 flex items-center justify-center p-4" style={{ zIndex: 70 }}>
          <div className="bg-white rounded-2xl w-full max-w-lg max-h-[calc(90vh-90px)] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b px-5 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold">
                  {selectedFault.site_name} · {selectedFault.hogi_no}
                </h2>
                <span
                  className="inline-block mt-1 px-2 py-0.5 rounded-md text-xs font-bold"
                  style={{ background: tint(STATUS_COLOR[selectedFault.status], 8), color: STATUS_COLOR[selectedFault.status] }}
                >
                  {STATUS_LABEL[selectedFault.status] || selectedFault.status}
                </span>
              </div>
              <button onClick={() => setDetailModal(false)} className="text-gray-400 text-xl">✕</button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="bg-gray-50 rounded-lg p-2">
                  <div className="text-xs text-gray-400">고장 발생</div>
                  <div className="font-medium">{toDateStr(selectedFault.created_at)}</div>
                </div>
                <div className="bg-gray-50 rounded-lg p-2">
                  <div className="text-xs text-gray-400">접수</div>
                  <div className="font-medium">{toDateStr(selectedFault.received_at)}</div>
                </div>
              </div>

              {(selectedFault.reporter_phone || selectedFault.extra) && (
                <div className="grid grid-cols-1 gap-2 text-sm">
                  {selectedFault.reporter_phone && (
                    <div className="bg-gray-50 rounded-lg p-2">
                      <div className="text-xs text-gray-400">신고자 연락처</div>
                      <div className="font-medium">{selectedFault.reporter_phone}</div>
                    </div>
                  )}
                  {selectedFault.extra && (
                    <div className="bg-gray-50 rounded-lg p-2">
                      <div className="text-xs text-gray-400">추가 메모</div>
                      <div className="font-medium whitespace-pre-wrap">{selectedFault.extra}</div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="text-sm font-semibold text-gray-700 mb-1 block">고장 내용</label>
                <div className="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">{selectedFault.content}</div>
              </div>

              {selectedFault.status === '완료' ? (
                <>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div className="bg-gray-50 rounded-lg p-2">
                      <div className="text-xs text-gray-400">현장 도착</div>
                      <div className="font-medium">{toDateStr(selectedFault.arrived_at)}</div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2">
                      <div className="text-xs text-gray-400">처리 완료</div>
                      <div className="font-medium">{toDateStr(selectedFault.completed_at)}</div>
                    </div>
                  </div>
                  {selectedFault.maker && (
                    <div>
                      <label className="text-sm font-semibold text-gray-700 mb-1 block">제조회사 · 모델</label>
                      <p className="text-sm text-gray-800">{selectedFault.maker} {selectedFault.model || ''}</p>
                    </div>
                  )}
                  {selectedFault.error_codes && selectedFault.error_codes.length > 0 && (
                    <div>
                      <label className="text-sm font-semibold text-gray-700 mb-1 block">에러코드</label>
                      <ErrorCodeList codes={selectedFault.error_codes} onChange={() => {}} disabled />
                    </div>
                  )}
                  <div>
                    <label className="text-sm font-semibold text-gray-700 mb-1 block">고장 원인</label>
                    <div className="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">
                      {selectedFault.fault_cause || <span className="text-gray-400">미입력</span>}
                    </div>
                  </div>
                  <div>
                    <label className="text-sm font-semibold text-gray-700 mb-1 block">처리 내용</label>
                    <div className="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">
                      {selectedFault.fault_action || <span className="text-gray-400">미입력</span>}
                    </div>
                  </div>
                  {selectedFault.fault_note && (
                    <div>
                      <label className="text-sm font-semibold text-gray-700 mb-1 block">비고</label>
                      <div className="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">{selectedFault.fault_note}</div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {selectedFault.status === '접수' && (
                    <button
                      onClick={() => handleSetInProgress(selectedFault)}
                      className="w-full py-3 bg-blue-500 text-white rounded-xl text-base font-bold"
                    >
                      📍 현장 도착
                    </button>
                  )}
                  {selectedFault.status === '접수' && (
                    <p className="text-xs text-gray-400 text-center -mt-2">현장에 도착하면 눌러주세요. 도착 시간이 자동 기록돼요.</p>
                  )}

                  {selectedFault.status === '처리중' && (<>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs font-semibold text-gray-500 mb-1 block">현장 도착 시간</label>
                      <input
                        type="datetime-local"
                        value={arrivedAtInput}
                        onChange={(e) => setArrivedAtInput(e.target.value)}
                        className="w-full px-2 py-2 border rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-gray-500 mb-1 block">처리 완료 시간</label>
                      <input
                        type="datetime-local"
                        value={completedAtInput}
                        onChange={(e) => setCompletedAtInput(e.target.value)}
                        className="w-full px-2 py-2 border rounded-lg text-sm"
                      />
                    </div>
                  </div>

                  <MakerModelPicker
                    maker={makerModel.maker}
                    model={makerModel.model}
                    onChange={(v) => { setMakerModel(v); setMakerAuto(false); }}
                    companyId={userInfo?.company_id}
                    autoFilled={makerAuto}
                  />

                  <div>
                    <label className="text-sm font-semibold text-gray-700 mb-1 block">에러코드</label>
                    <ErrorCodeList
                      codes={errorCodesInput}
                      onChange={setErrorCodesInput}
                      reportedCodes={selectedFault.error_codes || []}
                    />
                  </div>

                  <FaultInsight
                    companyId={userInfo?.company_id}
                    maker={makerModel.maker}
                    model={makerModel.model}
                    codes={errorCodesInput}
                    currentId={selectedFault.id}
                    siteId={selectedFault.site_id}
                    hogiNo={selectedFault.hogi_no}
                  />

                  <FaultResultForm
                    escalator={isEscalatorType(selectedFault.equip_type)}
                    value={resultForm}
                    onChange={setResultForm}
                  />
                  </>)}
                </>
              )}
            </div>

            <div className="sticky bottom-0 bg-white border-t px-5 py-3 flex gap-2">
              {selectedFault.status === '완료' ? (
                <>
                  <button
                    onClick={() => deleteFault(selectedFault, true)}
                    className="px-4 py-2.5 bg-red-50 text-red-500 rounded-lg font-semibold text-sm"
                  >
                    삭제
                  </button>
                  <button
                    onClick={() => exportSinglePDF(selectedFault)}
                    className="flex-1 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-lg font-bold"
                  >
                    🧾 고장처리 보고서 PDF
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => setDetailModal(false)}
                    className="flex-1 py-2.5 bg-gray-100 rounded-lg font-semibold text-gray-700"
                  >
                    닫기
                  </button>
                  {selectedFault.status === '처리중' && (
                  <button
                    onClick={submitComplete}
                    className="flex-1 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-lg font-bold"
                  >
                    처리 결과 등록
                  </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================== PDF 내보내기 모달 ===================== */}
      {pdfModal && (
        <div
          className="lf-pdfm lf-pdfm-ov"
          onClick={(e) => { if (e.target === e.currentTarget) setPdfModal(false); }}
        >
          <section className="lf-pdfm-sheet" role="dialog" aria-modal="true" aria-labelledby="lf-fault-pdf-title">
            <div className="lf-pdfm-head">
              <div className="lf-pdfm-ic" aria-hidden="true"><PdfmIcon name="fileText" size={20} /></div>
              <div className="lf-pdfm-tt">
                <div className="lf-pdfm-title" id="lf-fault-pdf-title">고장처리 내역 PDF</div>
                <div className="lf-pdfm-sub">완료 {pdfTotalCompleted}건 기준 · {pdfPeriodLabel}</div>
              </div>
              <button type="button" className="lf-pdfm-x" aria-label="닫기" onClick={() => setPdfModal(false)}>
                <PdfmIcon name="close" size={20} />
              </button>
            </div>

            <div className="lf-pdfm-body">
              <div>
                <div className="lf-pdfm-dates">
                  <div>
                    <label className="lf-pdfm-lab" htmlFor="lf-fault-pdf-from">시작일</label>
                    <div className="lf-pdfm-datewrap">
                      <input
                        id="lf-fault-pdf-from"
                        type="date"
                        aria-label="시작일"
                        value={pdfDateFrom}
                        onChange={(e) => { setPdfDateFrom(e.target.value); setPdfPreset('custom'); }}
                        className="lf-pdfm-date"
                      />
                      <span className="lf-pdfm-cal" aria-hidden="true"><PdfmIcon name="calendar" size={17} /></span>
                    </div>
                  </div>
                  <div>
                    <label className="lf-pdfm-lab" htmlFor="lf-fault-pdf-to">종료일</label>
                    <div className="lf-pdfm-datewrap">
                      <input
                        id="lf-fault-pdf-to"
                        type="date"
                        aria-label="종료일"
                        value={pdfDateTo}
                        onChange={(e) => { setPdfDateTo(e.target.value); setPdfPreset('custom'); }}
                        className="lf-pdfm-date"
                      />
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
                      onClick={() => { const r = pdfRangeOf(p.key); setPdfDateFrom(r.from); setPdfDateTo(r.to); setPdfPreset(p.key); }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                id="lf-fault-pdf-cta"
                className="lf-pdfm-cta"
                onClick={() => runListExport()}
                disabled={pdfTotalCompleted === 0 || !!pdfBusy}
                aria-busy={pdfBusy === 'all' ? 'true' : undefined}
              >
                <span className="lf-pdfm-cta-ic" aria-hidden="true">
                  {pdfBusy === 'all' ? <span className="lf-pdfm-spin" /> : <PdfmIcon name="fileDown" size={21} />}
                </span>
                <span className="lf-pdfm-cta-tx">
                  <span className="lf-pdfm-cta-t">{pdfBusy === 'all' ? 'PDF 만드는 중…' : '전체 현장 내보내기'}</span>
                  <span className="lf-pdfm-cta-s">
                    {pdfBusy === 'all'
                      ? '잠시만 기다려 주세요'
                      : pdfTotalCompleted === 0
                        ? '선택한 기간에 완료된 고장이 없어요'
                        : `완료 ${pdfTotalCompleted}건 · ${pdfPeriodLabel}`}
                  </span>
                </span>
                {pdfTotalCompleted > 0 && <span className="lf-pdfm-cta-badge">{pdfTotalCompleted}건</span>}
                <span className="lf-pdfm-cta-chev" aria-hidden="true"><PdfmIcon name="chevron" size={19} /></span>
              </button>

              <div className="lf-pdfm-sec">
                <div className="lf-pdfm-sec-t"><span className="dot" aria-hidden="true" />현장별 내보내기</div>
                <div className="lf-pdfm-sec-r">
                  <button
                    type="button"
                    className="lf-pdfm-mini"
                    id="lf-fault-pdf-sort"
                    aria-label="정렬 변경"
                    onClick={() => setPdfSort(prev => prev === 'name' ? 'count' : 'name')}
                  >
                    <PdfmIcon name="sort" size={14} /> {pdfSort === 'count' ? '완료 많은 순' : '이름순'}
                  </button>
                  <span className="lf-pdfm-count" id="lf-fault-pdf-count">{pdfSiteRows.length}곳 · {pdfTotalCompleted}건</span>
                </div>
              </div>

              <div className="lf-pdfm-search">
                <span className="s-ic" aria-hidden="true"><PdfmIcon name="search" size={18} /></span>
                <input
                  type="search"
                  inputMode="search"
                  autoComplete="off"
                  placeholder="현장명 검색"
                  aria-label="현장명 검색"
                  value={pdfSiteSearch}
                  onChange={(e) => setPdfSiteSearch(e.target.value)}
                />
                {pdfSiteSearch !== '' && (
                  <button type="button" className="s-x" aria-label="검색어 지우기" onClick={() => setPdfSiteSearch('')}>
                    <PdfmIcon name="close" size={17} />
                  </button>
                )}
              </div>

              <div className="lf-pdfm-list" id="lf-fault-pdf-list">
                {pdfShownSites.length === 0 ? (
                  <div className="lf-pdfm-empty">
                    <PdfmIcon name="searchEmpty" size={26} />
                    <b>{pdfSiteSearch.trim() ? `‘${pdfSiteSearch.trim()}’ 검색 결과가 없어요` : '이 기간에 완료된 고장이 없어요'}</b>
                    <span>{pdfSiteSearch.trim() ? '다른 현장명으로 검색하거나 검색어를 지워 보세요.' : '기간을 넓혀서 다시 확인해 주세요.'}</span>
                    {pdfSiteSearch.trim() !== '' && (
                      <button type="button" onClick={() => setPdfSiteSearch('')}>검색어 지우기</button>
                    )}
                  </div>
                ) : pdfShownSites.map(({ s, name, kind, count }) => (
                  <button
                    key={s.id}
                    type="button"
                    data-row={s.id}
                    data-kind={kind}
                    className={`lf-pdfm-row${kind === 'mapped' ? ' mapped' : kind === 'defense' ? ' defense' : ''}`}
                    aria-busy={pdfBusy === s.id ? 'true' : undefined}
                    onClick={() => runListExport(s.id)}
                  >
                    <span className="lf-pdfm-row-main">
                      <span className="lf-pdfm-row-name">{name}</span>
                      {kind === 'mapped' && <span className="lf-pdfm-row-sub">이름 자동 보정 · sites.name</span>}
                      {kind === 'defense' && <span className="lf-pdfm-row-sub">현장명을 등록하면 여기에 표시돼요</span>}
                    </span>
                    <span className="lf-pdfm-row-right">
                      <span className="lf-pdfm-badge">완료 {count}건</span>
                      <span className="lf-pdfm-row-ic" aria-hidden="true">
                        {pdfBusy === s.id ? <span className="lf-pdfm-spin sm" /> : <PdfmIcon name="fileDown" size={18} />}
                      </span>
                    </span>
                  </button>
                ))}
              </div>

              <p className="lf-pdfm-note">
                <PdfmIcon name="info" size={15} />
                <span>기간은 접수일(created_at) 기준 · 현장명이 비어 있으면 <b>sites.name</b>에서 찾고, 둘 다 없으면 <b>(현장명 없음 · ID …)</b>로 표시합니다.</span>
              </p>
            </div>
          </section>
        </div>
      )}
      {pdfToast && <div className="lf-pdfm-toast show" role="status">{pdfToast}</div>}

      <TabBar active="fault" />
    </div>
  );
}

