#requires -version 5.0
<#
  lf-docs-sched-co-fix.ps1  [lf-docs-sched-v6]
  1) A4 sign line: remove CEO name + seal -> company name only
  2) Company card: logo + company name / main phone / address inputs
  Only CompanyCard function + sign block replaced, CSS appended to schedule.css.
  Marker exists -> skip. Structure differs -> stop, nothing touched. tsc/build fail -> restore.
#>
param([string]$Root = 'C:\Users\porsh\liftfield-web', [switch]$NoBuild, [switch]$NoPush)
$ErrorActionPreference = 'Stop'
$U8 = New-Object System.Text.UTF8Encoding($false)
function Dec([string]$b) { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($b -replace '\s', ''))) }
function ReadT($p) { [System.IO.File]::ReadAllText($p, $U8) -replace "`r`n", "`n" }
function WriteT($p, $t) { [System.IO.File]::WriteAllText($p, $t, $U8) }
function Die($m) { Write-Host "[X] $m" -ForegroundColor Red; exit 1 }
Set-Location -LiteralPath $Root
$pre = ''; if (-not (Test-Path 'app\docs') -and (Test-Path 'src\app\docs')) { $pre = 'src\' }
$pagePath = $pre + 'app\docs\schedule\page.tsx'; $cssPath = $pre + 'app\docs\schedule\schedule.css'
if (-not (Test-Path $pagePath)) { Die "not found: $pagePath" }
if (-not (Test-Path $cssPath)) { Die "not found: $cssPath" }
$MARK = '[lf-docs-sched-v6]'

$NEWCARD = Dec @'
ZnVuY3Rpb24gQ29tcGFueUNhcmQoeyBjbywgc2V0Q28sIG5vdGlmeSB9OiB7IGNvOiBDb21wYW55
OyBzZXRDbzogKGM6IENvbXBhbnkpID0+IHZvaWQ7IG5vdGlmeTogKG06IHN0cmluZykgPT4gdm9p
ZCB9KSB7CiAgY29uc3QgcmVmID0gdXNlUmVmPEhUTUxJbnB1dEVsZW1lbnQ+KG51bGwpOwogIGNv
bnN0IFtkcmFnLCBzZXREcmFnXSA9IHVzZVN0YXRlKGZhbHNlKTsKICAvKiBbbGYtZG9jcy1zY2hl
ZC12Nl0g67Cc7ZaJIO2ajOyCrCDigJQg66Gc6rOgICsg7ZqM7IKs66qFIMK3IOyjvOyGjCDCtyDr
jIDtkZwg7KCE7ZmUICjrjIDtkZzsnpAgwrcg64+E7J6lIOyXhuydjCkgKi8KICBjb25zdCB0YWtl
ID0gYXN5bmMgKGZpbGVzOiBGaWxlTGlzdCB8IG51bGwpID0+IHsKICAgIGNvbnN0IGYgPSBBcnJh
eS5mcm9tKGZpbGVzIHx8IFtdKS5maW5kKCh4KSA9PiB4LnR5cGUuc3RhcnRzV2l0aCgnaW1hZ2Uv
JykpOwogICAgaWYgKCFmKSByZXR1cm47CiAgICB0cnkgeyBzZXRDbyh7IC4uLmNvLCBsb2dvOiBh
d2FpdCByZWFkTG9nbyhmKSB9KTsgbm90aWZ5KCfroZzqs6Drpbwg7KCA7J6l7ZaI7Iq164uI64uk
IMK3IOuqqOuToCDslYjrgrTrrLjsl5Ag65Ok7Ja06rCR64uI64ukLicpOyB9CiAgICBjYXRjaCAo
ZSkgeyBub3RpZnkoJ+ydtOuvuOyngOulvCDsnb3sp4Ag66q77ZaI7Iq164uI64ukLicpOyB9CiAg
fTsKICByZXR1cm4gKAogICAgPGRpdiBjbGFzc05hbWU9ImNhcmQgc2MtY28tY2FyZCI+CiAgICAg
IDxkaXYgY2xhc3NOYW1lPSJjYXJkLWgiPgogICAgICAgIDxoMz7rsJztlokg7ZqM7IKsPC9oMz4K
ICAgICAgICA8c3BhbiBjbGFzc05hbWU9ImhpbnQiPu2VnCDrsojrp4wg7J6F66Cl7ZWY66m0IOqz
hOyGjSDquLDslrXtlanri4jri6Qgwrcg7JWI64K066y4IOuouOumrOunkOqzvCDtlZjri6jsl5Ag
65Ok7Ja06rCR64uI64ukPC9zcGFuPgogICAgICA8L2Rpdj4KICAgICAgPGRpdiBjbGFzc05hbWU9
ImNhcmQtYiBzYy1jby1iIj4KICAgICAgICA8ZGl2IGNsYXNzTmFtZT17J3NjLWxvZ28tc2xvdCcg
KyAoZHJhZyA/ICcgZHJhZycgOiAnJykgKyAoY28ubG9nbyA/ICcgaGFzJyA6ICcnKX0KICAgICAg
ICAgIG9uQ2xpY2s9eygpID0+IHJlZi5jdXJyZW50Py5jbGljaygpfQogICAgICAgICAgb25EcmFn
T3Zlcj17KGUpID0+IHsgZS5wcmV2ZW50RGVmYXVsdCgpOyBzZXREcmFnKHRydWUpOyB9fQogICAg
ICAgICAgb25EcmFnTGVhdmU9eygpID0+IHNldERyYWcoZmFsc2UpfQogICAgICAgICAgb25Ecm9w
PXsoZSkgPT4geyBlLnByZXZlbnREZWZhdWx0KCk7IHNldERyYWcoZmFsc2UpOyB0YWtlKGUuZGF0
YVRyYW5zZmVyLmZpbGVzKTsgfX0+CiAgICAgICAgICB7Y28ubG9nbyA/IDxpbWcgc3JjPXtjby5s
b2dvfSBhbHQ9Iu2ajOyCrCDroZzqs6AiIC8+IDogKAogICAgICAgICAgICA8c3BhbiBjbGFzc05h
bWU9InBoIj48SWMgZD17SUMucGx1c30gc2l6ZT17MTh9IC8+PGI+7ZqM7IKsIOuhnOqzoDwvYj48
ZW0+UE5HIMK3IEpQRyDCtyBTVkc8YnIgLz7rgYzslrTrhpPquLAg6rCA64qlPC9lbT48L3NwYW4+
CiAgICAgICAgICApfQogICAgICAgICAgPGlucHV0IHJlZj17cmVmfSB0eXBlPSJmaWxlIiBhY2Nl
cHQ9ImltYWdlLyoiIGhpZGRlbiBvbkNoYW5nZT17KGUpID0+IHsgdGFrZShlLnRhcmdldC5maWxl
cyk7IGUudGFyZ2V0LnZhbHVlID0gJyc7IH19IC8+CiAgICAgICAgPC9kaXY+CiAgICAgICAge2Nv
LmxvZ28gJiYgKAogICAgICAgICAgPGRpdiBjbGFzc05hbWU9InNjLWxvZ28tYWN0Ij4KICAgICAg
ICAgICAgPGJ1dHRvbiBjbGFzc05hbWU9ImJ0biB0aW55IiBvbkNsaWNrPXsoKSA9PiByZWYuY3Vy
cmVudD8uY2xpY2soKX0+66Gc6rOgIOuwlOq+uOq4sDwvYnV0dG9uPgogICAgICAgICAgICA8YnV0
dG9uIGNsYXNzTmFtZT0iYnRuIHRpbnkgZGFuZ2VyIiBvbkNsaWNrPXsoKSA9PiBzZXRDbyh7IC4u
LmNvLCBsb2dvOiAnJyB9KX0+7KeA7Jqw6riwPC9idXR0b24+CiAgICAgICAgICA8L2Rpdj4KICAg
ICAgICApfQogICAgICAgIDxkaXYgY2xhc3NOYW1lPSJmZyBzYy1jby1mZyI+CiAgICAgICAgICA8
bGFiZWwgY2xhc3NOYW1lPSJmZCI+PHNwYW4gY2xhc3NOYW1lPSJmZC1sIj7tmozsgqzrqoU8L3Nw
YW4+CiAgICAgICAgICAgIDxpbnB1dCBjbGFzc05hbWU9ImZkLWkiIHZhbHVlPXtjby5uYW1lfSBv
bkNoYW5nZT17KGUpID0+IHNldENvKHsgLi4uY28sIG5hbWU6IGUudGFyZ2V0LnZhbHVlIH0pfSBw
bGFjZWhvbGRlcj0iKOyjvCnrpqztlITtirjtlYTrk5zsl5jrpqzrsqDsnbTthLAiIC8+PC9sYWJl
bD4KICAgICAgICAgIDxsYWJlbCBjbGFzc05hbWU9ImZkIj48c3BhbiBjbGFzc05hbWU9ImZkLWwi
PuuMgO2RnCDsoITtmZQ8L3NwYW4+CiAgICAgICAgICAgIDxpbnB1dCBjbGFzc05hbWU9ImZkLWki
IHZhbHVlPXtjby50ZWx9IG9uQ2hhbmdlPXsoZSkgPT4gc2V0Q28oeyAuLi5jbywgdGVsOiBlLnRh
cmdldC52YWx1ZSB9KX0gcGxhY2Vob2xkZXI9IjAyLTAwMC0wMDAwIiBpbnB1dE1vZGU9InRlbCIg
Lz48L2xhYmVsPgogICAgICAgICAgPGxhYmVsIGNsYXNzTmFtZT0iZmQgc2MtY28tYWRkciI+PHNw
YW4gY2xhc3NOYW1lPSJmZC1sIj7so7zshow8L3NwYW4+CiAgICAgICAgICAgIDxpbnB1dCBjbGFz
c05hbWU9ImZkLWkiIHZhbHVlPXtjby5hZGRyfSBvbkNoYW5nZT17KGUpID0+IHNldENvKHsgLi4u
Y28sIGFkZHI6IGUudGFyZ2V0LnZhbHVlIH0pfSBwbGFjZWhvbGRlcj0i7ISc7Jq47IucIOKXi+KX
i+q1rCDil4vil4vroZwgMDAiIC8+PC9sYWJlbD4KICAgICAgICA8L2Rpdj4KICAgICAgPC9kaXY+
CiAgICA8L2Rpdj4KICApOwp9Cg==
'@
$NEWCSS = Dec @'
Ci8qIFtsZi1kb2NzLXNjaGVkLXY2XSDrsJztlokg7ZqM7IKsIOKAlCDroZzqs6AgKyDtmozsgqzr
qoUgwrcg64yA7ZGcIOyghO2ZlCDCtyDso7zshowgLyDtlZjri6gg64yA7ZGc7J6QIMK3IOuPhOye
pSDsoJzqsbAgKi8KLnNjUm9vdCAuc2MtY28tYiB7ZGlzcGxheTogZ3JpZDsgZ3JpZC10ZW1wbGF0
ZS1jb2x1bW5zOiAxNjhweCBtaW5tYXgoMCwgMWZyKTsgZ2FwOiA4cHggMThweDsgYWxpZ24taXRl
bXM6IHN0YXJ0O30KLnNjUm9vdCAuc2MtY28tZmcge2dyaWQtY29sdW1uOiAyOyBncmlkLXJvdzog
MSAvIHNwYW4gMjsgZGlzcGxheTogZ3JpZDsgZ3JpZC10ZW1wbGF0ZS1jb2x1bW5zOiAxZnIgMWZy
OyBnYXA6IDEwcHggMTJweDt9Ci5zY1Jvb3QgLnNjLWNvLWZnIC5zYy1jby1hZGRyIHtncmlkLWNv
bHVtbjogMSAvIC0xO30KLnNjLXNpZ24gLnNjLXNpZ25ubSB7anVzdGlmeS1jb250ZW50OiBjZW50
ZXI7fQpAbWVkaWEgKG1heC13aWR0aDogODYwcHgpIHsKICAuc2NSb290IC5zYy1jby1iIHtncmlk
LXRlbXBsYXRlLWNvbHVtbnM6IDFmcjt9CiAgLnNjUm9vdCAuc2MtY28tZmcge2dyaWQtY29sdW1u
OiAxOyBncmlkLXJvdzogYXV0bzsgZ3JpZC10ZW1wbGF0ZS1jb2x1bW5zOiAxZnI7fQp9Cg==
'@

$origPage = ReadT $pagePath; $origCss = ReadT $cssPath
$src = $origPage; $css = $origCss

if ($src.Contains($MARK)) { Write-Host 'page.tsx already applied - skip' -ForegroundColor Gray }
else {
  # 1) sign line
  $reA = [regex]'\n[ \t]*<span className="sc-ceo">(?:(?!</div>)[\s\S])*?sc-seal-img[^\n]*\n[ \t]*</span>\n[ \t]*</span>'
  $reB = [regex]'\n[ \t]*\{co\.ceo && <span>[^<]*\{co\.ceo\}</span>\}\n[ \t]*<i className="seal">[^<]*</i>'
  $mA = $reA.Matches($src); $mB = $reB.Matches($src)
  if ($mA.Count -eq 1) { $src = $src.Remove($mA[0].Index, $mA[0].Length) }
  elseif ($mA.Count -eq 0 -and $mB.Count -eq 1) { $src = $src.Remove($mB[0].Index, $mB[0].Length) }
  else { Die 'sign block (sc-ceo) not found / not unique - nothing changed. Send a capture of the sc-sign part.' }
  Write-Host 'OK sign line: CEO name + seal removed' -ForegroundColor Green

  # 2) CompanyCard
  $reC = [regex]'function CompanyCard\([\s\S]*?\n\}\n'
  $mC = $reC.Matches($src)
  if ($mC.Count -ne 1) { Die 'function CompanyCard not found / not unique - nothing changed. Send a capture.' }
  $src = $src.Remove($mC[0].Index, $mC[0].Length).Insert($mC[0].Index, $NEWCARD)
  Write-Host 'OK CompanyCard: logo + name / tel / address' -ForegroundColor Green
}
if ($css.Contains($MARK)) { Write-Host 'schedule.css already applied - skip' -ForegroundColor Gray }
else { $css = $css + $NEWCSS; Write-Host 'OK schedule.css' -ForegroundColor Green }

$changed = ($src -ne $origPage) -or ($css -ne $origCss)
if ($src -ne $origPage) { WriteT $pagePath $src }
if ($css -ne $origCss) { WriteT $cssPath $css }
function Restore { WriteT $pagePath $origPage; WriteT $cssPath $origCss; Write-Host 'restored page.tsx / schedule.css' -ForegroundColor Yellow }
$ErrorActionPreference = 'Continue'
if ($changed) {
  npx tsc --noEmit; if ($LASTEXITCODE -ne 0) { Restore; Die 'tsc failed - restored' }
  if (-not $NoBuild) { npm run build; if ($LASTEXITCODE -ne 0) { Restore; Die 'build failed - restored' } }
}
git add -A -- . ':(exclude)*.bak'
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -m "docs: schedule - remove CEO/seal from sign line, company card = logo + name/tel/address" }
else { Write-Host 'nothing new to commit' -ForegroundColor Gray }
if (-not $NoPush) { git push }
Write-Host 'DONE  http://localhost:3000/docs/schedule' -ForegroundColor Cyan
