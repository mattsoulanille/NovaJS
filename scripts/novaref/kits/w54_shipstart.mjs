/**
 * Wave 54 (2026-12-16): how long after the player is in space does a
 * mission's ShipStart 1 ship ("jump in from hyperspace after a short
 * delay", EVN Bible mïsn ShipStart) arrive, where, and how fast? For the
 * NovaJS timer in Forgejo #411 (a guessed 2.0 s).
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). No new shared-kit
 * ids: everything here overrides kit resources for the run, plus the free
 * mïsn 997 and bit 9360.
 *
 * The arriving ship: kit shïp 721 Kit Disc Red (a 24 px red disc, no
 * running lights), Shield 600 / Armor 900, no recharge, one Kit Raider Gun
 * (wëap 367, 20-damage turret), Turn 60, Speed / Accel per mode; düde 560
 * "W54 Red", AI 3 of the always-hostile gövt 362 (W54_MODE=*n: the
 * neutral gövt 363, AI 4). Mission mïsn 997 (bit 9360, offered on landing,
 * AvailLoc 3), ShipStart 1, ShipGoal / ShipBehav -1, no cargo.
 *
 * Lift-off rig (modes l1, l4, slow, fast, l1n): kit sÿst 2153 Kit Fight
 * Range rebuilt with no traffic, only its port spöb 2154 at (0, 0); the
 * mission is offered there with ShipSyst -1.
 *
 * Jump rig (mode j1): kit sÿst 1469 Kit Chain Alpha and 1470 Kit Chain
 * Bravo linked ONLY to each other (`\` always picks the other one); the
 * Alpha start decoration spöb 1096 at (2000, 0) becomes a landable port
 * (Kit Fight Port's art and flags), so a take-off there can jump at once.
 * The mission is offered at spöb 1096 with ShipSyst 1470 (Bravo, no
 * stellar): the ship jumps in after the player arrives in Bravo.
 *
 * W54_MODE:
 *   l1    lift-off, ShipCount 1, Speed / Accel 300 (default)
 *   l4    lift-off, ShipCount 4
 *   slow  lift-off, ShipCount 1, Speed / Accel 50
 *   fast  lift-off, ShipCount 1, Speed / Accel 1000
 *   l1n   lift-off, ShipCount 1, neutral (gövt 363, AI 4)
 *   j1    jump arrival in Bravo, ShipCount 1, Speed / Accel 300
 *   re    (#412 / #413) the jump rig with the mission's ship in ALPHA
 *         (ShipSyst -1, offered at spöb 1096): the first take-off is 2,000 px
 *         off Alpha's centre (where an arrival is measured from), then the
 *         player jumps to Bravo and back (does a jump re-entry jump it in
 *         again?).
 *
 * Both jump modes put a decoration marker at each system's CENTRE (spöb
 * 1292 in Bravo, 1293 in Alpha: clones of Kit Sub Mark, free ids used
 * run-only), so the radar shows where the centre is.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.W54_MODE ?? "l1";
const MODES = {
    l1: { count: 1, speed: 300, neutral: false, jump: false },
    l4: { count: 4, speed: 300, neutral: false, jump: false },
    slow: { count: 1, speed: 50, neutral: false, jump: false },
    fast: { count: 1, speed: 1000, neutral: false, jump: false },
    l1n: { count: 1, speed: 300, neutral: true, jump: false },
    j1: { count: 1, speed: 300, neutral: false, jump: true },
    re: { count: 1, speed: 300, neutral: false, jump: true, alpha: true },
};
const M = MODES[MODE];
if (!M) throw new Error(`unknown W54_MODE ${MODE}`);

const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);
const none16 = Array(16).fill(-1);
const zero16 = Array(16).fill(0);
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set, extra = {}) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, ...extra, set: { ...r.set, ...set } };
};
const misnBase = {
    availStel: 2154, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 1, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 0,
};
const BIT = 9360;
const port = kit("spöb", 2154);
const fight = kit("sÿst", 2153);
const alpha = kit("sÿst", 1469);
const bravo = kit("sÿst", 1470);
const subMark = kit("spöb", 2046);

const resources = [
    over("shïp", 721, {
        speed: M.speed, accel: M.speed, turn: 60, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0,
        weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4, flags: 0, flags2: 0, strength: 50,
    }),
    {
        type: "düde", id: 560, name: "W54 Red", clone: "düde:128",
        set: { ai: M.neutral ? 4 : 3, govt: M.neutral ? 363 : 362, flags: 0, infoTypes: 0,
            ships: [721, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
    },
    {
        type: "mïsn", id: 997, name: "W54 ShipStart 1", clone: "mïsn:128",
        set: { ...misnBase, availBits: `b${BIT}`, onAccept: `!b${BIT}`, shipDude: 560, shipCount: M.count,
            ...(M.jump ? { availStel: 1096, shipSyst: M.alpha ? -1 : 1470 } : {}) },
    },
    { type: "dësc", id: 4000 + 997 - 128, text: `W54 ShipStart 1 (wave-54 run-only mission 997, bit ${BIT}, mode ${MODE}).` },
];
if (M.jump) {
    resources.push(
        { ...alpha, set: { ...alpha.set, links: [1470, ...none16].slice(0, 16), spobs: [1096, 1293, ...none16].slice(0, 16),
            dudes: none8, dudeProbs: zero8, avgShips: 0 } },
        { ...bravo, set: { ...bravo.set, links: [1469, ...none16].slice(0, 16), spobs: [1292, ...none16].slice(0, 16),
            dudes: none8, dudeProbs: zero8, avgShips: 0 } },
        { type: "spöb", id: 1292, name: "W54 Bravo Centre", clone: subMark.clone, set: { ...subMark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1293, name: "W54 Alpha Centre", clone: subMark.clone, set: { ...subMark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1096, name: "Kit Chain Start", clone: port.clone, set: { ...port.set, x: 2000, y: 0 } },
    );
} else {
    resources.push({ ...fight, set: { ...fight.set, spobs: [2154, ...none16].slice(0, 16), dudes: none8, dudeProbs: zero8, avgShips: 0 } });
}

export default { name: `w54-shipstart-${MODE}`, resources };
