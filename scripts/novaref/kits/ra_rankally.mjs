/**
 * Rank of an ALLIED govt (rankally, 2026-11-29): does a ränk with Flags
 * 0x0200 ("All planets of the affiliated government will let the player
 * land when he has this rank, regardless of their MinStatus field") open a
 * stellar of ANOTHER govt that is allied with, or a classmate of, the
 * rank's govt? Background: Matthew's ARPIA plug-in. HG-P-153 (arpia:522)
 * is a gate of ARPIA (arpia:197: classes [13], allies [13, 55]) with
 * MinStatus 45 in the independent, unlinked P-153; the pilot holds
 * ränk ";ArpiaHyp" (arpia:162, Flags 0x0208) affiliated with Arpia
 * (arpia:196: classes [55, 13, 90], allies [17, 2, 10, 16]). The two govts
 * share class 13 and ARPIA lists both of Arpia's classes 13 and 55 as
 * allies; Arpia lists neither of ARPIA's. Reference "stellarowner" showed a
 * rank of the gate's OWN govt opens it (t_rank2); this asks about the ally.
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's stock
 * Shuttle flies). Ids: sÿst 1540-1546, spöb 1330-1336, gövt 272-277,
 * ränk 171-172 (free beside the kit; do not install beside
 * so_stellarowner.mjs only because both clone the same stock records).
 *
 *   gövt 272 RA Rank A   classes [272, 273]            (the rank's govt;
 *                         ARPIA's Arpia 196)
 *   gövt 273 RA Gate B   classes [273], allies [273, 272] (ARPIA's ARPIA
 *                         197: classmate of A AND allied with A's classes)
 *   gövt 274 RA Ally C   classes [274], allies [272]   (allied with A's
 *                         class, no shared class)
 *   gövt 275 RA Mate D   classes [273]                 (classmate of A only)
 *   gövt 276 RA Liked E  classes [276]                 (A's rank-govt F lists
 *   gövt 277 RA Rank F   classes [277], allies [276]    E's class as ally)
 *   ränk 171 RA Land A   affiliated A, Flags 0x0200
 *   ränk 172 RA Land F   affiliated F, Flags 0x0200
 *   sÿst 1540 RA Home    (govt A): spöb 1330 RA Gate Home, an OPEN gate of A
 *                         (MinStatus -32767) linking every test gate.
 *   sÿst 1541-1545 RA X-A / X-B / X-C / X-D / X-E (govt -1, NO links), each
 *                         one hypergate at (0,0), MinStatus 45, of govt
 *                         A / B / C / D / E (spöb 1331-1335) -> 1330.
 *
 * Pilots start ON a test gate with record 0 everywhere (Enter Ship), so the
 * first `l` answers for the gate: "Hypergate usage denied." or a clearance
 * (and the second `l` opens the gate map).
 */
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);

const A = 272, B = 273, C = 274, D = 275, E = 276, F = 277;
const four = list => [...list, ...none4].slice(0, 4);
const govt = (id, name, classes, allies = []) => ({
    type: "gövt", id, name, clone: "gövt:128",
    set: {
        voiceType: -1, flags: 0, flags2: 0, scanFine: 0, crimeTol: 10, smugPenalty: 0,
        disabPenalty: 50, boardPenalty: 50, killPenalty: 100, shootPenalty: 0, initialRec: 0,
        maxOdds: 1000, classes: four(classes), allies: four(allies), enemies: none4, skillMult: 100,
        scanMask: 0, commName: name.slice(0, 15), targetCode: "", require: 0, inhJam: zero4,
        mediumName: name,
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
// The kit's hypergate (wave 28's Kit Gate Deny): spöb 1400's art, Type 1,
// Flags 0x11 / Flags2 0x1000 like ARPIA's gates and the stellarowner rig's.
const gate = (id, name, govtId, minStatus, links) => ({
    type: "spöb", id, name, clone: "spöb:1400",
    set: {
        x: 0, y: 0, tribute: 0, techLevel: 0, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: govtId, minStatus, custPic: 37, custSnd: 120, defenseDude: -1, defenseCount: 0,
        flags: 0x11, flags2: 0x1000, type: 1, hyperlinks: [...links, ...none8].slice(0, 8),
        onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
    },
});
const rank = (id, name, affil) => ({
    type: "ränk", id, name, clone: "ränk:128",
    set: { "@0:i16": 1, "@2:i16": affil, "@4:i16": 100, "@6:i32": 0, "@10:i32": 0, "@22:i16": 0x0200 },
});

export default {
    name: "ra-rankally",
    resources: [
        govt(A, "RA Rank A", [272, 273]),
        govt(B, "RA Gate B", [273], [273, 272]),
        govt(C, "RA Ally C", [274], [272]),
        govt(D, "RA Mate D", [273]),
        govt(E, "RA Liked E", [276]),
        govt(F, "RA Rank F", [277], [276]),
        rank(171, "RA Land A", A),
        rank(172, "RA Land F", F),
        system(1540, "RA Home", 1300, 1720, A, [1330]),
        gate(1330, "RA Gate Home", A, -32767, [1331, 1332, 1333, 1334, 1335]),
        system(1541, "RA X-A", 1360, 1720, -1, [1331]),
        gate(1331, "RA Gate A", A, 45, [1330]),
        system(1542, "RA X-B", 1420, 1720, -1, [1332]),
        gate(1332, "RA Gate B", B, 45, [1330]),
        system(1543, "RA X-C", 1480, 1720, -1, [1333]),
        gate(1333, "RA Gate C", C, 45, [1330]),
        system(1544, "RA X-D", 1540, 1720, -1, [1334]),
        gate(1334, "RA Gate D", D, 45, [1330]),
        system(1545, "RA X-E", 1600, 1720, -1, [1335]),
        gate(1335, "RA Gate E", E, 45, [1330]),
    ],
};
