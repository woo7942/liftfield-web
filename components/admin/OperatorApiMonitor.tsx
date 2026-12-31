'use client';

// components/admin/OperatorApiMonitor.tsx
// ─────────────────────────────────────────────────────────────
// 운영자 콘솔 › API 모니터 — 읽기 전용 조회만
//  · 회사별 API 사용 현황: 기존 /api/admin/companies/api-usage (super_admin 전용 · no-store) 재사용
//  · 환경 점검: api_audit_logs / api_company_settings 행 수 — SELECT count 만(쓰기 0)
//  · 테이블·권한이 없어 조회가 안 되면 '조회 불가' 로 표시하고 화면은 계속 뜬다
// ─────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import AdminIcon from '@/components/ui/AdminIcon';

interface ApiUsage {
  api_enabled: boolean;
  active_keys: number;
  admin_keys: number;
  field_keys: number;
  total_keys: number;
  last_used_at: string | null;
  webhooks: number;
}

const ENV_DEFS: { key: string; label: string; table: string; col: string; since24h?: boolean; hint: string }[] = [
  { key: 'auditTotal', label: 'API 호출 감사 로그', table: 'api_audit_logs', col: 'id', hint: 'api_audit_logs 전체 행' },
  { key: 'audit24h', label: '최근 24시간 API 호출', table: 'api_audit_logs', col: 'id', since24h: true, hint: 'api_audit_logs · 지금부터 24시간' },
  { key: 'settings', label: 'API 설정 회사', table: 'api_company_settings', col: 'company_id', hint: 'api_company_settings 행' },
];

function fmtDateTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function OperatorApiMonitor({ companies }: { companies: { id: string; name: string }[] }) {
  const [usage, setUsage] = useState<Record<string, ApiUsage>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [env, setEnv] = useState<Record<string, number | null> | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { data: sess } = await supabase.auth.getSession();
        const token = sess?.session?.access_token;
        if (!token) { if (alive) { setErr('로그인 세션을 찾을 수 없어요.'); setLoading(false); } return; }
        const res = await fetch('/api/admin/companies/api-usage', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        const j = await res.json().catch(() => null);
        if (!res.ok) throw new Error((j && (j.error || j.code)) || `HTTP ${res.status}`);
        if (alive) {
          setUsage((j?.usage && typeof j.usage === 'object' ? j.usage : {}) as Record<string, ApiUsage>);
          setErr('');
        }
      } catch (e: unknown) {
        if (alive) setErr(String((e as Error)?.message || e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, number | null> = {};
      const since = new Date(Date.now() - 864e5).toISOString();
      await Promise.all(ENV_DEFS.map(async (d) => {
        try {
          let q: any = supabase.from(d.table).select(d.col, { count: 'exact', head: true });
          if (d.since24h) q = q.gte('created_at', since);
          const { count, error } = await q;
          out[d.key] = error ? null : (count ?? 0);
        } catch {
          out[d.key] = null;
        }
      }));
      if (alive) setEnv(out);
    })();
    return () => { alive = false; };
  }, []);

  const usageList = Object.entries(usage).map(([cid, u]) => ({
    id: cid,
    name: companies.find((c) => c.id === cid)?.name || cid,
    ...u,
  }));
  // 회사 목록 순서대로(사용 기록이 없으면 0으로) — 모든 회사를 보여 준다
  const rows = companies.map((c) => {
    const u = usage[c.id];
    return {
      id: c.id,
      name: c.name,
      api_enabled: !!u?.api_enabled,
      active_keys: u?.active_keys || 0,
      admin_keys: u?.admin_keys || 0,
      field_keys: u?.field_keys || 0,
      total_keys: u?.total_keys || 0,
      webhooks: u?.webhooks || 0,
      last_used_at: u?.last_used_at || null,
    };
  });
  const totKeys = rows.reduce((a, r) => a + r.active_keys, 0);
  const totHooks = rows.reduce((a, r) => a + r.webhooks, 0);
  const usedCompanies = rows.filter((r) => r.active_keys > 0 || r.api_enabled).length;
  const extraOrphans = usageList.filter((u) => !companies.some((c) => c.id === u.id));

  return (
    <div className="lf-p12-sec ops-api" style={{ gap: 12 }} data-testid="api-monitor">
      {err && (
        <div className="lf-p12-banner is-dng">
          <span className="lf-p12-tile is-dng is-sm"><AdminIcon name="alert" size={15} /></span>
          <span className="lf-p12-banner-b">API 사용 현황을 불러오지 못했어요: {err}</span>
        </div>
      )}

      <div className="lf-p12-tiles is-4">
        <div className="lf-p12-kpi">
          <span className="lf-p12-tile is-info"><AdminIcon name="key" size={18} /></span>
          <div className="lf-p12-kpi-b">
            <div className="lf-p12-kpi-l">활성 API 키</div>
            <div className="lf-p12-kpi-v" data-testid="api-active-keys">{loading ? '…' : totKeys}</div>
          </div>
        </div>
        <div className="lf-p12-kpi">
          <span className="lf-p12-tile is-pur"><AdminIcon name="plug" size={18} /></span>
          <div className="lf-p12-kpi-b">
            <div className="lf-p12-kpi-l">웹훅</div>
            <div className="lf-p12-kpi-v" data-testid="api-webhooks">{loading ? '…' : totHooks}</div>
          </div>
        </div>
        <div className="lf-p12-kpi">
          <span className="lf-p12-tile"><AdminIcon name="building" size={18} /></span>
          <div className="lf-p12-kpi-b">
            <div className="lf-p12-kpi-l">API 사용 회사</div>
            <div className="lf-p12-kpi-v" data-testid="api-companies">{loading ? '…' : usedCompanies}</div>
          </div>
        </div>
        <div className="lf-p12-kpi">
          <span className="lf-p12-tile is-warn"><AdminIcon name="pulse" size={18} /></span>
          <div className="lf-p12-kpi-b">
            <div className="lf-p12-kpi-l">최근 24시간 호출</div>
            <div className="lf-p12-kpi-v" data-testid="api-calls-24h">{env ? (env.audit24h == null ? '조회 불가' : env.audit24h.toLocaleString()) : '…'}</div>
          </div>
        </div>
      </div>

      <div className="lf-p12-card lf-p12-listtable">
        <div className="lf-p12-card-h">
          <span className="lf-p12-tile is-sm"><AdminIcon name="plug" size={15} /></span>
          <h3>회사별 사용량</h3>
          <span className="lf-p12-sec-s">활성 키 · 관리자/현장 키 · 웹훅 · 마지막 사용 (읽기 전용)</span>
        </div>
        <div className="lf-p12-tblwrap">
          <table className="lf-p12-tbl">
            <thead>
              <tr><th>회사</th><th>API</th><th>활성 키</th><th>관리자 / 현장</th><th>웹훅</th><th>마지막 사용</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="t-name">{r.name}</td>
                  <td><span className={`lf-p12-tag is-${r.api_enabled ? 'ok' : 'neutral'}`}>{r.api_enabled ? '사용' : '꺼짐'}</span></td>
                  <td>{loading ? '…' : r.active_keys}</td>
                  <td className="lf-p12-small">{loading ? '…' : `${r.admin_keys} / ${r.field_keys}`}</td>
                  <td>{loading ? '…' : r.webhooks}</td>
                  <td className="lf-p12-small">{loading ? '…' : fmtDateTime(r.last_used_at)}</td>
                </tr>
              ))}
              {extraOrphans.map((u) => (
                <tr key={u.id}>
                  <td className="t-name">{u.name}</td>
                  <td><span className={`lf-p12-tag is-${u.api_enabled ? 'ok' : 'neutral'}`}>{u.api_enabled ? '사용' : '꺼짐'}</span></td>
                  <td>{u.active_keys}</td>
                  <td className="lf-p12-small">{u.admin_keys} / {u.field_keys}</td>
                  <td>{u.webhooks}</td>
                  <td className="lf-p12-small">{fmtDateTime(u.last_used_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="lf-p12-card">
        <div className="lf-p12-card-h">
          <span className="lf-p12-tile is-sm"><AdminIcon name="pulse" size={15} /></span>
          <h3>환경 점검 (읽기 전용)</h3>
          <span className="lf-p12-sec-s">SELECT 개수 조회만 해요 — 여기서 아무것도 바꾸지 않아요</span>
        </div>
        <div className="lf-p12-card-b">
          <div className="ops-envgrid">
            {ENV_DEFS.map((d) => {
              const v = env ? env[d.key] : undefined;
              return (
                <div className="ops-envcard" key={d.key} data-testid={`api-env-${d.key}`}>
                  <span>{d.label}</span>
                  <b>{v === undefined ? '…' : v == null ? '조회 불가' : v.toLocaleString()}</b>
                  <small>{d.hint}</small>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
