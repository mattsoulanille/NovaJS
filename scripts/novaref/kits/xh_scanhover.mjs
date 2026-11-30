/**
 * What an AI 4 scanner does AFTER it has scanned the player (scanhover,
 * 2026-11-30). Matthew's playtest: a Fed patrol boat "is scanning my ship
 * repeatedly and is just essentially trying to hold position over my ship.
 * I think in original nova, they don't need to get this close to scan, and
 * after scanning me, they go scan something else and only then come back to
 * scan me again". Waves 16-19 saw kit cutters sit 23-51 px from a clean
 * pilot for 8+ minutes, but in systems with nothing else in them.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Kit sÿst 2069 Kit
 * Scan Range (gövt 354 Kit Customs: ScanMask 0x0001, ScanFine 500, Smug 50,
 * CrimeTol 10; port spöb 2069 at 0,0; linked only to 2068 Kit Scan Gate)
 * is rebuilt for the run: its traffic is the kit's AI 4 Kit Customs Cutter
 * (düde 336, shïp 855, the red disc, Speed 300, one Kit Escort Gun) and,
 * per SH_MODE, green AI 1 traders of the neutral gövt 363 (düde 559, kit
 * shïp 722 Kit Disc Green overridden to Speed / Accel 300, Turn 30). Two
 * decoration markers (clones of Kit Sub Mark, spöb flags 0x20) are added:
 * spöb 1292 SH Still at (230, 140) (nav default 2, 269 px) and 1293 SH
 * Wreck at (-240, -160) (nav default 3, 288 px), both on screen while the
 * player sits on the port.
 *
 * Placed by ONE landing at Kit Scan Port (fnotarget's recipe): mïsn 997
 * (bit 9357, the landing offer) puts düde 560 SH Still (kit shïp 724 Kit
 * Disc Yellow, immobile: Speed / Accel 0, Turn 30) of the neutral 363, AI 1,
 * on SH Still; kit mïsn 1049 (bit 9284, overridden for the run: a Mission
 * BBS job, DispWeight 30000) puts düde 561 SH Derelict (kit shïp 725 Kit
 * Disc Magenta, immobile) of the run-only gövt 283 SH Derelicts (Flags
 * 0x0800: its ships start disabled) on SH Wreck.
 *
 * SH_MODE:
 *   others  (default) cutters 30 / green traders 70, AvgShips 4.
 *   placed  cutters only, AvgShips 1 (the placed yellow and magenta are
 *           the only other ships).
 *   jump    as others; the pilot starts at Kit Scan Gate and jumps in (no
 *           landing, nothing placed).
 *
 * Run-only ids: spöb 1292 / 1293, düde 559-561, gövt 283, mïsn 997 and kit
 * mïsn 1049, bits 9357 and kit bit 9284; kit shïp 722 / 724 / 725 and sÿst
 * 2069 overridden.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.SH_MODE ?? "others";
const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);
const none16 = Array(16).fill(-1);
const zero16 = Array(16).fill(0);
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const subMark = kit("spöb", 2046);
const marker = (id, name, x, y) => ({ type: "spöb", id, name, clone: subMark.clone, set: { ...subMark.set, x, y } });
const misnBase = {
    availStel: 2069, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: -2, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 0,
};
const misn = (id, name, bit, set) => [
    { type: "mïsn", id, name, clone: "mïsn:128",
        set: { ...misnBase, availBits: `b${bit}`, onAccept: `!b${bit}`, ...set } },
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (scanhover run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, ai, govtId, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai, govt: govtId, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
// testkit's gövt base (its govt() helper is not exported).
const govt = (id, name, set = {}) => ({
    type: "gövt", id, name, clone: "gövt:128",
    set: {
        voiceType: -1, flags: 0, flags2: 0, scanFine: 0, crimeTol: 10, smugPenalty: 0,
        disabPenalty: 50, boardPenalty: 50, killPenalty: 100, shootPenalty: 0, initialRec: 0,
        maxOdds: 1000, classes: none4, allies: none4, enemies: none4, skillMult: 100,
        scanMask: 0, commName: name.slice(0, 15), targetCode: "", require: 0, inhJam: zero4,
        mediumName: name, ...set,
    },
});
const unarmed = { weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 };
const still = { speed: 0, accel: 0, turn: 30, shield: 3000, armor: 3000, ...unarmed, flags: 0, flags2: 0, strength: 20 };

const TRAFFIC = {
    others: { dudes: [336, 559], probs: [30, 70], avgShips: 4 },
    placed: { dudes: [336], probs: [100], avgShips: 1 },
    jump: { dudes: [336, 559], probs: [30, 70], avgShips: 4 },
};
const traffic = TRAFFIC[MODE];
if (!traffic) throw new Error(`SH_MODE ${MODE}?`);
const range = kit("sÿst", 2069);

const resources = [
    { ...range, set: { ...range.set, spobs: [2069, 1292, 1293, ...none16].slice(0, 16),
        dudes: [...traffic.dudes, ...none8].slice(0, 8), dudeProbs: [...traffic.probs, ...zero8].slice(0, 8),
        avgShips: traffic.avgShips } },
    marker(1292, "SH Still", 230, 140),
    marker(1293, "SH Wreck", -240, -160),
    govt(283, "SH Derelicts", { flags: 0x0800 }),
    // Green mobile trader (the kit's 600 px/s disc slowed to the cutter's 300).
    over("shïp", 722, { speed: 300, accel: 300, turn: 30, ...unarmed, ai: 1 }),
    over("shïp", 724, { ...still, ai: 1 }),
    over("shïp", 725, { ...still, ai: 1 }),
    dude(559, "SH Trader", 1, 363, 722),
    dude(560, "SH Still", 1, 363, 724),
    dude(561, "SH Derelict", 1, 283, 725),
    ...misn(997, "SH Still Yellow", 9357, { shipDude: 560, shipStart: -2 }),
    ...misn(1049, "SH Derelict Magenta", 9284, { shipDude: 561, shipStart: -3, availLoc: 0, dispWeight: 30000 }),
];

export default { name: `xh-scanhover-${MODE}`, resources };
