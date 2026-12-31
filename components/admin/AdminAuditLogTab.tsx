'use client';

// components/admin/AdminAuditLogTab.tsx
// ─────────────────────────────────────────────────────────────
// /admin › 10번째 탭 "감사 로그" — 운영자(super_admin) 행위 감사 로그(admin_audit_logs) 조회
//  · RLS: super_admin SELECT 만(정책 admin_audit_logs_select_super_admin)
//  · 기간(오늘/7일/30일/전체) · 행동(전체/대리접속/구독/계정/회사/공지/Q&A) · 검색(행위자·대상)
//  · 50건씩 페이징("더 보기") · before→after 펼침(달라진 항목만) · 사유·IP·UA 표시
//  · 테이블이 아직 없으면(마이그레이션 전) 안내 배너
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import AdminIcon from '@/components/ui/AdminIcon';

const PAGE = 50;

const FIELDS = 'id,created_at,actor_name,actor_email,action,target_company_id,target_label,target_user_id,before,after,reason,ip,source,function_name,user_agent';

export interface AuditRow {
  id: number;
  created_at: string;
  actor_name?: string | null;
  actor_email?: string | null;
  action: string;
  target_company_id?: string | null;
  target_label?: string | null;
  target_user_id?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  ip?: string | null;
  source?: string | null;
  function_name?: string | null;
  user_agent?: string | null;
}

type Tone = 'neutral' | 'ok' | 'warn' | 'info' | 'danger' | 'purple';

const ACTION_META: Record<string, { label: string; tone: Tone }> = {
  'impersonation.start':          { label: '대리접속 시작', tone: 'purple' },
  'impersonation.end':            { label: '대리접속 종료', tone: 'purple' },
  'impersonation.expire':         { label: '대리접속 만료', tone: 'purple' },
  'subscription.update':          { label: '구독 수정', tone: 'info' },
  'user.super_admin_grant':       { label: 'SuperAdmin 부여', tone: 'warn' },
  'user.super_admin_revoke':      { label: 'SuperAdmin 해제', tone: 'danger' },
  'user.suspend':                 { label: '계정 정지', tone: 'danger' },
  'user.restore':                 { label: '계정 복구', tone: 'ok' },
  'user.delete':                  { label: '계정 삭제', tone: 'danger' },
  'user.purge_orphans':           { label: '가입 계정 일괄 정리', tone: 'danger' },
  'user.update':                  { label: '계정 수정', tone: 'neutral' },
  'user.company_move':            { label: '회사 이동', tone: 'purple' },
  'user.create':                  { label: '계정 생성', tone: 'ok' },
  'qna.delete':                   { label: 'Q&A 삭제', tone: 'danger' },
  'qna.create':                   { label: 'Q&A 등록', tone: 'ok' },
  'qna.update':                   { label: 'Q&A 수정', tone: 'neutral' },
  'notice.create':                { label: '공지 등록', tone: 'ok' },
  'notice.update':                { label: '공지 수정', tone: 'info' },
  'notice.delete':                { label: '공지 삭제', tone: 'danger' },
  'company.subscription_activate':{ label: '결제완료(1년)', tone: 'ok' },
  'company.trial_extend':         { label: '체험 연장', tone: 'info' },
  'company.suspend':              { label: '회사 정지', tone: 'danger' },
  'company.subscription_update':  { label: '회사 구독 수정', tone: 'info' },
  'company.deletion_schedule':    { label: '삭제 예약', tone: 'warn' },
  'company.deletion_cancel':      { label: '삭제 예약 취소', tone: 'ok' },
  'company.delete':               { label: '회사 완전 삭제', tone: 'danger' },
  'company.update':               { label: '회사 수정', tone: 'neutral' },
  'company.create':               { label: '회사 생성', tone: 'ok' },
  'company.feature_flags.update': { label: '전용 메뉴·기능 스위치 변경', tone: 'info' },
};

const PERIODS: { key: 'today' | '7d' | '30d' | 'all'; label: string }[] = [
  { key: 'today', label: '오늘' },
  { key: '7d', label: '7일' },
  { key: '30d', label: '30일' },
  { key: 'all', label: '전체' },
];

const ACTION_GROUPS: { key: string; label: string; actions: string[] | null }[] = [
  { key: 'all', label: '전체 행동', actions: null },
  { key: 'impersonation', label: '대리접속', actions: ['impersonation.start', 'impersonation.end', 'impersonation.expire'] },
  { key: 'subscription', label: '구독', actions: ['subscription.update', 'company.subscription_activate', 'company.trial_extend', 'company.subscription_update', 'company.suspend'] },
  { key: 'account', label: '계정', actions: ['user.super_admin_grant', 'user.super_admin_revoke', 'user.suspend', 'user.restore', 'user.delete', 'user.purge_orphans', 'user.update', 'user.company_move', 'user.create'] },
  { key: 'company', label: '회사', actions: ['company.deletion_schedule', 'company.deletion_cancel', 'company.delete', 'company.update', 'company.create', 'company.feature_flags.update'] },
  { key: 'notice', label: '공지', actions: ['notice.create', 'notice.update', 'notice.delete'] },
  { key: 'qna', label: 'Q&A', actions: ['qna.delete', 'qna.create', 'qna.update'] },
];

function kstDateTime(v?: string | null): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '-';
  const p = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value || '';
  return `${g('year')}.${g('month')}.${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
}

function kstTodayStartIso(now: Date = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(now); // YYYY-MM-DD
  return new Date(`${day}T00:00:00+09:00`).toISOString();
}

function diffValue(before: unknown, after: unknown): string {
  if (after === undefined && before === undefined) return '—';
  const v = after !== undefined ? after : before;
  if (v === undefined) return '—';
  if (v === null) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export default function AdminAuditLogTab() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  const [err, setErr] = useState('');
  const [tableMissing, setTableMissing] = useState(false);
  const [period, setPeriod] = useState<'today' | '7d' | '30d' | 'all'>('all');
  const [group, setGroup] = useState('all');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const buildQuery = useCallback((offset: number) => {
    const since = period === 'today' ? kstTodayStartIso()
      : period === '7d' ? new Date(Date.now() - 7 * 864e5).toISOString()
      : period === '30d' ? new Date(Date.now() - 30 * 864e5).toISOString()
      : null;
    const acts = ACTION_GROUPS.find((g) => g.key === group)?.actions || null;
    const s = debounced.trim().replace(/[,()%*\\]/g, ' ').trim().slice(0, 40);

    let q = supabase
      .from('admin_audit_logs')
      .select(FIELDS, { count: 'exact' })
      .order('created_at', { ascending: false });
    if (since) q = q.gte('created_at', since);
    if (acts) q = q.in('action', acts);
    if (s) q = q.or(`actor_name.ilike.%${s}%,actor_email.ilike.%${s}%,target_label.ilike.%${s}%`);
    return q.range(offset, offset + PAGE - 1);
  }, [period, group, debounced]);

  const loadFirst = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setErr('');
    try {
      const { data, error, count } = await buildQuery(0);
      if (seq !== seqRef.current) return;
      if (error) {
        const missing = error.code === '42P01' || /admin_audit_logs/i.test(error.message) || /does not exist/i.test(error.message);
        setTableMissing(missing);
        setErr(error.message);
        setRows([]);
        setTotal(null);
        return;
      }
      setTableMissing(false);
      setRows((data || []) as AuditRow[]);
      setTotal(typeof count === 'number' ? count : (data || []).length);
    } catch (e: unknown) {
      if (seq === seqRef.current) setErr(String((e as Error)?.message || e));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => { loadFirst(); }, [loadFirst]);

  const loadMore = async () => {
    setMoreLoading(true);
    try {
      const { data, error, count } = await buildQuery(rows.length);
      if (error) { setErr(error.message); return; }
      setRows((prev) => [...prev, ...((data || []) as AuditRow[])]);
      if (typeof count === 'number') setTotal(count);
    } finally {
      setMoreLoading(false);
    }
  };

  const hasMore = total != null ? rows.length < total : rows.length >= PAGE && rows.length % PAGE === 0;

  const detailOf = (r: AuditRow) => {
    const b = r.before || null;
    const a = r.after || null;
    const keys = Array.from(new Set([...Object.keys(b || {}), ...Object.keys(a || {})]));
    const diff = keys.filter((k) => !sameValue(b?.[k], a?.[k]));
    return { b, a, diff, all: keys };
  };

  const empty = !loading && rows.length === 0;

  return (
    <div className="lf-p12-sec" style={{ gap: 10 }} data-testid="audit-tab">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="lf-p12-search" style={{ flex: '1 1 220px' }}>
          <AdminIcon name="search" size={18} />
          <input
            className="lf-p12-inp"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="행위자 / 대상 검색"
            aria-label="감사 로그 검색"
            data-testid="audit-search"
          />
        </div>
        <select
          className="lf-p12-sel"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          aria-label="행동 필터"
          data-testid="audit-action-filter"
          style={{ width: 150, flex: 'none' }}
        >
          {ACTION_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
        </select>
      </div>
      <div className="lf-p12-chiprow" role="group" aria-label="기간 필터">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            className="lf-p12-chip"
            aria-pressed={period === p.key}
            data-testid={`audit-period-${p.key}`}
            onClick={() => setPeriod(p.key)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <p className="lf-p12-count">
        {loading ? '불러오는 중...' : <>총 <b>{total ?? rows.length}</b>건 {rows.length > 0 && total != null && total > rows.length ? `(지금 ${rows.length}건 표시)` : ''}</>}
      </p>

      {tableMissing ? (
        <div className="lf-p12-banner is-warn">
          <span className="lf-p12-tile is-warn is-sm"><AdminIcon name="alert" size={15} /></span>
          <span className="lf-p12-banner-b">
            감사 로그 테이블이 아직 없어요. Supabase SQL Editor에서 <b>supabase/migration_admin_audit_logs.sql</b> 을 실행해 주세요.
            <span style={{ display: 'block', fontSize: 11.5, marginTop: 2 }}>{err}</span>
          </span>
        </div>
      ) : err ? (
        <div className="lf-p12-banner is-dng">
          <span className="lf-p12-tile is-dng is-sm"><AdminIcon name="alert" size={15} /></span>
          <span className="lf-p12-banner-b">감사 로그를 불러오지 못했어요: {err}</span>
        </div>
      ) : empty ? (
        <div className="lf-p12-card">
          <div className="lf-p12-empty">
            <span className="lf-p12-tile is-lg"><AdminIcon name="shield" size={20} /></span>
            <b>아직 기록이 없어요.</b>
            <span>운영자 조작이 생기면 여기에 남습니다.</span>
          </div>
        </div>
      ) : (
        <div className="lf-p12-card lf-p12-listtable">
          <div className="lf-p12-tblwrap">
            <table className="lf-p12-tbl">
              <thead>
                <tr>
                  <th>시각 (KST)</th><th>행위자</th><th>행동</th><th>대상</th><th>사유</th><th>자세히</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const meta = ACTION_META[r.action] || { label: r.action, tone: 'neutral' as Tone };
                  const open = openId === r.id;
                  const d = detailOf(r);
                  return (
                    <FragmentRow
                      key={r.id}
                      row={r}
                      meta={meta}
                      open={open}
                      onToggle={() => setOpenId(open ? null : r.id)}
                      detail={d}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="lf-p12-mcards">
            {rows.map((r) => {
              const meta = ACTION_META[r.action] || { label: r.action, tone: 'neutral' as Tone };
              const open = openId === r.id;
              const d = detailOf(r);
              return (
                <div className="lf-p12-mcard" key={r.id} data-testid="audit-card">
                  <div className="lf-p12-mcard-top">
                    <div className="lf-p12-mcard-main">
                      <div className="lf-p12-mcard-name">{r.actor_name || r.actor_email || '-'}</div>
                      <div className="lf-p12-mcard-sub">{kstDateTime(r.created_at)}</div>
                    </div>
                    <span className={`lf-p12-tag is-${meta.tone}`}>{meta.label}</span>
                  </div>
                  <div className="lf-p12-mcard-kv">
                    <span>대상 <b>{r.target_label || r.target_company_id || '-'}</b></span>
                    {r.reason && <span>사유 <b>{r.reason}</b></span>}
                  </div>
                  <div className="lf-p12-mcard-act">
                    <button type="button" className="lf-p12-b is-sec is-sm" onClick={() => setOpenId(open ? null : r.id)}>
                      <AdminIcon name="chevd" size={14} />
                      <span>{open ? '접기' : '자세히'}</span>
                    </button>
                  </div>
                  {open && <AuditDetail row={r} detail={d} />}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hasMore && !tableMissing && !err && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button type="button" className="lf-p12-b is-sec" onClick={loadMore} disabled={moreLoading} data-testid="audit-more">
            <AdminIcon name="refresh" size={15} />
            <span>{moreLoading ? '불러오는 중...' : `더 보기 (50건씩${total != null ? ` · 남은 ${Math.max(0, total - rows.length)}건` : ''})`}</span>
          </button>
        </div>
      )}
    </div>
  );
}

type Detail = { b: Record<string, unknown> | null; a: Record<string, unknown> | null; diff: string[]; all: string[] };

function AuditDetail({ row, detail }: { row: AuditRow; detail: Detail }) {
  return (
    <div data-testid="audit-detail" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, lineHeight: 1.5 }}>
      {detail.diff.length === 0 ? (
        <span className="lf-p12-muted" style={{ fontWeight: 600 }}>변경된 값 없음 (기록만 남김)</span>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="lf-p12-tbl" style={{ fontSize: 12 }}>
            <thead>
              <tr><th>항목</th><th>변경 전</th><th>변경 후</th></tr>
            </thead>
            <tbody>
              {detail.diff.map((k) => (
                <tr key={k}>
                  <td style={{ fontWeight: 700 }}>{k}</td>
                  <td style={{ wordBreak: 'break-all' }}>{diffValue(detail.b?.[k], undefined)}</td>
                  <td style={{ wordBreak: 'break-all' }}>{diffValue(undefined, detail.a?.[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="lf-p12-muted" style={{ wordBreak: 'break-all' }}>
        사유: <b style={{ color: 'var(--lf-text)' }}>{row.reason || '—'}</b> · IP: {row.ip || '—'} · source: {row.source || '—'} · fn: {row.function_name || '—'} · id: {row.id}
      </div>
      {row.user_agent && <div className="lf-p12-muted" style={{ wordBreak: 'break-all' }}>UA: {row.user_agent}</div>}
    </div>
  );
}

function FragmentRow({ row, meta, open, onToggle, detail }: {
  row: AuditRow;
  meta: { label: string; tone: Tone };
  open: boolean;
  onToggle: () => void;
  detail: Detail;
}) {
  return (
    <>
      <tr data-testid="audit-row">
        <td className="lf-p12-small" style={{ whiteSpace: 'nowrap' }}>{kstDateTime(row.created_at)}</td>
        <td>
          <div className="t-name">{row.actor_name || '-'}</div>
          {row.actor_email && <div className="t-sub">{row.actor_email}</div>}
        </td>
        <td><span className={`lf-p12-tag is-${meta.tone}`}>{meta.label}</span></td>
        <td style={{ wordBreak: 'break-all' }}>{row.target_label || row.target_company_id || '-'}</td>
        <td style={{ wordBreak: 'keep-all' }}>{row.reason || <span className="lf-p12-muted">—</span>}</td>
        <td>
          <button type="button" className="lf-p12-b is-sec is-sm" onClick={onToggle} aria-expanded={open}>
            <AdminIcon name="chevd" size={14} />
            <span>{open ? '접기' : '자세히'}</span>
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} style={{ background: 'var(--lf-surface-2)' }}>
            <AuditDetail row={row} detail={detail} />
          </td>
        </tr>
      )}
    </>
  );
}
