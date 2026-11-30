/**
 * What counts as ARMED for an always-hostile warship's IFF (unarmed,
 * 2026-11-29). fnotarget found an immobile UNARMED AI 3 of the
 * always-attacks gövt 362 shows YELLOW target corners while its armed twin
 * shows RED, and wave 36 that an unarmed AI 3 of an always-hostile govt
 * never approaches the player. Which kinds of "armed" turn it red?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). The scaffold is
 * fnotarget's (its run-only kit xn_fnotarget.mjs): kit sÿst 2153 Kit Fight
 * Range (port spöb 2154 at 0,0) rebuilt with no traffic and two decoration
 * markers, spöb 1292 UA Near at (200, 120) (233 px) and 1293 UA Far at
 * (-260, -190) (322 px). shïp 724 Kit Disc Yellow sits on Near and 721 Kit
 * Disc Red on Far, immobile (Speed / Accel 0, Turn 30), Shield 600 / Armor
 * 900, no recharge, düde 559 / 560, AI 3 of the always-hostile gövt 362.
 * mïsn 997 (bit 9357, the landing offer) places the yellow; kit mïsn 1049
 * (bit 9284, overridden: a Mission BBS job, DispWeight 30000) the red. ONE
 * landing places both.
 *
 * Run-only weapons (ids not in the kit, clones of kit wëap 367 Kit Raider
 * Gun, a 20-damage turret, Reload 20):
 *   340 UA Shell   the turret with AmmoType 212 (draws its own ammo).
 *   341 UA PD      the turret as a point-defense turret (Guidance 9).
 *   342 UA NoAI    the turret with Flags2 0x0100 ("AI ships won't use").
 * and kit wëap 298 Kit Disc Bay (carries shïp 602 Kit Bay Disc, green, given
 * one Kit Raider Gun here so a launched fighter can fight).
 *
 * UA_MODE (Near yellow / Far red):
 *   bay      bay with 2 fighters        / bay with 0 fighters
 *   ammo     UA Shell with 0 rounds     / UA Shell with 2 rounds (fires
 *                                          at the player, then is empty)
 *   ammo2    UA Shell with 10 rounds    / kit wëap 289 Kit Ammo Missile
 *            (its MaxAmmo)                  with 5 rounds (wave 15 W1's
 *                                           missile-only hull's weapon)
 *   ammomove as ammo2, both discs mobile (Speed / Accel 300)
 *   pd       UA PD only                 / UA NoAI only
 *   provoke  unarmed                    / unarmed (the player shoots the
 *                                          yellow; the red is the control)
 *   control  unarmed                    / Kit Raider Gun (fnotarget mixed)
 *
 * Run-only ids: spöb 1292 / 1293, düde 559 / 560, wëap 340-342, mïsn 997 and
 * kit mïsn 1049, bits 9357 and kit bit 9284.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.UA_MODE ?? "control";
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
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (unarmed run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai: 3, govt: 362, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const target = { speed: 0, accel: 0, turn: 30, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, flags: 0, flags2: 0, strength: 50 };
const arm = (id, ammo = 0) => ({ weapons: [id, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [ammo, 0, 0, 0] });
const KITS = {
    bay: [arm(298, 2), arm(298, 0)],
    ammo: [arm(340, 0), arm(340, 2)],
    ammo2: [arm(340, 10), arm(289, 5)],
    ammomove: [arm(340, 10), arm(289, 5)],
    pd: [arm(341), arm(342)],
    provoke: [{}, {}],
    control: [{}, arm(367)],
};
if (!KITS[MODE]) throw new Error(`UA_MODE ${MODE}?`);
const [nearKit, farKit] = KITS[MODE];
// ammomove: ammo2's discs MOBILE (Speed / Accel 300), like wave 15 W1's
// missile-only hull, which attacked the player.
const mobile = MODE === "ammomove" ? { speed: 300, accel: 300 } : {};
const fight = kit("sÿst", 2153);

const resources = [
    { ...fight, set: { ...fight.set, spobs: [2154, 1292, 1293, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0 } },
    marker(1292, "UA Near", 200, 120),
    marker(1293, "UA Far", -260, -190),
    weap(340, "UA Shell", { ammoType: 340 - 128, maxAmmo: 10 }),
    weap(341, "UA PD", { guidance: 9 }),
    weap(342, "UA NoAI", { flags2: 0x0100 }),
    over("shïp", 724, { ...target, ...nearKit, ...mobile }),
    over("shïp", 721, { ...target, ...farKit, ...mobile }),
    over("shïp", 602, arm(367)),
    dude(559, "UA Yellow", 724),
    dude(560, "UA Red", 721),
    ...misn(997, "UA Near Yellow", 9357, { shipDude: 559, shipStart: -2 }),
    ...misn(1049, "UA Far Red", 9284, { shipDude: 560, shipStart: -3, availLoc: 0, dispWeight: 30000 }),
];

export default { name: `xu-unarmed-${MODE}`, resources };
