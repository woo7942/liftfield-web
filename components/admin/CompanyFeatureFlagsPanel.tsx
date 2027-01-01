'use client';

// components/admin/CompanyFeatureFlagsPanel.tsx
// ─────────────────────────────────────────────────────────────
// '회사별 전용 메뉴 · 기능 스위치' 패널 — companies.feature_flags(JSONB)
//   기준 시안: work/ui-audit/operator-console-mockup/mock.js › menuPanel()
//
//  · 회사 칩으로 회사를 고르고, 기본 메뉴 10종 ON/OFF + 전용 커스텀 메뉴 애드온(마스터 스위치·목록·추가/삭제)
//  · [저장] → 사유 입력 다이얼로그(2자 이상) → lf_admin_update_company_feature_flags RPC
//      (서버가 super_admin 확인 · 사유 검증 · admin_audit_logs 에 before/after 기록)
//  · 저장 전까지는 이 화면의 '초안'만 바뀐다 — 실제 회사 화면(TabBar)은 [저장] 이후에만 바뀐다
//  · companies 행이 없는 회사(예: 에이스승강기)는 기본값(전부 ON · 애드온 OFF)으로 보여 주고 저장은 막는다
// ─────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import AdminIcon from '@/components/ui/AdminIcon';
import { useToast } from '@/components/ui/UiFeedbackProvider';
import { useAdminReason, adminRpcError } from '@/components/admin/AdminReasonDialog';
import {
  BASE_MENUS, MAX_CUSTOM_LABEL, MAX_CUSTOM_MENUS,
  normalizeFeatureFlags, sameFeatureFlags, toFlagsPayload,
  type BaseMenuKey, type NormalizedFeatureFlags,
} from '@/lib/featureFlags';

export interface FlagCompanyOption {
  id: string;
  name: string;
  /** companies 테이블에 행이 있는지 (없으면 저장 불가 · 기본값으로만 표시) */
  hasRow: boolean;
}

export interface CompanyFeatureFlagsPanelProps {
  companies: FlagCompanyOption[];
  /** DB 에서 읽은 회사별 feature_flags (없으면 기본값) */
  saved: Record<string, NormalizedFeatureFlags>;
  selectedId: string | null;
  onSelect: (companyId: string) => void;
  onSaved: (companyId: string, flags: NormalizedFeatureFlags) => void;
}

export default function CompanyFeatureFlagsPanel({
  companies, saved, selectedId, onSelect, onSaved,
}: CompanyFeatureFlagsPanelProps) {
  const toast = useToast();
  const reasonDlg = useAdminReason();
  const company = useMemo(
    () => companies.find((c) => c.id === selectedId) || companies[0] || null,
    [companies, selectedId],
  );
  const savedFlags = useMemo(
    () => normalizeFeatureFlags(company ? saved[company.id] : null),
    [company, saved],
  );
  const savedKey = JSON.stringify(savedFlags);
  const [draft, setDraft] = useState<NormalizedFeatureFlags>(savedFlags);
  const [addonName, setAddonName] = useState('');
  const [saving, setSaving] = useState(false);

  // 회사를 바꾸거나 저장된 값이 갱신되면 초안을 저장값으로 되돌린다
  useEffect(() => {
    setDraft(savedFlags);
    setAddonName('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id, savedKey]);

  if (!company) {
    return (
      <div className="lf-p12-card" id="menuPanel" data-testid="feature-flags-panel">
        <div className="lf-p12-empty">
          <span className="lf-p12-tile is-lg"><AdminIcon name="grid" size={20} /></span>
          <b>등록된 회사가 없어요.</b>
          <span>회사가 생기면 여기에서 회사별 전용 메뉴를 켜고 끌 수 있어요.</span>
        </div>
      </div>
    );
  }

  const dirty = !sameFeatureFlags(draft, savedFlags);
  const enabledCount = BASE_MENUS.filter((m) => !draft.hiddenMenus.includes(m.key)).length;
  const canSave = company.hasRow && dirty && !saving;

  const toggleMenu = (key: BaseMenuKey) => {
    setDraft((d) => {
      const hidden = d.hiddenMenus.includes(key)
        ? d.hiddenMenus.filter((k) => k !== key)
        : [...d.hiddenMenus, key];
      return { ...d, hiddenMenus: hidden };
    });
  };

  const addCustomMenu = () => {
    const label = addonName.trim().slice(0, MAX_CUSTOM_LABEL);
    if (!label) { toast.info('추가할 전용 메뉴 이름을 입력해 주세요.'); return; }
    if (!draft.customAddonEnabled) { toast.info('먼저 [전용 메뉴 애드온 사용]을 켜 주세요.'); return; }
    if (draft.customMenus.length >= MAX_CUSTOM_MENUS) { toast.info(`전용 메뉴는 최대 ${MAX_CUSTOM_MENUS}개까지 붙일 수 있어요.`); return; }
    if (draft.customMenus.some((m) => m.label === label)) { toast.info('같은 이름의 전용 메뉴가 이미 있어요.'); return; }
    const id = `menu-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    setDraft((d) => ({ ...d, customMenus: [...d.customMenus, { id, label }] }));
    setAddonName('');
  };

  const removeCustomMenu = (id: string) => {
    setDraft((d) => ({ ...d, customMenus: d.customMenus.filter((m) => m.id !== id) }));
  };

  const save = async () => {
    if (!canSave) return;
    const reason = await reasonDlg.ask({
      title: `"${company.name}" 메뉴 설정을 저장할까요?`,
      targetLabel: company.name,
      description: '기본 메뉴 ON/OFF와 전용 메뉴 애드온을 저장해요. 이 회사 사용자 화면에만 적용되고, 변경은 사유와 함께 감사 로그에 기록돼요.',
      confirmLabel: '저장',
      requireReason: true,
    });
    if (reason == null) return;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('lf_admin_update_company_feature_flags', {
        p_company_id: company.id,
        p_flags: toFlagsPayload(draft),
        p_reason: reason,
      });
      if (error) throw error;
      const next = normalizeFeatureFlags(data ?? draft);
      setDraft(next);
      onSaved(company.id, next);
      toast.success('메뉴 설정을 저장했어요. 이 회사 화면에 바로 적용돼요.');
    } catch (e: unknown) {
      toast.error('저장 실패: ' + adminRpcError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="lf-p12-card ops-flagpanel" id="menuPanel" data-testid="feature-flags-panel">
      <div className="lf-p12-card-h ops-flag-h">
        <span className="lf-p12-tile is-sm ops-tile-teal"><AdminIcon name="grid" size={15} /></span>
        <h3>회사별 전용 메뉴 · 기능 스위치</h3>
        <span className="lf-p12-tag is-ok ops-tag-teal"><AdminIcon name="lock" size={12} /> 이 회사에만 적용</span>
      </div>
      <div className="lf-p12-card-b ops-flag-b">
        <p className="ops-flag-hint">
          회사마다 쓰는 메뉴가 다릅니다. 기본 메뉴는 켜고 끄고, 그 회사만의 전용 메뉴는 애드온으로 붙입니다.
          모든 변경은 사유와 함께 감사 로그에 기록됩니다.
        </p>

        <div className="ops-fchips" role="group" aria-label="메뉴 설정할 회사 선택">
          {companies.map((c) => {
            const f = normalizeFeatureFlags(saved[c.id]);
            return (
              <button
                key={c.id}
                type="button"
                className="lf-p12-chip ops-fchip"
                aria-pressed={c.id === company.id}
                data-testid={`flag-company-${c.id}`}
                onClick={() => onSelect(c.id)}
              >
                {c.name} <span className="n">전용 {f.customMenus.length}</span>
              </button>
            );
          })}
        </div>

        {!company.hasRow && (
          <div className="lf-p12-banner is-warn" style={{ marginBottom: 12 }}>
            <span className="lf-p12-tile is-warn is-sm"><AdminIcon name="alert" size={15} /></span>
            <span className="lf-p12-banner-b">
              이 회사는 companies 정보가 없어 아직 저장할 수 없어요. 기본값(메뉴 10종 모두 ON · 애드온 OFF)으로 동작합니다.
            </span>
          </div>
        )}

        {/* 전용 메뉴 애드온 · 출퇴근 관리 (기본 OFF · companies.feature_flags.addons.attendance) */}
        <div className={`ops-attaddon${draft.addons.attendance ? ' is-on' : ''}`} data-testid="addon-attendance-card">
          <div className="ops-attaddon-head">
            <div style={{ minWidth: 0 }}>
              <div className="ops-attaddon-kicker">전용 메뉴 애드온 · 기본 OFF</div>
              <h4 className="ops-attaddon-title">
                <span className="ops-swic"><AdminIcon name="clock" size={17} /></span>
                출퇴근 관리
              </h4>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.addons.attendance}
              aria-label={`${company.name} 출퇴근 관리 애드온 ${draft.addons.attendance ? '끄기' : '켜기'}`}
              className="ops-sw ops-sw-lg"
              data-testid="flag-addon-attendance"
              onClick={() => setDraft((d) => ({ ...d, addons: { ...d.addons, attendance: !d.addons.attendance } }))}
            >
              <span />
            </button>
          </div>
          <p className="ops-attaddon-desc">
            팀원이 하루 두 번(출근·퇴근) 버튼을 누르면 시각과 GPS 위치가 기록되고, 관리자는 팀별 일별·월별 현황과 지도 핀으로 확인합니다.
          </p>
          <ul className="ops-attaddon-feats">
            <li><AdminIcon name="check" size={13} /><span>팀원: 큰 출근/퇴근 버튼 · 직출·직퇴 · 한 줄 메모 · 위치는 한 줄, 누르면 미니 지도 핀</span></li>
            <li><AdminIcon name="check" size={13} /><span>관리자: 일별·월별 현황 · 지각/미체크 자동 판정 · 팀·상태 필터 · 엑셀(CSV)</span></li>
            <li><AdminIcon name="check" size={13} /><span>연차·휴가 연동: 휴가인 날은 미체크 대신 ‘연차’ 배지로 표시</span></li>
          </ul>
          <div className="ops-attaddon-state">
            <span className={`ops-attaddon-pill${draft.addons.attendance ? ' is-on' : ''}`} data-testid="flag-addon-attendance-state">
              {draft.addons.attendance ? 'ON' : 'OFF'}
            </span>
            <span className="ops-attaddon-state-txt">
              {draft.addons.attendance
                ? `${company.name}에 적용 예정 — [저장]을 누르면 이 회사 관리자 사이드바·팀원 전체메뉴에 출퇴근 메뉴가 붙어요`
                : `${company.name}에는 꺼져 있음 (기본값 OFF) — 켠 회사만 사이드바·전체메뉴에 출퇴근 메뉴가 붙어요`}
            </span>
          </div>
          <div className="ops-attaddon-meta">
            저장 위치 <code>companies.feature_flags.addons.attendance</code> · 기본값 OFF · 모든 변경은 사유와 함께 감사 로그에 기록됩니다
          </div>
        </div>

        {/* 전용 메뉴 애드온 · 현장 경비·영수증 (기본 OFF · companies.feature_flags.addons.expense) */}
        <div className={`ops-attaddon${draft.addons.expense ? ' is-on' : ''}`} data-testid="addon-expense-card" style={{ marginTop: 10 }}>
          <div className="ops-attaddon-head">
            <div style={{ minWidth: 0 }}>
              <div className="ops-attaddon-kicker">전용 메뉴 애드온 · 기본 OFF</div>
              <h4 className="ops-attaddon-title">
                <span className="ops-swic"><AdminIcon name="receipt" size={17} /></span>
                현장 경비·영수증
              </h4>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.addons.expense}
              aria-label={`${company.name} 현장 경비·영수증 애드온 ${draft.addons.expense ? '끄기' : '켜기'}`}
              className="ops-sw ops-sw-lg"
              data-testid="flag-addon-expense"
              onClick={() => setDraft((d) => ({ ...d, addons: { ...d.addons, expense: !d.addons.expense } }))}
            >
              <span />
            </button>
          </div>
          <p className="ops-attaddon-desc">
            팀원이 영수증 사진 한 장과 함께 주차비·주유비·소모품·식대를 청구하면, 관리자가 영수증을 보고 승인·반려하고 월별 정산을 CSV로 받습니다.
          </p>
          <ul className="ops-attaddon-feats">
            <li><AdminIcon name="check" size={13} /><span>팀원: 영수증 사진 첨부(미리보기) · 항목 5종 · 결제수단 3종 · 현장 연결 · 대기 중 수정/취소</span></li>
            <li><AdminIcon name="check" size={13} /><span>관리자: 영수증 확대 모달 · 승인/반려(사유 필수) · 월·팀·항목·상태 필터 · 월별 정산 CSV</span></li>
            <li><AdminIcon name="check" size={13} /><span>영수증 사진은 비공개 저장소(expense-receipts) — 회사·본인(관리자는 회사 전체)만 보기</span></li>
          </ul>
          <div className="ops-attaddon-state">
            <span className={`ops-attaddon-pill${draft.addons.expense ? ' is-on' : ''}`} data-testid="flag-addon-expense-state">
              {draft.addons.expense ? 'ON' : 'OFF'}
            </span>
            <span className="ops-attaddon-state-txt">
              {draft.addons.expense
                ? `${company.name}에 적용 예정 — [저장]을 누르면 이 회사 관리자 사이드바·팀원 전체메뉴에 경비·영수증 메뉴가 붙어요`
                : `${company.name}에는 꺼져 있음 (기본값 OFF) — 켠 회사만 사이드바·전체메뉴에 경비·영수증 메뉴가 붙어요`}
            </span>
          </div>
          <div className="ops-attaddon-meta">
            저장 위치 <code>companies.feature_flags.addons.expense</code> · 기본값 OFF · 출퇴근 관리 스위치와 서로 덮어쓰지 않고 함께 보존됩니다
          </div>
        </div>

        {/* 전용 메뉴 애드온 · 안전교육 TBM 일지 + 서명 (기본 OFF · companies.feature_flags.addons.tbm) */}
        <div className={`ops-attaddon${draft.addons.tbm ? ' is-on' : ''}`} data-testid="addon-tbm-card" style={{ marginTop: 10 }}>
          <div className="ops-attaddon-head">
            <div style={{ minWidth: 0 }}>
              <div className="ops-attaddon-kicker">전용 메뉴 애드온 · 기본 OFF</div>
              <h4 className="ops-attaddon-title">
                <span className="ops-swic"><AdminIcon name="shield" size={17} /></span>
                안전교육 · TBM 일지 + 서명
              </h4>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.addons.tbm}
              aria-label={`${company.name} 안전교육 TBM 일지+서명 애드온 ${draft.addons.tbm ? '끄기' : '켜기'}`}
              className="ops-sw ops-sw-lg"
              data-testid="flag-addon-tbm"
              onClick={() => setDraft((d) => ({ ...d, addons: { ...d.addons, tbm: !d.addons.tbm } }))}
            >
              <span />
            </button>
          </div>
          <p className="ops-attaddon-desc">
            작업 전 5가지 안전 항목을 확인하고 현장 사진과 참석자 전원의 손글씨 서명을 받아 TBM 일지를 남기면, 관리자는 월별 작성 현황·서명 완료율·누락을 점검하고 PDF로 인쇄합니다.
          </p>
          <ul className="ops-attaddon-feats">
            <li><AdminIcon name="check" size={13} /><span>팀원: 날짜·팀·현장·작업 내용 · 안전 체크리스트 5항목 원탭 · 현장 사진 1~2장</span></li>
            <li><AdminIcon name="check" size={13} /><span>참석자 손글씨 서명 패드(마우스·터치) · 지우기 · 참석자 추가 · 미서명/미체크 제출 차단</span></li>
            <li><AdminIcon name="check" size={13} /><span>관리자: 이번 달 작성 건수·서명 완료율·미작성 팀·점검 경고 · 월/팀/상태 필터 · 상세 모달 · 점검용 PDF</span></li>
          </ul>
          <div className="ops-attaddon-state">
            <span className={`ops-attaddon-pill${draft.addons.tbm ? ' is-on' : ''}`} data-testid="flag-addon-tbm-state">
              {draft.addons.tbm ? 'ON' : 'OFF'}
            </span>
            <span className="ops-attaddon-state-txt">
              {draft.addons.tbm
                ? `${company.name}에 적용 예정 — [저장]을 누르면 이 회사 관리자 사이드바·팀원 전체메뉴에 TBM 일지 메뉴가 붙어요`
                : `${company.name}에는 꺼져 있음 (기본값 OFF) — 켠 회사만 사이드바·전체메뉴에 TBM 일지 메뉴가 붙어요`}
            </span>
          </div>
          <div className="ops-attaddon-meta">
            저장 위치 <code>companies.feature_flags.addons.tbm</code> · 기본값 OFF · 출퇴근·경비 스위치와 서로 덮어쓰지 않고 함께 보존됩니다
          </div>
        </div>

        {/* 전용 메뉴 애드온 · 근무표 · 숙직표 (기본 OFF · companies.feature_flags.addons.dutyRoster) */}
        <div className={`ops-attaddon${draft.addons.dutyRoster ? ' is-on' : ''}`} data-testid="addon-duty-card" style={{ marginTop: 10 }}>
          <div className="ops-attaddon-head">
            <div style={{ minWidth: 0 }}>
              <div className="ops-attaddon-kicker">전용 메뉴 애드온 · 기본 OFF</div>
              <h4 className="ops-attaddon-title">
                <span className="ops-swic"><AdminIcon name="calendar" size={17} /></span>
                근무표·숙직표 관리
              </h4>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.addons.dutyRoster}
              aria-label={`${company.name} 근무표·숙직표 관리 애드온 ${draft.addons.dutyRoster ? '끄기' : '켜기'}`}
              className="ops-sw ops-sw-lg"
              data-testid="flag-addon-duty"
              onClick={() => setDraft((d) => ({ ...d, addons: { ...d.addons, dutyRoster: !d.addons.dutyRoster } }))}
            >
              <span />
            </button>
          </div>
          <p className="ops-attaddon-desc">
            팀원은 오늘·내일 당직·숙직자에게 바로 전화하거나 고장을 접수하고, 내 근무 날짜를 눌러 맞교대·대타를 요청합니다. 관리자는 월간 근무표를 자동 순번으로 채우고 연차 충돌을 확인하며, 근무시간 외·주말/공휴일 고장을 당직·숙직자에게 자동 배정합니다.
          </p>
          <ul className="ops-attaddon-feats">
            <li><AdminIcon name="check" size={13} /><span>팀원: 오늘·내일 당직·숙직자 카드(전화·고장접수) · 내 근무 · 전체 근무표 · 교대 요청</span></li>
            <li><AdminIcon name="check" size={13} /><span>맞교대·대타 요청 → 상대 수락 → (즉시 자동 반영 또는 관리자 승인) → 양쪽 근무표·오늘 카드 즉시 갱신</span></li>
            <li><AdminIcon name="check" size={13} /><span>관리자: 월간 달력 ↔ 매트릭스 · 자동 순번 채우기(연차 회피) · 표 인쇄·PDF · 밴드 공지 문구 복사</span></li>
            <li><AdminIcon name="check" size={13} /><span>고장 자동 배정: 평일 근무시간 외·주말/공휴일 → 그날 당직·숙직자 (스위치 1개 · 기본 ON)</span></li>
          </ul>
          <div className="ops-attaddon-state">
            <span className={`ops-attaddon-pill${draft.addons.dutyRoster ? ' is-on' : ''}`} data-testid="flag-addon-duty-state">
              {draft.addons.dutyRoster ? 'ON' : 'OFF'}
            </span>
            <span className="ops-attaddon-state-txt">
              {draft.addons.dutyRoster
                ? `${company.name}에 적용 예정 — [저장]을 누르면 이 회사 관리자 사이드바·팀원 전체메뉴에 근무표·숙직표 메뉴가 붙어요`
                : `${company.name}에는 꺼져 있음 (기본값 OFF) — 켠 회사만 사이드바·전체메뉴에 근무표·숙직표 메뉴가 붙어요`}
            </span>
          </div>
          <div className="ops-attaddon-meta">
            저장 위치 <code>companies.feature_flags.addons.dutyRoster</code> · 기본값 OFF · 출퇴근·경비·TBM 스위치와 서로 덮어쓰지 않고 함께 보존됩니다
          </div>
        </div>

        <div className="ops-flag-cols">
          <div className="ops-flag-col">
            <div className="ops-flag-colh">
              <b>{company.name} · 기본 메뉴</b>
              <span>ON / OFF {enabledCount}/{BASE_MENUS.length}</span>
            </div>
            <div className="ops-swlist">
              {BASE_MENUS.map((m) => {
                const on = !draft.hiddenMenus.includes(m.key);
                return (
                  <div className="ops-swrow" key={m.key}>
                    <span className="ops-swic"><AdminIcon name={m.icon} size={16} /></span>
                    <div className="ops-swtxt"><b>{m.label}</b><span>{m.desc}</span></div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`${company.name} ${m.label} 메뉴 ${on ? '끄기' : '켜기'}`}
                      className="ops-sw"
                      data-testid={`flag-toggle-${m.key}`}
                      onClick={() => toggleMenu(m.key)}
                    >
                      <span />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ops-flag-col">
            <div className="ops-flag-colh">
              <b>전용 커스텀 메뉴 애드온</b>
              <span>이 회사만 보임</span>
            </div>
            <div className="ops-swrow is-master">
              <span className="ops-swic"><AdminIcon name="plug" size={16} /></span>
              <div className="ops-swtxt"><b>전용 메뉴 애드온 사용</b><span>켜면 이 회사 관리자 화면에만 전용 메뉴가 붙습니다</span></div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.customAddonEnabled}
                aria-label={`${company.name} 전용 메뉴 애드온 사용 ${draft.customAddonEnabled ? '끄기' : '켜기'}`}
                className="ops-sw"
                data-testid="flag-addon-master"
                onClick={() => setDraft((d) => ({ ...d, customAddonEnabled: !d.customAddonEnabled }))}
              >
                <span />
              </button>
            </div>

            <div className={`ops-addonlist${draft.customAddonEnabled ? '' : ' is-off'}`}>
              {draft.customMenus.length === 0 ? (
                <div className="ops-addonempty">
                  {draft.customAddonEnabled
                    ? '아직 전용 메뉴가 없어요. 아래에서 추가해 보세요.'
                    : '전용 메뉴 애드온이 꺼져 있어요. 위 스위치를 켜면 붙일 수 있어요.'}
                </div>
              ) : draft.customMenus.map((m) => (
                <div className="ops-addonitem" key={m.id}>
                  <AdminIcon name="plug" size={15} />
                  <b>{m.label}</b>
                  <span className="lf-p12-tag is-ok ops-tag-teal">전용</span>
                  <button
                    type="button"
                    className="ops-addondel"
                    aria-label={`${m.label} 삭제`}
                    data-testid="flag-addon-del"
                    onClick={() => removeCustomMenu(m.id)}
                  >
                    <AdminIcon name="x" size={14} />
                  </button>
                </div>
              ))}
            </div>

            <div className="ops-addonform">
              <input
                id="addonName"
                className="lf-p12-inp"
                type="text"
                value={addonName}
                maxLength={MAX_CUSTOM_LABEL}
                onChange={(e) => setAddonName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomMenu(); } }}
                placeholder="예) 주차장 순찰 체크표"
                aria-label="추가할 전용 메뉴 이름"
                data-testid="flag-addon-input"
                disabled={!draft.customAddonEnabled}
              />
              <button
                type="button"
                className="lf-p12-b is-sec is-sm"
                data-testid="flag-addon-add"
                disabled={!draft.customAddonEnabled}
                onClick={addCustomMenu}
              >
                <AdminIcon name="plus" size={15} />
                <span>전용 메뉴 추가</span>
              </button>
            </div>
            <p className="ops-flag-hint">
              추가한 전용 메뉴는 이 회사 관리자 화면에만 보이고, 다른 회사에는 나타나지 않습니다.
            </p>
          </div>
        </div>

        <div className="ops-flag-foot">
          <span className="ops-flag-state" data-testid="flag-state">
            {dirty
              ? '저장되지 않은 변경이 있어요. [저장]을 눌러야 이 회사 화면에 적용돼요.'
              : '저장된 설정과 같아요. 숨김 메뉴가 없으면 기존과 똑같이 모든 메뉴가 보입니다.'}
          </span>
          <div className="ops-flag-acts">
            <button
              type="button"
              className="lf-p12-b is-sec is-sm"
              data-testid="flag-reset"
              disabled={!dirty || saving}
              onClick={() => setDraft(savedFlags)}
            >
              되돌리기
            </button>
            <button
              type="button"
              className="lf-p12-b is-pri is-sm"
              data-testid="flag-save"
              disabled={!canSave}
              onClick={save}
            >
              <AdminIcon name="check" size={15} />
              <span>{saving ? '저장 중...' : '저장'}</span>
            </button>
          </div>
        </div>
      </div>
      {reasonDlg.node}
    </div>
  );
}
