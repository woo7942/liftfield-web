"use client";
import { supabaseReset } from '@/lib/supabase-reset'; // lf-auth-reset-v3

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import UiCard from "@/components/ui/UiCard";
import UiButton from "@/components/ui/UiButton";
import { useToast, useConfirm } from "@/components/ui/UiFeedbackProvider";
import AgentApiKeyCard from "@/components/settings/AgentApiKeyCard";
import MemberApiKeyCard from "@/components/settings/MemberApiKeyCard";
import { LF, lfSelectStyle } from "@/lib/ui-tokens";
import { fetchUserProfile } from "@/lib/account";
import {
  EXAM_SETTING_EVENT,
  EXAM_SETTING_LS_KEY,
  isMissingColumnError,
  isMissingTableError,
} from "@/lib/examAlerts";
import {
  LF_PREFS_EVENT,
  START_PAGE_OPTIONS,
  THEME_OPTIONS,
  getDefaultStartPage,
  getDefaultTeamScope,
  getFontScale,
  getNotifPrefs,
  getTheme,
  resetDisplayPrefs,
  setDefaultStartPage,
  setDefaultTeamScope,
  setFontScale,
  setNotifPref,
  setTheme,
  type LfFontScale,
  type LfNotifPrefs,
  type LfStartPage,
  type LfTeamScope,
  type LfTheme,
} from "@/lib/userPrefs";

const Icon = {
  user: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  ),
  lock: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0110 0v4" />
    </svg>
  ),
  alertTriangle: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M10.3 3.9L2.2 18a2 2 0 001.7 3h16.2a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  ),
  building: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M3 21h18" />
      <path d="M5 21V7l7-4 7 4v14" />
      <path d="M9 10h.01M15 10h.01M9 14h.01M15 14h.01M9 18h.01M15 18h.01" />
    </svg>
  ),
  bell: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 8a6 6 0 10-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
      <path d="M10 21h4" />
    </svg>
  ),
  sun: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  ),
  sliders: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
    </svg>
  ),
  phone: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M11 18h2" />
    </svg>
  ),
};

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <UiCard padding={18} style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <div style={{ width: 28, height: 28, borderRadius: 8, background: LF.accentSoft, color: LF.accent, display: "flex", alignItems: "center", justifyContent: "center" }}>{icon}</div>
        <span style={{ fontSize: 14.5, fontWeight: 800, color: LF.text }}>{title}</span>
      </div>
      {children}
    </UiCard>
  );
}

function Row({
  title,
  desc,
  children,
  testid,
}: {
  title: string;
  desc?: React.ReactNode;
  children?: React.ReactNode;
  testid?: string;
}) {
  return (
    <div className="lf-set-row" data-testid={testid}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="lf-set-rt">{title}</div>
        {desc && <div className="lf-set-rd">{desc}</div>}
      </div>
      {children && <div style={{ flex: "none", display: "flex", alignItems: "center" }}>{children}</div>}
    </div>
  );
}

function Switch({
  on,
  onToggle,
  label,
  testid,
  disabled,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  testid: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-testid={testid}
      data-on={on ? "1" : "0"}
      disabled={disabled}
      onClick={onToggle}
      className="lf-set-switch"
      style={{
        flex: "none", width: 54, height: 32, borderRadius: 16, border: "none",
        cursor: disabled ? "default" : "pointer", padding: 0,
        background: on ? "var(--lf-switch-on, #2563EB)" : "var(--lf-switch-off, #cbd5e1)",
        position: "relative", transition: "background .15s ease",
        opacity: disabled ? 0.7 : 1,
      }}
    >
      <span
        style={{
          position: "absolute", top: 3, left: on ? 25 : 3,
          width: 26, height: 26, borderRadius: "50%", background: "#fff",
          boxShadow: "0 1px 3px rgba(15,23,42,.25)", transition: "left .15s ease",
        }}
      />
    </button>
  );
}

function Seg<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  testidPrefix,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  testidPrefix: string;
}) {
  return (
    <div className="lf-seg" role="group" aria-label={ariaLabel}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value || "default"}
            type="button"
            className={`lf-seg-btn${on ? " on" : ""}`}
            aria-pressed={on}
            data-testid={`${testidPrefix}-${o.value || "default"}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

type PushPerm = "granted" | "default" | "denied" | "unsupported";

function readPushPermission(): PushPerm {
  try {
    if (typeof window === "undefined" || typeof Notification === "undefined") return "unsupported";
    const p = Notification.permission;
    if (p === "granted" || p === "denied") return p;
    return "default";
  } catch {
    return "unsupported";
  }
}

function pushPermLabel(p: PushPerm): string {
  if (p === "granted") return "허용됨";
  if (p === "unsupported") return "미지원";
  return "미허용";
}

export default function SettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [uid, setUid] = useState<string>("");
  const [email, setEmail] = useState<string>("");
  const [companyId, setCompanyId] = useState<string>("");
  const [role, setRole] = useState<string>("");
  const [superAdmin, setSuperAdmin] = useState(false);
  const [accountType, setAccountType] = useState<'personal' | 'company'>('company');

  // 검사일정 알림 ON/OFF (회사 계정 · exam_alert_settings 저장 · 테이블 미적용 시 localStorage fallback)
  const [examAlertOn, setExamAlertOn] = useState(true);
  const [examAlertLocalOnly, setExamAlertLocalOnly] = useState(false);
  const [examAlertSaving, setExamAlertSaving] = useState(false);

  // 화면·알림·현장 편의 (이 기기 localStorage — lib/userPrefs)
  const [theme, setThemeState] = useState<LfTheme>("light");
  const [fontScale, setFontScaleState] = useState<LfFontScale>("normal");
  const [notif, setNotif] = useState<LfNotifPrefs>({ fault: true, status: true, weekly: true });
  const [startPage, setStartPageState] = useState<LfStartPage>("");
  const [teamScope, setTeamScopeState] = useState<LfTeamScope>("all");
  const [pushPerm, setPushPerm] = useState<PushPerm>("default");

  const [name, setName] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [pwSending, setPwSending] = useState(false);
  const [pwSent, setPwSent] = useState(false);

  const [showWithdrawConfirm, setShowWithdrawConfirm] = useState(false);
  const [withdrawAgree, setWithdrawAgree] = useState(false);
  const [withdrawTyped, setWithdrawTyped] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);

  const refreshLocalPrefs = useCallback(() => {
    setThemeState(getTheme());
    setFontScaleState(getFontScale());
    setNotif(getNotifPrefs());
    setStartPageState(getDefaultStartPage());
    setTeamScopeState(getDefaultTeamScope());
    setPushPerm(readPushPermission());
  }, []);

  useEffect(() => {
    refreshLocalPrefs();
    const onPrefs = () => refreshLocalPrefs();
    window.addEventListener(LF_PREFS_EVENT, onPrefs);
    window.addEventListener("storage", onPrefs);
    return () => {
      window.removeEventListener(LF_PREFS_EVENT, onPrefs);
      window.removeEventListener("storage", onPrefs);
    };
  }, [refreshLocalPrefs]);

  useEffect(() => {
    const init = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) { router.push("/login"); return; }
      setUid(session.user.id);
      setEmail(session.user.email || "");

      const { data, accountType } = await fetchUserProfile(session.user.id, "name, role, company_id, team, super_admin, is_active");

      if (!data) { router.push("/login"); return; }
      if (data.is_active === false) {
        await supabase.auth.signOut();
        toast.error("탈퇴 처리된 계정입니다.");
        router.push("/login");
        return;
      }
      setName(data.name || "");
      setRole(data.role || "");
      setCompanyId(data.company_id || "");
      setSuperAdmin(data.super_admin === true);
      setAccountType(accountType);

      // 검사일정 알림 수신 설정 읽기 (회사 계정만)
      if (accountType !== 'personal' && data.company_id) {
        try {
          const { data: srow, error: serr } = await supabase
            .from('exam_alert_settings')
            .select('*')
            .eq('user_id', session.user.id)
            .maybeSingle();
          if (serr) {
            let ls: string | null = null;
            try { ls = window.localStorage.getItem(EXAM_SETTING_LS_KEY); } catch {}
            setExamAlertOn(ls !== '0');
            setExamAlertLocalOnly(true);
          } else if (srow) {
            setExamAlertOn(srow.enabled !== false);
          } else {
            setExamAlertOn(true);
          }
        } catch {
          setExamAlertOn(true);
          setExamAlertLocalOnly(true);
        }
      }
      setLoading(false);
    };
    init();
  }, [router]);

  const isAdmin = role === "admin" || superAdmin;
  const isPersonal = accountType === 'personal';

  const handleToggleExamAlert = async () => {
    if (examAlertSaving) return;
    const next = !examAlertOn;
    setExamAlertOn(next);
    setExamAlertSaving(true);
    try { window.localStorage.setItem(EXAM_SETTING_LS_KEY, next ? '1' : '0'); } catch {}

    if (!examAlertLocalOnly) {
      const iso = new Date().toISOString();
      let res = await supabase.from('exam_alert_settings').upsert(
        { user_id: uid, company_id: companyId, enabled: next, updated_at: iso },
        { onConflict: 'user_id' }
      );
      if (res.error && isMissingColumnError(res.error, 'updated_at')) {
        res = await supabase.from('exam_alert_settings').upsert(
          { user_id: uid, company_id: companyId, enabled: next },
          { onConflict: 'user_id' }
        );
      }
      if (res.error) {
        if (isMissingTableError(res.error)) {
          setExamAlertLocalOnly(true);
        } else {
          setExamAlertOn(!next);
          toast.error('설정 저장 실패: ' + (res.error.message || '잠시 후 다시 시도해 주세요'));
          setExamAlertSaving(false);
          return;
        }
      }
    }

    try { window.dispatchEvent(new CustomEvent(EXAM_SETTING_EVENT, { detail: { enabled: next } })); } catch {}
    setExamAlertSaving(false);
  };

  const handleToggleNotif = (key: keyof LfNotifPrefs) => {
    const next = setNotifPref(key, !notif[key]);
    setNotif(next);
  };

  const handleSaveName = async () => {
    if (!name.trim()) { toast.info("이름을 입력해주세요."); return; }
    setNameSaving(true);
    try {
      const { error } = await supabase.from("users").update({ name: name.trim() }).eq("id", uid);
      if (error) throw error;
      toast.success("저장되었습니다.");
    } catch (e: any) {
      toast.error("저장 실패: " + e.message);
    } finally {
      setNameSaving(false);
    }
  };

  const handleSendPasswordReset = async () => {
    if (!email) { toast.error("계정 이메일을 확인할 수 없습니다."); return; }
    setPwSending(true);
    try {
      const { error } = await supabaseReset.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      setPwSent(true);
    } catch (e: any) {
      toast.error("메일 발송 실패: " + e.message);
    } finally {
      setPwSending(false);
    }
  };

  const handleResetDisplayPrefs = async () => {
    if (!(await confirm({
      title: "화면 설정을 처음 상태로 되돌릴까요?",
      body: "저장된 화면 설정(테마·글자 크기·알림·기본 화면)을 처음 상태로 되돌릴까요?\n검사일정 알림과 계정 정보는 그대로 남아요.",
      confirmLabel: "되돌리기",
    }))) return;
    resetDisplayPrefs();
    refreshLocalPrefs();
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  const handleWithdraw = async () => {
    if (!withdrawAgree) { toast.info("안내 사항에 동의해주세요."); return; }
    if (withdrawTyped !== "탈퇴합니다") { toast.info('"탈퇴합니다"를 정확히 입력해주세요.'); return; }

    setWithdrawing(true);
    try {
      // 회사 계정만 "유일한 관리자" 탈퇴 가드를 적용 — 개인은 1인 워크스페이스라 바로 탈퇴 가능
      if (isAdmin && !isPersonal) {
        const { count, error: cntErr } = await supabase
          .from("users")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId)
          .or("role.eq.admin,super_admin.eq.true")
          .eq("is_active", true)
          .neq("id", uid);
        if (cntErr) throw cntErr;
        if (!count || count === 0) {
          toast.error("현재 회사 내 유일한 관리자입니다.\n다른 팀원을 관리자로 지정한 뒤 탈퇴해주세요.");
          setWithdrawing(false);
          return;
        }
      }

      const { error } = await supabase.from("users").update({
        is_active: false,
        deactivated_at: new Date().toISOString(),
      }).eq("id", uid);
      if (error) throw error;

      await supabase.auth.signOut();
      toast.success("탈퇴 처리되었습니다. 그동안 이용해주셔서 감사합니다.");
      router.push("/login");
    } catch (e: any) {
      toast.error("탈퇴 처리 실패: " + e.message);
    } finally {
      setWithdrawing(false);
    }
  };

  if (loading) {
    return <div style={{ minHeight: "100vh", background: LF.bg, padding: 40, textAlign: "center", color: LF.muted }}>불러오는 중...</div>;
  }

  const startOptions = START_PAGE_OPTIONS.filter((o) => o.value !== "/dashboard" || !isPersonal);

  return (
    <div style={{ minHeight: "100vh", background: LF.bg, color: LF.text, paddingBottom: 40 }}>
      <PageHeader backHref="/work" title="설정" maxWidth={480} />

      <div style={{ maxWidth: 480, margin: "0 auto", padding: "14px 16px 0" }}>

        {/* 계정 유형 */}
        <Card title="계정 유형" icon={Icon.user(14)}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              data-account-type={accountType}
              className="lf-set-badge"
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "5px 10px", borderRadius: 999, fontSize: 12.5, fontWeight: 800,
                background: isPersonal ? "var(--lf-chip-bg, #EEF2F6)" : "var(--lf-chip-bg-co, #EFF6FF)",
                color: isPersonal ? "var(--lf-chip-fg, #2B4257)" : "var(--lf-chip-fg-co, #1D4ED8)",
                border: `1px solid ${isPersonal ? "var(--lf-chip-line, #CBD5E1)" : "var(--lf-chip-line-co, #BFDBFE)"}`,
              }}
            >
              {isPersonal ? "👤 개인 계정" : "🏢 회사 계정"}
            </span>
          </div>
          <p style={{ fontSize: 12.5, color: LF.muted, marginTop: 10, lineHeight: 1.5 }}>
            {isPersonal
              ? "혼자 쓰는 1인 작업공간이에요. 회사 설정·팀원 초대·휴가 관리 없이 내 현장과 기록만 사용합니다."
              : "회사와 팀 단위로 함께 쓰는 계정이에요. 팀원 초대·권한 관리·승인 기능을 사용합니다."}
          </p>
        </Card>

        {/* 화면 표시 */}
        <Card title="화면 표시" icon={Icon.sun(14)}>
          <div className="lf-set-lab">테마</div>
          <Seg
            ariaLabel="테마"
            testidPrefix="theme-seg"
            value={theme}
            onChange={(v) => { setTheme(v); setThemeState(v); }}
            options={THEME_OPTIONS.map((o) => ({
              value: o.value,
              label: o.value === "light" ? "☀️ 라이트" : o.value === "dark" ? "🌙 다크" : "🖥️ 시스템 자동",
            }))}
          />
          <p className="lf-set-hint">누르는 즉시 앱 전체에 적용돼요. &lsquo;시스템 자동&rsquo;은 기기 설정(다크/라이트)을 따라가요.</p>

          <div className="lf-set-lab" style={{ marginTop: 16 }}>글자 크기</div>
          <Seg
            ariaLabel="글자 크기"
            testidPrefix="font-seg"
            value={fontScale}
            onChange={(v) => { setFontScale(v); setFontScaleState(v); }}
            options={[
              { value: "normal" as LfFontScale, label: "보통" },
              { value: "large" as LfFontScale, label: "크게" },
            ]}
          />
          <p className="lf-set-hint">&lsquo;크게&rsquo;는 글자와 화면을 약 6% 키워요. 인쇄 문서에는 적용되지 않아요.</p>
        </Card>

        {/* 알림 설정 */}
        <Card title="알림 설정" icon={Icon.bell(14)}>
          {!isPersonal && (
            <div className="lf-set-row" style={{ paddingTop: 0 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: LF.text }}>검사일정 알림 받기</div>
                <div style={{ fontSize: 12, color: LF.muted, marginTop: 4, lineHeight: 1.55 }}>
                  D-3 · D-1 · 당일 아침에 앱 안 알림(벨·배너)과 기기 알림(웹 푸시)으로 알려드려요.{" "}
                  {isAdmin ? "관리자는 전체 팀을 팀별로 묶은 요약 1건으로 받아요." : "내 팀 검사 일정만 받아요."}
                </div>
              </div>
              <div style={{ flex: "none", display: "flex", alignItems: "center" }}>
                <Switch
                  on={examAlertOn}
                  onToggle={handleToggleExamAlert}
                  label="검사일정 알림 받기"
                  testid="exam-alert-switch"
                  disabled={examAlertSaving}
                />
              </div>
            </div>
          )}
          {!isPersonal && (
            <div
              data-testid="exam-alert-state"
              style={{ marginTop: 8, fontSize: 12, fontWeight: 700, color: examAlertOn ? "var(--lf-on-text, #1D4F7C)" : LF.muted }}
            >
              {examAlertOn ? "● ON · 받는 중" : "○ OFF · 받지 않음"}
            </div>
          )}
          {!isPersonal && examAlertLocalOnly && (
            <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 6, lineHeight: 1.5 }}>
              저장소가 아직 준비되지 않아 이 기기에만 저장돼요. (SQL 적용 후 자동으로 계정에 저장됩니다)
            </p>
          )}
          {!isPersonal && examAlertOn && (
            <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 6, lineHeight: 1.55 }}>
              기기 알림(잠금화면)은 화면 오른쪽 🔔 벨 → [켜기]에서 한 번만 권한을 허용해 주세요.
            </p>
          )}
          {!isPersonal && !isAdmin && (
            <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 4, lineHeight: 1.5 }}>
              검사 일정이 D-3 안에 새로 잡히면 다음 아침에 바로 1차 알림이 가요.
            </p>
          )}

          <Row
            title="고장접수 알림"
            desc="우리 팀에 새 고장이 접수되면 앱 안 알림으로 알려드려요."
            testid="notif-fault-row"
          >
            <Switch on={notif.fault} onToggle={() => handleToggleNotif("fault")} label="고장접수 알림" testid="notif-fault-switch" />
          </Row>
          <Row
            title="자재·견적·휴가 상태 변경 알림"
            desc="승인·반려·처리완료처럼 상태가 바뀌면 앱 안 알림으로 알려드려요."
            testid="notif-status-row"
          >
            <Switch on={notif.status} onToggle={() => handleToggleNotif("status")} label="상태 변경 알림" testid="notif-status-switch" />
          </Row>
          {isAdmin && (
            <Row
              title="월요일 주간 경영 요약"
              desc="매주 월요일 아침, 지난주 현장·견적 요약을 관리자에게 보내요."
              testid="notif-weekly-row"
            >
              <Switch on={notif.weekly} onToggle={() => handleToggleNotif("weekly")} label="월요일 주간 경영 요약" testid="notif-weekly-switch" />
            </Row>
          )}

          <div className="lf-set-perm" data-testid="push-permission">
            브라우저 알림 권한 · <b data-perm={pushPerm}>{pushPermLabel(pushPerm)}</b>
          </div>
        </Card>

        {/* 현장 편의 */}
        <Card title="현장 편의" icon={Icon.sliders(14)}>
          <div className="lf-set-lab">기본 시작 화면</div>
          <select
            className="lf-select lf-set-select"
            aria-label="기본 시작 화면"
            data-testid="start-page-select"
            value={startPage}
            onChange={(e) => { const v = e.target.value as LfStartPage; setDefaultStartPage(v); setStartPageState(v); }}
            style={{ ...lfSelectStyle, width: "100%", height: 44, borderRadius: 12, fontSize: 14 }}
          >
            {startOptions.map((o) => (
              <option key={o.value || "default"} value={o.value}>{o.label}</option>
            ))}
          </select>
          <p className="lf-set-hint">&lsquo;기본 흐름&rsquo;은 지금처럼 로그인 후 계정 유형에 맞는 화면으로 이동해요.</p>

          {!isPersonal && (
            <>
              <div className="lf-set-lab" style={{ marginTop: 16 }}>일정 기본 보기</div>
              <Seg
                ariaLabel="일정 기본 보기"
                testidPrefix="teamscope-seg"
                value={teamScope}
                onChange={(v) => { setDefaultTeamScope(v); setTeamScopeState(v); }}
                options={[
                  { value: "all" as LfTeamScope, label: "전체 팀" },
                  { value: "mine" as LfTeamScope, label: "내 팀" },
                ]}
              />
              <p className="lf-set-hint">팀별 현장을 열 때 처음 보여줄 범위예요. &lsquo;내 팀&rsquo;을 고르면 내 팀 현장만 먼저 보여줘요.</p>
            </>
          )}
        </Card>

        {/* 내 AI 연동 (현장 키) — 회사 팀원 전용 · 보안 마스킹 읽기 전용 (현장 편의 바로 아래) */}
        {!isPersonal && !isAdmin && (
          <MemberApiKeyCard uid={uid} companyId={companyId} />
        )}

        {/* AI 자동화 API 키 — 회사 관리자 전용 (개인 계정 미표시) */}
        {isAdmin && !isPersonal && (
          <AgentApiKeyCard uid={uid} companyId={companyId} name={name} role={role} superAdmin={superAdmin} />
        )}

        {/* 초대코드로 회사 합류 — 개인 계정 전용 진입점 */}
        {isPersonal && (
          <Card title="회사 합류" icon={Icon.building(14)}>
            <p style={{ fontSize: 12.5, color: LF.muted, marginBottom: 14, lineHeight: 1.5 }}>
              관리자에게 받은 초대코드가 있다면 회사·팀 계정으로 전환할 수 있어요.<br />
              내 현장과 기록을 함께 옮기거나, 빈 회사 계정으로 합류할 수 있습니다.
            </p>
            <UiButton
              variant="primary"
              fullWidth
              height={44}
              data-testid="settings-join-company"
              onClick={() => router.push("/join")}
            >
              초대코드로 회사 합류
            </UiButton>
          </Card>
        )}

        {/* 개인정보 변경 */}
        <Card title="개인정보" icon={Icon.user(14)}>
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11.5, color: LF.muted, fontWeight: 700, display: "block", marginBottom: 6 }}>이름</label>
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.text, fontSize: 14 }}
            />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11.5, color: LF.muted, fontWeight: 700, display: "block", marginBottom: 6 }}>이메일</label>
            <input value={email} disabled
              style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${LF.border}`, fontSize: 14, background: LF.surface2, color: LF.faint }} />
          </div>
          <UiButton variant="primary" fullWidth height={44} onClick={handleSaveName} disabled={nameSaving}>
            {nameSaving ? "저장 중..." : "저장하기"}
          </UiButton>
        </Card>

        {/* 비밀번호 변경 */}
        <Card title="비밀번호 변경" icon={Icon.lock(14)}>
          <p style={{ fontSize: 12.5, color: LF.muted, marginBottom: 14, lineHeight: 1.5 }}>
            가입하신 이메일({email})로 비밀번호 재설정 링크를 보내드립니다.<br />
            메일함에서 링크를 눌러 새 비밀번호를 설정해주세요.
          </p>
          <UiButton variant="tonal" fullWidth height={44} onClick={handleSendPasswordReset} disabled={pwSending || pwSent}>
            {pwSending ? "발송 중..." : pwSent ? "재설정 메일을 보냈습니다" : "비밀번호 재설정 메일 보내기"}
          </UiButton>
        </Card>

        {/* 기기·앱 관리 */}
        <Card title="기기·앱 관리" icon={Icon.phone(14)}>
          <Row title="현재 버전" desc="웹·앱 공통 최신 버전이에요.">
            <span className="lf-set-val" data-testid="app-version">LiftField v2</span>
          </Row>
          <Row title="로그인 이메일">
            <span className="lf-set-val lf-set-email" data-testid="settings-email">{email}</span>
          </Row>
          <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
            <UiButton variant="secondary" fullWidth height={44} data-testid="reset-display-prefs" onClick={handleResetDisplayPrefs}>
              저장된 화면 설정 초기화
            </UiButton>
            <UiButton variant="secondary" fullWidth height={44} data-testid="settings-logout" onClick={handleLogout}>
              로그아웃
            </UiButton>
          </div>
          <p className="lf-set-hint" style={{ marginTop: 10 }}>
            화면 설정은 이 기기에만 저장돼요. 초기화해도 검사일정 알림·계정 정보는 그대로예요.
          </p>
        </Card>

        {/* 회원 탈퇴 */}
        <Card title="회원 탈퇴" icon={Icon.alertTriangle(14)}>
          {!showWithdrawConfirm ? (
            <>
              <p style={{ fontSize: 12.5, color: LF.muted, marginBottom: 14, lineHeight: 1.5 }}>
                탈퇴 시 더 이상 이 계정으로 로그인할 수 없습니다.<br />
                신중하게 결정해주세요.
              </p>
              <UiButton variant="danger" fullWidth height={44} onClick={() => setShowWithdrawConfirm(true)}>
                회원 탈퇴하기
              </UiButton>
            </>
          ) : (
            <div>
              <div className="lf-set-dangerbox" style={{ background: "var(--lf-danger-soft, #FEF2F2)", border: "1px solid var(--lf-danger-line, #fecaca)", borderRadius: 10, padding: 14, marginBottom: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: "var(--lf-danger, #DC2626)", marginBottom: 6 }}>정말 탈퇴하시겠습니까?</div>
                <div style={{ fontSize: 12, color: "var(--lf-danger-text, #991b1b)", lineHeight: 1.6 }}>
                  탈퇴 즉시 계정 정보가 삭제되며, 이 작업은 되돌릴 수 없습니다.<br />
                  탈퇴 후에는 동일한 계정으로 다시 로그인할 수 없으니 신중하게 진행해주세요.
                </div>
              </div>

              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 12, fontSize: 12.5, color: LF.text, cursor: "pointer" }}>
                <input type="checkbox" checked={withdrawAgree} onChange={e => setWithdrawAgree(e.target.checked)} style={{ marginTop: 2 }} />
                <span>위 내용을 확인했으며, 탈퇴에 동의합니다.</span>
              </label>

              <div style={{ marginBottom: 14 }}>
                <label style={{ fontSize: 11.5, color: LF.muted, fontWeight: 700, display: "block", marginBottom: 6 }}>
                  계속하려면 아래 입력창에 <strong style={{ color: "var(--lf-danger, #DC2626)" }}>탈퇴합니다</strong> 를 입력해주세요.
                </label>
                <input
                  value={withdrawTyped}
                  onChange={e => setWithdrawTyped(e.target.value)}
                  placeholder="탈퇴합니다"
                  style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${LF.border}`, background: LF.surface, color: LF.text, fontSize: 14 }}
                />
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <UiButton variant="secondary" height={44}
                  onClick={() => { setShowWithdrawConfirm(false); setWithdrawAgree(false); setWithdrawTyped(""); }}
                  style={{ flex: 1 }}>
                  취소
                </UiButton>
                <UiButton variant="danger" height={44} onClick={handleWithdraw} disabled={withdrawing}
                  style={{ flex: 1 }}>
                  {withdrawing ? "처리 중..." : "탈퇴 확정"}
                </UiButton>
              </div>
            </div>
          )}
        </Card>

      </div>
    </div>
  );
}
