// lib/attendanceGeo.ts
// ─────────────────────────────────────────────────────────────
// 출퇴근 관리 애드온 — 브라우저 GPS · 가장 가까운 현장 매칭 · 카카오 SDK(지도/지오코더) 로더
//   · 기존 NEXT_PUBLIC_KAKAO_MAP_KEY 재사용 (새 API·추가 비용 없음)
//   · 지도 SDK 는 이 모듈을 실제로 쓰는 순간(지도 모달 열림 · 주소 변환)에만 로드한다
//   · 지도 호출은 '위치 한 줄을 눌렀을 때만' — 목록·버튼 화면에서는 지도 SDK 를 부르지 않는다
// ─────────────────────────────────────────────────────────────
import { havDistanceM, type AttendanceRecord } from '@/lib/attendance';

export interface SiteLite {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
}

/** sites 행 → 좌표 있는 현장만 */
export function normalizeSiteRow(row: {
  id?: unknown; name?: unknown; site_name?: unknown; address?: unknown; lat?: unknown; lng?: unknown;
}): SiteLite | null {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  const name = String(row.name || row.site_name || '').trim() || '이름 없는 현장';
  return {
    id: String(row.id ?? ''),
    name,
    address: String(row.address ?? '').trim(),
    lat, lng,
  };
}

export interface NearestSite { site: SiteLite; distanceM: number; }

/** 가장 가까운 현장 (좌표 있는 현장이 없으면 null) */
export function nearestSite(sites: SiteLite[], lat: number, lng: number): NearestSite | null {
  let best: NearestSite | null = null;
  for (const s of sites) {
    const d = havDistanceM(lat, lng, s.lat, s.lng);
    if (!best || d < best.distanceM) best = { site: s, distanceM: d };
  }
  if (!best) return null;
  return { site: best.site, distanceM: Math.round(best.distanceM) };
}

/** 한 줄 위치 문구 — '파주 사무실 · 45m' (현장 미매칭이면 '현장 미매칭') */
export function locText(siteName: string | null | undefined, distanceM: number | null | undefined): string {
  const nm = (siteName || '').trim();
  if (!nm && (distanceM === null || distanceM === undefined)) return '현장 미매칭';
  const d = typeof distanceM === 'number' && Number.isFinite(distanceM) ? ` · ${Math.round(distanceM)}m` : '';
  return `${nm || '현장 미매칭'}${d}`;
}

/** 기록 행 → 지도 핀 데이터 (출근/퇴근) */
export interface AttMapPin {
  lat: number; lng: number;
  accuracy?: number | null;
  address?: string | null;
  siteId?: string | null;
  siteName?: string | null;
  siteLat?: number | null;
  siteLng?: number | null;
  siteAddress?: string | null;
  distanceM?: number | null;
  time?: string | null;
  tag?: string | null;
  memo?: string | null;
}

/** 현장 좌표 조회용 맵 (site_id → 좌표) — 현장 목록에서 만든다 */
export type SiteCoordMap = Record<string, { lat: number; lng: number; address?: string }>;

export function siteCoordOf(siteId: string | null | undefined, coords: SiteCoordMap | null | undefined): { lat: number; lng: number; address?: string } | null {
  if (!siteId || !coords) return null;
  const c = coords[siteId];
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
  return c;
}

export function pinFromRecord(rec: AttendanceRecord, pin: 'in' | 'out', coords?: SiteCoordMap | null, timeText?: string | null): AttMapPin | null {
  const lat = pin === 'in' ? rec.in_lat : rec.out_lat;
  const lng = pin === 'in' ? rec.in_lng : rec.out_lng;
  if (lat === null || lat === undefined || lng === null || lng === undefined) return null;
  const la = Number(lat); const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  const siteId = pin === 'in' ? rec.in_site_id : rec.out_site_id;
  const sc = siteCoordOf(siteId, coords);
  return {
    lat: la, lng: ln,
    accuracy: pin === 'in' ? rec.in_accuracy : rec.out_accuracy,
    address: pin === 'in' ? rec.in_address : rec.out_address,
    siteId: siteId || null,
    siteName: pin === 'in' ? rec.in_site_name : rec.out_site_name,
    siteLat: sc?.lat ?? null,
    siteLng: sc?.lng ?? null,
    siteAddress: sc?.address ?? null,
    distanceM: pin === 'in' ? rec.in_distance_m : rec.out_distance_m,
    time: timeText ?? null,
    tag: pin === 'in' ? (rec.in_is_direct ? '직출' : null) : (rec.out_is_direct ? '직퇴' : null),
    memo: rec.memo ?? null,
  };
}

// ─── 카카오 지도/지오코더 SDK (지연 로드 · 실패 시 null → 화면은 SVG 대체 지도) ───

let kakaoPromise: Promise<any | null> | null = null;

/** 카카오 지도 + services(지오코더) SDK 로드 — 실패/시간초과(4.5s) 시 null */
export function loadKakaoSdk(): Promise<any | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const w = window as any;
  if (w.kakao?.maps?.Map && w.kakao?.maps?.services) return Promise.resolve(w.kakao);
  if (kakaoPromise) return kakaoPromise;
  kakaoPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (k: any | null) => { if (settled) return; settled = true; resolve(k); };
    const timer = window.setTimeout(() => finish(null), 4500);
    const afterLoad = () => {
      try {
        w.kakao.maps.load(() => {
          window.clearTimeout(timer);
          finish(w.kakao?.maps?.Map ? w.kakao : null);
        });
      } catch {
        window.clearTimeout(timer);
        finish(null);
      }
    };
    if (w.kakao?.maps) { afterLoad(); return; }
    const existing = document.getElementById('kakao-map-sdk-att') as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', afterLoad, { once: true });
      existing.addEventListener('error', () => { window.clearTimeout(timer); finish(null); }, { once: true });
      return;
    }
    const key = process.env.NEXT_PUBLIC_KAKAO_MAP_KEY;
    if (!key) { window.clearTimeout(timer); finish(null); return; }
    const script = document.createElement('script');
    script.id = 'kakao-map-sdk-att';
    script.async = true;
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${key}&autoload=false&libraries=services`;
    script.onload = afterLoad;
    script.onerror = () => { window.clearTimeout(timer); finish(null); };
    document.head.appendChild(script);
  });
  return kakaoPromise;
}

/** 좌표 → 도로명 주소 (카카오 지오코더 · 실패 시 null) */
export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const kakao = await loadKakaoSdk();
  const services = kakao?.maps?.services;
  if (!services) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: string | null) => { if (!settled) { settled = true; resolve(v); } };
    window.setTimeout(() => finish(null), 2500);
    try {
      const geocoder = new services.Geocoder();
      geocoder.coord2Address(lng, lat, (result: any[], status: string) => {
        if (status === services.Status.OK && result && result[0]) {
          const r = result[0];
          finish(r.road_address?.address_name || r.address?.address_name || null);
        } else finish(null);
      });
    } catch { finish(null); }
  });
}

/** 주소 문구 — 리버스 지오코딩 실패 시 현장 주소 → 좌표 문자열 */
export function addressFallback(lat: number, lng: number, siteAddress?: string | null): string {
  return (siteAddress || '').trim() || `위도 ${lat.toFixed(5)}, 경도 ${lng.toFixed(5)}`;
}

// ─── 브라우저 GPS ───

export type GpsFail = { code: 'unsupported' | 'insecure' | 'denied' | 'unavailable' | 'timeout' | 'unknown'; message: string };

export function gpsErrorMessage(err: { code?: number } | null | undefined): GpsFail {
  const code = err?.code;
  if (code === 1) return { code: 'denied', message: '위치 권한이 거부됐어요. 브라우저 주소창의 위치 권한을 ‘허용’으로 바꾼 뒤 다시 눌러 주세요.' };
  if (code === 2) return { code: 'unavailable', message: '현재 위치를 확인할 수 없어요. 휴대폰 GPS·Wi-Fi를 켜고 잠시 후 다시 시도해 주세요.' };
  if (code === 3) return { code: 'timeout', message: '위치 확인 시간이 초과됐어요. 하늘이 잘 보이는 곳에서 다시 시도해 주세요.' };
  return { code: 'unknown', message: '위치를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.' };
}

/** 현재 위치 취득 — 실패 시 GpsFail 로 거부 */
export function getCurrentPosition(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({ code: 'unsupported', message: '이 브라우저는 위치 기능을 지원하지 않아요. 위치 권한이 있는 브라우저에서 다시 시도해 주세요.' } as GpsFail);
      return;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      reject({ code: 'insecure', message: '위치 기능은 HTTPS 주소에서만 동작해요. 보안 연결(https)로 다시 열어 주세요.' } as GpsFail);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude);
        const lng = Number(pos.coords.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          reject({ code: 'unavailable', message: '위치 좌표를 읽지 못했어요. 잠시 후 다시 시도해 주세요.' } as GpsFail);
          return;
        }
        resolve({ lat, lng, accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0 });
      },
      (err) => reject(gpsErrorMessage(err)),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
    );
  });
}
