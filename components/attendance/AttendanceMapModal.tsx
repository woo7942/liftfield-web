'use client';

// components/attendance/AttendanceMapModal.tsx
// ─────────────────────────────────────────────────────────────
// 출퇴근 관리 애드온 — '위치 한 줄'을 눌렀을 때만 열리는 미니 카카오지도 핀 모달
//   · 지도 SDK(NEXT_PUBLIC_KAKAO_MAP_KEY 재사용)는 이 모달이 열릴 때만 로드한다(목록·버튼 화면 호출 0)
//   · 현장 중심 + 반경 200m 점선 원 + 기록 핀(출근 파랑 · 퇴근 청록) · 출근↔퇴근 핀 탭 전환
//   · 좌표·시각·주소·반경 판정 · 확대/축소/리셋 · 모바일은 바텀시트(globals-attendance.css)
//   · 카카오 SDK 를 못 불러오면(키 없음·차단·오프라인) 같은 정보를 그린 SVG 대체 지도로 보여 준다
// ─────────────────────────────────────────────────────────────
import { useEffect, useMemo, useRef, useState } from 'react';
import { ATT_RADIUS_M, insideRadius } from '@/lib/attendance';
import { loadKakaoSdk, type AttMapPin } from '@/lib/attendanceGeo';
import { useBackClose } from '@/lib/useBackClose';
import { useBodyScrollLock } from '@/lib/useBodyScrollLock';

export interface AttMapGroup {
  dateLabel: string;
  in?: AttMapPin | null;
  out?: AttMapPin | null;
}

type PinKey = 'in' | 'out';

const PinInSvg = ({ s = 16 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 3.6v9M6.4 9.2 10 12.8l3.6-3.6M4.5 16.4h11" />
  </svg>
);
const PinOutSvg = ({ s = 16 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 12.4v-9M6.4 6.8 10 3.2l3.6 3.6M4.5 16.4h11" />
  </svg>
);
const XSvg = ({ s = 15 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
    <path d="M5 5l10 10M15 5 5 15" />
  </svg>
);
const CheckSvg = ({ s = 18 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 10.5 8 14l7.5-7.5" />
  </svg>
);
const AlertSvg = ({ s = 18 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 3.5 17 16H3zM10 8v3.6M10 13.6v.4" />
  </svg>
);

function pinSummary(rec: AttMapPin, key: PinKey): { place: string; dist: number | null } {
  const dist = typeof rec.distanceM === 'number' && Number.isFinite(rec.distanceM) ? Math.round(rec.distanceM) : null;
  const place = (rec.siteName || '').trim() || (dist === null ? '현장 미매칭' : '현장');
  return { place, dist };
}

/** 카카오 SDK 없이 그리는 SVG 대체 지도 — 실제 좌표 차이를 200m 반경 기준 축척으로 그림 */
function FallbackMap({ rec, pinKey, zoom }: { rec: AttMapPin; pinKey: PinKey; zoom: number }) {
  const geo = useMemo(() => {
    const hasSite = rec.siteLat != null && rec.siteLng != null && Number.isFinite(Number(rec.siteLat)) && Number.isFinite(Number(rec.siteLng));
    const cx = 320, cy = 196;
    const pxPerM = 110 / ATT_RADIUS_M; // 200m = 110px
    let pinX = cx, pinY = cy;
    if (hasSite) {
      const sLat = Number(rec.siteLat), sLng = Number(rec.siteLng);
      const dNorth = (rec.lat - sLat) * 110540;
      const dEast = (rec.lng - sLng) * 111320 * Math.cos((sLat * Math.PI) / 180);
      let dx = dEast * pxPerM, dy = -dNorth * pxPerM;
      const len = Math.hypot(dx, dy);
      const maxR = 152;
      if (len > maxR) { dx = (dx / len) * maxR; dy = (dy / len) * maxR; }
      pinX = cx + dx; pinY = cy + dy;
    }
    return { hasSite, cx, cy, pinX, pinY };
  }, [rec.lat, rec.lng, rec.siteLat, rec.siteLng]);

  const color = pinKey === 'out' ? 'var(--pin-out)' : 'var(--pin-in)';
  const { hasSite, cx, cy, pinX, pinY } = geo;
  const chipTxt = `${pinKey === 'out' ? '퇴근' : '출근'}${typeof rec.distanceM === 'number' ? ` · ${Math.round(rec.distanceM)}m` : ''}`;
  const blocks: React.ReactNode[] = [];
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 10; gx++) {
      if ((gx * 7 + gy * 5) % 11 === 0) continue;
      const bx = -78 + gx * 82 + ((gx + gy) % 3) - 1;
      const by = -74 + gy * 68 + ((gx * 2 + gy) % 3) - 1;
      blocks.push(<rect key={`b${gx}_${gy}`} x={bx} y={by} width="58" height="44" rx="5" fill={(gx + gy) % 2 ? 'var(--map-block)' : 'var(--map-block2)'} />);
    }
  }

  return (
    <div className="map-inner" style={{ transform: `scale(${zoom})` }}>
      <svg viewBox="0 0 640 380" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect x="0" y="0" width="640" height="380" fill="var(--map-bg)" />
        <rect x="58" y="40" width="96" height="58" rx="16" fill="var(--map-park)" />
        <rect x="452" y="268" width="88" height="52" rx="14" fill="var(--map-park)" />
        <g transform="rotate(-7 320 196)">{blocks}</g>
        <path d="M -20 84 C 170 76, 470 92, 660 78" fill="none" stroke="var(--map-road)" strokeWidth="9" />
        <path d="M 118 -10 C 128 130, 106 252, 122 390" fill="none" stroke="var(--map-road)" strokeWidth="8" />
        <path d="M 520 -10 C 508 128, 534 250, 516 390" fill="none" stroke="var(--map-road)" strokeWidth="8" />
        <path d="M -12 204 C 150 180, 430 214, 656 190" fill="none" stroke="var(--map-road-line)" strokeWidth="24" />
        <path d="M 316 -12 C 302 110, 336 252, 312 394" fill="none" stroke="var(--map-road-line)" strokeWidth="20" />
        <path d="M -12 204 C 150 180, 430 214, 656 190" fill="none" stroke="var(--map-road)" strokeWidth="19" />
        <path d="M 316 -12 C 302 110, 336 252, 312 394" fill="none" stroke="var(--map-road)" strokeWidth="15" />
        {hasSite && (
          <>
            <circle cx={cx} cy={cy} r="110" fill="var(--map-radius)" fillOpacity="0.08" stroke="var(--map-radius)" strokeWidth="1.8" strokeDasharray="6 5" />
            <line x1={cx} y1={cy} x2={pinX} y2={pinY} stroke="var(--map-radius)" strokeWidth="1.6" strokeDasharray="3 4" />
            <circle cx={cx} cy={cy} r="9" fill="var(--map-center-halo)" opacity="0.9" />
            <circle cx={cx} cy={cy} r="5.5" fill="var(--map-center)" />
          </>
        )}
        <g transform={`translate(${pinX.toFixed(1)},${pinY.toFixed(1)})`}>
          <path d="M0 0 C -4.5 -8 -15 -14 -15 -24 A 15 15 0 1 1 15 -24 C 15 -14 4.5 -8 0 0 Z" fill={color} stroke="var(--pin-ring)" strokeWidth="2.6" />
          <circle cx="0" cy="-24" r="5.4" fill="var(--pin-ring)" />
        </g>
      </svg>
      <div className="map-ovl">
        {hasSite && (
          <span className="m-chip c-center" style={{ left: `${(cx / 640) * 100}%`, top: `${(cy / 380) * 100}%` }}>현장 중심</span>
        )}
        <span className={`m-chip ${pinKey === 'out' ? 'c-out' : 'c-in'}`} style={{ left: `${(pinX / 640) * 100}%`, top: `${(pinY / 380) * 100}%` }}>{chipTxt}</span>
      </div>
    </div>
  );
}

export default function AttendanceMapModal({
  group, initialPin, onClose,
}: {
  group: AttMapGroup | null;
  initialPin?: PinKey;
  onClose: () => void;
}) {
  const [pinKey, setPinKey] = useState<PinKey>('in');
  const [mode, setMode] = useState<'loading' | 'kakao' | 'svg'>('loading');
  const [zoom, setZoom] = useState(1);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const levelRef = useRef<number>(4);

  useBackClose(!!group, onClose);
  useBodyScrollLock(!!group);

  // 열릴 때: 시작 핀 결정 + SDK 로드 시작
  useEffect(() => {
    if (!group) { setMode('loading'); return; }
    const hasIn = !!group.in, hasOut = !!group.out;
    let start: PinKey = 'in';
    if (initialPin === 'out' && hasOut) start = 'out';
    else if (initialPin === 'in' && hasIn) start = 'in';
    else if (!hasIn && hasOut) start = 'out';
    setPinKey(start);
    setZoom(1);
    let alive = true;
    setMode('loading');
    loadKakaoSdk().then((kakao) => {
      if (!alive) return;
      setMode(kakao?.maps?.Map ? 'kakao' : 'svg');
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, initialPin]);

  // Esc 로 닫기
  useEffect(() => {
    if (!group) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [group, onClose]);

  const rec: AttMapPin | null = useMemo(
    () => (group ? (pinKey === 'out' ? (group.out || group.in || null) : (group.in || group.out || null)) : null),
    [group, pinKey],
  );

  // 카카오 지도 그리기 (핀 전환 시 다시 그림)
  useEffect(() => {
    if (mode !== 'kakao' || !group || !rec) return;
    const el = containerRef.current;
    const kakao = (window as any).kakao;
    if (!el || !kakao?.maps?.Map) { setMode('svg'); return; }
    const overlays: any[] = [];
    let map: any = null;
    try {
      const hasSite = rec.siteLat != null && rec.siteLng != null && Number.isFinite(Number(rec.siteLat)) && Number.isFinite(Number(rec.siteLng));
      const baseLevel = hasSite ? 4 : 3;
      levelRef.current = baseLevel;
      const center = hasSite
        ? new kakao.maps.LatLng(Number(rec.siteLat), Number(rec.siteLng))
        : new kakao.maps.LatLng(rec.lat, rec.lng);
      map = new kakao.maps.Map(el, { center, level: baseLevel });
      mapRef.current = map;
      const pinColor = pinKey === 'out' ? '#0F766E' : '#2563EB';

      if (hasSite) {
        const sitePos = new kakao.maps.LatLng(Number(rec.siteLat), Number(rec.siteLng));
        const circle = new kakao.maps.Circle({
          center: sitePos, radius: ATT_RADIUS_M,
          strokeWeight: 2, strokeColor: pinColor, strokeOpacity: 0.9, strokeStyle: 'dashed',
          fillColor: pinColor, fillOpacity: 0.08,
        });
        circle.setMap(map); overlays.push(circle);

        const centerEl = document.createElement('div');
        centerEl.className = 'att-ov-center';
        centerEl.textContent = '현장 중심';
        const centerOv = new kakao.maps.CustomOverlay({ position: sitePos, content: centerEl, yAnchor: 1.5 });
        centerOv.setMap(map); overlays.push(centerOv);

        const pinPos = new kakao.maps.LatLng(rec.lat, rec.lng);
        const line = new kakao.maps.Polyline({
          map, path: [sitePos, pinPos], strokeWeight: 1.6, strokeColor: pinColor, strokeOpacity: 0.7, strokeStyle: 'dashed',
        });
        overlays.push(line);

        const pinEl = document.createElement('div');
        pinEl.className = `att-ov-pin ${pinKey === 'out' ? 'is-out' : 'is-in'}`;
        pinEl.textContent = `${pinKey === 'out' ? '퇴근' : '출근'}${typeof rec.distanceM === 'number' ? ` · ${Math.round(rec.distanceM)}m` : ''}`;
        const pinOv = new kakao.maps.CustomOverlay({ position: pinPos, content: pinEl, yAnchor: 1.35 });
        pinOv.setMap(map); overlays.push(pinOv);
      } else {
        const pinPos = new kakao.maps.LatLng(rec.lat, rec.lng);
        const pinEl = document.createElement('div');
        pinEl.className = `att-ov-pin ${pinKey === 'out' ? 'is-out' : 'is-in'}`;
        pinEl.textContent = `${pinKey === 'out' ? '퇴근' : '출근'} 기록`;
        const pinOv = new kakao.maps.CustomOverlay({ position: pinPos, content: pinEl, yAnchor: 1.35 });
        pinOv.setMap(map); overlays.push(pinOv);
      }
      window.setTimeout(() => { try { map.relayout(); } catch { /* noop */ } }, 60);
    } catch {
      setMode('svg');
    }
    return () => {
      for (const o of overlays) { try { o.setMap(null); } catch { /* noop */ } }
      try { if (el) el.innerHTML = ''; } catch { /* noop */ }
      mapRef.current = null;
    };
  }, [mode, pinKey, rec, group]);

  if (!group || !rec) return null;

  const hasBoth = !!group.in && !!group.out;
  const { place, dist } = pinSummary(rec, pinKey);
  const hasSite = rec.siteLat != null && rec.siteLng != null && Number.isFinite(Number(rec.siteLat)) && Number.isFinite(Number(rec.siteLng));
  const judged = hasSite && dist !== null;
  const inside = judged && insideRadius(dist);
  const kindTxt = pinKey === 'out' ? '퇴근' : '출근';
  const title = dist !== null ? `${place} · ${dist}m` : place;
  const kicker = `${kindTxt} 위치${group.dateLabel ? ` · ${group.dateLabel}` : ''}`;
  const address = (rec.address || '').trim() || (rec.siteAddress || '').trim() || '주소 정보 없음';

  const zoomKakao = (delta: number, reset?: boolean) => {
    const map = mapRef.current;
    if (!map) return;
    try {
      map.setLevel(reset ? levelRef.current : Math.max(1, Math.min(14, map.getLevel() + delta)));
    } catch { /* noop */ }
  };
  const onZoomIn = () => (mode === 'kakao' ? zoomKakao(-1) : setZoom((z) => Math.min(1.9, +(z + 0.2).toFixed(2))));
  const onZoomOut = () => (mode === 'kakao' ? zoomKakao(1) : setZoom((z) => Math.max(0.7, +(z - 0.2).toFixed(2))));
  const onZoomReset = () => (mode === 'kakao' ? zoomKakao(0, true) : setZoom(1));

  return (
    <div className="modal-ov" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="map-modal" role="dialog" aria-modal="true" aria-labelledby="att-map-title" data-testid="att-map-modal">
        <div className="mm-head">
          <div>
            <div className="mm-kicker">{kicker}</div>
            <h2 className="mm-title" id="att-map-title">{title}</h2>
          </div>
          <button type="button" className="att-icon-btn mm-x" data-close-map aria-label="지도 닫기" onClick={onClose}><XSvg /></button>
        </div>

        {hasBoth && (
          <div className="pin-tabs" role="tablist" aria-label="출근·퇴근 핀 선택">
            {(['in', 'out'] as PinKey[]).map((k) => {
              const r = k === 'in' ? group.in : group.out;
              const sel = pinKey === k;
              return (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={sel}
                  data-pin={k}
                  className={`pin-tab${k === 'out' ? ' pt-out' : ''}`}
                  onClick={() => setPinKey(k)}
                >
                  {k === 'out' ? <PinOutSvg /> : <PinInSvg />}
                  {k === 'out' ? '퇴근' : '출근'} <span>{r?.time || '—'}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="map-canvas">
          {mode === 'kakao' && <div className="map-inner" ref={containerRef} data-map-mode="kakao" />}
          {mode === 'svg' && <FallbackMap rec={rec} pinKey={pinKey} zoom={zoom} />}
          {mode === 'loading' && (
            <div className="map-loading" role="status">지도 불러오는 중…</div>
          )}
          <span className="map-legend"><i aria-hidden="true" />점선 원 = 현장 반경 200m</span>
          <div className="map-ctrls">
            <button type="button" data-zoom="in" aria-label="지도 확대" onClick={onZoomIn}>+</button>
            <button type="button" data-zoom="out" aria-label="지도 축소" onClick={onZoomOut}>−</button>
            <button type="button" data-zoom="reset" aria-label="지도 원래 크기" onClick={onZoomReset}>⟲</button>
          </div>
          <span className="map-attr">{mode === 'kakao' ? '카카오지도' : '대체 지도(오프라인)'} · 반경 200m</span>
        </div>

        {judged ? (
          inside ? (
            <div className="verdict v-ok" data-verdict="in">
              <span className="v-ic"><CheckSvg /></span>
              <div>현장 반경 200m 이내 · 인정<small>{place} 중심에서 {dist}m{rec.accuracy ? ` · GPS 정확도 ±${Math.round(rec.accuracy)}m` : ''}</small></div>
            </div>
          ) : (
            <div className="verdict v-out" data-verdict="out">
              <span className="v-ic"><AlertSvg /></span>
              <div>현장 반경 밖 · 확인 필요<small>{place} 중심에서 {dist}m (기준 200m)</small></div>
            </div>
          )
        ) : (
          <div className="verdict v-direct" data-verdict="none">
            <span className="v-ic"><AlertSvg /></span>
            <div>현장 미매칭 · 거리 판정 없음<small>가까운 현장 좌표를 찾지 못해 반경 200m 판정을 하지 못했어요</small></div>
          </div>
        )}

        <dl className="kv">
          <dt>구분</dt><dd>{kindTxt}{rec.tag ? ` · ${rec.tag}` : ''}</dd>
          <dt>시각</dt><dd>{rec.time || '—'}</dd>
          <dt>주소</dt><dd>{address}</dd>
          <dt>좌표</dt><dd className="mono">{rec.lat.toFixed(5)}, {rec.lng.toFixed(5)}</dd>
          <dt>반경</dt><dd>{judged ? (inside ? `200m 이내 (${dist}m)` : `200m 밖 (${dist}m)`) : '판정 없음'}</dd>
          {rec.accuracy ? (<><dt>정확도</dt><dd>±{Math.round(rec.accuracy)}m</dd></>) : null}
          {rec.memo ? (<><dt>메모</dt><dd>{rec.memo}</dd></>) : null}
        </dl>

        <div className="mm-foot">
          <span className="mm-tip">GPS 원본 좌표 저장{rec.accuracy ? ` · 정확도 ±${Math.round(rec.accuracy)}m` : ''}</span>
          <button type="button" className="att-btn" data-close-map onClick={onClose}>닫기</button>
        </div>
      </div>
    </div>
  );
}
