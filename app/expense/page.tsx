'use client';

// app/expense/page.tsx
// ─────────────────────────────────────────────────────────────
// 현장 경비·영수증 청구 애드온 — 팀원용 (/expense)
//   · 회사 스위치 companies.feature_flags.addons.expense === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사가 URL 로 직접 열면 안내 화면만 보여 주고 데이터 조회·쓰기를 하지 않는다
//   · 이번 달 내 청구 요약 4개(청구 합계 · 승인 완료 · 대기 중 · 반려)
//   · 새 영수증 청구: 날짜 · 항목 5종 · 결제수단 3종 · 금액 · 현장(선택) · 한 줄 메모(40) · 영수증 사진 첨부/미리보기
//     → 영수증은 비공개 Storage 버킷 expense-receipts({회사}/{본인}/{uuid}.{ext})에 올리고 경로만 저장
//     → 청구는 expense_claims 에 status=pending 으로 INSERT (RLS: 본인 · 애드온 ON 회사만)
//   · 내 청구 내역(월 이동) — 상태 배지(승인대기/승인완료/반려+사유) · 누르면 영수증 확대 모달(서명 URL)
//   · 승인대기 청구는 모달에서 수정(폼으로 불러오기 · 같은 행 UPDATE) / 청구 취소(DELETE · 대기 상태만)
//   · 영수증 무료 OCR(Tesseract.js · 브라우저 안에서만): 사진을 고르면 '영수증 읽는 중…' → 날짜·금액·항목 초안 자동 채움
//     + 뽑은 결제 시간·카드번호·가게명은 안내 칩으로만 보여 줌 (메모 칸은 자동으로 채우지 않는다 — 필요할 때 직접 입력)
//     — 엔진은 처음 스캔할 때만 동적 로드(초기 번들 영향 0) · 사진은 외부로 전송되지 않음 · 실패해도 직접 입력으로 제출 가능
//     — 사용자가 직접 고친 칸은 덮어쓰지 않음 · '다시 스캔' 버튼 1개
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useConfirm, useToast } from '@/components/ui/UiFeedbackProvider';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import {
  EXPENSE_CATEGORIES, EXPENSE_MEMO_MAX, EXPENSE_PAY_METHODS, EXPENSE_RECEIPT_BUCKET,
  amountOf, catOf, claimDateRange, dateFull, dateKo, dateShort, digitsOf, expenseDbError, kstDateStr, kstDateTime, num,
  receiptStoragePath, receiptExt, validateClaimInput, validateReceiptFile, won, ymAdd, ymLabel, ymOf,
  type ExpenseCategory, type ExpenseClaim, type ExpensePayMethod,
} from '@/lib/expense';
import { compressImageForUpload } from '@/lib/docs-image';
import ExpModal from '@/components/expense/ExpModal';
import { CatChip, ExpIcon, KvGrid, PayPill, StatusBadge } from '@/components/expense/parts';
import {
  hasDraftValue, ocrStageLabel, parseReceipt, runReceiptOcr, terminateReceiptOcr,
} from '@/lib/expenseOcr';

interface Me { uid: string; name: string; team: string; role: string; companyId: string }
interface SiteOpt { id: string; name: string }
type ErrField = 'date' | 'amount' | 'receipt' | null;
interface OcrFilled { date: boolean; amount: boolean; cat: boolean }
/** 스캔으로 뽑은 부가 정보 — 메모에 넣지 않고 안내 칩으로만 보여 준다 */
interface OcrExtras { time: string | null; cardNumber: string | null; shop: string | null }
type OcrState =
  | { phase: 'idle' }
  | { phase: 'loading'; pct: number; label: string }
  | { phase: 'done'; filled: OcrFilled; kept: boolean; info: OcrExtras }
  | { phase: 'fail'; reason: 'empty' | 'error' };
const NO_TOUCH = { date: false, amount: false, cat: false };

export default function ExpensePage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();

  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [sites, setSites] = useState<SiteOpt[]>([]);
  const [claims, setClaims] = useState<ExpenseClaim[]>([]);

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);
  const [ym, setYm] = useState(thisYm);

  // ─── 폼 상태 ───
  const [date, setDate] = useState(today);
  const [cat, setCat] = useState<ExpenseCategory>('parking');
  const [pay, setPay] = useState<ExpensePayMethod>('corp');
  const [amountStr, setAmountStr] = useState('');
  const [siteId, setSiteId] = useState('');
  const [memo, setMemo] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [receiptCleared, setReceiptCleared] = useState(false);
  const [editing, setEditing] = useState<ExpenseClaim | null>(null);
  const [err, setErr] = useState('');
  const [errField, setErrField] = useState<ErrField>(null);
  const [busy, setBusy] = useState(false);
  const [lastNewId, setLastNewId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // ─── 영수증 OCR 초안 (브라우저 안에서만 · 실패해도 제출을 막지 않음) ───
  const [ocr, setOcr] = useState<OcrState>({ phase: 'idle' });
  const ocrRunRef = useRef(0);
  const ocrBusyRef = useRef(false);
  /** 사용자가 직접 고친 칸 — OCR 이 덮어쓰지 않는다 */
  const touchedRef = useRef({ ...NO_TOUCH });

  // ─── 영수증 모달 ───
  const [modal, setModal] = useState<ExpenseClaim | null>(null);
  const [img, setImg] = useState<{ loading: boolean; url: string; err: string }>({ loading: false, url: '', err: '' });

  const loadAll = useCallback(async (info: Me) => {
    const [cRes, sRes] = await Promise.all([
      supabase.from('expense_claims').select('*')
        .eq('company_id', info.companyId).eq('user_id', info.uid)
        .order('spent_on', { ascending: false }).order('created_at', { ascending: false })
        .limit(300),
      supabase.from('sites').select('id, name, site_name, address').eq('company_id', info.companyId),
    ]);
    if (cRes.error) {
      console.warn('[expense] 청구 조회 실패', cRes.error);
      toast.error('경비 청구 내역을 불러오지 못했어요: ' + cRes.error.message);
    }
    setClaims(((cRes.data || []) as ExpenseClaim[]));
    const sl: SiteOpt[] = ((sRes.data || []) as any[])
      .map((r) => ({ id: String(r.id), name: String(r.name || r.site_name || '').trim() }))
      .filter((r) => r.id && r.name)
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    setSites(sl);
  }, [toast]);

  // 인증 + 회사 스위치(addons.expense) 확인
  useEffect(() => {
    let handled = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (handled) return;
      if (!session) {
        if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') router.push('/login');
        return;
      }
      handled = true;
      const uid = session.user.id;
      const { data: u, error } = await supabase.from('users').select('*').eq('id', uid).single();
      if (error || !u) { router.push('/login'); return; }
      if (!u.company_id) { router.push('/'); return; }
      if (u.account_type === 'personal') { router.replace('/work'); return; }
      let on = false;
      try {
        const { data: co } = await supabase.from('companies').select('feature_flags').eq('id', u.company_id).maybeSingle();
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.expense === true;
      } catch { on = false; }
      const info: Me = {
        uid, name: u.name || '', team: u.team || '', role: u.role || 'member',
        companyId: String(u.company_id),
      };
      setMe(info);
      if (!on) { setPhase('noflag'); return; }
      setPhase('ready');
      await loadAll(info);
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 미리보기 object URL 정리
  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl); };
  }, [previewUrl]);

  // 모달 영수증 서명 URL (비공개 버킷 → 10분짜리 서명 URL 로만 읽는다)
  useEffect(() => {
    if (!modal) { setImg({ loading: false, url: '', err: '' }); return; }
    let alive = true;
    setImg({ loading: true, url: '', err: '' });
    (async () => {
      try {
        const { data, error } = await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).createSignedUrl(modal.receipt_path, 600);
        if (!alive) return;
        if (error || !data?.signedUrl) throw error || new Error('no signed url');
        setImg({ loading: false, url: data.signedUrl, err: '' });
      } catch (e: any) {
        if (alive) setImg({ loading: false, url: '', err: '영수증 사진을 불러오지 못했어요.' });
      }
    })();
    return () => { alive = false; };
  }, [modal]);

  // ─── 계산 ───
  const myMonth = useMemo(() => claims.filter((c) => (c.spent_on || '').slice(0, 7) === ym), [claims, ym]);
  const sums = useMemo(() => {
    const total = myMonth.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const app = myMonth.filter((c) => c.status === 'approved');
    const wait = myMonth.filter((c) => c.status === 'pending');
    const rej = myMonth.filter((c) => c.status === 'rejected');
    const sum = (arr: ExpenseClaim[]) => arr.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    return { total, appAmt: sum(app), waitAmt: sum(wait), rejAmt: sum(rej), app, wait, rej };
  }, [myMonth]);

  const listCountTxt = useMemo(() => {
    if (!myMonth.length) return `${ymLabel(ym)} · 0건`;
    return `${myMonth.length}건 · 합계 ${won(sums.total)} · 승인대기 ${sums.wait.length}건`;
  }, [myMonth.length, sums, ym]);

  const hasExistingReceipt = !!(editing && editing.receipt_path && !receiptCleared);
  const hasReceipt = !!file || hasExistingReceipt;

  const clearErr = () => { setErr(''); setErrField(null); };

  const revokePreview = () => {
    setPreviewUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return ''; });
  };

  const openPicker = () => { fileRef.current?.click(); };

  // ─── 영수증 OCR (Tesseract.js · 동적 로드 · 사진은 브라우저 밖으로 나가지 않음) ───
  const dropOcr = () => {
    ocrRunRef.current += 1;
    const busy = ocrBusyRef.current;
    ocrBusyRef.current = false;
    setOcr({ phase: 'idle' });
    if (busy) { terminateReceiptOcr().catch(() => { /* noop */ }); }
  };

  const cancelOcr = () => {
    ocrRunRef.current += 1;
    ocrBusyRef.current = false;
    setOcr({ phase: 'idle' });
    terminateReceiptOcr().catch(() => { /* noop */ });
  };

  const startOcr = async (f: File | null) => {
    if (!f) return;
    const run = ocrRunRef.current + 1;
    ocrRunRef.current = run;
    if (ocrBusyRef.current) {
      ocrBusyRef.current = false;
      try { await terminateReceiptOcr(); } catch { /* noop */ }
    }
    ocrBusyRef.current = true;
    setOcr({ phase: 'loading', pct: 0, label: '영수증 준비 중' });
    try {
      const res = await runReceiptOcr(f, {
        onProgress: (p) => {
          if (ocrRunRef.current !== run) return;
          const pct = Math.max(0, Math.min(100, Math.round((Number(p.progress) || 0) * 100)));
          setOcr({ phase: 'loading', pct, label: ocrStageLabel(p.status) });
        },
      });
      if (ocrRunRef.current !== run) return;
      const draft = parseReceipt(res.text, { today });
      const t = touchedRef.current;
      const filled: OcrFilled = { date: false, amount: false, cat: false };
      const info: OcrExtras = { time: draft.time, cardNumber: draft.cardNumber, shop: draft.shop };
      if (draft.date && !t.date) { setDate(draft.date); filled.date = true; }
      if (draft.amount && !t.amount) { setAmountStr(num(draft.amount)); filled.amount = true; }
      if (draft.category && !t.cat) { setCat(draft.category); filled.cat = true; }
      // 메모(draft.memo)는 절대 자동으로 채우지 않는다 — 보스 지시: "메모는 내가 그냥 필요할때올리고"
      if (filled.date || filled.amount || filled.cat) {
        clearErr();
        setOcr({ phase: 'done', filled, kept: false, info });
      } else if (hasDraftValue(draft)) {
        setOcr({ phase: 'done', filled, kept: true, info });
      } else {
        setOcr({ phase: 'fail', reason: 'empty' });
      }
    } catch {
      if (ocrRunRef.current !== run) return;
      setOcr({ phase: 'fail', reason: 'error' });
    } finally {
      if (ocrRunRef.current === run) ocrBusyRef.current = false;
    }
  };

  // 사용자가 직접 고친 칸은 '자동' 표시만 조용히 뗀다 (값은 그대로)
  const markTouched = (k: keyof OcrFilled) => {
    touchedRef.current[k] = true;
    setOcr((prev) => (prev.phase === 'done' && prev.filled[k]
      ? { ...prev, filled: { ...prev.filled, [k]: false }, kept: false }
      : prev));
  };

  // OCR 엔진 정리(페이지 이탈)
  useEffect(() => () => {
    ocrRunRef.current += 1;
    ocrBusyRef.current = false;
    terminateReceiptOcr().catch(() => { /* noop */ });
  }, []);

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0] ? e.target.files[0] : null;
    e.target.value = ''; // 같은 파일을 다시 골라도 change 가 오게
    if (!f) return;
    const msg = validateReceiptFile(f);
    if (msg) { setErr(msg); setErrField('receipt'); toast.error(msg); return; }
    clearErr();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    setReceiptCleared(false);
    startOcr(f); // 사진을 고르면 바로 영수증 읽기 시작 (취소·직접 입력 가능)
  };

  const removeReceipt = () => {
    revokePreview();
    setFile(null);
    dropOcr();
    if (editing) setReceiptCleared(true);
    clearErr();
  };

  const resetForm = (keepDate = true) => {
    revokePreview();
    setFile(null);
    setReceiptCleared(false);
    setAmountStr('');
    setMemo('');
    setSiteId('');
    touchedRef.current = { ...NO_TOUCH };
    dropOcr();
    if (!keepDate) setDate(today);
    clearErr();
  };

  const cancelEdit = () => {
    setEditing(null);
    resetForm();
    setDate(today);
  };

  const startEdit = (c: ExpenseClaim) => {
    if (c.status !== 'pending') return;
    revokePreview();
    setEditing(c);
    setDate(c.spent_on);
    setCat(c.category);
    setPay(c.pay_method);
    setAmountStr(num(c.amount));
    setSiteId(c.site_id || '');
    setMemo(c.memo || '');
    setFile(null);
    setReceiptCleared(false);
    setModal(null);
    touchedRef.current = { date: true, amount: true, cat: true };
    dropOcr();
    clearErr();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { /* noop */ }
    toast.info('승인대기 청구를 수정 모드로 불러왔어요. 고친 뒤 [수정 저장]을 눌러 주세요.');
  };

  const onCancelClaim = async () => {
    if (!modal || !me || busy) return;
    const ok = await confirm({
      title: '청구를 취소할까요?',
      body: `‘${modal.memo || `${catOf(modal.category).label} ${won(modal.amount)}`}’ 청구를 삭제하면 영수증 사진과 함께 사라지며 되돌릴 수 없어요.`,
      confirmLabel: '청구 취소',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from('expense_claims').delete()
        .eq('id', modal.id).eq('user_id', me.uid).eq('status', 'pending').select('id');
      if (error) throw new Error(expenseDbError(error));
      const gone = Array.isArray(data) && data.length > 0;
      if (!gone) {
        toast.error('이미 처리된 청구는 취소할 수 없어요. 새로고침한 뒤 확인해 주세요.');
        return;
      }
      setClaims((prev) => prev.filter((c) => c.id !== modal.id));
      if (editing && editing.id === modal.id) cancelEdit();
      try { await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).remove([modal.receipt_path]); } catch { /* 사진 정리는 참고(실패해도 취소 유지) */ }
      setModal(null);
      toast.success('청구를 취소했어요.');
    } catch (e: any) {
      toast.error(e?.message || '청구를 취소하지 못했어요.');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !me) return;
    clearErr();
    const amount = amountOf(amountStr);
    const msg = validateClaimInput({ date, amount, hasReceipt, today });
    if (msg) {
      setErr(msg);
      if (msg.startsWith('날짜')) { setErrField('date'); dateRef.current?.focus(); }
      else if (msg.startsWith('금액') || msg.includes('500만원')) { setErrField('amount'); amountRef.current?.focus(); }
      else { setErrField('receipt'); }
      return;
    }
    if (file) {
      const fmsg = validateReceiptFile(file);
      if (fmsg) { setErr(fmsg); setErrField('receipt'); return; }
    }
    setBusy(true);
    try {
      let receiptPath = editing?.receipt_path || '';
      if (file) {
        /* 99단계 — 업로드 전 공용 사진 압축(lib/docs-image.ts: 긴 변 1280px · WebP 우선/JPEG 0.78 · EXIF 회전 · ≤250KB 통과 ·
           실패 시 원본 fallback). OCR(runReceiptOcr)과 미리보기는 기존처럼 고른 원본 파일로 돌아 글자가 더 선명하다. */
        const up = await compressImageForUpload(file);
        const upExt = up.ext || receiptExt(file);
        const upMime = up.mime || file.type || undefined;
        const path = receiptStoragePath(me.companyId, me.uid, { name: `receipt.${upExt}`, type: upMime });
        const { error: upErr } = await supabase.storage.from(EXPENSE_RECEIPT_BUCKET)
          .upload(path, up.blob, { upsert: false, contentType: upMime });
        if (upErr) throw new Error('영수증 사진을 올리지 못했어요: ' + (upErr.message || '저장소 오류'));
        receiptPath = path;
      }
      const siteName = siteId ? (sites.find((s) => s.id === siteId)?.name || null) : null;
      const common = {
        spent_on: date,
        category: cat,
        pay_method: pay,
        amount,
        site_id: siteId || null,
        site_name: siteName,
        memo: memo.trim().slice(0, EXPENSE_MEMO_MAX) || null,
        receipt_path: receiptPath,
      };
      if (editing) {
        const { data, error } = await supabase.from('expense_claims').update(common)
          .eq('id', editing.id).eq('user_id', me.uid).eq('status', 'pending').select('*').single();
        if (error) throw new Error(expenseDbError(error));
        const row = data as ExpenseClaim;
        if (file && editing.receipt_path && editing.receipt_path !== receiptPath) {
          try { await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).remove([editing.receipt_path]); } catch { /* 참고 */ }
        }
        setClaims((prev) => prev.map((c) => (c.id === row.id ? row : c)));
        setEditing(null);
        resetForm();
        toast.success('청구를 수정했어요.');
      } else {
        const { data, error } = await supabase.from('expense_claims').insert({
          ...common,
          company_id: me.companyId, user_id: me.uid, user_name: me.name, status: 'pending',
        }).select('*').single();
        if (error) throw new Error(expenseDbError(error));
        const row = data as ExpenseClaim;
        setClaims((prev) => [row, ...prev.filter((c) => c.id !== row.id)]);
        setLastNewId(row.id);
        if (row.spent_on.slice(0, 7) !== ym) setYm(row.spent_on.slice(0, 7));
        resetForm();
        toast.success('청구를 제출했어요 — 내역 맨 위에 ‘승인대기’로 올라갔어요.');
        window.setTimeout(() => {
          try {
            const el = listRef.current?.querySelector(`[data-id="${row.id}"]`) as HTMLElement | null;
            el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          } catch { /* noop */ }
        }, 60);
      }
    } catch (e: any) {
      const m = e && typeof e.message === 'string' && e.message ? e.message : '청구를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
      setErr(m);
      toast.error(m);
    } finally {
      setBusy(false);
    }
  };

  // ─── 렌더: 로딩 ───
  if (phase === 'loading') {
    return (
      <div className="lf-exp" data-exp="employee">
        <div className="exp-loading" role="status">불러오는 중…</div>
        <TabBar active="expense" />
      </div>
    );
  }

  // ─── 렌더: 꺼진 회사 안내 ───
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-exp" data-exp="employee">
        <main className="exp-center">
          <section className="card exp-notice" data-testid="exp-disabled">
            <span className="exp-notice-ic" aria-hidden="true"><ExpIcon name="receipt" size={26} /></span>
            <h1>현장 경비·영수증 청구는 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="exp-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘현장 경비·영수증’ 애드온을 켜면 팀원은 영수증 사진과 함께 경비를 청구하고,
              관리자는 승인·반려와 월별 정산을 할 수 있어요. 지금은 아무 데이터도 불러오거나 저장하지 않아요.
            </p>
            <button type="button" className="btn-soft" onClick={() => router.push(me?.role === 'admin' ? '/dashboard' : '/work')}>
              홈으로 돌아가기
            </button>
          </section>
        </main>
        <TabBar active="expense" />
      </div>
    );
  }

  const dateRange = claimDateRange(today);
  const formYm = ymLabel(ymOf(date) === thisYm ? thisYm : ymOf(date));
  const sumCards = [
    { cls: 's-total', k: 'total', ic: 'wallet' as const, lbl: '청구 합계', val: won(sums.total), sub: `${myMonth.length}건` },
    { cls: 's-ok', k: 'approved', ic: 'check' as const, lbl: '승인 완료', val: won(sums.appAmt), sub: `${sums.app.length}건` },
    { cls: 's-wait', k: 'pending', ic: 'clock' as const, lbl: '대기 중', val: won(sums.waitAmt), sub: `${sums.wait.length}건 · 승인대기` },
    { cls: 's-rej', k: 'rejected', ic: 'alert' as const, lbl: '반려', val: won(sums.rejAmt), sub: `${sums.rej.length}건` },
  ];

  const ocrFilled = ocr.phase === 'done' ? ocr.filled : null;
  const ocrTag = (k: keyof OcrFilled, label = '자동') => (ocrFilled && ocrFilled[k]
    ? <span className="ocr-tag" data-testid={`exp-ocr-tag-${k}`}>{label}</span>
    : null);

  const mCat = modal ? catOf(modal.category) : null;
  const mResult = !modal ? null : modal.status === 'approved' ? (
    <div className="m-result res-ok" data-testid="exp-modal-result">
      <ExpIcon name="check" size={16} />
      <span><b>승인 완료</b>{modal.decided_at ? ` · ${kstDateTime(modal.decided_at)}` : ''}</span>
    </div>
  ) : modal.status === 'rejected' ? (
    <div className="m-result res-rej" data-testid="exp-modal-result">
      <ExpIcon name="alert" size={16} />
      <span>
        <b>반려</b>{modal.decided_at ? ` · ${kstDateTime(modal.decided_at)}` : ''}
        <span className="sub">사유: {modal.reject_reason || '사유 없음'}</span>
      </span>
    </div>
  ) : (
    <div className="m-result res-wait" data-testid="exp-modal-result">
      <ExpIcon name="clock" size={16} />
      <span>관리자 승인을 기다리고 있어요.</span>
    </div>
  );

  return (
    <div className="lf-exp" data-exp="employee">
      <header className="topbar">
        <div className="topbar-in">
          <span className="brand">
            <PageTitleLogo size={30} className="brand-logo" />
            <span className="brand-name">LiftField</span>
          </span>
          <span className="brand-sep" aria-hidden="true" />
          <span className="brand-page">경비·영수증</span>
          <span className="addon-tag">ADD-ON</span>
          <div className="topbar-space" />
          <div className="user-chip">
            <span className="avatar av-sm" aria-hidden="true">{me.name.slice(0, 2) || '팀'}</span>
            <span className="user-txt">
              <b>{me.name || '팀원'}</b>
              <i>{[me.team, me.role === 'admin' ? '관리자' : '팀원'].filter(Boolean).join(' · ')}</i>
            </span>
          </div>
        </div>
      </header>

      <main className="emp-wrap">
        <div className="pg-head">
          <div>
            <p className="crumb">애드온 › 경비·영수증 (ADD-ON)</p>
            <h1 className="pg-title">현장 경비 청구</h1>
            <p className="pg-sub">영수증 사진 한 장이면 끝 — 제출하면 관리자 승인 대기로 올라가요.</p>
          </div>
          <span className="anchor-chip" data-testid="exp-today">
            <ExpIcon name="calendar" size={14} />
            <span>{dateFull(today)} 기준</span>
          </span>
        </div>

        <section className="sum-grid" aria-label={`${ymLabel(ym)} 내 청구 요약`} data-testid="exp-summary">
          {sumCards.map((c) => (
            <div key={c.cls} className={`card sum-card ${c.cls}`}>
              <span className="sum-ico"><ExpIcon name={c.ic} size={19} /></span>
              <span className="sum-txt">
                <span className="sum-lbl">{c.lbl}</span>
                <span className="sum-val" data-sum={c.k} data-testid={`exp-sum-${c.k}`}>{c.val}</span>
                <span className="sum-sub">{c.sub}</span>
              </span>
            </div>
          ))}
        </section>

        <div className="emp-grid">
          <section className="card form-card" aria-labelledby="formTitle">
            <h2 className="card-title" id="formTitle">
              <ExpIcon name="receipt" size={18} />
              {editing ? '청구 수정' : '새 영수증 청구'}
            </h2>
            <p className="card-title-sub">{formYm}분 · 오늘 {dateFull(today)}</p>
            {editing && (
              <div className="exp-edit-banner" data-testid="exp-edit-banner">
                <ExpIcon name="info" size={15} />
                <span>승인대기 청구를 수정하고 있어요. [수정 저장]을 누르면 같은 청구가 바뀌어요.</span>
              </div>
            )}

            <form id="claimForm" noValidate onSubmit={onSubmit}>
              <div className="field">
                <label className="field-lbl" htmlFor="fDate">
                  <span>날짜</span>
                  {ocrTag('date')}
                </label>
                <input
                  className={`input${errField === 'date' ? ' err' : ''}${ocrFilled && ocrFilled.date ? ' is-ocr' : ''}`}
                  type="date" id="fDate" ref={dateRef}
                  min={dateRange.min} max={dateRange.max} value={date}
                  data-testid="exp-date"
                  onChange={(e) => { setDate(e.target.value); markTouched('date'); clearErr(); }}
                />
              </div>

              <div className="field">
                <div className="field-lbl" id="lblCat"><span>항목</span>{ocrTag('cat', '자동 추천')}</div>
                <div className="opt-row" role="radiogroup" aria-labelledby="lblCat" data-testid="exp-cat-row">
                  {EXPENSE_CATEGORIES.map((c) => (
                    <button
                      key={c.key} type="button" className="opt-btn" role="radio"
                      aria-checked={cat === c.key} data-cat={c.key} data-testid={`exp-cat-${c.key}`}
                      onClick={() => { setCat(c.key); markTouched('cat'); clearErr(); }}
                    >
                      <ExpIcon name={c.icon} size={15} /><span>{c.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <div className="field-lbl" id="lblPay"><span>결제수단</span></div>
                <div className="opt-row" role="radiogroup" aria-labelledby="lblPay" data-testid="exp-pay-row">
                  {EXPENSE_PAY_METHODS.map((p) => (
                    <button
                      key={p.key} type="button" className="opt-btn" role="radio"
                      aria-checked={pay === p.key} data-pay={p.key} data-testid={`exp-pay-${p.key}`}
                      onClick={() => { setPay(p.key); clearErr(); }}
                    >
                      <span>{p.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label className="field-lbl" htmlFor="fAmount">
                  <span>금액</span>
                  {ocrTag('amount')}
                </label>
                <div className="amt-wrap">
                  <input
                    className={`input${errField === 'amount' ? ' err' : ''}${ocrFilled && ocrFilled.amount ? ' is-ocr' : ''}`}
                    type="text" inputMode="numeric" id="fAmount" ref={amountRef}
                    placeholder="0" autoComplete="off" value={amountStr}
                    data-testid="exp-amount"
                    onChange={(e) => {
                      const d = digitsOf(e.target.value);
                      setAmountStr(d ? num(Number(d)) : '');
                      markTouched('amount');
                      clearErr();
                    }}
                  />
                  <span className="suffix" aria-hidden="true">원</span>
                </div>
              </div>

              <div className="field">
                <label className="field-lbl" htmlFor="fSite">현장 연결 <span className="opt">선택</span></label>
                <select
                  className="input" id="fSite" value={siteId} data-testid="exp-site"
                  onChange={(e) => setSiteId(e.target.value)}
                >
                  <option value="">연결 안 함</option>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>

              <div className="field">
                <label className="field-lbl" htmlFor="fMemo">
                  <span>한 줄 메모</span>
                  <span className="fl-r">
                    <span className="cnt" data-testid="exp-memo-cnt">{memo.length}/{EXPENSE_MEMO_MAX}</span>
                  </span>
                </label>
                <input
                  className="input" type="text" id="fMemo" maxLength={EXPENSE_MEMO_MAX}
                  placeholder="예: 아울렛 현장 방문 주차" autoComplete="off" value={memo}
                  data-testid="exp-memo"
                  onChange={(e) => { setMemo(e.target.value.slice(0, EXPENSE_MEMO_MAX)); }}
                />
              </div>

              <div className="attach">
                <div className="field-lbl">
                  <span>영수증 사진</span>
                  <span className="opt">필수 · jpg·png·webp·heic · 10MB 이하</span>
                </div>
                <div data-testid="exp-receipt-box">
                  <input
                    ref={fileRef} className="exp-file-input" type="file" accept="image/*"
                    aria-label="영수증 사진 파일 선택" data-testid="exp-file-input"
                    onChange={onPickFile}
                  />
                  {hasReceipt ? (
                    <div className="rc-preview" data-testid="exp-receipt-preview">
                      {previewUrl ? (
                        <img className="rc-thumb" alt="영수증 사진 미리보기" src={previewUrl} data-testid="exp-receipt-thumb" />
                      ) : (
                        <span className="rc-thumb rc-thumb-ph" aria-hidden="true"><ExpIcon name="receipt" size={22} /></span>
                      )}
                      <div className="rc-meta">
                        <span className="rc-state-tag"><ExpIcon name="check" size={13} />영수증 사진 첨부됨</span>
                        <span className="rc-name" data-testid="exp-receipt-name">{file ? file.name : '기존 영수증 사진'}</span>
                        <span className="rc-file">
                          {file ? `${Math.max(1, Math.round(file.size / 1024))}KB · ${file.type || 'image'}` : '새 사진을 고르면 이 영수증이 바뀌어요'}
                        </span>
                        <div className="rc-btns">
                          <button type="button" className="rc-mini" onClick={openPicker} data-testid="exp-receipt-change">
                            <ExpIcon name="image" size={13} />다른 사진
                          </button>
                          <button type="button" className="rc-mini" onClick={removeReceipt} data-testid="exp-receipt-remove">
                            <ExpIcon name="close" size={13} />빼기
                          </button>
                          {file && ocr.phase === 'idle' && (
                            <button type="button" className="rc-mini rc-mini-ocr" onClick={() => { startOcr(file); }} data-testid="exp-ocr-start">
                              <ExpIcon name="receipt" size={13} />영수증 자동 스캔
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button type="button" className="rc-empty" onClick={openPicker} data-testid="exp-receipt-attach">
                      <ExpIcon name="image" size={22} />
                      <span>
                        <b>영수증 사진 첨부</b>
                        <span>카메라·앨범에서 영수증 사진을 골라 주세요</span>
                      </span>
                    </button>
                  )}

                  {file && ocr.phase !== 'idle' && (
                    <div className={`ocr-box is-${ocr.phase}`} data-testid="exp-ocr-panel" data-ocr-phase={ocr.phase} aria-live="polite">
                      {ocr.phase === 'loading' && (
                        <>
                          <div className="ocr-row" role="status" data-testid="exp-ocr-status">
                            <span className="ocr-spin" aria-hidden="true" />
                            <span className="ocr-txt">
                              <b>영수증 읽는 중… {ocr.pct}%</b>
                              <i>{ocr.label} · 취소하고 직접 입력해도 돼요</i>
                            </span>
                            <button type="button" className="rc-mini" onClick={cancelOcr} data-testid="exp-ocr-cancel">취소</button>
                          </div>
                          <div className="ocr-bar" aria-hidden="true"><span style={{ width: `${Math.max(6, ocr.pct)}%` }} /></div>
                        </>
                      )}
                      {ocr.phase === 'done' && (
                        <>
                          <div className="ocr-row" role="status" data-testid="exp-ocr-done">
                            <span className="ocr-ic ok" aria-hidden="true"><ExpIcon name="check" size={13} /></span>
                            <span className="ocr-txt">
                              <b data-testid="exp-ocr-hint">
                                {ocr.kept
                                  ? '영수증에서 글자를 읽었어요 — 이미 입력한 칸은 그대로 두었어요'
                                  : '금액·날짜를 채웠어요 — 한 번 확인해 주세요'}
                              </b>
                              <i>사진은 서버로 보내지 않고 이 기기에서만 읽었어요</i>
                            </span>
                            {file && (
                              <button type="button" className="rc-mini" onClick={() => { startOcr(file); }} data-testid="exp-ocr-rescan">다시 스캔</button>
                            )}
                          </div>
                          {(ocr.info.time || ocr.info.cardNumber || ocr.info.shop) && (
                            <div className="ocr-chips" data-testid="exp-ocr-chips">
                              {ocr.info.time && (
                                <span className="ocr-chip" data-testid="exp-ocr-chip-time"><i>시간</i><b>{ocr.info.time}</b></span>
                              )}
                              {ocr.info.cardNumber && (
                                <span className="ocr-chip" data-testid="exp-ocr-chip-card"><i>카드번호</i><b>{ocr.info.cardNumber}</b></span>
                              )}
                              {ocr.info.shop && (
                                <span className="ocr-chip" data-testid="exp-ocr-chip-shop"><i>가게명</i><b>{ocr.info.shop}</b></span>
                              )}
                              {ocr.info.shop && !memo && (
                                <button
                                  type="button" className="ocr-chip-add"
                                  onClick={() => { setMemo((ocr.info.shop || '').slice(0, EXPENSE_MEMO_MAX)); }}
                                  data-testid="exp-ocr-shop-to-memo"
                                >가게명 메모에 넣기</button>
                              )}
                            </div>
                          )}
                        </>
                      )}
                      {ocr.phase === 'fail' && (
                        <div className="ocr-row" role="status" data-testid="exp-ocr-fail">
                          <span className="ocr-ic warn" aria-hidden="true"><ExpIcon name="alert" size={13} /></span>
                          <span className="ocr-txt">
                            <b>{ocr.reason === 'empty' ? '영수증 글자를 읽지 못했어요' : '영수증을 자동으로 읽지 못했어요'}</b>
                            <i>그대로 직접 입력해 주세요 — 사진 첨부는 그대로라 제출에 문제없어요</i>
                          </span>
                          {file && (
                            <button type="button" className="rc-mini" onClick={() => { startOcr(file); }} data-testid="exp-ocr-rescan">다시 스캔</button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <p className="ocr-privacy" data-testid="exp-ocr-privacy">
                  <ExpIcon name="info" size={12} />
                  <span>영수증 글자는 이 기기 브라우저에서만 읽어요 · 사진은 서버로 보내지 않아요 (무료 · 횟수 제한 없음)</span>
                </p>
              </div>

              {err && (
                <div className="form-err" role="alert" data-testid="exp-form-err">
                  <ExpIcon name="alert" size={15} /><span>{err}</span>
                </div>
              )}

              <button type="submit" className="btn-submit" data-testid="exp-submit" disabled={busy}>
                <ExpIcon name="check" size={18} />
                {busy ? (editing ? '수정 저장 중…' : '제출 중…') : editing ? '수정 저장' : '청구 제출'}
              </button>
              <div className="form-foot">
                <span className="hint">
                  {editing ? '승인대기 상태일 때만 수정할 수 있어요.' : '제출 즉시 내역 맨 위에 ‘승인대기’로 올라가요.'}
                </span>
                {editing ? (
                  <button type="button" className="link-btn" data-testid="exp-edit-cancel" onClick={cancelEdit} disabled={busy}>
                    수정 취소
                  </button>
                ) : null}
              </div>
            </form>
          </section>

          <section className="card list-card" aria-labelledby="listTitle">
            <div className="list-head">
              <h2 className="card-title" id="listTitle"><ExpIcon name="files" size={18} />내 청구 내역</h2>
              <span className="list-count" data-testid="exp-list-count">{listCountTxt}</span>
            </div>
            <div className="mon-nav" style={{ marginTop: 8 }}>
              <button type="button" className="mon-btn" aria-label="이전 달" data-testid="exp-list-prev" onClick={() => setYm(ymAdd(ym, -1))}>
                <ExpIcon name="chevL" size={15} />
              </button>
              <span className="mon-lbl" data-testid="exp-list-month">{ymLabel(ym)}</span>
              <button type="button" className="mon-btn" aria-label="다음 달" data-testid="exp-list-next" onClick={() => setYm(ymAdd(ym, 1))}>
                <ExpIcon name="chevR" size={15} />
              </button>
              {ym !== thisYm && (
                <button type="button" className="mon-now" data-testid="exp-list-now" onClick={() => setYm(thisYm)}>이번 달</button>
              )}
            </div>

            <div className="my-list" data-testid="exp-my-list" ref={listRef}>
              {myMonth.length === 0 ? (
                <div className="empty" data-testid="exp-list-empty">
                  <ExpIcon name="receipt" size={30} />
                  <div className="empty-title">{ymLabel(ym)}에는 청구가 없어요</div>
                  <div className="empty-sub">왼쪽(또는 아래)에서 영수증 사진과 함께 첫 청구를 올려 보세요.</div>
                </div>
              ) : myMonth.map((c) => {
                const cc = catOf(c.category);
                const isNew = c.id === lastNewId;
                return (
                  <button
                    key={c.id} type="button" className={`my-item${isNew ? ' is-new' : ''}`}
                    data-id={c.id} data-testid={`exp-item-${c.id}`} data-status={c.status}
                    aria-label={`${cc.label} ${won(c.amount)} ${c.status} — 영수증 보기`}
                    onClick={() => { setModal(c); }}
                  >
                    <span className={`mi-ico cat-${cc.key}`}><ExpIcon name={cc.icon} size={18} /></span>
                    <span className="mi-main">
                      <span className="mi-top">
                        <b className="mi-cat">{cc.label}</b>
                        <span className="mi-date">{dateShort(c.spent_on)}</span>
                      </span>
                      {c.memo ? <span className="mi-memo">{c.memo}</span> : null}
                      <span className="mi-meta">
                        <PayPill pay={c.pay_method} />
                        {c.site_name ? <span className="mi-site"><ExpIcon name="building" size={12} />{c.site_name}</span> : null}
                      </span>
                      {c.status === 'rejected' && c.reject_reason ? (
                        <span className="mi-reason"><ExpIcon name="alert" size={13} /><span>반려 사유: {c.reject_reason}</span></span>
                      ) : null}
                    </span>
                    <span className="mi-right">
                      <b className="mi-amt">{won(c.amount)}</b>
                      <StatusBadge status={c.status} />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <p className="mock-note">
          승인대기 중인 청구는 내역을 눌러 수정하거나 취소할 수 있어요. 영수증 사진은 회사·본인만 볼 수 있는 비공개 저장소에 보관돼요.
        </p>
      </main>

      {modal && mCat && (
        <ExpModal
          kicker={`내 청구 영수증 · ${mCat.label}`}
          title={modal.memo || `${mCat.label} ${won(modal.amount)}`}
          onClose={() => setModal(null)}
          busy={busy}
          testId="exp-modal"
        >
          <div className="m-grid">
            <div className="m-receipt">
              {img.loading ? (
                <div className="exp-img-ph" data-testid="exp-img-loading">
                  <ExpIcon name="image" size={30} /><span>영수증 사진을 불러오는 중…</span>
                </div>
              ) : img.url ? (
                <img className="exp-img" data-testid="exp-modal-img" alt="영수증 사진 확대" src={img.url} />
              ) : (
                <div className="exp-img-ph" data-testid="exp-img-error">
                  <ExpIcon name="alert" size={30} /><span>{img.err || '영수증 사진을 불러오지 못했어요.'}</span>
                </div>
              )}
              <span className="rc-cap">영수증 사진 · 비공개 보관 (회사·본인만 보기)</span>
            </div>
            <div className="m-info">
              <div className="m-amt-row">
                <b className="m-amt" data-testid="exp-modal-amt">{won(modal.amount)}</b>
                <span data-testid="exp-modal-badge"><StatusBadge status={modal.status} /></span>
              </div>
              <KvGrid items={[
                ['날짜', <>{modal.spent_on} <span className="sub">({dateKo(modal.spent_on)})</span></>],
                ['항목', <CatChip key="c" cat={modal.category} />],
                ['결제수단', <PayPill key="p" pay={modal.pay_method} />],
                ['현장', modal.site_name ? <>{modal.site_name}</> : <span className="sub">연결 안 함</span>],
                ['메모', modal.memo ? <>{modal.memo}</> : <span className="sub">없음</span>],
                ['제출', <>{kstDateTime(modal.created_at)} <span className="sub">· {modal.user_name || me.name}</span></>],
              ]} />
              {mResult}
              <div className="m-foot">
                {modal.status === 'pending' && (
                  <>
                    <button type="button" className="btn-soft" data-testid="exp-modal-edit" disabled={busy} onClick={() => startEdit(modal)}>
                      수정
                    </button>
                    <button type="button" className="btn-soft is-danger" data-testid="exp-modal-cancel" disabled={busy} onClick={onCancelClaim}>
                      청구 취소
                    </button>
                  </>
                )}
                <button type="button" className="btn-soft" data-testid="exp-modal-close" disabled={busy} onClick={() => setModal(null)}>
                  닫기
                </button>
              </div>
            </div>
          </div>
        </ExpModal>
      )}
      <TabBar active="expense" />
    </div>
  );
}
