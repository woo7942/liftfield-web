"use client";
// components/settings/MemberApiKeyCard.tsx
// ─────────────────────────────────────────────────────────────
// /settings 「내 AI 연동 (현장 키)」 카드 — 회사 팀원(role='member') 전용 · 보안 마스킹 읽기만 + 본인 키 +90일 연장
//  · GET /api/me/api-key (로그인 세션 access_token 을 Bearer 로) — 본인 현장 키 메타데이터만 받는다
//  · 원문 키·key_hash 는 서버가 아예 반환하지 않는다 · 조회·MCP 주소 복사 + 본인 키 1개 +90일 연장(POST /api/my/api-key/extend)
//    (발급·수정·회수·타 팀원 키 조회 불가)
//  · 만료 D-7 ~ D-0 키는 주황색 `D-N 만료 임박` 배지·상단 안내로 알리고, 만료된 키도 같은 버튼으로 연장
//  · 기존 .lf-ak-* 슬레이트 네이비 토큰·다크/라이트·Toast 재사용
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import UiButton from "@/components/ui/UiButton";
import { useToast } from "@/components/ui/UiFeedbackProvider";
import { authJsonFetch, AUTH_EXPIRED_MESSAGE } from "@/lib/auth-fetch";
import { daysUntilExpiry, kstDateOf, KEY_EXPIRY_ALERT_DAYS } from "@/lib/api-keys/expiry";

type AccessState = "active" | "readonly" | "expired" | "inactive";

type MemberKey = {
  id: string;
  name: string;
  key_prefix: string;
  key_last4: string;
  team_name: string;
  scopes_count: number;
  scopes_total: number;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  rate_per_min: number;
  rate_per_day: number;
  access_state: AccessState;
};

type MeApiKeyData = {
  visible: boolean;
  api_state?: "active" | "readonly" | "none";
  mcp_endpoint?: string;
  keys?: MemberKey[];
  error?: string;
  code?: string;
};

export type MemberApiKeyCardProps = {
  uid: string;
  companyId: string;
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
/** 평문 없이 접두·마지막 4자만 보여 주는 마스킹 (예: lf_fld_cce8••••••••1a5d) */
function maskKey(prefix: string, last4: string): string {
  return `${prefix}••••••••${last4}`;
}
function statusLabel(s: AccessState): string {
  return s === "active" ? "활성" : s === "readonly" ? "읽기 전용" : s === "expired" ? "만료" : "사용 중지";
}
function statusTone(s: AccessState): "ok" | "warn" | "off" {
  return s === "active" ? "ok" : s === "readonly" || s === "expired" ? "warn" : "off";
}

function IconKey({ s = 14 }: { s?: number }) {
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="7.5" cy="15.5" r="3.5" />
      <path d="M10 13l9-9M16.5 6.5L19 9M13.5 9.5L16 12" />
    </svg>
  );
}

export default function MemberApiKeyCard({ uid, companyId }: MemberApiKeyCardProps) {
  const toast = useToast();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const [data, setData] = useState<MeApiKeyData | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    setAuthExpired(false);
    try {
      // 토큰 없음/401 이면 refreshSession() 1회 후 1회 재시도 (authJsonFetch)
      const r = await authJsonFetch<MeApiKeyData>("/api/me/api-key", { method: "GET" });
      if (r.status === 0) {
        setData(null);
        setLoadErr("네트워크 오류로 불러오지 못했어요.");
      } else if (!r.ok) {
        setData(null);
        if (r.status === 401) {
          setAuthExpired(true);
          setLoadErr(AUTH_EXPIRED_MESSAGE);
        } else {
          setLoadErr(r.data?.error || "현장 키 정보를 불러오지 못했어요.");
        }
      } else {
        setData(r.data);
      }
    } catch {
      setData(null);
      setLoadErr("네트워크 오류로 불러오지 못했어요.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (uid && companyId) load();
  }, [uid, companyId, load]);

  const mcpUrl =
    data?.mcp_endpoint ||
    (typeof window !== "undefined" ? `${window.location.origin}/api/ext/v1/mcp` : "https://liftfield.co.kr/api/ext/v1/mcp");

  // ── 팀원 본인 +90일 연장 (본인 현장 키 1개 · 같은 키 그대로) ──
  const extendKey = async (k: MemberKey) => {
    if (busy) return;
    setBusy("extend:" + k.id);
    const r = await authJsonFetch<any>("/api/my/api-key/extend", { method: "POST", body: { key_id: k.id } });
    setBusy(null);
    if (!r.ok) {
      toast.error(r.data?.error || "현장 키를 연장하지 못했어요.");
      if (r.status === 409) await load();
      return;
    }
    const exp = r.data?.key?.expires_at ?? r.data?.extension?.expires_at;
    const expMs = exp ? new Date(exp).getTime() : NaN;
    const dateLabel = Number.isFinite(expMs) ? kstDateOf(expMs) : "";
    const cappedNote = r.data?.extension?.capped ? " (최대 3,650일)" : "";
    toast.success(`${dateLabel}까지 연장했어요.${cappedNote}`);
    await load();
  };

  const copyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrl);
      toast.success("MCP 주소를 복사했어요.");
    } catch {
      toast.info("클립보드 복사가 막혀 있어요. 주소를 길게 눌러 복사해 주세요.");
    }
  };

  const header = (
    <div className="lf-ak-head">
      <span className="lf-ak-ic"><IconKey s={14} /></span>
      <span className="lf-ak-title">내 AI 연동 (현장 키)</span>
    </div>
  );

  if (loading && !data) {
    return (
      <section className="lf-ak-card" data-testid="member-api-key-card" aria-label="내 AI 연동 (현장 키)">
        {header}
        <p className="lf-ak-note" data-testid="mak-loading">불러오는 중…</p>
      </section>
    );
  }

  if (loadErr && !data) {
    return (
      <section className="lf-ak-card" data-testid="member-api-key-card" aria-label="내 AI 연동 (현장 키)">
        {header}
        <p className="lf-ak-note lf-ak-errText" data-testid="mak-load-error" data-auth-expired={authExpired ? "true" : "false"}>{loadErr}</p>
        {authExpired ? (
          <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
            <UiButton variant="primary" height={44} data-testid="mak-relogin" onClick={() => router.push("/login")} style={{ flex: 1 }}>다시 로그인</UiButton>
            <UiButton variant="secondary" height={44} data-testid="mak-retry" onClick={load} style={{ flex: 1 }}>다시 불러오기</UiButton>
          </div>
        ) : (
          <div style={{ marginTop: 10 }}>
            <UiButton variant="secondary" height={44} fullWidth data-testid="mak-retry" onClick={load}>다시 불러오기</UiButton>
          </div>
        )}
      </section>
    );
  }

  // 개인 계정·관리자이거나 응답이 없으면 카드를 그리지 않는다
  if (!data || data.visible === false) return null;

  const keys = data.keys || [];
  const hasKey = keys.length > 0;
  const readonly = data.api_state === "readonly";
  const inactive = data.api_state === "none";
  const allExpired = hasKey && keys.every((k) => k.access_state === "expired");
  const keyDays = (k: MemberKey) => {
    const d = daysUntilExpiry(k.expires_at);
    return d !== null && k.access_state !== "expired" && d >= 0 && d <= KEY_EXPIRY_ALERT_DAYS ? d : null;
  };
  const soonDays = keys.map(keyDays).filter((d): d is number => d !== null);
  const minSoonDays = soonDays.length > 0 ? Math.min(...soonDays) : null;

  return (
    <section className="lf-ak-card" data-testid="member-api-key-card" aria-label="내 AI 연동 (현장 키)">
      {header}

      {readonly && (
        <div className="lf-ak-banner lf-ak-banner--warn" data-testid="mak-readonly-note" style={{ marginTop: 0, marginBottom: 12 }}>
          <b>구독·체험이 만료되어 지금은 읽기 전용이에요.</b>
          <span>키는 그대로 보존돼요. 조회는 계속 쓸 수 있고, 등록·수정 도구만 막혀요. 재구독하면 같은 키로 자동으로 다시 열려요.</span>
        </div>
      )}
      {inactive && (
        <div className="lf-ak-banner lf-ak-banner--off" data-testid="mak-inactive-note" style={{ marginTop: 0, marginBottom: 12 }}>
          <b>지금은 API 이용 권한이 없어요.</b>
          <span>구독·체험이 활성 상태가 되면 같은 키로 다시 쓸 수 있어요. 자세한 내용은 관리자에게 문의해 주세요.</span>
        </div>
      )}
      {minSoonDays !== null && (
        <div className="lf-ak-banner lf-ak-banner--warn" data-testid="mak-expiry-banner" style={{ marginTop: 0, marginBottom: 12 }}>
          <b>만료 임박한 현장 키가 있어요 (D-{minSoonDays}).</b>
          <span>아래 [+90일 연장]을 누르면 같은 키 그대로 90일 더 쓸 수 있어요.</span>
        </div>
      )}
      {minSoonDays === null && allExpired && (
        <div className="lf-ak-banner lf-ak-banner--warn" data-testid="mak-expired-banner" style={{ marginTop: 0, marginBottom: 12 }}>
          <b>만료된 현장 키가 있어요.</b>
          <span>아래 [+90일 연장]을 누르면 같은 키 그대로 90일 더 쓸 수 있어요.</span>
        </div>
      )}

      {hasKey ? (
        <>
          <div className="lf-ak-list" style={{ marginTop: 0 }} data-testid="mak-key-list">
            {keys.map((k) => {
              const soon = keyDays(k);
              return (
              <article
                className="lf-ak-key"
                key={k.id}
                data-testid={`mak-key-${k.id}`}
                data-state={k.access_state}
              >
                <div className="lf-ak-key-head">
                  <span className="lf-ak-name">{k.name || "현장 키"}</span>
                  <span
                    className={`lf-ak-badge lf-ak-badge--${statusTone(k.access_state)}`}
                    data-testid="mak-key-status"
                    data-state={k.access_state}
                  >
                    <i aria-hidden>●</i> {statusLabel(k.access_state)}
                  </span>
                  {soon !== null && (
                    <span className="lf-ak-badge lf-ak-badge--warn" data-testid="mak-key-expiry-badge" data-days-left={soon}>D-{soon} 만료 임박</span>
                  )}
                </div>
                <div className="lf-ak-mask" data-testid="mak-key-mask">{maskKey(k.key_prefix, k.key_last4)}</div>
                <div className="lf-ak-meta" data-testid="mak-key-meta">
                  <span><i>팀</i> {k.team_name || "—"}</span>
                  <span><i>권한</i> {k.scopes_count}/{k.scopes_total}</span>
                  <span><i>만료</i> {k.expires_at ? fmtDate(k.expires_at) : "없음"}</span>
                  <span><i>마지막 호출</i> {k.last_used_at ? fmtDateTime(k.last_used_at) : "없음"}</span>
                </div>
                <div className="lf-ak-key-actions">
                  <button
                    type="button"
                    className="lf-ak-mini lf-ak-mini--extend"
                    data-testid="mak-key-extend"
                    data-key-id={k.id}
                    onClick={() => extendKey(k)}
                    disabled={busy === "extend:" + k.id}
                  >
                    {busy === "extend:" + k.id ? "연장 중…" : "+90일 연장"}
                  </button>
                </div>
              </article>
              );
            })}
          </div>

          {allExpired && (
            <p className="lf-ak-hint" data-testid="mak-expired-note">
              만료된 현장 키예요. 각 키의 [+90일 연장] 버튼으로 바로 연장하거나 관리자에게 재발급을 요청해 주세요.
            </p>
          )}

          <div className="lf-ak-lab" style={{ marginTop: 14 }}>MCP 주소</div>
          <div className="lf-ak-wh-copyrow">
            <code className="lf-ak-wh-url" data-testid="mak-mcp-url">{mcpUrl}</code>
          </div>
          <div className="lf-ak-actions">
            <UiButton variant="tonal" height={44} fullWidth data-testid="mak-mcp-copy" onClick={copyMcp}>
              MCP 주소 복사
            </UiButton>
          </div>
          <p className="lf-ak-hint" data-testid="mak-security-note">
            보안을 위해 원문 키는 표시되지 않아요. 분실 시 관리자에게 재발급을 요청해 주세요.
          </p>
        </>
      ) : (
        <>
          <p className="lf-ak-note" data-testid="mak-empty" style={{ marginTop: 0 }}>
            아직 발급된 현장 키가 없어요. 관리자에게 현장 키 발급을 요청해 주세요.
          </p>
          <div className="lf-ak-wh" data-testid="mak-empty-mcp-section">
            <button
              type="button"
              className="lf-ak-wh-toggle"
              data-testid="mak-mcp-toggle"
              aria-expanded={mcpOpen}
              onClick={() => setMcpOpen((v) => !v)}
            >
              <span className="lf-ak-wh-toggle-tx">MCP 주소</span>
              <span className="lf-ak-wh-chev">{mcpOpen ? "접기 ▴" : "보기 ▾"}</span>
            </button>
            {mcpOpen && (
              <div className="lf-ak-wh-panel" data-testid="mak-mcp-panel">
                <div className="lf-ak-wh-copyrow">
                  <code className="lf-ak-wh-url" data-testid="mak-mcp-url">{mcpUrl}</code>
                </div>
                <div style={{ marginTop: 8 }}>
                  <UiButton variant="tonal" height={44} fullWidth data-testid="mak-mcp-copy" onClick={copyMcp}>
                    MCP 주소 복사
                  </UiButton>
                </div>
              </div>
            )}
          </div>
          <p className="lf-ak-hint" data-testid="mak-security-note">
            보안을 위해 원문 키는 표시되지 않아요. 분실 시 관리자에게 재발급을 요청해 주세요.
          </p>
        </>
      )}
    </section>
  );
}
