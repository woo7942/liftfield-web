'use client';

import { Suspense, useEffect, useState, useMemo, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { C } from '@/lib/theme';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import HeaderButton from '@/components/ui/HeaderButton';
import { fetchUserProfile } from '@/lib/account';
import FilterChips from '@/components/ui/FilterChips';
import SearchBar from '@/components/ui/SearchBar';
import PdfmIcon from '@/components/ui/PdfmIcon';
import { displaySiteName, rawSiteName, shortSiteId } from '@/lib/site-name';
import { LF, lfSelectStyle } from '@/lib/ui-tokens';
import QuoteDocV2 from './quote-doc-v2';
import { HometaxToolbar, HometaxExportDialog } from './HometaxExportPanel';
import { isMissingColumnError } from '@/lib/hometax-excel';
import { buildQuoteFileName } from '@/lib/quote-filename';
import { useBackClose } from '@/lib/useBackClose';
import { notifyStatusChange } from '@/lib/statusPush';
import { validateCompanyAssetBlob, buildCompanyAssetPath, COMPANY_ASSET_BUCKET } from '@/lib/companyAssets';
import { useToast, useConfirm } from '@/components/ui/UiFeedbackProvider';


interface MaterialItem {
  name: string;
  unit: string;
  qty: number;
  unit_price: number;
  note: string;
}

type LaborType = '공' | '식';

// 합계금액 천원 미만 절사 (100원·10원·1원 자리 버림 — 라벨 '합 계 (천단위 절사)'와 일치)
const truncateThousand = (n: number) => Math.floor(n / 1000) * 1000;

// 홈택스 엑셀 발급 대상 = 승인 완료 & 계산서 미발행
const isUnissuedEligible = (q: any) => q?.status === '승인' && !q?.invoice_issued;
// 목록 상태 표시 3단: 계산서 미발행 / 엑셀 내려받음·발행대기 / 계산서 발행
const subStateText = (q: any): string | null => {
  if (q?.status !== '승인') return null;
  if (q?.invoice_issued) return '계산서 발행';
  if (q?.invoice_exported_at) return '엑셀 내려받음·발행대기';
  return '계산서 미발행';
};
const HX_CHECK = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12.5 4.5 4.5L19 7" />
  </svg>
);

// ── E안 SVG 컴포넌트 ──
function ElevatorLogo({ size = 40, color = '#1B1B1B', accent = '#8A6E4B' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none">
      <rect x="6" y="4" width="36" height="40" rx="1" stroke={color} strokeWidth="1.8"/>
      <line x1="24" y1="8" x2="24" y2="40" stroke={color} strokeWidth="1.2"/>
      <path d="M14 16 L18 12 L22 16" stroke={accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M26 32 L30 36 L34 32" stroke={accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
      <line x1="10" y1="24" x2="14" y2="24" stroke={color} strokeWidth="1.2"/>
      <line x1="34" y1="24" x2="38" y2="24" stroke={color} strokeWidth="1.2"/>
    </svg>
  );
}

export default function QuotePage() {
  // useSearchParams 는 Suspense 경계 안에서 읽는다 (/quote?status=승인대기 딥링크)
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#8A6E4B', fontFamily: 'serif' }}>불러오는 중...</div>}>
      <QuotePageInner />
    </Suspense>
  );
}

function QuotePageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [userInfo, setUserInfo] = useState<any>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isPersonal, setIsPersonal] = useState(false);
  const [company, setCompany] = useState<any>(null);

  const [tab, setTab] = useState<'list' | 'company'>('list');

  const [quotes, setQuotes] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [filterTeam, setFilterTeam] = useState('all');
  const [filterMonth, setFilterMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  const [showCreate, setShowCreate] = useState(false);
  const [qStatus, setQStatus] = useState('전체');
  const [qSearch, setQSearch] = useState('');
  const [editingQuoteId, setEditingQuoteId] = useState<string | null>(null);
  const [createTeam, setCreateTeam] = useState('');
  const [siteSearch, setSiteSearch] = useState('');
  const [siteResults, setSiteResults] = useState<any[]>([]);
  const [selectedSite, setSelectedSite] = useState<any>(null);
  const [title, setTitle] = useState('');
  const [materials, setMaterials] = useState<MaterialItem[]>([
    { name: '', unit: '', qty: 1, unit_price: 0, note: '' },
  ]);

  const [laborType, setLaborType] = useState<LaborType>('공');
  const [laborQty, setLaborQty] = useState<number>(1);
  const [laborUnitPrice, setLaborUnitPrice] = useState<number>(0);

  const [includeIndirectLabor, setIncludeIndirectLabor] = useState(true);
  const [includeOverhead, setIncludeOverhead] = useState(true);
  const [includeProfit, setIncludeProfit] = useState(true);

  // ── 공급가액 / 합계금액 직접입력 ──
  const [supplyManual, setSupplyManual] = useState(false);
  const [supplyManualValue, setSupplyManualValue] = useState<number>(0);
  const [totalManual, setTotalManual] = useState(false);
  const [totalManualValue, setTotalManualValue] = useState<number>(0);

  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  const [selectedQuote, setSelectedQuote] = useState<any>(null);
  // 홈택스 엑셀 일괄발급: 미발행만 필터 · 체크 선택 · 다이얼로그 대상
  // 기본 OFF — 승인대기 견적이 홈택스용 '미발행만' 필터에 가려지지 않게 (관리자 기본 목록 = 전체 상태)
  const [hxUnissuedOnly, setHxUnissuedOnly] = useState(false);
  const [hxSelectedIds, setHxSelectedIds] = useState<Set<string>>(new Set());
  const [hxDialogIds, setHxDialogIds] = useState<string[] | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [showRejectInput, setShowRejectInput] = useState(false);

  // 딥링크: /quote?status=승인대기 (미처리 업무 위젯 · 알림에서 이동)
  //   관리자 /quote 는 기본 '미발행만'(승인 & 미발행) 필터가 켜져 있어 승인대기 견적이 숨겨진다.
  //   status 쿼리가 있으면 '미발행만'을 풀고 해당 상태 필터를 선택 + 월 필터도 해제해 바로 보이게 한다.
  const statusParam = searchParams?.get('status') || '';
  useEffect(() => {
    if (!statusParam) return;
    if (!['전체', '승인대기', '승인', '반려', '미결제'].includes(statusParam)) return;
    setQStatus(statusParam);
    setHxUnissuedOnly(false);
    setFilterMonth('');
  }, [statusParam]);

  const [companyForm, setCompanyForm] = useState<any>({});
  const [companySaving, setCompanySaving] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [stampUploading, setStampUploading] = useState(false);

  const [pdfLoading, setPdfLoading] = useState(false);
  const printDocRef = useRef<HTMLDivElement>(null);

  // 상세 모달: 화면 전용 축소 배율 — 인쇄되는 #quote-document는 래퍼 안쪽에서 원형 그대로 유지
  const docViewportRef = useRef<HTMLDivElement>(null);
  const [docScale, setDocScale] = useState(1);
  const [docHeight, setDocHeight] = useState(1123);

  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) { router.push('/login'); return; }
      const { data, accountType } = await fetchUserProfile(session.user.id, 'name, role, company_id, team, super_admin');
      if (!data?.company_id) { router.push('/'); return; }
      const admin = data.role === 'admin' || data.super_admin === true;
      const personal = accountType === 'personal';
      setUserInfo({ ...data, uid: session.user.id, accountType });
      setIsAdmin(admin);
      setIsPersonal(personal);

      // 개인은 companies 행이 아직 없을 수 있어 maybeSingle 로 읽는다 (저장 시 upsert)
      const { data: companyData } = await supabase.from('companies')
        .select('*').eq('id', data.company_id).maybeSingle();
      setCompany(companyData || null);
      setCompanyForm(companyData || {});

      if (admin && !personal) {
        const { data: teamData } = await supabase.from('teams')
          .select('id, name').eq('company_id', data.company_id);
        setTeams(teamData || []);
      }
      setLoading(false);
    };
    init();
  }, [router]);

  useEffect(() => {
    if (userInfo && !isAdmin && !isPersonal) setCreateTeam(userInfo.team);
  }, [userInfo, isAdmin, isPersonal]);

  const loadQuotes = async () => {
    if (!userInfo) return;
    let q = supabase.from('quotes').select('*').order('created_at', { ascending: false });
    if (!isAdmin) {
      q = q.eq('team_id', userInfo.team);
    } else if (filterTeam !== 'all') {
      q = q.eq('team_id', filterTeam);
    }
    const { data } = await q;
    let list = data || [];
    if (filterMonth) {
      // 관리자: 승인대기 건은 달이 바뀌어도 항상 목록에 남긴다 (승인 요청이 월 필터에 가려지지 않게)
      list = list.filter((x: any) => (x.created_at || '').slice(0, 7) === filterMonth || (isAdmin && x.status === '승인대기'));
    }
    setQuotes(list);
    // [관리자 전용] 미발행(승인 & !invoice_issued) 견적은 기본으로 모두 선택해 둔다
    setHxSelectedIds(isAdmin ? new Set((list as any[]).filter(isUnissuedEligible).map((x: any) => x.id)) : new Set());
    // 상세 모달이 열려 있으면 최신 값으로 맞춘다 (발행대기·발행 상태 즉시 반영)
    setSelectedQuote((prev: any) => (prev ? (list as any[]).find((x: any) => x.id === prev.id) || null : null));
  };

  useEffect(() => { loadQuotes(); }, [userInfo, isAdmin, filterTeam, filterMonth]);

  // 상세 모달: 모달 폭에 맞춘 화면 전용 축소 배율 (docScale = min(1, el.clientWidth / 794))
  useEffect(() => {
    if (!selectedQuote) return;
    const vp = docViewportRef.current;
    if (!vp) return;
    const measure = () => {
      const el = docViewportRef.current;
      if (!el) return;
      setDocScale(Math.min(1, el.clientWidth / 794));
      const doc = printDocRef.current;
      if (doc) setDocHeight(doc.offsetHeight || 1123);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(vp);
    if (printDocRef.current) ro.observe(printDocRef.current);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [selectedQuote]);

  // 상세 모달: Escape 키로 닫기
  useEffect(() => {
    if (!selectedQuote) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedQuote(null);
        setShowRejectInput(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedQuote]);

  // 작성/수정 모달: Escape 키로 닫기
  useEffect(() => {
    if (!showCreate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (saving) return;
        setShowCreate(false);
        resetCreateForm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCreate, saving]);

  // 모바일 뒤로가기: 상세·작성/수정 모달을 1개씩 닫기 (홈택스 시트는 HometaxExportDialog 가 직접 등록)
  useBackClose(!!selectedQuote, () => { setSelectedQuote(null); setShowRejectInput(false); });
  useBackClose(showCreate, () => { if (saving) return; setShowCreate(false); resetCreateForm(); });

  useEffect(() => {
    if (!showCreate || !siteSearch.trim() || !userInfo) { setSiteResults([]); return; }
    if (isAdmin && !isPersonal && !createTeam) { setSiteResults([]); return; }
    const t = setTimeout(async () => {
      let q = supabase.from('sites').select('id, name, site_name, address, phone, manager_name, team')
        .eq('company_id', userInfo.company_id);
      if (!isAdmin && !isPersonal) q = q.eq('team', userInfo.team);
      else if (!isPersonal && createTeam) q = q.eq('team', createTeam);
      const { data } = await q;
      const kw = siteSearch.toLowerCase();
      const filtered = (data || []).filter((s: any) =>
        displaySiteName(s).toLowerCase().includes(kw) ||
        String(s.name || '').toLowerCase().includes(kw) ||
        (s.address || '').toLowerCase().includes(kw)
      );
      setSiteResults(filtered.slice(0, 20));
    }, 300);
    return () => clearTimeout(t);
  }, [siteSearch, showCreate, userInfo, isAdmin, isPersonal, createTeam]);

  const addMaterialRow = () => setMaterials(prev => [...prev, { name: '', unit: '', qty: 1, unit_price: 0, note: '' }]);
  const removeMaterialRow = (idx: number) => setMaterials(prev => prev.filter((_, i) => i !== idx));
  const updateMaterial = (idx: number, key: keyof MaterialItem, value: any) => {
    setMaterials(prev => prev.map((m, i) => i === idx ? { ...m, [key]: value } : m));
  };

  const rates = {
    labor_indirect: company?.labor_indirect_rate ?? 0.15,
    overhead: company?.overhead_rate ?? 0.12,
    profit: company?.profit_rate ?? 0.10,
    vat: company?.vat_rate ?? 0.10,
  };

  const calc = useMemo(() => {
    const materialsSubtotal = materials.reduce((sum, m) => sum + (Number(m.qty) || 0) * (Number(m.unit_price) || 0), 0);
    const laborDirect = (Number(laborQty) || 0) * (Number(laborUnitPrice) || 0);
    const laborIndirect = includeIndirectLabor ? laborDirect * rates.labor_indirect : 0;
    const laborSubtotal = laborDirect + laborIndirect;
    const overhead = includeOverhead ? (materialsSubtotal + laborSubtotal) * rates.overhead : 0;
    // 기업이윤 = (2. 인건비 소계 + 3. 경비·일반관리비) × 이윤율 (원본 엑셀 기준)
    const profit = includeProfit ? (laborSubtotal + overhead) * rates.profit : 0;

    // 자동 계산된 공급가액
    const autoSupplyAmount = materialsSubtotal + laborSubtotal + overhead + profit;
    // 직접입력 체크 시 수동 입력값 사용, 아니면 자동 계산값 사용
    const supplyAmount = supplyManual ? (Number(supplyManualValue) || 0) : autoSupplyAmount;

    const vat = supplyAmount * rates.vat;

    // 자동 계산된 합계금액 (천단위 절사)
    const autoTotal = truncateThousand(supplyAmount + vat);
    // 직접입력 체크 시 수동 입력값 사용, 아니면 자동 계산값 사용
    const total = totalManual ? (Number(totalManualValue) || 0) : autoTotal;

    return {
      materialsSubtotal, laborDirect, laborIndirect, laborSubtotal,
      overhead, profit, supplyAmount, vat, total,
      autoSupplyAmount, autoTotal,
    };
  }, [
    materials, laborQty, laborUnitPrice, rates,
    includeIndirectLabor, includeOverhead, includeProfit,
    supplyManual, supplyManualValue, totalManual, totalManualValue,
  ]);

  const resetCreateForm = () => {
    setSiteSearch(''); setSiteResults([]); setSelectedSite(null);
    setTitle(''); setMaterials([{ name: '', unit: '', qty: 1, unit_price: 0, note: '' }]);
    setLaborType('공'); setLaborQty(1); setLaborUnitPrice(0);
    setIncludeIndirectLabor(true); setIncludeOverhead(true); setIncludeProfit(true);
    setSupplyManual(false); setSupplyManualValue(0);
    setTotalManual(false); setTotalManualValue(0);
    setRemarks('');
    setEditingQuoteId(null);
    setCreateTeam(isAdmin && !isPersonal ? '' : (userInfo?.team || ''));
  };

  const openEdit = (q: any) => {
    const items = q.items || {};
    setEditingQuoteId(q.id);
    setCreateTeam(q.team_id || (isAdmin && !isPersonal ? '' : userInfo?.team || ''));
    setSelectedSite({
      id: q.site_id,
      site_name: items.site_name || (items.client_name || '').replace(' 귀중', ''),
      name: items.site_name || (items.client_name || '').replace(' 귀중', ''),
      address: items.site_address || '',
      phone: items.site_phone || '',
      manager_name: items.site_manager || '',
    });
    setTitle(items.title ?? q.title ?? '');
    setMaterials(items.materials && items.materials.length ? items.materials : [{ name: '', unit: '', qty: 1, unit_price: 0, note: '' }]);
    setLaborType(items.labor?.type || '공');
    setLaborQty(items.labor?.qty ?? 1);
    setLaborUnitPrice(items.labor?.unit_price ?? 0);
    setIncludeIndirectLabor(items.includeIndirectLabor !== false);
    setIncludeOverhead(items.includeOverhead !== false);
    setIncludeProfit(items.includeProfit !== false);
    setSupplyManual(items.supplyManual === true);
    setSupplyManualValue(items.supplyManualValue ?? 0);
    setTotalManual(items.totalManual === true);
    setTotalManualValue(items.totalManualValue ?? 0);
    setRemarks(items.remarks || '');
    setSelectedQuote(null);
    setShowCreate(true);
  };

  // ── 인쇄: 전용 iframe에 견적서만 담아 window.print()로 정확한 벡터 인쇄
const handlePrint = async () => {
  if (!printDocRef.current) return;
  setPdfLoading(true);
  try {
    const el = printDocRef.current;

    // 1) 현재 페이지의 모든 <style>, <link rel="stylesheet"> 를 수집
    const styleNodes: string[] = [];
    document.querySelectorAll('style, link[rel="stylesheet"]').forEach((n) => {
      styleNodes.push(n.outerHTML);
    });

    // 2) 견적서 HTML만 추출
    const docHTML = el.outerHTML;

    // 3) 저장 파일명: 현장명_호기_견적서이름 (인쇄 창·브라우저 'PDF로 저장' 기본 파일명)
    const fileName = buildQuoteFileName(selectedQuote);
    const titleHtml = fileName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // 4) 인쇄 전용 iframe 생성
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    // 5) iframe 안에 견적서 문서만 (화면의 다른 스타일 · 스크립트 · Ctrl+P 방해 요소 전부 배제)
    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!iframeDoc) throw new Error('iframe document 없음');

    iframeDoc.open();
    iframeDoc.write(`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>${titleHtml}</title>
${styleNodes.join('\n')}
<style>
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
  }
  /* iframe 안에서는 인쇄용 규칙만 남기고, 화면 미리보기는 무시 */
  @page { size: A4 portrait; margin: 0; }
  body { display: flex; justify-content: center; align-items: flex-start; }
  .qv2-doc {
    margin: 0 !important;
    box-shadow: none !important;
  }
  @media print {
    body { display: block; }
    .qv2-doc {
      margin: 0 !important;
      box-shadow: none !important;
      width: 210mm !important;
      height: auto !important;
      min-height: 297mm;
      overflow: visible !important;
      padding-bottom: 5mm !important;
    }
    .qv2-table thead { display: table-header-group; }
    .qv2-table tr, .qv2-remarks, .qv2-footer { break-inside: avoid; page-break-inside: avoid; }
    * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  }
</style>
</head>
<body>
${docHTML}
</body>
</html>`);
    iframeDoc.close();

    // 6) 폰트·이미지 로드 완료 대기 후 인쇄
    const win = iframe.contentWindow;
    if (!win) throw new Error('iframe window 없음');

    // 이미지 로드 대기
    const imgs = Array.from(iframeDoc.images);
    await Promise.all(
      imgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((res) => {
              img.onload = () => res();
              img.onerror = () => res();
            }),
      ),
    );
    // 폰트 로드 대기
    if ((iframeDoc as any).fonts && (iframeDoc as any).fonts.ready) {
      await (iframeDoc as any).fonts.ready;
    }
    // 안정화 대기
    await new Promise((r) => setTimeout(r, 250));

    // 7) 인쇄 다이얼로그 열기 (사용자가 "PDF로 저장" 선택)
    //    브라우저·앱 웹뷰가 인쇄 파일명으로 문서 제목을 쓰는 경우가 있어, 인쇄 중에만
    //    이 페이지의 document.title도 저장 파일명으로 바꿨다가 afterprint·포커스 복귀·안전 타이머 후 복원한다.
    const prevTitle = document.title;
    let titleRestored = false;
    const restoreTitle = () => {
      if (titleRestored) return;
      titleRestored = true;
      document.title = prevTitle;
      window.removeEventListener('afterprint', restoreTitle);
      window.removeEventListener('focus', onFocus);
      try { win.removeEventListener('afterprint', restoreTitle); } catch { /* noop */ }
    };
    const onFocus = () => { window.setTimeout(restoreTitle, 400); };
    document.title = fileName;
    window.addEventListener('afterprint', restoreTitle);
    window.addEventListener('focus', onFocus);
    try { win.addEventListener('afterprint', restoreTitle); } catch { /* noop */ }

    win.focus();
    win.print();
    // 인쇄 창이 바로 닫히지 않는 환경 대비: 짧은 안전 타이머 후 복원 (탭 제목이 계속 바뀌어 있지 않게)
    window.setTimeout(restoreTitle, 1500);

    // 8) 인쇄 다이얼로그 닫힌 후 iframe 정리
    setTimeout(() => {
      try { iframe.parentNode?.removeChild(iframe); } catch { /* noop */ }
    }, 1000);
  } catch (e) {
    console.error(e);
    toast.error('인쇄 준비 중 오류가 발생했습니다.');
  } finally {
    setPdfLoading(false);
  }
};

  const handleSaveQuote = async () => {
    // 개인: 담당 팀 선택 없이 저장과 동시에 자동 승인
    const effectiveTeam = isPersonal ? '' : (isAdmin ? createTeam : userInfo.team);
    if (isAdmin && !isPersonal && !effectiveTeam) { toast.info('담당 팀을 선택해주세요.'); return; }
    if (!selectedSite) { toast.info('현장을 선택해주세요.'); return; }
    if (!title.trim()) { toast.info('제목을 입력해주세요.'); return; }
    setSaving(true);
    try {
      const siteName = rawSiteName(selectedSite);
      const finalTitle = siteName ? `[${siteName}] ${title.trim()}` : title.trim();
      const itemsPayload = {
        materials,
        labor: { type: laborType, qty: laborQty, unit_price: laborUnitPrice, amount: calc.laborDirect },
        labor_direct: calc.laborDirect,
        rates,
        includeIndirectLabor,
        includeOverhead,
        includeProfit,
        supplyManual,
        supplyManualValue,
        totalManual,
        totalManualValue,
        client_name: `${siteName} 귀중`,
        site_name: siteName,
        site_address: selectedSite.address || '',
        site_phone: selectedSite.phone || '',
        site_manager: selectedSite.manager_name || '',
        title: title.trim(),
        remarks,
        breakdown: calc,
      };

      const nowIso = new Date().toISOString();
      const autoStatus = isPersonal ? '승인' : '승인대기';
      const autoApprovedBy = isPersonal ? (userInfo.name || '') : null;
      const autoApprovedAt = isPersonal ? nowIso : null;

      if (editingQuoteId) {
        const { error } = await supabase.from('quotes').update({
          site_id: selectedSite.id,
          team_id: effectiveTeam,
          title: finalTitle,
          amount: calc.total,
          items: itemsPayload,
          status: autoStatus,
          approved_by: autoApprovedBy,
          approved_at: autoApprovedAt,
          rejected_reason: null,
          updated_at: nowIso,
        }).eq('id', editingQuoteId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('quotes').insert({
          site_id: selectedSite.id,
          title: finalTitle,
          amount: calc.total,
          status: autoStatus,
          team_id: effectiveTeam,
          created_by: userInfo.uid,
          items: itemsPayload,
          approved_by: autoApprovedBy,
          approved_at: autoApprovedAt,
          created_at: nowIso,
        });
        if (error) throw error;
      }

      setShowCreate(false);
      resetCreateForm();
      loadQuotes();
    } catch (e: any) {
      toast.error('저장 실패: ' + e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async (q: any) => {
    const { error } = await supabase.from('quotes').update({
      status: '승인',
      approved_by: userInfo.name,
      approved_at: new Date().toISOString(),
      rejected_reason: null,
    }).eq('id', q.id);
    if (error) { toast.error(error.message); return; }
    // 승인 알림 — 견적 작성자(본인이면 제외). 실패해도 승인 저장은 그대로 완료.
    void notifyStatusChange({
      recipientIds: [q.created_by],
      title: '[견적] 승인됨',
      body: String(q.title || '').trim(),
      url: '/quote',
      tag: `quote-${q.id}`,
      currentUserId: userInfo?.uid,
    });
    setSelectedQuote(null);
    loadQuotes();
  };

  const handleReject = async (q: any) => {
    if (!rejectReasonInput.trim()) { toast.info('반려 사유를 입력해주세요.'); return; }
    const reason = rejectReasonInput.trim();
    const { error } = await supabase.from('quotes').update({
      status: '반려',
      approved_by: userInfo.name,
      approved_at: new Date().toISOString(),
      rejected_reason: reason,
    }).eq('id', q.id);
    if (error) { toast.error(error.message); return; }
    // 반려 알림 — 견적 작성자(본인이면 제외). 실패해도 반려 저장은 그대로 완료.
    void notifyStatusChange({
      recipientIds: [q.created_by],
      title: '[견적] 반려됨',
      body: `${String(q.title || '').trim()}${reason ? ` · ${reason}` : ''}`.trim(),
      url: '/quote',
      tag: `quote-${q.id}`,
      currentUserId: userInfo?.uid,
    });
    setSelectedQuote(null);
    setShowRejectInput(false);
    setRejectReasonInput('');
    loadQuotes();
  };

  const toggleInvoice = async (q: any) => {
    const next = !q.invoice_issued;
    const { error } = await supabase.from('quotes').update({
      invoice_issued: next,
      invoice_issued_at: next ? new Date().toISOString() : null,
    }).eq('id', q.id);
    if (error) { toast.error(error.message); return; }
    setSelectedQuote((prev: any) => prev ? { ...prev, invoice_issued: next, invoice_issued_at: next ? new Date().toISOString() : null } : prev);
    loadQuotes();
  };

  const togglePayment = async (q: any) => {
    const next = !q.payment_confirmed;
    const { error } = await supabase.from('quotes').update({
      payment_confirmed: next,
      payment_confirmed_at: next ? new Date().toISOString() : null,
    }).eq('id', q.id);
    if (error) { toast.error(error.message); return; }
    setSelectedQuote((prev: any) => prev ? { ...prev, payment_confirmed: next, payment_confirmed_at: next ? new Date().toISOString() : null } : prev);
    loadQuotes();
  };

  const handleDeleteQuote = async (q: any, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!(await confirm({
      title: '견적서를 삭제할까요?',
      body: `"${q.title}" 견적서를 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`,
      confirmLabel: '삭제',
      danger: true,
    }))) return;
    const { error } = await supabase.from('quotes').delete().eq('id', q.id);
    if (error) { toast.error('삭제 실패: ' + error.message); return; }
    loadQuotes();
  };

  const uploadCompanyImage = async (file: File, kind: 'logo' | 'stamp') => {
    const setUploading = kind === 'logo' ? setLogoUploading : setStampUploading;
    // 102단계 P2-4 — 업로드 전 검증(JPG·PNG·WebP 만 · 5MB 이하 · 매직바이트) + UUID 난수 파일명
    const companyId = String(userInfo?.company_id || '').trim();
    if (!companyId) { toast.error('회사 정보를 불러온 뒤 다시 시도해 주세요.'); return; }
    const v = await validateCompanyAssetBlob(file);
    if (!v.ok) { toast.error(v.error); return; }
    setUploading(true);
    try {
      const path = buildCompanyAssetPath(companyId, kind, v.mime);
      const { error: uploadError } = await supabase.storage.from(COMPANY_ASSET_BUCKET).upload(path, file, { upsert: true, contentType: v.mime });
      if (uploadError) throw uploadError;
      const { data: urlData } = supabase.storage.from(COMPANY_ASSET_BUCKET).getPublicUrl(path);
      setCompanyForm((prev: any) => ({ ...prev, [kind === 'logo' ? 'logo_image_url' : 'stamp_image_url']: urlData.publicUrl }));
    } catch (e: any) {
      toast.error('업로드 실패: ' + e.message);
    } finally {
      setUploading(false);
    }
  };

  const saveCompanyInfo = async () => {
    setCompanySaving(true);
    try {
      // 개인은 companies 행이 없을 수 있으므로 update 대신 upsert (id = 내 워크스페이스 company_id)
      const basePayload: any = {
        id: userInfo.company_id,
        company_name: companyForm.company_name,
        ceo_name: companyForm.ceo_name,
        biz_no: companyForm.biz_no,
        license_no: companyForm.license_no,
        address: companyForm.address,
        phone: companyForm.phone,
        fax: companyForm.fax,
        logo_image_url: companyForm.logo_image_url,
        stamp_image_url: companyForm.stamp_image_url,
        labor_indirect_rate: Number(companyForm.labor_indirect_rate) || 0.15,
        overhead_rate: Number(companyForm.overhead_rate) || 0.12,
        profit_rate: Number(companyForm.profit_rate) || 0.10,
        vat_rate: Number(companyForm.vat_rate) || 0.10,
        updated_at: new Date().toISOString(),
      };
      const hometaxPayload = {
        email: companyForm.email || '',
        uptae: companyForm.uptae || '',
        jongmok: companyForm.jongmok || '',
        branch_no: companyForm.branch_no || '',
      };
      let savedNewFields = true;
      let res = await supabase.from('companies').upsert({ ...basePayload, ...hometaxPayload }, { onConflict: 'id' });
      let error = res.error;
      if (error && isMissingColumnError(error)) {
        // 새 컬럼(이메일·업태·종목·종사업장번호)이 아직 DB에 없어도 기본 정보 저장은 깨지지 않게 재시도
        savedNewFields = false;
        res = await supabase.from('companies').upsert(basePayload, { onConflict: 'id' });
        error = res.error;
      }
      if (error) throw error;
      setCompany({ ...companyForm, ...hometaxPayload });
      setCompanyForm((prev: any) => ({ ...prev, id: userInfo.company_id }));
      toast.success(savedNewFields
        ? '저장되었습니다.'
        : '기본 정보는 저장되었습니다. 이메일·업태·종목·종사업장번호는 DB 마이그레이션(SQL 실행) 후 저장됩니다.');
    } catch (e: any) {
      toast.error('저장 실패: ' + e.message);
    } finally {
      setCompanySaving(false);
    }
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: '#8A6E4B', fontFamily: 'serif' }}>불러오는 중...</div>;

  const won = (n: number) => Math.round(n || 0).toLocaleString('ko-KR');
  const canEdit = (q: any) => isAdmin || q.created_by === userInfo.uid;
  const fmtDate = (iso: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  };

  const inclIndirect = selectedQuote?.items?.includeIndirectLabor !== false;
  const inclOverhead = selectedQuote?.items?.includeOverhead !== false;
  const inclProfit = selectedQuote?.items?.includeProfit !== false;
  // 상세 모달 상단 '특이사항' — 문서 하단(스크롤 밖)에만 있던 비고를 스크롤 없이 바로 보이게
  const detailRemarks = String(selectedQuote?.items?.remarks ?? selectedQuote?.remarks ?? '').trim();
  const closeDetailModal = () => { setSelectedQuote(null); setShowRejectInput(false); };

  // ── 상세 모달 상단 내보내기 바 (lf-pdfm) — 요약·견적서 인쇄 CTA·홈택스 카드 ──
  const qItems = selectedQuote?.items || {};
  const qTitleSplit = String(selectedQuote?.title || '').match(/^\[(.+?)\]\s*(.*)$/);
  const qSiteName = String(qItems.site_name || '').trim()
    || String(qItems.client_name || '').replace(/\s*귀중$/, '').trim()
    || (qTitleSplit ? qTitleSplit[1] : '')
    || (selectedQuote ? `(현장명 없음 · ID ${shortSiteId(selectedQuote.site_id || selectedQuote.id)})` : '');
  const qProjectName = String(qItems.title || '').trim() || (qTitleSplit ? qTitleSplit[2] : '') || String(selectedQuote?.title || '').trim();
  const qDateLabel = fmtDate(selectedQuote?.approved_at || selectedQuote?.created_at || '');
  const qPrintEnabled = selectedQuote?.status === '승인';
  const qStatusCls = selectedQuote?.status === '승인' ? 'lf-pdfm-ok' : selectedQuote?.status === '반려' ? 'lf-pdfm-rejb' : 'lf-pdfm-warnb';

    return (
    <>
      <div style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
        <style>{`
          .qv4-table { display: block; }
          .qv4-cards { display: none; }
          .qv4-row td { transition: background .12s; }
          .qv4-row:hover td { background: var(--lf-surface-2); }
          .qv4-del { opacity: 0; transition: opacity .12s; }
          .qv4-row:hover .qv4-del { opacity: 1; }
          @media (max-width: 760px) {
            .qv4-table { display: none; }
            .qv4-cards { display: block; }
            .qv4-sum { grid-template-columns: 1fr 1fr !important; }
            .qv4-pad { padding-left: 16px !important; padding-right: 16px !important; }
          }
        `}</style>

        {tab === 'list' && (() => {
          const [fy, fm] = (filterMonth || '').split('-').map(Number);
          const moveMonth = (n: number) => {
            const base = fy && fm ? new Date(fy, fm - 1 + n, 1) : new Date();
            setFilterMonth(`${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}`);
          };
          const nowYm = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
          const kw = qSearch.trim();
          const sum = (l: any[]) => l.reduce((a, q) => a + (Number(q.amount) || 0), 0);
          const pend = quotes.filter((q: any) => q.status === '승인대기');
          const ok = quotes.filter((q: any) => q.status === '승인');
          const rej = quotes.filter((q: any) => q.status === '반려');
          const unpaid = ok.filter((q: any) => !q.payment_confirmed);
          const FILTERS: [string, number][] = [['전체', quotes.length], ['승인대기', pend.length], ['승인', ok.length], ['반려', rej.length], ['미결제', unpaid.length]];
          const baseShown = quotes.filter((q: any) =>
            (qStatus === '전체' || (qStatus === '미결제' ? q.status === '승인' && !q.payment_confirmed : q.status === qStatus)) &&
            (!kw || (q.title || '').includes(kw) || (q.team_id || '').includes(kw)));
          // '미발행만'은 홈택스 발급 대상(승인 & 계산서 미발행)만 남기되, 승인대기·반려처럼 승인 전 건은 절대 숨기지 않는다
          const shown = (isAdmin && hxUnissuedOnly) ? baseShown.filter((q: any) => q.status !== '승인' || isUnissuedEligible(q)) : baseShown;
          const eligibleAll = isAdmin ? quotes.filter(isUnissuedEligible) : [];
          const selectedQuotes = eligibleAll.filter((q: any) => hxSelectedIds.has(q.id));
          const visibleEligible = shown.filter(isUnissuedEligible);
          const allVisibleSelected = visibleEligible.length > 0 && visibleEligible.every((q: any) => hxSelectedIds.has(q.id));
          const someVisibleSelected = visibleEligible.some((q: any) => hxSelectedIds.has(q.id));
          const toggleHx = (id: string) => setHxSelectedIds(prev => {
            const n = new Set(prev);
            if (n.has(id)) n.delete(id); else n.add(id);
            return n;
          });
          const toggleAllVisible = () => setHxSelectedIds(prev => {
            const n = new Set(prev);
            if (allVisibleSelected) visibleEligible.forEach((q: any) => n.delete(q.id));
            else visibleEligible.forEach((q: any) => n.add(q.id));
            return n;
          });
          const toggleUnissuedOnly = () => {
            if (!hxUnissuedOnly) setHxSelectedIds(new Set(eligibleAll.map((q: any) => q.id)));
            setHxUnissuedOnly(!hxUnissuedOnly);
          };
          const openHxDialog = () => {
            const ids = eligibleAll.filter((q: any) => hxSelectedIds.has(q.id)).map((q: any) => q.id);
            if (ids.length) setHxDialogIds(ids);
          };
          const DOT: Record<string, string> = { '승인': '#16a34a', '반려': '#dc2626', '승인대기': '#d97706' };
          const status = (st: string) => (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: LF.textSoft, whiteSpace: 'nowrap' }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: DOT[st] || LF.faint }} />{st}
            </span>
          );
          const subState = (q: any) => {
            const t = subStateText(q);
            if (!t) return null;
            return <span style={{ fontSize: 12, color: LF.faint, whiteSpace: 'nowrap' }}>{t}</span>;
          };
          const splitTitle = (t: string) => { const m = (t || '').match(/^\[(.+?)\]\s*(.*)$/); return m ? { site: m[1], name: m[2] } : { site: '', name: t || '' }; };
          const navBtn: React.CSSProperties = { width: 32, height: 32, borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.muted, fontSize: 16, fontWeight: 800, cursor: 'pointer', lineHeight: 1 };
          const stat = (label: string, value: string, unit: string, color?: string) => (
            <div style={{ minWidth: 0, background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 12, padding: '12px 14px' }}>
              <div style={{ fontSize: 12, color: LF.muted, fontWeight: 600, marginBottom: 4 }}>{label}</div>
              <div style={{ fontSize: 20, fontWeight: 800, color: color || LF.text, letterSpacing: -0.4, whiteSpace: 'nowrap' }}>
                {value}<span style={{ fontSize: 12.5, color: LF.faint, fontWeight: 500, marginLeft: 2 }}>{unit}</span>
              </div>
            </div>
          );
          return (
            <>
            <PageHeader
              maxWidth={1080}
              eyebrow={filterMonth ? `${fy}년 ${fm}월` : '전체 기간'}
              title="견적서"
              right={
                <>
                  {isAdmin && (
                    <HeaderButton
                      variant="secondary"
                      icon="gear"
                      collapse
                      aria-label={isPersonal ? '견적 정보 설정' : '회사 정보'}
                      onClick={() => setTab('company')}
                    >{isPersonal ? '견적 정보 설정' : '회사 정보'}</HeaderButton>
                  )}
                  <HeaderButton variant="primary" onClick={() => { resetCreateForm(); setShowCreate(true); }}>+ 견적 작성</HeaderButton>
                </>
              }
            />
            <main className="qv4-pad" style={{ padding: '16px 16px 40px', maxWidth: 1080, margin: '0 auto' }}>
              {/* 월 이동 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 14 }}>
                <button style={navBtn} onClick={() => moveMonth(-1)} aria-label="이전 달">‹</button>
                <span style={{ fontSize: 14, fontWeight: 700, color: LF.text, minWidth: 92, textAlign: 'center' }}>
                  {filterMonth ? `${fy}년 ${fm}월` : '전체 기간'}
                </span>
                <button style={{ ...navBtn, opacity: filterMonth >= nowYm ? 0.3 : 1 }} disabled={filterMonth >= nowYm} onClick={() => moveMonth(1)} aria-label="다음 달">›</button>
                <button onClick={() => setFilterMonth(filterMonth ? '' : nowYm)} style={{ height: 32, padding: '0 10px', borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.muted, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', marginLeft: 4 }}>
                  {filterMonth ? '이번 달' : '전체 보기'}
                </button>
              </div>

              {/* 요약 4칸 */}
              <div className="qv4-sum" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginBottom: 16 }}>
                {stat('견적 합계', won(sum(quotes)), '원')}
                {stat('승인', won(sum(ok)), '원')}
                {stat('승인 대기', String(pend.length), '건', pend.length ? '#d97706' : undefined)}
                {stat('미결제', won(sum(unpaid)), '원', unpaid.length ? '#dc2626' : undefined)}
              </div>

              {/* 필터 + 검색 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                <FilterChips
                  ariaLabel="견적 상태 필터"
                  value={qStatus}
                  onChange={setQStatus}
                  options={FILTERS.map(([k, n]) => ({ key: k, label: k, count: n }))}
                />
                <div style={{ flex: 1 }} />
                {isAdmin && !isPersonal && (
                  <select className="lf-select" value={filterTeam} onChange={e => setFilterTeam(e.target.value)} aria-label="팀 필터"
                    style={{ ...lfSelectStyle, height: 40 }}>
                    <option value="all">전체 팀</option>
                    {teams.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
                  </select>
                )}
                <div style={{ flex: '0 1 240px', minWidth: 0 }}>
                  <SearchBar value={qSearch} onChange={setQSearch} placeholder="공사명 · 팀 검색"
                    inputStyle={{ height: 40, borderRadius: 10, fontSize: 13.5 }} />
                </div>
              </div>

              {shown.length === 0 && (
                <div style={{ padding: '72px 16px', textAlign: 'center', color: LF.faint, fontSize: 13.5 }}>
                  {quotes.length === 0 ? '등록된 견적서가 없습니다' : (isAdmin && baseShown.length > 0 && hxUnissuedOnly) ? (
                    <>
                      <div>미발행 견적이 없습니다 (다른 견적 {baseShown.length}건)</div>
                      <button type="button" className="lf-hx-clearfilter" onClick={() => setHxUnissuedOnly(false)}>미발행만 필터 끄기</button>
                    </>
                  ) : '조건에 맞는 견적서가 없습니다'}
                </div>
              )}

              {/* [관리자 전용] 홈택스 엑셀 일괄발급 — 다중 선택 바 */}
              {isAdmin && quotes.length > 0 && (
                <HometaxToolbar
                  eligibleCount={eligibleAll.length}
                  selectedCount={selectedQuotes.length}
                  selectedAmount={selectedQuotes.reduce((a: number, q: any) => a + (Number(q.amount) || 0), 0)}
                  unissuedOnly={hxUnissuedOnly}
                  onToggleUnissuedOnly={toggleUnissuedOnly}
                  onDownload={openHxDialog}
                />
              )}

              {/* PC: 표 */}
              {shown.length > 0 && (
                <div className="qv4-table" style={{ background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 14, overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                    <thead>
                      <tr>
                        {isAdmin && (
                          <th className="lf-hx-th">
                            <button
                              type="button"
                              className="lf-hx-cbhit"
                              aria-label="보이는 미발행 견적 전체 선택"
                              aria-pressed={allVisibleSelected}
                              disabled={visibleEligible.length === 0}
                              onClick={toggleAllVisible}
                            >
                              <span className={`lf-hx-cb${allVisibleSelected ? ' on' : someVisibleSelected ? ' some' : ''}`} aria-hidden="true">
                                {allVisibleSelected ? HX_CHECK : someVisibleSelected ? '–' : ''}
                              </span>
                            </button>
                          </th>
                        )}
                        {(isPersonal
                          ? [['공사명', 'left'], ['일자', 'left'], ['상태', 'left'], ['금액', 'right'], ['', 'right']]
                          : [['공사명', 'left'], ['팀', 'left'], ['일자', 'left'], ['상태', 'left'], ['금액', 'right'], ['', 'right']]
                        ).map(([h, al], i) => (
                          <th key={i} style={{ padding: '11px 18px', textAlign: al as any, fontSize: 12, fontWeight: 600, color: LF.muted, borderBottom: `1px solid ${LF.border}`, whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((q: any, i: number) => {
                        const t = splitTitle(q.title);
                        const bd = i === shown.length - 1 ? 'none' : `1px solid ${LF.border}`;
                        const elig = isAdmin && isUnissuedEligible(q);
                        const sel = elig && hxSelectedIds.has(q.id);
                        return (
                          <tr key={q.id} className={`qv4-row${sel ? ' lf-sel' : ''}`} onClick={() => setSelectedQuote(q)} style={{ cursor: 'pointer' }}>
                            {isAdmin && (
                              <td className="lf-hx-td" onClick={(e) => e.stopPropagation()}>
                                {elig && (
                                  <button
                                    type="button"
                                    className="lf-hx-cbhit"
                                    role="checkbox"
                                    aria-checked={sel}
                                    aria-label={`${t.name} 홈택스 엑셀 선택`}
                                    onClick={(e) => { e.stopPropagation(); toggleHx(q.id); }}
                                  >
                                    <span className={`lf-hx-cb${sel ? ' on' : ''}`} aria-hidden="true">{sel ? HX_CHECK : ''}</span>
                                  </button>
                                )}
                              </td>
                            )}
                            <td style={{ padding: '14px 18px', borderBottom: bd }}>
                              <div style={{ fontWeight: 600, color: LF.text }}>{t.name}</div>
                              {t.site && <div style={{ fontSize: 12.5, color: LF.faint, marginTop: 2 }}>{t.site}</div>}
                            </td>
                            {!isPersonal && (
                              <td style={{ padding: '14px 18px', borderBottom: bd, color: LF.muted, whiteSpace: 'nowrap' }}>{q.team_id || '-'}</td>
                            )}
                            <td style={{ padding: '14px 18px', borderBottom: bd, color: LF.muted, whiteSpace: 'nowrap' }}>{fmtDate(q.created_at)}</td>
                            <td style={{ padding: '14px 18px', borderBottom: bd }}>
                              {status(q.status)}
                              <div style={{ marginTop: 2, paddingLeft: 13 }}>{subState(q)}</div>
                            </td>
                            <td style={{ padding: '14px 18px', borderBottom: bd, textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{won(q.amount)}원</td>
                            <td style={{ padding: '14px 12px', borderBottom: bd, textAlign: 'right', width: 48 }}>
                              {canEdit(q) && (
                                <button className="qv4-del" onClick={(e) => handleDeleteQuote(q, e)} style={{ background: 'none', border: 'none', color: LF.faint, fontSize: 12, cursor: 'pointer' }}>삭제</button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* 모바일: 리스트 */}
              {shown.length > 0 && (
                <div className="qv4-cards" style={{ background: LF.surface, border: `1px solid ${LF.border}`, borderRadius: 14, overflow: 'hidden' }}>
                  {shown.map((q: any, i: number) => {
                    const t = splitTitle(q.title);
                    const elig = isAdmin && isUnissuedEligible(q);
                    const sel = elig && hxSelectedIds.has(q.id);
                    return (
                      <div
                        key={q.id}
                        className={`${elig ? 'lf-hx-card lf-hx-card-elig' : ''}${sel ? ' lf-carded' : ''}`.trim() || undefined}
                        onClick={() => setSelectedQuote(q)}
                        style={{ padding: '14px 16px', borderTop: i ? `1px solid ${LF.border}` : 'none', cursor: 'pointer' }}
                      >
                        {elig && (
                          <button
                            type="button"
                            className="lf-hx-cbhit lf-hx-cardcb"
                            role="checkbox"
                            aria-checked={sel}
                            aria-label={`${t.name} 홈택스 엑셀 선택`}
                            onClick={(e) => { e.stopPropagation(); toggleHx(q.id); }}
                          >
                            <span className={`lf-hx-cb${sel ? ' on' : ''}`} aria-hidden="true">{sel ? HX_CHECK : ''}</span>
                          </button>
                        )}
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                          <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 14.5, color: LF.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</div>
                          <div style={{ fontWeight: 700, fontSize: 14.5, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{won(q.amount)}원</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12.5, color: LF.faint }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                            {[t.site, isPersonal ? '' : q.team_id, fmtDate(q.created_at)].filter(Boolean).join(' · ')}
                          </span>
                          <span style={{ marginLeft: 'auto' }}>{status(q.status)}</span>
                        </div>
                        {subState(q) && <div className="lf-hx-cardsub">{subState(q)}</div>}
                      </div>
                    );
                  })}
                </div>
              )}
            </main>
            </>
          );
        })()}

        {/* 회사정보 설정: 목록으로 돌아가기 */}
        {tab === 'company' && isAdmin && (
          <div style={{ padding: '20px 32px 0' }}>
            <button onClick={() => setTab('list')} style={{ background: 'none', border: 'none', color: C.inkDim, fontSize: 13.5, cursor: 'pointer', padding: 0 }}>‹ 견적서 목록</button>
          </div>
        )}

        {/* 기존 회사정보 설정 화면은 그대로 (기존 스타일 유지) */}
        {tab === 'company' && isAdmin && (
          <div className="theme-e" style={{ paddingBottom: 0 }}>
            <div className="page-frame">
          <div className="panel" style={{ maxWidth: 780 }}>
            <div className="panel-title">
              회사 정보 설정 <span className="en">Company Profile</span>
            </div>
            <div className="form-section">
              <p style={{ fontFamily: 'var(--sans)', fontSize: 12, color: 'var(--text-dim)', marginBottom: 24 }}>
                견적서에 표시될 회사 정보를 등록해주세요.
              </p>

              <div className="form-grid-2">
                {[
                  { key: 'company_name', label: '회사명' },
                  { key: 'ceo_name', label: '대표자명' },
                  { key: 'biz_no', label: '사업자등록번호' },
                  { key: 'license_no', label: '보수업 등록번호' },
                  { key: 'address', label: '주소' },
                  { key: 'phone', label: '전화번호' },
                  { key: 'fax', label: '팩스번호' },
                  { key: 'email', label: '이메일 (전자세금계산서)' },
                  { key: 'uptae', label: '업태' },
                  { key: 'jongmok', label: '종목' },
                  { key: 'branch_no', label: '종사업장번호' },
                ].map(f => (
                  <div className="form-item" key={f.key}>
                    <label className="form-label">{f.label}</label>
                    <input className="form-input" value={companyForm[f.key] || ''}
                      onChange={e => setCompanyForm({ ...companyForm, [f.key]: e.target.value })} />
                  </div>
                ))}
              </div>
              <p className="lf-hx-setnote">
                이메일·업태·종목·종사업장번호는 홈택스 전자세금계산서 일괄발급 엑셀에 쓰여요. DB에 아직 해당 컬럼이 없으면 기본 정보만 저장되고 이 값들은 이번 화면에서만 사용돼요.
              </p>

              <div className="form-grid-3" style={{ margin: '24px 0' }}>
                {[
                  { key: 'labor_indirect_rate', label: '간접노무비 비율' },
                  { key: 'overhead_rate', label: '경비/일반관리비 비율' },
                  { key: 'profit_rate', label: '기업이윤 비율' },
                  { key: 'vat_rate', label: '부가세 비율' },
                ].map(f => (
                  <div className="form-item" key={f.key}>
                    <label className="form-label">{f.label}</label>
                    <input className="form-input" type="number" step="0.01"
                      value={companyForm[f.key] ?? ''}
                      onChange={e => setCompanyForm({ ...companyForm, [f.key]: e.target.value })} />
                  </div>
                ))}
              </div>

              <div className="form-grid-2">
                <div className="asset-slot">
                  <div className="slot-preview">
                    {companyForm.logo_image_url ? <img src={companyForm.logo_image_url} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} /> : <ElevatorLogo size={32} />}
                  </div>
                  <label className="form-label" style={{ marginBottom: 10 }}>로고 이미지</label>
                  <input type="file" accept="image/*" style={{ fontSize: 11 }}
                    onChange={e => e.target.files?.[0] && uploadCompanyImage(e.target.files[0], 'logo')} />
                  {logoUploading && <p style={{ fontSize: 10, color: 'var(--champagne)', marginTop: 6 }}>업로드 중...</p>}
                </div>
                <div className="asset-slot">
                  <div className="slot-preview">
                    {companyForm.stamp_image_url ? <img src={companyForm.stamp_image_url} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} /> : <span style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', color: 'var(--champagne)', fontSize: 11 }}>직인 없음</span>}
                  </div>
                  <label className="form-label" style={{ marginBottom: 10 }}>직인 이미지</label>
                  <input type="file" accept="image/*" style={{ fontSize: 11 }}
                    onChange={e => e.target.files?.[0] && uploadCompanyImage(e.target.files[0], 'stamp')} />
                  {stampUploading && <p style={{ fontSize: 10, color: 'var(--champagne)', marginTop: 6 }}>업로드 중...</p>}
                </div>
              </div>

              <button className="btn-primary" style={{ width: '100%', marginTop: 28, padding: '14px' }}
                onClick={saveCompanyInfo} disabled={companySaving}>
                {companySaving ? '저장 중...' : '저장하기'}
              </button>
            </div>
          </div>
            </div>
          </div>
        )}
      </div>

      {/* 작성/상세 모달은 기존 theme-e 스타일 그대로 (display:contents 라 레이아웃 영향 없음) */}
      <div className="theme-e" style={{ display: 'contents' }}>

      {/* ===== 새 견적서 작성 모달 ===== */}
      {showCreate && (
        <div className="modal-overlay lf-qm">
          <div className="modal-box">
            <div className="qm-head">
              <div className="panel-title">
                {editingQuoteId ? '견적서 수정' : '새 견적서 작성'}
                <span className="en">{editingQuoteId ? 'Edit' : 'New Estimate'}</span>
              </div>
              <button className="modal-close" aria-label="닫기" onClick={() => { setShowCreate(false); resetCreateForm(); }}>✕</button>
            </div>

            <div className="form-section">
              {isAdmin && !isPersonal && (
                <div className="form-item">
                  <label className="form-label">담당 팀 <span className="req">*</span></label>
                  <select className="form-select" value={createTeam}
                    onChange={e => { setCreateTeam(e.target.value); if (!editingQuoteId) setSelectedSite(null); }}>
                    <option value="">팀을 선택하세요</option>
                    {teams.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
                  </select>
                </div>
              )}

              {isAdmin && !isPersonal && !createTeam ? (
                <div style={{ padding: '40px 10px', textAlign: 'center', color: 'var(--text-dim)', fontFamily: 'var(--sans)', fontSize: 13 }}>
                  담당 팀을 먼저 선택해주세요.
                </div>
              ) : !selectedSite ? (
                <div>
                  <input className="form-input" value={siteSearch} onChange={e => setSiteSearch(e.target.value)}
                    placeholder="현장명, 주소로 검색" style={{ marginBottom: 16 }} />
                  <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                    {siteResults.map(s => (
                      <div key={s.id} className="site-search-result" onClick={() => setSelectedSite(s)}>
                        <div className="name">{displaySiteName(s)}</div>
                        <div className="addr">{s.address}</div>
                      </div>
                    ))}
                    {siteSearch && siteResults.length === 0 && (
                      <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-dim)', fontSize: 12, fontFamily: 'var(--sans)' }}>검색 결과가 없습니다</div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="selected-site-box">
                    <div>
                      <div className="name">{displaySiteName(selectedSite)}</div>
                      <div className="addr">{selectedSite.address}</div>
                    </div>
                    {!editingQuoteId && (
                      <button style={{ fontSize: 11, color: 'var(--champagne)', fontFamily: 'var(--sans)', fontWeight: 600, letterSpacing: 2, textTransform: 'uppercase' }}
                        onClick={() => setSelectedSite(null)}>변경</button>
                    )}
                  </div>

                  <div className="form-item">
                    <label className="form-label">제목 <span className="req">*</span></label>
                    <input className="form-input" value={title} onChange={e => setTitle(e.target.value)}
                      placeholder="예: 승강기 노후 부품 교체공사" />
                  </div>

                  <div className="qm-sec">
                    <span className="section-label"><i>01</i><b>자재비</b></span>
                    <button className="btn-secondary" onClick={addMaterialRow}>+ 품목추가</button>
                  </div>

                  <table className="edit-table qm-materials">
                    <colgroup>
                      <col className="c-name" /><col className="c-unit" /><col className="c-qty" /><col className="c-price" /><col className="c-amt" /><col className="c-note" /><col className="c-del" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className="th-l">품명</th><th>단위</th><th className="th-r">수량</th><th className="th-r">단가</th><th className="th-r">금액</th><th className="th-l">비고</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {materials.map((m, i) => (
                        <tr key={i}>
                          <td className="c-name" data-label="품명"><input value={m.name} onChange={e => updateMaterial(i, 'name', e.target.value)} /></td>
                          <td className="c-unit" data-label="단위">
                            <select value={m.unit} onChange={e => updateMaterial(i, 'unit', e.target.value)}>
                              <option value="">선택</option>
                              <option value="EA">EA</option>
                              <option value="SET">SET</option>
                              <option value="M">M</option>
                            </select>
                          </td>
                          <td className="c-qty" data-label="수량"><input type="number" value={m.qty === 0 ? '' : m.qty} onFocus={e => e.target.select()}
                            onChange={e => updateMaterial(i, 'qty', e.target.value === '' ? 0 : Number(e.target.value))} /></td>
                          <td className="c-price" data-label="단가"><input type="number" value={m.unit_price === 0 ? '' : m.unit_price} onFocus={e => e.target.select()}
                            onChange={e => updateMaterial(i, 'unit_price', e.target.value === '' ? 0 : Number(e.target.value))} /></td>
                          <td className="amount c-amt" data-label="금액"><span className="amt-val">{won(m.qty * m.unit_price)}</span></td>
                          <td className="c-note" data-label="비고"><input value={m.note} onChange={e => updateMaterial(i, 'note', e.target.value)} placeholder="비고" /></td>
                          <td className="c-del" data-label=""><button className="del-btn" onClick={() => removeMaterialRow(i)}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="qm-subtotal">
                    자재비 소계 <strong>{won(calc.materialsSubtotal)}원</strong>
                  </div>

                  <div className="qm-sec" style={{ marginTop: 0 }}>
                    <span className="section-label"><i>02</i><b>직접인건비</b></span>
                  </div>
                  <table className="edit-table labor">
                    <colgroup>
                      <col className="c-ltype" /><col className="c-lqty" /><col className="c-lprice" /><col className="c-lamt" />
                    </colgroup>
                    <thead><tr><th className="th-l">구분</th><th className="th-r">수량</th><th className="th-r">단가</th><th className="th-r">금액</th></tr></thead>
                    <tbody>
                      <tr>
                        <td>
                          <select value={laborType} onChange={e => setLaborType(e.target.value as LaborType)}>
                            <option value="공">공</option><option value="식">식</option>
                          </select>
                        </td>
                        <td><input type="number" value={laborQty === 0 ? '' : laborQty} onFocus={e => e.target.select()}
                          onChange={e => setLaborQty(e.target.value === '' ? 0 : Number(e.target.value))} /></td>
                        <td><input type="number" value={laborUnitPrice === 0 ? '' : laborUnitPrice} onFocus={e => e.target.select()}
                          onChange={e => setLaborUnitPrice(e.target.value === '' ? 0 : Number(e.target.value))} /></td>
                        <td className="amount"><span className="amt-val">{won(calc.laborDirect)}</span></td>
                      </tr>
                    </tbody>
                  </table>

                  <div className="form-item">
                    <label className="form-label">특이사항</label>
                    <textarea className="form-textarea" rows={2} value={remarks} onChange={e => setRemarks(e.target.value)} />
                  </div>

                  <div className="calc-summary">
                    <div className="calc-row"><span>자재비 소계</span><span className="val">{won(calc.materialsSubtotal)}</span></div>
                    <div className="calc-row"><span>직접인건비</span><span className="val">{won(calc.laborDirect)}</span></div>
                    <div className="calc-row">
                      <label><input type="checkbox" checked={includeIndirectLabor} onChange={e => setIncludeIndirectLabor(e.target.checked)} />
                        간접인건비 ({(rates.labor_indirect * 100).toFixed(0)}%)</label>
                      <span className="val">{won(calc.laborIndirect)}</span>
                    </div>
                    <div className="calc-row subtotal"><span>인건비 소계</span><span className="val">{won(calc.laborSubtotal)}</span></div>
                    <div className="calc-row">
                      <label><input type="checkbox" checked={includeOverhead} onChange={e => setIncludeOverhead(e.target.checked)} />
                        경비 및 일반관리비 ({(rates.overhead * 100).toFixed(0)}%)</label>
                      <span className="val">{won(calc.overhead)}</span>
                    </div>
                    <div className="calc-row">
                      <label><input type="checkbox" checked={includeProfit} onChange={e => setIncludeProfit(e.target.checked)} />
                        기업이윤 ({(rates.profit * 100).toFixed(0)}%)</label>
                      <span className="val">{won(calc.profit)}</span>
                    </div>

                    {/* ── 공급가액 (직접입력 가능) ── */}
                    <div className="calc-row subtotal">
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={supplyManual}
                          onChange={e => {
                            const checked = e.target.checked;
                            setSupplyManual(checked);
                            // 체크 켜는 순간 현재 자동계산값을 기본값으로 채워줌 (0부터 다시 입력하는 불편 방지)
                            if (checked && !supplyManualValue) {
                              setSupplyManualValue(Math.round(calc.autoSupplyAmount));
                            }
                          }}
                        />
                        공급가액{supplyManual ? ' (직접입력)' : ''}
                      </label>
                      {supplyManual ? (
                        <input
                          type="number"
                          className="form-input"
                          style={{ width: 140, textAlign: 'right' }}
                          value={supplyManualValue === 0 ? '' : supplyManualValue}
                          onFocus={e => e.target.select()}
                          onChange={e => setSupplyManualValue(e.target.value === '' ? 0 : Number(e.target.value))}
                        />
                      ) : (
                        <span className="val">{won(calc.supplyAmount)}</span>
                      )}
                    </div>

                    <div className="calc-row subtotal"><span>부가세 ({(rates.vat * 100).toFixed(0)}%)</span><span className="val">{won(calc.vat)}</span></div>

                    {/* ── 합계금액 (직접입력 가능) ── */}
                    <div className="calc-row total">
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={totalManual}
                          onChange={e => {
                            const checked = e.target.checked;
                            setTotalManual(checked);
                            if (checked && !totalManualValue) {
                              setTotalManualValue(Math.round(calc.autoTotal));
                            }
                          }}
                        />
                        합계금액{totalManual ? ' (직접입력)' : ''}
                      </label>
                      {totalManual ? (
                        <input
                          type="number"
                          className="form-input"
                          style={{ width: 140, textAlign: 'right' }}
                          value={totalManualValue === 0 ? '' : totalManualValue}
                          onFocus={e => e.target.select()}
                          onChange={e => setTotalManualValue(e.target.value === '' ? 0 : Number(e.target.value))}
                        />
                      ) : (
                        <span className="val">{won(calc.total)}</span>
                      )}
                    </div>
                  </div>
                  <p className="qm-note">
                    ※ 체크 해제 시 해당 항목이 견적서에서 완전히 제외되고 합계금액에서도 차감됩니다.<br />
                    ※ 공급가액·합계금액의 "직접입력" 체크 시 자동 계산 대신 입력한 금액이 그대로 저장·표시됩니다.
                  </p>

                  <div className="qm-foot">
                    {isPersonal && (
                      <p className="qm-note" style={{ marginBottom: 10 }}>개인 계정은 저장과 동시에 바로 승인돼요. 승인·반려 절차 없이 인쇄하면 됩니다.</p>
                    )}
                    <button className="btn-primary" style={{ width: '100%' }}
                      onClick={handleSaveQuote} disabled={saving}>
                      {saving ? '저장 중...' : editingQuoteId ? (isPersonal ? '수정 저장' : '수정 저장 (재승인 요청)') : (isPersonal ? '견적서 저장 (자동 승인)' : '견적서 저장 (승인요청)')}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== 상세 / 인쇄 모달 ===== */}
      {selectedQuote && (
        <div className="modal-overlay qv2-modal" onClick={(e) => { if (e.target === e.currentTarget) closeDetailModal(); }}>
          <div className="modal-box qv2-modal-box lf-pdfm lf-pdfm-quote" role="dialog" aria-modal="true" aria-label="견적서 상세" onClick={(e) => e.stopPropagation()}>

            {/* 상단 고정 내보내기 바: 헤더 · 요약 · 견적서 인쇄 CTA · 홈택스 카드 (스크롤해도 유지) */}
            <div className="lf-pdfm-qbar">
              <div className="lf-pdfm-head flat">
                <div className="lf-pdfm-ic" aria-hidden="true"><PdfmIcon name="fileText" size={20} /></div>
                <div className="lf-pdfm-tt">
                  <div className="lf-pdfm-title" id="lf-quote-detail-title">{qSiteName} 견적서</div>
                  <div className="lf-pdfm-subrow">
                    <span className={qStatusCls}>
                      {selectedQuote.status === '승인' && <PdfmIcon name="check" size={13} />}
                      {selectedQuote.status}
                    </span>
                    <span className="lf-pdfm-sub">
                      {selectedQuote.approved_by ? `${selectedQuote.approved_by} · ` : ''}{qDateLabel} · {won(selectedQuote.amount || 0)}원
                    </span>
                  </div>
                </div>
                <button type="button" className="lf-pdfm-x" aria-label="닫기" onClick={closeDetailModal}>
                  <PdfmIcon name="close" size={20} />
                </button>
              </div>

              <div className="lf-pdfm-info" aria-label="견적서 요약">
                <div className="ir"><span>현장</span><b>{qSiteName}</b></div>
                <div className="ir"><span>공사명</span><b>{qProjectName || '-'}</b></div>
                <div className="ir"><span>작성</span><b>{qDateLabel || '-'}</b></div>
                <div className="ir"><span>합계</span><b>{won(selectedQuote.amount || 0)}원 (부가세 포함)</b></div>
              </div>

              <button
                type="button"
                id="lf-quote-print-cta"
                className="lf-pdfm-cta"
                onClick={handlePrint}
                disabled={pdfLoading || !qPrintEnabled}
                aria-busy={pdfLoading ? 'true' : undefined}
              >
                <span className="lf-pdfm-cta-ic" aria-hidden="true">
                  {pdfLoading ? <span className="lf-pdfm-spin" /> : <PdfmIcon name="print" size={21} />}
                </span>
                <span className="lf-pdfm-cta-tx">
                  <span className="lf-pdfm-cta-t">{pdfLoading ? '인쇄 준비 중…' : '견적서 PDF로 인쇄'}</span>
                  <span className="lf-pdfm-cta-s">
                    {pdfLoading
                      ? '문서를 준비하고 있어요'
                      : !qPrintEnabled
                        ? '승인된 견적서만 인쇄할 수 있어요'
                        : 'A4 · 벡터 인쇄 · 브라우저 인쇄 창에서 PDF 저장'}
                  </span>
                </span>
                {qPrintEnabled && <span className="lf-pdfm-cta-badge">PDF</span>}
                <span className="lf-pdfm-cta-chev" aria-hidden="true"><PdfmIcon name="chevron" size={19} /></span>
              </button>

              {isAdmin && qPrintEnabled && (
                <button
                  type="button"
                  id="lf-quote-hometax"
                  className="lf-pdfm-row"
                  onClick={() => setHxDialogIds([selectedQuote.id])}
                >
                  <span className="lf-pdfm-row-main">
                    <span className="lf-pdfm-row-name">홈택스용 거래처 엑셀 받기</span>
                    <span className="lf-pdfm-row-sub">사업자번호·주소·이메일 포함 · .xlsx</span>
                  </span>
                  <span className="lf-pdfm-row-right">
                    <span className="lf-pdfm-badge">승인 건</span>
                    <span className="lf-pdfm-row-ic" aria-hidden="true"><PdfmIcon name="sheet" size={18} /></span>
                  </span>
                </button>
              )}

              {canEdit(selectedQuote) && (
                <div className="lf-pdfm-qactions">
                  <button type="button" className="lf-pdfm-mini" onClick={() => openEdit(selectedQuote)}>✏ 수정</button>
                </div>
              )}
            </div>

            {selectedQuote.status === '반려' && selectedQuote.rejected_reason && (
              <div className="qv2-modal-reject">
                반려 사유: {selectedQuote.rejected_reason}
              </div>
            )}

            {detailRemarks && (
              <div className="lf-pdfm-remark" role="note" aria-label="특이사항">
                <b>특이사항</b>
                <span>{detailRemarks}</span>
              </div>
            )}

            {/* ══ 견적서 문서 (V2 Corporate Cobalt) ══
                화면 전용 축소 래퍼: 모바일에서만 transform:scale 미리보기.
                인쇄(handlePrint)는 안쪽 #quote-document(.qv2-doc) outerHTML만 그대로 복제한다. */}
            <div className="qv2-modal-body">
              <div className="qv2-viewport" ref={docViewportRef}>
                <div className="qv2-scale" style={{ width: 794 * docScale, height: docHeight * docScale }}>
                  <div className="qv2-scale-inner" style={{ transform: `scale(${docScale})` }}>
                    <QuoteDocV2
                      quote={selectedQuote}
                      company={company}
                      rates={rates}
                      includeIndirectLabor={inclIndirect}
                      includeOverhead={inclOverhead}
                      includeProfit={inclProfit}
                      printDocRef={printDocRef}
                    />
                  </div>
                </div>
              </div>
            </div>
            {/* ══ 문서 끝 ══ */}


            {isAdmin && !isPersonal && selectedQuote.status === '승인대기' && !showRejectInput && (
              <div className="action-panel qv2-modal-actions-panel">
                <button className="btn-primary accent" style={{ background: 'var(--ok)', borderColor: 'var(--ok)' }} onClick={() => handleApprove(selectedQuote)}>승인</button>
                <button className="btn-primary" style={{ background: 'var(--rej)', borderColor: 'var(--rej)' }} onClick={() => setShowRejectInput(true)}>반려</button>
              </div>
            )}

            {isAdmin && !isPersonal && showRejectInput && (
              <div className="qv2-modal-rejectform">
                <textarea className="form-textarea" rows={2} value={rejectReasonInput}
                  onChange={e => setRejectReasonInput(e.target.value)} placeholder="반려 사유를 입력하세요"
                  style={{ marginBottom: 10 }} />
                <button className="btn-primary" style={{ width: '100%', background: 'var(--rej)', borderColor: 'var(--rej)' }}
                  onClick={() => handleReject(selectedQuote)}>반려 처리</button>
              </div>
            )}

            {isAdmin && selectedQuote.status === '승인' && (
              <div className="action-panel qv2-modal-actions-panel">
                <div className="lf-hx-panelnote">
                  <b>발행 순서</b> 홈택스 엑셀 받기 → 홈택스에 올려 발급 → 돌아와 <b>계산서 발급</b>으로 표시
                  {selectedQuote.invoice_exported_at && !selectedQuote.invoice_issued && (
                    <span className="lf-hx-panelstate"> · 지금: 엑셀 내려받음·발행대기</span>
                  )}
                </div>
                <button className="btn-secondary" onClick={() => toggleInvoice(selectedQuote)}>
                  {selectedQuote.invoice_issued ? '계산서 발급 취소' : '계산서 발급'}
                </button>
                <button className="btn-secondary" onClick={() => togglePayment(selectedQuote)}>
                  {selectedQuote.payment_confirmed ? '결제 확인 취소' : '결제 확인'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

              <style>{`
          input[type=number]::-webkit-outer-spin-button,
          input[type=number]::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
          input[type=number] { -moz-appearance: textfield; }
        `}</style>
      </div>

      {isAdmin && hxDialogIds && hxDialogIds.length > 0 && (
        <HometaxExportDialog
          allowed={isAdmin}
          quoteIds={hxDialogIds}
          quotes={quotes}
          company={company}
          companyId={userInfo.company_id}
          onClose={() => setHxDialogIds(null)}
          onRefresh={loadQuotes}
          onCompanyLocalPatch={(patch) => {
            setCompany((prev: any) => ({ ...(prev || {}), ...patch }));
            setCompanyForm((prev: any) => ({ ...prev, ...patch }));
          }}
          onSitesLocalPatch={() => {}}
        />
      )}

      <TabBar active="quote" />
    </>
  );
}

