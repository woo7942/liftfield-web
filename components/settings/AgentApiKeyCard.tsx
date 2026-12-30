"use client";
// components/settings/AgentApiKeyCard.tsx
// ─────────────────────────────────────────────────────────────
// /settings 「AI 자동화 API 키」 카드 (회사 관리자 전용 · 개인 계정 미표시)
//  · 상태 배지(활성/체험/읽기 전용) + 최초 관리자 키 받기 배너 + 발급(스코프·만료) + 1회 평문 모달(복사)
//  · 같은 회사 키 목록(마스킹) · 편집(이름·스코프·만료) · 회수(P1-1 공통 ConfirmSheet) · 최근 감사 로그
//  · 모든 요청은 로그인 세션의 access_token 을 Bearer 로 보내고, 응답 평문은 상태에만 두었다가 모달을 닫으면 버린다
//    (localStorage·sessionStorage 저장 금지).
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import UiButton from "@/components/ui/UiButton";
import { useToast, useConfirm } from "@/components/ui/UiFeedbackProvider";
import { LF } from "@/lib/ui-tokens";

type ScopeOption = { key: string; group: string; label: string; desc: string; locked?: boolean; default?: boolean; phase?: number };
type KeyView = {
  id: string;
  role: "admin" | "field";
  name: string;
  masked: string;
  status: "active" | "revoked" | "expired";
  scopes: Record<string, boolean>;
  scope_summary: { on: number; total: number; labels: string[] };
  owner: { id: string; name: string; email: string } | null;
  member: { id: string; name: string } | null;
  team: { id: string | null; name: string } | null;
  is_mine: boolean;
  created_via: string;
  created_by_name: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by_name: string | null;
  revoke_reason: string | null;
  rate: { per_min: number; per_day: number };
};
type Entitlement = {
  state: "active" | "readonly" | "none";
  active: boolean;
  readonly: boolean;
  paid_active: boolean;
  trial_active: boolean;
  cancelled: boolean;
  plan: string | null;
  plan_label: string;
  status: string | null;
  end_date: string | null;
  api_enabled: boolean;
  disabled_reason: string | null;
  first_key_status: "none" | "pending" | "issued";
  first_key_admin_id: string | null;
  first_key_admin_name: string | null;
  first_key_issued_at: string | null;
  is_first_admin: boolean;
  can_claim_first: boolean;
};
type Member = { id: string; name: string; email: string; role: string; team: string };
type Data = {
  entitlement: Entitlement;
  keys: KeyView[];
  members: Member[];
  me: { id: string; name: string; email: string | null; role: string; is_super_admin: boolean };
  scopes_options: { admin: ScopeOption[]; field: string[] };
};
type LogRow = {
  id: number; created_at: string; source: string; action: string; method: string | null; endpoint: string | null;
  status_code: number; duration_ms: number | null; actor_name: string | null; team_name: string | null;
  error_code: string | null;
};

export type AgentApiKeyCardProps = {
  uid: string;
  companyId: string;
  name: string;
  role: string;
  superAdmin: boolean;
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const t = new Date(d.getTime() + 9 * 3600 * 1000);
  return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, "0")}.${String(t.getUTCDate()).padStart(2, "0")}`;
}
function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const t = new Date(d.getTime() + 9 * 3600 * 1000);
  return `${String(t.getUTCMonth() + 1).padStart(2, "0")}.${String(t.getUTCDate()).padStart(2, "0")} ${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")}`;
}
function statusLabel(s: KeyView["status"]): string {
  return s === "active" ? "활성" : s === "expired" ? "만료" : "폐기됨";
}

function IconKey({ s = 14 }: { s?: number }) {
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="7.5" cy="15.5" r="3.5" />
      <path d="M10 13l9-9M16.5 6.5L19 9M13.5 9.5L16 12" />
    </svg>
  );
}

export default function AgentApiKeyCard({ uid, companyId, name, role, superAdmin }: AgentApiKeyCardProps) {
  const toast = useToast();
  const confirm = useConfirm();

  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [secret, setSecret] = useState<{ name: string; role: string; plaintext: string } | null>(null);

  const [issueOpen, setIssueOpen] = useState(false);
  const [issueRole, setIssueRole] = useState<"admin" | "field">("admin");
  const [issueName, setIssueName] = useState("");
  const [issueMember, setIssueMember] = useState("");
  const [issueScopes, setIssueScopes] = useState<Record<string, boolean>>({});
  const [issueExpires, setIssueExpires] = useState("365");

  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editScopes, setEditScopes] = useState<Record<string, boolean>>({});
  const [editExpires, setEditExpires] = useState("");

  const [logsKeyId, setLogsKeyId] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const call = useCallback(async <T,>(path: string, method: string = "GET", body?: unknown): Promise<{ ok: boolean; status: number; data: T }> => {
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) return { ok: false, status: 401, data: { error: "로그인이 필요해요." } as T };
      const res = await fetch(path, {
        method,
        cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const j = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data: j as T };
    } catch {
      return { ok: false, status: 0, data: { error: "네트워크 오류로 요청하지 못했어요." } as T };
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    const r = await call<Data>("/api/admin/api-keys");
    if (!r.ok) {
      setData(null);
      setLoadErr((r.data as any)?.error || "API 키 정보를 불러오지 못했어요.");
    } else {
      setData(r.data);
      // 신규 관리자 키 기본 Scope (서버 기본 4종)
      const adminOpts = r.data?.scopes_options?.admin || [];
      const preset: Record<string, boolean> = {};
      for (const o of adminOpts) preset[o.key] = o.default === true && !o.locked;
      setIssueScopes((prev) => (Object.keys(prev).length > 0 ? prev : preset));
    }
    setLoading(false);
  }, [call]);

  useEffect(() => {
    if (uid && companyId) load();
  }, [uid, companyId, load]);

  // 평문 모달: Escape 로 닫기(닫으면 상태에서 평문 제거) · 열릴 때 복사 버튼 포커스
  useEffect(() => {
    if (!secret) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSecret(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-testid="ak-secret-copy"]');
      el?.focus({ preventScroll: true });
    }, 30);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      clearTimeout(t);
    };
  }, [secret]);

  const adminScopeOpts = data?.scopes_options?.admin || [];
  const memberChoices = useMemo(
    () => (data?.members || []).filter((m) => m.role === "member" && m.team),
    [data]
  );
  const selectedMember = useMemo(
    () => memberChoices.find((m) => m.id === issueMember) || null,
    [memberChoices, issueMember]
  );
  const ent = data?.entitlement;

  const openSecret = (k: { name: string; role: string; plaintext: string }) => setSecret(k);

  // ── 최초 관리자 키 받기 ──
  const claimFirst = async () => {
    if (busy) return;
    setBusy("claim");
    const r = await call<any>("/api/admin/api-keys/claim-first", "POST", {});
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "최초 관리자 키를 받지 못했어요.");
      await load();
      return;
    }
    openSecret({ name: r.data.key.name, role: r.data.key.role, plaintext: r.data.key.plaintext });
    toast.success("최초 관리자 키를 발급했어요. 지금 한 번만 표시돼요.");
    await load();
  };

  // ── 키 발급 ──
  const submitIssue = async () => {
    if (busy) return;
    if (issueRole === "field" && !issueMember) {
      toast.info("현장 키를 받을 팀원을 선택해 주세요.");
      return;
    }
    const days = Number(issueExpires);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      toast.info("만료일은 1~3650일 사이로 입력해 주세요.");
      return;
    }
    if (issueRole === "admin" && !Object.values(issueScopes).some((v) => v)) {
      toast.info("최소 1개 이상의 권한(Scope)을 선택해 주세요.");
      return;
    }
    const payload: Record<string, unknown> = {
      role: issueRole,
      name: issueName.trim() || undefined,
      expires_in_days: days,
    };
    if (issueRole === "field") payload.member_user_id = issueMember;
    else payload.scopes = issueScopes;
    setBusy("issue");
    const r = await call<any>("/api/admin/api-keys", "POST", payload);
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "API 키 발급에 실패했어요.");
      return;
    }
    setIssueOpen(false);
    setIssueName("");
    setIssueMember("");
    openSecret({ name: r.data.key.name, role: r.data.key.role, plaintext: r.data.key.plaintext });
    toast.success("API 키를 발급했어요. 지금 한 번만 표시돼요.");
    await load();
  };

  // ── 편집 ──
  const openEdit = (k: KeyView) => {
    if (editId === k.id) {
      setEditId(null);
      return;
    }
    setEditId(k.id);
    setEditName(k.name);
    setEditScopes({ ...k.scopes });
    if (k.expires_at) {
      const d = Math.max(1, Math.round((new Date(k.expires_at).getTime() - Date.now()) / 86400000));
      setEditExpires(String(d));
    } else {
      setEditExpires("365");
    }
  };

  const saveEdit = async (k: KeyView) => {
    if (busy) return;
    if (!editName.trim()) {
      toast.info("키 이름을 입력해 주세요.");
      return;
    }
    const days = Number(editExpires);
    if (editExpires !== "" && (!Number.isFinite(days) || days < 1 || days > 3650)) {
      toast.info("만료일은 1~3650일 사이로 입력해 주세요.");
      return;
    }
    if (k.role === "admin" && !Object.values(editScopes).some((v) => v)) {
      toast.info("최소 1개 이상의 권한(Scope)을 선택해 주세요.");
      return;
    }
    const payload: Record<string, unknown> = { name: editName.trim() };
    if (k.role === "admin") payload.scopes = editScopes;
    if (editExpires !== "") payload.expires_in_days = days;
    setBusy("edit:" + k.id);
    const r = await call<any>(`/api/admin/api-keys/${k.id}`, "PATCH", payload);
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "키 설정을 저장하지 못했어요.");
      return;
    }
    toast.success("키 설정을 저장했어요.");
    setEditId(null);
    await load();
  };

  // ── 회수 (P1-1 공통 ConfirmSheet · 되돌릴 수 없음) ──
  const revokeKey = async (k: KeyView) => {
    if (busy) return;
    const ok = await confirm({
      title: "API 키를 회수(폐기)할까요?",
      body: `${k.name} (${k.masked})\n회수 즉시 이 키로 보내는 모든 요청이 401 로 차단돼요. 회수하면 되돌릴 수 없어요.\n키 기록은 목록에 '폐기됨'으로 남아요.`,
      confirmLabel: "회수",
      danger: true,
      details: [
        { label: "키", value: k.masked },
        { label: "종류", value: k.role === "admin" ? "관리자 키" : "현장 키" },
      ],
    });
    if (!ok) return;
    setBusy("revoke:" + k.id);
    const r = await call<any>(`/api/admin/api-keys/${k.id}/revoke`, "POST", {});
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "키를 회수하지 못했어요.");
      return;
    }
    toast.success("API 키를 회수했어요. 다음 요청부터 401 로 차단돼요.");
    if (editId === k.id) setEditId(null);
    await load();
  };

  // ── 최근 감사 로그 ──
  const toggleLogs = async (k: KeyView) => {
    if (logsKeyId === k.id) {
      setLogsKeyId(null);
      return;
    }
    setLogsKeyId(k.id);
    setLogs([]);
    setLogsLoading(true);
    const r = await call<any>(`/api/admin/api-keys/${k.id}/logs?limit=20`);
    setLogsLoading(false);
    if (!r.ok) {
      toast.error(r.data?.error || "호출 이력을 불러오지 못했어요.");
      setLogsKeyId(null);
      return;
    }
    setLogs(r.data.logs || []);
  };

  const copySecret = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret.plaintext);
      toast.success("API 키를 복사했어요.");
    } catch {
      toast.info("클립보드 복사가 막혀 있어요. 키를 길게 눌러 복사해 주세요.");
    }
  };

  // ── 렌더 ─────────────────────────────────────────────────────
  const cardHeader = (
    <div className="lf-ak-head">
      <span className="lf-ak-ic"><IconKey s={14} /></span>
      <span className="lf-ak-title">AI 자동화 API 키</span>
    </div>
  );

  if (loading && !data) {
    return (
      <section className="lf-ak-card" data-testid="agent-api-key-card" aria-label="AI 자동화 API 키">
        {cardHeader}
        <p className="lf-ak-note" data-testid="ak-loading">불러오는 중…</p>
      </section>
    );
  }

  if (loadErr && !data) {
    return (
      <section className="lf-ak-card" data-testid="agent-api-key-card" aria-label="AI 자동화 API 키">
        {cardHeader}
        <p className="lf-ak-note lf-ak-errText" data-testid="ak-load-error">{loadErr}</p>
        <div style={{ marginTop: 10 }}>
          <UiButton variant="secondary" height={44} fullWidth data-testid="ak-retry" onClick={load}>다시 불러오기</UiButton>
        </div>
      </section>
    );
  }

  if (!data || !ent) return null;

  const isActive = ent.state === "active";
  const isReadonly = ent.state === "readonly";
  const badgeLabel = isActive ? (ent.trial_active ? "체험 중" : "활성") : isReadonly ? "읽기 전용" : "사용 안 함";
  const badgeTone = isActive ? "ok" : isReadonly ? "warn" : "off";

  return (
    <section className="lf-ak-card" data-testid="agent-api-key-card" aria-label="AI 자동화 API 키">
      {cardHeader}

      {/* 상태 배지 */}
      <div className="lf-ak-badges" data-testid="ak-badges">
        <span className={`lf-ak-badge lf-ak-badge--${badgeTone}`} data-testid="ak-status-badge" data-state={ent.state}>
          <i aria-hidden>●</i> {badgeLabel}
        </span>
        {ent.end_date && (
          <span className="lf-ak-badge lf-ak-badge--plain" data-testid="ak-end-date">{fmtDate(ent.end_date)} 까지</span>
        )}
      </div>

      {isActive && (
        <p className="lf-ak-note" data-testid="ak-state-desc">
          {ent.trial_active
            ? "체험 기간 중이에요. 관리자마다 본인 명의 관리자 키를 발급해 AI 도구(ChatGPT·Claude·n8n 등)에 연결할 수 있어요."
            : "구독이 활성 상태예요. 관리자마다 본인 명의 관리자 키를 발급해 AI 도구에 연결할 수 있어요."}
        </p>
      )}
      {isReadonly && (
        <div className="lf-ak-banner lf-ak-banner--warn" data-testid="ak-readonly-banner">
          <b>구독·체험이 만료되어 지금은 읽기 전용이에요.</b>
          <span>키는 폐기되지 않고 그대로 보존돼요. 조회 도구(GET·/me)는 계속 쓸 수 있고, 등록·수정 도구만 403 으로 막혀요. 재구독하면 같은 키로 자동으로 다시 열려요.</span>
        </div>
      )}
      {ent.state === "none" && (
        <div className="lf-ak-banner lf-ak-banner--off" data-testid="ak-none-banner">
          <b>지금은 API 이용 권한이 없어요.</b>
          <span>구독·체험이 활성 상태가 되면 API 연동이 자동으로 열리고, 최초 관리자가 [관리자 키 받기]로 키를 받을 수 있어요.</span>
        </div>
      )}

      {/* 최초 관리자 키 받기 */}
      {ent.can_claim_first && (
        <div className="lf-ak-banner lf-ak-banner--claim" data-testid="ak-claim-banner">
          <b>구독이 시작되어 관리자 키가 준비됐어요.</b>
          <span>지금 받으면 이 화면에서 한 번만 보여 드려요. 복사해서 안전한 곳에 보관해 주세요.</span>
          <div style={{ marginTop: 10 }}>
            <UiButton variant="primary" height={44} fullWidth data-testid="ak-claim-first" onClick={claimFirst} disabled={busy === "claim"}>
              {busy === "claim" ? "발급 중…" : "관리자 키 받기"}
            </UiButton>
          </div>
        </div>
      )}
      {ent.state === "active" && ent.first_key_status === "pending" && !ent.is_first_admin && (
        <p className="lf-ak-note" data-testid="ak-first-admin-note">
          최초 관리자 키는 {ent.first_key_admin_name ? `${ent.first_key_admin_name} 님` : "지정된 최초 관리자"}이(가) 받을 수 있어요. 다른 관리자는 아래에서 각자 본인 명의 관리자 키를 발급할 수 있어요.
        </p>
      )}

      {/* 발급 버튼 */}
      {isActive && (
        <div className="lf-ak-actions" data-testid="ak-issue-toggle-wrap">
          <UiButton
            variant="tonal"
            height={44}
            fullWidth
            data-testid="ak-issue-toggle"
            onClick={() => setIssueOpen((v) => !v)}
          >
            {issueOpen ? "발급 닫기" : "＋ 새 API 키 발급"}
          </UiButton>
        </div>
      )}

      {isActive && issueOpen && (
        <div className="lf-ak-panel" data-testid="ak-issue-panel">
          <div className="lf-ak-lab">키 종류</div>
          <div className="lf-ak-seg" role="group" aria-label="키 종류">
            <button
              type="button"
              className={`lf-ak-seg-btn${issueRole === "admin" ? " on" : ""}`}
              aria-pressed={issueRole === "admin"}
              data-testid="ak-issue-role-admin"
              onClick={() => { setIssueRole("admin"); setIssueExpires("365"); }}
            >관리자 키</button>
            <button
              type="button"
              className={`lf-ak-seg-btn${issueRole === "field" ? " on" : ""}`}
              aria-pressed={issueRole === "field"}
              data-testid="ak-issue-role-field"
              onClick={() => { setIssueRole("field"); setIssueExpires("90"); }}
            >현장 키 (팀원)</button>
          </div>

          {issueRole === "field" && (
            <>
              <div className="lf-ak-lab" style={{ marginTop: 12 }}>대상 팀원</div>
              <select
                className="lf-ak-select"
                aria-label="대상 팀원"
                data-testid="ak-issue-member"
                value={issueMember}
                onChange={(e) => setIssueMember(e.target.value)}
              >
                <option value="">팀원을 선택하세요</option>
                {memberChoices.map((m) => (
                  <option key={m.id} value={m.id}>{m.name} · {m.team}</option>
                ))}
              </select>
              {memberChoices.length === 0 && (
                <p className="lf-ak-hint">팀이 지정된 팀원이 없어 현장 키를 발급할 수 없어요.</p>
              )}
              {selectedMember && (
                <p className="lf-ak-hint" data-testid="ak-issue-team-fixed" data-team={selectedMember.team}>
                  <b>팀 자동 고정: {selectedMember.team}</b> — 이 팀 현장 데이터만 열려요(타 팀·타 회사는 404).
                </p>
              )}
            </>
          )}

          <div className="lf-ak-lab" style={{ marginTop: 12 }}>이름 (선택)</div>
          <input
            className="lf-ak-input"
            data-testid="ak-issue-name"
            aria-label="키 이름"
            placeholder={issueRole === "admin" ? `${name || "관리자"} 관리자 키` : "예: 황인호 현장 키"}
            value={issueName}
            maxLength={60}
            onChange={(e) => setIssueName(e.target.value)}
          />

          <div className="lf-ak-lab" style={{ marginTop: 12 }}>만료일 (일)</div>
          <input
            className="lf-ak-input"
            data-testid="ak-issue-expires"
            aria-label="만료일(일)"
            type="number"
            inputMode="numeric"
            min={1}
            max={3650}
            value={issueExpires}
            onChange={(e) => setIssueExpires(e.target.value)}
          />
          <p className="lf-ak-hint">기본값: 관리자 키 1년(365일) · 현장 키 90일. 만료 뒤에는 401 로 차단돼요.</p>

          {issueRole === "admin" && (
            <>
              <div className="lf-ak-lab" style={{ marginTop: 12 }}>권한 (Scope)</div>
              <div className="lf-ak-scope-grid" data-testid="ak-issue-scopes">
                {adminScopeOpts.map((s) => (
                  <label key={s.key} className={`lf-ak-scope${s.locked ? " is-locked" : ""}`}>
                    <input
                      type="checkbox"
                      data-testid={`ak-issue-scope-${s.key}`}
                      checked={s.locked ? false : !!issueScopes[s.key]}
                      disabled={s.locked}
                      onChange={(e) => setIssueScopes((prev) => ({ ...prev, [s.key]: e.target.checked }))}
                    />
                    <span className="lf-ak-scope-tx">
                      <b>{s.label}</b>
                      <em>{s.group}{s.locked ? " · 잠금 고정" : ""}</em>
                    </span>
                  </label>
                ))}
              </div>
              <p className="lf-ak-hint">모든 권한을 켤 수 있어요. 영구 삭제(delete:permanent)만 어떤 키에도 열 수 없게 잠겨 있고, 견적 승인(quotes:publish)은 직접 켜야 동작해요.</p>
            </>
          )}
          {issueRole === "field" && (
            <p className="lf-ak-hint" style={{ marginTop: 10 }}>
              현장 키는 고정 7종(현장·호기 조회, 고장 조회/접수/상태, 점검 대기/완료, 자재 신청)만 가지며 본인 팀 데이터만 열려요.
              타 팀·타 회사 대상은 404, 관리자 도구(검사일정·지적·견적·연차·자재조회·주간요약·현장 메모·감사/되돌리기)는 403 으로 막혀요.
              쓰기 도구는 <code>dry_run=true</code> 미리보기 → 확정(10분 안 · 1회용)으로 쓸 수 있어요.
            </p>
          )}

          <div style={{ marginTop: 14 }}>
            <UiButton variant="primary" height={44} fullWidth data-testid="ak-issue-submit" onClick={submitIssue} disabled={busy === "issue"}>
              {busy === "issue" ? "발급 중…" : "발급하고 키 보기"}
            </UiButton>
          </div>
        </div>
      )}

      {/* 키 목록 */}
      <div className="lf-ak-listhead">
        <span>이 회사의 API 키</span>
        <span className="lf-ak-count" data-testid="ak-key-count">{data.keys.length}개</span>
      </div>

      {data.keys.length === 0 ? (
        <p className="lf-ak-note" data-testid="ak-empty">아직 발급된 API 키가 없어요.</p>
      ) : (
        <div className="lf-ak-list" data-testid="ak-key-list">
          {data.keys.map((k) => {
            const canEdit = k.status !== "revoked" && (k.role === "field" || k.is_mine) && !!uid;
            const isEditing = editId === k.id;
            const logsOpen = logsKeyId === k.id;
            return (
              <article key={k.id} className={`lf-ak-key${k.status === "revoked" ? " is-revoked" : ""}`} data-testid={`ak-key-${k.id}`} data-role={k.role} data-status={k.status}>
                <div className="lf-ak-key-head">
                  <span className={`lf-ak-badge lf-ak-badge--${k.role}`}>{k.role === "admin" ? "관리자 키" : "현장 키"}</span>
                  <span className="lf-ak-name">{k.name}</span>
                  {k.is_mine && <span className="lf-ak-badge lf-ak-badge--mine">내 키</span>}
                  <span className={`lf-ak-badge lf-ak-badge--${k.status === "active" ? "ok" : k.status === "expired" ? "warn" : "off"}`} data-testid="ak-key-status">{statusLabel(k.status)}</span>
                </div>
                <div className="lf-ak-mask" data-testid="ak-key-mask">{k.masked}</div>
                <div className="lf-ak-meta">
                  <span><i>권한</i> {k.scope_summary.on}/{k.scope_summary.total}개{k.scope_summary.labels.length > 0 ? ` · ${k.scope_summary.labels.slice(0, 3).join(", ")}${k.scope_summary.labels.length > 3 ? " 외" : ""}` : ""}</span>
                  <span><i>만료</i> {k.expires_at ? fmtDate(k.expires_at) : "없음"}</span>
                  <span><i>마지막 호출</i> {k.last_used_at ? fmtDateTime(k.last_used_at) : "없음"}</span>
                  {k.role === "admin" ? (
                    <span><i>소유</i> {k.owner?.name || "—"}{k.role === "admin" && k.owner?.id === data.me.id ? " (나)" : ""}</span>
                  ) : (
                    <span><i>팀원</i> {k.member?.name || "—"}{k.team?.name ? ` · ${k.team.name}` : ""}</span>
                  )}
                  <span><i>한도</i> 분당 {k.rate.per_min} · 일 {k.rate.per_day}</span>
                  {k.status === "revoked" && (
                    <span><i>회수</i> {fmtDateTime(k.revoked_at)}{k.revoked_by_name ? ` · ${k.revoked_by_name}` : ""}</span>
                  )}
                </div>

                <div className="lf-ak-key-actions">
                  <button type="button" className="lf-ak-mini" data-testid="ak-key-logs" aria-expanded={logsOpen} onClick={() => toggleLogs(k)}>
                    {logsOpen ? "이력 닫기" : "최근 이력"}
                  </button>
                  {canEdit && (
                    <button type="button" className="lf-ak-mini" data-testid="ak-key-edit" aria-expanded={isEditing} onClick={() => openEdit(k)}>
                      {isEditing ? "편집 닫기" : "편집"}
                    </button>
                  )}
                  {k.status !== "revoked" && (
                    <button type="button" className="lf-ak-mini lf-ak-mini--danger" data-testid="ak-key-revoke" onClick={() => revokeKey(k)} disabled={busy === "revoke:" + k.id}>
                      {busy === "revoke:" + k.id ? "회수 중…" : "회수"}
                    </button>
                  )}
                </div>

                {isEditing && (
                  <div className="lf-ak-panel" data-testid="ak-edit-panel">
                    <div className="lf-ak-lab">이름</div>
                    <input className="lf-ak-input" data-testid="ak-edit-name" aria-label="키 이름" value={editName} maxLength={60} onChange={(e) => setEditName(e.target.value)} />

                    <div className="lf-ak-lab" style={{ marginTop: 12 }}>만료일 (일)</div>
                    <input className="lf-ak-input" data-testid="ak-edit-expires" aria-label="만료일(일)" type="number" inputMode="numeric" min={1} max={3650} value={editExpires} onChange={(e) => setEditExpires(e.target.value)} />

                    {k.role === "admin" ? (
                      <>
                        <div className="lf-ak-lab" style={{ marginTop: 12 }}>권한 (Scope)</div>
                        <div className="lf-ak-scope-grid" data-testid="ak-edit-scopes">
                          {adminScopeOpts.map((s) => (
                            <label key={s.key} className={`lf-ak-scope${s.locked ? " is-locked" : ""}`}>
                              <input
                                type="checkbox"
                                checked={s.locked ? false : !!editScopes[s.key]}
                                disabled={s.locked}
                                onChange={(e) => setEditScopes((prev) => ({ ...prev, [s.key]: e.target.checked }))}
                              />
                              <span className="lf-ak-scope-tx">
                                <b>{s.label}</b>
                                <em>{s.group}{s.locked ? " · 잠금 고정" : ""}</em>
                              </span>
                            </label>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="lf-ak-hint" style={{ marginTop: 10 }}>현장 키 권한은 고정 7종이에요.</p>
                    )}

                    <div className="lf-ak-edit-actions">
                      <UiButton variant="secondary" height={44} data-testid="ak-edit-cancel" onClick={() => setEditId(null)} style={{ flex: 1 }}>취소</UiButton>
                      <UiButton variant="primary" height={44} data-testid="ak-edit-save" onClick={() => saveEdit(k)} disabled={busy === "edit:" + k.id} style={{ flex: 1 }}>
                        {busy === "edit:" + k.id ? "저장 중…" : "저장"}
                      </UiButton>
                    </div>
                  </div>
                )}

                {logsOpen && (
                  <div className="lf-ak-logs" data-testid="ak-logs-panel">
                    {logsLoading ? (
                      <p className="lf-ak-hint">불러오는 중…</p>
                    ) : logs.length === 0 ? (
                      <p className="lf-ak-hint" data-testid="ak-logs-empty">아직 기록된 호출·변경 이력이 없어요.</p>
                    ) : (
                      <ul className="lf-ak-loglist">
                        {logs.map((l) => {
                          const ok = l.status_code < 400;
                          return (
                            <li key={l.id} className="lf-ak-logrow" data-testid="ak-log-row">
                              <span className="lf-ak-logtime">{fmtDateTime(l.created_at)}</span>
                              <span className={`lf-ak-logst lf-ak-logst--${ok ? "ok" : "bad"}`}>{l.status_code}</span>
                              <span className="lf-ak-logact">{l.action}{l.actor_name ? ` · ${l.actor_name}` : ""}</span>
                              {l.duration_ms != null && <span className="lf-ak-logms">{l.duration_ms}ms</span>}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <p className="lf-ak-hint" style={{ marginTop: 12 }}>
        키 원문은 발급 순간에만 한 번 표시되고, 저장소에는 SHA-256 해시만 남아요. 잃어버리면 새로 발급해 주세요. 자세한 사용법은 <code>/api/ext/v1/openapi.json</code> 문서를 보세요.
      </p>

      {/* 1회 평문 모달 */}
      {secret && (
        <div className="lf-ak-modal-ov" data-testid="ak-secret-ov" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setSecret(null); }}>
          <div className="lf-ak-modal" role="dialog" aria-modal="true" aria-labelledby="ak-secret-title" data-testid="ak-secret-modal">
            <h3 id="ak-secret-title" className="lf-ak-modal-title">새 API 키 · {secret.name}</h3>
            <div className="lf-ak-banner lf-ak-banner--claim" style={{ marginTop: 0 }}>
              <b>지금 한 번만 표시돼요.</b>
              <span>이 창을 닫으면 다시 볼 수 없어요. 복사해서 안전한 곳에 보관해 주세요.</span>
            </div>
            <code className="lf-ak-secret" data-testid="ak-secret-plain" aria-label="API 키 원문">{secret.plaintext}</code>
            <div className="lf-ak-modal-actions">
              <UiButton variant="primary" height={44} data-testid="ak-secret-copy" onClick={copySecret} style={{ flex: 1 }}>
                복사
              </UiButton>
              <UiButton variant="secondary" height={44} data-testid="ak-secret-close" onClick={() => setSecret(null)} style={{ flex: 1 }}>
                닫기
              </UiButton>
            </div>
            <p className="lf-ak-hint">사용 예: <code>Authorization: Bearer {secret.plaintext.slice(0, 12)}…</code> · {secret.role === "admin" ? "관리자 키(회사 전체)" : "현장 키(본인 팀만)"}</p>
          </div>
        </div>
      )}
    </section>
  );
}
