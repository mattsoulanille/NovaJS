/**
 * Planet fire and bystanders (stellarff, 2026-11-30). Matthew: "Rebel II's
 * spöb-based ion cannon, when firing at pirates, can accidentally hit me. I
 * don't think this is possible in original nova." Do an armed stellar's
 * shots, fired at an enemy, hit a ship in the way that is NOT that enemy:
 * the player (not hostile to it), an NPC of the stellar's own government,
 * a neutral NPC?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). The scaffold is
 * unarmed's (kits/xu_unarmed.mjs): kit sÿst 2153 Kit Fight Range (owner
 * 363, port spöb 2154 at 0,0) rebuilt with no traffic, two markers and an
 * ARMED stellar:
 *
 *   spöb 1292 SF Mid    nav default 2: the bystander disc's place
 *   spöb 1293 SF End    nav default 3: the enemy disc's place
 *   spöb 1294 SF Gun    nav default 4: the armed stellar, landable (0x01),
 *                       of the neutral kit gövt 363, a stock planet weapon
 *                       (wëap 197 Turreted Railgun (400mm), 196 Enormous
 *                       Blaster Turret or 198 Enormous Ion Turret: the
 *                       Rebel II gun), Flags2 0 (fires on any enemy)
 *
 * Gun, Mid and End sit on one line, Gun -160 px and End +160 px from Mid's
 * x. WHO puts the PLAYER on the line (the line is y = 0, through the port
 * the player lifts off from, with the bystander parked off it at (0, -220))
 * or the BYSTANDER (the line is y = -200, Mid at (0, -200); the player sits
 * 200 px off it on the port).
 *
 * Ships (both immobile: Speed / Accel 0, Turn 30, no recharge, unarmed):
 *   End  shïp 721 Kit Disc Red, AI 4 of gövt 344 Kit Xeno (xenophobic): the
 *        stellar's enemy (arena A2: an armed stellar fires on an unarmed
 *        xenophobic NPC on sight), shield / armor 5000 / 5000;
 *   Mid  shïp 724 Kit Disc Yellow, AI 3, shield / armor 600 / 900, of gövt
 *        363 (the stellar's own) or -1 (independent: neutral to it).
 * mïsn 997 (bit 9357, the landing offer) places Mid (ShipStart -2); kit
 * mïsn 1049 (bit 9284, overridden: a BBS job, DispWeight 30000) End
 * (ShipStart -3). ONE landing places both.
 *
 * SF_MODE = <gun>-<who>, gun rail / blast / ion, who player / same /
 * neutral / enemy. `enemy` makes Mid a second enemy, End's twin (AI 4 of
 * gövt 344, 5000 / 5000) on the line: does a shot at one enemy that misses
 * it hit the other? (In both enemy runs every shot hit the near one, so
 * the question stayed open.) `enemyfar` swaps the two markers' places: the
 * FIRST-placed enemy (yellow, the landing offer's) sits at End and the red
 * at Mid, to see whether the stellar ever fires at the far one through the
 * near one.
 *
 * Run-only ids: spöb 1292-1294, düde 559 / 560, mïsn 997 and kit mïsn
 * 1049, bits 9357 and kit bit 9284 (unarmed's and pdships', reused).
 */
import testkit from "./testkit.mjs";

const MODE = process.env.SF_MODE ?? "rail-player";
const [gunName, who] = MODE.split("-");
const GUNS = { rail: 197, blast: 196, ion: 198 };
const gun = GUNS[gunName];
if (!gun || !["player", "same", "neutral", "enemy", "enemyfar"].includes(who)) throw new Error(`SF_MODE ${MODE}?`);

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
const marker = (id, name, x, y, set = {}) => ({ type: "spöb", id, name, clone: subMark.clone, set: { ...subMark.set, x, y, ...set } });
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
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (stellarff run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, ai, govt, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai, govt, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const still = { speed: 0, accel: 0, turn: 30, shieldRecharge: 0, armorRecharge: 0,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, flags: 0, flags2: 0, strength: 50 };

const lineY = who === "player" ? 0 : -200;
const enemy = who.startsWith("enemy");
const mid = who === "player" ? [0, -220] : who === "enemyfar" ? [160, -200] : [0, -200];
const end = who === "enemyfar" ? [0, -200] : [160, lineY];
const fight = kit("sÿst", 2153);

const resources = [
    { ...fight, set: { ...fight.set, spobs: [2154, 1292, 1293, 1294, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0 } },
    marker(1292, "SF Mid", mid[0], mid[1]),
    marker(1293, "SF End", end[0], end[1]),
    marker(1294, "SF Gun", -160, lineY, { flags: 0x01, govt: 363, weapon: gun, flags2: 0 }),
    over("shïp", 724, enemy ? { ...still, shield: 5000, armor: 5000 } : { ...still, shield: 600, armor: 900 }),
    over("shïp", 721, { ...still, shield: 5000, armor: 5000 }),
    enemy ? dude(559, "SF Mid", 4, 344, 724) : dude(559, "SF Mid", 3, who === "neutral" ? -1 : 363, 724),
    dude(560, "SF End", 4, 344, 721),
    ...misn(997, "SF Mid Yellow", 9357, { shipDude: 559, shipStart: -2 }),
    ...misn(1049, "SF End Red", 9284, { shipDude: 560, shipStart: -3, availLoc: 0, dispWeight: 30000 }),
];

export default { name: `xt-stellarff-${MODE}`, resources };
