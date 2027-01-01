LiftField — 현장 경비 영수증 무료 OCR 자산 (브라우저 안에서만 처리)
====================================================================

이 폴더는 /expense 화면에서만, 영수증 사진을 고르거나 '영수증 자동 스캔'을 누를 때만 내려받습니다.
영수증 사진과 글자는 외부 서버로 전송되지 않으며, 이 파일들은 우리 도메인에서 정적 파일로만 제공됩니다.

- worker.min.js .................. tesseract.js 7.0.0 (Apache-2.0) · dist/worker.min.js
- core/tesseract-core-*-lstm.wasm.js
                                  tesseract.js-core 7.0.0 (Apache-2.0) · LSTM 전용 WASM 빌드 3종
                                  (relaxed SIMD · SIMD · 기본 — 브라우저가 지원하는 것 하나만 실행 시 선택)
- lang/kor.traineddata.gz ........ @tesseract.js-data/kor 4.0.0_best_int (tessdata, Apache-2.0)
                                  한국어 + 숫자·라틴 문자 LSTM 모델 (gzip)

라이선스 원문: https://github.com/naptha/tesseract.js (Apache-2.0) · https://github.com/tesseract-ocr/tessdata (Apache-2.0)
