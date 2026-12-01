#requires -version 5.0
<#
  lf-opinion-a4v2-fix.ps1
  LiftField - opinion sheet A4 output: richer top section, larger text, opinion box half size,
  blocks re-ordered.

  USAGE
    cd C:\Users\porsh\liftfield-web
    powershell -ExecutionPolicy Bypass -File ".\lf-opinion-a4v2-fix.ps1"

  WHAT IT CHANGES (only these parts)
    app/docs/opinion/page.tsx     function OpinionSheet(...) only (A4 print/PDF layout)
                                  - meta table 2 rows -> 3 rows (type, location, author added)
                                  - service-life bar, part overview, risk factors added
                                  - check table: full width, OK / Caution / Bad columns
                                  - opinion box: about half the old height
                                  - all A4 text about 1-2px larger
    app/docs/opinion/opinion.css  appends one [lf-opinion-a4v2] block
    Input screen, saved list, PDF export code: untouched.

  RULES
    - needs [lf-opinion-pro] already applied (run lf-opinion-pro-fix.ps1 first)
    - marker [lf-opinion-a4v2] present -> skip writes, only build/commit check
    - OpinionSheet not found in the expected shape -> stop without touching files
    - tsc or build fails -> restore *.bak and stop
    - git add / commit / push at the end

  OPTIONS
    -Root "C:\other\path"   project folder (default C:\Users\porsh\liftfield-web)
    -NoBuild               typecheck only
    -NoPush                commit only

  Pure ASCII on purpose (PS 5.1 reads BOM-less .ps1 as ANSI). Korean lives in base64.
#>

[CmdletBinding()]
param(
  [string]$Root = 'C:\Users\porsh\liftfield-web',
  [switch]$NoBuild,
  [switch]$NoPush
)

$ErrorActionPreference = 'Stop'
$sep = [System.IO.Path]::DirectorySeparatorChar

function Info($m) { Write-Host ('     ' + $m) -ForegroundColor Gray }
function Ok($m)   { Write-Host ('  OK ' + $m) -ForegroundColor Green }
function Warn($m) { Write-Host ('  !  ' + $m) -ForegroundColor Yellow }
function Die($m)  { Write-Host ('[X]  ' + $m) -ForegroundColor Red; exit 1 }

$U8 = New-Object System.Text.UTF8Encoding($false)
function K([string]$b64) {
  $clean = ($b64 -replace '\s', '')
  return [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($clean))
}
function ReadText($p) { [System.IO.File]::ReadAllText($p, $U8) }
function WriteText($p, $t) { [System.IO.File]::WriteAllText($p, $t, $U8) }

function Invoke-Native([string]$exe, [string[]]$argv) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $out = & $exe @argv 2>&1 | ForEach-Object { Write-Host ('     ' + $_) -ForegroundColor DarkGray; $_ }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  [pscustomobject]@{ Code = $code; Text = ($out -join "`n") }
}

$M_TITLE = K @'
TGlmdEZpZWxkIOKAlCDshozqsqzshJwgQTQg7Lac66Cl66y8OiDsnITsqr0g7KCV67O0IOuztOqw
lSDCtyDquIDsnpAg7YKk7JuAIMK3IOyGjOqyrCDsubgg7KCI67CY
'@
$M_NOROOT = K @'
7Y+0642U66W8IOywvuydhCDsiJgg7JeG7Iq164uI64ukOiA=
'@
$M_NOPAGE = K @'
YXBwL2RvY3Mvb3Bpbmlvbi9wYWdlLnRzeCDqsIAg7JeG7Iq164uI64ukLiDshozqsqzshJwg7ISk
7LmY66W8IOuovOyggCDtlbQg7KO87IS47JqULg==
'@
$M_NOCSS = K @'
YXBwL2RvY3Mvb3Bpbmlvbi9vcGluaW9uLmNzcyDqsIAg7JeG7Iq164uI64ukLg==
'@
$M_NOPRO = K @'
bGYtb3Bpbmlvbi1wcm8tZml4LnBzMSDsnbQg7JWE7KeBIOyggeyaqeuQmOyngCDslYrslZjsirXr
i4jri6QuIOq3uCDsiqTtgazrpr3tirjrpbwg66i87KCAIOyLpO2Wie2VtCDso7zshLjsmpQu
'@
$M_SHAPE = K @'
cGFnZS50c3gg6rWs7KGw6rCAIOyYiOyDgeqzvCDri6TrpoXri4jri6QuIO2MjOydvOydhCDqsbTr
k5zrpqzsp4Ag7JWK6rOgIOykkeuLqO2VqeuLiOuLpC4g64uk7J2MIOu2gOu2hOydhCDsuqHsspjt
lbQg67O064K0IOyjvOyEuOyalDog
'@
$M_DONE_ALREADY = K @'
7J2066+4IOyggeyaqeuQmOyWtCDsnojsirXri4jri6Qg4oCUIO2MjOydvCDsk7DquLDrpbwg6rG0
64SI65uw6rOgIOu5jOuTnC/su6TrsIvrp4wg7ZmV7J247ZWp64uI64ukLg==
'@
$M_STEP1 = K @'
MSkgQTQg7IaM6rKs7IScIOq1kOyytCAoT3BpbmlvblNoZWV0IMK3IG9waW5pb24uY3NzKQ==
'@
$M_STEP2 = K @'
Mikg7YOA7J6FIOqygOyCrCAgKG5weCB0c2MgLS1ub0VtaXQp
'@
$M_STEP3 = K @'
Mykg67mM65OcICAobnBtIHJ1biBidWlsZCk=
'@
$M_STEP4 = K @'
NCkgR2l0IOyggOyepSAvIOuwsO2PrA==
'@
$M_PAGEOK = K @'
T3BpbmlvblNoZWV0IOq1kOyytCDigJQg7KCV67O0IDPspIQgwrcg7IKs7JqpIOyXsOyImCDCtyDr
toDtkogg6rCc7JqUIMK3IOygkOqygO2RnCDCtyDsnITtl5gg7JqU7J24IMK3IOyGjOqyrCDsubgg
7LaV7IaM
'@
$M_CSSOK = K @'
7Iqk7YOA7J28IOy2lOqwgCDigJQgW2xmLW9waW5pb24tYTR2Ml0g67iU66Gd
'@
$M_BAK = K @'
67Cx7JeFOiA=
'@
$M_ROLL = K @'
65CY64+M66a8OiA=
'@
$M_TSCOK = K @'
7YOA7J6FIOqygOyCrCDthrXqs7w=
'@
$M_TSCFAIL = K @'
7YOA7J6FIOqygOyCrOyXkOyEnCDsmKTrpZjqsIAg64Ks7Iq164uI64ukLiDrsJTqvrwg7YyM7J28
7J2AIOybkOuemOuMgOuhnCDrkJjrj4zroLjsirXri4jri6QuIOychCDsmKTrpZjrpbwg7Lqh7LKY
7ZW0IOuztOuCtCDso7zshLjsmpQu
'@
$M_BUILDOK = K @'
67mM65OcIOyEseqztQ==
'@
$M_BUILDFL = K @'
67mM65Oc7JeQ7IScIOyYpOulmOqwgCDrgqzsirXri4jri6QuIOuwlOq+vCDtjIzsnbzsnYAg7JuQ
656Y64yA66GcIOuQmOuPjOuguOyKteuLiOuLpC4g7JyEIOyYpOulmOulvCDsuqHsspjtlbQg67O0
64K0IOyjvOyEuOyalC4=
'@
$M_NOCHG = K @'
7Luk67CL7ZWgIOuzgOqyvSDsl4bsnYw=
'@
$M_COMMITOK = K @'
7Luk67CLIOyZhOujjA==
'@
$M_COMMITNG = K @'
7Luk67CLIOyLpO2MqA==
'@
$M_PUSHOK = K @'
7ZG47IucIOyZhOujjCDigJQg67Cw7Y+s6rCAIOyLnOyekeuQqeuLiOuLpA==
'@
$M_PUSHNG = K @'
7ZG47IucIOyLpO2MqCAo7JuQ6rKpIOyggOyepeyGjCDsnbjspp3snYQg7ZmV7J247ZW0IOyjvOyE
uOyalCk=
'@
$M_COMMITMSG = K @'
ZmVhdDog7IaM6rKs7IScIEE0IOKAlCDsnITsqr0g7KCV67O0IOuztOqwlSwg6riA7J6QIO2CpOyb
gCwg7IaM6rKsIOy5uCDsoIjrsJg=
'@
$M_FIN1 = K @'
7IaM6rKs7IScIOKGkiBbUERGIOy2nOugpV0g7Jy866GcIOyDiCBBNCDrqqjslpHsnYQg7ZmV7J24
7ZWY7IS47JqULg==
'@
$M_FIN2 = K @'
7JyE7Kq9OiDtmITsnqUv67aA7ZKIIOygleuztCAz7KSEIMK3IOyCrOyaqSDsl7DsiJgg66eJ64yA
IMK3IOu2gO2SiCDqsJzsmpQgwrcg7KCQ6rKAIOqysOqzvCjslpHtmLgv7KO87J2YL+u2iOufiSDs
ubgpIMK3IOq1kOyytCDquLDspIAgfCDsnITtl5gg7JqU7J24
'@
$M_FIN3 = K @'
7JWE656Y7Kq9OiDsgqzsp4QgMuyepSDihpIg7IaM6rKsKOydtOyghOydmCDsoIjrsJgpIOKGkiDq
soDsgqzquLDspIAg4oaSIOyEnOuqhQ==
'@

$NEW_BLOCK = K @'
Lyog4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSAIFtsZi1vcGluaW9uLWE0djJdIEE0IOyGjOqy
rOyEnCDigJQg7JyE7Kq9IOygleuztCDrs7TqsJUgwrcg6riA7J6QIO2CpOybgCDCtyDshozqsqwg
7Lm4IOygiOuwmCDilIDilIDilIDilIDilIDilIDilIDilIDilIAgKi8KZnVuY3Rpb24gT3Bpbmlv
blNoZWV0KHsgcCwgcGhvdG9zLCBub3RlLCBoZWFkIH06IGFueSkgewogIGNvbnN0IHNob3RzID0g
U0hPVF9MQUJFTFMubWFwKChzLCBpKSA9PiAoeyBsYWJlbDogcy50LCBoaW50OiBzLmgsIHNyYzog
cGhvdG9zW3AuaWQgKyAnLScgKyBpXSB8fCAnJyB9KSk7CiAgY29uc3QgZXY6IEV2YWwgPSB7IC4u
LkVNUFRZX0VWQUwsIC4uLigoaGVhZCAmJiBoZWFkLmV2KSB8fCBsb2FkRXZhbChwLmlkKSkgfTsK
ICBldi5jaGVja3MgPSBldi5jaGVja3MgfHwge307IGV2LnJlcGwgPSBldi5yZXBsIHx8IHt9Owog
IGNvbnN0IGtpbmRLZXkgPSBwLmtpbmQgPT09ICdlJyA/ICdlbGV2YXRvcicgOiAnZXNjYWxhdG9y
JzsKICBjb25zdCBsaWZlID0gbGlmZU9mKGV2LnllYXIsIHAuY3ljbGUpOwogIGNvbnN0IHYgPSBW
RVJESUNUUy5maW5kKCh4KSA9PiB4LmsgPT09IGV2LnZlcmRpY3QpOwogIGNvbnN0IGNoZWNrczog
c3RyaW5nW10gPSAocC5jaGVjayB8fCBbXSkuc2xpY2UoMCwgOCk7CiAgY29uc3QgcmVwbHM6IHN0
cmluZ1tdID0gKHAucmVwbCB8fCBbXSkuc2xpY2UoMCwgNSk7CiAgY29uc3Qgcmlza3M6IHN0cmlu
Z1tdID0gKHAucmlzayB8fCBbXSkuc2xpY2UoMCwgNCk7CiAgY29uc3QgY250OiBSZWNvcmQ8c3Ry
aW5nLCBudW1iZXI+ID0geyBnOiAwLCBjOiAwLCBiOiAwIH07CiAgY2hlY2tzLmZvckVhY2goKGMp
ID0+IHsgY29uc3QgayA9IGV2LmNoZWNrc1tjXTsgaWYgKGsgJiYgY250W2tdICE9PSB1bmRlZmlu
ZWQpIGNudFtrXSArPSAxOyB9KTsKICBjb25zdCB1bmNoZWNrZWQgPSBjaGVja3MubGVuZ3RoIC0g
Y250LmcgLSBjbnQuYyAtIGNudC5iOwogIGNvbnN0IGhpdE4gPSByZXBscy5maWx0ZXIoKHIpID0+
IGV2LnJlcGxbcl0pLmxlbmd0aDsKICBjb25zdCB3aGVyZSA9IFtoZWFkLmRvbmcgJiYgaGVhZC5k
b25nICsgJ+uPmScsIGhlYWQuaG8gJiYgaGVhZC5obyArICftmLjquLAnXS5maWx0ZXIoQm9vbGVh
bikuam9pbignICcpIHx8ICfigJQnOwogIGNvbnN0IGRvY05vID0gU3RyaW5nKGhlYWQuZGF0ZSB8
fCB0b2RheVN0cigpKS5yZXBsYWNlKC8tL2csICcnKSArICctJyArIChwLmlkIHx8ICcnKS50b1Vw
cGVyQ2FzZSgpOwoKICByZXR1cm4gKAogICAgPGRpdiBjbGFzc05hbWU9ImRvYy1wYWdld3JhcCIg
ZGF0YS1vcGluaW9uPXtwLmlkfT4KICAgICAgPGRpdiBjbGFzc05hbWU9ImRvYy1wYWdlIG9wLXBh
Z2Ugb3A1cCBvcHYyIj4KICAgICAgICA8ZGl2IGNsYXNzTmFtZT0iZG9jLWZyYW1lIj4KICAgICAg
ICAgIDxkaXYgY2xhc3NOYW1lPSJvcC1pbiI+CiAgICAgICAgICAgIDxkaXYgY2xhc3NOYW1lPSJw
LXRvcCI+CiAgICAgICAgICAgICAgPHNwYW4+TElGVEZJRUxEIMK3IOyKueqwleq4sCDsnKDsp4Dq
tIDrpqw8L3NwYW4+CiAgICAgICAgICAgICAgPHNwYW4+Tm8uIHtkb2NOb308L3NwYW4+CiAgICAg
ICAgICAgIDwvZGl2PgoKICAgICAgICAgICAgPGRpdiBjbGFzc05hbWU9InAtaGQiPgogICAgICAg
ICAgICAgIDxkaXY+CiAgICAgICAgICAgICAgICA8ZGl2IGNsYXNzTmFtZT0icC1raWNrIj7rtoDt
kogg6rWQ7LK0IOyGjOqyrOyEnCA8ZW0+UEFSVCBPUElOSU9OPC9lbT48L2Rpdj4KICAgICAgICAg
ICAgICAgIDxoMT57cC5rcn08L2gxPgogICAgICAgICAgICAgICAgPGRpdiBjbGFzc05hbWU9InAt
ZW4iPntwLmVufSDCtyB7S0lORFtraW5kS2V5XS5sYWJlbH0gwrcge3Auc2VjIHx8ICfigJQnfTwv
ZGl2PgogICAgICAgICAgICAgIDwvZGl2PgogICAgICAgICAgICAgIDxkaXYgY2xhc3NOYW1lPXsn
cC12ZXJkICcgKyAodiA/IHYuayA6ICdub25lJyl9PgogICAgICAgICAgICAgICAgPHNwYW4+7KKF
7ZWpIO2MkOyglTwvc3Bhbj4KICAgICAgICAgICAgICAgIDxiPnt2ID8gdi50IDogJ+uvuO2MkOyg
lSd9PC9iPgogICAgICAgICAgICAgICAgPGVtPntldi53aGVuID8gJ+yhsOy5mCAnICsgZXYud2hl
biA6IHYgPyB2LmQgOiAn4oCUJ308L2VtPgogICAgICAgICAgICAgIDwvZGl2PgogICAgICAgICAg
ICA8L2Rpdj4KCiAgICAgICAgICAgIDx0YWJsZSBjbGFzc05hbWU9InYyLW1ldGEiPgogICAgICAg
ICAgICAgIDx0Ym9keT4KICAgICAgICAgICAgICAgIDx0cj4KICAgICAgICAgICAgICAgICAgPHRo
Pu2YhOyepTwvdGg+PHRkPntoZWFkLnNpdGUgfHwgJ+KAlCd9PC90ZD4KICAgICAgICAgICAgICAg
ICAgPHRoPuuPmSAvIO2YuOq4sDwvdGg+PHRkPnt3aGVyZX08L3RkPgogICAgICAgICAgICAgICAg
ICA8dGg+7J6R7ISx7J28PC90aD48dGQ+e2hlYWQuZGF0ZSB8fCB0b2RheVN0cigpfTwvdGQ+CiAg
ICAgICAgICAgICAgICA8L3RyPgogICAgICAgICAgICAgICAgPHRyPgogICAgICAgICAgICAgICAg
ICA8dGg+6riw7KKFPC90aD48dGQ+e0tJTkRba2luZEtleV0ubGFiZWx9PC90ZD4KICAgICAgICAg
ICAgICAgICAgPHRoPuyEpOy5mCDsnITsuZg8L3RoPjx0ZD57cC5zZWMgfHwgJ+KAlCd9PC90ZD4K
ICAgICAgICAgICAgICAgICAgPHRoPuyekeyEseyekDwvdGg+PHRkPntoZWFkLmF1dGhvciB8fCAn
4oCUJ308L3RkPgogICAgICAgICAgICAgICAgPC90cj4KICAgICAgICAgICAgICAgIDx0cj4KICAg
ICAgICAgICAgICAgICAgPHRoPuuqqOuNuCDCtyDtkojrsog8L3RoPjx0ZD57ZXYubW9kZWwgfHwg
J+KAlCd9PC90ZD4KICAgICAgICAgICAgICAgICAgPHRoPuyEpOy5mCAvIOyCrOyaqTwvdGg+PHRk
Pntldi55ZWFyID8gZXYueWVhciArICfrhYQnIDogJ+KAlCd9e2xpZmUgPyAnIC8gJyArIGxpZmUu
dXNlZCArICfrhYTsp7gnIDogJyd9PC90ZD4KICAgICAgICAgICAgICAgICAgPHRoPuq1kOyytCDq
tozqs6A8L3RoPjx0ZD57cC5jeWNsZSB8fCAn4oCUJ308L3RkPgogICAgICAgICAgICAgICAgPC90
cj4KICAgICAgICAgICAgICA8L3Rib2R5PgogICAgICAgICAgICA8L3RhYmxlPgoKICAgICAgICAg
ICAge2xpZmUgJiYgKAogICAgICAgICAgICAgIDxkaXYgY2xhc3NOYW1lPXsndjItbGlmZSAnICsg
bGlmZS5zdH0+CiAgICAgICAgICAgICAgICA8c3BhbiBjbGFzc05hbWU9ImxiIj7sgqzsmqkg7Jew
7IiYPC9zcGFuPgogICAgICAgICAgICAgICAgPGRpdiBjbGFzc05hbWU9ImJhciI+CiAgICAgICAg
ICAgICAgICAgIDxpIGNsYXNzTmFtZT0iYmFuZCIgc3R5bGU9e3sgbGVmdDogbGlmZS5sb1BjdCAr
ICclJywgd2lkdGg6IE1hdGgubWF4KDEsIGxpZmUuaGlQY3QgLSBsaWZlLmxvUGN0KSArICclJyB9
fSAvPgogICAgICAgICAgICAgICAgICA8aSBjbGFzc05hbWU9ImZpbGwiIHN0eWxlPXt7IHdpZHRo
OiBsaWZlLnBjdCArICclJyB9fSAvPgogICAgICAgICAgICAgICAgPC9kaXY+CiAgICAgICAgICAg
ICAgICA8Yj57bGlmZS51c2VkfeuFhCDCtyB7bGlmZVRleHQobGlmZS5zdCl9PC9iPgogICAgICAg
ICAgICAgIDwvZGl2PgogICAgICAgICAgICApfQoKICAgICAgICAgICAge3AuZnVuYyAmJiAoCiAg
ICAgICAgICAgICAgPGRpdiBjbGFzc05hbWU9InYyLWJsayI+CiAgICAgICAgICAgICAgICA8aDM+
67aA7ZKIIOqwnOyalDwvaDM+CiAgICAgICAgICAgICAgICA8cCBjbGFzc05hbWU9InYyLWZ1bmMi
PntwLmZ1bmN9PC9wPgogICAgICAgICAgICAgIDwvZGl2PgogICAgICAgICAgICApfQoKICAgICAg
ICAgICAgPGRpdiBjbGFzc05hbWU9InYyLWJsayI+CiAgICAgICAgICAgICAgPGgzPgogICAgICAg
ICAgICAgICAg7KCQ6rKAIOqysOqzvAogICAgICAgICAgICAgICAgPHNwYW4gY2xhc3NOYW1lPSJ2
Mi1zdW0iPgogICAgICAgICAgICAgICAgICDslpHtmLggPGIgY2xhc3NOYW1lPSJnIj57Y250Lmd9
PC9iPiDCtyDso7zsnZggPGIgY2xhc3NOYW1lPSJjIj57Y250LmN9PC9iPiDCtyDrtojrn4kgPGIg
Y2xhc3NOYW1lPSJiIj57Y250LmJ9PC9iPgogICAgICAgICAgICAgICAgICB7dW5jaGVja2VkID4g
MCA/ICcgwrcg66+47KCQ6rKAICcgKyB1bmNoZWNrZWQgOiAnJ30KICAgICAgICAgICAgICAgIDwv
c3Bhbj4KICAgICAgICAgICAgICA8L2gzPgogICAgICAgICAgICAgIHtjaGVja3MubGVuZ3RoID4g
MCA/ICgKICAgICAgICAgICAgICAgIDx0YWJsZSBjbGFzc05hbWU9InYyLWNoayI+CiAgICAgICAg
ICAgICAgICAgIDx0aGVhZD4KICAgICAgICAgICAgICAgICAgICA8dHI+PHRoPk5vPC90aD48dGg+
7KCQ6rKAIO2VreuqqTwvdGg+PHRoPuyWke2YuDwvdGg+PHRoPuyjvOydmDwvdGg+PHRoPuu2iOuf
iTwvdGg+PC90cj4KICAgICAgICAgICAgICAgICAgPC90aGVhZD4KICAgICAgICAgICAgICAgICAg
PHRib2R5PgogICAgICAgICAgICAgICAgICAgIHtjaGVja3MubWFwKChjLCBpKSA9PiB7CiAgICAg
ICAgICAgICAgICAgICAgICBjb25zdCBrID0gZXYuY2hlY2tzW2NdIHx8ICcnOwogICAgICAgICAg
ICAgICAgICAgICAgcmV0dXJuICgKICAgICAgICAgICAgICAgICAgICAgICAgPHRyIGtleT17Y30g
Y2xhc3NOYW1lPXtrfT4KICAgICAgICAgICAgICAgICAgICAgICAgICA8dGQ+e2kgKyAxfTwvdGQ+
CiAgICAgICAgICAgICAgICAgICAgICAgICAgPHRkPntjfTwvdGQ+CiAgICAgICAgICAgICAgICAg
ICAgICAgICAge01BUktTLm1hcCgobSkgPT4gKAogICAgICAgICAgICAgICAgICAgICAgICAgICAg
PHRkIGtleT17bS5rfSBjbGFzc05hbWU9eydtayAnICsgbS5rICsgKGsgPT09IG0uayA/ICcgb24n
IDogJycpfT57ayA9PT0gbS5rID8gbS5zIDogJyd9PC90ZD4KICAgICAgICAgICAgICAgICAgICAg
ICAgICApKX0KICAgICAgICAgICAgICAgICAgICAgICAgPC90cj4KICAgICAgICAgICAgICAgICAg
ICAgICk7CiAgICAgICAgICAgICAgICAgICAgfSl9CiAgICAgICAgICAgICAgICAgIDwvdGJvZHk+
CiAgICAgICAgICAgICAgICA8L3RhYmxlPgogICAgICAgICAgICAgICkgOiA8cCBjbGFzc05hbWU9
InYyLW5vbmUiPuygkOqygCDtla3rqqkg7JeG7J2MPC9wPn0KICAgICAgICAgICAgPC9kaXY+Cgog
ICAgICAgICAgICA8ZGl2IGNsYXNzTmFtZT0idjItdHdvIj4KICAgICAgICAgICAgICA8ZGl2IGNs
YXNzTmFtZT0idjItYmxrIj4KICAgICAgICAgICAgICAgIDxoMz7qtZDssrQg6riw7KSAIDxzcGFu
IGNsYXNzTmFtZT0idjItc3VtIj7tlbTri7kgPGIgY2xhc3NOYW1lPSJiIj57aGl0Tn08L2I+IC8g
e3JlcGxzLmxlbmd0aH08L3NwYW4+PC9oMz4KICAgICAgICAgICAgICAgIHtyZXBscy5sZW5ndGgg
PiAwID8gKAogICAgICAgICAgICAgICAgICA8dWwgY2xhc3NOYW1lPSJ2Mi1saXN0Ij4KICAgICAg
ICAgICAgICAgICAgICB7cmVwbHMubWFwKChyKSA9PiA8bGkga2V5PXtyfSBjbGFzc05hbWU9e2V2
LnJlcGxbcl0gPyAnb24nIDogJyd9PjxpPntldi5yZXBsW3JdID8gJ+KWoCcgOiAn4pahJ308L2k+
e3J9PC9saT4pfQogICAgICAgICAgICAgICAgICA8L3VsPgogICAgICAgICAgICAgICAgKSA6IDxw
IGNsYXNzTmFtZT0idjItbm9uZSI+6rWQ7LK0IOq4sOykgCDsl4bsnYw8L3A+fQogICAgICAgICAg
ICAgICAge2V2Lm1lYXN1cmUgJiYgPHAgY2xhc3NOYW1lPSJ2Mi1tZWFzIj48c3Bhbj7suKHsoJXq
sJI8L3NwYW4+e2V2Lm1lYXN1cmV9PC9wPn0KICAgICAgICAgICAgICA8L2Rpdj4KICAgICAgICAg
ICAgICA8ZGl2IGNsYXNzTmFtZT0idjItYmxrIj4KICAgICAgICAgICAgICAgIDxoMz7qs6DsnqUg
wrcg7JyE7ZeYIOyalOyduDwvaDM+CiAgICAgICAgICAgICAgICB7cmlza3MubGVuZ3RoID4gMCA/
ICgKICAgICAgICAgICAgICAgICAgPHVsIGNsYXNzTmFtZT0idjItbGlzdCByaXNrIj4KICAgICAg
ICAgICAgICAgICAgICB7cmlza3MubWFwKChyKSA9PiA8bGkga2V5PXtyfT48aT4hPC9pPntyfTwv
bGk+KX0KICAgICAgICAgICAgICAgICAgPC91bD4KICAgICAgICAgICAgICAgICkgOiA8cCBjbGFz
c05hbWU9InYyLW5vbmUiPuuTseuhneuQnCDsnITtl5gg7JqU7J24IOyXhuydjDwvcD59CiAgICAg
ICAgICAgICAgPC9kaXY+CiAgICAgICAgICAgIDwvZGl2PgoKICAgICAgICAgICAgPGRpdiBjbGFz
c05hbWU9InAtc2hvdHMiPgogICAgICAgICAgICAgIHtzaG90cy5tYXAoKHMsIGkpID0+ICgKICAg
ICAgICAgICAgICAgIDxmaWd1cmUga2V5PXtpfT4KICAgICAgICAgICAgICAgICAgPGRpdiBjbGFz
c05hbWU9InBoIj57cy5zcmMgPyA8aW1nIHNyYz17cy5zcmN9IGFsdD17cy5sYWJlbH0gLz4gOiA8
c3Bhbj7sgqzsp4Qg7JeG7J2MPC9zcGFuPn08L2Rpdj4KICAgICAgICAgICAgICAgICAgPGZpZ2Nh
cHRpb24+PGI+e2kgKyAxfTwvYj57cy5sYWJlbH08ZW0+e3MuaGludH08L2VtPjwvZmlnY2FwdGlv
bj4KICAgICAgICAgICAgICAgIDwvZmlndXJlPgogICAgICAgICAgICAgICkpfQogICAgICAgICAg
ICA8L2Rpdj4KCiAgICAgICAgICAgIDxkaXYgY2xhc3NOYW1lPSJ2Mi1ibGsgdjItbm90ZWJsayI+
CiAgICAgICAgICAgICAgPGgzPuyGjOqyrDwvaDM+CiAgICAgICAgICAgICAgPHAgY2xhc3NOYW1l
PSJ2Mi1ub3RlIj57bm90ZSA/IG5vdGUgOiAn4oCUJ308L3A+CiAgICAgICAgICAgIDwvZGl2PgoK
ICAgICAgICAgICAge3AubGF3ICYmICgKICAgICAgICAgICAgICA8ZGl2IGNsYXNzTmFtZT0idjIt
YmxrIj4KICAgICAgICAgICAgICAgIDxoMz7qtIDroKgg6rKA7IKs6riw7KSAPC9oMz4KICAgICAg
ICAgICAgICAgIDxwIGNsYXNzTmFtZT0idjItbGF3Ij57cC5sYXd9PC9wPgogICAgICAgICAgICAg
IDwvZGl2PgogICAgICAgICAgICApfQoKICAgICAgICAgICAgPGRpdiBjbGFzc05hbWU9InAtc2ln
biI+CiAgICAgICAgICAgICAgPHA+7JyE7JmAIOqwmeydtCDtlbTri7kg67aA7ZKI7J2YIOyDge2D
nOulvCDsoJDqsoDtlZjqs6Ag7IaM6rKs7J2EIOygnOy2nO2VqeuLiOuLpC48L3A+CiAgICAgICAg
ICAgICAgPGRpdiBjbGFzc05hbWU9ImJveGVzIj4KICAgICAgICAgICAgICAgIDxkaXY+PHNwYW4+
7J6R7ISx7J6QPC9zcGFuPjxiPntoZWFkLmF1dGhvciB8fCAnJ308L2I+PGVtPijsnbgpPC9lbT48
L2Rpdj4KICAgICAgICAgICAgICAgIDxkaXY+PHNwYW4+7ZmV7J247J6QPC9zcGFuPjxiIC8+PGVt
PijsnbgpPC9lbT48L2Rpdj4KICAgICAgICAgICAgICA8L2Rpdj4KICAgICAgICAgICAgPC9kaXY+
CiAgICAgICAgICA8L2Rpdj4KICAgICAgICA8L2Rpdj4KICAgICAgPC9kaXY+CiAgICA8L2Rpdj4K
ICApOwp9Cgo=
'@

$NEW_CSS = K @'
Ci8qID09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09
PT09PT09PT09PT09PT09PT09PT09PT0KICAgW2xmLW9waW5pb24tYTR2Ml0gQTQg7IaM6rKs7ISc
IOKAlCDsnITsqr0g7KCV67O0IOuztOqwlSDCtyDquIDsnpAg7YKk7JuAIMK3IOyGjOqyrCDsubgg
7KCI67CYCiAgIOyInOyEnDog66i466as66eQIOKGkiDtmITsnqUv67aA7ZKIIOygleuztCgz7KSE
KSDihpIg7IKs7JqpIOyXsOyImCDihpIg67aA7ZKIIOqwnOyalCDihpIg7KCQ6rKAIOqysOqzvCjs
oITssrQg7Y+tKQogICAgICAgIOKGkiDqtZDssrQg6riw7KSAIHwg7JyE7ZeYIOyalOyduCDihpIg
7IKs7KeEIDLsnqUg4oaSIOyGjOqyrCjsnpHqsowpIOKGkiDqsoDsgqzquLDspIAg4oaSIOyEnOuq
hQogICA9PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09
PT09PT09PT09PT09PT09PT09PT09PT09ICovCi5vcHYyIC5vcC1pbiB7Z2FwOiAxMHB4OyBwYWRk
aW5nOiAxNnB4IDIycHggMTRweDt9Ci5vcHYyIC5wLXRvcCB7Zm9udC1zaXplOiA5LjVweDt9Ci5v
cHYyIC5wLWtpY2sge2ZvbnQtc2l6ZTogMTFweDt9Ci5vcHYyIC5wLWhkIGgxIHtmb250LXNpemU6
IDI4cHg7fQoub3B2MiAucC1lbiB7Zm9udC1zaXplOiAxMXB4O30KLm9wdjIgLnAtdmVyZCB7d2lk
dGg6IDE2NHB4OyBwYWRkaW5nOiA3cHggMTBweCA4cHg7fQoub3B2MiAucC12ZXJkIHNwYW4ge2Zv
bnQtc2l6ZTogOS41cHg7fQoub3B2MiAucC12ZXJkIGIge2ZvbnQtc2l6ZTogMTlweDt9Ci5vcHYy
IC5wLXZlcmQgZW0ge2ZvbnQtc2l6ZTogMTBweDt9CgovKiDtmITsnqUgwrcg67aA7ZKIIOygleuz
tCAqLwoub3B2MiAudjItbWV0YSB7d2lkdGg6IDEwMCU7IGJvcmRlci1jb2xsYXBzZTogY29sbGFw
c2U7IHRhYmxlLWxheW91dDogZml4ZWQ7IGZvbnQtc2l6ZTogMTFweDt9Ci5vcHYyIC52Mi1tZXRh
IHRoIHt3aWR0aDogNzBweDsgYmFja2dyb3VuZDogI2Y0ZjNlZjsgY29sb3I6ICM0YzUxNWE7IGZv
bnQtd2VpZ2h0OiA3MDA7IHRleHQtYWxpZ246IGxlZnQ7CiAgYm9yZGVyOiAxcHggc29saWQgI2Nm
Y2NjMjsgcGFkZGluZzogNXB4IDdweDsgd2hpdGUtc3BhY2U6IG5vd3JhcDt9Ci5vcHYyIC52Mi1t
ZXRhIHRkIHtib3JkZXI6IDFweCBzb2xpZCAjY2ZjY2MyOyBwYWRkaW5nOiA1cHggOHB4OyBjb2xv
cjogIzE2MTkxZjsgZm9udC13ZWlnaHQ6IDYwMDsKICBvdmVyZmxvdzogaGlkZGVuOyB0ZXh0LW92
ZXJmbG93OiBlbGxpcHNpczsgd2hpdGUtc3BhY2U6IG5vd3JhcDt9CgovKiDsgqzsmqkg7Jew7IiY
IOunieuMgCAqLwoub3B2MiAudjItbGlmZSB7ZGlzcGxheTogZmxleDsgYWxpZ24taXRlbXM6IGNl
bnRlcjsgZ2FwOiAxMHB4OyBmb250LXNpemU6IDEwLjVweDt9Ci5vcHYyIC52Mi1saWZlIC5sYiB7
ZmxleDogbm9uZTsgZm9udC13ZWlnaHQ6IDgwMDsgY29sb3I6ICM0YzUxNWE7IGxldHRlci1zcGFj
aW5nOiAuNHB4O30KLm9wdjIgLnYyLWxpZmUgLmJhciB7cG9zaXRpb246IHJlbGF0aXZlOyBmbGV4
OiAxOyBoZWlnaHQ6IDhweDsgYmFja2dyb3VuZDogI2VlZWNlNjsgYm9yZGVyOiAxcHggc29saWQg
I2NmY2NjMjt9Ci5vcHYyIC52Mi1saWZlIC5iYW5kIHtwb3NpdGlvbjogYWJzb2x1dGU7IHRvcDog
MDsgYm90dG9tOiAwOyBiYWNrZ3JvdW5kOiByZXBlYXRpbmctbGluZWFyLWdyYWRpZW50KDQ1ZGVn
LCAjZTJkNmM0IDAgM3B4LCAjZjFlYmUxIDNweCA2cHgpO30KLm9wdjIgLnYyLWxpZmUgLmZpbGwg
e3Bvc2l0aW9uOiBhYnNvbHV0ZTsgbGVmdDogMDsgdG9wOiAwOyBib3R0b206IDA7IGJhY2tncm91
bmQ6ICMyZjdhNTU7fQoub3B2MiAudjItbGlmZS5uZWFyIC5maWxsIHtiYWNrZ3JvdW5kOiAjYjA2
MDJjO30KLm9wdjIgLnYyLWxpZmUub3ZlciAuZmlsbCB7YmFja2dyb3VuZDogI2IzMzIyZjt9Ci5v
cHYyIC52Mi1saWZlIGIge2ZsZXg6IG5vbmU7IGZvbnQtd2VpZ2h0OiA4MDA7IGNvbG9yOiAjMTYx
OTFmO30KCi8qIOqzte2GtSDruJTroZ0gKi8KLm9wdjIgLnYyLWJsayBoMyB7ZGlzcGxheTogZmxl
eDsgYWxpZ24taXRlbXM6IGNlbnRlcjsgZ2FwOiA4cHg7IGZvbnQtc2l6ZTogMTFweDsgZm9udC13
ZWlnaHQ6IDgwMDsgbGV0dGVyLXNwYWNpbmc6IC42cHg7CiAgY29sb3I6ICMxNjE5MWY7IG1hcmdp
bjogMCAwIDVweDsgcGFkZGluZy1sZWZ0OiA3cHg7IGJvcmRlci1sZWZ0OiAzcHggc29saWQgIzE3
MTgxYjsgbGluZS1oZWlnaHQ6IDEuMjt9Ci5vcHYyIC52Mi1zdW0ge21hcmdpbi1sZWZ0OiBhdXRv
OyBmb250LXNpemU6IDEwcHg7IGZvbnQtd2VpZ2h0OiA2MDA7IGxldHRlci1zcGFjaW5nOiAwOyBj
b2xvcjogIzZiNzA3OTt9Ci5vcHYyIC52Mi1zdW0gYiB7Zm9udC13ZWlnaHQ6IDgwMDsgbWFyZ2lu
OiAwIDFweDt9Ci5vcHYyIC52Mi1zdW0gYi5nIHtjb2xvcjogIzJmN2E1NTt9IC5vcHYyIC52Mi1z
dW0gYi5jIHtjb2xvcjogIzlhNmIxMjt9IC5vcHYyIC52Mi1zdW0gYi5iIHtjb2xvcjogI2IzMzIy
Zjt9Ci5vcHYyIC52Mi1ub25lIHttYXJnaW46IDA7IGZvbnQtc2l6ZTogMTBweDsgY29sb3I6ICNh
M2E3YWU7fQoub3B2MiAudjItZnVuYyB7bWFyZ2luOiAwOyBmb250LXNpemU6IDEwLjVweDsgbGlu
ZS1oZWlnaHQ6IDEuNjsgY29sb3I6ICMyYzMxM2E7CiAgZGlzcGxheTogLXdlYmtpdC1ib3g7IC13
ZWJraXQtbGluZS1jbGFtcDogMjsgLXdlYmtpdC1ib3gtb3JpZW50OiB2ZXJ0aWNhbDsgb3ZlcmZs
b3c6IGhpZGRlbjt9CgovKiDsoJDqsoAg6rKw6rO87ZGcIOKAlCDqsrDqs7zrpbwg4peLIOy5uOyc
vOuhnCAqLwoub3B2MiAudjItY2hrIHt3aWR0aDogMTAwJTsgYm9yZGVyLWNvbGxhcHNlOiBjb2xs
YXBzZTsgdGFibGUtbGF5b3V0OiBmaXhlZDsgZm9udC1zaXplOiAxMC41cHg7fQoub3B2MiAudjIt
Y2hrIHRoIHtiYWNrZ3JvdW5kOiAjZjRmM2VmOyBib3JkZXI6IDFweCBzb2xpZCAjY2ZjY2MyOyBw
YWRkaW5nOiA0cHggNnB4OyBmb250LXdlaWdodDogNzAwOyBjb2xvcjogIzRjNTE1YTsgdGV4dC1h
bGlnbjogY2VudGVyO30KLm9wdjIgLnYyLWNoayB0aDpudGgtY2hpbGQoMSkge3dpZHRoOiAyOHB4
O30KLm9wdjIgLnYyLWNoayB0aDpudGgtY2hpbGQoMikge3RleHQtYWxpZ246IGxlZnQ7fQoub3B2
MiAudjItY2hrIHRoOm50aC1jaGlsZChuKzMpIHt3aWR0aDogNDZweDt9Ci5vcHYyIC52Mi1jaGsg
dGQge2JvcmRlcjogMXB4IHNvbGlkICNjZmNjYzI7IHBhZGRpbmc6IDRweCA2cHg7IGNvbG9yOiAj
MmMzMTNhOyBsaW5lLWhlaWdodDogMS40NTsgdmVydGljYWwtYWxpZ246IG1pZGRsZTt9Ci5vcHYy
IC52Mi1jaGsgdGQ6Zmlyc3QtY2hpbGQge3RleHQtYWxpZ246IGNlbnRlcjsgY29sb3I6ICM4YThm
OTg7fQoub3B2MiAudjItY2hrIHRkLm1rIHt0ZXh0LWFsaWduOiBjZW50ZXI7IGZvbnQtd2VpZ2h0
OiA4MDA7IGZvbnQtc2l6ZTogMTJweDt9Ci5vcHYyIC52Mi1jaGsgdGQubWsuZy5vbiB7Y29sb3I6
ICMyZjdhNTU7fSAub3B2MiAudjItY2hrIHRkLm1rLmMub24ge2NvbG9yOiAjOWE2YjEyOyBiYWNr
Z3JvdW5kOiAjZmJmNWU4O30KLm9wdjIgLnYyLWNoayB0ZC5tay5iLm9uIHtjb2xvcjogI2IzMzIy
ZjsgYmFja2dyb3VuZDogI2ZiZWVlZDt9Ci5vcHYyIC52Mi1jaGsgdHIuYiB0ZDpudGgtY2hpbGQo
Mikge2NvbG9yOiAjMTYxOTFmOyBmb250LXdlaWdodDogNzAwO30KCi8qIOq1kOyytCDquLDspIAg
fCDsnITtl5gg7JqU7J24ICovCi5vcHYyIC52Mi10d28ge2Rpc3BsYXk6IGdyaWQ7IGdyaWQtdGVt
cGxhdGUtY29sdW1uczogMWZyIDFmcjsgZ2FwOiAxNHB4O30KLm9wdjIgLnYyLWxpc3Qge2xpc3Qt
c3R5bGU6IG5vbmU7IG1hcmdpbjogMDsgcGFkZGluZzogMDsgZGlzcGxheTogZmxleDsgZmxleC1k
aXJlY3Rpb246IGNvbHVtbjsgZ2FwOiAzcHg7CiAgZm9udC1zaXplOiAxMC41cHg7IGxpbmUtaGVp
Z2h0OiAxLjU7IGNvbG9yOiAjNGM1MTVhO30KLm9wdjIgLnYyLWxpc3QgbGkge2Rpc3BsYXk6IGZs
ZXg7IGdhcDogNnB4O30KLm9wdjIgLnYyLWxpc3QgbGkgaSB7Zm9udC1zdHlsZTogbm9ybWFsOyBm
bGV4OiBub25lOyB3aWR0aDogMTFweDt9Ci5vcHYyIC52Mi1saXN0IGxpLm9uIHtjb2xvcjogIzE2
MTkxZjsgZm9udC13ZWlnaHQ6IDcwMDt9Ci5vcHYyIC52Mi1saXN0IGxpLm9uIGkge2NvbG9yOiAj
YjA2MDJjO30KLm9wdjIgLnYyLWxpc3QucmlzayBsaSBpIHtjb2xvcjogI2IwNjAyYzsgZm9udC13
ZWlnaHQ6IDgwMDsgdGV4dC1hbGlnbjogY2VudGVyO30KLm9wdjIgLnYyLW1lYXMge21hcmdpbjog
NnB4IDAgMDsgZm9udC1zaXplOiAxMC41cHg7IGNvbG9yOiAjMTYxOTFmOyBmb250LXdlaWdodDog
NjAwO30KLm9wdjIgLnYyLW1lYXMgc3BhbiB7Zm9udC13ZWlnaHQ6IDgwMDsgY29sb3I6ICM0YzUx
NWE7IG1hcmdpbi1yaWdodDogNnB4O30KCi8qIOyCrOynhCDigJQg64Ko64qUIOqzteqwhCAqLwou
b3B2MiAucC1zaG90cyB7bWluLWhlaWdodDogMjAwcHg7IG1heC1oZWlnaHQ6IDQwMHB4OyBnYXA6
IDEycHg7fQoub3B2MiAucC1zaG90cyBmaWdjYXB0aW9uIHtmb250LXNpemU6IDEwcHg7fQoub3B2
MiAucC1zaG90cyBmaWdjYXB0aW9uIGIge2ZvbnQtc2l6ZTogOXB4OyBsaW5lLWhlaWdodDogMTRw
eDt9CgovKiDshozqsqwg4oCUIOydtOyghOydmCDsoIjrsJggKi8KLm9wdjIgLnYyLW5vdGVibGsg
e2ZsZXg6IG5vbmU7fQoub3B2MiAudjItbm90ZSB7bWFyZ2luOiAwOyBmb250LXNpemU6IDExLjVw
eDsgbGluZS1oZWlnaHQ6IDEuNjU7IGNvbG9yOiAjMTYxOTFmOyB3aGl0ZS1zcGFjZTogcHJlLXdy
YXA7CiAgYm9yZGVyOiAxcHggc29saWQgI2NmY2NjMjsgYmFja2dyb3VuZDogI2ZjZmJmODsgcGFk
ZGluZzogN3B4IDEwcHg7IG1pbi1oZWlnaHQ6IDQ2cHg7IG1heC1oZWlnaHQ6IDEyMHB4OyBvdmVy
ZmxvdzogaGlkZGVuO30KCi5vcHYyIC52Mi1sYXcge21hcmdpbjogMDsgZm9udC1zaXplOiA5LjVw
eDsgbGluZS1oZWlnaHQ6IDEuNTU7IGNvbG9yOiAjNmI3MDc5O30KLm9wdjIgLnAtc2lnbiBwLCAu
b3B2MiAucC1zaWduIC5ib3hlcyBzcGFuLCAub3B2MiAucC1zaWduIC5ib3hlcyBlbSB7Zm9udC1z
aXplOiAxMHB4O30KLm9wdjIgLnAtc2lnbiAuYm94ZXMgYiB7Zm9udC1zaXplOiAxMS41cHg7fQo=
'@

$MARK = '[lf-opinion-a4v2]'
Write-Host ''
Write-Host $M_TITLE -ForegroundColor Cyan
if (-not (Test-Path -LiteralPath $Root)) { Die ($M_NOROOT + $Root) }
Set-Location -LiteralPath $Root
$prefix = ''
if ((Test-Path -LiteralPath (Join-Path $Root ('src' + $sep + 'app'))) -and
    -not (Test-Path -LiteralPath (Join-Path $Root ('app' + $sep + 'docs')))) { $prefix = 'src' + $sep }
$pagePath = Join-Path $Root ($prefix + ('app/docs/opinion/page.tsx' -replace '/', $sep))
$cssPath  = Join-Path $Root ($prefix + ('app/docs/opinion/opinion.css' -replace '/', $sep))
if (-not (Test-Path -LiteralPath $pagePath)) { Die $M_NOPAGE }
if (-not (Test-Path -LiteralPath $cssPath))  { Die $M_NOCSS }

$script:baks = @()
function Restore-All { foreach ($b in $script:baks) { if (Test-Path -LiteralPath $b.Bak) {
  Copy-Item -LiteralPath $b.Bak -Destination $b.File -Force; Remove-Item -LiteralPath $b.Bak -Force -ErrorAction SilentlyContinue
  Info ($M_ROLL + (Split-Path $b.File -Leaf)) } } }
function Backup($f) { $bak = $f + '.bak'; Copy-Item -LiteralPath $f -Destination $bak -Force
  $script:baks += [pscustomobject]@{ File = $f; Bak = $bak }; Info ($M_BAK + (Split-Path $f -Leaf) + '.bak') }

Write-Host ''
Write-Host $M_STEP1 -ForegroundColor White
$raw = ReadText $pagePath
$crlf = $raw.Contains("`r`n")
$page = $raw -replace "`r`n", "`n"
$css = ReadText $cssPath

if ($page.Contains($MARK) -and $css.Contains($MARK)) {
  Info $M_DONE_ALREADY
} else {
  if (-not $page.Contains($MARK)) {
    if (-not $page.Contains('[lf-opinion-pro]')) { Die $M_NOPRO }
    foreach ($need in @('SHOT_LABELS', 'EMPTY_EVAL', 'function loadEval(', 'function lifeOf(', 'function lifeText(', 'VERDICTS', 'MARKS', 'todayStr')) {
      if (-not $page.Contains($need)) { Die ($M_SHAPE + $need) }
    }
    $st = $page.IndexOf('function OpinionSheet(')
    $ex = $page.IndexOf('export default function OpinionPage')
    if ($st -lt 0) { Die ($M_SHAPE + 'function OpinionSheet(') }
    if ($ex -lt 0 -or $ex -lt $st) { Die ($M_SHAPE + 'export default function OpinionPage') }
    # include the one-line comment right above OpinionSheet
    $pc = $page.LastIndexOf("`n/*", $st)
    if ($pc -ge 0) {
      $between = $page.Substring($pc + 1, $st - $pc - 1)
      if (($between.Split("`n").Length -le 2) -and $between.TrimEnd().EndsWith('*/')) { $st = $pc + 1 }
    }
    # stop at the comment above the page component (or at it)
    $lc = $page.LastIndexOf("`n/*", $ex); $lb = $page.LastIndexOf("`n}", $ex)
    $end = $ex; if ($lc -gt $lb) { $end = $lc + 1 }
    $old = $page.Substring($st, $end - $st)
    if ($old.Contains('export default') -or $old.Contains('function PartSheet(')) { Die ($M_SHAPE + 'OpinionSheet range') }

    $np = $page.Substring(0, $st) + $NEW_BLOCK.TrimEnd() + "`n`n" + $page.Substring($end)
    if ($crlf) { $np = $np -replace "`n", "`r`n" }
    Backup $pagePath
    WriteText $pagePath $np
    Ok $M_PAGEOK
  }
  if (-not $css.Contains($MARK)) {
    Backup $cssPath
    WriteText $cssPath ($css.TrimEnd() + "`n" + $NEW_CSS)
    Ok $M_CSSOK
  }
}

$staleTypes = Join-Path $Root ('.next' + $sep + 'types')
if (Test-Path -LiteralPath $staleTypes) { Remove-Item -LiteralPath $staleTypes -Recurse -Force -ErrorAction SilentlyContinue }
Get-ChildItem -LiteralPath $Root -Filter '*.tsbuildinfo' -File -Depth 1 -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

Write-Host ''
Write-Host $M_STEP2 -ForegroundColor White
$tsc = Invoke-Native 'npx' @('tsc', '--noEmit')
if ($tsc.Code -ne 0) { Restore-All; Die $M_TSCFAIL }
Ok $M_TSCOK

if (-not $NoBuild) {
  Write-Host ''
  Write-Host $M_STEP3 -ForegroundColor White
  $b = Invoke-Native 'npm' @('run', 'build')
  if ($b.Code -ne 0) { Restore-All; Die $M_BUILDFL }
  Ok $M_BUILDOK
}
foreach ($b in $script:baks) { Remove-Item -LiteralPath $b.Bak -Force -ErrorAction SilentlyContinue }

Write-Host ''
Write-Host $M_STEP4 -ForegroundColor White
$null = Invoke-Native 'git' @('add', '-A', '--', '.', ':(exclude)*.bak')
$dirty = ((Invoke-Native 'git' @('status', '--porcelain')).Text).Trim()
if ([string]::IsNullOrWhiteSpace($dirty)) { Info $M_NOCHG } else {
  $ci = Invoke-Native 'git' @('commit', '-m', $M_COMMITMSG)
  if ($ci.Code -eq 0) { Ok $M_COMMITOK } else { Warn $M_COMMITNG }
}
if (-not $NoPush) {
  $ps = Invoke-Native 'git' @('push')
  if ($ps.Code -eq 0) { Ok $M_PUSHOK } else { Warn $M_PUSHNG }
}
Write-Host ''
Write-Host 'DONE' -ForegroundColor Cyan
Write-Host $M_FIN1 -ForegroundColor Gray
Write-Host $M_FIN2 -ForegroundColor Gray
Write-Host $M_FIN3 -ForegroundColor Gray
Write-Host ''
