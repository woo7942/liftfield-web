"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { C, Icon, pick, parseYmd, dDay, timeAgo } from "@/lib/theme";
import { accountTypeOf } from "@/lib/account";
import TabBar from "@/components/TabBar";
import PageHeader from "@/components/ui/PageHeader";
import UiCard from "@/components/ui/UiCard";
import UiButton from "@/components/ui/UiButton";
import { LF, LFH } from "@/lib/ui-tokens";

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

// ── 도넛 차트 ───────────────────────────
function Donut({
  pct,
  size = 90,
  stroke = 10,
  color = C.primary,
  bg = "#e2e8f0",
  children,
}: {
  pct: number;
  size?: number;
  stroke?: number;
  color?: string;
  bg?: string;
  children?: React.ReactNode;
}) {
  const r = (size - stroke) / 2;
  const cir = 2 * Math.PI * r;
  const offset = cir - (Math.min(100, Math.max(0, pct)) / 100) * cir;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={bg} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeDasharray={cir}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{ transition: "stroke-dashoffset .5s ease" }}
        />
      </svg>
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {children}
      </div>
    </div>
  );
}

// ── 히어로 (오늘의 진행률) ───────────────
function ProgressHero({
  completedToday,
  openFaults,
  urgent,
  overdue,
}: {
  completedToday: number;
  openFaults: number;
  urgent: number;
  overdue: number;
}) {
  const total = completedToday + openFaults;
  const pct = total === 0 ? 0 : Math.round((completedToday / total) * 100);
  return (
    <div className="lfw-hero-card">
      <div className="lfw-hero-dots" aria-hidden />
      <Donut pct={pct} size={82} stroke={7} color="#fff" bg="rgba(255,255,255,0.18)">
        <div style={{ fontSize: 20, fontWeight: 800, fontFamily: C.mono, color: "#fff", lineHeight: 1 }}>{pct}%</div>
        <div style={{ fontSize: 9, color: "rgba(255,255,255,0.72)", fontWeight: 600, marginTop: 2 }}>완료율</div>
      </Donut>
      <div className="lfw-hero-mid">
        <div className="lfw-hero-label">오늘의 진행률</div>
        <div className="lfw-hero-line">
          <span className="lfw-hero-pct">{pct}%</span>
          <span className="lfw-hero-count">
            완료 {completedToday}건 · 남음 {openFaults}건
          </span>
        </div>
      </div>
      <div className="lfw-hero-tiles">
        <div className="lfw-hero-tile">
          <span>긴급</span>
          <b>{urgent}</b>
        </div>
        <div className="lfw-hero-tile">
          <span>초과</span>
          <b>{overdue}</b>
        </div>
      </div>
    </div>
  );
}

// ── KPI 카드 (가짜 분모·진행바 없이 실제 숫자만) ───────
function KpiCard({
  label,
  value,
  unit = "건",
  sub,
  color,
  icon,
}: {
  label: string;
  value: number;
  unit?: string;
  sub: string;
  color: string;
  icon: (s: number) => React.ReactNode;
}) {
  return (
    <UiCard padding="14px 16px">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <div
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            background: `${color}14`,
            color,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {icon(15)}
        </div>
        <span style={{ fontSize: 12.5, color: LF.muted, fontWeight: 700 }}>{label}</span>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 4, marginBottom: 8 }}>
        <span style={{ fontSize: 28, fontWeight: 800, color: LF.text, fontFamily: C.mono, letterSpacing: "-1px", lineHeight: 1 }}>
          {value}
        </span>
        <span style={{ fontSize: 11.5, color: LF.faint, fontWeight: 600 }}>{unit}</span>
      </div>
      <div
        style={{
          borderTop: `1px solid ${LF.border}`,
          paddingTop: 8,
          fontSize: 11.5,
          color: LF.muted,
          fontWeight: 600,
          lineHeight: 1.4,
        }}
      >
        {sub}
      </div>
    </UiCard>
  );
}

function SectionTitle({ title, count, onMore }: { title: string; count: number; onMore: () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 4px 10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 15, fontWeight: 800, color: LF.text, letterSpacing: "-0.4px" }}>{title}</span>
        <span
          style={{
            padding: "1px 8px",
            borderRadius: 6,
            background: LF.accentSoft,
            color: LF.accent,
            fontSize: 11,
            fontWeight: 800,
            fontFamily: C.mono,
          }}
        >
          {count}
        </span>
      </div>
      <button
        onClick={onMore}
        style={{
          background: "none",
          border: "none",
          color: LF.accent,
          fontSize: 12.5,
          fontWeight: 700,
          cursor: "pointer",
          padding: 0,
          display: "flex",
          alignItems: "center",
          gap: 2,
        }}
      >
        전체 보기 · {count} {Icon.chevronRight(14)}
      </button>
    </div>
  );
}

function IconChip({ icon, color, size = 36 }: { icon: (s: number) => React.ReactNode; color: string; size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: 10,
        flexShrink: 0,
        background: `${color}12`,
        color,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        border: `1px solid ${color}20`,
      }}
    >
      {icon(size * 0.5)}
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
  const color = urgent ? C.red : status === "접수대기" ? C.amber : C.inkFaint;
  const badge = urgent ? "긴급" : status;
  return (
    <UiCard accent={color} onClick={onClick} style={{ marginBottom: 8 }}>
      <div style={{ padding: "12px 14px", display: "flex", alignItems: "center", gap: 12 }}>
        <IconChip icon={Icon.wrench} color={color} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}>
            <span style={{ padding: "2px 7px", borderRadius: 6, background: `${color}15`, color, fontSize: 11, fontWeight: 800 }}>
              {badge}
            </span>
            <span style={{ fontSize: 11.5, color: LF.muted, fontWeight: 600 }}>{status}</span>
          </div>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: LF.text, marginBottom: 2 }}>
            {siteName} {hogiNo && <span style={{ color: LF.faint, fontWeight: 500, fontSize: 12 }}>· {hogiNo}</span>}
          </div>
          <div
            style={{
              fontSize: 12,
              fontWeight: 500,
              color: LF.muted,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {content}
          </div>
        </div>
        <div style={{ fontSize: 11, color: LF.faint, fontWeight: 600, flexShrink: 0, fontFamily: C.mono }}>
          {timeAgo(createdAt)}
        </div>
      </div>
    </UiCard>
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
  const color = overdue ? C.red : imminent ? C.amber : C.primary;
  const badgeText = overdue ? `D+${Math.abs(d)}` : `D-${d}`;

  return (
    <UiCard accent={color} onClick={onClick} style={{ marginBottom: 8 }}>
      <div style={{ padding: "12px 14px", display: "flex", alignItems: "center", gap: 12 }}>
        <span
          style={{
            flexShrink: 0,
            width: 46,
            height: 46,
            borderRadius: "50%",
            border: `3px solid ${color}`,
            background: `${color}0d`,
            color,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: C.mono,
            fontSize: badgeText.length > 4 ? 10.5 : 12,
            fontWeight: 800,
            letterSpacing: "-0.4px",
            lineHeight: 1,
          }}
        >
          {badgeText}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: LF.text, marginBottom: 3 }}>{siteName}</div>
          <div style={{ fontSize: 12, fontWeight: 500, color: LF.muted, display: "flex", alignItems: "center", gap: 5 }}>
            {hogiNo && (
              <span style={{ padding: "2px 7px", borderRadius: 6, background: `${color}12`, color, fontWeight: 800, fontSize: 11 }}>
                {hogiNo}
              </span>
            )}
            <span style={{ fontFamily: C.mono }}>
              {applcEnDt.slice(4, 6)}.{applcEnDt.slice(6, 8)}
            </span>
          </div>
        </div>
        <span style={{ color: LF.faint }}>{Icon.chevronRight(16)}</span>
      </div>
    </UiCard>
  );
}

// ── 자재 아이템 ─────────────────────────
function MaterialItemRow({ m, onClick }: { m: any; onClick: () => void }) {
  const siteName = pick(m, ["site_name"], "현장명 없음");
  const materialName = pick(m, ["material_name", "item_name", "material", "name"], "자재명 없음");
  const quantity = pick(m, ["quantity", "qty", "count"], "-");
  const status = pick(m, ["status"], "접수");
  const statusColor: Record<string, string> = { 접수: C.amber, 수령: C.primary, 교체완료: C.green };
  const color = statusColor[status] ?? C.inkDim;
  const steps = ["접수", "수령", "교체완료"];
  const currentStep = steps.indexOf(status);
  return (
    <UiCard accent={color} onClick={onClick} style={{ marginBottom: 8 }}>
      <div style={{ padding: "12px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
          <IconChip icon={Icon.box} color={C.purple} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: LF.text, marginBottom: 2 }}>
              {materialName}{" "}
              <span style={{ color: LF.faint, fontFamily: C.mono, fontWeight: 500, fontSize: 12 }}>×{quantity}</span>
            </div>
            <div style={{ fontSize: 12, fontWeight: 500, color: LF.muted }}>{siteName}</div>
          </div>
          <span style={{ padding: "2px 7px", borderRadius: 6, fontSize: 11, fontWeight: 800, background: `${color}14`, color }}>
            {status}
          </span>
        </div>
        <div style={{ display: "flex", gap: 3 }}>
          {steps.map((s, idx) => (
            <div key={idx} style={{ flex: 1, height: 3, borderRadius: 2, background: idx <= currentStep ? color : LF.border }} />
          ))}
        </div>
      </div>
    </UiCard>
  );
}

// ── 메인 페이지 ─────────────────────────
export default function WorkPage() {
  const router = useRouter();
  const [userRaw, setUserRaw] = useState<any>(null);
  const [faults, setFaults] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [inspects, setInspects] = useState<any[]>([]);
  const [activeSites, setActiveSites] = useState(0);
  const [completedToday, setCompletedToday] = useState(0);

  useEffect(() => {
    fetchAll();
    const t = setInterval(fetchAll, 60000);
    return () => clearInterval(t);
  }, []);

  async function fetchAll() {
    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id;
    if (!uid) return;

    // 1) 로그인 사용자 정보
    const { data: userData, error: userErr } = await supabase.from("users").select("*").eq("id", uid).single();
    if (userErr) console.error("USER QUERY ERROR:", userErr.message);
    setUserRaw(userData);

    const team = pick(userData, ["team", "team_name"], "");
    // 개인 계정: 팀 대신 내 워크스페이스(company_id) 기준으로 조회한다
    const personal = accountTypeOf(userData) === "personal";
    const companyId = pick(userData, ["company_id"], null);

    // 2) 고장 (회사: team 컬럼 / 개인: company_id)
    let faultQuery = supabase.from("fault_reports").select("*").order("created_at", { ascending: true }).limit(30);
    faultQuery = personal ? faultQuery.eq("company_id", companyId ?? "") : faultQuery.eq("team", team);
    const { data: faultData, error: faultErr } = await faultQuery;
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

    // 3) 자재 (회사: team 컬럼 / 개인: company_id)
    let materialQuery = supabase.from("material_requests").select("*").order("requested_at", { ascending: true }).limit(30);
    materialQuery = personal ? materialQuery.eq("company_id", companyId ?? "") : materialQuery.eq("team", team);
    const { data: materialData, error: matErr } = await materialQuery;
    if (matErr) console.error("MATERIAL QUERY ERROR:", matErr.message);
    const pendingMaterials = (materialData ?? []).filter((m) => pick(m, ["status"]) !== "교체완료");
    setMaterials(pendingMaterials);

    // 4) 현장 목록(개인: company_id 전체 / 회사: 팀 기준) → 검사 필터 및 담당 현장 수
    const userTeamName = pick(userData, ["team"], "");
    const userCompanyId = companyId;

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

    setActiveSites(siteIds.length);

    if (siteIds.length === 0) {
      setInspects([]);
    } else {
      const { data: inspectData, error: inspErr } = await supabase
        .from("safety_inspections")
        .select("id, site_name, hogi_no, applc_en_dt, site_id")
        .in("site_id", siteIds);

      if (inspErr) {
        console.error("INSPECT QUERY ERROR:", inspErr.message);
        setInspects([]);
      } else {
        const latestByKey = new Map<string, any>();
        (inspectData ?? []).forEach((row: any) => {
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
    }
  }

  async function handleLogout() {
    if (!confirm("로그아웃 하시겠습니까?")) return;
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

  const _now = new Date();
  const _weekday = ["일", "월", "화", "수", "목", "금", "토"][_now.getDay()];
  const dateLabel = `${_now.getMonth() + 1}월 ${_now.getDate()}일 ${_weekday}요일`;
  const headerEyebrow = [
    dateLabel,
    !personal && teamName && teamName !== "-" ? teamName : "",
    !personal && companyName && companyName !== "-" ? companyName : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const headerTitle = userName && userName !== "이름없음" ? `${userName}님 작업 홈` : "작업 홈";

  const quickActions: { label: string; sub: string; href: string; icon: React.ReactNode; color: string; pri?: boolean }[] = [
    { label: "고장 신고", sub: "현장 즉시 접수", href: "/fault", icon: LIcon.plus(18), color: C.primary, pri: true },
    { label: "검사 조회", sub: "임박·초과 검사 확인", href: "/inspect", icon: Icon.clipboard(16), color: C.amber },
    { label: "자재 신청", sub: "필요 자재 요청", href: "/material", icon: Icon.box(16), color: C.purple },
    { label: "각종서류", sub: "소견서 · 사진철", href: "/docs", icon: Icon.fileText(16), color: C.primary },
  ];

  const quickTools: { label: string; sub: string; href: string; icon: React.ReactNode; color: string }[] = [
    { label: "점검 지도", sub: "현장 점검 지도", href: "/inspection", icon: LIcon.mapPin(16), color: C.primary },
    { label: "견적서", sub: "견적 작성·승인", href: "/quote", icon: LIcon.quote(16), color: C.green },
    { label: "소견서", sub: "사전통보 보고서", href: "/docs/opinion", icon: LIcon.doc(16), color: C.purple },
    { label: "에러검색", sub: "에러코드 검색", href: "/error-search", icon: LIcon.search(16), color: C.amber },
  ];

  return (
    <div style={{ minHeight: "100vh", background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      <PageHeader
        maxWidth={1160}
        eyebrow={headerEyebrow}
        title={headerTitle}
        right={
          <>
            <UiButton
              variant="secondary"
              height={34}
              aria-label="설정"
              title="설정"
              onClick={() => router.push("/settings")}
              icon={Icon.settings(16)}
            />
            <UiButton
              variant="secondary"
              height={34}
              aria-label="로그아웃"
              title="로그아웃"
              onClick={handleLogout}
              icon={Icon.logout(16)}
              style={{ color: LF.danger }}
            />
          </>
        }
      />

      <div className="lfw-wrap">
        <div className="lfw-grid">
          {/* ── 히어로: 오늘의 진행률 ── */}
          <div className="lfw-hero">
            <ProgressHero
              completedToday={completedToday}
              openFaults={faults.length}
              urgent={urgentCount}
              overdue={overdueInspectCount}
            />
          </div>

          {/* ── 빠른 실행 2×2 ── */}
          <div className="lfw-quick">
            {quickActions.map((a) => (
              <button
                key={a.href}
                type="button"
                className={"lfw-qa" + (a.pri ? " pri" : "")}
                onClick={() => router.push(a.href)}
              >
                <span
                  className="lfw-qa-ic"
                  style={a.pri ? undefined : { background: `${a.color}14`, color: a.color }}
                >
                  {a.icon}
                </span>
                <span className="lfw-qa-tx">
                  <span className="lfw-qa-t">{a.label}</span>
                  <span className="lfw-qa-s">{a.sub}</span>
                </span>
                <span className="lfw-qa-arrow">{Icon.chevronRight(16)}</span>
              </button>
            ))}
          </div>

          {/* ── KPI 4 카드 ── */}
          <div className="lfw-kpi">
            <KpiCard
              label="긴급 고장"
              value={urgentCount}
              unit="건"
              sub={`긴급 ${urgentCount}건 · 접수대기 ${waitingFaultCount}`}
              color={C.red}
              icon={Icon.alert}
            />
            <KpiCard
              label="임박 검사"
              value={imminentInspectCount}
              unit="건"
              sub={`임박 ${imminentInspectCount}건 · 초과 ${overdueInspectCount}건`}
              color={C.amber}
              icon={Icon.clock}
            />
            <KpiCard
              label="자재 대기"
              value={materials.length}
              unit="건"
              sub={materialBreakdown || "신청 중인 자재 없음"}
              color={C.purple}
              icon={Icon.box}
            />
            <KpiCard
              label="담당 현장"
              value={activeSites}
              unit="곳"
              sub={!personal && teamName && teamName !== "-" ? `${teamName} · 담당 ${activeSites}곳` : `담당 ${activeSites}곳`}
              color={C.primary}
              icon={Icon.building}
            />
          </div>

          {/* ── 왼쪽: 우선 처리 ── */}
          <div className="lfw-col lfw-left">
            <section>
              <SectionTitle title="고장접수" count={faults.length} onMore={() => router.push("/fault")} />
              {faults.length === 0 ? (
                <div className="lfw-empty-ok">
                  <span className="lfw-empty-ic">{LIcon.check(14)}</span>
                  <span className="lfw-empty-t">현재 처리할 고장이 없어요</span>
                  <span className="lfw-empty-s">새 고장이 접수되면 바로 표시돼요</span>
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
                <p style={{ fontSize: 13, color: LF.faint, padding: "8px 4px" }}>임박한 검사가 없습니다</p>
              ) : (
                <>
                  {inspects.slice(0, 6).map((i, idx) => (
                    <InspectItemRow key={i.id ?? idx} i={i} onClick={() => router.push("/inspect")} />
                  ))}
                  <div className="lfw-insp-foot">
                    <div className="lfw-insp-sum">
                      <span className="lfw-insp-dot" />
                      <span style={{ color: overdueInspectCount > 0 ? LF.danger : LF.textSoft }}>
                        기한 초과 {overdueInspectCount}건
                      </span>
                      <span style={{ color: LF.faint }}>·</span>
                      <span style={{ color: imminentInspectCount > 0 ? LF.warn : LF.textSoft }}>
                        3일 내 임박 {imminentInspectCount}건
                      </span>
                      <span className="lfw-insp-note">급한 순 6건 표시</span>
                    </div>
                    <button type="button" className="lfw-insp-link" onClick={() => router.push("/inspect")}>
                      검사 관리 열기 ›
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>

          {/* ── 오른쪽: 자재 · 도구 ── */}
          <div className="lfw-col lfw-right">
            <section>
              <SectionTitle title="자재신청" count={materials.length} onMore={() => router.push("/material")} />
              {materials.length === 0 ? (
                <p style={{ fontSize: 13, color: LF.faint, padding: "8px 4px" }}>신청 중인 자재가 없습니다</p>
              ) : (
                materials.slice(0, 3).map((m, idx) => (
                  <MaterialItemRow key={m.id ?? idx} m={m} onClick={() => router.push("/material")} />
                ))
              )}
            </section>

            <section>
              <div style={{ padding: "2px 4px 10px" }}>
                <span style={{ fontSize: 15, fontWeight: 800, color: LF.text, letterSpacing: "-0.4px" }}>자주 쓰는 도구</span>
              </div>
              <div className="lfw-tools">
                {quickTools.map((t) => (
                  <button key={t.href} type="button" className="lfw-tool" onClick={() => router.push(t.href)}>
                    <span className="lfw-tool-ic" style={{ background: `${t.color}14`, color: t.color }}>
                      {t.icon}
                    </span>
                    <span style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                      <span className="lfw-tool-t">{t.label}</span>
                      <span className="lfw-tool-s">{t.sub}</span>
                    </span>
                    <span className="lfw-tool-arrow">{Icon.chevronRight(16)}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>

      <TabBar active="home" />
    </div>
  );
}
