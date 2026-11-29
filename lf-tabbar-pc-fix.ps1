# 작업자 하단 메뉴: PC(컴퓨터)에서도 10개 메뉴를 전부 고를 수 있게 — 적용 + 커밋 + 푸시
# 사용자의 실제 components/TabBar.tsx 에서 BottomTabBarIndicator 함수만 교체합니다.
# (파일 통째로 덮어쓰지 않음 / 관리자 사이드바, BottomTabBarCenter 등 나머지는 그대로)
$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\porsh\liftfield-web'
Set-Location $repo
$path = Join-Path $repo 'components\TabBar.tsx'
if (-not (Test-Path $path)) { Write-Host "파일이 없어요: $path" -ForegroundColor Red; exit 1 }

$utf8 = New-Object System.Text.UTF8Encoding $false
$src  = [IO.File]::ReadAllText($path, $utf8)

if ($src.Contains('[lf-tabbar-wide]')) {
  Write-Host '이미 적용돼 있어요. 커밋만 확인할게요.' -ForegroundColor Yellow
} else {
  $nl = if ($src.Contains("`r`n")) { "`r`n" } else { "`n" }

  # 교체 구간: B 섹션 머리말 ~ '// C · 가운데 ...' 주석 위 구분선 직전
  $divider = '// ' + ([string][char]0x2500 * 6)
  $bIdx = $src.IndexOf('// B ' + [char]0x00B7)
  $cIdx = $src.IndexOf('// C ' + [char]0x00B7)
  if ($bIdx -lt 0 -or $cIdx -lt 0 -or $cIdx -le $bIdx) { Write-Host 'TabBar.tsx 구조가 예상과 달라요. 파일은 바꾸지 않았어요. 이 화면을 캡처해서 보내 주세요.' -ForegroundColor Red; exit 1 }
  $i = $src.LastIndexOf($divider, $bIdx)
  $j = $src.LastIndexOf($divider, $cIdx)
  if ($i -lt 0 -or $j -le $i) { Write-Host '구분선을 못 찾았어요. 파일은 바꾸지 않았어요.' -ForegroundColor Red; exit 1 }

  $newBlock = @'
// ─────────────────────────────────────────────
// B · 인디케이터형 — 메뉴 전부, 좁은 화면에서는 좌우로 밀어서 이동
//   · PC(≥768px): 10개 메뉴가 한 줄에 전부 보이고 그대로 클릭 (가로 스크롤 없음)
//   · 그보다 좁을 때: 가로 스크롤 + 마우스 휠·드래그로도 넘길 수 있게
//     (예전에는 스크롤바가 숨겨져 있어 마우스만으로는 뒤쪽 메뉴를 고를 수 없었음)
// ─────────────────────────────────────────────
// [lf-tabbar-wide]
function BottomTabBarIndicator({ active, tabs }: { active: string; tabs: Tab[] }) {
  const router = useRouter();
  const wide = useIsDesktop(); // PC 폭이면 스크롤 없이 전체 표시
  const scrollRef = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  const [hovered, setHovered] = useState<string | null>(null);
  const drag = useRef({ down: false, x: 0, left: 0, moved: false });

  const check = () => {
    const el = scrollRef.current; if (!el) return;
    if (wide) { setEdge({ left: false, right: false }); return; }
    setEdge({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  };

  // 현재 메뉴가 화면 가운데쯤 오도록 가로 스크롤 (scrollIntoView 대신 scrollLeft 사용)
  useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const btn = el.querySelector<HTMLElement>(`[data-key="${active}"]`);
    if (btn && !wide) el.scrollLeft = Math.max(0, btn.offsetLeft - (el.clientWidth - btn.offsetWidth) / 2);
    check();
    el.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => { el.removeEventListener("scroll", check); window.removeEventListener("resize", check); };
  }, [active, wide]);

  // 마우스 휠(세로) → 가로 스크롤. 트랙패드 가로 스와이프는 기본 동작 그대로 둠
  useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (wide) return;
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [wide]);

  // 마우스로 잡고 끌어서 넘기기 (드래그 후에는 클릭으로 오인하지 않음)
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current; if (!el || wide) return;
    if (e.pointerType !== "mouse") return; // 터치는 기본 스와이프 그대로
    drag.current = { down: true, x: e.clientX, left: el.scrollLeft, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current; if (!el || !drag.current.down) return;
    const dx = e.clientX - drag.current.x;
    if (!drag.current.moved && Math.abs(dx) > 6) drag.current.moved = true;
    if (drag.current.moved) el.scrollLeft = drag.current.left - dx;
  };
  const endDrag = () => { drag.current.down = false; };

  const fade = (side: "left" | "right") => (
    <div style={{
      position: "absolute", top: 0, bottom: 0, [side]: 0, width: 28, pointerEvents: "none", zIndex: 1,
      background: `linear-gradient(to ${side === "left" ? "right" : "left"}, rgba(255,255,255,.98), rgba(255,255,255,0))`,
      opacity: edge[side] ? 1 : 0, transition: "opacity .2s",
    }} />
  );

  return (
    <nav style={{
      position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 47,
      background: "rgba(255,255,255,.96)", backdropFilter: "blur(10px)",
      borderTop: `1px solid ${C.line}`, boxShadow: "0 -4px 16px rgba(15,23,42,.05)",
      paddingBottom: "env(safe-area-inset-bottom)",
    }}>
      <div style={{ position: "relative", maxWidth: wide ? 1180 : 640, margin: "0 auto" }}>
        {!wide && fade("left")}
        {!wide && fade("right")}
        <div
          ref={scrollRef}
          className="lf-tabscroll"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerLeave={endDrag}
          onPointerCancel={endDrag}
          style={{
            display: "flex",
            overflowX: wide ? "visible" : "auto",
            scrollSnapType: wide ? undefined : "x proximity",
            WebkitOverflowScrolling: "touch",
            scrollbarWidth: "none",
            padding: wide ? "0 10px" : "0 6px",
            cursor: wide ? "default" : "grab",
            userSelect: "none",
          }}
        >
          {tabs.map((t) => {
            const on = t.key === active;
            const isFault = t.key === "fault";
            const hov = hovered === t.key && !on;
            const color = on ? (isFault ? FAULT_RED : C.primary) : hov ? C.ink : C.inkFaint;
            return (
              <button
                key={t.key}
                data-key={t.key}
                onClick={() => {
                  if (drag.current.moved) { drag.current.moved = false; return; } // 끌어서 넘긴 경우엔 이동 안 함
                  router.push(t.path);
                }}
                onMouseEnter={() => setHovered(t.key)}
                onMouseLeave={() => setHovered((h) => (h === t.key ? null : h))}
                title={t.label}
                style={{
                  flex: wide ? "1 1 0" : "0 0 auto",
                  width: wide ? "auto" : "max(20%, 72px)",
                  minWidth: 0,
                  height: wide ? 70 : 66,
                  background: "none", border: "none",
                  cursor: "pointer", position: "relative",
                  scrollSnapAlign: wide ? undefined : "start",
                  display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3,
                  color, WebkitTapHighlightColor: "transparent",
                }}
              >
                {/* 상단 인디케이터 */}
                <span style={{
                  position: "absolute", top: 0, left: "50%", width: 30, height: 3, borderRadius: "0 0 3px 3px",
                  background: isFault ? FAULT_RED : C.primary,
                  transform: `translateX(-50%) scaleX(${on ? 1 : 0})`, transition: "transform .2s",
                }} />
                {/* 아이콘 하이라이트 (PC 호버 시에도 반응) */}
                <span style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: wide ? 54 : 48, height: 30, borderRadius: 15,
                  background: on ? (isFault ? `${FAULT_RED}18` : `${C.primary}16`) : hov ? "#f1f3f5" : "transparent",
                  transition: "background .15s",
                }}>
                  {t.icon(wide ? 22 : 21)}
                </span>
                <span style={{ fontSize: wide ? 12 : 11, fontWeight: on ? 800 : 600, whiteSpace: "nowrap" }}>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      <style>{`.lf-tabscroll::-webkit-scrollbar{display:none}@media (min-width:768px){.lf-tabscroll{touch-action:auto}}`}</style>
    </nav>
  );
}


'@
  $newBlock = $newBlock -replace "`r`n", "`n"
  if ($nl -eq "`r`n") { $newBlock = $newBlock -replace "`n", "`r`n" }

  $bak = $path + '.bak'
  if (-not (Test-Path $bak)) { Copy-Item $path $bak -Force; Write-Host ("원본 백업: " + $bak) -ForegroundColor DarkGray }

  $out = $src.Substring(0, $i) + $newBlock + $src.Substring($j)
  [IO.File]::WriteAllText($path, $out, $utf8)
  Write-Host 'TabBar.tsx 저장 완료' -ForegroundColor Green
}

Write-Host ''
git --no-pager diff --stat -- components/TabBar.tsx
git add components/TabBar.tsx
$staged = git diff --cached --name-only
if (-not $staged) { Write-Host '커밋할 변경이 없어요.' -ForegroundColor Yellow; exit 0 }
git commit -m "하단 메뉴: PC 화면에서 10개 메뉴 전부 보이고 클릭되게 (휠/드래그도 지원)"
git push
Write-Host ''
Write-Host '완료! 1~2분 뒤 배포 사이트에 반영돼요.' -ForegroundColor Green
