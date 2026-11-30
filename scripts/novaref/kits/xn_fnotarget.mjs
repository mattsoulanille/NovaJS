/**
 * `f` with no target (fnotarget, 2026-11-29; Matthew: "`F` without a target
 * selected should tell escorts to generally go attack things that are iff
 * hostile to the player. I don't think it changes their target if they're
 * already attacking stuff."). With hostiles present, does an untargeted `f`
 * send the escorts after them, which one first, and do they move on after a
 * kill? Does it keep a target they already attack? Neutrals? A hostile that
 * arrives later?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Kit sÿst 2153 Kit
 * Fight Range (port spöb 2154 at 0,0) is rebuilt for the run: no traffic,
 * and two decoration markers (clones of Kit Sub Mark, spöb flags 0x20),
 * spöb 1292 FN Near at (200, 120) (nav default 2, 233 px) and 1293 FN Far
 * at (-260, -190) (nav default 3, 322 px), both inside the play area while
 * the player sits on the port.
 *
 * Targets (kit disc hulls overridden for the run): shïp 724 Kit Disc Yellow
 * (on Near) and 721 Kit Disc Red (on Far), immobile (Speed / Accel 0, Turn
 * 30), Shield 600 / Armor 900, no recharge, armed with ONE Kit Raider Gun
 * (wëap 367, a 20-damage turret) so they shoot the player and read as
 * hostile (the first take's UNARMED hostile yellow was never engaged);
 * düde 559 (yellow) / 560 (red), AI 3 of the always-hostile gövt 362
 * (FN_MODE=neutral: gövt 363 Kit Neutral, unarmed). Missions (AvailLoc 3 at
 * Kit Fight Port, ShipSyst -1, no goal): mïsn 997 (bit 9357, the landing
 * offer) puts the yellow on Near; kit mïsn 1049 (bit 9284, overridden for
 * the run) is a Mission BBS job (AvailLoc 0, DispWeight 30000) at the same
 * port that puts the red on Far. So ONE landing places both. (The first
 * take chained a second landing offer, which never came: yardoffer, an
 * accept whose mission stays active brings no offer until the next system
 * entry.)
 *
 * FN_MODE:
 *   two      (default) both hostile, both armed.
 *   unarmed  both hostile, both unarmed (the first take).
 *   neutral  both of the neutral gövt 363, unarmed.
 *   mixed    the yellow (Near) unarmed, the red (Far) armed: an attacker
 *            farther than a hostile that does not shoot.
 *   swap     as two, with the places swapped: the yellow on Far, the red
 *            on Near (is a pick by place or by ship?).
 *   mirror   as two, with the markers mirrored through the port: Near at
 *            (-200, -120), Far at (260, 190) (two and swap both went for
 *            the ship at Far, up-left: the farther one, or the up-left
 *            one?).
 *   late     kit mïsn 1073 (bit 9359, overridden) instead: ONE red, mobile
 *            (Speed / Accel 300) and armed with the Kit Raider Gun, that
 *            jumps in after the take-off (ShipStart 1): a hostile arriving
 *            after the order.
 *
 * The player's own bay fighters (kit wëap 298 Kit Disc Bay, shïp 602 Kit
 * Bay Disc, green) get one Kit Fixed Gun (wëap 368) so they can fight.
 * Hired escorts are kit shïp 769 Kit Disc Blue Fixed (blue, 2 x wëap 368
 * fixed guns): fixed guns never fire from a formation slot (E-fight wave
 * 5), so any shooting is the order's.
 *
 * Run-only ids: spöb 1292 / 1293 (free), düde 559 / 560 (free), mïsn 997
 * (free) and kit mïsn 1049 / 1073, bits 9357, 9359 and kit bit 9284.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.FN_MODE ?? "two";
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
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (fnotarget run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, ai, govt, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai, govt, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const target = { speed: 0, accel: 0, turn: 30, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, flags: 0, flags2: 0, strength: 50 };
const raiderGun = { weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 };
const govt = MODE === "neutral" ? 363 : 362;
const mirror = MODE === "mirror";
const yellowArmed = MODE === "two" || MODE === "swap" || mirror;
const redArmed = MODE === "two" || MODE === "swap" || mirror || MODE === "mixed" || MODE === "late";
const swap = MODE === "swap";
const fight = kit("sÿst", 2153);

const resources = [
    { ...fight, set: { ...fight.set, spobs: [2154, 1292, 1293, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0 } },
    marker(1292, "FN Near", mirror ? -200 : 200, mirror ? -120 : 120),
    marker(1293, "FN Far", mirror ? 260 : -260, mirror ? 190 : -190),
    over("shïp", 724, yellowArmed ? { ...target, ...raiderGun } : target),
    over("shïp", 721, { ...target, ...(redArmed ? raiderGun : {}), ...(MODE === "late" ? { speed: 300, accel: 300 } : {}) }),
    dude(559, "FN Yellow", 3, govt, 724),
    dude(560, "FN Red", 3, govt, 721),
    over("shïp", 602, { weapons: [368, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 }),
];
if (MODE === "late") {
    resources.push(...misn(1073, "FN Late Red", 9359, { shipDude: 560, shipStart: 1 }));
} else {
    resources.push(...misn(997, "FN Near Yellow", 9357, { shipDude: 559, shipStart: swap ? -3 : -2 }));
    resources.push(...misn(1049, "FN Far Red", 9284, { shipDude: 560, shipStart: swap ? -2 : -3, availLoc: 0, dispWeight: 30000 }));
}

export default { name: `xn-fnotarget-${MODE}`, resources };
