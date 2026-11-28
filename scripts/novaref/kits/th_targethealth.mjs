/**
 * Target health display (targethealth, 2026-11-28; Matthew: "Some ships,
 * like polaris and krypt pods, aren't supposed to show you how much armor
 * or shields + armor they have"): what does the original's target panel
 * show for shïp Flags 0x0100 ("Show % armor on target display instead of
 * 'Shields Down'") and 0x0200 ("Don't show armor or shield state on status
 * display"), and for neither, as the target's shield falls, its armor
 * falls and it is disabled?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit missions take). All in Kit Sub Range
 * (sÿst 2045): the target sits on nav default 2, Kit Sub Mark, 150 px
 * north of Kit Sub Port.
 * - Stock shïp 161 Manta (Polaris, Flags 0x8050: neither bit), 176 Krypt
 *   Pod (0x0250: 0x0200, plus 0x0010 disabled at 10 %) and 167 Viper
 *   (0x8120: 0x0100) overridden for the run only: immobile (Speed / Accel
 *   / Turn 0), unarmed, Shield 100 / Armor 100 with no recharge, no
 *   inherent govt, no pods. Their Flags (and names, graphics) stay stock.
 * - Stock shïp 182 Sprite (Flags 0: neither bit) likewise, but with
 *   Shield 0: what does a shieldless target without 0x0100 read?
 * - düde 555-558 (free): one of each, AI 1, kit gövt 363 (neutral).
 * - wëap 347 TH Gun (free): a PRIMARY TURRET (Guidance 4) of 10 shield /
 *   7 armor damage, Reload 15: one hit per Space tap, 10 % of the
 *   target's shield or 7 % of its armor a hit. (The first runs used 10
 *   armor damage: a 0x0010 hull then went from 10 % armor straight to
 *   destroyed, never disabled; 7 steps under the 10 % line at 9 %.)
 * - mïsn 1023 (bit 9064) / 1083 (bit 9344) / 1052 (bit 9291), kit missions
 *   overridden for the run only (as w60_shipcap.mjs did): each offered on
 *   landing at Kit Sub Port and placing one target (Manta / Krypt Pod /
 *   Viper) on Kit Sub Mark; mïsn 997 (free, bit 9355 free) the Sprite.
 *   The pilot holds exactly one of the bits.
 */
const zero4 = [0, 0, 0, 0];
const none4 = [-1, -1, -1, -1];
const none16 = Array(16).fill(-1);
const zero16 = Array(16).fill(0);
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 0, shieldDamage: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
};
const misnBase = {
    availStel: 2045, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: -2, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 0,
};
const target = (id, name, shield = 100) => ({
    type: "shïp", id, name, clone: `shïp:${id}`, override: true,
    set: {
        speed: 0, accel: 0, turn: 0, shield, armor: 100, shieldRecharge: 0, armorRecharge: 0,
        weapons: none4, weaponCounts: zero4, weaponAmmo: zero4,
        weapons2: none4, weaponCounts2: zero4, weaponAmmo2: zero4,
        govt: -1, podCount: 0,
    },
});
const dude = (id, name, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai: 1, govt: 363, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const misn = (id, name, bit, dudeId) => ({ type: "mïsn", id, name, clone: "mïsn:128",
    set: { ...misnBase, shipDude: dudeId, availBits: `b${bit}`, onAccept: `!b${bit}` } });
export default {
    name: "th-targethealth",
    resources: [
        target(161, "Manta"),
        target(176, "Krypt Pod"),
        target(167, "Viper"),
        target(182, "Sprite", 0),
        dude(555, "TH Manta", 161),
        dude(556, "TH Krypt Pod", 176),
        dude(557, "TH Viper", 167),
        dude(558, "TH Sprite", 182),
        { type: "wëap", id: 347, name: "TH Gun", clone: "wëap:130",
            set: { ...weapBase, reload: 15, duration: 30, speed: 2000, guidance: 4, armorDamage: 7, shieldDamage: 10 } },
        misn(1023, "Kit TH Manta", 9064, 555),
        misn(1083, "Kit TH Krypt Pod", 9344, 556),
        misn(1052, "Kit TH Viper", 9291, 557),
        misn(997, "Kit TH Sprite", 9355, 558),
    ],
};
