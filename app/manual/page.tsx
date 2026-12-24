'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MANUALS_DATA } from '@/lib/manualsData';
import TabBar from '@/components/TabBar';
import PageHeader from '@/components/ui/PageHeader';
import SearchBar from '@/components/ui/SearchBar';
import UiCard from '@/components/ui/UiCard';
import { LF } from '@/lib/ui-tokens';

export default function ManualPage() {
  const router = useRouter();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const selectedManufacturer = useMemo(
    () => MANUALS_DATA.find((m) => m.key === selectedKey) || null,
    [selectedKey]
  );

  const filteredPhotos = useMemo(() => {
    if (!selectedManufacturer) return [];
    if (!search.trim()) return selectedManufacturer.photos;
    return selectedManufacturer.photos.filter((p) =>
      p.label.toLowerCase().includes(search.trim().toLowerCase())
    );
  }, [selectedManufacturer, search]);

  const getImageSrc = (folder: string, file: string) =>
    `/manuals/${folder}/${encodeURIComponent(file)}`;

  return (
    <div style={{ minHeight: '100vh', background: LF.bg, color: LF.text, paddingBottom: 120 }}>
      {!selectedManufacturer ? (
        <>
          <PageHeader
            maxWidth={1024}
            onBack={() => router.back()}
            backLabel="뒤로"
            title="안전라인 점퍼 매뉴얼"
          />
          <div style={{ maxWidth: 1024, margin: '0 auto', padding: '14px 16px 0' }}>
            <p style={{ fontSize: 13, color: LF.muted, marginBottom: 14, lineHeight: 1.55 }}>
              제조사를 선택하면 기종별 점퍼 위치 사진을 확인할 수 있습니다.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              {MANUALS_DATA.map((m) => (
                <UiCard
                  key={m.key}
                  padding={18}
                  onClick={() => {
                    setSelectedKey(m.key);
                    setSearch('');
                  }}
                  style={{ textAlign: 'center' }}
                >
                  <div style={{ fontWeight: 700, fontSize: 14.5 }}>{m.label}</div>
                  <div style={{ fontSize: 12, color: LF.faint, marginTop: 4 }}>{m.photos.length}개 기종</div>
                </UiCard>
              ))}
            </div>
          </div>
        </>
      ) : (
        <>
          <PageHeader
            maxWidth={1024}
            onBack={() => setSelectedKey(null)}
            backLabel="제조사 목록"
            title={selectedManufacturer.label}
          />
          <div style={{ maxWidth: 1024, margin: '0 auto', padding: '14px 16px 0' }}>
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="기종명 검색 (예: VVVF, DY20 등)"
              style={{ marginBottom: 14 }}
            />

            <UiCard>
              {filteredPhotos.map((p, idx) => (
                <button
                  key={p.file}
                  onClick={() => setLightboxIndex(idx)}
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '14px 16px', textAlign: 'left', background: 'none', border: 0,
                    borderTop: idx ? `1px solid ${LF.border}` : 'none', cursor: 'pointer',
                    color: LF.text, fontSize: 14, fontWeight: 600,
                  }}
                >
                  <span>{p.label}</span>
                  <span style={{ color: LF.faint }}>›</span>
                </button>
              ))}
              {filteredPhotos.length === 0 && (
                <div style={{ textAlign: 'center', fontSize: 13.5, color: LF.faint, padding: '40px 16px' }}>
                  검색 결과가 없습니다.
                </div>
              )}
            </UiCard>
          </div>

          {/* 확대보기 (라이트박스) */}
          {lightboxIndex !== null && filteredPhotos[lightboxIndex] && (
            <div
              className="fixed inset-0 bg-black/80 z-50 flex flex-col items-center justify-center p-4"
              onClick={() => setLightboxIndex(null)}
            >
              <div
                className="text-white text-sm mb-2"
                onClick={(e) => e.stopPropagation()}
              >
                {filteredPhotos[lightboxIndex].label}
              </div>
              <img
                src={getImageSrc(selectedManufacturer.key, filteredPhotos[lightboxIndex].file)}
                alt={filteredPhotos[lightboxIndex].label}
                className="max-w-full max-h-[80vh] object-contain"
                onClick={(e) => e.stopPropagation()}
              />
              <div className="flex gap-4 mt-4" onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() =>
                    setLightboxIndex(
                      (lightboxIndex - 1 + filteredPhotos.length) % filteredPhotos.length
                    )
                  }
                  className="text-white text-2xl px-3"
                >
                  ‹
                </button>
                <button
                  onClick={() => setLightboxIndex(null)}
                  className="text-white text-sm border border-white rounded px-4 py-1"
                >
                  닫기
                </button>
                <button
                  onClick={() =>
                    setLightboxIndex((lightboxIndex + 1) % filteredPhotos.length)
                  }
                  className="text-white text-2xl px-3"
                >
                  ›
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <TabBar active="manual" />
    </div>
  );
}
