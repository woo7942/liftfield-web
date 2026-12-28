"use client";
import { supabaseReset } from '@/lib/supabase-reset'; // lf-auth-reset-v3

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import UiCard from "@/components/ui/UiCard";
import UiButton from "@/components/ui/UiButton";
import { LF } from "@/lib/ui-tokens";
import { fetchUserProfile } from "@/lib/account";
import {
  EXAM_SETTING_EVENT,
  EXAM_SETTING_LS_KEY,
  isMissingColumnError,
  isMissingTableError,
} from "@/lib/examAlerts";

const C = {
  bg: "#f3f5f9",
  surface: "#ffffff",
  ink: "#0f172a",
  inkDim: "#64748b",
  inkFaint: "#94a3b8",
  line: "#e2e8f0",
  primary: "#2563eb",
  primaryLight: "#dbeafe",
  red: "#dc2626",
  redBg: "#fef2f2",
  mono: "'Space Mono', monospace",
};

const Icon = {
  back: (s = 18) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  ),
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
};

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <UiCard padding={18} style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <div style={{ width: 28, height: 28, borderRadius: 8, background: LF.accentSoft, color: LF.accent, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {icon}
        </div>
        <span style={{ fontSize: 14.5, fontWeight: 800, color: LF.text }}>{title}</span>
      </div>
      {children}
    </UiCard>
  );
}

export default function SettingsPage() {
  const router = useRouter();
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

  const [name, setName] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [pwSending, setPwSending] = useState(false);
  const [pwSent, setPwSent] = useState(false);

  const [showWithdrawConfirm, setShowWithdrawConfirm] = useState(false);
  const [withdrawAgree, setWithdrawAgree] = useState(false);
  const [withdrawTyped, setWithdrawTyped] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);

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
        alert("탈퇴 처리된 계정입니다.");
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
          alert('설정 저장 실패: ' + (res.error.message || '잠시 후 다시 시도해 주세요'));
          setExamAlertSaving(false);
          return;
        }
      }
    }

    try { window.dispatchEvent(new CustomEvent(EXAM_SETTING_EVENT, { detail: { enabled: next } })); } catch {}
    setExamAlertSaving(false);
  };

  const handleSaveName = async () => {
    if (!name.trim()) { alert("이름을 입력해주세요."); return; }
    setNameSaving(true);
    try {
      const { error } = await supabase.from("users").update({ name: name.trim() }).eq("id", uid);
      if (error) throw error;
      alert("저장되었습니다.");
    } catch (e: any) {
      alert("저장 실패: " + e.message);
    } finally {
      setNameSaving(false);
    }
  };

  const handleSendPasswordReset = async () => {
    if (!email) { alert("계정 이메일을 확인할 수 없습니다."); return; }
    setPwSending(true);
    try {
      const { error } = await supabaseReset.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      setPwSent(true);
    } catch (e: any) {
      alert("메일 발송 실패: " + e.message);
    } finally {
      setPwSending(false);
    }
  };

  const handleWithdraw = async () => {
    if (!withdrawAgree) { alert("안내 사항에 동의해주세요."); return; }
    if (withdrawTyped !== "탈퇴합니다") { alert('"탈퇴합니다"를 정확히 입력해주세요.'); return; }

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
          alert("현재 회사 내 유일한 관리자입니다.\n다른 팀원을 관리자로 지정한 뒤 탈퇴해주세요.");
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
      alert("탈퇴 처리되었습니다. 그동안 이용해주셔서 감사합니다.");
      router.push("/login");
    } catch (e: any) {
      alert("탈퇴 처리 실패: " + e.message);
    } finally {
      setWithdrawing(false);
    }
  };

  if (loading) {
    return <div style={{ minHeight: "100vh", background: LF.bg, padding: 40, textAlign: "center", color: LF.muted }}>불러오는 중...</div>;
  }

  return (
    <div style={{ minHeight: "100vh", background: LF.bg, color: LF.text, paddingBottom: 40 }}>
      <PageHeader backHref="/work" title="설정" maxWidth={480} />

      <div style={{ maxWidth: 480, margin: "0 auto", padding: "14px 16px 0" }}>

        {/* 계정 유형 */}
        <Card title="계정 유형" icon={Icon.user(14)}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              data-account-type={accountType}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "5px 10px", borderRadius: 999, fontSize: 12.5, fontWeight: 800,
                background: isPersonal ? "#EEF2F6" : "#EFF6FF",
                color: isPersonal ? "#2B4257" : "#1D4ED8",
                border: `1px solid ${isPersonal ? "#CBD5E1" : "#BFDBFE"}`,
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

        {/* 검사 일정 알림 ON/OFF (회사 계정) */}
        {!isPersonal && (
          <Card title="검사 일정 알림" icon={Icon.bell(14)}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: LF.text }}>검사일정 알림 받기</div>
                <div style={{ fontSize: 12, color: LF.muted, marginTop: 4, lineHeight: 1.55 }}>
                  D-3 · D-1 · 당일 아침에 앱 안 알림(벨·배너)과 기기 알림(웹 푸시)으로 알려드려요.{" "}
                  {isAdmin ? "관리자는 전체 팀을 팀별로 묶은 요약 1건으로 받아요." : "내 팀 검사 일정만 받아요."}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={examAlertOn}
                aria-label="검사일정 알림 받기"
                data-testid="exam-alert-switch"
                data-on={examAlertOn ? "1" : "0"}
                disabled={examAlertSaving}
                onClick={handleToggleExamAlert}
                style={{
                  flex: "none", width: 54, height: 32, borderRadius: 16, border: "none",
                  cursor: examAlertSaving ? "default" : "pointer", padding: 0,
                  background: examAlertOn ? LF.accent : "#cbd5e1",
                  position: "relative", transition: "background .15s ease",
                  opacity: examAlertSaving ? 0.7 : 1,
                }}
              >
                <span
                  style={{
                    position: "absolute", top: 3, left: examAlertOn ? 25 : 3,
                    width: 26, height: 26, borderRadius: "50%", background: "#fff",
                    boxShadow: "0 1px 3px rgba(15,23,42,.25)", transition: "left .15s ease",
                  }}
                />
              </button>
            </div>
            <div
              data-testid="exam-alert-state"
              style={{ marginTop: 10, fontSize: 12, fontWeight: 700, color: examAlertOn ? "#1D4F7C" : "#64748B" }}
            >
              {examAlertOn ? "● ON · 받는 중" : "○ OFF · 받지 않음"}
            </div>
            {examAlertLocalOnly && (
              <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 6, lineHeight: 1.5 }}>
                저장소가 아직 준비되지 않아 이 기기에만 저장돼요. (SQL 적용 후 자동으로 계정에 저장됩니다)
              </p>
            )}
            {examAlertOn && (
              <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 6, lineHeight: 1.5 }}>
                기기 알림(잠금화면)은 화면 오른쪽 🔔 벨 → [켜기]에서 한 번만 권한을 허용해 주세요.
              </p>
            )}
            {!isAdmin && (
              <p style={{ fontSize: 11.5, color: LF.muted, marginTop: 4, lineHeight: 1.5 }}>
                검사 일정이 D-3 안에 새로 잡히면 다음 아침에 바로 1차 알림이 가요.
              </p>
            )}
          </Card>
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
              <div style={{ background: C.redBg, border: `1px solid #fecaca`, borderRadius: 10, padding: 14, marginBottom: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: C.red, marginBottom: 6 }}>정말 탈퇴하시겠습니까?</div>
                <div style={{ fontSize: 12, color: "#991b1b", lineHeight: 1.6 }}>
                  탈퇴 즉시 계정 정보가 삭제되며, 이 작업은 되돌릴 수 없습니다.<br />
                  탈퇴 후에는 동일한 계정으로 다시 로그인할 수 없으니 신중하게 진행해주세요.
                </div>
              </div>

              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 12, fontSize: 12.5, color: C.ink, cursor: "pointer" }}>
                <input type="checkbox" checked={withdrawAgree} onChange={e => setWithdrawAgree(e.target.checked)} style={{ marginTop: 2 }} />
                <span>위 내용을 확인했으며, 탈퇴에 동의합니다.</span>
              </label>

              <div style={{ marginBottom: 14 }}>
                <label style={{ fontSize: 11.5, color: LF.muted, fontWeight: 700, display: "block", marginBottom: 6 }}>
                  계속하려면 아래 입력창에 <strong style={{ color: LF.danger }}>탈퇴합니다</strong> 를 입력해주세요.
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
