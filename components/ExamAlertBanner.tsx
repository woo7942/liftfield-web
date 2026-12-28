"use client";

/**
 * components/ExamAlertBanner.tsx — /work · /dashboard 상단 검사일정 요약 배너 (B안)
 *
 *  · D-3 ~ 오늘 검사 일정이 있을 때만 표시(없으면 아무것도 그리지 않음).
 *  · 팀원: 내 팀 검사만 / 관리자: 팀별 요약(팀 미지정 포함).
 *  · 가로 칩(일정명 · 현장/호기 · D-chip) → 누르면 그 달의 /inspection/schedule?y=&m= 로 이동.
 *  · 설정에서 검사 알림 OFF / 개인 계정이면 숨김 (examAlertsStore 가 판단).
 */

import { useRouter } from "next/navigation";
import {
  chipLabel,
  chipTone,
  teamSummaryOf,
  type ExamOccurrence,
} from "@/lib/examAlerts";
import { isExamAcked, useExamAlertsState } from "@/components/examAlertsStore";

const MAX_CHIPS = 5;

function chipSub(item: ExamOccurrence): string {
  const bits: string[] = [];
  if (item.hogi) bits.push(item.hogi);
  if (item.time_label) bits.push(item.time_label);
  return bits.join(" · ");
}

export default function ExamAlertBanner({ variant = "work" }: { variant?: "work" | "dashboard" }) {
  const router = useRouter();
  const snap = useExamAlertsState();

  if (!snap.ready || snap.personal || !snap.enabled) return null;
  const items = snap.items;
  if (items.length === 0) return null;

  const shown = items.slice(0, MAX_CHIPS);
  const rest = items.length - shown.length;
  const goto = items[0].schedule_url;
  const teamSummary = snap.isAdmin ? teamSummaryOf(items) : [];

  return (
    <section
      className={`lf-eb${variant === "dashboard" ? " is-dash" : ""}`}
      data-testid="exam-alert-banner"
      data-admin={snap.isAdmin ? "1" : "0"}
      aria-label="검사 일정 요약"
    >
      <div className="lf-eb-head">
        <span className="lf-eb-ic" aria-hidden="true">🔔</span>
        <span className="lf-eb-title">검사 일정 · D-3 ~ 오늘</span>
        <span className="lf-eb-cnt" data-testid="exam-banner-count">{items.length}건</span>
        {snap.isAdmin && teamSummary.length > 0 && (
          <span className="lf-eb-teams" data-testid="exam-banner-teams">
            {teamSummary.map((t) => `${t.label} ${t.count}`).join(" · ")}
          </span>
        )}
        <button type="button" className="lf-eb-more" onClick={() => router.push(goto)}>
          일정 보기 →
        </button>
      </div>
      <div className="lf-eb-chips">
        {shown.map((it) => (
          <button
            key={`${it.event_id}|${it.occurrence_date}`}
            type="button"
            className="lf-eb-chip"
            data-testid="exam-banner-chip"
            data-d={it.d}
            data-team={it.team}
            onClick={() => router.push(it.schedule_url)}
          >
            <span className={`lf-exam-dd ${chipTone(it.d)}`}>{chipLabel(it.d)}</span>
            <span className="lf-eb-nm">{it.title}</span>
            {snap.isAdmin && <span className="lf-eb-team">{it.team_label}</span>}
            {chipSub(it) && <span className="lf-eb-sub">{chipSub(it)}</span>}
            {isExamAcked(snap, it) && <span className="lf-eb-ack">확인됨</span>}
          </button>
        ))}
        {rest > 0 && (
          <button type="button" className="lf-eb-chip lf-eb-rest" data-testid="exam-banner-rest" onClick={() => router.push(goto)}>
            +{rest}건 더
          </button>
        )}
      </div>
    </section>
  );
}
