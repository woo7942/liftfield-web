'use client';

// app/tbm/page.tsx
// ─────────────────────────────────────────────────────────────
// 안전교육 · TBM 일지 + 서명 애드온 — 팀원용 (/tbm)
//   · 회사 스위치 companies.feature_flags.addons.tbm === true 일 때만 동작 (기본 OFF)
//     OFF 인 회사가 URL 로 직접 열면 안내 화면만 보여 주고 데이터 조회·쓰기를 하지 않는다
//   · 기본 정보(날짜·작업팀명 자유 입력(선택)+빠른 선택 칩·현장·작업 내용 한 줄 48자) → 안전 체크리스트 5항목 원탭 → 현장 사진 1~2장
//     → 작업자 선택(회사 전체 직원 검색·다중 선택 · 상단 선택 요약 칩 X 제거 · 팀명과 독립)
//     → 참석자 손글씨 서명 패드(마우스·터치 캔버스 · 지우기 · 이름 직접 추가) → 제출
//   · 미입력/미체크/사진 없음/서명 누락이면 어디가 비었는지 토스트 + 섹션 붉은 펄스로 제출 차단(이름 명시)
//   · 제출: 사진·서명 PNG 를 비공개 버킷 tbm-assets({회사}/{본인}/{uuid}.{png|jpg})에 올리고
//           tbm_logs 1행 + tbm_signatures 참석자 수만큼 INSERT (RLS: 본인 · 애드온 ON 회사만)
//   · 사이드: 작성 현황 4조건 + 최근 제출 기록(서명 썸네일 = 서명 URL 600초)
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import TabBar from '@/components/TabBar';
import PageTitleLogo from '@/components/PageTitleLogo';
import { useToast } from '@/components/ui/UiFeedbackProvider';
import { normalizeFeatureFlags } from '@/lib/featureFlags';
import {
  TBM_ATTENDEE_MAX, TBM_BUCKET, TBM_CHECK_ITEMS, TBM_CONTENT_MAX, TBM_NAME_MAX, TBM_PHOTO_MAX, TBM_TEAM_MAX,
  TBM_SIGNED_URL_TTL, allChecked, checkedCount, dateShort, deriveStatus, emptyChecks, kstDateStr, kstHHmm,
  photoExt, photoPathsOf, signedCountOf, sortSignatures, statusOf, tbmAssetPath, tbmDbError, tbmQuickTeams, validatePhotoFile,
  ymLabel, ymOf,
  type TbmChecks, type TbmLog, type TbmSignature,
} from '@/lib/tbm';
import { TbmIcon, TbmStatusBadge } from '@/components/tbm/parts';
import SignaturePad, { type SignaturePadHandle } from '@/components/tbm/SignaturePad';
import { compressImageForUpload } from '@/lib/docs-image';

interface Me { uid: string; name: string; team: string; role: string; companyId: string }
interface Member { id: string; name: string; team: string; role: string }
interface SiteOpt { id: string; name: string }
interface Att { id: string; name: string; role: string; team: string; fixed: boolean; signed: boolean }
interface PhotoItem { id: string; file: File; url: string }
interface RecentRow {
  log: TbmLog;
  sigs: TbmSignature[];
  status: 'done' | 'unsig' | 'nophoto';
  thumbs: string[];
  time: string;
}

export default function TbmPage() {
  const router = useRouter();
  const toast = useToast();

  const [phase, setPhase] = useState<'loading' | 'noflag' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]);
  const [sites, setSites] = useState<SiteOpt[]>([]);

  const today = kstDateStr(new Date());
  const thisYm = ymOf(today);

  // ─── 폼 상태 ───
  const [date, setDate] = useState(today);
  const [team, setTeam] = useState('');      // 작업팀명 — 자유 입력 · 선택(비워도 제출 가능 · 빈 문자열로 저장)
  const [empQuery, setEmpQuery] = useState(''); // 작업자 검색어 (이름·소속 팀)
  const [siteId, setSiteId] = useState('');
  const [work, setWork] = useState('');
  const [checks, setChecks] = useState<TbmChecks>(emptyChecks);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [atts, setAtts] = useState<Att[]>([]);
  const [submitted, setSubmitted] = useState<{ id: string; time: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [flashId, setFlashId] = useState<string | null>(null);

  // ─── 최근 제출 기록 ───
  const [recent, setRecent] = useState<RecentRow[]>([]);

  const padsRef = useRef<Map<string, SignaturePadHandle | null>>(new Map());
  const fileRef = useRef<HTMLInputElement | null>(null);
  const workRef = useRef<HTMLInputElement | null>(null);
  const attListRef = useRef<HTMLDivElement | null>(null);
  const attSeq = useRef(0);
  const photoItemSeq = useRef(0);
  const flashTimer = useRef<number | null>(null);
  const photosRef = useRef<PhotoItem[]>([]);
  photosRef.current = photos;

  const flash = useCallback((id: string) => {
    setFlashId(id);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashId(null), 1200);
    try {
      const el = document.getElementById(id);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch { /* noop */ }
  }, []);

  /** 작성자(본인) 참석자 1명 — 초기 선택값 (미서명). 다른 작업자는 회사 전체 직원 목록에서 직접 고른다 */
  const selfAtt = useCallback((my: Me, roster?: Member[]): Att => {
    const m = roster?.find((x) => x.id === my.uid);
    return {
      id: `u-${my.uid}`,
      name: m?.name || my.name || '작성자',
      role: (m?.role || my.role) === 'admin' ? '관리자' : '팀원',
      team: (m?.team ?? my.team) || '',
      fixed: true,
      signed: false,
    };
  }, []);

  const loadRecent = useCallback(async (info: Me) => {
    const { data, error } = await supabase.from('tbm_logs').select('*')
      .eq('company_id', info.companyId).eq('writer_id', info.uid)
      .order('work_date', { ascending: false }).order('created_at', { ascending: false })
      .limit(8);
    if (error) { console.warn('[tbm] 최근 기록 조회 실패', error); return; }
    const logs = (data || []) as TbmLog[];
    const ids = logs.map((l) => l.id);
    let sigs: TbmSignature[] = [];
    if (ids.length) {
      const r = await supabase.from('tbm_signatures').select('*').eq('company_id', info.companyId).in('log_id', ids);
      sigs = (r.data || []) as TbmSignature[];
    }
    const thumbMap: Record<string, string> = {};
    const paths: string[] = [];
    for (const l of logs.slice(0, 4)) {
      const s = sortSignatures(sigs.filter((x) => x.log_id === l.id))
        .filter((x) => x.signed && x.signature_path).slice(0, 2);
      for (const x of s) if (x.signature_path) paths.push(x.signature_path);
    }
    if (paths.length) {
      try {
        const { data: signed } = await supabase.storage.from(TBM_BUCKET).createSignedUrls(paths, TBM_SIGNED_URL_TTL);
        for (const s of (signed || []) as any[]) {
          if (s && s.path && s.signedUrl) thumbMap[s.path] = s.signedUrl;
        }
      } catch { /* 썸네일 실패는 목록을 막지 않는다 */ }
    }
    const rows: RecentRow[] = logs.map((l) => {
      const ls = sortSignatures(sigs.filter((x) => x.log_id === l.id));
      return {
        log: l,
        sigs: ls,
        status: deriveStatus(l, ls),
        thumbs: ls.filter((x) => x.signed && x.signature_path && thumbMap[x.signature_path!])
          .slice(0, 2).map((x) => thumbMap[x.signature_path!]),
        time: kstHHmm(l.created_at),
      };
    });
    setRecent(rows);
  }, []);

  // 인증 + 회사 스위치(addons.tbm) 확인 + 기초 데이터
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
        on = normalizeFeatureFlags((co as any)?.feature_flags).addons.tbm === true;
      } catch { on = false; }
      const info: Me = {
        uid, name: u.name || '', team: u.team || '', role: u.role || 'member',
        companyId: String(u.company_id),
      };
      setMe(info);
      if (!on) { setPhase('noflag'); return; }

      const [uRes, tRes, sRes] = await Promise.all([
        supabase.from('users').select('id, name, team, role, super_admin, account_type').eq('company_id', info.companyId),
        supabase.from('teams').select('name').eq('company_id', info.companyId),
        supabase.from('sites').select('id, name, site_name').eq('company_id', info.companyId),
      ]);
      const mem: Member[] = ((uRes.data || []) as any[])
        .filter((x) => x && x.super_admin !== true && x.account_type !== 'personal')
        .map((x) => ({ id: String(x.id), name: String(x.name || ''), team: String(x.team || ''), role: String(x.role || 'member') }));
      const listed = ((tRes.data || []) as any[]).map((t) => String(t.name || '')).filter(Boolean);
      const present = new Set(mem.map((m) => m.team).filter(Boolean));
      const teams: string[] = [];
      for (const t of listed) if (!teams.includes(t)) teams.push(t);
      for (const m of mem) if (m.team && !teams.includes(m.team)) teams.push(m.team);
      if (info.team && !teams.includes(info.team)) teams.unshift(info.team);
      const sl: SiteOpt[] = ((sRes.data || []) as any[])
        .map((r) => ({ id: String(r.id), name: String(r.name || r.site_name || '').trim() }))
        .filter((r) => r.id && r.name)
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      setMembers(mem);
      setTeamNames(teams);
      setSites(sl);
      setTeam('');   // 작업팀명은 선택 입력 — 비운 채로도 제출할 수 있다
      setSiteId(sl[0]?.id || '');
      setAtts([selfAtt(info, mem)]);
      setPhase('ready');
      await loadRecent(info);
    });
    return () => { subscription.unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 미리보기 object URL 정리
  useEffect(() => () => {
    photosRef.current.forEach((p) => { try { URL.revokeObjectURL(p.url); } catch { /* noop */ } });
  }, []);

  const checkN = checkedCount(checks);
  const signedN = atts.filter((a) => a.signed).length;
  const attTotal = atts.length;
  const allSigned = attTotal > 0 && signedN === attTotal;
  const workOk = work.trim().length >= 2;

  const progressItems = [
    { ok: workOk, html: <>작업 내용 {workOk ? '입력됨' : '입력 필요'}</> },
    { ok: checkN === 5, html: <>안전 체크리스트 <b>{checkN} / 5</b></> },
    { ok: photos.length >= 1, html: <>현장 사진 <b>{photos.length}장</b></> },
    { ok: allSigned, html: <>참석자 서명 <b>{signedN} / {attTotal}</b></> },
  ];

  const toggleCheck = (id: string) => {
    if (submitted) return;
    setChecks((c) => ({ ...c, [id]: !c[id as keyof TbmChecks] }));
  };

  const toggleAllChecks = () => {
    if (submitted) return;
    const all = checkN === 5;
    setChecks({ ppe: !all, loto: !all, fall: !all, zone: !all, share: !all });
  };

  // ─── 작업팀명(자유 입력 · 빠른 선택 칩) / 작업자(회사 전체 직원 다중 선택) ───
  // 94단계 — 회사 고정 팀 이름 칩 제거: 이 회사의 실제 팀 목록(teams · 팀원 소속 · 내 팀)만 칩으로 보여 준다.
  //          회사에 팀이 없으면 빈 배열 → 빠른 선택 칸 자체를 숨기고 자유 입력만 남긴다.
  const teamQuick = useMemo(() => tbmQuickTeams(teamNames), [teamNames]);

  /** 빠른 선택 칩 — 작업팀명 입력 칸만 채운다. 작업자 선택은 건드리지 않는다(독립) */
  const pickTeamName = (name: string) => {
    if (submitted) return;
    setTeam(name.slice(0, TBM_TEAM_MAX));
    toast.info(`작업팀명을 ‘${name}’(으)로 채웠어요 — 직접 고쳐 써도 돼요`);
  };

  // 회사 전체 직원 — 내 팀 먼저 → 팀 순서 → 이름 가나다
  const empList = useMemo(() => {
    const teamIdx = (t: string) => { const i = teamNames.indexOf(t); return i < 0 ? 999 : i; };
    const all = [...members].sort((a, b) => teamIdx(a.team) - teamIdx(b.team) || (a.name || '').localeCompare(b.name || '', 'ko'));
    const q = empQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter((m) => (m.name || '').toLowerCase().includes(q) || (m.team || '').toLowerCase().includes(q));
  }, [members, teamNames, empQuery]);

  // 선택된 직원(접두 u-) = atts 중 fixed — 칩 · 직원 목록 · 서명 패드가 모두 같은 atts 하나를 본다
  const chosenIds = useMemo(() => new Set(atts.filter((a) => a.fixed).map((a) => a.id)), [atts]);

  const toggleEmployee = (m: Member) => {
    if (submitted) return;
    const aid = `u-${m.id}`;
    if (atts.some((a) => a.id === aid)) { removeAttendee(aid); return; }
    if (atts.length >= TBM_ATTENDEE_MAX) { toast.info(`참석자는 최대 ${TBM_ATTENDEE_MAX}명까지 선택할 수 있어요.`); return; }
    setAtts((prev) => [...prev, {
      id: aid, name: m.name || '이름 없음', role: m.role === 'admin' ? '관리자' : '팀원',
      team: m.team || '', fixed: true, signed: false,
    }]);
    toast.success(`${m.name || '직원'} 님을 작업자로 추가했어요 — 아래 서명 패드에 서명받으세요`);
  };

  const openPicker = () => { if (!submitted) fileRef.current?.click(); };

  const onPickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0] ? e.target.files[0] : null;
    e.target.value = '';
    if (!f || submitted) return;
    if (photos.length >= TBM_PHOTO_MAX) { toast.info('현장 사진은 최대 2장까지 첨부할 수 있어요.'); return; }
    const msg = validatePhotoFile(f);
    if (msg) { toast.error(msg); return; }
    const item: PhotoItem = { id: `p${++photoItemSeq.current}`, file: f, url: URL.createObjectURL(f) };
    setPhotos((prev) => [...prev, item].slice(0, TBM_PHOTO_MAX));
    toast.success(`현장 사진 1장 추가 (${Math.min(photos.length + 1, TBM_PHOTO_MAX)}/${TBM_PHOTO_MAX})`);
  };

  const removePhoto = (id: string) => {
    if (submitted) return;
    setPhotos((prev) => {
      const tgt = prev.find((p) => p.id === id);
      if (tgt) { try { URL.revokeObjectURL(tgt.url); } catch { /* noop */ } }
      const next = prev.filter((p) => p.id !== id);
      toast.info(`현장 사진을 삭제했어요 (${next.length}장 남음)`);
      return next;
    });
  };

  const onSignedChange = useCallback((attId: string, signed: boolean) => {
    setAtts((prev) => prev.map((a) => (a.id === attId ? { ...a, signed } : a)));
  }, []);

  const addAttendee = () => {
    if (submitted) return;
    if (atts.length >= TBM_ATTENDEE_MAX) { toast.info(`참석자는 최대 ${TBM_ATTENDEE_MAX}명까지 추가할 수 있어요.`); return; }
    const id = `a-${++attSeq.current}-${Date.now().toString(36)}`;
    setAtts((prev) => [...prev, { id, name: '', role: '팀원 · 추가', team: '', fixed: false, signed: false }]);
    toast.info('참석자 칸을 추가했어요 — 이름을 입력하고 서명을 받으세요');
    window.setTimeout(() => {
      try {
        const inp = attListRef.current?.querySelector(`.att[data-att="${id}"] .att-name-in`) as HTMLInputElement | null;
        inp?.focus();
      } catch { /* noop */ }
    }, 40);
  };

  const renameAttendee = (id: string, name: string) => {
    setAtts((prev) => prev.map((a) => (a.id === id ? { ...a, name: name.slice(0, TBM_NAME_MAX) } : a)));
  };

  /** 참석자 빼기 — 직원 선택 해제(목록 토글·요약 칩 X)와 직접 추가한 참석자 삭제 모두 여기로 모인다 */
  const removeAttendee = (id: string) => {
    if (submitted) return;
    const tgt = atts.find((a) => a.id === id);
    if (!tgt) return;
    padsRef.current.delete(id);
    setAtts((prev) => prev.filter((a) => a.id !== id));
    if (tgt.fixed) toast.info(`‘${tgt.name || '작업자'}’ 님을 작업자에서 뺐어요 — 서명 패드도 함께 정리했어요`);
    else toast.info(`참석자 ‘${tgt.name || '이름 없음'}’을(를) 뺐어요`);
  };

  const clearSignature = (att: Att) => {
    if (submitted) return;
    const pad = padsRef.current.get(att.id);
    if (pad) { pad.clear(); }
    setAtts((prev) => prev.map((a) => (a.id === att.id ? { ...a, signed: false } : a)));
    toast.info(`${att.name || '참석자'} 서명을 지웠어요 — 다시 서명해 주세요`);
  };

  const resetForm = () => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    setFlashId(null);
    photosRef.current.forEach((p) => { try { URL.revokeObjectURL(p.url); } catch { /* noop */ } });
    setPhotos([]);
    setWork('');
    setChecks(emptyChecks());
    setDate(today);
    setSubmitted(null);
    setBusy(false);
    setEmpQuery('');
    if (me) {
      setTeam('');   // 작업팀명은 선택 입력 — 새 일지에서도 비운 상태로 시작
      setAtts([selfAtt(me, members)]);
      padsRef.current.clear();
      loadRecent(me);
    }
    toast.info('새 TBM 일지를 작성할 수 있게 처음 상태로 되돌렸어요');
  };

  const onSubmit = async () => {
    if (submitted || busy || !me) return;
    if (!workOk) {
      toast.error('작업 내용을 한 줄 입력해 주세요 — 예: 교하대원효성 905동 도어 롤러 교체');
      flash('secInfo');
      try { workRef.current?.focus(); } catch { /* noop */ }
      return;
    }
    if (checkN < 5) {
      toast.error(`안전 체크리스트 ${5 - checkN}개 항목이 아직 확인되지 않았어요`);
      flash('secChk');
      return;
    }
    if (photos.length === 0) {
      toast.error('현장 사진을 1장 이상 첨부해 주세요');
      flash('secPhoto');
      return;
    }
    if (atts.length === 0) {
      toast.error('작업자(참석자)를 1명 이상 선택해 주세요 — 회사 전체 직원에서 작업자를 눌러 추가하세요');
      flash('secSig');
      return;
    }
    const blank = atts.filter((a) => !a.name || !a.name.trim());
    if (blank.length) {
      toast.error('추가한 참석자의 이름을 입력해 주세요');
      flash('secSig');
      try {
        const inp = attListRef.current?.querySelector('.att-name-in') as HTMLInputElement | null;
        inp?.focus();
      } catch { /* noop */ }
      return;
    }
    const uns = atts.filter((a) => !a.signed);
    if (uns.length) {
      toast.error(`서명하지 않은 참석자 ${uns.length}명 — ${uns.map((a) => a.name).join(', ')} 서명 패드에 서명해 주세요`);
      flash('secSig');
      return;
    }

    setBusy(true);
    const uploaded: string[] = [];
    try {
      // 1) 현장 사진 업로드 (비공개 버킷 tbm-assets)
      //    99단계 — 공용 사진 압축(lib/docs-image.ts compressImageForUpload: 긴 변 1280px · WebP 우선/JPEG 0.78 · EXIF 회전 ·
      //    ≤250KB 통과 · 실패 시 원본 fallback)을 거쳐 올린다. 서명 PNG(캔버스)는 그대로 둔다.
      const photoPaths: string[] = [];
      for (const p of photos) {
        const up = await compressImageForUpload(p.file);
        const path = tbmAssetPath(me.companyId, me.uid, up.ext || photoExt(p.file), 'photo-');
        const { error: upErr } = await supabase.storage.from(TBM_BUCKET)
          .upload(path, up.blob, { upsert: false, contentType: up.mime || p.file.type || undefined });
        if (upErr) throw new Error('현장 사진을 올리지 못했어요: ' + (upErr.message || '저장소 오류'));
        uploaded.push(path);
        photoPaths.push(path);
      }
      // 2) 참석자 서명 PNG 업로드
      const sigPaths: string[] = [];
      for (const a of atts) {
        const pad = padsRef.current.get(a.id);
        const blob = pad ? await pad.toBlob() : null;
        if (!blob) throw new Error(`${a.name} 서명 이미지를 만들지 못했어요. 서명 패드를 다시 그려 주세요.`);
        const path = tbmAssetPath(me.companyId, me.uid, 'png', 'sig-');
        const { error: upErr } = await supabase.storage.from(TBM_BUCKET)
          .upload(path, blob, { upsert: false, contentType: 'image/png' });
        if (upErr) throw new Error(`${a.name} 서명을 올리지 못했어요: ` + (upErr.message || '저장소 오류'));
        uploaded.push(path);
        sigPaths.push(path);
      }
      // 3) TBM 일지 1행
      const siteName = siteId ? (sites.find((s) => s.id === siteId)?.name || null) : null;
      const { data: logRow, error: logErr } = await supabase.from('tbm_logs').insert({
        company_id: me.companyId,
        writer_id: me.uid,
        writer_name: me.name,
        team: team.trim().slice(0, TBM_TEAM_MAX),
        site_id: siteId || null,
        site_name: siteName,
        work_date: date,
        content: work.trim().slice(0, TBM_CONTENT_MAX),
        checks: { ppe: true, loto: true, fall: true, zone: true, share: true },
        photo_paths: photoPaths,
        status: 'done',
      }).select('*').single();
      if (logErr) throw new Error(tbmDbError(logErr));
      const log = logRow as TbmLog;

      // 4) 참석자 서명 행 (전원 서명 완료 상태로만 INSERT)
      const signedAt = new Date().toISOString();
      const sigRows = atts.map((a, i) => ({
        log_id: log.id,
        company_id: me.companyId,
        attendee_name: a.name.trim().slice(0, TBM_NAME_MAX),
        attendee_role: a.fixed ? a.role : '팀원',
        sort_order: i,
        signed: true,
        signature_path: sigPaths[i],
        signed_at: signedAt,
      }));
      const { data: sigData, error: sigErr } = await supabase.from('tbm_signatures').insert(sigRows).select('*');
      if (sigErr) throw new Error(tbmDbError(sigErr));
      const savedSigs = ((sigData || []) as TbmSignature[]);

      const now = new Date();
      const hm = kstHHmm(now.toISOString());
      setSubmitted({ id: log.id, time: hm });

      // 방금 올린 서명 PNG → 최근 기록 썸네일 (object URL)
      const thumbs: string[] = [];
      for (let i = 0; i < Math.min(2, atts.length); i++) {
        const pad = padsRef.current.get(atts[i].id);
        // padsRef 는 그대로 있으므로 blob 을 다시 만들어 썸네일로
        const b = pad ? await pad.toBlob() : null;
        if (b) thumbs.push(URL.createObjectURL(b));
      }
      const newSigs: TbmSignature[] = savedSigs.length ? sortSignatures(savedSigs) : atts.map((a, i) => ({
        id: `local-${i}`, log_id: log.id, company_id: me.companyId, attendee_name: a.name,
        attendee_role: a.role, sort_order: i, signed: true, signature_path: sigPaths[i], signed_at: signedAt, created_at: signedAt,
      }));
      const newRow: RecentRow = {
        log, sigs: newSigs, status: 'done', thumbs, time: hm,
      };
      setRecent((prev) => [newRow, ...prev.filter((r) => r.log.id !== log.id)].slice(0, 8));
      toast.success(`TBM 일지 제출 완료 — 체크 5/5 · 사진 ${photos.length}장 · 서명 ${atts.length}/${atts.length}`);
      // 나머지 서명 썸네일(3번째 이후)까지 필요하면 서버 서명 URL 로 다시 불러온다
      if (me) window.setTimeout(() => { loadRecent(me); }, 1200);
    } catch (e: any) {
      const m = e && typeof e.message === 'string' && e.message ? e.message : 'TBM 일지를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
      toast.error(m);
      // 실패 시 이번에 올린 파일 정리(best-effort)
      if (uploaded.length) {
        try { await supabase.storage.from(TBM_BUCKET).remove(uploaded); } catch { /* noop */ }
      }
    } finally {
      setBusy(false);
    }
  };

  // ─── 렌더: 로딩 ───
  if (phase === 'loading') {
    return (
      <div className="lf-tbm" data-tbm="employee">
        <div className="tbm-loading" role="status">불러오는 중…</div>
        <TabBar active="tbm" />
      </div>
    );
  }

  // ─── 렌더: 꺼진 회사 안내 ───
  if (phase === 'noflag' || !me) {
    return (
      <div className="lf-tbm" data-tbm="employee">
        <main className="tbm-center">
          <section className="card tbm-notice" data-testid="tbm-disabled">
            <span className="tbm-notice-ic" aria-hidden="true"><TbmIcon name="shield" size={26} /></span>
            <h1>안전교육 · TBM 일지 + 서명은 회사별 전용 애드온입니다</h1>
            <p><b>이 기능은 회사별 전용 애드온으로 비활성화되어 있습니다.</b></p>
            <p className="tbm-notice-sub">
              회사 운영자가 운영자 콘솔에서 ‘안전교육 · TBM 일지 + 서명’ 애드온을 켜면 팀원은 작업 전 안전 체크리스트와
              현장 사진, 참석자 손글씨 서명을 받아 TBM 일지를 남기고, 관리자는 월별 현황과 누락을 점검할 수 있어요. 지금은 아무 데이터도 불러오거나 저장하지 않아요.
            </p>
            <button type="button" className="btn-soft" onClick={() => router.push(me?.role === 'admin' ? '/dashboard' : '/work')}>
              홈으로 돌아가기
            </button>
          </section>
        </main>
        <TabBar active="tbm" />
      </div>
    );
  }

  const locked = !!submitted;
  const siteOpt = sites.find((s) => s.id === siteId);

  return (
    <div className="lf-tbm" data-tbm="employee">
      <header className="topbar">
        <div className="topbar-in">
          <span className="brand">
            <PageTitleLogo size={30} className="brand-logo" />
            <span className="brand-name">LiftField</span>
          </span>
          <span className="brand-sep" aria-hidden="true" />
          <span className="brand-page">TBM 일지</span>
          <span className="addon-tag">애드온</span>
          <div className="topbar-space" />
          <div className="user-chip">
            <span className="avatar av-sm" aria-hidden="true">{me.name.slice(0, 1) || '팀'}</span>
            <span className="user-txt">
              <b>{me.name || '팀원'}</b>
              <i>{[me.team, roleLabel(me.role)].filter(Boolean).join(' · ')}</i>
            </span>
          </div>
        </div>
      </header>

      <main className="wr-wrap">
        <div className="wr-grid">
          <div className="wr-main">
            {/* 0. 헤더 */}
            <section className="card tbm-head">
              <div>
                <span className="eyebrow"><TbmIcon name="shield" size={13} />오늘의 TBM · 안전교육</span>
                <h1 className="tbm-h1">작업 전 안전점검(TBM) 일지</h1>
                <p className="tbm-sub">작업 시작 전 5가지 안전 항목을 확인하고, 참석자 전원의 손글씨 서명을 받아 제출하세요.</p>
              </div>
              <div className="tbm-head-r">
                <span className={`status-badge ${locked ? 'st-done' : 'st-write'}`} data-testid="tbm-badge">
                  <span className="sdot" aria-hidden="true" />
                  <span>{locked ? '제출 완료' : '작성 중'}</span>
                </span>
              </div>
            </section>

            {/* 1. 기본 정보 */}
            <section className={`card sec${flashId === 'secInfo' ? ' is-error' : ''}`} id="secInfo" aria-labelledby="secInfoT">
              <div className="sec-head">
                <div className="sec-title" id="secInfoT"><span className="n">1</span>기본 정보</div>
                <span className="sec-hint">날짜·현장은 자동 선택 · 작업팀명은 선택 입력 · 작업자는 회사 전체 직원에서 선택</span>
              </div>
              <div className="fld-row">
                <div className="fld">
                  <label htmlFor="wrDate">날짜</label>
                  <input
                    className="date-in2" type="date" id="wrDate" value={date} disabled={locked}
                    data-testid="tbm-date"
                    onChange={(e) => setDate(e.target.value || today)}
                  />
                </div>
                <div className="fld">
                  <label htmlFor="wrTeam">작업팀명 <span className="opt">(선택)</span></label>
                  <input
                    className="team-in" id="wrTeam" type="text" maxLength={TBM_TEAM_MAX}
                    placeholder="예: 1팀 · 비워도 돼요" autoComplete="off"
                    value={team} disabled={locked} data-testid="tbm-team"
                    onChange={(e) => setTeam(e.target.value.slice(0, TBM_TEAM_MAX))}
                  />
                </div>
                <div className="fld">
                  <label htmlFor="wrSite">현장</label>
                  <div className="sel-wrap">
                    <select
                      className="sel" id="wrSite" value={siteId} disabled={locked}
                      data-testid="tbm-site"
                      onChange={(e) => setSiteId(e.target.value)}
                    >
                      <option value="">현장 선택 안 함</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <TbmIcon name="chevD" size={14} />
                  </div>
                </div>
              </div>
              {teamQuick.length > 0 && (
                <div className="team-quick" data-testid="tbm-team-quick">
                  <span className="tq-lbl">빠른 선택</span>
                  <div className="chips" role="group" aria-label="작업팀명 빠른 선택">
                    {teamQuick.map((t) => {
                      const on = team.trim() === t;
                      return (
                        <button
                          key={t} type="button" className="chip" aria-pressed={on}
                          data-testid={`tbm-team-chip-${t}`} disabled={locked}
                          onClick={() => pickTeamName(t)}
                        >
                          {on && <TbmIcon name="check" size={12} />}
                          {t}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="work-row">
                <label className="flab" htmlFor="wrWork">작업 내용 한 줄 <span className="opt">(오늘의 작업 · 필수)</span></label>
                <div className="work-wrap">
                  <input
                    className="work-in" id="wrWork" type="text" maxLength={TBM_CONTENT_MAX}
                    placeholder="예: 교하대원효성 905동 도어 롤러 교체" autoComplete="off"
                    value={work} disabled={locked} ref={workRef} data-testid="tbm-work"
                    onChange={(e) => setWork(e.target.value.slice(0, TBM_CONTENT_MAX))}
                  />
                  <span className="work-cnt" data-testid="tbm-work-cnt">{work.length}/{TBM_CONTENT_MAX}</span>
                </div>
              </div>
            </section>

            {/* 2. 안전 체크리스트 */}
            <section className={`card sec${flashId === 'secChk' ? ' is-error' : ''}`} id="secChk" aria-labelledby="secChkT">
              <div className="sec-head">
                <div className="sec-title" id="secChkT"><span className="n">2</span>안전 체크리스트</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className={`sec-count${checkN === 5 ? ' ok' : ''}`} data-testid="tbm-chk-count">{checkN} / 5</span>
                  <button type="button" className="mini-btn" data-testid="tbm-chk-all" onClick={toggleAllChecks} disabled={locked}>
                    {checkN === 5 ? '전체 해제' : '전체 체크'}
                  </button>
                </div>
              </div>
              <div className="chk-prog">
                <div className={`chk-bar${checkN === 5 ? ' full' : ''}`} data-testid="tbm-chk-bar">
                  <i style={{ width: `${(checkN / 5) * 100}%` }} />
                </div>
                <span className="sec-hint">항목을 누르면 바로 체크</span>
              </div>
              <div className="chk-list" data-testid="tbm-chk-list">
                {TBM_CHECK_ITEMS.map((c) => {
                  const on = !!checks[c.id];
                  return (
                    <button
                      key={c.id} type="button" className="chk" data-chk={c.id}
                      aria-pressed={on} disabled={locked} data-testid={`tbm-chk-${c.id}`}
                      onClick={() => toggleCheck(c.id)}
                    >
                      <span className="chk-box"><TbmIcon name="check" size={15} /></span>
                      <span className="chk-txt"><b>{c.label}</b><i>{c.note}</i></span>
                      <span className="chk-state">{on ? '확인' : '미확인'}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. 현장 사진 */}
            <section className={`card sec${flashId === 'secPhoto' ? ' is-error' : ''}`} id="secPhoto" aria-labelledby="secPhotoT">
              <div className="sec-head">
                <div className="sec-title" id="secPhotoT"><span className="n">3</span>현장 사진</div>
                <span className={`sec-count${photos.length ? ' ok' : ''}`} data-testid="tbm-photo-count">
                  {photos.length}장{photos.length === 0 ? ' · 없음' : ` / 최대 ${TBM_PHOTO_MAX}장`}
                </span>
              </div>
              <div className="photo-grid" data-testid="tbm-photo-grid">
                {photos.length === 0 && (
                  <div className="photo-empty">현장 사진이 없어요 — 1장 이상 첨부해 주세요</div>
                )}
                {photos.map((p, i) => (
                  <div className="photo-thumb" key={p.id} data-testid={`tbm-photo-${i}`}>
                    <img className="photo-img" alt={`현장 사진 ${i + 1}`} src={p.url} />
                    <span className="photo-cap">{p.file.name || `현장 사진 ${i + 1}`}</span>
                    <button
                      type="button" className="photo-del" aria-label={`현장 사진 ${i + 1} 삭제`}
                      data-testid={`tbm-photo-del-${i}`} disabled={locked} onClick={() => removePhoto(p.id)}
                    >
                      <TbmIcon name="close" size={15} />
                    </button>
                  </div>
                ))}
                {photos.length < TBM_PHOTO_MAX && (
                  <>
                    <input
                      ref={fileRef} className="tbm-file-input" type="file" accept="image/*"
                      aria-label="현장 사진 파일 선택" data-testid="tbm-photo-input"
                      onChange={onPickPhoto}
                    />
                    <button type="button" className="photo-add" data-testid="tbm-photo-add" disabled={locked} onClick={openPicker}>
                      <TbmIcon name="camera" size={24} />
                      <span>현장 사진 추가</span>
                      <i>카메라·앨범에서 사진 선택 ({photos.length}/{TBM_PHOTO_MAX})</i>
                    </button>
                  </>
                )}
              </div>
            </section>

            {/* 4. 작업자 선택 · 참석자 서명 */}
            <section className={`card sec${flashId === 'secSig' ? ' is-error' : ''}`} id="secSig" aria-labelledby="secSigT">
              <div className="sec-head">
                <div className="sec-title" id="secSigT"><span className="n">4</span>작업자 선택 · 참석자 손글씨 서명</div>
                <span className={`sec-count${allSigned ? ' ok' : ''}`} data-testid="tbm-sig-count">{signedN} / {attTotal} 서명</span>
              </div>

              {/* 4-1. 선택 요약 칩 — X 로 바로 빼면 아래 서명 패드도 함께 정리된다 */}
              <div className="sel-sum" data-testid="tbm-sel-summary">
                <div className="sel-top">
                  <span className="sel-lbl"><TbmIcon name="users" size={14} />선택된 작업자 <b data-testid="tbm-sel-count">{chosenIds.size}명</b></span>
                  <span className="pick-hint">이름·팀 검색으로 찾고, 누르면 추가 · 다시 누르면 해제</span>
                </div>
                <div className="sel-chips" role="list" aria-label="선택된 작업자">
                  {chosenIds.size === 0 && (
                    <span className="sel-empty" data-testid="tbm-sel-empty">선택된 작업자가 없어요 — 아래 회사 전체 직원에서 작업자를 눌러 추가하세요</span>
                  )}
                  {atts.filter((a) => a.fixed).map((a) => (
                    <span className="sel-chip" role="listitem" key={a.id} data-testid={`tbm-sel-chip-${a.id}`}>
                      <span className="sel-av" aria-hidden="true">{a.name.slice(0, 1)}</span>
                      <span className="sel-nm">{a.name}</span>
                      {a.team && <span className="sel-tm">{a.team}</span>}
                      <button
                        type="button" className="sel-x" aria-label={`${a.name} 선택 해제`}
                        data-testid={`tbm-sel-x-${a.id}`} disabled={locked} onClick={() => removeAttendee(a.id)}
                      >
                        <TbmIcon name="close" size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              {/* 4-2. 회사 전체 직원 — 이름·소속 팀 배지 · 다중 선택 */}
              <div className="pick" data-testid="tbm-emp-picker">
                <div className="pick-head">
                  <span className="pick-title"><TbmIcon name="users" size={15} />회사 전체 직원 <i>총 {members.length}명</i></span>
                </div>
                <div className="emp-search-wrap">
                  <TbmIcon name="search" size={15} />
                  <input
                    id="wrEmpSearch" className="emp-search" type="text" inputMode="search" autoComplete="off"
                    placeholder="직원 이름 · 소속 팀으로 검색 (예: 황인호, 파주)"
                    value={empQuery} disabled={locked} data-testid="tbm-emp-search"
                    onChange={(e) => setEmpQuery(e.target.value)}
                  />
                  {empQuery !== '' && !locked && (
                    <button
                      type="button" className="emp-search-x" aria-label="검색어 지우기"
                      data-testid="tbm-emp-search-clear" onClick={() => setEmpQuery('')}
                    >
                      <TbmIcon name="close" size={13} />
                    </button>
                  )}
                </div>
                <div className="emp-list" role="group" aria-label="회사 전체 직원 목록" data-testid="tbm-emp-list">
                  {empList.length === 0 && (
                    <div className="emp-empty" data-testid="tbm-emp-empty">‘{empQuery.trim()}’ 검색 결과가 없어요 — 다른 이름이나 팀으로 찾아보세요</div>
                  )}
                  {empList.map((m) => {
                    const aid = `u-${m.id}`;
                    const on = chosenIds.has(aid);
                    return (
                      <button
                        key={m.id} type="button" className={`emp${on ? ' on' : ''}`} aria-pressed={on}
                        data-emp={m.id} data-testid={`tbm-emp-${m.id}`} disabled={locked}
                        onClick={() => toggleEmployee(m)}
                      >
                        <span className="emp-av avatar av-sm" aria-hidden="true">{(m.name || '?').slice(0, 1)}</span>
                        <span className="emp-nm">{m.name || '이름 없음'}</span>
                        <span className="emp-tm">{m.team || '팀 없음'}</span>
                        {m.role === 'admin' && <span className="emp-role">관리자</span>}
                        <span className="emp-ck" aria-hidden="true"><TbmIcon name={on ? 'check' : 'plus'} size={14} /></span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4-3. 참석자별 손글씨 서명 패드 */}
              <div className="att-list" ref={attListRef} data-testid="tbm-att-list">
                {atts.length === 0 && (
                  <div className="att-empty" data-testid="tbm-att-empty">서명 패드가 아직 없어요 — 위에서 작업자를 1명 이상 선택하세요</div>
                )}
                {atts.map((a) => (
                  <div className={`att${a.signed ? ' is-signed' : ''}`} data-att={a.id} key={a.id} data-testid={`tbm-att-${a.id}`}>
                    <div className="att-head">
                      <span className="avatar av-sm" aria-hidden="true">{(a.name || '?').slice(0, 1)}</span>
                      <span className="att-who">
                        {a.fixed ? (
                          <span className="att-name">{a.name}</span>
                        ) : (
                          <input
                            className="att-name-in" type="text" maxLength={TBM_NAME_MAX} placeholder="이름 입력"
                            value={a.name} aria-label="참석자 이름" data-testid={`tbm-att-name-${a.id}`}
                            disabled={locked}
                            onChange={(e) => renameAttendee(a.id, e.target.value)}
                          />
                        )}
                        <span className="att-role">{a.fixed ? `${a.team ? `${a.team} · ` : ''}${a.id === `u-${me.uid}` ? '작성자' : a.role}` : '팀원 · 추가'}</span>
                      </span>
                      <span className="att-sig">
                        <span className={`sig-badge ${a.signed ? 's-on' : 's-off'}`} data-testid={`tbm-att-badge-${a.id}`}>
                          <TbmIcon name={a.signed ? 'check' : 'pen'} size={13} />{a.signed ? '서명 완료' : '서명 필요'}
                        </span>
                      </span>
                      <button
                        type="button" className="att-rm" aria-label={`${a.name || '참석자'} 삭제`}
                        data-testid={`tbm-att-rm-${a.id}`} disabled={locked} onClick={() => removeAttendee(a.id)}
                      >
                        <TbmIcon name="close" size={14} />
                      </button>
                    </div>
                    <div className="sig-pad">
                      <SignaturePad
                        key={a.id}
                        ref={(h) => { if (h) padsRef.current.set(a.id, h); else padsRef.current.delete(a.id); }}
                        attId={a.id}
                        label={a.name || '참석자'}
                        disabled={locked}
                        onSignedChange={onSignedChange}
                      />
                      <div className="sig-baseline" aria-hidden="true" />
                      <div className="sig-hint">여기에 손가락(또는 마우스)으로 서명하세요</div>
                    </div>
                    <div className="sig-foot">
                      <span className="sig-tip">손글씨 획 그대로 저장 · 서명 완료 배지 자동</span>
                      <button
                        type="button" className="sig-clear" data-testid={`tbm-att-clear-${a.id}`}
                        disabled={locked} onClick={() => clearSignature(a)}
                      >
                        <TbmIcon name="trash" size={13} />지우기
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 10 }}>
                <button type="button" className="att-add" data-testid="tbm-att-add" disabled={locked} onClick={addAttendee}>
                  <TbmIcon name="plus" size={15} />참석자 직접 추가 (이름 입력)
                </button>
              </div>
            </section>

            {/* 5. 제출 */}
            <section className="card submit-bar" id="secSubmit" aria-label="제출">
              <div className="submit-meta">
                <span className={`badge ${checkN === 5 ? 'b-done' : 'b-gray'}`}>
                  <TbmIcon name={checkN === 5 ? 'check' : 'list'} size={12} />체크 {checkN}/5
                </span>
                <span className={`badge ${photos.length >= 1 ? 'b-done' : 'b-gray'}`}>
                  <TbmIcon name={photos.length >= 1 ? 'check' : 'camera'} size={12} />사진 {photos.length}장
                </span>
                <span className={`badge ${allSigned ? 'b-done' : 'b-gray'}`}>
                  <TbmIcon name={allSigned ? 'check' : 'pen'} size={12} />서명 {signedN}/{attTotal}
                </span>
              </div>
              <button
                type="button" className={`btn-submit${locked ? ' is-done' : ''}${busy ? ' is-busy' : ''}`}
                data-testid="tbm-submit" disabled={locked || busy} onClick={onSubmit}
              >
                <TbmIcon name={locked ? 'check' : 'send'} size={20} />
                <span>{locked ? `제출 완료 · ${submitted!.time}` : busy ? '제출 중…' : 'TBM 일지 제출'}</span>
              </button>
              {locked && (
                <div className="done-box" data-testid="tbm-done">
                  <span>제출 완료 · {submitted!.time} · 서명 {attTotal}/{attTotal} · 최근 제출 기록에 반영했어요</span>
                  <button type="button" className="link-btn" data-testid="tbm-reset" onClick={resetForm}>↺ 새 일지 작성</button>
                </div>
              )}
              <p className="submit-note">
                제출하면 이 회사 관리자 화면의 <b>TBM 일지 보관·점검</b>에 바로 올라가요 · 현장 사진·서명은 비공개 저장소에 보관돼요
              </p>
            </section>
          </div>

          {/* 사이드 */}
          <aside className="wr-side">
            <section className="card today-card" aria-labelledby="progT">
              <h2 id="progT">작성 현황</h2>
              <ul className="today-list" data-testid="tbm-progress">
                {progressItems.map((it, i) => (
                  <li key={i} className={it.ok ? '' : 'todo'}>
                    <TbmIcon name={it.ok ? 'check' : 'info'} size={15} /><span>{it.html}</span>
                  </li>
                ))}
              </ul>
              <p className="today-tip">모두 채우면 <b>제출</b> 버튼이 통과돼요. 하나라도 비면 어디가 비었는지 알려 줘요.</p>
            </section>

            <section className="card sub-card" aria-labelledby="subT">
              <div className="sub-head">
                <h2 id="subT">최근 제출 기록</h2>
                <span className="cnt" data-testid="tbm-recent-count">전체 {recent.length}건</span>
              </div>
              <ul className="sub-list" data-testid="tbm-recent-list">
                {recent.length === 0 && (
                  <li className="sub-item" data-testid="tbm-recent-empty">
                    <div className="sub-site">아직 제출한 TBM 일지가 없어요. 오른쪽(위)에서 첫 일지를 제출해 보세요.</div>
                  </li>
                )}
                {recent.map((r) => {
                  const l = r.log;
                  const ph = photoPathsOf(l).length;
                  return (
                    <li className="sub-item" key={l.id} data-testid={`tbm-recent-${l.id}`}>
                      <div className="sub-top">
                        <span className="sub-date">{l.work_date === today ? '오늘' : dateShort(l.work_date)} {r.time}</span>
                        <span className="sub-team">{l.team || '팀 미지정'}</span>
                        <TbmStatusBadge status={r.status} />
                      </div>
                      <div className="sub-title">{l.content}</div>
                      <div className="sub-site">
                        {l.site_name || '현장 미지정'} · 참석 {r.sigs.length}명 · 체크 {checkedCountOf(l.checks)}/5 · 사진 {ph}장
                      </div>
                      <div className="sub-foot">
                        {r.thumbs.map((u, i) => (
                          <img className="sub-thumb" key={i} src={u} alt={`제출한 서명 ${i + 1}`} data-testid={`tbm-recent-thumb-${l.id}-${i}`} />
                        ))}
                        {r.thumbs.length === 0 && r.sigs.filter((s) => s.signed).length > 0 && (
                          <span className="sub-site">서명 {signedCountOf(r.sigs)}/{r.sigs.length}</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="sub-more mock-note" style={{ margin: '0 0 6px' }}>
                제출한 일지는 관리자 화면의 <b>TBM 일지 보관·점검</b>에 그대로 올라가요.
              </p>
            </section>
          </aside>
        </div>

        <p className="mock-note">
          {ymLabel(thisYm)} · {siteOpt ? `현장 ${siteOpt.name}` : '현장 미지정'} · 제출한 서명은 캔버스에 그린 획 그대로 PNG 로 저장되고,
          현장 사진·서명은 회사·본인(관리자는 회사 전체)만 볼 수 있는 비공개 저장소에 보관돼요.
        </p>
      </main>

      <TabBar active="tbm" />
    </div>
  );
}

function roleLabel(role: string): string {
  if (role === 'admin') return '관리자';
  if (role === 'super_admin') return '개발자';
  return '팀원';
}

function checkedCountOf(raw: unknown): number {
  const c = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? (raw as Record<string, unknown>) : {};
  return TBM_CHECK_ITEMS.filter((it) => c[it.id] === true).length;
}
