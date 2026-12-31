"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Icon, pick, parseYmd, dDay, timeAgo } from "@/lib/theme";
import { accountTypeOf } from "@/lib/account";
import { superAdminConsoleTarget } from "@/lib/superAdminLanding";
import TabBar from "@/components/TabBar";
import ExamAlertBanner from "@/components/ExamAlertBanner";
import PageTitleLogo from "@/components/PageTitleLogo";
import HomeHistoryFlow from "@/components/home-history/HomeHistoryFlow";
import { useConfirm } from "@/components/ui/UiFeedbackProvider";

// ── 작업 홈 전용 아이콘 (lib/theme 에 없는 것만) ─────
const LIcon = {
  plus: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  check: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7" />
    </svg>
  ),
  search: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.3-4.3" />
    </svg>
  ),
  mapPin: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 21s7-6.1 7-11.5A7 7 0 005 9.5C5 14.9 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </svg>
  ),
  quote: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h6M8 17h4" />
    </svg>
  ),
  doc: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 11h8M8 14.5h5" />
    </svg>
  ),
};

// ── 도넛 차트 (히어로 60px · #EAF2FA) ───────────────
function HeroDonut({ pct }: { pct: number }) {
  const size = 60;
  const stroke = 5.5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const off = c - (Math.min(100, Math.max(0, pct)) / 100) * c;
  return (
    <div className="w2-donut">
      <svg viewBox={`0 0 ${size} ${size}`} width="100%" height="100%" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,.16)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#EAF2FA"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c.toFixed(1)}
          strokeDashoffset={off.toFixed(1)}
          style={{ transition: "stroke-dashoffset .5s ease" }}
        />
      </svg>
      <b>{pct}%</b>
      <span>완료율</span>
    </div>
  );
}

// ── KPI 카드 (실제 숫자만) ───────────────
function KpiCard({
  label,
  value,
  unit = "건",
  sub,
  color,
  bg,
  icon,
  valueClass,
}: {
  label: string;
  value: number;
  unit?: string;
  sub: string;
  color: string;
  bg: string;
  icon: (s: number) => React.ReactNode;
  valueClass?: string;
}) {
  return (
    <div className="w2-card">
      <div className="w2-kt">
        <span className="w2-kic" style={{ background: bg, color }}>{icon(14)}</span>
        <span className="w2-kl">{label}</span>
      </div>
      <div className="w2-kv">
        <b className={valueClass}>{value}</b>
        <span>{unit}</span>
      </div>
      <div className="w2-ks">{sub}</div>
    </div>
  );
}

function SectionTitle({ title, count, onMore }: { title: string; count: number; onMore: () => void }) {
  return (
    <div className="w2-sech">
      <div className="w2-sect">
        {title} <span className="w2-secn">{count}</span>
      </div>
      <button type="button" className="w2-more" onClick={onMore}>
        전체 보기 · {count} {Icon.chevronRight(13)}
      </button>
    </div>
  );
}

// ── 고장 아이템 ─────────────────────────
function FaultItemRow({ f, onClick }: { f: any; onClick: () => void }) {
  const createdAt = pick(f, ["created_at"], new Date().toISOString());
  const siteName = pick(f, ["site_name"], "현장명 없음");
  const hogiNo = pick(f, ["hogi_no"], "");
  const content = pick(f, ["content"], "내용 없음");
  const status = pick(f, ["status"], "접수대기");
  const hoursAgo = (Date.now() - new Date(createdAt).getTime()) / 3600000;
  const urgent = status === "접수대기" && hoursAgo >= 2;
  const ac = urgent ? "#B42323" : status === "접수대기" ? "#A15C07" : "#5B6B7C";
  const acbg = urgent ? "#FEECEC" : status === "접수대기" ? "#FFF4E5" : "#F1F5F9";
  const badge = urgent ? "긴급" : status;
  return (
    <button
      type="button"
      className="w2-item"
      style={{ "--ac": ac, "--acbg": acbg } as React.CSSProperties}
      onClick={onClick}
    >
      <span className="w2-fic">{Icon.wrench(16)}</span>
      <span className="w2-fmain">
        <span className="w2-frow">
          <span className="w2-badge">{badge}</span>
          {urgent && <span className="w2-ftxt">{status}</span>}
        </span>
        <span className="w2-ftitle">
          {siteName} {hogiNo && <i>· {hogiNo}</i>}
        </span>
        <span className="w2-fsub">{content}</span>
      </span>
      <span className="w2-time">{timeAgo(createdAt)}</span>
    </button>
  );
}

// ── 검사 아이템 ─────────────────────────
function InspectItemRow({ i, onClick }: { i: any; onClick: () => void }) {
  const applcEnDt: string = pick(i, ["applc_en_dt"], "");
  const siteName = pick(i, ["site_name"], "현장명 없음");
  const hogiNo = pick(i, ["hogi_no"], "");
  if (!applcEnDt) return null;

  const d = dDay(applcEnDt);
  const overdue = d < 0;
  const imminent = d >= 0 && d <= 3;
  const ac = overdue ? "#B42323" : imminent ? "#A15C07" : "#2B4257";
  const acbg = overdue ? "#FEECEC" : imminent ? "#FFF4E5" : "#EEF2F6";
  const badgeText = overdue ? `D+${Math.abs(d)}` : `D-${d}`;

  return (
    <button
      type="button"
      className="w2-item"
      style={{ "--ac": ac, "--acbg": acbg } as React.CSSProperties}
      onClick={onClick}
    >
      <span className="w2-iday">{badgeText}</span>
      <span className="w2-fmain">
        <span className="w2-ftitle">{siteName}</span>
        <span className="w2-isub">
          {hogiNo && <span className="w2-ihogi">{hogiNo}</span>}
          <span>{applcEnDt.slice(4, 6)}.{applcEnDt.slice(6, 8)}</span>
        </span>
      </span>
      <span className="w2-chev">{Icon.chevronRight(14)}</span>
    </button>
  );
}

// ── 자재 아이템 ─────────────────────────
function MaterialItemRow({ m, onClick }: { m: any; onClick: () => void }) {
  const siteName = pick(m, ["site_name"], "현장명 없음");
  const materialName = pick(m, ["material_name", "item_name", "material", "name"], "자재명 없음");
  const quantity = pick(m, ["quantity", "qty", "count"], "-");
  const status = pick(m, ["status"], "접수");
  const ac = status === "수령" ? "#2B4257" : status === "교체완료" ? "#1F6B46" : "#A15C07";
  const acbg = status === "수령" ? "#EEF2F6" : status === "교체완료" ? "#E8F4ED" : "#FFF4E5";
  const steps = ["접수", "수령", "교체완료"];
  const currentStep = steps.indexOf(status);
  return (
    <button
      type="button"
      className="w2-item"
      style={{ "--ac": ac, "--acbg": acbg } as React.CSSProperties}
      onClick={onClick}
    >
      <span className="w2-fic">{Icon.box(16)}</span>
      <span className="w2-fmain">
        <span className="w2-ftitle">
          {materialName} <i>×{quantity}</i>
        </span>
        <span className="w2-fsub">{siteName}</span>
        <span className="w2-steps">
          {steps.map((s, idx) => (
            <i key={s} className={idx <= currentStep ? "on" : ""} />
          ))}
        </span>
      </span>
      <span className="w2-mchip">{status}</span>
    </button>
  );
}

// ── 메인 페이지 ─────────────────────────
export default function WorkPage() {
  const confirm = useConfirm();
  const router = useRouter();
  const [userRaw, setUserRaw] = useState<any>(null);
  const [faults, setFaults] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [inspects, setInspects] = useState<any[]>([]);
  const [activeSites, setActiveSites] = useState(0);
  const [completedToday, setCompletedToday] = useState(0);
  // P2 수정(2026-12-31): 날짜 표시는 마운트 후에만 계산한다.
  //  · 렌더 중 new Date() 를 쓰면 정적 사전렌더 HTML(빌드/재배포 시점 날짜)과
  //    클라이언트(자정 넘긴 날짜)가 달라져 매일 00시~재배포 사이 React #418 이 났다.
  //  · 서버·클라이언트 첫 렌더는 빈 문자열로 같고, useEffect 에서 오늘 날짜를 채운다.
  const [dateLabel, setDateLabel] = useState("");
  useEffect(() => {
    const now = new Date();
    const weekday = ["일", "월", "화", "수", "목", "금", "토"][now.getDay()];
    setDateLabel(`${now.getMonth() + 1}월 ${now.getDate()}일 ${weekday}요일`);
  }, []);

  // ── P2-8: /work 홈 60초 폴링 최적화 ─────────────────────────────
  //  · 탭이 숨겨진 동안(document.hidden)에는 60초 폴링을 건너뛴다(배터리·egress 절약).
  //  · 숨김 동안 건너뛴 갱신이 있으면(= 마지막 조회 후 60초 경과) 탭 복귀 시 visibilitychange 로 1회만 갱신.
  //  · 사용자 정보 조회 뒤 고장·자재·(현장→검사) 3묶음을 Promise.all 로 병렬 조회한다.
  //  · safety_inspections 는 applc_en_dt 최신순 + 1,000행 페이지네이션(상한 5,000행)으로
  //    Supabase 기본 1,000행 상한에 잘려 임박·초과 숫자가 틀어지지 않게 한다.
  const POLL_MS = 60000;
  const INSPECT_PAGE = 1000;
  const INSPECT_MAX_PAGES = 5;
  const aliveRef = useRef(true);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    fetchAll();
    const t = setInterval(() => {
      if (document.hidden) return; // 탭 숨김 → 폴링 건너뜀
      fetchAll();
    }, POLL_MS);
    const onVisibility = () => {
      if (document.hidden) return;
      // 탭 복귀: 숨겨진 동안 건너뛴 폴링이 있을 만큼 오래됐을 때만 1회 갱신
      if (Date.now() - lastFetchAtRef.current >= POLL_MS) fetchAll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      aliveRef.current = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  async function fetchAll() {
    if (inFlightRef.current) return; // 이전 조회가 아직 진행 중이면 중복 조회를 건너뛴다
    inFlightRef.current = true;
    lastFetchAtRef.current = Date.now();
    try {
      const { data: authData } = await supabase.auth.getUser();
      const uid = authData?.user?.id;
      if (!uid) return;

      // 1) 로그인 사용자 정보 (아래 고장·자재·현장/검사 조회가 모두 이 결과에 의존)
      const { data: userData, error: userErr } = await supabase.from("users").select("*").eq("id", uid).single();
      if (userErr) console.error("USER QUERY ERROR:", userErr.message);
      if (!aliveRef.current) return;

      // 개발자(super_admin) + 활성 대리접속 아님 → 운영자 전용 콘솔(/admin)로 바로 (화면·데이터 조회 없이)
      //  · 활성 대리접속 중('이 회사로 보기')이면 null → 대상 회사의 작업 홈을 기존 그대로 보여 준다
      if (await superAdminConsoleTarget(userData as { super_admin?: boolean | null } | null)) {
        if (aliveRef.current) router.replace("/admin");
        return;
      }

      setUserRaw(userData);

      const team = pick(userData, ["team", "team_name"], "");
      // 개인 계정: 팀 대신 내 워크스페이스(company_id) 기준으로 조회한다
      const personal = accountTypeOf(userData) === "personal";
      const companyId = pick(userData, ["company_id"], null);
      const userTeamName = pick(userData, ["team"], "");
      const userCompanyId = companyId;

      // 2) 고장 (회사: team 컬럼 / 개인: company_id)
      let faultQuery = supabase.from("fault_reports").select("*").order("created_at", { ascending: true }).limit(30);
      faultQuery = personal ? faultQuery.eq("company_id", companyId ?? "") : faultQuery.eq("team", team);

      // 3) 자재 (회사: team 컬럼 / 개인: company_id)
      // material_requests 실제 날짜 컬럼은 request_at (requested_at 컬럼은 DB에 없다 — 42703 방지)
      let materialQuery = supabase.from("material_requests").select("*").order("request_at", { ascending: true }).limit(30);
      materialQuery = personal ? materialQuery.eq("company_id", companyId ?? "") : materialQuery.eq("team", team);

      // 4) 현장 목록(개인: company_id 전체 / 회사: 팀 기준) → 검사 조회 및 담당 현장 수
      const loadSitesAndInspects = async () => {
        let siteIds: string[] = [];

        if (personal && userCompanyId) {
          const { data: siteRows, error: siteErr } = await supabase
            .from("sites")
            .select("id")
            .eq("company_id", userCompanyId);
          if (siteErr) {
            console.error("SITE QUERY ERROR:", siteErr.message);
          } else {
            siteIds = (siteRows ?? [])
              .map((s: { id: string }) => s.id)
              .filter((id: string | null | undefined): id is string => Boolean(id));
          }
        } else if (userTeamName) {
          let siteQuery = supabase.from("sites").select("id").eq("team", userTeamName);
          if (userCompanyId) {
            siteQuery = siteQuery.eq("company_id", userCompanyId);
          }
          const { data: siteRows, error: siteErr } = await siteQuery;

          if (siteErr) {
            console.error("SITE QUERY ERROR:", siteErr.message);
          } else {
            siteIds = (siteRows ?? [])
              .map((s: { id: string }) => s.id)
              .filter((id: string | null | undefined): id is string => Boolean(id));
          }
        }

        if (siteIds.length === 0) return { siteIds, inspectRows: [] as any[], inspErr: null as any };

        // 5) safety_inspections — applc_en_dt 최신순으로 1,000행씩 이어 받는다.
        //    Supabase(PostgREST)는 한 응답을 최대 1,000행으로 자르므로 .range() 로 다음 페이지를 조회.
        //    최신순이라 상한(5페이지=5,000행) 안에서 가장 최근 검사행부터 확보된다.
        const inspectRows: any[] = [];
        let inspErr: any = null;
        for (let page = 0; page < INSPECT_MAX_PAGES; page++) {
          const from = page * INSPECT_PAGE;
          const { data: pageRows, error } = await supabase
            .from("safety_inspections")
            .select("id, site_name, hogi_no, applc_en_dt, site_id")
            .in("site_id", siteIds)
            .order("applc_en_dt", { ascending: false })
            .order("id", { ascending: true })
            .range(from, from + INSPECT_PAGE - 1);
          if (error) {
            inspErr = error;
            break;
          }
          inspectRows.push(...(pageRows ?? []));
          if (!pageRows || pageRows.length < INSPECT_PAGE) break;
          if (page === INSPECT_MAX_PAGES - 1) {
            console.warn(`[work] safety_inspections 상한(${INSPECT_PAGE * INSPECT_MAX_PAGES}행) 도달 — 이후 행은 계산에서 제외`);
          }
        }
        return { siteIds, inspectRows, inspErr };
      };

      // 2~4) 서로 독립된 3묶음을 병렬로 조회한다 (기존 직렬 await 5단계 → 사용자 1단계 + 병렬 1단계)
      const [faultRes, materialRes, siteInspectRes] = await Promise.all([
        faultQuery,
        materialQuery,
        loadSitesAndInspects(),
      ]);

      if (!aliveRef.current) return;

      const { data: faultData, error: faultErr } = faultRes;
      if (faultErr) console.error("FAULT QUERY ERROR:", faultErr.message);
      const openFaults = (faultData ?? []).filter((f) => pick(f, ["status"], "접수대기") !== "완료");
      setFaults(openFaults);

      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      setCompletedToday(
        (faultData ?? []).filter(
          (f) => pick(f, ["status"]) === "완료" && new Date(pick(f, ["created_at"], 0)) >= todayStart
        ).length
      );

      const { data: materialData, error: matErr } = materialRes;
      if (matErr) console.error("MATERIAL QUERY ERROR:", matErr.message);
      const pendingMaterials = (materialData ?? []).filter((m) => pick(m, ["status"]) !== "교체완료");
      setMaterials(pendingMaterials);

      setActiveSites(siteInspectRes.siteIds.length);

      if (siteInspectRes.siteIds.length === 0) {
        setInspects([]);
      } else if (siteInspectRes.inspErr) {
        console.error("INSPECT QUERY ERROR:", siteInspectRes.inspErr.message);
        setInspects([]);
      } else {
        const latestByKey = new Map<string, any>();
        siteInspectRes.inspectRows.forEach((row: any) => {
          const key = `${row.site_id}_${row.hogi_no ?? ""}`;
          const existing = latestByKey.get(key);
          if (!existing || String(row.applc_en_dt) > String(existing.applc_en_dt)) {
            latestByKey.set(key, row);
          }
        });
        const dedupedInspectData = Array.from(latestByKey.values());

        const in7 = new Date();
        in7.setDate(in7.getDate() + 7);

        const filtered = dedupedInspectData.filter((row: any) => {
          const ymd = row?.applc_en_dt;
          if (!ymd) return false;
          const due = parseYmd(String(ymd));
          return due <= in7;
        });

        filtered.sort(
          (a: any, b: any) =>
            parseYmd(String(a.applc_en_dt)).getTime() - parseYmd(String(b.applc_en_dt)).getTime()
        );

        setInspects(filtered.slice(0, 30));
      }
    } finally {
      inFlightRef.current = false;
    }
  }

  async function handleLogout() {
    if (!(await confirm({
      title: "로그아웃 하시겠습니까?",
      confirmLabel: "로그아웃",
    }))) return;
    await supabase.auth.signOut();
    router.push("/login");
  }

  const urgentCount = faults.filter((f) => {
    const created = pick(f, ["created_at"], new Date().toISOString());
    return (Date.now() - new Date(created).getTime()) / 3600000 >= 2;
  }).length;
  const waitingFaultCount = faults.filter((f) => pick(f, ["status"], "접수대기") === "접수대기").length;
  const overdueInspectCount = inspects.filter((i) => dDay(pick(i, ["applc_en_dt"], "20990101")) < 0).length;
  const imminentInspectCount = inspects.filter((i) => {
    const d = dDay(pick(i, ["applc_en_dt"], "20990101"));
    return d >= 0 && d <= 3;
  }).length;

  // 자재 상태별 건수 (기존 status 값만 사용)
  const MATERIAL_STEP_ORDER = ["접수", "수령", "교체완료"];
  const materialCounts: Record<string, number> = {};
  materials.forEach((m) => {
    const s = String(pick(m, ["status"], "접수"));
    materialCounts[s] = (materialCounts[s] ?? 0) + 1;
  });
  const materialBreakdown = Object.keys(materialCounts)
    .sort((a, b) => {
      const ia = MATERIAL_STEP_ORDER.indexOf(a);
      const ib = MATERIAL_STEP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .map((s) => `${s} ${materialCounts[s]}`)
    .join(" · ");

  const personal = accountTypeOf(userRaw) === "personal";
  const userName = pick(userRaw, ["name", "user_name", "full_name", "username"], "이름없음");
  const companyName = pick(userRaw, ["company_display_name", "company_name", "company", "corp_name"], "-");
  const teamName = pick(userRaw, ["team", "team_name"], "-");

  const headerEyebrow = [
    dateLabel,
    !personal && teamName && teamName !== "-" ? teamName : "",
    !personal && companyName && companyName !== "-" ? companyName : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const headerTitle = userName && userName !== "이름없음" ? `${userName}님 작업 홈` : "작업 홈";

  // 오늘의 진행률 (완료 + 남은 고장 기준)
  const todayTotal = completedToday + faults.length;
  const todayPct = todayTotal === 0 ? 0 : Math.round((completedToday / todayTotal) * 100);

  const quickActions: { label: string; sub: string; href: string; icon: React.ReactNode; color?: string; bg?: string; pri?: boolean }[] = [
    { label: "고장 신고", sub: "현장 즉시 접수", href: "/fault", icon: LIcon.plus(16), pri: true },
    { label: "검사 조회", sub: "임박·초과 검사 확인", href: "/inspect", icon: Icon.clipboard(16), color: "#A15C07", bg: "#FFF4E5" },
    { label: "자재 신청", sub: "필요 자재 요청", href: "/material", icon: Icon.box(16), color: "#2B4257", bg: "#EEF2F6" },
    { label: "각종서류", sub: "소견서 · 사진철", href: "/docs", icon: Icon.fileText(16), color: "#3B5872", bg: "#E9EFF5" },
  ];

  const quickTools: { label: string; sub: string; href: string; icon: React.ReactNode; color: string; bg: string }[] = [
    { label: "점검 지도", sub: "현장 점검 지도", href: "/inspection", icon: LIcon.mapPin(15), color: "#2B4257", bg: "#EEF2F6" },
    { label: "견적서", sub: "견적 작성·승인", href: "/quote", icon: LIcon.quote(15), color: "#1F6B46", bg: "#E8F4ED" },
    { label: "소견서", sub: "사전통보 보고서", href: "/docs/opinion", icon: LIcon.doc(15), color: "#5B6B7C", bg: "#EEF1F5" },
    { label: "에러검색", sub: "에러코드 검색", href: "/error-search", icon: LIcon.search(15), color: "#A15C07", bg: "#FFF4E5" },
  ];

  return (
    <>
      <div className="w2">
        <header className="w2-head">
          <div className="w2-headin">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="w2-eyebrow">{headerEyebrow}</div>
              <div className="w2-h1row">
                <PageTitleLogo size={26} />
                <div className="w2-h1">{headerTitle}</div>
              </div>
            </div>
            <div className="w2-hbtns">
              <button type="button" className="w2-hbtn" aria-label="설정" title="설정" onClick={() => router.push("/settings")}>
                {Icon.settings(16)}
              </button>
              <button type="button" className="w2-hbtn danger" aria-label="로그아웃" title="로그아웃" onClick={handleLogout}>
                {Icon.logout(16)}
              </button>
            </div>
          </div>
        </header>

        <main className="w2-main">
          {/* 검사일정 알림 요약 배너 (D-3 ~ 오늘 · 없으면 미표시 · 설정 OFF/개인 계정 숨김) */}
          <ExamAlertBanner variant="work" />
          <div className="w2-bento">
            {/* ── 히어로: 오늘의 진행률 ── */}
            <section className="w2-hero">
              <div className="w2-hero-top">
                <HeroDonut pct={todayPct} />
                <div className="w2-hmid">
                  <div className="w2-hk">오늘의 진행률</div>
                  <div className="w2-hline">
                    <b>{todayPct}%</b>
                    <span>완료 {completedToday}건 · 남음 {faults.length}건</span>
                  </div>
                </div>
              </div>
              <div className="w2-htiles">
                <div className="w2-htile u">
                  <span>긴급</span>
                  <b>{urgentCount}</b>
                </div>
                <div className="w2-htile o">
                  <span>초과</span>
                  <b>{overdueInspectCount}</b>
                </div>
              </div>
            </section>

            {/* ── 빠른 실행 4칩 ── */}
            <section className="w2-quick">
              {quickActions.map((a) => (
                <button
                  key={a.href}
                  type="button"
                  className={"w2-qa" + (a.pri ? " pri" : "")}
                  onClick={() => router.push(a.href)}
                >
                  <span
                    className={"w2-qic" + (a.pri ? " w" : "")}
                    style={a.pri ? undefined : { background: a.bg, color: a.color }}
                  >
                    {a.icon}
                  </span>
                  <span className="w2-qtx">
                    <span className="w2-qt">{a.label}</span>
                    <span className="w2-qs">{a.sub}</span>
                  </span>
                  <span className="w2-qarr">{Icon.chevronRight(15)}</span>
                </button>
              ))}
            </section>

            {/* ── [신규] 홈 독립 진입 카드: 자재교체 이력 및 고장 이력 (공단 QR) ── */}
            <HomeHistoryFlow variant="work" />

            {/* ── KPI 4장 ── */}
            <section className="w2-kpi">
              <KpiCard
                label="긴급 고장"
                value={urgentCount}
                unit="건"
                sub={`긴급 ${urgentCount}건 · 접수대기 ${waitingFaultCount}`}
                color="#DC2626"
                bg="#FEECEC"
                icon={Icon.alert}
                valueClass="red"
              />
              <KpiCard
                label="임박 검사"
                value={imminentInspectCount}
                unit="건"
                sub={`임박 ${imminentInspectCount}건 · 초과 ${overdueInspectCount}건`}
                color="#A15C07"
                bg="#FFF4E5"
                icon={Icon.clock}
                valueClass="amber"
              />
              <KpiCard
                label="자재 대기"
                value={materials.length}
                unit="건"
                sub={materialBreakdown || "신청 중인 자재 없음"}
                color="#2B4257"
                bg="#EEF2F6"
                icon={Icon.box}
              />
              <KpiCard
                label="담당 현장"
                value={activeSites}
                unit="곳"
                sub={!personal && teamName && teamName !== "-" ? `${teamName} · 담당 ${activeSites}곳` : `담당 ${activeSites}곳`}
                color="#1F3245"
                bg="#EEF2F6"
                icon={Icon.building}
              />
            </section>

            {/* ── 목록: 좌(고장·검사) / 우(자재·도구) ── */}
            <div className="w2-lists">
              <div className="w2-col">
                <section>
                  <SectionTitle title="고장접수" count={faults.length} onMore={() => router.push("/fault")} />
                  {faults.length === 0 ? (
                    <div className="w2-ok">
                      <span className="w2-okic">{LIcon.check(14)}</span>
                      <span className="w2-okt">현재 처리할 고장이 없어요</span>
                      <span className="w2-oks">새 고장이 접수되면 바로 표시돼요</span>
                    </div>
                  ) : (
                    faults.slice(0, 3).map((f, idx) => (
                      <FaultItemRow key={f.id ?? idx} f={f} onClick={() => router.push("/fault")} />
                    ))
                  )}
                </section>

                <section>
                  <SectionTitle title="검사관련" count={inspects.length} onMore={() => router.push("/inspect")} />
                  {inspects.length === 0 ? (
                    <p className="w2-empty">임박한 검사가 없습니다</p>
                  ) : (
                    <>
                      {inspects.slice(0, 6).map((i, idx) => (
                        <InspectItemRow key={i.id ?? idx} i={i} onClick={() => router.push("/inspect")} />
                      ))}
                      <div className="w2-ifoot">
                        <div className="w2-isum">
                          <span className="w2-dot" />
                          <span className={overdueInspectCount > 0 ? "od" : "z"}>
                            기한 초과 {overdueInspectCount}건
                          </span>
                          <span className="sep">·</span>
                          <span className={imminentInspectCount > 0 ? "im" : "z"}>
                            3일 내 임박 {imminentInspectCount}건
                          </span>
                          <span className="w2-inote">급한 순 6건 표시</span>
                        </div>
                        <button type="button" className="w2-ilink" onClick={() => router.push("/inspect")}>
                          검사 관리 열기 ›
                        </button>
                      </div>
                    </>
                  )}
                </section>
              </div>

              <div className="w2-col">
                <section>
                  <SectionTitle title="자재신청" count={materials.length} onMore={() => router.push("/material")} />
                  {materials.length === 0 ? (
                    <p className="w2-empty">신청 중인 자재가 없습니다</p>
                  ) : (
                    materials.slice(0, 3).map((m, idx) => (
                      <MaterialItemRow key={m.id ?? idx} m={m} onClick={() => router.push("/material")} />
                    ))
                  )}
                </section>

                <section>
                  <div className="w2-sech">
                    <div className="w2-sect">자주 쓰는 도구</div>
                  </div>
                  <div className="w2-tools">
                    {quickTools.map((t) => (
                      <button key={t.href} type="button" className="w2-tool" onClick={() => router.push(t.href)}>
                        <span className="w2-tic" style={{ background: t.bg, color: t.color }}>
                          {t.icon}
                        </span>
                        <span style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                          <span className="w2-tt">{t.label}</span>
                          <span className="w2-ts">{t.sub}</span>
                        </span>
                        <span className="w2-tarr">{Icon.chevronRight(14)}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          </div>
        </main>
      </div>

      <TabBar active="home" />
    </>
  );
}
