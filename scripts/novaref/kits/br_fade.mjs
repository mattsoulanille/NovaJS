/**
 * Border fade by zoom (borderfade, 2026-11-30): the Show Borders fade at
 * every star-map zoom level, for one or several systems and two govts.
 * Follows kits/br_borders.mjs (which found the fade's size and peak depend
 * on the zoom); this one lays out scene GROUPS 350 map units apart (so no
 * two groups' territory meets even at 42.1 %, where a fade fixed in screen
 * pixels would reach farthest in units), each found by name with the map's
 * Find (which centres it at window (354, 264)).
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's Shuttle):
 * sÿst 1710-1724, spöb 1110-1124, gövt 262-264 (the same gövt ids as
 * br_borders: never load the two together). Names are lower-case "zq..."
 * so Find matches nothing stock.
 *
 *   gövt 262 BF Teal   #33cdcf (ARPIA's teal), major
 *   gövt 263 BF Lime   #00ff00, Flags2 0x0002 (minor)
 *   gövt 264 BF Red    #ff0000, major (15 red levels, nothing else)
 *
 *   group (x, y)        systems (every one an inhabited 0x43 planet of
 *                       the system's govt, at the system centre)
 *   1 (2000,-1000)      zqteal: teal alone
 *   2 (2350,-1000)      zqlime: lime (minor) alone
 *   3 (2700,-1000)      zqred: red alone
 *   4 (3050,-1000)      zqnearl / zqnearr: teal + teal 50 apart (cores meet)
 *   5 (2000, -650)      zqfarl / zqfarr: teal + teal 90 apart (tails meet)
 *   6 (2350, -650)      zqtrl teal / zqtrr red, 70 apart (two majors)
 *   7 (2700, -650)      zqtgl teal / zqtgr lime, 50 apart (major + minor)
 *   8 (3050, -650)      zqtria / zqtrib / zqtric: a teal triangle, sides ~40
 *   start (2525,-1350)  zqstart, no govt, uninhabited pad (radiates nothing)
 */
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];

const TEAL = 262, LIME = 263, RED = 264;
const govt = (id, name, color, flags2) => ({
    type: "gövt", id, name, clone: "gövt:128",
    set: {
        voiceType: -1, flags: 0, flags2, scanFine: 0, crimeTol: 10, smugPenalty: 0,
        disabPenalty: 50, boardPenalty: 50, killPenalty: 100, shootPenalty: 0, initialRec: 0,
        maxOdds: 1000, classes: [id, -1, -1, -1], allies: none4, enemies: none4, skillMult: 100,
        scanMask: 0, commName: name.slice(0, 15), targetCode: "", require: 0, inhJam: zero4,
        mediumName: name, color, shipColor: color,
    },
});
const system = (id, name, x, y, govtId, spobs) => ({
    type: "sÿst", id, name, clone: "sÿst:130",
    set: {
        x, y, links: none16, spobs: [...spobs, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0, govt: govtId, buoy: -1, asteroids: 0,
        interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
        visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
    },
});
const planet = (id, name, govtId, flags) => ({
    type: "spöb", id, name, clone: "spöb:138",
    set: {
        x: 0, y: 0, flags, govt: govtId, tribute: 0, techLevel: 1, specialTech: [-1, -1, -1],
        specialTech2: [-1, -1, -1, -1, -1], minStatus: -32767, custPic: -1, custSnd: -1,
        defenseDude: -1, defenseCount: 0, flags2: 0, hyperlinks: none8, onDominate: "",
        onRelease: "", landingFee: 0, gravity: 0, weapon: -1, strength: 0, deadType: -1,
        deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
    },
});

/** [name, x, y, govt]: every one gets its own inhabited planet. */
export const SITES = [
    ["zqteal", 2000, -1000, TEAL],
    ["zqlime", 2350, -1000, LIME],
    ["zqred", 2700, -1000, RED],
    ["zqnearl", 3025, -1000, TEAL],
    ["zqnearr", 3075, -1000, TEAL],
    ["zqfarl", 1955, -650, TEAL],
    ["zqfarr", 2045, -650, TEAL],
    ["zqtrl", 2315, -650, TEAL],
    ["zqtrr", 2385, -650, RED],
    ["zqtgl", 2675, -650, TEAL],
    ["zqtgr", 2725, -650, LIME],
    ["zqtria", 3030, -662, TEAL],
    ["zqtrib", 3070, -662, TEAL],
    ["zqtric", 3050, -627, TEAL],
];
export const START = { sys: 1710, spob: 1110 };

const resources = [
    govt(TEAL, "BF Teal", 0x33cdcf, 0),
    govt(LIME, "BF Lime", 0x00ff00, 0x0002),
    govt(RED, "BF Red", 0xff0000, 0),
    system(START.sys, "zqstart", 2525, -1350, -1, [START.spob]),
    planet(START.spob, "zqstart pad", -1, 0x21),
];
SITES.forEach(([name, x, y, g], i) => {
    resources.push(system(1711 + i, name, x, y, g, [1111 + i]));
    resources.push(planet(1111 + i, `${name} port`, g, 0x43));
});

export default { name: "br-fade", resources };
