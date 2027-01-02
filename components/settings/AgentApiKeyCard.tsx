"use client";
// components/settings/AgentApiKeyCard.tsx
// ─────────────────────────────────────────────────────────────
// /settings 「AI 자동화 API 키」 카드 (회사 관리자 전용 · 개인 계정 미표시)
//  · 상태 배지(활성/체험/읽기 전용) + 최초 관리자 키 받기 배너 + 발급(스코프·만료) + 1회 평문 모달(복사)
//  · 같은 회사 키 목록(마스킹) · 편집(이름·스코프·만료) · 원버튼 연장(+90일 / +1년) · 회수(P1-1 공통 ConfirmSheet) · 최근 감사 로그
//  · 모든 요청은 로그인 세션의 access_token 을 Bearer 로 보내고, 응답 평문은 상태에만 두었다가 모달을 닫으면 버린다
//    (localStorage·sessionStorage 저장 금지).
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import UiButton from "@/components/ui/UiButton";
import { authJsonFetch, AUTH_EXPIRED_MESSAGE } from "@/lib/auth-fetch";
import { useToast, useConfirm } from "@/components/ui/UiFeedbackProvider";
import { LF } from "@/lib/ui-tokens";
import {
  daysUntilExpiry,
  kstDateOf,
  KEY_EXPIRY_ALERT_DAYS,
  EXTEND_DAYS_SHORT,
  EXTEND_DAYS_LONG,
} from "@/lib/api-keys/expiry";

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
type WebhookEndpointView = {
  id: string; url: string; description: string | null; events: string[]; active: boolean;
  secret_hint: string; created_by_name: string | null; created_at: string; updated_at: string;
  last_delivery_at: string | null; last_status: number | null;
};
type WebhookDeliveryView = {
  id: number; endpoint_id: string; endpoint_url: string | null; event: string;
  status: "pending" | "delivered" | "retrying" | "failed"; attempts: number;
  next_retry_at: string | null; last_error: string | null; response_status: number | null;
  delivered_at: string | null; created_at: string;
};
type WebhookEventOption = { key: string; label: string; desc: string };
type WebhookData = {
  endpoints: WebhookEndpointView[]; deliveries: WebhookDeliveryView[]; events: WebhookEventOption[];
  max_endpoints: number; mcp_endpoint: string; mcp_transport: string; signature_header: string;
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
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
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

  // Webhook · MCP 연동 (접이식 · Phase 3)
  const [whOpen, setWhOpen] = useState(false);
  const [whData, setWhData] = useState<WebhookData | null>(null);
  const [whLoading, setWhLoading] = useState(false);
  const [whBusy, setWhBusy] = useState<string | null>(null);
  const [whUrl, setWhUrl] = useState("");
  const [whDesc, setWhDesc] = useState("");
  const [whEvents, setWhEvents] = useState<Record<string, boolean>>({});
  const [whSecret, setWhSecret] = useState<string | null>(null);

  // 세션 토큰 Bearer 호출 — 토큰 없음/401 이면 refreshSession() 1회 후 1회 재시도(authJsonFetch)
  const call = useCallback(async <T,>(path: string, method: string = "GET", body?: unknown): Promise<{ ok: boolean; status: number; data: T }> => {
    return authJsonFetch<T>(path, { method, body });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    setAuthExpired(false);
    const r = await call<Data>("/api/admin/api-keys");
    if (!r.ok) {
      setData(null);
      if (r.status === 401) {
        setAuthExpired(true);
        setLoadErr(AUTH_EXPIRED_MESSAGE);
      } else {
        setLoadErr((r.data as any)?.error || "API 키 정보를 불러오지 못했어요.");
      }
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
  // 현장 키 고정 Scope 수 — scopes_options.field 는 서버 FIELD_SCOPES(96단계 9종) 그대로
  const fieldScopeCount = data?.scopes_options?.field?.length || 0;
  // MCP 엔드포인트는 지금 보고 있는 사이트 origin 기준으로 표시·복사한다(운영 https://liftfield.co.kr · 로컬 검증 포함).
  const mcpUrl = whData ? `${typeof window !== "undefined" ? window.location.origin : new URL(whData.mcp_endpoint).origin}/api/ext/v1/mcp` : "";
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

  // ── 원버튼 연장 (+90일 / +1년) — 키 교체 없이 남은 만료일 위에 누적 ──
  const extendKey = async (k: KeyView, days: number) => {
    if (busy) return;
    setBusy(`extend:${k.id}:${days}`);
    const r = await call<any>(`/api/admin/api-keys/${k.id}`, "PATCH", { extend_days: days });
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "키 만료일을 연장하지 못했어요.");
      if (r.status === 409) await load();
      return;
    }
    const exp = r.data?.key?.expires_at;
    const expMs = exp ? new Date(exp).getTime() : NaN;
    const dateLabel = Number.isFinite(expMs) ? kstDateOf(expMs) : "";
    const cappedNote = r.data?.extension?.capped ? " (최대 3,650일)" : "";
    toast.success(`${dateLabel}까지 연장했어요.${cappedNote}`);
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

  // ── Webhook · MCP 연동 ─────────────────────────────────────
  const loadWh = useCallback(async () => {
    setWhLoading(true);
    const r = await call<WebhookData>("/api/admin/api-keys/webhooks");
    setWhLoading(false);
    if (!r.ok) {
      toast.error((r.data as any)?.error || "Webhook 정보를 불러오지 못했어요.");
      return;
    }
    setWhData(r.data);
    setWhEvents((prev) => (Object.keys(prev).length > 0 ? prev : { "fault.created": true }));
  }, [call, toast]);

  const toggleWh = async () => {
    const next = !whOpen;
    setWhOpen(next);
    if (next && !whData && !whLoading) await loadWh();
  };

  const copyMcp = async () => {
    const url = mcpUrl || `${typeof window !== "undefined" ? window.location.origin : "https://liftfield.co.kr"}/api/ext/v1/mcp`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("MCP 엔드포인트를 복사했어요.");
    } catch {
      toast.info("클립보드 복사가 막혀 있어요. 주소를 길게 눌러 복사해 주세요.");
    }
  };

  const submitWh = async () => {
    if (whBusy) return;
    const url = whUrl.trim();
    if (!url) {
      toast.info("Webhook URL 을 입력해 주세요.");
      return;
    }
    const evKeys = Object.entries(whEvents).filter(([, v]) => v).map(([k]) => k);
    if (evKeys.length === 0) {
      toast.info("받을 이벤트를 1개 이상 선택해 주세요.");
      return;
    }
    setWhBusy("create");
    const r = await call<any>("/api/admin/api-keys/webhooks", "POST", { url, events: evKeys, description: whDesc.trim() || undefined });
    setWhBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "Webhook 을 등록하지 못했어요.");
      return;
    }
    setWhSecret(r.data.secret);
    setWhUrl("");
    setWhDesc("");
    toast.success("Webhook 을 등록했어요. 서명 시크릿은 지금 한 번만 표시돼요.");
    await loadWh();
  };

  const copyWhSecret = async () => {
    if (!whSecret) return;
    try {
      await navigator.clipboard.writeText(whSecret);
      toast.success("Webhook 시크릿을 복사했어요.");
    } catch {
      toast.info("클립보드 복사가 막혀 있어요. 시크릿을 길게 눌러 복사해 주세요.");
    }
  };

  const testWh = async (ep: WebhookEndpointView) => {
    if (whBusy) return;
    setWhBusy("test:" + ep.id);
    const r = await call<any>(`/api/admin/api-keys/webhooks/${ep.id}/test`, "POST", {});
    setWhBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "테스트 발송에 실패했어요.");
      return;
    }
    if (r.data?.ok) toast.success(`테스트 발송 성공 (HTTP ${r.data.delivery?.response_status ?? 200})`);
    else toast.error(`테스트 발송 실패: ${r.data?.delivery?.last_error || "응답 오류"} — 재시도 예약(${r.data?.delivery?.attempts ?? 1}/4)`);
    await loadWh();
  };

  const toggleWhActive = async (ep: WebhookEndpointView) => {
    if (whBusy) return;
    setWhBusy("toggle:" + ep.id);
    const r = await call<any>(`/api/admin/api-keys/webhooks/${ep.id}`, "PATCH", { active: !ep.active });
    setWhBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "Webhook 상태를 바꾸지 못했어요.");
      return;
    }
    toast.success(ep.active ? "Webhook 을 중지했어요." : "Webhook 을 다시 켰어요.");
    await loadWh();
  };

  const deleteWh = async (ep: WebhookEndpointView) => {
    if (whBusy) return;
    const ok = await confirm({
      title: "Webhook 을 삭제할까요?",
      body: `${ep.url}\n삭제하면 이 주소로 더 이상 이벤트가 가지 않고 발송 기록도 함께 지워져요. 되돌릴 수 없어요.`,
      confirmLabel: "삭제",
      danger: true,
      details: [
        { label: "URL", value: ep.url },
        { label: "이벤트", value: ep.events.join(", ") },
      ],
    });
    if (!ok) return;
    setWhBusy("del:" + ep.id);
    const r = await call<any>(`/api/admin/api-keys/webhooks/${ep.id}`, "DELETE");
    setWhBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "Webhook 을 삭제하지 못했어요.");
      return;
    }
    toast.success("Webhook 을 삭제했어요.");
    await loadWh();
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
        <p className="lf-ak-note lf-ak-errText" data-testid="ak-load-error" data-auth-expired={authExpired ? "true" : "false"}>{loadErr}</p>
        {authExpired ? (
          <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
            <UiButton variant="primary" height={44} data-testid="ak-relogin" onClick={() => router.push("/login")} style={{ flex: 1 }}>다시 로그인</UiButton>
            <UiButton variant="secondary" height={44} data-testid="ak-retry" onClick={load} style={{ flex: 1 }}>다시 불러오기</UiButton>
          </div>
        ) : (
          <div style={{ marginTop: 10 }}>
            <UiButton variant="secondary" height={44} fullWidth data-testid="ak-retry" onClick={load}>다시 불러오기</UiButton>
          </div>
        )}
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
              현장 키는 고정 {fieldScopeCount || 9}종(현장·호기 조회, 고장 조회/접수/상태, 점검 대기/완료, 자재 신청, 각종서류 조회·초안/수정)만 가지며 본인 팀 데이터만 열려요.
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
            const daysLeft = daysUntilExpiry(k.expires_at);
            const expiringSoon = k.status === "active" && daysLeft !== null && daysLeft >= 0 && daysLeft <= KEY_EXPIRY_ALERT_DAYS;
            const extBusy = busy === `extend:${k.id}:${EXTEND_DAYS_SHORT}` || busy === `extend:${k.id}:${EXTEND_DAYS_LONG}`;
            return (
              <article key={k.id} className={`lf-ak-key${k.status === "revoked" ? " is-revoked" : ""}`} data-testid={`ak-key-${k.id}`} data-role={k.role} data-status={k.status}>
                <div className="lf-ak-key-head">
                  <span className={`lf-ak-badge lf-ak-badge--${k.role}`}>{k.role === "admin" ? "관리자 키" : "현장 키"}</span>
                  <span className="lf-ak-name">{k.name}</span>
                  {k.is_mine && <span className="lf-ak-badge lf-ak-badge--mine">내 키</span>}
                  <span className={`lf-ak-badge lf-ak-badge--${k.status === "active" ? "ok" : k.status === "expired" ? "warn" : "off"}`} data-testid="ak-key-status">{statusLabel(k.status)}</span>
                  {expiringSoon && (
                    <span className="lf-ak-badge lf-ak-badge--warn" data-testid="ak-key-expiry-badge" data-days-left={daysLeft}>D-{daysLeft} 만료 임박</span>
                  )}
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
                  {canEdit && (
                    <>
                      <button type="button" className="lf-ak-mini lf-ak-mini--extend" data-testid="ak-key-extend-90" data-days={EXTEND_DAYS_SHORT} onClick={() => extendKey(k, EXTEND_DAYS_SHORT)} disabled={extBusy}>
                        {busy === `extend:${k.id}:${EXTEND_DAYS_SHORT}` ? "연장 중…" : "+90일"}
                      </button>
                      <button type="button" className="lf-ak-mini lf-ak-mini--extend" data-testid="ak-key-extend-365" data-days={EXTEND_DAYS_LONG} onClick={() => extendKey(k, EXTEND_DAYS_LONG)} disabled={extBusy}>
                        {busy === `extend:${k.id}:${EXTEND_DAYS_LONG}` ? "연장 중…" : "+1년"}
                      </button>
                    </>
                  )}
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
                      <p className="lf-ak-hint" style={{ marginTop: 10 }}>현장 키 권한은 고정 {fieldScopeCount || 9}종이에요.</p>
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

      {/* Webhook · MCP 연동 (접이식) */}
      <div className="lf-ak-wh" data-testid="ak-wh-section">
        <button type="button" className="lf-ak-wh-toggle" data-testid="ak-wh-toggle" aria-expanded={whOpen} onClick={toggleWh}>
          <span className="lf-ak-wh-toggle-tx">Webhook · MCP 연동</span>
          <span className="lf-ak-wh-chev" aria-hidden>{whOpen ? "접기" : "펼치기"}</span>
        </button>
        {whOpen && (
          <div className="lf-ak-panel lf-ak-wh-panel" data-testid="ak-wh-panel">
            {whLoading && !whData ? (
              <p className="lf-ak-hint" data-testid="ak-wh-loading">불러오는 중…</p>
            ) : (
              <>
                {/* MCP 엔드포인트 */}
                <div className="lf-ak-lab">MCP 엔드포인트 (Streamable HTTP · JSON-RPC 2.0)</div>
                <div className="lf-ak-wh-copyrow">
                  <code className="lf-ak-wh-url" data-testid="ak-mcp-url">{mcpUrl || whData?.mcp_endpoint || "https://liftfield.co.kr/api/ext/v1/mcp"}</code>
                  <button type="button" className="lf-ak-mini" data-testid="ak-mcp-copy" onClick={copyMcp}>복사</button>
                </div>
                <p className="lf-ak-hint">Authorization: Bearer &lt;API 키&gt; · initialize · ping · tools/list · tools/call — 위 API 키와 같은 Scope·감사 로그·dry_run 으로 동작해요.</p>

                {/* Webhook 엔드포인트 목록 */}
                <div className="lf-ak-listhead" style={{ marginTop: 14 }}>
                  <span className="lf-ak-lab" style={{ margin: 0 }}>Webhook 엔드포인트</span>
                  <span className="lf-ak-count" data-testid="ak-wh-count">{whData ? whData.endpoints.length : 0}/{whData?.max_endpoints ?? 5}개</span>
                </div>
                {whData && whData.endpoints.length === 0 && (
                  <p className="lf-ak-note" data-testid="ak-wh-empty">등록된 Webhook 이 없어요. 아래에서 HTTPS 주소를 등록해 보세요.</p>
                )}
                {whData && whData.endpoints.length > 0 && (
                  <div className="lf-ak-list" data-testid="ak-wh-list">
                    {whData.endpoints.map((ep) => (
                      <article key={ep.id} className="lf-ak-key" data-testid={`ak-wh-${ep.id}`} data-active={ep.active ? "true" : "false"}>
                        <div className="lf-ak-key-head">
                          <span className="lf-ak-name lf-ak-wh-urlname">{ep.url}</span>
                          <span className={`lf-ak-badge lf-ak-badge--${ep.active ? "ok" : "off"}`} data-testid="ak-wh-status">{ep.active ? "활성" : "중지"}</span>
                        </div>
                        <div className="lf-ak-mask" data-testid="ak-wh-hint">시크릿 {ep.secret_hint}</div>
                        {ep.description && <div className="lf-ak-hint">{ep.description}</div>}
                        <div className="lf-ak-meta">
                          <span><i>이벤트</i>{ep.events.map((k) => whData.events.find((e) => e.key === k)?.label || k).join(", ")}</span>
                          <span><i>마지막 발송</i>{ep.last_delivery_at ? `${fmtDateTime(ep.last_delivery_at)} · HTTP ${ep.last_status ?? "—"}` : "—"}</span>
                        </div>
                        <div className="lf-ak-key-actions">
                          {isActive && (
                            <button type="button" className="lf-ak-mini" data-testid="ak-wh-test" onClick={() => testWh(ep)} disabled={whBusy === "test:" + ep.id}>
                              {whBusy === "test:" + ep.id ? "발송 중…" : "테스트 발송"}
                            </button>
                          )}
                          <button type="button" className="lf-ak-mini" data-testid="ak-wh-toggle-active" onClick={() => toggleWhActive(ep)} disabled={whBusy === "toggle:" + ep.id}>
                            {ep.active ? "중지" : "다시 켜기"}
                          </button>
                          <button type="button" className="lf-ak-mini lf-ak-mini--danger" data-testid="ak-wh-delete" onClick={() => deleteWh(ep)} disabled={whBusy === "del:" + ep.id}>
                            삭제
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}

                {/* 등록 양식 */}
                {isActive && whData && whData.endpoints.length < whData.max_endpoints && (
                  <div className="lf-ak-panel" style={{ marginTop: 10 }} data-testid="ak-wh-form">
                    <div className="lf-ak-lab">새 Webhook URL (HTTPS)</div>
                    <input className="lf-ak-input" data-testid="ak-wh-url" aria-label="Webhook URL" placeholder="https://example.com/hooks/liftfield" value={whUrl} maxLength={2048} onChange={(e) => setWhUrl(e.target.value)} />
                    <div className="lf-ak-lab" style={{ marginTop: 10 }}>설명 (선택)</div>
                    <input className="lf-ak-input" data-testid="ak-wh-desc" aria-label="Webhook 설명" placeholder="예: 사내 알림봇" value={whDesc} maxLength={80} onChange={(e) => setWhDesc(e.target.value)} />
                    <div className="lf-ak-lab" style={{ marginTop: 10 }}>받을 이벤트</div>
                    <div className="lf-ak-scope-grid" data-testid="ak-wh-events">
                      {whData.events.map((ev) => (
                        <label className="lf-ak-scope" key={ev.key}>
                          <input type="checkbox" data-testid={`ak-wh-event-${ev.key}`} checked={!!whEvents[ev.key]} onChange={(e) => setWhEvents((p) => ({ ...p, [ev.key]: e.target.checked }))} />
                          <span className="lf-ak-scope-tx">
                            <b>{ev.label}</b>
                            <em>{ev.key} · {ev.desc}</em>
                          </span>
                        </label>
                      ))}
                    </div>
                    <div style={{ marginTop: 10 }}>
                      <UiButton variant="primary" height={44} fullWidth data-testid="ak-wh-submit" onClick={submitWh} disabled={whBusy === "create"}>
                        {whBusy === "create" ? "등록 중…" : "＋ Webhook 등록"}
                      </UiButton>
                    </div>
                  </div>
                )}
                {!isActive && (
                  <p className="lf-ak-hint" data-testid="ak-wh-inactive-note">구독·체험이 활성 상태일 때 Webhook 등록과 테스트 발송을 할 수 있어요.</p>
                )}

                {/* 시크릿 1회 표시 */}
                {whSecret && (
                  <div className="lf-ak-banner lf-ak-banner--claim" data-testid="ak-wh-secret-banner" style={{ marginTop: 12 }}>
                    <b>Webhook 서명 시크릿이 발급됐어요 — 지금 한 번만 표시돼요.</b>
                    <span>수신 서버에서 X-LiftField-Signature 헤더(HMAC-SHA256)를 검증할 때 사용하세요.</span>
                    <code className="lf-ak-secret" data-testid="ak-wh-secret-plain" aria-label="Webhook 서명 시크릿">{whSecret}</code>
                    <div className="lf-ak-modal-actions">
                      <UiButton variant="primary" height={40} data-testid="ak-wh-secret-copy" onClick={copyWhSecret} style={{ flex: 1 }}>복사</UiButton>
                      <UiButton variant="secondary" height={40} data-testid="ak-wh-secret-close" onClick={() => setWhSecret(null)} style={{ flex: 1 }}>닫기</UiButton>
                    </div>
                  </div>
                )}

                {/* 최근 발송 기록 */}
                {whData && whData.deliveries.length > 0 && (
                  <div className="lf-ak-logs" data-testid="ak-wh-deliveries">
                    <div className="lf-ak-lab">최근 발송 기록</div>
                    <ul className="lf-ak-loglist">
                      {whData.deliveries.slice(0, 10).map((d) => (
                        <li key={d.id} className="lf-ak-logrow" data-testid="ak-wh-delivery-row" data-status={d.status}>
                          <span className="lf-ak-logtime">{fmtDateTime(d.created_at)}</span>
                          <span className={`lf-ak-logst lf-ak-logst--${d.status === "delivered" ? "ok" : d.status === "retrying" || d.status === "pending" ? "warn" : "bad"}`}>
                            {d.status === "delivered" ? "성공" : d.status === "retrying" ? "재시도 예약" : d.status === "failed" ? "실패" : "대기"}
                          </span>
                          <span className="lf-ak-logact">{d.event}</span>
                          <span className="lf-ak-logms">시도 {d.attempts}{d.response_status ? ` · HTTP ${d.response_status}` : ""}{d.last_error ? ` · ${d.last_error}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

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
