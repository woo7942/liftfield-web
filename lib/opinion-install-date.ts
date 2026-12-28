'use client';

/* 소견서 — 현장명으로 전국 승강기 최초설치일(install_date) 자동 조회
   1순위: 우리 회사 sites → elevators → elevator_national_cache.install_date
   2순위(미등록 현장): elevator_national_cache.building 부분일치 (최소 2글자·limit 20)
   조회 실패는 조용히 빈 결과로 돌려준다(작성 흐름을 막지 않음). */
import { supabase } from '@/lib/supabase';

export type InstallCandidate = {
  date: string;       // YYYY-MM-DD
  year: string;       // YYYY
  count: number;      // 같은 설치일 호기 수
  yearsUsed: number;  // 올해 기준 사용 연수 (N년째)
  label: string;      // "2018-03-15 (8년째)"
};

export type InstallLookupResult = {
  candidates: InstallCandidate[];
  source: 'company' | 'cache' | 'none';
};

const digits = (v: any) => String(v ?? '').replace(/[^0-9]/g, '');

/** 'YYYY-MM-DD' · 'YYYY.MM.DD' · 'YYYY/MM/DD' · 'YYYYMMDD' → 'YYYY-MM-DD' (실패 시 null) */
export function normalizeInstallDate(raw: any): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (!m) m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1950 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 설치일 목록 → 많이 나온 순(동률이면 이른 날짜) 후보 목록 */
export function groupCandidates(dates: string[], nowYear: number): InstallCandidate[] {
  const m: Record<string, number> = {};
  for (const d of dates) m[d] = (m[d] || 0) + 1;
  return Object.keys(m)
    .map((date) => {
      const year = date.slice(0, 4);
      const yearsUsed = Math.max(0, nowYear - Number(year));
      return { date, year, count: m[date], yearsUsed, label: `${date} (${yearsUsed}년째)` };
    })
    .sort((a, b) => b.count - a.count || a.date.localeCompare(b.date));
}

/** 동·호기 입력으로 호기 목록 좁히기 (좁힌 결과가 없으면 원래 목록 유지) */
export function narrowElevators(list: any[], dong?: string, ho?: string): any[] {
  let out = list;
  const dt = String(dong ?? '').trim().toLowerCase();
  if (dt) {
    const dq = digits(dt);
    const f = out.filter((e: any) => {
      const ed = String(e?.dong ?? '');
      if (dq && digits(ed)) return digits(ed) === dq;
      return ed.toLowerCase().includes(dt);
    });
    if (f.length) out = f;
  }
  const ht = String(ho ?? '').trim().toLowerCase();
  if (ht) {
    const hq = digits(ht);
    const f = out.filter((e: any) => {
      const eh = String(e?.hogi_no ?? '');
      if (hq && digits(eh)) {
        return digits(eh) === hq || digits(eh).replace(/^0+/, '') === hq.replace(/^0+/, '');
      }
      return eh.toLowerCase().includes(ht);
    });
    if (f.length) out = f;
  }
  return out;
}

let companyIdPromise: Promise<string | null> | null = null;

async function getCompanyId(): Promise<string | null> {
  if (!companyIdPromise) {
    companyIdPromise = (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const uid = data?.session?.user?.id;
        if (!uid) return null;
        const res = await supabase.from('users').select('company_id').eq('id', uid).maybeSingle();
        return ((res.data as any)?.company_id as string) || null;
      } catch (e) {
        return null;
      }
    })();
  }
  return companyIdPromise;
}

/** 테스트용 — 회사 id 캐시 초기화 */
export function resetCompanyIdCache() {
  companyIdPromise = null;
}

export async function lookupInstallDate(args: { site: string; dong?: string; ho?: string; nowYear?: number }): Promise<InstallLookupResult> {
  const empty: InstallLookupResult = { candidates: [], source: 'none' };
  const rawName = String(args?.site ?? '').trim();
  // ilike 필터를 깨뜨리는 문자 제거 · 2글자 미만은 조회하지 않는다
  const name = rawName.replace(/[%,()_\\*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.length < 2) return empty;
  const nowYear = args.nowYear || new Date().getFullYear();

  try {
    /* 1순위 — 우리 회사 등록 현장의 호기 → 전국 캐시 설치일 */
    const companyId = await getCompanyId();
    if (companyId) {
      const siteRes = await supabase
        .from('sites')
        .select('id, name')
        .eq('company_id', companyId)
        .ilike('name', `%${name}%`)
        .limit(20);
      const siteIds = ((siteRes.data || []) as any[]).map((s) => s.id).filter(Boolean);
      if (siteIds.length) {
        const elRes = await supabase
          .from('elevators')
          .select('id, site_id, dong, hogi_no, elevator_no, install_date')
          .in('site_id', siteIds)
          .limit(300);
        let elevs = (elRes.data || []) as any[];
        elevs = narrowElevators(elevs, args.dong, args.ho);
        if (elevs.length) {
          const nos = Array.from(new Set(elevs.map((e) => String(e.elevator_no ?? '').trim()).filter(Boolean)));
          const cacheDates: Record<string, string> = {};
          if (nos.length) {
            const cRes = await supabase
              .from('elevator_national_cache')
              .select('elevator_no, building, address1, install_date')
              .in('elevator_no', nos)
              .limit(300);
            for (const r of ((cRes.data || []) as any[])) {
              const k = digits(r.elevator_no);
              const d = normalizeInstallDate(r.install_date);
              if (k && d) cacheDates[k] = d;
            }
          }
          const dates: string[] = [];
          for (const e of elevs) {
            const d = cacheDates[digits(e.elevator_no)] || normalizeInstallDate(e.install_date);
            if (d) dates.push(d);
          }
          const candidates = groupCandidates(dates, nowYear);
          if (candidates.length) return { candidates, source: 'company' };
        }
      }
    }

    /* 2순위 — 미등록 현장: 전국 캐시 building 부분일치 */
    const cRes = await supabase
      .from('elevator_national_cache')
      .select('elevator_no, building, address1, install_date')
      .ilike('building', `%${name}%`)
      .limit(20);
    const dates: string[] = [];
    for (const r of ((cRes.data || []) as any[])) {
      const d = normalizeInstallDate(r.install_date);
      if (d) dates.push(d);
    }
    const candidates = groupCandidates(dates, nowYear);
    if (candidates.length) return { candidates, source: 'cache' };
  } catch (e) {
    /* 조회 실패 — 조용히 폴백 */
  }
  return empty;
}
