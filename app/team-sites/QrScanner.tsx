'use client';

// 법정 승강기 QR 스캔 오버레이
//  · 우선: getUserMedia(뒤쪽 카메라) + BarcodeDetector({ formats: ['qr_code'] }) 실시간 인식
//  · 폴백: <input type="file" accept="image/*" capture="environment"> 로 QR 사진 촬영·선택 → BarcodeDetector.detect(이미지)
//    (피클 앱 WebView 처럼 getUserMedia 가 막히는 환경 대응 — BarcodeDetector 가 없는 브라우저는 번호 직접 입력 안내)
// 인식된 문자열은 parseQrElevatorNo(lib/teamSitesRegister.ts)로 7자리 번호만 뽑아 onDetected 로 넘긴다.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { parseQrElevatorNo } from '@/lib/teamSitesRegister';
import { useBackClose } from '@/lib/useBackClose';

type ScanMode = 'starting' | 'camera' | 'fallback' | 'unsupported';

interface Props {
  onClose: () => void;
  onDetected: (plainNo: string) => void;
}

function QrIcon({ size = 54 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1.2" />
      <rect x="14" y="3" width="7" height="7" rx="1.2" />
      <rect x="3" y="14" width="7" height="7" rx="1.2" />
      <path d="M14 14h3v3h-3zM20 14v1M20 18v3h-3M14 20h1" />
    </svg>
  );
}

function CamIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z" />
      <circle cx="12" cy="13" r="3.2" />
    </svg>
  );
}

export default function QrScanner({ onClose, onDetected }: Props) {
  // 모바일 뒤로가기: QR 스캐너만 닫힌다(아래 등록/수정 모달은 유지)
  useBackClose(true, onClose);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const doneRef = useRef(false);
  const onDetectedRef = useRef(onDetected);
  useEffect(() => { onDetectedRef.current = onDetected; }, [onDetected]);

  const [mode, setMode] = useState<ScanMode>('starting');
  const [message, setMessage] = useState('QR 스티커를 카메라에 비춰 주세요.');
  const [decoding, setDecoding] = useState(false);

  const stopCamera = useCallback(() => {
    const s = streamRef.current;
    if (s) {
      s.getTracks().forEach((t) => { try { t.stop(); } catch { /* noop */ } });
    }
    streamRef.current = null;
    const v = videoRef.current;
    if (v) { try { v.srcObject = null; } catch { /* noop */ } }
  }, []);

  const acceptText = useCallback((raw: string) => {
    if (doneRef.current) return;
    const no = parseQrElevatorNo(raw);
    if (!no) {
      setMessage('QR에서 승강기 번호(7자리)를 찾지 못했어요. 승강기 스티커의 QR인지 확인하고 다시 찍어 주세요.');
      return;
    }
    doneRef.current = true;
    stopCamera();
    onDetectedRef.current(no);
  }, [stopCamera]);

  // 열릴 때 카메라 시작 → BarcodeDetector 루프
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    doneRef.current = false;

    (async () => {
      const w = window as any;
      const BD = w.BarcodeDetector;
      const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

      if (!md || typeof md.getUserMedia !== 'function') {
        setMode('fallback');
        setMessage('이 환경에서는 카메라를 바로 열 수 없어요. 아래 버튼으로 QR 사진을 찍거나 골라 주세요.');
        return;
      }

      let stream: MediaStream | null = null;
      try {
        stream = await md.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      } catch {
        if (cancelled) return;
        setMode('fallback');
        setMessage('카메라를 열 수 없어요(권한 거부 또는 카메라 없음). 아래 버튼으로 QR 사진을 찍거나 골라 주세요.');
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* noop */ } });
        return;
      }
      streamRef.current = stream;
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        try { await v.play(); } catch { /* 자동재생이 막혀도 detect 는 계속 시도 */ }
      }

      if (!BD) {
        stopCamera();
        setMode('unsupported');
        setMessage('이 브라우저는 실시간 QR 인식을 지원하지 않아요. 아래 버튼으로 QR 사진을 찍어 주세요.');
        return;
      }
      let detector: any;
      try {
        detector = new BD({ formats: ['qr_code'] });
      } catch {
        stopCamera();
        setMode('unsupported');
        setMessage('이 브라우저는 실시간 QR 인식을 지원하지 않아요. 아래 버튼으로 QR 사진을 찍어 주세요.');
        return;
      }
      if (cancelled) return;

      setMode('camera');
      setMessage('QR 스티커를 카메라에 비춰 주세요. 번호를 읽으면 자동으로 조회돼요.');

      const tick = async () => {
        if (cancelled || doneRef.current) return;
        const vv = videoRef.current;
        if (vv && vv.readyState >= 2 && vv.videoWidth > 0) {
          try {
            const codes = await detector.detect(vv);
            const hit = (codes || []).find((c: any) => c && typeof c.rawValue === 'string' && c.rawValue);
            if (hit) {
              acceptText(hit.rawValue);
              if (doneRef.current) return;
            }
          } catch { /* 프레임 판독 실패는 무시하고 다음 프레임 */ }
        }
        if (!cancelled && !doneRef.current) timer = setTimeout(tick, 300);
      };
      timer = setTimeout(tick, 300);
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      stopCamera();
    };
  }, [acceptText, stopCamera]);

  // 사진 촬영·선택 폴백 → BarcodeDetector.detect(이미지)
  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || doneRef.current) return;
    const w = window as any;
    const BD = w.BarcodeDetector;
    if (!BD) {
      setMessage('이 브라우저에서는 사진 속 QR을 해석할 수 없어요. 승강기 번호를 직접 입력해 주세요.');
      return;
    }
    setDecoding(true);
    try {
      let source: any = null;
      if (typeof createImageBitmap === 'function') {
        source = await createImageBitmap(file);
      }
      if (!source) {
        source = await new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = rej;
          img.src = URL.createObjectURL(file);
        });
      }
      const detector = new BD({ formats: ['qr_code'] });
      const codes = await detector.detect(source);
      setDecoding(false);
      const hit = (codes || []).find((c: any) => c && typeof c.rawValue === 'string' && c.rawValue);
      if (hit) acceptText(hit.rawValue);
      else setMessage('사진에서 QR을 찾지 못했어요. QR이 크게 보이도록 가까이서 다시 찍어 주세요.');
    } catch {
      setDecoding(false);
      setMessage('사진을 읽지 못했어요. 다시 시도해 주세요.');
    }
  };

  return (
    <div className="lf-tsm-qr-ov" role="dialog" aria-modal="true" aria-labelledby="lf-tsm-qr-title">
      <div className="lf-tsm-qr-box">
        <header className="lf-tsm-qr-head">
          <h3 className="lf-tsm-qr-title" id="lf-tsm-qr-title">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.2" /><rect x="14" y="3" width="7" height="7" rx="1.2" /><rect x="3" y="14" width="7" height="7" rx="1.2" /><path d="M14 14h3v3h-3zM20 14v1M20 18v3h-3M14 20h1" /></svg>
            QR 스캔
          </h3>
          <button type="button" className="lf-tsm-qr-x" onClick={onClose} aria-label="QR 스캔 닫기">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>

        <div className="lf-tsm-qr-stage">
          <video ref={videoRef} className="lf-tsm-qr-video" playsInline muted autoPlay />
          {mode !== 'camera' && (
            <div className="lf-tsm-qr-ph" aria-hidden="true">
              {mode === 'starting' ? <span>카메라 준비 중…</span> : <QrIcon size={46} />}
            </div>
          )}
          {mode === 'camera' && <div className="lf-tsm-qr-frame" aria-hidden="true" />}
        </div>

        <p className="lf-tsm-qr-msg" role="status">{message}</p>

        <label className={`lf-tsm-qr-pick${decoding ? ' off' : ''}`}>
          <CamIcon />{decoding ? '사진 읽는 중…' : 'QR 사진 찍기 / 사진 선택'}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="lf-tsm-qr-file"
            aria-label="QR 사진 촬영 또는 선택"
            onChange={onFileChange}
          />
        </label>
        <p className="lf-tsm-qr-tip">카메라가 안 열리면 위 버튼으로 승강기 QR 스티커를 사진 찍어 주세요. 번호를 직접 입력해도 됩니다.</p>

        <button type="button" className="lf-tsm-qr-close" onClick={onClose}>닫기</button>
      </div>
    </div>
  );
}
