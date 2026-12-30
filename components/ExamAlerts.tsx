"use client";

/**
 * components/ExamAlerts.tsx — 검사일정 알림(B안) 플로팅 벨 + 알림 시트
 *
 *  · TabBar 에서 회사 계정(팀원·관리자)에만 마운트한다 (개인 계정 제외).
 *  · 위치:
 *      - 팀원: 우측 하단 하단 알약바·'위로 올리면 전체메뉴' 힌트 위 (right 12 · bottom 136)
 *      - 관리자: 미처리 업무 위젯(.aw) 꼭대기를 CSS 변수 --lf-aw-top 으로 받아
 *                알림음 토글(.lf-alert-sound) 위로 한 칸 더 올려 배치 (겹침 0)
 *  · 탭하면 시트: [D-3](앰버) / [D-1]·[오늘](빨강) 칩, 일정명·현장·호기·시간·(관리자) 팀 칩,
 *    [확인](inspection_alert_logs.read_at) · [일정 보기 →] · 하단 기기 알림 상태 + [켜기].
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useBackClose } from "@/lib/useBackClose";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import {
  chipLabel,
  chipTone,
  dayLabel,
  dowKo,
  fmtMonthDay,
  type ExamOccurrence,
} from "@/lib/examAlerts";
import {
  ensurePushSubscription,
  getPushStatus,
  isIOSDevice,
  requestPushPermission,
  type PushStatus,
} from "@/lib/pushClient";
import {
  isExamAcked,
  refreshExamAlerts,
  setExamAck,
  useExamAlertsState,
} from "@/components/examAlertsStore";

function fmtAckTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const g = (t: string) => parts.find((p) => p.type === t)?.value || "";
    return `${g("month")}.${g("day")} ${g("hour")}:${g("minute")}`;
  } catch {
    return "";
  }
}

function itemMetaBits(item: ExamOccurrence): string[] {
  const bits: string[] = [];
  const title = item.title.replace(/\s+/g, " ");
  if (item.site_name && !title.includes(item.site_name)) bits.push(item.site_name);
  if (item.hogi) bits.push(item.hogi);
  bits.push(item.time_label || "종일");
  return bits;
}

export default function ExamAlerts() {
  const router = useRouter();
  const snap = useExamAlertsState();
  const [open, setOpen] = useState(false);
  const [pushStatus, setPushStatus] = useState<PushStatus | "checking">("checking");
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState("");
  const [ackErr, setAckErr] = useState("");
  const [iosInfo, setIosInfo] = useState({ ios: false, standalone: false });
  const silentRef = useRef<string>("");

  const close = useCallback(() => setOpen(false), []);
  const back = useBackClose(open, close);
  useBodyScrollLock(open);

  // Esc 로 닫기
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // 로그인한 회사 계정이 앱을 열면 조용히 푸시 구독을 보증한다
  //  · 권한 granted → getSubscription() ?? subscribe() + push_subscriptions upsert
  //  · 권한 default → 아무것도 묻지 않음 (사용자 제스처인 [켜기]에서만 요청)
  useEffect(() => {
    if (!snap.ready || snap.personal || !snap.uid || !snap.companyId) return;
    if (silentRef.current === snap.uid) return;
    silentRef.current = snap.uid;
    ensurePushSubscription({ userId: snap.uid, companyId: snap.companyId, team: snap.team })
      .then((res) => {
        if (res.ok && open) setPushStatus("subscribed");
        // P2-7: 구독 보증 실패를 조용히 삼키지 않는다(원인 추적용 로그 — default/denied/unsupported 는 정상 흐름)
        else if (!res.ok && res.reason === "error") console.warn("[push] 검사 알림 구독 보증 실패:", res.message || res.reason);
      })
      .catch((err) => console.warn("[push] 검사 알림 구독 보증 예외:", err));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.ready, snap.personal, snap.uid, snap.companyId]);

  // 시트를 열 때 최신 상태 + 기기 알림 상태 확인
  useEffect(() => {
    if (!open) return;
    setAckErr("");
    setIosInfo(isIOSDevice());
    setPushStatus("checking");
    setPushMsg("");
    getPushStatus().then((s) => setPushStatus(s)).catch(() => setPushStatus("error"));
    refreshExamAlerts();
  }, [open]);

  const unacked = useMemo(
    () => snap.items.filter((it) => !isExamAcked(snap, it)),
    [snap]
  );
  const acked = useMemo(
    () => snap.items.filter((it) => isExamAcked(snap, it)),
    [snap]
  );
  const unread = unacked.length;

  // 오늘→미래 날짜 순으로 날짜별 묶음
  const groups = useMemo(() => {
    const map = new Map<string, ExamOccurrence[]>();
    for (const it of unacked) {
      const arr = map.get(it.occurrence_date) || [];
      arr.push(it);
      map.set(it.occurrence_date, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [unacked]);

  const go = (path: string) => {
    if (open) {
      back.leave();
      setOpen(false);
    }
    router.push(path);
  };

  const handleAck = async (item: ExamOccurrence, next: boolean) => {
    setAckErr("");
    const res = await setExamAck(item, next);
    if (!res.ok) setAckErr("확인 저장에 실패했어요: " + (res.error || "잠시 후 다시 시도해 주세요"));
  };

  const onEnablePush = async () => {
    if (!snap.uid || !snap.companyId || pushBusy) return;
    setPushBusy(true);
    setPushMsg("");
    try {
      const res = await requestPushPermission({
        userId: snap.uid,
        companyId: snap.companyId,
        team: snap.team,
      });
      if (res.ok) {
        setPushStatus("subscribed");
      } else if (res.reason === "denied") {
        setPushStatus("denied");
      } else if (res.reason === "default") {
        setPushStatus("default");
        setPushMsg("알림 권한이 허용되지 않았어요.");
      } else if (res.reason === "unsupported") {
        setPushStatus("unsupported");
      } else {
        setPushStatus("error");
        setPushMsg("기기 알림 등록에 실패했어요. 잠시 후 다시 시도해 주세요.");
      }
    } finally {
      setPushBusy(false);
    }
  };

  // 첫 판별 전 · 개인 계정 · 설정 OFF → 아무것도 그리지 않는다
  if (!snap.ready || snap.personal || !snap.enabled) return null;

  const pushText = (() => {
    if (pushStatus === "checking") return "기기 알림 상태 확인 중...";
    if (pushStatus === "subscribed") return "✓ 이 기기 알림 켜짐 · 매일 아침 8시경 검사 일정을 알려드려요.";
    if (pushStatus === "unsubscribed") return "기기 알림 준비됨 — [켜기]를 누르면 이 기기에서 받아요.";
    if (pushStatus === "default") return "이 기기 알림 꺼짐 · 매일 아침 8시경 잠금화면으로 받을 수 있어요.";
    if (pushStatus === "denied") {
      return iosInfo.ios && !iosInfo.standalone
        ? "이 기기 알림이 꺼져 있어요. iPhone은 홈 화면에 추가한 뒤 그 아이콘에서 알림을 허용해 주세요."
        : "이 기기 알림이 차단되어 있어요. 브라우저 설정에서 알림을 허용해 주세요.";
    }
    if (pushStatus === "unsupported") return "이 브라우저는 기기 알림(웹 푸시)을 지원하지 않아요. 앱 안 알림만 표시돼요.";
    return pushMsg || "기기 알림 상태를 확인하지 못했어요.";
  })();

  const showEnableBtn =
    pushStatus === "default" || pushStatus === "unsubscribed" || pushStatus === "error";

  return (
    <>
      {/* 플로팅 알림 벨 */}
      <button
        type="button"
        className={`lf-bell${snap.isAdmin ? " is-admin" : ""}${open ? " is-open" : ""}`}
        data-testid="exam-bell"
        data-admin={snap.isAdmin ? "1" : "0"}
        data-unread={unread}
        aria-label={unread > 0 ? `검사 알림 ${unread}건` : "검사 알림"}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="검사일정 알림"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="lf-bell-ic" aria-hidden="true">🔔</span>
        {unread > 0 && (
          <span className="lf-bell-badge" data-testid="exam-bell-badge">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {/* 알림 시트 */}
      {open && (
        <>
          <div
            className="lf-exam-dim"
            data-testid="exam-sheet-dim"
            aria-hidden="true"
            onClick={() => setOpen(false)}
          />
          <div
            className="lf-exam-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="검사 알림"
            data-testid="exam-sheet"
          >
            <div className="lf-exam-handle" aria-hidden="true" />
            <div className="lf-exam-head">
              <div className="lf-exam-title">🔔 검사 알림</div>
              <div className="lf-exam-count" data-testid="exam-sheet-count">
                확인 {acked.length} / 전체 {snap.items.length}
              </div>
              <button
                type="button"
                className="lf-exam-x"
                aria-label="검사 알림 닫기"
                data-testid="exam-sheet-close"
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>

            {ackErr && <div className="lf-exam-err" role="alert">{ackErr}</div>}
            {snap.error && !ackErr && <div className="lf-exam-err" role="status">{snap.error}</div>}

            <div className="lf-exam-body">
              {snap.items.length === 0 && (
                <div className="lf-exam-empty">D-3 ~ 오늘 예정된 검사 일정이 없어요.</div>
              )}

              {groups.map(([date, list]) => (
                <div key={date}>
                  <div className="lf-exam-sec">
                    {`${dayLabel(list[0].d)} · ${fmtMonthDay(date)} (${dowKo(date)})`}
                  </div>
                  {list.map((it) => (
                    <ExamAlertCard
                      key={`${it.event_id}|${it.occurrence_date}|${it.milestone}`}
                      item={it}
                      isAdmin={snap.isAdmin}
                      acked={false}
                      ackAt=""
                      onAck={() => handleAck(it, true)}
                      onUndo={() => handleAck(it, false)}
                      onGo={() => go(it.schedule_url)}
                    />
                  ))}
                </div>
              ))}

              {acked.length > 0 && (
                <div data-testid="exam-acked-section">
                  <div className="lf-exam-sec">확인함</div>
                  {acked.map((it) => (
                    <ExamAlertCard
                      key={`${it.event_id}|${it.occurrence_date}|${it.milestone}`}
                      item={it}
                      isAdmin={snap.isAdmin}
                      acked={true}
                      ackAt={snap.acks[`${it.event_id}|${it.occurrence_date}|${it.milestone}`] || ""}
                      onAck={() => handleAck(it, true)}
                      onUndo={() => handleAck(it, false)}
                      onGo={() => go(it.schedule_url)}
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="lf-exam-foot" data-testid="exam-push-foot">
              <div className="lf-exam-pushrow">
                <div className="lf-exam-push-txt" data-testid="exam-push-status" data-status={pushStatus}>
                  {pushText}
                </div>
                {showEnableBtn && (
                  <button
                    type="button"
                    className="lf-exam-push-btn"
                    data-testid="exam-push-on-btn"
                    onClick={onEnablePush}
                    disabled={pushBusy}
                  >
                    {pushBusy ? "켜는 중..." : "켜기"}
                  </button>
                )}
              </div>
              <div className="lf-exam-note">
                {snap.isAdmin
                  ? "관리자에게는 팀별로 묶인 전체 요약이 표시돼요. "
                  : "팀원에게는 내 팀 검사 일정만 표시돼요. "}
                일정이 취소·변경되면 시트에서 즉시 사라지고 새 날짜로 다시 계산돼요.
              </div>
              <button type="button" className="lf-exam-link" onClick={() => go("/settings")}>
                검사일정 알림 설정 변경 ›
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function ExamAlertCard({
  item,
  isAdmin,
  acked,
  ackAt,
  onAck,
  onUndo,
  onGo,
}: {
  item: ExamOccurrence;
  isAdmin: boolean;
  acked: boolean;
  ackAt: string;
  onAck: () => void;
  onUndo: () => void;
  onGo: () => void;
}) {
  const meta = itemMetaBits(item);
  const key = `${item.event_id}|${item.occurrence_date}|${item.milestone}`;
  return (
    <div
      className={`lf-exam-item ${acked ? "read" : "unread"}`}
      data-testid="exam-item"
      data-key={key}
      data-event-id={item.event_id}
      data-date={item.occurrence_date}
      data-d={item.d}
      data-milestone={item.milestone}
      data-team={item.team}
      data-acked={acked ? "1" : "0"}
    >
      <div className="lf-exam-itemtop">
        <span className={`lf-exam-dd ${chipTone(item.d)}`}>{chipLabel(item.d)}</span>
        <span className="lf-exam-item-title">{item.title}</span>
      </div>
      <div className="lf-exam-meta">
        {meta.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
        {isAdmin && <span className="lf-exam-team">{item.team_label}</span>}
      </div>
      <div className="lf-exam-btns">
        {!acked ? (
          <button type="button" className="lf-exam-btn ok" data-testid="exam-ack-btn" onClick={onAck}>
            ✓ 확인
          </button>
        ) : (
          <button type="button" className="lf-exam-btn" data-testid="exam-undo-btn" onClick={onUndo}>
            확인 취소
          </button>
        )}
        <button type="button" className="lf-exam-btn" data-testid="exam-goto-btn" onClick={onGo}>
          일정 보기 →
        </button>
      </div>
      {acked && ackAt && (
        <div className="lf-exam-ackedat">확인 {fmtAckTime(ackAt)}</div>
      )}
    </div>
  );
}
