import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Modal, field, fieldLabel } from './ui';
import { KIND, KIND_ORDER } from './MonthGrid';
import { NV, addDays, daysBetween, fmtDate, splitEvenly, todayStr, WEEK_KO, dowOf } from './util';

// ─────────────────────────────────────────────
// 일정 등록 / 수정 — 아파트 점검용 '동별 배정'
//
//  ① 기간을 정한다 (11/2 ~ 11/5)
//  ② 현장을 고른다
//  ③ 동 목록이 나오면  [101동] [102동] [103동] 을 누른다  ← 끝
//     → 고른 동의 호기가 기간 안에 자동으로 나눠 배정된다
//     (예: 4대/3일 → 2·1·1 · 9대/4일 → 3·2·2·2 — 몫 + 나머지 균등 배분)
//
//  · 유형 4종: 점검 · 검사 · 공사 · 기타
//  · 시간(선택): 종일 토글을 끄면 시작/종료 시간을 넣는다 (start_time / end_time)
//  · 자동 배분이 마음에 안 들면 '날짜 직접 지정'을 눌러 손으로 바꾼다
//  · 수정할 때 빈 날짜 행도 그대로 보존한다 (기간이 줄어들지 않게)
// ─────────────────────────────────────────────

type Plan = { date: string; elevator_ids: string[]; labels: string[] };

// 기간 빠른 선택 (타입 추론에 기대지 않도록 객체 배열로 고정)
const repeatOptions: { key: string; label: string }[] = [
  { key: 'none', label: '없음' },
  { key: 'weekly', label: '매주' },
  { key: 'monthly', label: '매월' },
];

const spanOptions: { label: string; days: number }[] = [
  { label: '당일', days: 0 },
  { label: '2일', days: 1 },
  { label: '3일', days: 2 },
  { label: '일주일', days: 6 },
];

const chipBtn: React.CSSProperties = {
  minHeight: 44, padding: '0 12px', borderRadius: 10, cursor: 'pointer',
  fontSize: 12.5, fontWeight: 700,
};

export default function EventSheet({
  init, sites, elevators, teams, myTeam, onClose, onSave, onDelete,
}: {
  init: any | null;
  sites: any[];
  elevators: any[];
  teams: string[];
  myTeam: string;
  onClose: () => void;
  onSave: (form: any) => Promise<void> | void;
  onDelete: (form: any) => Promise<void> | void;
}) {
  const isEdit = !!init?.id;

  const [form, setForm] = useState<any>({
    kind: init?.kind || 'inspection',
    title: init?.title || '',
    start_date: init?.start_date || todayStr(),
    end_date: init?.end_date || init?.start_date || todayStr(),
    all_day: init?.all_day === false ? false : true,
    start_time: init?.start_time ? String(init.start_time).slice(0, 5) : '',
    end_time: init?.end_time ? String(init.end_time).slice(0, 5) : '',
    site_id: init?.site_id || '',
    site_name: init?.site_name || '',
    team: init?.team || myTeam || '',
    assignee: init?.assignee || '',
    memo: init?.memo || '',
    repeat_rule: init?.repeat_rule || 'none',
    repeat_until: init?.repeat_until || '',
    id: init?.id,
    // 날짜별로 묶인 일정은 이 키로 전체를 삭제/수정한다
    group_key: init?.group_key || (init?._grouped ? init?.id : undefined),
  });
  const [saving, setSaving] = useState(false);
  const [siteQ, setSiteQ] = useState('');
  const [siteOpen, setSiteOpen] = useState(false);

  // 동별 선택 상태 + 날짜별 배정
  const [pickedDongs, setPickedDongs] = useState<string[]>([]);
  const [plans, setPlans] = useState<Record<string, string[]>>({});
  const [manual, setManual] = useState(false);      // 날짜 직접 지정 모드
  const [openDay, setOpenDay] = useState<string | null>(null);

  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));

  // ── 현장 호기: 그 현장만 DB에서 끝까지 ──
  const [fetchedElevs, setFetchedElevs] = useState<any[] | null>(null);
  const [elevLoading, setElevLoading] = useState(false);

  useEffect(() => {
    if (!form.site_id) { setFetchedElevs(null); return; }
    let alive = true;
    setElevLoading(true);
    (async () => {
      const all: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('elevators')
          .select('id, hogi_no, elevator_no, dong, site_id')
          .eq('site_id', form.site_id)
          .order('hogi_no')
          .range(from, from + 999);
        if (error) break;
        all.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      if (!alive) return;
      setFetchedElevs(all.length > 0 ? all : (elevators || []).filter((e: any) => e.site_id === form.site_id));
      setElevLoading(false);
    })();
    return () => { alive = false; };
  }, [form.site_id]);

  const siteElevs = useMemo(() => {
    const base = fetchedElevs ?? (elevators || []).filter((e: any) => e.site_id === form.site_id);
    return [...base].sort((a: any, b: any) =>
      String(a.dong || '').localeCompare(String(b.dong || ''), 'ko', { numeric: true }) ||
      String(a.hogi_no || '').localeCompare(String(b.hogi_no || ''), 'ko', { numeric: true })
    );
  }, [fetchedElevs, elevators, form.site_id]);

  // 동 목록
  const dongs = useMemo(() => {
    const map: Record<string, any[]> = {};
    siteElevs.forEach((e: any) => {
      const k = e.dong || '동 미지정';
      (map[k] = map[k] || []).push(e);
    });
    return Object.entries(map);
  }, [siteElevs]);

  const elevLabel = (e: any) => `${e.hogi_no || '호기'}`;
  const elevById = useMemo(() => {
    const m: Record<string, any> = {};
    siteElevs.forEach((e: any) => { m[e.id] = e; });
    return m;
  }, [siteElevs]);

  const dateList = useMemo(() => {
    const n = daysBetween(form.start_date, form.end_date || form.start_date);
    if (n < 0) return [form.start_date];
    return Array.from({ length: Math.min(n + 1, 62) }, (_, i) => addDays(form.start_date, i));
  }, [form.start_date, form.end_date]);

  // ── 동을 고르면 기간에 자동 분배 (몫 + 나머지 균등 배분) ──
  const autoDistribute = (dongsSel: string[], dates: string[]) => {
    const ids: string[] = [];
    siteElevs.forEach((e: any) => {
      const d = e.dong || '동 미지정';
      if (dongsSel.includes(d)) ids.push(e.id);
    });
    if (ids.length === 0 || dates.length === 0) return {};
    const buckets = splitEvenly(ids, dates.length);
    const next: Record<string, string[]> = {};
    dates.forEach((dt, i) => { next[dt] = buckets[i] || []; });
    return next;
  };

  const toggleDong = (dong: string) => {
    const next = pickedDongs.includes(dong) ? pickedDongs.filter((d) => d !== dong) : [...pickedDongs, dong];
    setPickedDongs(next);
    if (!manual) setPlans(autoDistribute(next, dateList));
    else {
      // 수동 모드에서도 새로 고른 동은 남은 날짜에 채워 준다
      const ids = siteElevs.filter((e: any) => (e.dong || '동 미지정') === dong).map((e: any) => e.id);
      setPlans((prev) => {
        const out: Record<string, string[]> = { ...prev };
        if (pickedDongs.includes(dong)) {
          // 해제: 그 동 호기 제거
          Object.keys(out).forEach((d) => { out[d] = (out[d] || []).filter((x) => !ids.includes(x)); });
        } else {
          const empty = dateList.find((d) => !(out[d] || []).length) || dateList[0];
          out[empty] = [...new Set([...(out[empty] || []), ...ids])];
        }
        return out;
      });
    }
  };

  // 기간이 바뀌면 다시 분배
  useEffect(() => {
    if (!manual && pickedDongs.length > 0) setPlans(autoDistribute(pickedDongs, dateList));
    if (manual) setPlans((prev) => {
      const out: Record<string, string[]> = {};
      dateList.forEach((d) => { out[d] = prev[d] || []; });
      return out;
    });
  }, [dateList.join('|'), manual]);

  // 수정: 기존 배정 불러오기 (빈 날짜 행도 그대로 유지)
  useEffect(() => {
    if (!isEdit || !init?.plans) return;
    const p: Record<string, string[]> = {};
    const dSet = new Set<string>();
    init.plans.forEach((pl: any) => {
      p[pl.date] = pl.elevator_ids || [];
      (pl.elevator_ids || []).forEach((id: string) => {
        const e = elevById[id];
        if (e?.dong) dSet.add(e.dong);
      });
    });
    setPlans(p);
    setPickedDongs([...dSet]);
  }, [isEdit]);

  const toggleElevOnDay = (date: string, id: string) =>
    setPlans((prev) => {
      const cur = prev[date] || [];
      return { ...prev, [date]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
    });

  const filteredSites = useMemo(() => {
    const q = siteQ.trim().toLowerCase().replace(/\s+/g, '');
    // 회사 전체 현장(팀 제한 없음) — 팀명으로도 검색되고, 고르면 담당 팀을 그 현장의 팀으로 맞춘다
    const list = q
      ? sites.filter((s: any) => [s.siteName, s.name, s.address, s.teamName].some((v) => String(v || '').toLowerCase().replace(/\s+/g, '').includes(q)))
      : sites;
    return list;
  }, [sites, siteQ]);

  const pickedSite = sites.find((s: any) => s.id === form.site_id);
  const totalElevs = Object.values(plans).reduce((a, v) => a + v.length, 0);
  const assignedDays = Object.values(plans).filter((v) => v.length > 0).length;

  // 시간 검증: 종일이 아니고 시작·종료를 둘 다 넣었을 때 종료가 더 빨라면 막는다
  const timeErr = !form.all_day && form.start_time && form.end_time && form.end_time < form.start_time
    ? '종료 시간이 시작 시간보다 빨라요' : '';
  const canSubmit = !!form.title.trim() && !timeErr;

  const submit = async () => {
    if (!canSubmit) { return; }
    setSaving(true);
    try {
      // 날짜별 배정이 하나라도 있거나, 날짜별로 저장된 일정을 수정하는 경우에는
      // 기간의 모든 날짜를 day_plans 로 보낸다 — 호기가 없는 날(빈 날짜 행)도 보존.
      const keepAllDates = pickedDongs.length > 0 || (isEdit && Array.isArray(init?.plans));
      await onSave({
        ...form,
        day_plans: keepAllDates
          ? dateList.map((d) => ({
            date: d,
            elevator_ids: plans[d] || [],
            labels: (plans[d] || []).map((id) => {
              const e = elevById[id];
              return e ? `${e.dong ? e.dong + ' ' : ''}${e.hogi_no || '호기'}` : id;
            }),
          }))
          : [],
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} title={isEdit ? '일정 수정' : '일정 등록'} width={480}>
      <div style={{ padding: 18, display: 'grid', gap: 15 }}>

        {/* 구분 — 유형 4종 (점검 · 검사 · 공사 · 기타) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 6 }}>
          {KIND_ORDER.filter((k) => KIND[k]).map((k) => {
            const s = KIND[k];
            const on = form.kind === k;
            return (
              <button key={k} type="button" onClick={() => set({ kind: k })} style={{
                minHeight: 44, borderRadius: 10, cursor: 'pointer',
                border: `1px solid ${on ? s.color : NV.border}`,
                background: on ? s.soft : NV.surface, color: on ? s.color : NV.muted,
                fontSize: 13.5, fontWeight: 800,
              }}>{s.label}</button>
            );
          })}
        </div>

        {/* 이름 */}
        <div>
          <label style={fieldLabel}>일정 이름</label>
          <input
            autoFocus
            value={form.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder="예: 에코빌 정기점검"
            style={field}
          />
        </div>

        {/* 기간 + 시간(선택) */}
        <div>
          <label style={fieldLabel}>점검 기간</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="date" value={form.start_date} onChange={(e) => {
              const v = e.target.value;
              set({ start_date: v, end_date: form.end_date && form.end_date < v ? v : form.end_date });
            }} style={{ ...field, flex: 1, minWidth: 0 }} />
            <span style={{ color: NV.faint, fontSize: 13 }}>~</span>
            <input type="date" value={form.end_date || form.start_date} min={form.start_date}
              onChange={(e) => set({ end_date: e.target.value })} style={{ ...field, flex: 1, minWidth: 0 }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            {spanOptions.map(({ label, days: d }) => (
              <button key={label} type="button" onClick={() => set({ end_date: addDays(form.start_date, d) })} style={{
                ...chipBtn, border: `1px solid ${NV.border}`, background: NV.surface, color: NV.inkSoft, fontSize: 12,
              }}>{label}</button>
            ))}
            <span style={{ marginLeft: 'auto', fontSize: 12, color: NV.faint }}>
              {fmtDate(form.start_date)} · {dateList.length}일
            </span>
          </div>

          {/* 시간(선택) — 종일 토글 + 시작/종료 시간 */}
          <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 12, border: `1px solid ${NV.border}`, background: NV.surface2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: NV.inkSoft }}>시간</span>
              <button
                type="button"
                aria-pressed={!!form.all_day}
                onClick={() => set({ all_day: !form.all_day })}
                style={{
                  ...chipBtn, marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6,
                  border: `1px solid ${form.all_day ? NV.line : NV.accent}`,
                  background: form.all_day ? NV.soft : NV.surface, color: form.all_day ? NV.deep : NV.accent, fontSize: 12.5,
                }}
              >
                <span aria-hidden style={{
                  width: 16, height: 16, borderRadius: 5, flexShrink: 0,
                  border: `1.5px solid ${form.all_day ? NV.accent : NV.line}`,
                  background: form.all_day ? NV.accentFill : NV.surface, color: form.all_day ? NV.onAccent : NV.inkSoft,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, lineHeight: 1,
                }}>{form.all_day ? '✓' : ''}</span>
                종일
              </button>
            </div>
            {!form.all_day && (
              <div style={{ marginTop: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <label style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: NV.muted, marginBottom: 3 }}>시작 시간</span>
                    <input type="time" aria-label="시작 시간" value={form.start_time}
                      onChange={(e) => set({ start_time: e.target.value })} style={{ ...field, minWidth: 0 }} />
                  </label>
                  <span style={{ color: NV.faint, fontSize: 13, marginTop: 16 }}>~</span>
                  <label style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: NV.muted, marginBottom: 3 }}>종료 시간</span>
                    <input type="time" aria-label="종료 시간" value={form.end_time}
                      onChange={(e) => set({ end_time: e.target.value })} style={{ ...field, minWidth: 0 }} />
                  </label>
                </div>
                {timeErr && <p style={{ margin: '6px 0 0', fontSize: 11.5, fontWeight: 700, color: NV.danger }}>{timeErr}</p>}
              </div>
            )}
          </div>
        </div>

        {/* 현장 */}
        <div>
          <label style={fieldLabel}>현장</label>
          <button type="button" onClick={() => { setSiteOpen((v) => !v); setSiteQ(''); }} style={{
            ...field, textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
            color: pickedSite ? NV.ink : NV.faint,
          }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>
              {pickedSite ? (pickedSite.siteName || pickedSite.name) : '현장 선택'}
            </span>
            <span style={{ color: NV.faint, fontSize: 11 }}>▾</span>
          </button>

          {siteOpen && (
            <div style={{ marginTop: 6, background: NV.surface, border: `1px solid ${NV.border}`, borderRadius: 12, overflow: 'hidden' }}>
              <input
                autoFocus value={siteQ} onChange={(e) => setSiteQ(e.target.value)}
                placeholder="현장명·주소 검색"
                style={{ ...field, border: 'none', borderBottom: `1px solid ${NV.border}`, borderRadius: 0 }}
              />
              <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                {filteredSites.length === 0 && (
                  <div style={{ padding: '16px 14px', fontSize: 12.5, color: NV.faint, textAlign: 'center' }}>검색 결과가 없어요</div>
                )}
                {filteredSites.map((s: any) => (
                  <button key={s.id} type="button" onClick={() => {
                    // 저장 스냅샷은 원본 현장명(name)만 — 표시명(siteName)의 방어 문구를 DB에 넣지 않는다
                    set({ site_id: s.id, site_name: s.name || '', ...(s.teamName ? { team: s.teamName } : {}) });
                    setSiteOpen(false); setSiteQ('');
                    setPickedDongs([]); setPlans({}); setManual(false);
                  }} style={{
                    width: '100%', minHeight: 44, textAlign: 'left', padding: '10px 14px', border: 'none', background: 'none',
                    cursor: 'pointer', borderTop: `1px solid ${NV.bg}`,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600, color: NV.ink }}>{s.siteName || s.name}</span>
                      {s.teamName && <span style={{ fontSize: 10.5, fontWeight: 800, color: NV.inkSoft, background: NV.surface2, border: `1px solid ${NV.line}`, borderRadius: 5, padding: '1px 5px', flex: 'none' }}>{s.teamName}</span>}
                    </div>
                    {s.address && <div style={{ fontSize: 11.5, color: NV.faint, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.address}</div>}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 동 선택 — 핵심 */}
        {form.site_id && (
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 7 }}>
              <label style={{ ...fieldLabel, marginBottom: 0 }}>점검할 동</label>
              <span style={{ fontSize: 11.5, color: NV.faint }}>
                {elevLoading ? '불러오는 중...' : `누르면 ${dateList.length}일에 자동으로 나눠 배정돼요`}
              </span>
            </div>

            {elevLoading ? (
              <div style={{ padding: '16px 12px', textAlign: 'center', fontSize: 12.5, color: NV.faint }}>호기를 불러오는 중...</div>
            ) : dongs.length === 0 ? (
              <div style={{ padding: '16px 12px', borderRadius: 11, background: NV.surface2, border: `1px dashed ${NV.border}`, fontSize: 12.5, color: NV.faint, textAlign: 'center' }}>
                이 현장에 등록된 호기가 없어요
              </div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {dongs.map(([dong, list]) => {
                  const on = pickedDongs.includes(dong);
                  return (
                    <button key={dong} type="button" onClick={() => toggleDong(dong)} style={{
                      minHeight: 44, padding: '0 13px', borderRadius: 10, cursor: 'pointer',
                      border: `1px solid ${on ? NV.accent : NV.border}`,
                      background: on ? NV.accentFill : NV.surface, color: on ? NV.onAccent : NV.inkSoft,
                      display: 'flex', alignItems: 'center', gap: 6,
                    }}>
                      <span style={{ fontSize: 13.5, fontWeight: 800 }}>{dong}</span>
                      <span style={{ fontSize: 11, opacity: 0.75 }}>{list.length}대</span>
                      {on && <span style={{ fontSize: 12 }}>✓</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {pickedDongs.length > 0 && (
              <div style={{ fontSize: 11.5, color: NV.accent, fontWeight: 700, marginTop: 8 }}>
                {pickedDongs.join(' · ')} · 총 {totalElevs}대 / {dateList.length}일
                {pickedDongs.length > 0 && dateList.length > totalElevs ? ' (호기보다 날짜가 많아 비는 날이 생겨요)' : ''}
              </div>
            )}
          </div>
        )}

        {/* 날짜별 결과 */}
        {pickedDongs.length > 0 && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 7 }}>
              <label style={{ ...fieldLabel, marginBottom: 0 }}>날짜별 배정</label>
              <button type="button" onClick={() => {
                if (!manual) setManual(true);
                else { setManual(false); setPlans(autoDistribute(pickedDongs, dateList)); }
              }} style={{
                ...chipBtn, marginLeft: 'auto',
                border: `1px solid ${manual ? NV.accent : NV.border}`,
                background: manual ? NV.soft : NV.surface,
                color: manual ? NV.accent : NV.inkSoft, fontSize: 12,
              }}>{manual ? '자동 배분으로' : '날짜 직접 지정'}</button>
            </div>

            <div style={{ display: 'grid', gap: 6 }}>
              {dateList.map((d) => {
                const ids = plans[d] || [];
                const open = openDay === d;
                return (
                  <div key={d} style={{
                    border: `1px solid ${open ? NV.line : NV.border}`, borderRadius: 10,
                    background: open ? NV.surface2 : NV.surface, overflow: 'hidden',
                  }}>
                    <div
                      onClick={() => { if (manual) setOpenDay(open ? null : d); }}
                      style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '9px 11px', minHeight: 44, cursor: manual ? 'pointer' : 'default' }}
                    >
                      <div style={{
                        width: 34, flexShrink: 0, textAlign: 'center', borderRadius: 7,
                        background: ids.length ? NV.accentFill : NV.chipSoft, color: ids.length ? NV.onAccent : NV.faint,
                        padding: '3px 0',
                      }}>
                        <div style={{ fontSize: 9.5, lineHeight: 1.3, opacity: 0.85 }}>{Number(d.slice(5, 7))}월</div>
                        <div style={{ fontSize: 14, fontWeight: 800, lineHeight: 1.1 }}>{Number(d.slice(8, 10))}</div>
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: ids.length ? NV.ink : NV.faint }}>
                          {WEEK_KO[dowOf(d)]}요일 · {ids.length ? `${ids.length}대` : '없음'}
                        </div>
                        <div style={{ fontSize: 11.5, color: NV.faint, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ids.length
                            ? ids.map((id) => `${elevById[id]?.dong || ''} ${elevById[id]?.hogi_no || ''}`.trim()).join(', ')
                            : '이 날은 점검 없음 (빈 날짜 행은 그대로 보존돼요)'}
                        </div>
                      </div>
                      {manual && <span style={{ fontSize: 11, color: NV.faint }}>{open ? '▲' : '▼'}</span>}
                    </div>

                    {manual && open && (
                      <div style={{ borderTop: `1px solid ${NV.border}`, padding: '8px 10px', background: NV.surface }}>
                        {dongs.filter(([dg]) => pickedDongs.includes(dg)).map(([dong, list]) => (
                          <div key={dong} style={{ marginBottom: 6 }}>
                            <div style={{ fontSize: 10.5, fontWeight: 800, color: NV.faint, marginBottom: 4 }}>{dong}</div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(78px, 1fr))', gap: 4 }}>
                              {list.map((e: any) => {
                                const on = ids.includes(e.id);
                                return (
                                  <button key={e.id} type="button" onClick={() => toggleElevOnDay(d, e.id)} style={{
                                    minHeight: 44, borderRadius: 8, cursor: 'pointer', fontSize: 11.5, fontWeight: 700,
                                    border: `1px solid ${on ? NV.accent : NV.border}`,
                                    background: on ? NV.accentFill : NV.surface, color: on ? NV.onAccent : NV.inkSoft,
                                  }}>{elevLabel(e)}</button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 담당 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label style={fieldLabel}>팀</label>
            <select value={form.team} onChange={(e) => set({ team: e.target.value })} style={{ ...field, cursor: 'pointer', minWidth: 0 }}>
              <option value="">팀 없음</option>
              {teams.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label style={fieldLabel}>담당자</label>
            <input value={form.assignee} onChange={(e) => set({ assignee: e.target.value })} placeholder="이름" style={{ ...field, minWidth: 0 }} />
          </div>
        </div>

        {/* 반복 */}
        <div>
          <label style={fieldLabel}>반복</label>
          <div style={{ display: 'flex', gap: 6 }}>
            {repeatOptions.map(({ key: k, label }) => {
              const on = (form.repeat_rule || 'none') === k;
              return (
                <button key={k} type="button" onClick={() => set({ repeat_rule: k })} style={{
                  flex: 1, minHeight: 44, borderRadius: 10, cursor: 'pointer',
                  border: `1px solid ${on ? NV.accentFill : NV.border}`, background: on ? NV.accentFill : NV.surface,
                  color: on ? NV.onAccent : NV.inkSoft, fontSize: 12.5, fontWeight: 700,
                }}>{label}</button>
              );
            })}
          </div>
          {form.repeat_rule !== 'none' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <span style={{ fontSize: 12.5, color: NV.inkSoft, whiteSpace: 'nowrap' }}>종료일</span>
              <input type="date" value={form.repeat_until || ''} min={form.start_date}
                onChange={(e) => set({ repeat_until: e.target.value })} style={{ ...field, flex: 1, minWidth: 0 }} />
              {!form.repeat_until && <span style={{ fontSize: 11.5, color: NV.faint, whiteSpace: 'nowrap' }}>계속</span>}
            </div>
          )}
          {form.repeat_rule !== 'none' && pickedDongs.length > 0 && (
            <p style={{ margin: '6px 0 0', fontSize: 11.5, color: NV.muted, lineHeight: 1.5 }}>
              날짜별 호기 배정도 같은 간격으로 반복돼요.
            </p>
          )}
        </div>

        {/* 메모 */}
        <div>
          <label style={fieldLabel}>메모 <span style={{ color: NV.faint, fontWeight: 500 }}>(선택)</span></label>
          <textarea
            value={form.memo} onChange={(e) => set({ memo: e.target.value })}
            placeholder="작업 내용, 준비물 등"
            rows={2}
            style={{
              width: '100%', borderRadius: 10, border: `1px solid ${NV.border}`, padding: '10px 12px',
              fontSize: 13, color: NV.ink, background: NV.surface, outline: 'none', resize: 'vertical',
              boxSizing: 'border-box', fontFamily: 'inherit', lineHeight: 1.55,
            }}
          />
        </div>
      </div>

      {/* 하단 버튼 — 고정(sticky) 44px */}
      <div className="lf-insp-foot">
        {isEdit ? (
          <button type="button" onClick={() => onDelete(form)} style={{
            height: 44, padding: '0 14px', borderRadius: 12, border: `1px solid var(--lf-danger-line)`,
            background: NV.surface, color: NV.danger, fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
          }}>삭제</button>
        ) : <div style={{ flex: 1 }} />}
        <button type="button" onClick={onClose} className="lf-insp-btn ghost" style={{ flex: '0 0 auto', padding: '0 16px' }}>취소</button>
        <button type="button" onClick={submit} disabled={saving || !canSubmit} className="lf-insp-btn primary" style={{ flex: 2 }}>{saving ? '저장 중...' : isEdit ? '수정' : '등록'}</button>
      </div>
    </Modal>
  );
}
