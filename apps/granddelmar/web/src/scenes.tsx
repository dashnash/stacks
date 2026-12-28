import type { Theme } from './itinerary';

/** Original flat illustrations, one per day plus the one behind the title. Decorative: hidden from screen readers. */

function Cypress({ x, y, h, fill }: { x: number; y: number; h: number; fill: string }) {
  return <path d={`M${x} ${y - h} C${x + h * 0.16} ${y - h * 0.6} ${x + h * 0.15} ${y - h * 0.1} ${x} ${y} C${x - h * 0.15} ${y - h * 0.1} ${x - h * 0.16} ${y - h * 0.6} ${x} ${y - h}Z`} fill={fill} />;
}

function Arch({ x, y, w, h, fill }: { x: number; y: number; w: number; h: number; fill: string }) {
  return <path d={`M${x} ${y}v${-(h - w / 2)}a${w / 2} ${w / 2} 0 0 1 ${w} 0v${h - w / 2}Z`} fill={fill} />;
}

/** The estate: a tower, two wings and an arcade under tiled roofs. Its base sits on y = 0. */
function Estate({ wall, shade, roof, glow }: { wall: string; shade: string; roof: string; glow: string }) {
  return (
    <g>
      <rect x="-120" y="-46" width="240" height="46" fill={wall} />
      <path d="M-128 -46h256l-12 -14h-232Z" fill={roof} />
      <rect x="-60" y="-74" width="92" height="74" fill={wall} />
      <path d="M-68 -74h108l-14 -16h-80Z" fill={roof} />
      <rect x="32" y="-108" width="34" height="108" fill={wall} />
      <rect x="54" y="-108" width="12" height="108" fill={shade} />
      <path d="M26 -108h46l-23 -20Z" fill={roof} />
      <Arch x={41} y={-84} w={11} h={18} fill={glow} />
      {[-48, -28, -8, 12].map((x) => (
        <Arch key={x} x={x} y={-52} w={9} h={15} fill={glow} />
      ))}
      {[-112, -94, -76, -56, -36, -16, 4, 74, 92].map((x) => (
        <Arch key={x} x={x} y={0} w={13} h={30} fill={glow} />
      ))}
    </g>
  );
}

export function HeroScene() {
  return (
    <svg className="hero-art" viewBox="0 0 800 420" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <rect width="800" height="420" fill="#f6a56b" />
      <rect width="800" height="150" fill="#e9786a" />
      <rect y="150" width="800" height="70" fill="#f28f68" />
      <circle cx="318" cy="262" r="66" fill="#ffe2a0" />
      <rect y="268" width="800" height="152" fill="#1f6f86" />
      <g fill="#ffd79a">
        <rect x="262" y="276" width="112" height="5" rx="2.5" />
        <rect x="280" y="289" width="78" height="5" rx="2.5" />
        <rect x="268" y="302" width="96" height="5" rx="2.5" />
        <rect x="296" y="315" width="48" height="5" rx="2.5" />
      </g>
      <path d="M430 420C450 330 500 296 580 284S740 262 800 262V420Z" fill="#5b7a4a" />
      <path d="M390 420C440 356 540 330 640 326S760 318 800 320V420Z" fill="#3f6143" />
      <g transform="translate(566 292) scale(.86)">
        <Estate wall="#f3dcb8" shade="#d9b68c" roof="#b04a35" glow="#6d3b3a" />
      </g>
      <Cypress x={450} y={332} h={64} fill="#284a3b" />
      <Cypress x={472} y={326} h={84} fill="#2f5542" />
      <Cypress x={684} y={330} h={92} fill="#284a3b" />
      <Cypress x={708} y={334} h={68} fill="#2f5542" />
      <path d="M0 420V372C90 352 200 380 300 372S420 396 470 420Z" fill="#f0cf9c" />
      <path d="M0 372C90 352 200 380 300 372S420 396 470 420H452C410 400 380 384 300 382S90 364 0 384Z" fill="#fdf3df" />
    </svg>
  );
}

function StoryScene() {
  return (
    <>
      <rect width="400" height="240" fill="#2c2a5a" />
      <circle cx="306" cy="62" r="26" fill="#ffe9b3" />
      <circle cx="295" cy="55" r="24" fill="#2c2a5a" />
      <g fill="#ffe9b3">
        {[[70, 74], [112, 44], [164, 66], [214, 34], [252, 82], [350, 112], [44, 122]].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="2.4" />
        ))}
      </g>
      <g transform="translate(200 172) scale(.92)">
        <Estate wall="#6a5a8c" shade="#54477a" roof="#3d2f5f" glow="#ffc861" />
      </g>
      <Cypress x={58} y={180} h={84} fill="#1b2345" />
      <Cypress x={346} y={180} h={74} fill="#1b2345" />
      <path d="M0 172H400V240H0Z" fill="#1f2b4d" />
      <path d="M200 194C170 178 130 180 104 188V232C132 224 172 224 200 236C228 224 268 224 296 232V188C270 180 230 178 200 194Z" fill="#fff4dc" />
      <path d="M200 194V236" stroke="#d9b68c" strokeWidth="3" />
      <g stroke="#c9ab86" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M122 199C144 194 166 196 184 203M122 211C144 206 166 208 184 215" />
        <path d="M278 199C256 194 234 196 216 203M278 211C256 206 234 208 216 215" />
      </g>
    </>
  );
}

function BeachScene() {
  return (
    <>
      <rect width="400" height="240" fill="#ffb27a" />
      <rect width="400" height="70" fill="#f58b74" />
      <circle cx="250" cy="122" r="46" fill="#fff0b8" />
      <rect y="126" width="400" height="60" fill="#157a8c" />
      <g fill="#fff0b8">
        <rect x="212" y="133" width="76" height="4" rx="2" />
        <rect x="226" y="143" width="50" height="4" rx="2" />
        <rect x="218" y="153" width="62" height="4" rx="2" />
      </g>
      <path d="M0 176Q25 164 50 176T100 176T150 176T200 176T250 176T300 176T350 176T400 176V200H0Z" fill="#4fb0b5" />
      <path d="M0 190Q25 178 50 190T100 190T150 190T200 190T250 190T300 190T350 190T400 190V240H0Z" fill="#fff6e4" />
      <path d="M0 200Q50 190 100 200T200 200T300 200T400 200V240H0Z" fill="#efc98f" />
      <path d="M112 126L126 224" stroke="#7a4a35" strokeWidth="5" strokeLinecap="round" />
      <path d="M48 142C56 104 92 86 126 96C158 104 174 124 176 146Z" fill="#fff6e4" />
      <path d="M48 142C56 104 92 86 110 94L84 143ZM112 94C136 98 148 118 148 145L116 144Z" fill="#d8483e" />
      <g fill="none" stroke="#7a3b3a" strokeWidth="3" strokeLinecap="round">
        <path d="M276 52q9 -9 16 0q8 -9 16 0M318 74q6 -6 11 0q6 -6 11 0" />
      </g>
    </>
  );
}

const BRICK = { red: '#d92f26', blue: '#1565c0', green: '#2a9d47', white: '#ffffff', orange: '#f47b20' };

/** One toy brick: `n` studs wide, 20 units per stud. */
function Brick({ x, y, n, fill }: { x: number; y: number; n: number; fill: string }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => (
        <rect key={i} x={x + i * 20 + 4} y={y - 5} width="12" height="6" rx="1.5" fill={fill} />
      ))}
      <rect x={x} y={y} width={n * 20} height="22" fill={fill} />
      <rect x={x} y={y + 18} width={n * 20} height="4" fill="#000" opacity=".16" />
      <rect x={x + n * 20 - 1} y={y} width="1" height="22" fill="#000" opacity=".25" />
    </g>
  );
}

function BricksScene() {
  const { red, blue, green, white, orange } = BRICK;
  // Rows from the top down, so each row's studs tuck behind nothing and the row below sits in front.
  const rows: [number, number, number, string][] = [
    [80, 60, 1, red], [120, 60, 1, red], [260, 60, 1, blue], [300, 60, 1, blue],
    [80, 82, 3, red], [260, 82, 3, blue],
    [80, 104, 2, white], [120, 104, 1, red], [260, 104, 1, blue], [280, 104, 2, white],
    [160, 126, 1, orange], [200, 126, 1, orange], [240, 126, 1, orange], [80, 126, 3, red], [260, 126, 3, blue],
    [80, 148, 1, red], [100, 148, 4, white], [180, 148, 2, orange], [220, 148, 3, white], [280, 148, 2, blue],
    [80, 170, 4, red], [240, 170, 4, blue],
    [80, 192, 3, orange], [140, 192, 1, red], [240, 192, 1, blue], [260, 192, 3, orange],
    [0, 214, 6, green], [120, 214, 8, green], [280, 214, 6, green],
  ];
  return (
    <>
      <rect width="400" height="240" fill="#6cc5f0" />
      <circle cx="200" cy="66" r="30" fill="#ffd500" />
      <rect x="160" y="170" width="80" height="44" fill="#22303c" />
      <rect y="230" width="400" height="10" fill={green} />
      {rows.map(([x, y, n, fill]) => (
        <Brick key={`${x}-${y}`} x={x} y={y} n={n} fill={fill} />
      ))}
      <path d="M110 55V22M290 55V22" stroke="#22303c" strokeWidth="4" />
      <path d="M112 22h30l-8 8l8 8h-30ZM292 22h30l-8 8l8 8h-30Z" fill="#ffd500" />
    </>
  );
}

function GardenScene() {
  return (
    <>
      <rect width="400" height="240" fill="#bfe0d6" />
      <path d="M0 132C70 96 150 104 220 122S340 104 400 116V240H0Z" fill="#8bb57a" />
      <Cypress x={36} y={164} h={96} fill="#2f5f45" />
      <Cypress x={66} y={168} h={74} fill="#3b7050" />
      <path d="M0 166C100 148 280 152 400 164V240H0Z" fill="#5d9456" />
      {/* Archery target */}
      <g>
        <path d="M300 150L282 222M324 150L342 222" stroke="#7a4a2c" strokeWidth="6" strokeLinecap="round" />
        <circle cx="312" cy="134" r="42" fill="#fff8ea" />
        <circle cx="312" cy="134" r="33" fill="#2b6ca3" />
        <circle cx="312" cy="134" r="23" fill="#d8483e" />
        <circle cx="312" cy="134" r="12" fill="#ffd257" />
        <path d="M314 132L366 96" stroke="#4b2e20" strokeWidth="4" strokeLinecap="round" />
        <path d="M366 96l4 -13l12 -7l-2 13l-10 8Z" fill="#fff8ea" />
      </g>
      {/* Horse */}
      <g fill="#8a4f2d">
        <path d="M112 216V168H124V216ZM130 216V170H141V216ZM196 216V168H208V216ZM212 216V164H223V216Z" />
        <path d="M108 160C106 138 122 132 144 134C168 136 186 134 196 124L214 84C218 74 226 70 234 70L238 60L245 71C252 76 262 90 268 100C271 106 266 113 259 112L240 105C236 122 230 140 226 160C222 180 206 180 190 176C170 172 150 176 132 176C116 176 109 172 108 160Z" />
      </g>
      <path d="M234 68C218 68 208 80 202 96C198 108 192 118 184 126C198 126 206 118 212 106C218 92 224 80 234 68Z" fill="#4b2e20" />
      <path d="M110 144C94 146 90 166 94 192C104 184 108 170 114 158Z" fill="#4b2e20" />
      <circle cx="244" cy="84" r="2.8" fill="#26160e" />
      <g fill="#4b2e20">
        <rect x="111" y="211" width="14" height="7" /><rect x="129" y="211" width="13" height="7" /><rect x="195" y="211" width="14" height="7" /><rect x="211" y="211" width="13" height="7" />
      </g>
      <path d="M0 218C120 210 280 212 400 220V240H0Z" fill="#47794a" />
      <g fill="#f3a6b4">
        {[24, 58, 92, 250, 366].map((x) => (
          <circle key={x} cx={x} cy={224} r="5" />
        ))}
      </g>
    </>
  );
}

function RoadScene() {
  return (
    <>
      <rect width="400" height="240" fill="#cfe8f2" />
      <circle cx="96" cy="84" r="28" fill="#ffd98a" />
      <rect y="112" width="400" height="60" fill="#3f97ad" />
      <path d="M0 132h70M110 146h60M210 128h54" stroke="#d8f0f2" strokeWidth="4" strokeLinecap="round" />
      <path d="M400 88C340 92 300 112 262 138S180 168 130 176H400Z" fill="#d9a878" />
      <path d="M400 80C350 84 312 100 280 122C320 116 360 112 400 112Z" fill="#7da06a" />
      <path d="M0 168H400V240H0Z" fill="#6f7480" />
      <path d="M0 168H400V176H0Z" fill="#f2e3c8" />
      <path d="M8 222H392" stroke="#ffe9b3" strokeWidth="5" strokeDasharray="30 22" />
      {/* Car with cases on the roof */}
      <rect x="166" y="96" width="44" height="26" rx="4" fill="#b04a35" />
      <path d="M180 96v-6h16v6" fill="none" stroke="#7a2f24" strokeWidth="4" />
      <rect x="214" y="104" width="34" height="18" rx="4" fill="#2b6ca3" />
      <path d="M156 124H258" stroke="#26313c" strokeWidth="4" strokeLinecap="round" />
      <path d="M126 194V168C126 160 132 156 140 155L156 130C158 127 161 126 165 126H246C251 126 254 128 257 132L272 154L294 160C302 162 306 168 306 176V194Z" fill="#fff8ea" />
      <path d="M166 135H200V155H152ZM208 135H244L258 155H208Z" fill="#7fb9cc" />
      <path d="M126 176H306V184H126Z" fill="#e2664f" />
      {[164, 266].map((x) => (
        <g key={x}>
          <circle cx={x} cy="194" r="17" fill="#26313c" />
          <circle cx={x} cy="194" r="7" fill="#cfd6da" />
        </g>
      ))}
    </>
  );
}

const SCENES: Record<Theme, () => React.JSX.Element> = { story: StoryScene, beach: BeachScene, bricks: BricksScene, garden: GardenScene, road: RoadScene };

export function Scene({ theme }: { theme: Theme }) {
  const Art = SCENES[theme];
  return (
    <svg className="scene" viewBox="0 0 400 240" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <Art />
    </svg>
  );
}
