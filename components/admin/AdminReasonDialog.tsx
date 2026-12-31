'use client';

// components/admin/AdminReasonDialog.tsx
// ─────────────────────────────────────────────────────────────
// 운영자(super_admin) 파괴적 조작 공용 — 사유 입력 다이얼로그 (P1-1)
//  · 제목·대상 요약·한 줄 안내 + textarea(2자 이상, 최대 200자) + 취소/실행
//  · 이전에 입력한 사유는 "최근 사유" 칩 3개(localStorage `lf_admin_recent_reason`)로 재사용
//  · `useAdminReason()` 훅으로 호출: const reason = await ask({ title, description, ... });  → string | null
//  · 사유 필수 여부는 호출부가 정한다 (파괴적 조작 = 필수 · 공지 등록/토글 = 선택)
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import AdminIcon from '@/components/ui/AdminIcon';

export const RECENT_REASON_KEY = 'lf_admin_recent_reason';
const MAX_RECENT = 3;
const MAX_LEN = 200;
const MIN_LEN = 2;

export type AdminReasonRequest = {
  title: string;
  description?: string;
  targetLabel?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** true(기본) = 2자 이상 필수, false = 사유 선택(비워도 실행) */
  requireReason?: boolean;
};

function readRecent(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_REASON_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x.trim().length >= MIN_LEN).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function pushRecent(reason: string): string[] {
  const trimmed = reason.trim();
  if (!trimmed) return readRecent();
  const next = [trimmed, ...readRecent().filter((r) => r !== trimmed)].slice(0, MAX_RECENT);
  try { localStorage.setItem(RECENT_REASON_KEY, JSON.stringify(next)); } catch { /* 저장 실패는 무시 */ }
  return next;
}

export type AdminReasonDialogProps = {
  title: string;
  description?: string;
  targetLabel?: string;
  confirmLabel?: string;
  danger?: boolean;
  requireReason?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
};

export function AdminReasonDialog({
  title, description, targetLabel, confirmLabel = '실행', danger = false, requireReason = true,
  busy = false, onCancel, onConfirm,
}: AdminReasonDialogProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setRecent(readRecent());
    const t = setTimeout(() => taRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onCancel]);

  const trimmed = reason.trim();
  const tooShort = trimmed.length < MIN_LEN;

  const submit = () => {
    if (busy) return;
    if (requireReason && tooShort) {
      setError(`사유를 ${MIN_LEN}자 이상 입력해 주세요.`);
      taRef.current?.focus();
      return;
    }
    setError('');
    setRecent(pushRecent(trimmed));
    onConfirm(trimmed);
  };

  return (
    <div className="lf-p12-mov" role="presentation" data-lf-reason="1" onClick={() => { if (!busy) onCancel(); }}>
      <div
        className="lf-p12-mdl is-sm"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="reason-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lf-p12-mdl-h">
          <span className={`lf-p12-tile ${danger ? 'is-dng' : 'is-info'}`}><AdminIcon name={danger ? 'alert' : 'shield'} size={18} /></span>
          <h2 className="lf-p12-mdl-t" style={{ flex: 1, minWidth: 0 }}>{title}</h2>
          <button type="button" className="lf-p12-mdl-x" aria-label="닫기" onClick={onCancel} disabled={busy}>
            <AdminIcon name="x" size={20} />
          </button>
        </div>
        <div className="lf-p12-mdl-b">
          {targetLabel && (
            <p className="lf-p12-small" style={{ fontWeight: 800, color: 'var(--lf-text)', margin: 0, wordBreak: 'keep-all' }}>{targetLabel}</p>
          )}
          {description && (
            <p className="lf-p12-small" style={{ fontWeight: 600, lineHeight: 1.6, color: 'var(--lf-text-soft)', wordBreak: 'keep-all', margin: 0 }}>{description}</p>
          )}
          <div className="lf-p12-fld">
            <label className="lf-p12-flabel" htmlFor="lfAdminReason">
              사유 {requireReason ? <span style={{ color: 'var(--lf-danger-text)' }}>(필수 · {MIN_LEN}자 이상)</span> : <span className="lf-p12-muted">(선택)</span>}
            </label>
            <textarea
              id="lfAdminReason"
              ref={taRef}
              className="lf-p12-ta"
              rows={3}
              maxLength={MAX_LEN}
              value={reason}
              onChange={(e) => { setReason(e.target.value); if (error) setError(''); }}
              placeholder={requireReason ? '예: 고객 문의 확인 · 구독 만료일 오류 보정' : '예: 서버 점검 공지'}
              aria-invalid={!!error}
              aria-describedby={error ? 'lfAdminReasonErr' : undefined}
              style={{ width: '100%', minHeight: 84, padding: '10px 12px', resize: 'vertical', lineHeight: 1.5 }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span id="lfAdminReasonErr" className="lf-p12-small" style={{ color: error ? 'var(--lf-danger-text)' : 'var(--lf-muted)', fontWeight: 700 }}>
                {error || (requireReason ? '모든 운영자 조작은 사유와 함께 감사 로그에 기록돼요.' : '비워 두어도 등록돼요.')}
              </span>
              <span className="lf-p12-small lf-p12-muted" style={{ fontWeight: 600 }}>{trimmed.length}/{MAX_LEN}</span>
            </div>
          </div>
          {recent.length > 0 && (
            <div className="lf-p12-fld">
              <span className="lf-p12-flabel">최근 사유</span>
              <div className="lf-p12-chiprow">
                {recent.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className="lf-p12-chip"
                    data-testid="reason-recent-chip"
                    onClick={() => { setReason(r); setError(''); taRef.current?.focus(); }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="lf-p12-mdl-f">
          <button type="button" className="lf-p12-b is-sec" onClick={onCancel} disabled={busy}>취소</button>
          <button
            type="button"
            className={`lf-p12-b ${danger ? 'is-danger-solid' : 'is-pri'}`}
            onClick={submit}
            disabled={busy || (requireReason && tooShort)}
            data-testid="reason-confirm"
          >
            <AdminIcon name="check" size={16} />
            <span>{busy ? '처리 중...' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

type Pending = AdminReasonRequest & { resolve: (v: string | null) => void };

/** 사유 입력 다이얼로그 훅 — const reason = await ask({...});  null 이면 취소 */
export function useAdminReason(): { ask: (req: AdminReasonRequest) => Promise<string | null>; node: ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);

  const ask = useCallback((req: AdminReasonRequest) => {
    return new Promise<string | null>((resolve) => {
      const p: Pending = { ...req, resolve };
      pendingRef.current = p;
      setPending(p);
    });
  }, []);

  const close = useCallback((v: string | null) => {
    const p = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    p?.resolve(v);
  }, []);

  const node = pending ? (
    <AdminReasonDialog
      title={pending.title}
      description={pending.description}
      targetLabel={pending.targetLabel}
      confirmLabel={pending.confirmLabel}
      danger={pending.danger}
      requireReason={pending.requireReason !== false}
      onCancel={() => close(null)}
      onConfirm={(reason) => close(reason)}
    />
  ) : null;

  return { ask, node };
}

/** Supabase RPC 오류 메시지 → 운영자용 한글 안내 */
export function adminRpcError(raw: unknown): string {
  const msg = typeof raw === 'string' ? raw : String((raw as { message?: unknown } | null)?.message ?? raw ?? '');
  if (msg.includes('reason_required')) return '사유를 2자 이상 입력해 주세요.';
  if (msg.includes('self_change_blocked')) return '본인 계정은 바꿀 수 없어요.';
  if (msg.includes('last_super_admin')) return '마지막 SuperAdmin 은 해제할 수 없어요.';
  if (msg.includes('confirm_mismatch')) return '회사명이 일치하지 않아요.';
  if (msg.includes('already_impersonating')) return '이미 대리접속 중이에요. 먼저 종료해 주세요.';
  if (msg.includes('already_in_company')) return '이미 그 회사 화면이에요.';
  if (msg.includes('company_not_found')) return '회사를 찾을 수 없어요.';
  if (msg.includes('invalid_flags')) return '메뉴 설정 값이 올바르지 않아요.';
  if (msg.includes('impersonation_read_only')) return '읽기 전용 대리접속 중에는 수정할 수 없어요.';
  if (msg.includes('super_admin only')) return 'SuperAdmin 만 할 수 있어요.';
  if (msg.includes('Could not find the function') || msg.includes('does not exist')) {
    return '서버 함수가 아직 없어요. supabase 마이그레이션 SQL을 먼저 실행해 주세요.';
  }
  return msg;
}
