#requires -version 5.0
<#
  lf-opinion-photo3-fix.ps1
  LiftField - opinion sheet photo slot: camera / gallery choice, small thumbnail, new card design

  USAGE
    cd C:\Users\porsh\liftfield-web
    powershell -ExecutionPolicy Bypass -File ".\lf-opinion-photo3-fix.ps1"

  WHAT IT CHANGES (only these parts)
    app/docs/opinion/page.tsx    function Shot(...) only  -> camera / gallery split + picker sheet
                                 shrink(): 1400px/0.82 -> 1280px/0.78 (smaller stored photos)
    app/docs/opinion/opinion.css appends one [lf-opinion-photo3] block

  RULES
    - marker [lf-opinion-photo3] present -> skip writes, only build/commit check
    - Shot() not found in the expected shape -> stop without touching files
    - tsc or build fails -> restore *.bak and stop
    - git add / commit / push at the end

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
TGlmdEZpZWxkIOKAlCDshozqsqzshJwg7IKs7KeEOiDstKzsmIEv6rCk65+s66asIOyEoO2DnSDC
tyDsjbjrhKTsnbwg7LaV7IaMIMK3IOuUlOyekOyduCDrs4Dqsr0=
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
$M_SHAPE = K @'
7IKs7KeEIOy5uChTaG90KSDqtazsobDqsIAg7JiI7IOB6rO8IOuLpOumheuLiOuLpC4g7YyM7J28
7J2EIOqxtOuTnOumrOyngCDslYrqs6Ag7KSR64uo7ZWp64uI64ukLiBwYWdlLnRzeCDsnZgg7IKs
7KeEIOy5uCDrtoDrtoTsnYQg7Lqh7LKY7ZW0IOuztOuCtCDso7zshLjsmpQu
'@
$M_DONE_ALREADY = K @'
7J2066+4IOyggeyaqeuQmOyWtCDsnojsirXri4jri6Qg4oCUIO2MjOydvCDsk7DquLDrpbwg6rG0
64SI65uw6rOgIOu5jOuTnC/su6TrsIvrp4wg7ZmV7J247ZWp64uI64ukLg==
'@
$M_STEP1 = K @'
MSkg7IKs7KeEIOy5uCDqtZDssrQgKHBhZ2UudHN4IMK3IG9waW5pb24uY3NzKQ==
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
$M_SHOTOK = K @'
7IKs7KeEIOy5uCDqtZDssrQg4oCUIOy0rOyYgSAvIOqwpOufrOumrCDrtoTrpqwsIOyekeydgCDs
jbjrhKTsnbw=
'@
$M_SHRINKOK = K @'
7IKs7KeEIOyggOyepSDtgazquLAg7LaV7IaMIOKAlCDquLQg67OAIDEyODBweCDCtyBKUEVHIDAu
Nzg=
'@
$M_CSSOK = K @'
7Iqk7YOA7J28IOy2lOqwgCDigJQg7I2464Sk7J28IOy5tOuTnCDCtyDshKDtg53ssL0=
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
7J2AIOybkOuemOuMgOuhnCDrkJjrj4zroLjsirXri4jri6Qu
'@
$M_BUILDOK = K @'
67mM65OcIOyEseqztQ==
'@
$M_BUILDFL = K @'
67mM65Oc7JeQ7IScIOyYpOulmOqwgCDrgqzsirXri4jri6QuIOuwlOq+vCDtjIzsnbzsnYAg7JuQ
656Y64yA66GcIOuQmOuPjOuguOyKteuLiOuLpC4=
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
Zml4OiDshozqsqzshJwg7IKs7KeEIOKAlCDstKzsmIEv6rCk65+s66asIOyEoO2DnSwg7I2464Sk
7J28IOy2leyGjCwg7IKs7KeEIOy5uCDrlJTsnpDsnbgg67OA6rK9
'@
$M_FIN1 = K @'
7IKs7KeEIOy5uOydhCDriITrpbTrqbQgW+y5tOuplOudvOuhnCDstKzsmIEgLyDqsKTrn6zrpqzs
l5DshJwg6rOg66W06riwXSDshKDtg53ssL3snbQg65y564uI64ukLg==
'@
$M_FIN2 = K @'
67mIIOy5uCDslYTrnpggW+y0rOyYgV0gW+qwpOufrOumrF0g67KE7Yq87Jy866GcIOuwlOuhnCDq
s6Drpbwg7IiY64+EIOyeiOyKteuLiOuLpC4=
'@
$M_FIN3 = K @'
7ZmU66m0IOuvuOumrOuztOq4sOuKlCDsnpHsnYAg7I2464Sk7J2866GcLCDriITrpbTrqbQg7YGs
6rKMIOuztOyeheuLiOuLpC4g7J2066+4IOuEo+ydgCDsgqzsp4TsnYAg6re464yA66GcIOuCqOyK
teuLiOuLpC4=
'@

$NEW_SHOT = K @'
LyogW2xmLW9waW5pb24tcGhvdG8zXSDsgqzsp4Qg7ZWcIOy5uCDigJQg7J6R7J2AIOyNuOuEpOyd
vCDsubTrk5wgKyDstKzsmIEgLyDqsKTrn6zrpqwg7ISg7YOdIOu2hOumrAogICAtIOy5uOydhCDr
iITrpbTrqbQgJ+y5tOuplOudvOuhnCDstKzsmIEgwrcg6rCk65+s66as7JeQ7IScIOqzoOultOq4
sCcg7ISg7YOd7LC97J20IOucrOuLpCAo7JiI7KCE7JeUIOy5tOuplOudvOunjCDsl7TrprwpCiAg
IC0g7LSs7JiBIOuyhO2KvCA9IO2bhOuptCDsubTrqZTrnbwsIOqwpOufrOumrCDrsoTtirwgPSDs
lajrspQv7YyM7J28IOyEoO2DnQogICAtIO2ZlOuptCDrr7jrpqzrs7TquLDripQg7J6R7J2AIOyN
uOuEpOydvCwg64iE66W066m0IO2BrOqyjCDrs7TquLAgKi8KZnVuY3Rpb24gU2hvdCh7IGlkLCBs
YWJlbCwgaGludCwgc3JjLCBvbkNoYW5nZSwgb25ab29tIH06IGFueSkgewogIGNvbnN0IFtkcmFn
LCBzZXREcmFnXSA9IHVzZVN0YXRlKGZhbHNlKTsKICBjb25zdCBbYnVzeSwgc2V0QnVzeV0gPSB1
c2VTdGF0ZShmYWxzZSk7CiAgY29uc3QgW3BpY2ssIHNldFBpY2tdID0gdXNlU3RhdGUoZmFsc2Up
OwogIGNvbnN0IGNhbVJlZiA9IHVzZVJlZjxIVE1MSW5wdXRFbGVtZW50PihudWxsKTsKICBjb25z
dCBnYWxSZWYgPSB1c2VSZWY8SFRNTElucHV0RWxlbWVudD4obnVsbCk7CgogIGNvbnN0IHRha2Ug
PSBhc3luYyAoZmlsZXM6IEZpbGVMaXN0IHwgbnVsbCkgPT4gewogICAgY29uc3QgZiA9IEFycmF5
LmZyb20oZmlsZXMgfHwgW10pLmZpbmQoKHgpID0+IHgudHlwZS5zdGFydHNXaXRoKCdpbWFnZS8n
KSk7CiAgICBpZiAoIWYpIHJldHVybjsKICAgIHNldEJ1c3kodHJ1ZSk7CiAgICB0cnkgeyBvbkNo
YW5nZShhd2FpdCBzaHJpbmsoZikpOyB9IGNhdGNoIChlKSB7IC8qIOustOyLnCAqLyB9CiAgICBz
ZXRCdXN5KGZhbHNlKTsKICB9OwogIGNvbnN0IG9wZW5DYW0gPSAoKSA9PiB7IHNldFBpY2soZmFs
c2UpOyBjYW1SZWYuY3VycmVudD8uY2xpY2soKTsgfTsKICBjb25zdCBvcGVuR2FsID0gKCkgPT4g
eyBzZXRQaWNrKGZhbHNlKTsgZ2FsUmVmLmN1cnJlbnQ/LmNsaWNrKCk7IH07CiAgY29uc3Qgbm8g
PSBTdHJpbmcoTnVtYmVyKFN0cmluZyhpZCkuc2xpY2UoLTEpKSArIDEpOwoKICByZXR1cm4gKAog
ICAgPGRpdiBjbGFzc05hbWU9eydwaDMnICsgKHNyYyA/ICcgaGFzJyA6ICcnKSArIChkcmFnID8g
JyBkcmFnJyA6ICcnKX0KICAgICAgb25EcmFnT3Zlcj17KGUpID0+IHsgZS5wcmV2ZW50RGVmYXVs
dCgpOyBzZXREcmFnKHRydWUpOyB9fQogICAgICBvbkRyYWdMZWF2ZT17KCkgPT4gc2V0RHJhZyhm
YWxzZSl9CiAgICAgIG9uRHJvcD17KGUpID0+IHsgZS5wcmV2ZW50RGVmYXVsdCgpOyBzZXREcmFn
KGZhbHNlKTsgdGFrZShlLmRhdGFUcmFuc2Zlci5maWxlcyk7IH19PgogICAgICA8YnV0dG9uIHR5
cGU9ImJ1dHRvbiIgY2xhc3NOYW1lPSJwaDMtdGh1bWIiIGFyaWEtbGFiZWw9e2xhYmVsfQogICAg
ICAgIG9uQ2xpY2s9eygpID0+IChzcmMgPyBvblpvb20oc3JjKSA6IHNldFBpY2sodHJ1ZSkpfT4K
ICAgICAgICB7c3JjID8gPGltZyBzcmM9e3NyY30gYWx0PXtsYWJlbH0gLz4gOiA8c3BhbiBjbGFz
c05hbWU9InBoMy1lbXB0eSI+e2J1c3kgPyAn4oCmJyA6ICcrJ308L3NwYW4+fQogICAgICAgIDxz
cGFuIGNsYXNzTmFtZT0icGgzLW5vIj57bm99PC9zcGFuPgogICAgICA8L2J1dHRvbj4KICAgICAg
PGRpdiBjbGFzc05hbWU9InBoMy1tZXRhIj4KICAgICAgICA8Yj57bGFiZWx9PC9iPgogICAgICAg
IDxzcGFuPntidXN5ID8gJ+yCrOynhCDspITsnbTripQg7KSR4oCmJyA6IHNyYyA/ICfsgqzsp4Ts
nYQg64iE66W066m0IO2BrOqyjCDrs7TsnoXri4jri6QnIDogaGludH08L3NwYW4+CiAgICAgICAg
PGRpdiBjbGFzc05hbWU9InBoMy1idG5zIj4KICAgICAgICAgIHtzcmMgPyAoCiAgICAgICAgICAg
IDw+CiAgICAgICAgICAgICAgPGJ1dHRvbiB0eXBlPSJidXR0b24iIG9uQ2xpY2s9eygpID0+IHNl
dFBpY2sodHJ1ZSl9PuuwlOq+uOq4sDwvYnV0dG9uPgogICAgICAgICAgICAgIDxidXR0b24gdHlw
ZT0iYnV0dG9uIiBjbGFzc05hbWU9ImRlbCIgb25DbGljaz17KCkgPT4gb25DaGFuZ2UoJycpfT7s
p4DsmrDquLA8L2J1dHRvbj4KICAgICAgICAgICAgPC8+CiAgICAgICAgICApIDogKAogICAgICAg
ICAgICA8PgogICAgICAgICAgICAgIDxidXR0b24gdHlwZT0iYnV0dG9uIiBjbGFzc05hbWU9InBy
aSIgb25DbGljaz17b3BlbkNhbX0gZGlzYWJsZWQ9e2J1c3l9Puy0rOyYgTwvYnV0dG9uPgogICAg
ICAgICAgICAgIDxidXR0b24gdHlwZT0iYnV0dG9uIiBvbkNsaWNrPXtvcGVuR2FsfSBkaXNhYmxl
ZD17YnVzeX0+6rCk65+s66asPC9idXR0b24+CiAgICAgICAgICAgIDwvPgogICAgICAgICAgKX0K
ICAgICAgICA8L2Rpdj4KICAgICAgPC9kaXY+CiAgICAgIDxpbnB1dCByZWY9e2NhbVJlZn0gdHlw
ZT0iZmlsZSIgYWNjZXB0PSJpbWFnZS8qIiBjYXB0dXJlPSJlbnZpcm9ubWVudCIgaGlkZGVuCiAg
ICAgICAgb25DaGFuZ2U9eyhlKSA9PiB7IHRha2UoZS50YXJnZXQuZmlsZXMpOyBlLnRhcmdldC52
YWx1ZSA9ICcnOyB9fSAvPgogICAgICA8aW5wdXQgcmVmPXtnYWxSZWZ9IHR5cGU9ImZpbGUiIGFj
Y2VwdD0iaW1hZ2UvKiIgaGlkZGVuCiAgICAgICAgb25DaGFuZ2U9eyhlKSA9PiB7IHRha2UoZS50
YXJnZXQuZmlsZXMpOyBlLnRhcmdldC52YWx1ZSA9ICcnOyB9fSAvPgogICAgICB7cGljayAmJiAo
CiAgICAgICAgPGRpdiBjbGFzc05hbWU9InBoMy1zaGVldCIgb25DbGljaz17KCkgPT4gc2V0UGlj
ayhmYWxzZSl9PgogICAgICAgICAgPGRpdiBjbGFzc05hbWU9InBoMy1zaGVldC1pbiIgb25DbGlj
az17KGUpID0+IGUuc3RvcFByb3BhZ2F0aW9uKCl9PgogICAgICAgICAgICA8ZGl2IGNsYXNzTmFt
ZT0icGgzLXNoZWV0LXQiPntsYWJlbH08ZW0+7IKs7KeEIOuEo+uKlCDrsKnrspU8L2VtPjwvZGl2
PgogICAgICAgICAgICA8YnV0dG9uIHR5cGU9ImJ1dHRvbiIgb25DbGljaz17b3BlbkNhbX0+7Lm0
66mU652866GcIOy0rOyYgTwvYnV0dG9uPgogICAgICAgICAgICA8YnV0dG9uIHR5cGU9ImJ1dHRv
biIgb25DbGljaz17b3BlbkdhbH0+6rCk65+s66as7JeQ7IScIOqzoOultOq4sDwvYnV0dG9uPgog
ICAgICAgICAgICA8YnV0dG9uIHR5cGU9ImJ1dHRvbiIgY2xhc3NOYW1lPSJjYW5jZWwiIG9uQ2xp
Y2s9eygpID0+IHNldFBpY2soZmFsc2UpfT7st6jshow8L2J1dHRvbj4KICAgICAgICAgIDwvZGl2
PgogICAgICAgIDwvZGl2PgogICAgICApfQogICAgPC9kaXY+CiAgKTsKfQoK
'@
$NEW_CSS = K @'
Ci8qID09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09
PT09PT09PT09PT09PT09PT09PT09PT0KICAgW2xmLW9waW5pb24tcGhvdG8zXSDshozqsqzshJwg
7IKs7KeEIOKAlCDsnpHsnYAg7I2464Sk7J28IOy5tOuTnCArIOy0rOyYgS/qsKTrn6zrpqwg7ISg
7YOd7LC9CiAgID09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09
PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0gKi8KLnBhcnRzUm9vdCAuc2hvdGdyaWQge2Rp
c3BsYXk6IGdyaWQ7IGdyaWQtdGVtcGxhdGUtY29sdW1uczogcmVwZWF0KDIsIG1pbm1heCgwLCAx
ZnIpKTsgZ2FwOiAxMHB4O30KLnBhcnRzUm9vdCAucGgzIHtkaXNwbGF5OiBmbGV4OyBhbGlnbi1p
dGVtczogY2VudGVyOyBnYXA6IDEycHg7IG1pbi13aWR0aDogMDsgcGFkZGluZzogMTBweDsKICBi
YWNrZ3JvdW5kOiAjZmZmOyBib3JkZXI6IDFweCBzb2xpZCAjZTNlMGQ4OyBib3JkZXItcmFkaXVz
OiAxMnB4OyB0cmFuc2l0aW9uOiBib3JkZXItY29sb3IgLjE0cywgYmFja2dyb3VuZCAuMTRzO30K
LnBhcnRzUm9vdCAucGgzLmRyYWcge2JvcmRlci1jb2xvcjogIzJiM2I1NTsgYmFja2dyb3VuZDog
I2VlZjFmNjt9Ci5wYXJ0c1Jvb3QgLnBoMy10aHVtYiB7cG9zaXRpb246IHJlbGF0aXZlOyBmbGV4
OiBub25lOyB3aWR0aDogMTEycHg7IGFzcGVjdC1yYXRpbzogNCAvIDM7IHBhZGRpbmc6IDA7CiAg
Ym9yZGVyLXJhZGl1czogOHB4OyBvdmVyZmxvdzogaGlkZGVuOyBib3JkZXI6IDFweCBkYXNoZWQg
I2NmY2NjMjsgYmFja2dyb3VuZDogI2Y2ZjVmMTsKICBkaXNwbGF5OiBncmlkOyBwbGFjZS1pdGVt
czogY2VudGVyOyBjdXJzb3I6IHBvaW50ZXI7IHRyYW5zaXRpb246IGJvcmRlci1jb2xvciAuMTRz
O30KLnBhcnRzUm9vdCAucGgzLXRodW1iOmhvdmVyIHtib3JkZXItY29sb3I6ICMyYjNiNTU7fQou
cGFydHNSb290IC5waDMuaGFzIC5waDMtdGh1bWIge2JvcmRlci1zdHlsZTogc29saWQ7IGJvcmRl
ci1jb2xvcjogI2RjZDlkMDsgY3Vyc29yOiB6b29tLWluO30KLnBhcnRzUm9vdCAucGgzLXRodW1i
IGltZyB7cG9zaXRpb246IGFic29sdXRlOyBpbnNldDogMDsgd2lkdGg6IDEwMCU7IGhlaWdodDog
MTAwJTsgb2JqZWN0LWZpdDogY292ZXI7IGRpc3BsYXk6IGJsb2NrO30KLnBhcnRzUm9vdCAucGgz
LWVtcHR5IHtmb250LXNpemU6IDI0cHg7IGZvbnQtd2VpZ2h0OiAzMDA7IGxpbmUtaGVpZ2h0OiAx
OyBjb2xvcjogIzlhYTBhODt9Ci5wYXJ0c1Jvb3QgLnBoMy1ubyB7cG9zaXRpb246IGFic29sdXRl
OyBsZWZ0OiA1cHg7IHRvcDogNXB4OyBtaW4td2lkdGg6IDE3cHg7IGhlaWdodDogMTdweDsgcGFk
ZGluZzogMCA0cHg7CiAgYm9yZGVyLXJhZGl1czogNXB4OyBiYWNrZ3JvdW5kOiByZ2JhKDIyLCAy
NSwgMzEsIC43OCk7IGNvbG9yOiAjZmZmOwogIGZvbnQtZmFtaWx5OiB2YXIoLS1tb25vKTsgZm9u
dC1zaXplOiAxMHB4OyBmb250LXdlaWdodDogNzAwOyBsaW5lLWhlaWdodDogMTdweDsgdGV4dC1h
bGlnbjogY2VudGVyO30KLnBhcnRzUm9vdCAucGgzLW1ldGEge2ZsZXg6IDE7IG1pbi13aWR0aDog
MDsgZGlzcGxheTogZmxleDsgZmxleC1kaXJlY3Rpb246IGNvbHVtbjsgZ2FwOiAycHg7fQoucGFy
dHNSb290IC5waDMtbWV0YSBiIHtmb250LXNpemU6IDEyLjVweDsgZm9udC13ZWlnaHQ6IDgwMDsg
Y29sb3I6IHZhcigtLWluayk7IGxldHRlci1zcGFjaW5nOiAtLjJweDt9Ci5wYXJ0c1Jvb3QgLnBo
My1tZXRhID4gc3BhbiB7Zm9udC1zaXplOiAxMXB4OyBjb2xvcjogdmFyKC0taW5rMyk7IGxpbmUt
aGVpZ2h0OiAxLjQ7CiAgd2hpdGUtc3BhY2U6IG5vd3JhcDsgb3ZlcmZsb3c6IGhpZGRlbjsgdGV4
dC1vdmVyZmxvdzogZWxsaXBzaXM7fQoucGFydHNSb290IC5waDMtYnRucyB7ZGlzcGxheTogZmxl
eDsgZ2FwOiA1cHg7IG1hcmdpbi10b3A6IDdweDt9Ci5wYXJ0c1Jvb3QgLnBoMy1idG5zIGJ1dHRv
biB7ZmxleDogMTsgaGVpZ2h0OiAzMnB4OyBib3JkZXItcmFkaXVzOiA4cHg7IGJvcmRlcjogMXB4
IHNvbGlkICNkY2Q5ZDA7IGJhY2tncm91bmQ6ICNmZmY7CiAgZm9udDogaW5oZXJpdDsgZm9udC1z
aXplOiAxMnB4OyBmb250LXdlaWdodDogNzAwOyBjb2xvcjogdmFyKC0taW5rMik7IGN1cnNvcjog
cG9pbnRlcjt9Ci5wYXJ0c1Jvb3QgLnBoMy1idG5zIGJ1dHRvbjpob3ZlciB7Ym9yZGVyLWNvbG9y
OiAjMmIzYjU1OyBjb2xvcjogIzJiM2I1NTt9Ci5wYXJ0c1Jvb3QgLnBoMy1idG5zIGJ1dHRvbi5w
cmkge2JhY2tncm91bmQ6ICMxNjE5MWY7IGJvcmRlci1jb2xvcjogIzE2MTkxZjsgY29sb3I6ICNm
ZmY7fQoucGFydHNSb290IC5waDMtYnRucyBidXR0b24uZGVsIHtjb2xvcjogI2IwNjAyYzt9Ci5w
YXJ0c1Jvb3QgLnBoMy1idG5zIGJ1dHRvbjpkaXNhYmxlZCB7b3BhY2l0eTogLjU7fQoKLyog7LSs
7JiBIC8g6rCk65+s66asIOyEoO2DneywvSAqLwoucGFydHNSb290IC5waDMtc2hlZXQge3Bvc2l0
aW9uOiBmaXhlZDsgaW5zZXQ6IDA7IHotaW5kZXg6IDE0MDsgYmFja2dyb3VuZDogcmdiYSgxMiwg
MTQsIDE4LCAuNDUpOwogIGRpc3BsYXk6IGZsZXg7IGFsaWduLWl0ZW1zOiBjZW50ZXI7IGp1c3Rp
ZnktY29udGVudDogY2VudGVyOyBwYWRkaW5nOiAxNnB4O30KLnBhcnRzUm9vdCAucGgzLXNoZWV0
LWluIHt3aWR0aDogMTAwJTsgbWF4LXdpZHRoOiAzNDBweDsgYmFja2dyb3VuZDogI2ZmZjsgYm9y
ZGVyLXJhZGl1czogMTZweDsgcGFkZGluZzogOHB4OwogIGRpc3BsYXk6IGZsZXg7IGZsZXgtZGly
ZWN0aW9uOiBjb2x1bW47IGdhcDogNHB4OyBib3gtc2hhZG93OiAwIDI0cHggNjBweCAtMjBweCBy
Z2JhKDAsIDAsIDAsIC41KTt9Ci5wYXJ0c1Jvb3QgLnBoMy1zaGVldC10IHtkaXNwbGF5OiBmbGV4
OyBhbGlnbi1pdGVtczogYmFzZWxpbmU7IGdhcDogOHB4OyBwYWRkaW5nOiAxMHB4IDEycHggOHB4
OwogIGZvbnQtc2l6ZTogMTNweDsgZm9udC13ZWlnaHQ6IDgwMDsgY29sb3I6IHZhcigtLWluayk7
fQoucGFydHNSb290IC5waDMtc2hlZXQtdCBlbSB7Zm9udC1zdHlsZTogbm9ybWFsOyBmb250LXNp
emU6IDExcHg7IGZvbnQtd2VpZ2h0OiA2MDA7IGNvbG9yOiB2YXIoLS1pbmszKTt9Ci5wYXJ0c1Jv
b3QgLnBoMy1zaGVldC1pbiBidXR0b24ge2hlaWdodDogNDhweDsgYm9yZGVyLXJhZGl1czogMTFw
eDsgYm9yZGVyOiAwOyBiYWNrZ3JvdW5kOiAjZjRmM2VlOwogIGZvbnQ6IGluaGVyaXQ7IGZvbnQt
c2l6ZTogMTRweDsgZm9udC13ZWlnaHQ6IDcwMDsgY29sb3I6IHZhcigtLWluayk7IGN1cnNvcjog
cG9pbnRlcjsgdGV4dC1hbGlnbjogY2VudGVyO30KLnBhcnRzUm9vdCAucGgzLXNoZWV0LWluIGJ1
dHRvbjpob3ZlciB7YmFja2dyb3VuZDogI2VhZThlMjt9Ci5wYXJ0c1Jvb3QgLnBoMy1zaGVldC1p
biBidXR0b24uY2FuY2VsIHtiYWNrZ3JvdW5kOiB0cmFuc3BhcmVudDsgY29sb3I6IHZhcigtLWlu
azMpOyBtYXJnaW4tdG9wOiAycHg7fQoKQG1lZGlhIChtYXgtd2lkdGg6IDEyNDBweCkgYW5kICht
aW4td2lkdGg6IDg2MXB4KSB7CiAgLnBhcnRzUm9vdCAuc2hvdGdyaWQge2dyaWQtdGVtcGxhdGUt
Y29sdW1uczogbWlubWF4KDAsIDFmcik7fQp9CkBtZWRpYSAobWF4LXdpZHRoOiA4NjBweCkgewog
IC5wYXJ0c1Jvb3QgLnNob3RncmlkIHtncmlkLXRlbXBsYXRlLWNvbHVtbnM6IG1pbm1heCgwLCAx
ZnIpOyBnYXA6IDhweDt9CiAgLnBhcnRzUm9vdCAucGgzLXRodW1iIHt3aWR0aDogOTZweDt9CiAg
LnBhcnRzUm9vdCAucGgzLWJ0bnMgYnV0dG9uIHtoZWlnaHQ6IDM4cHg7IGZvbnQtc2l6ZTogMTIu
NXB4O30KICAucGFydHNSb290IC5waDMtc2hlZXQge2FsaWduLWl0ZW1zOiBmbGV4LWVuZDsgcGFk
ZGluZzogMTBweCAxMHB4IGNhbGMoMTBweCArIGVudihzYWZlLWFyZWEtaW5zZXQtYm90dG9tKSk7
fQogIC5wYXJ0c1Jvb3QgLnBoMy1zaGVldC1pbiB7bWF4LXdpZHRoOiBub25lOyBib3JkZXItcmFk
aXVzOiAxOHB4O30KICAucGFydHNSb290IC5waDMtc2hlZXQtaW4gYnV0dG9uIHtoZWlnaHQ6IDUy
cHg7IGZvbnQtc2l6ZTogMTVweDt9Cn0K
'@

$MARK = '[lf-opinion-photo3]'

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
function Restore-All {
  foreach ($b in $script:baks) {
    if (Test-Path -LiteralPath $b.Bak) {
      Copy-Item -LiteralPath $b.Bak -Destination $b.File -Force
      Remove-Item -LiteralPath $b.Bak -Force -ErrorAction SilentlyContinue
      Info ($M_ROLL + (Split-Path $b.File -Leaf))
    }
  }
}
function Backup($f) {
  $bak = $f + '.bak'
  Copy-Item -LiteralPath $f -Destination $bak -Force
  $script:baks += [pscustomobject]@{ File = $f; Bak = $bak }
  Info ($M_BAK + (Split-Path $f -Leaf) + '.bak')
}

# -- 1) patch ---------------------------------------------------------------
Write-Host ''
Write-Host $M_STEP1 -ForegroundColor White

$page = ReadText $pagePath
$css  = ReadText $cssPath
$applied = ($page.Contains($MARK) -and $css.Contains($MARK))

if ($applied) {
  Info $M_DONE_ALREADY
} else {
  $nl = "`n"; if ($page.Contains("`r`n")) { $nl = "`r`n" }
  $newPage = $page
  if (-not $page.Contains($MARK)) {
    $start = $page.IndexOf('function Shot(')
    if ($start -lt 0) { Die $M_SHAPE }
    $m = [regex]::new('\r?\n\}\r?\n').Match($page, $start)
    if (-not $m.Success) { Die $M_SHAPE }
    $end = $m.Index + $m.Length
    $old = $page.Substring($start, $end - $start)
    if (-not ($old.Contains('camRef') -and $old.Contains('shrink(') -and $old.Contains('onZoom'))) { Die $M_SHAPE }
    if (-not ($page.Contains('function shrink(') -and $page.Contains('useRef'))) { Die $M_SHAPE }
    $shotText = ($NEW_SHOT -replace "\r?\n", $nl).TrimEnd() + $nl
    $newPage = $page.Substring(0, $start) + $shotText + $page.Substring($end)
    # smaller stored photo
    $newPage = $newPage.Replace('const max = 1400;', 'const max = 1280;')
    $newPage = $newPage.Replace("toDataURL('image/jpeg', 0.82)", "toDataURL('image/jpeg', 0.78)")
  }
  Backup $pagePath
  WriteText $pagePath $newPage
  Ok $M_SHOTOK
  if ($newPage.Contains('const max = 1280;')) { Ok $M_SHRINKOK }

  if (-not $css.Contains($MARK)) {
    Backup $cssPath
    WriteText $cssPath ($css.TrimEnd() + "`n" + $NEW_CSS)
    Ok $M_CSSOK
  }
}

# stale generated types (TS2307 guard)
$staleTypes = Join-Path $Root ('.next' + $sep + 'types')
if (Test-Path -LiteralPath $staleTypes) { Remove-Item -LiteralPath $staleTypes -Recurse -Force -ErrorAction SilentlyContinue }
Get-ChildItem -LiteralPath $Root -Filter '*.tsbuildinfo' -File -Depth 1 -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

# -- 2) typecheck -----------------------------------------------------------
Write-Host ''
Write-Host $M_STEP2 -ForegroundColor White
$tsc = Invoke-Native 'npx' @('tsc', '--noEmit')
if ($tsc.Code -ne 0) { Restore-All; Die $M_TSCFAIL }
Ok $M_TSCOK

# -- 3) build ---------------------------------------------------------------
if (-not $NoBuild) {
  Write-Host ''
  Write-Host $M_STEP3 -ForegroundColor White
  $b = Invoke-Native 'npm' @('run', 'build')
  if ($b.Code -ne 0) { Restore-All; Die $M_BUILDFL }
  Ok $M_BUILDOK
}

# remove our backups after success
foreach ($b in $script:baks) { Remove-Item -LiteralPath $b.Bak -Force -ErrorAction SilentlyContinue }

# -- 4) git -----------------------------------------------------------------
Write-Host ''
Write-Host $M_STEP4 -ForegroundColor White
$null = Invoke-Native 'git' @('add', '-A', '--', '.', ':(exclude)*.bak')
$dirty = ((Invoke-Native 'git' @('status', '--porcelain')).Text).Trim()
if ([string]::IsNullOrWhiteSpace($dirty)) {
  Info $M_NOCHG
} else {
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
