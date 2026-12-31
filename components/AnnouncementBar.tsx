'use client';

/**
 * components/AnnouncementBar.tsx
 *  1) 공지사항 띠 — 개발자가 등록한 공지를 모든 회사(또는 지정 회사) 화면 위쪽에 표시
 *  2) 대리접속 띠(P1-2 B안) — `impersonation_sessions` 의 내 활성 세션(lf_impersonation_current)을 읽어
 *     회사명 · 읽기 전용 · 남은 시간(카운트다운) · [종료하고 돌아가기]를 표시한다.
 *     · 페이지 로드 때 lf_impersonation_reconcile_self() 로 만료된 내 세션을 정리(서버 RPC · 멱등)
 *     · 남은 시간이 0 이 되면 lf_impersonation_end() 를 한 번 호출하고 /admin 으로 이동
 *     · 클라이언트는 더 이상 users 를 직접 UPDATE 하지 않는다(서버 RPC 만 세션·미러를 바꾼다)
 * TabBar 안에서 모든 사용자에게 렌더링됩니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/components/ui/UiFeedbackProvider';
import { adminRpcError } from '@/components/admin/AdminReasonDialog';

interface Ann { id: string; title: string; body?: string; level?: 'info' | 'warn' | 'urgent' }
interface Imp {
  id: number;
  target_company_id?: string;
  target_company_name: string;
  mode: string;
  remaining_seconds: number;
}

const HIDE_KEY = 'lf_ann_hidden';
const LEVEL: Record<string, { bg: string; fg: string; icon: string }> = {
  info:   { bg: '#eff6ff', fg: '#1d4ed8', icon: '📢' },
  warn:   { bg: '#fffbeb', fg: '#b45309', icon: '⚠️' },
  urgent: { bg: '#fef2f2', fg: '#b91c1c', icon: '🚨' },
};

function mmss(total: number): string {
  const t = Math.max(0, Math.floor(total));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function AnnouncementBar() {
  const toast = useToast();
  const [anns, setAnns] = useState<Ann[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [imp, setImp] = useState<Imp | null>(null);
  const [remain, setRemain] = useState(0);
  const [busy, setBusy] = useState(false);
  const endingRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    try { setHidden(JSON.parse(localStorage.getItem(HIDE_KEY) || '[]')); } catch {}
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      // 대리접속(P1-2): 만료된 내 세션을 서버에서 먼저 정리한 뒤, 현재 활성 세션을 읽는다.
      try {
        await supabase.rpc('lf_impersonation_reconcile_self');
        const { data: cur, error: curErr } = await supabase.rpc('lf_impersonation_current');
        if (!curErr && cur) {
          const row: Imp | undefined = Array.isArray(cur) ? cur[0] : (cur as Imp);
          if (row && row.id != null) {
            setImp(row);
            setRemain(Math.max(0, Number(row.remaining_seconds) || 0));
          }
        }
      } catch { /* 세션 테이블/함수가 아직 없으면 대리접속 없음으로 간주 */ }

      const { data: me } = await supabase.from('users').select('company_id').eq('id', session.user.id).single();
      if (!me) return;

      const nowIso = new Date().toISOString();
      const { data, error } = await supabase
        .from('announcements')
        .select('id, title, body, level, target_company_id, starts_at, ends_at')
        .eq('active', true)
        .lte('starts_at', nowIso)
        .order('created_at', { ascending: false })
        .limit(5);
      if (error) return; // 테이블이 아직 없으면 조용히 무시
      setAnns((data || []).filter((a: any) =>
        (!a.ends_at || a.ends_at > nowIso) && (!a.target_company_id || a.target_company_id === me.company_id)));
    })();
  }, []);

  const endImpersonation = useCallback(async (auto: boolean) => {
    if (busyRef.current || endingRef.current) return;
    busyRef.current = true;
    endingRef.current = true;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('lf_impersonation_end', { p_end_reason: auto ? '시간 만료 자동 종료' : null });
      if (error) throw error;
      sessionStorage.clear();
      window.location.href = '/admin';
    } catch (e: unknown) {
      endingRef.current = false;
      toast.error('돌아가기 실패: ' + adminRpcError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [toast]);

  // 카운트다운 — remaining_seconds 기준 1초 틱, 0 이 되면 자동 종료(1회)
  useEffect(() => {
    if (!imp) return;
    const deadline = Date.now() + Math.max(0, remain) * 1000;
    if (remain <= 0) { endImpersonation(true); return; }
    const t = setInterval(() => {
      const next = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      setRemain(next);
      if (next <= 0) { clearInterval(t); endImpersonation(true); }
    }, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imp]);

  const shown = anns.filter((a) => !hidden.includes(a.id));
  const barCount = shown.length + (imp ? 1 : 0);

  // 위쪽 띠 높이만큼 화면을 내려서 가리지 않게
  useEffect(() => {
    const h = barCount * 40;
    document.documentElement.style.setProperty('--lf-ann-h', `${h}px`);
    const prev = document.body.style.paddingTop;
    document.body.style.paddingTop = h ? `${h}px` : prev;
    return () => { document.body.style.paddingTop = prev; document.documentElement.style.setProperty('--lf-ann-h', '0px'); };
  }, [barCount]);

  const hide = (id: string) => {
    const next = [...hidden, id];
    setHidden(next);
    localStorage.setItem(HIDE_KEY, JSON.stringify(next.slice(-50)));
  };

  if (barCount === 0) return null;

  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 90 }}>
      {imp && (
        <style>{`[data-testid="imp-banner"] .imp-btn-short{display:none}@media (max-width: 600px){[data-testid="imp-banner"] .imp-extra{display:none}[data-testid="imp-banner"] .imp-txt{font-size:12px}[data-testid="imp-banner"] .imp-end-btn{padding:5px 10px;font-size:12px}[data-testid="imp-banner"] .imp-btn-long{display:none}[data-testid="imp-banner"] .imp-btn-short{display:inline}}`}</style>
      )}
      {imp && (
        <div
          data-testid="imp-banner"
          style={{ height: 40, background: '#6d28d9', color: '#fff', display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', fontSize: 13, fontWeight: 700 }}
        >
          <span className="imp-txt" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            👀 <b>{imp.target_company_name || imp.target_company_id}</b><span className="imp-extra"> 회사 화면</span> · {imp.mode === 'read_only' ? '읽기 전용' : '수정 가능'} · {mmss(remain)} 후 자동 종료
          </span>
          <button
            type="button"
            data-testid="imp-end-btn"
            className="imp-end-btn"
            onClick={() => endImpersonation(false)}
            disabled={busy}
            style={{ marginLeft: 'auto', flex: 'none', background: '#fff', color: '#6d28d9', border: 'none', borderRadius: 8, padding: '5px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer' }}
          >
            {busy ? '돌아가는 중...' : (<><span className="imp-btn-long">종료하고 돌아가기</span><span className="imp-btn-short">종료</span></>)}
          </button>
        </div>
      )}
      {shown.map((a) => {
        const st = LEVEL[a.level || 'info'] || LEVEL.info;
        return (
          <div key={a.id} style={{ height: 40, background: st.bg, color: st.fg, borderBottom: `1px solid ${st.fg}22`, display: 'flex', alignItems: 'center', gap: 8, padding: '0 14px', fontSize: 13 }}>
            <span>{st.icon}</span>
            <b style={{ whiteSpace: 'nowrap' }}>{a.title}</b>
            {a.body && <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>{a.body}</span>}
            {!a.body && <span style={{ flex: 1 }} />}
            <button onClick={() => hide(a.id)} title="닫기" style={{ background: 'none', border: 'none', color: st.fg, fontSize: 18, cursor: 'pointer', lineHeight: 1 }}>×</button>
          </div>
        );
      })}
    </div>
  );
}
