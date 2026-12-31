'use client';

// components/admin/OperatorShell.tsx
// ─────────────────────────────────────────────────────────────
// 운영자 전용 콘솔 A안 — 완전 분리형 SaaS 독립 콘솔 셸 (super_admin 전용 화면 /admin · /admin/companies)
//   기준 시안: work/ui-audit/operator-console-mockup/a_console.html · mock.css · mock.js
//
//  · 회사용 사이드바(TabBar) 대신 이 셸이 /admin · /admin/companies 의 레이아웃이 된다 → 현장 메뉴 0개
//  · 상단바(64px) · 좌측 236px 슬레이트 네이비 사이드바(3그룹 8메뉴 · 틸 액센트 · 앰버 OPS CONSOLE 배지)
//    · 하단 운영자 프로필(우경주 · SuperAdmin) · 로그아웃
//  · 모바일(≤900px): 상단 56px 헤더 + 하단 4탭(홈·회사·감사·더보기) + 더보기 시트
//  · ⌘K / Ctrl+K 글로벌 검색(메뉴 · 회사 · 가입자)
//  · 대리접속은 기존 P1-2 그대로 — 이 셸은 진입점(회사 목록)만 제공하고 RPC 호출은 페이지가 한다
//  · AnnouncementBar 를 셸 안에 렌더한다 — 대리접속 중이면 주황/노랑 읽기 전용 배너가 그대로 보인다
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import AdminIcon, { type AdminIconName } from '@/components/ui/AdminIcon';
import AnnouncementBar from '@/components/AnnouncementBar';
import { setTheme, subscribePrefs } from '@/lib/userPrefs';

export type OperatorViewKey = 'dashboard' | 'companies' | 'users' | 'qna' | 'notice' | 'audit' | 'system' | 'api';

export const OPERATOR_VIEWS: Record<OperatorViewKey, { label: string; icon: AdminIconName }> = {
  dashboard: { label: '대시보드',   icon: 'grid' },
  companies: { label: '회사·구독',  icon: 'building' },
  users:     { label: '가입자·계정', icon: 'users' },
  qna:       { label: 'Q&A 관리',   icon: 'message' },
  notice:    { label: '공지사항',   icon: 'megaphone' },
  audit:     { label: '감사 로그',  icon: 'shield' },
  system:    { label: '시스템 점검', icon: 'pulse' },
  api:       { label: 'API 모니터', icon: 'plug' },
};

export const OPERATOR_GROUPS: { title: string; items: OperatorViewKey[] }[] = [
  { title: '운영', items: ['dashboard', 'companies', 'users'] },
  { title: '지원', items: ['qna', 'notice'] },
  { title: '보안·관측', items: ['audit', 'system', 'api'] },
];

export const OPERATOR_VIEW_KEYS = Object.keys(OPERATOR_VIEWS) as OperatorViewKey[];

export function isOperatorViewKey(v: unknown): v is OperatorViewKey {
  return typeof v === 'string' && (OPERATOR_VIEW_KEYS as string[]).includes(v);
}

export interface OperatorCompanyLite { id: string; name: string; admin?: string; members?: number }
export interface OperatorUserLite { id: string; name: string; email: string; company?: string }

export interface OperatorShellProps {
  /** 현재 메뉴(활성 표시 + 상단 제목) */
  view: OperatorViewKey;
  /** /admin 처럼 한 화면 안에서 뷰를 바꿀 때. 없으면 라우터로 /admin?view=… 이동 */
  onNavigate?: (view: OperatorViewKey) => void;
  userName: string;
  /** 메뉴 옆 숫자 배지 (null/undefined = 배지 없음) */
  counts?: Partial<Record<OperatorViewKey, number | null>>;
  companies: OperatorCompanyLite[];
  users: OperatorUserLite[];
  /** ⌘K 검색에서 회사를 고르면 (기본: 회사·구독 화면으로 이동 + 그 회사 선택) */
  onPickCompany?: (companyId: string) => void;
  /** ⌘K 검색에서 가입자를 고르면 (기본: 가입자·계정으로 이동 + 검색어 채움) */
  onPickUser?: (query: string) => void;
  children: ReactNode;
}

export default function OperatorShell({
  view, onNavigate, userName, counts, companies, users, onPickCompany, onPickUser, children,
}: OperatorShellProps) {
  const router = useRouter();
  const [pop, setPop] = useState<null | 'imp' | 'notif' | 'profile'>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dark, setDark] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const title = view === 'dashboard' ? '운영 대시보드' : OPERATOR_VIEWS[view].label;

  // ── 테마(라이트/다크) — 앱 설정(lf_theme)과 같은 값을 읽고 쓴다 ──
  useEffect(() => {
    const read = () => setDark(document.documentElement.dataset.theme === 'dark');
    read();
    return subscribePrefs(read);
  }, []);
  const toggleTheme = () => setTheme(dark ? 'light' : 'dark');

  // ── 이동 ──
  const go = useCallback((key: OperatorViewKey, companyId?: string) => {
    setPop(null); setSheetOpen(false); setSearchOpen(false);
    if (onNavigate) { onNavigate(key); return; }
    const qs = key === 'dashboard' ? '' : `?view=${key}${companyId ? `&company=${encodeURIComponent(companyId)}` : ''}`;
    router.push(`/admin${qs}`);
  }, [onNavigate, router]);

  const logout = async () => {
    setPop(null); setSheetOpen(false);
    try { await supabase.auth.signOut(); } finally { router.push('/login'); }
  };

  // ── ⌘K / Ctrl+K ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuery('');
        setSearchOpen(true);
      } else if (e.key === 'Escape') {
        setPop(null); setSheetOpen(false); setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 검색 모달 열리면 입력칸 포커스
  useEffect(() => {
    if (!searchOpen) return;
    const t = setTimeout(() => searchRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [searchOpen]);

  // 팝오버 바깥 클릭 닫기
  useEffect(() => {
    if (!pop) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && el.closest('.ops-anchor')) return;
      setPop(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pop]);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    const menus = OPERATOR_VIEW_KEYS.filter((k) => !q || OPERATOR_VIEWS[k].label.toLowerCase().includes(q));
    const cos = companies.filter((c) => !q || `${c.name} ${c.admin || ''}`.toLowerCase().includes(q)).slice(0, 6);
    const us = q
      ? users.filter((u) => `${u.name} ${u.email} ${u.company || ''}`.toLowerCase().includes(q)).slice(0, 5)
      : [];
    return { menus, cos, us };
  }, [query, companies, users]);

  const pickCompany = (cid: string) => {
    setSearchOpen(false);
    if (onPickCompany) { setPop(null); onPickCompany(cid); return; }
    go('companies', cid);
  };
  const pickUser = (name: string) => {
    setSearchOpen(false);
    if (onPickUser) { setPop(null); onPickUser(name); return; }
    go('users');
  };

  const impList = companies.slice(0, 8);

  return (
    <div className="lf-p12 lf-ops">
      <AnnouncementBar />

      <div className="ops-shell">
        {/* ── 좌측 사이드바 (PC) ── */}
        <aside className="ops-side" aria-label="운영자 콘솔 전용 메뉴">
          <div className="ops-brand">
            <span className="ops-logo" aria-hidden="true"><AdminIcon name="logo" size={20} /></span>
            <div className="ops-brand-txt"><b>LiftField</b><span>Operator</span></div>
          </div>
          <span className="ops-badge">OPS CONSOLE</span>
          <nav className="ops-nav" aria-label="운영자 메뉴">
            {OPERATOR_GROUPS.map((g) => (
              <div className="ops-nav-grp" key={g.title}>
                <div className="ops-nav-gl">{g.title}</div>
                {g.items.map((k) => {
                  const on = view === k;
                  const n = counts?.[k];
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`ops-navi${on ? ' is-on' : ''}`}
                      aria-current={on ? 'page' : undefined}
                      data-testid={`ops-nav-${k}`}
                      onClick={() => go(k)}
                    >
                      <AdminIcon name={OPERATOR_VIEWS[k].icon} size={17} />
                      <span>{OPERATOR_VIEWS[k].label}</span>
                      {n != null && <span className="n">{n}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="ops-sfoot">
            <span className="ops-avatar" aria-hidden="true">{userName.charAt(0) || '운'}</span>
            <div className="ops-sfoot-txt">
              <b>{userName || '운영자'}</b>
              <span>SuperAdmin 운영자</span>
            </div>
            <button type="button" className="ops-sout" aria-label="로그아웃" title="로그아웃" onClick={logout}>
              <AdminIcon name="logout" size={17} />
            </button>
          </div>
        </aside>

        {/* ── 본문 ── */}
        <div className="ops-main">
          <header className="ops-topbar">
            <div className="ops-mbrand">
              <span className="ops-logo is-sm" aria-hidden="true"><AdminIcon name="logo" size={17} /></span>
              <b>LiftField</b>
              <span className="ops-badge is-sm">OPS</span>
            </div>
            <div className="ops-ttl">
              <span className="ops-ttl-eb">OPERATOR CONSOLE</span>
              <b>{title}</b>
            </div>

            <button
              type="button"
              className="ops-gsbtn"
              data-testid="ops-search-open"
              aria-label="운영자 콘솔 검색 열기"
              onClick={() => { setQuery(''); setSearchOpen(true); }}
            >
              <AdminIcon name="search" size={16} />
              <span className="grow">회사 · 가입자 · 메뉴 검색</span>
              <kbd>⌘K</kbd>
            </button>

            {/* 대리접속 빠른 이동 */}
            <div className="ops-anchor">
              <button
                type="button"
                className="lf-p12-b is-sec is-sm ops-imq"
                aria-haspopup="menu"
                aria-expanded={pop === 'imp'}
                data-testid="ops-imp-quick"
                onClick={() => setPop(pop === 'imp' ? null : 'imp')}
              >
                <AdminIcon name="eye" size={15} />
                <span>대리접속</span>
                <AdminIcon name="chevd" size={13} />
              </button>
              {pop === 'imp' && (
                <div className="ops-pop" role="menu" aria-label="대리접속 회사 선택">
                  <div className="ops-pop-h">대리접속 · 회사 선택</div>
                  {impList.length === 0 ? (
                    <div className="ops-pop-empty">등록된 회사가 없어요.</div>
                  ) : impList.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitem"
                      className="ops-pop-i"
                      onClick={() => { setPop(null); go('companies', c.id); }}
                    >
                      <AdminIcon name="building" size={15} />
                      <span>{c.name}</span>
                      <small>{c.members != null ? `${c.members}명` : ''}</small>
                    </button>
                  ))}
                  <div className="ops-pop-sep" />
                  <p className="ops-pop-note">회사·구독 화면에서 [이 회사로 보기]로 들어가요 · 읽기 전용 · 60분 자동 종료 · 감사 로그 기록</p>
                </div>
              )}
            </div>

            <button
              type="button"
              className="ops-ibtn ops-msearch"
              aria-label="검색"
              onClick={() => { setQuery(''); setSearchOpen(true); }}
            >
              <AdminIcon name="search" size={19} />
            </button>

            <button
              type="button"
              className="ops-ibtn"
              aria-label={dark ? '라이트 모드로 전환' : '다크 모드로 전환'}
              data-testid="ops-theme-toggle"
              onClick={toggleTheme}
            >
              <AdminIcon name={dark ? 'sun' : 'moon'} size={19} />
            </button>

            {/* 알림 */}
            <div className="ops-anchor">
              <button
                type="button"
                className="ops-ibtn"
                aria-label="알림"
                aria-haspopup="menu"
                aria-expanded={pop === 'notif'}
                onClick={() => setPop(pop === 'notif' ? null : 'notif')}
              >
                <AdminIcon name="bell" size={19} />
                <span className="dot" aria-hidden="true" />
              </button>
              {pop === 'notif' && (
                <div className="ops-pop" role="menu" aria-label="알림">
                  <div className="ops-pop-h">알림</div>
                  <button type="button" role="menuitem" className="ops-pop-i" onClick={() => go('qna')}>
                    <AdminIcon name="message" size={15} /><span>Q&amp;A 관리</span>
                    <small>{counts?.qna != null ? `${counts.qna}건` : '열기'}</small>
                  </button>
                  <button type="button" role="menuitem" className="ops-pop-i" onClick={() => go('audit')}>
                    <AdminIcon name="shield" size={15} /><span>감사 로그</span>
                    <small>열기</small>
                  </button>
                  <button type="button" role="menuitem" className="ops-pop-i" onClick={() => go('system')}>
                    <AdminIcon name="pulse" size={15} /><span>시스템 점검</span>
                    <small>열기</small>
                  </button>
                  <div className="ops-pop-sep" />
                  <p className="ops-pop-note">회사 현장 알림(고장·점검)은 회사 화면에서만 받아요.</p>
                </div>
              )}
            </div>

            {/* 프로필 */}
            <div className="ops-anchor">
              <button
                type="button"
                className="ops-prof"
                aria-label="운영자 프로필"
                aria-haspopup="menu"
                aria-expanded={pop === 'profile'}
                onClick={() => setPop(pop === 'profile' ? null : 'profile')}
              >
                <span className="ops-avatar is-navy" aria-hidden="true">{userName.charAt(0) || '운'}</span>
                <span className="ops-prof-name">{userName || '운영자'}</span>
              </button>
              {pop === 'profile' && (
                <div className="ops-pop" role="menu" aria-label="운영자 프로필">
                  <div className="ops-pop-me">
                    <span className="ops-avatar is-navy" aria-hidden="true">{userName.charAt(0) || '운'}</span>
                    <div><b>{userName || '운영자'}</b><span>시스템 관리자 · SuperAdmin</span></div>
                  </div>
                  <div className="ops-pop-sep" />
                  <button type="button" role="menuitem" className="ops-pop-i" onClick={toggleTheme}>
                    <AdminIcon name={dark ? 'sun' : 'moon'} size={15} /><span>{dark ? '라이트 모드로' : '다크 모드로'}</span>
                  </button>
                  <button type="button" role="menuitem" className="ops-pop-i" onClick={logout}>
                    <AdminIcon name="logout" size={15} /><span>로그아웃</span>
                  </button>
                </div>
              )}
            </div>
          </header>

          <main className="ops-content">{children}</main>
        </div>
      </div>

      {/* ── 모바일 하단 4탭 ── */}
      <nav className="ops-btabs" aria-label="운영자 콘솔 탭">
        <button type="button" className={`ops-bti${view === 'dashboard' ? ' is-on' : ''}`} onClick={() => go('dashboard')}>
          <AdminIcon name="grid" size={21} />홈
        </button>
        <button type="button" className={`ops-bti${view === 'companies' ? ' is-on' : ''}`} onClick={() => go('companies')}>
          <AdminIcon name="building" size={21} />회사
        </button>
        <button type="button" className={`ops-bti${view === 'audit' ? ' is-on' : ''}`} onClick={() => go('audit')}>
          <AdminIcon name="shield" size={21} />감사
        </button>
        <button
          type="button"
          className={`ops-bti${sheetOpen || (['users', 'qna', 'notice', 'system', 'api'] as string[]).includes(view) ? ' is-on' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          data-testid="ops-sheet-open"
          onClick={() => setSheetOpen(true)}
        >
          <AdminIcon name="menu" size={21} />더보기
        </button>
      </nav>

      {/* ── 더보기 시트 ── */}
      {sheetOpen && (
        <div className="ops-sheet-ov" onClick={() => setSheetOpen(false)}>
          <div className="ops-sheet" role="dialog" aria-modal="true" aria-label="더보기 메뉴" onClick={(e) => e.stopPropagation()}>
            <div className="ops-sheet-grab" aria-hidden="true" />
            <div className="ops-sheet-h">
              <b>더보기</b>
              <button type="button" className="ops-ibtn" aria-label="닫기" onClick={() => setSheetOpen(false)}>
                <AdminIcon name="x" size={18} />
              </button>
            </div>
            {(['users', 'qna', 'notice', 'system', 'api'] as OperatorViewKey[]).map((k) => (
              <button key={k} type="button" className="ops-sheet-i" data-testid={`ops-sheet-${k}`} onClick={() => go(k)}>
                <AdminIcon name={OPERATOR_VIEWS[k].icon} size={18} />
                <span>{OPERATOR_VIEWS[k].label}</span>
                {counts?.[k] != null && <span className="n">{counts[k]}</span>}
              </button>
            ))}
            <div className="ops-sheet-sep" />
            <button type="button" className="ops-sheet-i" onClick={() => go('companies')}>
              <AdminIcon name="eye" size={18} /><span>대리접속 (회사 선택)</span>
            </button>
            <button type="button" className="ops-sheet-i" onClick={toggleTheme}>
              <AdminIcon name={dark ? 'sun' : 'moon'} size={18} /><span>{dark ? '라이트 모드' : '다크 모드'}</span>
            </button>
            <button type="button" className="ops-sheet-i" onClick={logout}>
              <AdminIcon name="logout" size={18} /><span>로그아웃</span>
            </button>
          </div>
        </div>
      )}

      {/* ── ⌘K 글로벌 검색 ── */}
      {searchOpen && (
        <div className="ops-gs-ov" role="dialog" aria-modal="true" aria-label="운영자 콘솔 검색" data-testid="ops-search-modal" onClick={() => setSearchOpen(false)}>
          <div className="ops-gs" onClick={(e) => e.stopPropagation()}>
            <div className="ops-gs-top">
              <AdminIcon name="search" size={18} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="메뉴 · 회사 · 가입자 검색"
                aria-label="검색어"
                data-testid="ops-search-input"
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  const first = searchResults.menus[0];
                  if (first) go(first);
                  else if (searchResults.cos[0]) pickCompany(searchResults.cos[0].id);
                  else if (searchResults.us[0]) pickUser(searchResults.us[0].name);
                }}
              />
              <kbd>ESC</kbd>
            </div>
            <div className="ops-gs-list">
              {searchResults.menus.length === 0 && searchResults.cos.length === 0 && searchResults.us.length === 0 && (
                <div className="ops-gs-empty">검색 결과가 없어요</div>
              )}
              {searchResults.menus.length > 0 && (
                <>
                  <div className="ops-gs-grp">메뉴</div>
                  {searchResults.menus.map((k) => (
                    <button key={k} type="button" className="ops-gs-i" data-testid={`ops-search-menu-${k}`} onClick={() => go(k)}>
                      <span className="gi-ic"><AdminIcon name={OPERATOR_VIEWS[k].icon} size={15} /></span>
                      {OPERATOR_VIEWS[k].label}
                      <small>바로 이동</small>
                    </button>
                  ))}
                </>
              )}
              {searchResults.cos.length > 0 && (
                <>
                  <div className="ops-gs-grp">회사 — 메뉴 설정 · 대리접속</div>
                  {searchResults.cos.map((c) => (
                    <button key={c.id} type="button" className="ops-gs-i" data-testid="ops-search-company" onClick={() => pickCompany(c.id)}>
                      <span className="gi-ic"><AdminIcon name="building" size={15} /></span>
                      {c.name}
                      <small>{c.admin ? `${c.admin} · ` : ''}{c.members != null ? `${c.members}명` : ''}</small>
                    </button>
                  ))}
                </>
              )}
              {searchResults.us.length > 0 && (
                <>
                  <div className="ops-gs-grp">가입자</div>
                  {searchResults.us.map((u) => (
                    <button key={u.id} type="button" className="ops-gs-i" data-testid="ops-search-user" onClick={() => pickUser(u.name)}>
                      <span className="gi-ic"><AdminIcon name="users" size={15} /></span>
                      {u.name}
                      <small>{u.company || u.email}</small>
                    </button>
                  ))}
                </>
              )}
            </div>
            <div className="ops-gs-foot"><span>Enter 첫 결과</span><span>Esc 닫기</span><span>클릭으로 바로 이동</span></div>
          </div>
        </div>
      )}
    </div>
  );
}
