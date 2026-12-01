/**
 * Border radiators (borders, 2026-11-30): which explored systems draw Show
 * Borders territory? Background: with Matthew's ARPIA plug-in the original
 * draws NO border around stock Korell (sÿst 414 / 611: gövt 136 Vell-os,
 * Flags2 0x0002 "minor", Color #c3c310), while NovaJS draws a yellow one.
 * Korell has two things NovaJS's radiator rule might be wrong about at once:
 * its govt is MINOR, and its only stellar with spöb Flags 0x0020 clear (the
 * "inhabited" test of the M5-leftover experiment) is a HYPERGATE, HG-V0b
 * (spöb 1403, Flags2 0x1000, owned by gövt 183 "Hypergate"); the planet
 * Korell itself is 0x0020 uninhabited. Each cell below separates one of
 * them. Every cell is explored and unlinked, 130 map units from its
 * neighbours (so no two discs of the 62.5-unit model meet).
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's stock Shuttle
 * flies): sÿst 1700-1707, spöb 1100-1110, gövt 262-263 (stock sÿst stop at
 * 1127, spöb at 517 / 1400-1420, gövt at 195). Stock gövt 136 (Vell-os) and
 * 183 (Hypergate) are referenced, not overridden. Far from every stock
 * system (the nearest is ~1,340 units away).
 *
 *   gövt 262 BR Major   Color #33cdcf (ARPIA's teal), Flags2 0
 *   gövt 263 BR Minor   Color #00ff00, Flags2 0x0002
 *
 *   sÿst 1700 BR Start  (1600,-1000) govt -1:  spöb 1100 landable,
 *                           uninhabited (0x21): the start, radiates nothing
 *   sÿst 1701 BR Ctrl   (1600, -870) Major:  spöb 1101 inhabited planet
 *                           (0x43) -- the control, must radiate teal
 *   sÿst 1702 BR MinorP (1470,-1000) Minor:  spöb 1102 inhabited planet
 *                           -- does an isolated MINOR govt draw at all?
 *   sÿst 1703 BR GateM  (1730,-1000) Major:  spöb 1103 hypergate of Major
 *                           only -- does a gate alone count as inhabited?
 *   sÿst 1704 BR Gate183 (1600,-1130) Major: spöb 1104 hypergate of gövt
 *                           183 only (Korell's gate, in a MAJOR system)
 *   sÿst 1705 BR VellosP (1470,-1130) gövt 136: spöb 1105 inhabited planet
 *                           -- stock Vell-os with ordinary people
 *   sÿst 1706 BR Korell (1730,-1130) gövt 136: spöb 1106 uninhabited
 *                           planet (0x21) + spöb 1107 hypergate of gövt 183
 *                           -- Korell's own make-up, stock-free
 *   sÿst 1707 BR MajorUnl (1470, -870) Major: spöb 1108 planet with Flags
 *                           0 (decoration: not landable, 0x0020 clear) --
 *                           a second "inhabited" reading, no gate
 */
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];

const MAJOR = 262, MINOR = 263, VELLOS = 136, HG = 183;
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
const spob = (id, name, x, y, clone, set) => ({
    type: "spöb", id, name, clone: `spöb:${clone}`,
    set: {
        x, y, tribute: 0, techLevel: 1, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
        ...set,
    },
});
// The kit's hypergate recipe (so_stellarowner.mjs): spöb 1400's art, Type 1.
const gate = (id, name, govtId, links) => spob(id, name, 0, 0, 1400, {
    type: 1, flags: 0x11, flags2: 0x1000, govt: govtId, minStatus: -32767, techLevel: 0,
    custPic: 37, custSnd: 120, hyperlinks: [...links, ...none8].slice(0, 8),
});
const planet = (id, name, x, y, govtId, flags) => spob(id, name, x, y, 138, { flags, govt: govtId });

export default {
    name: "br-borders",
    resources: [
        govt(MAJOR, "BR Major", 0x33cdcf, 0),
        govt(MINOR, "BR Minor", 0x00ff00, 0x0002),
        system(1700, "BR Start", 1600, -1000, -1, [1100]),
        planet(1100, "BR Start Pad", 0, 0, -1, 0x21),
        system(1701, "BR Ctrl", 1600, -870, MAJOR, [1101]),
        planet(1101, "BR Ctrl Port", 0, 0, MAJOR, 0x43),
        system(1702, "BR MinorP", 1470, -1000, MINOR, [1102]),
        planet(1102, "BR Minor Port", 0, 0, MINOR, 0x43),
        system(1703, "BR GateM", 1730, -1000, MAJOR, [1103]),
        gate(1103, "BR Gate M", MAJOR, [1104, 1107]),
        system(1704, "BR Gate183", 1600, -1130, MAJOR, [1104]),
        gate(1104, "BR Gate 183", HG, [1103, 1107]),
        system(1705, "BR VellosP", 1470, -1130, VELLOS, [1105]),
        planet(1105, "BR Vellos Port", 0, 0, VELLOS, 0x43),
        system(1706, "BR Korell", 1730, -1130, VELLOS, [1106, 1107]),
        planet(1106, "BR Korell", 0, 0, -1, 0x21),
        gate(1107, "BR Gate K", HG, [1103, 1104]),
        system(1707, "BR MajorUnl", 1470, -870, MAJOR, [1108]),
        planet(1108, "BR Major Deco", 0, 0, MAJOR, 0),
    ],
};
