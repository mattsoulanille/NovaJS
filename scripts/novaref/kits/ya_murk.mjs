/**
 * How the original draws murk (murk, 2026-12-03; Matthew: "Murk looks a bit
 * off in our version ... It's like it's removing color bit depth or
 * something. Can we measure what it looks like?").
 *
 * Run-only, STANDALONE plug-in (no test kit: installed alone with the stock
 * data). One system, sÿst 1900 "Murk Range", no traffic, no asteroids, no
 * links, with 16 decoration stellars (spöb flags 0, so `l` never selects
 * one) at known offsets from the start stellar at (0, 0), so ONE lossless
 * window shot holds the same sprite at many distances from the player:
 *   spöb 1300        (0, 0)            Forest Moon (Type 22, rlëD 2022, 48x48): the start
 *   spöb 1301-1305   (60..260, 0)      Forest Moon, east, every 50 px
 *   spöb 1306-1309   (0, 70..250)      Forest Moon, south, every 60 px
 *   spöb 1310-1313   (d, -d), d = 90, 150, 210, 265   Type 60, north-east
 *   spöb 1314-1315   (-150, 0), (-290, 0)              Type 60, west
 * (Type 60 was meant to be Mars, but a spöb's art is spïn 1000 + Type,
 * and spïn 1060 is the Triple Auroran Station, rlëD 2059, 108x140: the
 * runs used it as it is.)
 * Ids are free in the stock data (sÿst stop at 1127; spöb at 517 / 1400-1420).
 *
 * Env: MURK (sÿst Murk, default 0), BG (background colour, hex RRGGBB,
 * default 000000), LAYOUT ("probes" default; "far": the same moons pushed
 * out x2.5; not run in 2026-12-03). ESC=1: see below.
 */
const MURK = Number(process.env.MURK ?? 0);
const BG = parseInt(process.env.BG ?? "000000", 16);
const LAYOUT = process.env.LAYOUT ?? "probes";
const none16 = Array(16).fill(-1);
const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);

const FOREST = 22;
const STATION = 60;
const probes = [
    [0, 0, FOREST],
    ...[60, 110, 160, 210, 260].map((x) => [x, 0, FOREST]),
    ...[70, 130, 190, 250].map((y) => [0, y, FOREST]),
    ...[90, 150, 210, 265].map((d) => [d, -d, STATION]),
    [-150, 0, STATION], [-290, 0, STATION],
];
const scale = LAYOUT === "far" ? 2.5 : 1;

const spob = (k, [x, y, type]) => ({
    type: "spöb", id: 1300 + k, name: `Murk Probe ${k} ${x},${y}`, clone: "spöb:132",
    set: {
        x: Math.round(x * scale), y: Math.round(y * scale), type, flags: 0, tribute: 0, techLevel: 0,
        specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
        animDelay: 0, frame0Bias: 0,
    },
});

// ESC=1: the stock Vell-os Arrow (shïp 174, no running lights) carries the
// stock Wraith Cloaking Device (oütf 266) for the run, so hired Arrows
// cloak with the player (run-only override of a stock hull).
const ESC = process.env.ESC === "1";

export default {
    name: `ya-murk-${MURK}-${BG.toString(16).padStart(6, "0")}${LAYOUT === "far" ? "-far" : ""}${ESC ? "-esc" : ""}`,
    resources: [
        ...(ESC ? [{
            type: "shïp", id: 174, name: "Vell-os Arrow", clone: "shïp:174", override: true,
            set: { outfits: [266, -1, -1, -1], outfitCounts: [1, 0, 0, 0] },
        }] : []),
        {
            type: "sÿst", id: 1900, name: "Murk Range", clone: "sÿst:130",
            set: {
                x: 2000, y: 2000, links: none16, spobs: probes.map((_, k) => 1300 + k),
                dudes: none8, dudeProbs: zero8, avgShips: 0, govt: -1, buoy: -1, asteroids: 0,
                interference: 0, persons: none8, personProbs: zero8, murk: MURK, background: BG,
                asteroidTypes: 0, visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
            },
        },
        ...probes.map((p, k) => spob(k, p)),
    ],
};
