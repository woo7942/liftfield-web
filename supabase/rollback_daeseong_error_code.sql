-- 되돌리기: 대성 KJD-100/200 에러코드 66행 삭제 (2027-01-02 투입 · #41902)
-- 기대 결과: DELETE 66 (다른 제조사 행은 건드리지 않음)
DELETE FROM public.error_code_book
 WHERE maker = '대성'
   AND source_file = '대성 에러코드.pdf';
-- 확인: SELECT maker, count(*) FROM public.error_code_book GROUP BY maker;  → 대성 0행 · 총 2,670행 복귀
