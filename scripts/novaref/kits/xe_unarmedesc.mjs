/**
 * Unarmed ESCORTS given an attack order (unarmedesc, 2026-12-03; Matthew:
 * "I think escorts with no weapons just do nothing when you tell them to
 * attack another ship"). fnotarget / unarmed measured unarmed TARGETS; this
 * measures the player's own escorts that cannot shoot.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). The scaffold is
 * fnotarget's: kit sÿst 2153 Kit Fight Range (port spöb 2154 at 0,0)
 * rebuilt with no traffic and two decoration markers, spöb 1292 UE Near at
 * (200, 120) (233 px) and 1293 UE Far at (-260, -190) (322 px), both on
 * screen while the player sits on the port. ONE target per case, placed by
 * the landing offer mïsn 997 (bit 9357, AvailLoc 3 at Kit Fight Port):
 *   red    shïp 721 Kit Disc Red on Far, düde 560, AI 3 of the
 *          always-attacks gövt 362, ONE Kit Raider Gun (wëap 367, a
 *          20-damage turret): an ARMED hostile that shoots the player.
 *   yellow shïp 724 Kit Disc Yellow on Near, düde 559, AI 3, NO weapon:
 *          gövt 362 (an unarmed hostile, yellow corners in fnotarget) or,
 *          UE_MODE=tneutral, gövt 363 Kit Neutral.
 * Both immobile (Speed / Accel 0, Turn 30) and tough (Shield / Armor
 * 30000, no recharge) so the armed control cannot finish them in the watch.
 *
 * The player's hired escorts (pilot: 769, 726, 725, 720, 505, 507), each
 * its own colour, Speed / Accel 600, Turn 60, 4000 / 4000:
 *   769 blue    Kit Disc Blue Fixed, 2 x Kit Fixed Gun (wëap 368): the
 *               ARMED control (fixed guns never fire from a formation slot,
 *               E-fight wave 5, so any shooting is the order's).
 *   726 cyan    NO weapon (InherentAI 3).
 *   725 magenta Kit Disc Bay (wëap 298) with 2 Kit Bay Discs aboard (shïp
 *               602, green, given one Kit Raider Gun so a launched fighter
 *               can fight).
 *   720 white   Kit Disc Bay with 0 fighters.
 *   505 orange  UE Shell only (wëap 340: the Kit Raider Gun drawing its own
 *               ammo, AmmoType 212, MaxAmmo 10) with 0 rounds.
 *   507 purple  UE PD only (wëap 341: the Kit Raider Gun as point defense,
 *               Guidance 9).
 * UE_MODE=ai instead: every escort but the control UNARMED, InherentAI
 * cyan 3, magenta 1, white 2, orange 4 (purple 507 unarmed AI 3, not in
 * that pilot).
 *
 * UE_MODE: tarmed (red), tunarmed (yellow, gövt 362), tneutral (yellow, gövt
 * 363), untargeted (red), ai (red).
 *
 * Run-only ids: spöb 1292 / 1293, düde 559 / 560, wëap 340 / 341, mïsn 997,
 * bit 9357 (all reused from fnotarget / unarmed's run-only kits); overrides
 * kit shïp 505, 507, 602, 720, 721, 724, 725, 726, 769 for the run.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.UE_MODE ?? "tarmed";
const MODES = ["tarmed", "tunarmed", "tneutral", "untargeted", "ai"];
if (!MODES.includes(MODE)) throw new Error(`UE_MODE ${MODE}?`);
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
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const subMark = kit("spöb", 2046);
const marker = (id, name, x, y) => ({ type: "spöb", id, name, clone: subMark.clone, set: { ...subMark.set, x, y } });
const raider = kit("wëap", 367);
const weap = (id, name, set) => ({ type: "wëap", id, name, clone: raider.clone, set: { ...raider.set, ...set } });
const misnBase = {
    availStel: 2154, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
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
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (unarmedesc run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, govt, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai: 3, govt, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const arm = (id, ammo = 0, n = 1) => ({ weapons: [id, -1, -1, -1], weaponCounts: [n, 0, 0, 0], weaponAmmo: [ammo, 0, 0, 0] });
const bare = { weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 };
const target = { speed: 0, accel: 0, turn: 30, shield: 30000, armor: 30000, shieldRecharge: 0, armorRecharge: 0,
    ...bare, flags: 0, flags2: 0, strength: 50 };
const escort = { accel: 600, speed: 600, turn: 60, armor: 4000, shield: 4000, shieldRecharge: 0, armorRecharge: 0,
    mass: 50, freeMass: 100, cargo: 10, crew: 20, strength: 100, flags: 0, flags2: 0, ai: 3, cost: 10000 };
const ai = MODE === "ai";
const ESCORTS = {
    769: { ...escort, ...arm(368, 0, 2) },
    726: { ...escort, ...bare, ai: 3 },
    725: { ...escort, ...(ai ? bare : arm(298, 2)), ai: ai ? 1 : 3 },
    720: { ...escort, ...(ai ? bare : arm(298, 0)), ai: ai ? 2 : 3 },
    505: { ...escort, ...(ai ? bare : arm(340, 0)), ai: ai ? 4 : 3 },
    507: { ...escort, ...(ai ? bare : arm(341)), ai: 3 },
};
const red = MODE === "tarmed" || MODE === "untargeted" || ai;
const fight = kit("sÿst", 2153);

const resources = [
    { ...fight, set: { ...fight.set, spobs: [2154, 1292, 1293, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0 } },
    marker(1292, "UE Near", 200, 120),
    marker(1293, "UE Far", -260, -190),
    weap(340, "UE Shell", { ammoType: 340 - 128, maxAmmo: 10 }),
    weap(341, "UE PD", { guidance: 9 }),
    ...Object.entries(ESCORTS).map(([id, set]) => over("shïp", Number(id), set)),
    over("shïp", 602, arm(367)),
    over("shïp", 721, { ...target, ...arm(367) }),
    over("shïp", 724, target),
    dude(559, "UE Yellow", MODE === "tneutral" ? 363 : 362, 724),
    dude(560, "UE Red", 362, 721),
    ...misn(997, red ? "UE Far Red" : "UE Near Yellow", 9357, { shipDude: red ? 560 : 559, shipStart: red ? -3 : -2 }),
];

export default { name: `xe-unarmedesc-${MODE}`, resources };
