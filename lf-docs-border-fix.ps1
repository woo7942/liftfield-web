<#
  lf-docs-border-fix.ps1 — 사진철 1장 표 테두리 짤림 / 굵기 편차 수정
  Windows PowerShell 5.1 / PowerShell 7 모두에서 동작합니다.

  원인
    · table.doc-info 가 border-collapse: collapse + 1.2px
      → 맞닿은 선을 브라우저가 하나로 합치며 매번 다른 정수 픽셀로 반올림
    · html2canvas scale 1.7 배율에서 1.2 x 1.7 = 2.04px → 2px / 3px 로 갈림
    · 마지막 행 아래변 잘림, 오른쪽 세로선이 표 밖으로 튀어나옴

  하는 일
    1) docs.css 사본들에 수정 블록을 "덧붙임" (기존 규칙 유지 → 지우면 원복)
    2) lib/docs-pdf.ts 의 html2canvas scale 1.7 → 2.4   (-SkipScale 로 생략)
    3) npx tsc --noEmit
    4) git add / commit / push

  사용법
    cd C:\Users\porsh\liftfield-web
    powershell -ExecutionPolicy Bypass -File ".\lf-docs-border-fix.ps1"

  되돌리기
    docs.css 맨 아래 "LF-BORDER-FIX" 블록을 지우고 scale 을 1.7 로 되돌립니다.
    (수정된 각 파일 옆에 .bak 백업이 남습니다)
#>

param(
  [string]$Root = "C:\Users\porsh\liftfield-web",
  [switch]$SkipScale,
  [switch]$NoPush,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyyMMdd-HHmm"
$MARK  = "/* LF-BORDER-FIX */"

function Info($m) { Write-Host "     $m" -ForegroundColor Gray }
function Ok($m)   { Write-Host "[OK] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "[X]  $m" -ForegroundColor Red; exit 1 }

# 상대 경로 표시 — Windows PowerShell 5.1 에는 [IO.Path]::GetRelativePath 가 없음
function Rel($p) {
  $r = [string]$Root
  if ($p.StartsWith($r)) { return $p.Substring($r.Length).TrimStart('\', '/') }
  return $p
}

# UTF-8 BOM 없이 저장 (5.1 의 Set-Content -Encoding UTF8 은 BOM 을 붙임)
function SaveText($path, $text) {
  $enc = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($path, $text, $enc)
}

Write-Host ""
Write-Host "LiftField 사진철 테두리 수정" -ForegroundColor Cyan
Write-Host "대상: $Root"
if ($DryRun) { Write-Host "(미리보기 모드 - 파일을 변경하지 않습니다)" -ForegroundColor Yellow }
Write-Host ""

# ── 0) 경로 확인 ───────────────────────────────────────
if (-not (Test-Path $Root)) { Die "폴더가 없습니다: $Root  (-Root 로 경로를 지정하세요)" }
Set-Location $Root
if (-not (Test-Path "package.json")) { Die "package.json 이 없습니다. Next.js 프로젝트 루트에서 실행하세요." }

$prefix = ""
if (Test-Path (Join-Path $Root "src\app")) { $prefix = "src\"; Info "src/app 구조 감지 → src\ 아래도 함께 검사" }

# ── 1) docs.css 찾기 (node_modules 는 건드리지 않음) ───
Write-Host "1) docs.css 찾기" -ForegroundColor White
$searchRoots = @()
foreach ($d in @("app", "styles", "payload", "components")) {
  $p = Join-Path $Root $d
  if (Test-Path $p) { $searchRoots += $p }
}
if ($prefix -ne "") {
  foreach ($d in @("src\app", "src\styles")) {
    $p = Join-Path $Root $d
    if (Test-Path $p) { $searchRoots += $p }
  }
}

$targets = @()
foreach ($r in $searchRoots) {
  Get-ChildItem -Path $r -Recurse -Filter "docs.css" -File -ErrorAction SilentlyContinue |
    ForEach-Object { if ($targets -notcontains $_.FullName) { $targets += $_.FullName } }
}

if ($targets.Count -eq 0) {
  Die "docs.css 를 찾지 못했습니다. 각종서류가 설치된 프로젝트인지 확인하세요. (app\docs\docs.css)"
}

# 구조 검사 — 수정 대상 규칙이 하나도 없으면 아무것도 건드리지 않고 중단
$saneCount = 0
foreach ($t in $targets) {
  $probe = Get-Content -LiteralPath $t -Raw -Encoding UTF8
  if ($probe -match 'table\.doc-info') { $saneCount++ }
}
if ($saneCount -eq 0) {
  Die "docs.css 안에 table.doc-info 규칙이 없습니다. 구조가 예상과 다르므로 파일을 건드리지 않고 중단합니다."
}
foreach ($t in $targets) { Info (Rel $t) }

# ── 2) 수정 블록 ───────────────────────────────────────
$BLOCK = @'

/* LF-BORDER-FIX */
/* 사진철 1장 표 — 겹치는 테두리 제거(각 선을 한 번만 그림) + 정수 두께 1px */
/* 기존 규칙을 지우지 않고 뒤에서 덮어씁니다. 이 블록을 지우면 원래대로 돌아갑니다. */

.pg-cover table.doc-info {
  border-collapse: separate !important;
  border-spacing: 0 !important;
  border-top: 1px solid #17181b !important;
  border-left: 1px solid #17181b !important;
  border-right: 0 !important;
  border-bottom: 0 !important;
}
.pg-cover table.doc-info th,
.pg-cover table.doc-info td {
  border: 0 !important;
  border-right: 1px solid #17181b !important;
  border-bottom: 1px solid #17181b !important;
}

.pg-cover .doc-sign {
  border: 1px solid #17181b !important;
  box-sizing: border-box !important;
}
.pg-cover .doc-sign .lb {
  border: 0 !important;
  border-bottom: 1px solid #17181b !important;
}
.pg-cover .doc-sign .val {
  border: 0 !important;
}

/* 고장처리 보고서 표도 같은 방식으로 — 겹침 반올림 방지 */
.p3 table.doc-info {
  border-collapse: separate !important;
  border-spacing: 0 !important;
  border-top: 1px solid #17181b !important;
  border-left: 1px solid #17181b !important;
  border-right: 0 !important;
  border-bottom: 0 !important;
}
.p3 table.doc-info th,
.p3 table.doc-info td {
  border: 0 !important;
  border-right: 1px solid #17181b !important;
  border-bottom: 1px solid #17181b !important;
}
/* LF-BORDER-FIX-END */
'@

# ── 3) CSS 적용 ───────────────────────────────────────
Write-Host ""
Write-Host "2) CSS 적용" -ForegroundColor White
$applied = 0
foreach ($f in $targets) {
  $raw = Get-Content -LiteralPath $f -Raw -Encoding UTF8
  if ($null -eq $raw) { $raw = "" }

  if ($raw.Contains($MARK)) { Info ("이미 적용됨 — 건너뜀: " + (Rel $f)); continue }
  if ($raw -notmatch 'table\.doc-info') { Warn ("규칙 없음 — 건너뜀: " + (Rel $f)); continue }

  if ($DryRun) { Ok ("[미리보기] " + (Rel $f) + "  (+" + $BLOCK.Length + " bytes)"); $applied++; continue }

  Copy-Item -LiteralPath $f -Destination ($f + "." + $stamp + ".bak") -Force
  SaveText $f ($raw + $BLOCK)
  Ok (Rel $f)
  $applied++
}
if ($applied -eq 0) { Warn "새로 적용된 파일이 없습니다. (이미 적용되었거나 규칙이 없음)" }

# ── 4) PDF 해상도 ─────────────────────────────────────
Write-Host ""
Write-Host "3) PDF 해상도" -ForegroundColor White
if ($SkipScale) {
  Info "-SkipScale 지정 — CSS만 적용했습니다"
} else {
  $pdfFiles = @()
  foreach ($c in @("lib\docs-pdf.ts", "payload\lib\docs-pdf.ts", "src\lib\docs-pdf.ts")) {
    $p = Join-Path $Root ($prefix + $c)
    if ((Test-Path $p) -and ($pdfFiles -notcontains $p)) { $pdfFiles += $p }
  }
  if ($pdfFiles.Count -eq 0) { Warn "docs-pdf.ts 를 찾지 못했습니다 — CSS만 적용했습니다" }

  foreach ($p in $pdfFiles) {
    $s = Get-Content -LiteralPath $p -Raw -Encoding UTF8
    if ($s -match 'scale:\s*2\.4') { Info ("이미 2.4 — 건너뜀: " + (Rel $p)); continue }
    if ($s -match 'scale:\s*1\.7') {
      if ($DryRun) { Ok ("[미리보기] " + (Rel $p) + "  scale 1.7 -> 2.4"); continue }
      Copy-Item -LiteralPath $p -Destination ($p + "." + $stamp + ".bak") -Force
      SaveText $p ($s -replace 'scale:\s*1\.7', 'scale: 2.4')
      Ok ((Rel $p) + "  (scale 1.7 -> 2.4)")
    } else {
      Warn ("scale: 1.7 을 찾지 못했습니다 — 수동 확인: " + (Rel $p))
    }
  }
}

if ($DryRun) {
  Write-Host ""
  Write-Host "미리보기 종료 - 파일을 변경하지 않았습니다." -ForegroundColor Cyan
  Write-Host ""
  exit 0
}

# ── 5) 타입 검사 ──────────────────────────────────────
Write-Host ""
Write-Host "4) 타입 검사" -ForegroundColor White
if (Test-Path "node_modules\.bin\tsc.cmd") {
  $out  = npx tsc --noEmit 2>&1
  $errs = $out | Where-Object { $_ -match "error TS" }
  if ($errs) {
    Warn "타입 오류 (최대 15줄):"
    $errs | Select-Object -First 15 | ForEach-Object { Info $_ }
  } else { Ok "타입 오류 없음" }
} else { Info "tsc 없음 — 건너뜀" }

# ── 6) 커밋 / 푸시 ────────────────────────────────────
Write-Host ""
Write-Host "5) 커밋" -ForegroundColor White
git add -A
git commit -m "fix(docs): 사진철 1장 표 테두리 짤림/굵기 편차 — collapse->separate, 1.2px->1px, PDF scale 2.4" | Out-Null
if ($LASTEXITCODE -eq 0) { Ok "커밋 완료" } else { Warn "변경 사항 없음 또는 커밋 실패" }

if ($NoPush) { Info "푸시 생략 (-NoPush)" }
else {
  git push
  if ($LASTEXITCODE -eq 0) { Ok "푸시 완료" } else { Warn "푸시 실패 — 원격/브랜치를 확인하세요" }
}

Write-Host ""
Write-Host "완료. 개발 서버를 다시 시작하고 사진철 1건을 PDF로 저장해 확인하세요." -ForegroundColor Cyan
Write-Host "  npm run dev   ->   http://localhost:3000/docs" -ForegroundColor White
Write-Host ""
