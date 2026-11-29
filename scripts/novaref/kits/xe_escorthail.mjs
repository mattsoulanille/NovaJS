/**
 * Mission escorts and bay-fighter hails (missionescort, 2026-11-28; Matthew:
 * "On Arpia `Pirate Raid I`, the player can release the escort they've been
 * given by the mission. Also, the escort should not charge money per day."
 * and "You should be able to request assistance [of a bay escort], but
 * they'll say no in some way").
 *
 * ARPIA's Pirate Raid I (mïsn 929) starts the invisible mïsn 930 on accept:
 * ShipCount 1, ShipSyst -6 (follows the player), ShipDude 290, ShipGoal 3,
 * ShipBehav 1, ShipStart 1. This rig is the same ship goal in Kit Sub Range
 * (sÿst 2045; spöb 2045 Kit Sub Port at 0,0, spöb 2046 Kit Sub Mark, an
 * uninhabited marker 150 px north and nav default 2).
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take):
 * - shïp 704 Kit Escort (the kit's protect-the-player hull, düde 600, gövt
 *   360) with Cost 200,000, so a hired-escort wage (1 % of Cost) would be
 *   2,000 a day and plain on the credit readout.
 * - mïsn 1063 (bit 9670) "XE Escort Stay": the mïsn 930 escort (ShipSyst
 *   -6, ShipGoal 3, ShipBehav 1), ShipStart -2 (on Kit Sub Mark), ReturnStel
 *   2046 (unlandable: the mission never completes), no time limit.
 * - mïsn 1073 (bit 9671) "XE Escort Done": the same, ReturnStel 2045 (it
 *   completes at the next landing at Kit Sub Port), CompText its own dësc.
 * - mïsn 1121 (bit 9672) "XE Escort Late": the same as Stay with TimeLimit 1.
 * - mïsn 1122 (bit 9673) "XE Jump Random": Stay with ShipStart 0, and
 *   mïsn 1120 (bit 9674) "XE Jump In": Stay with ShipStart 1 (Pirate Raid's
 *   own value), for the jump runs: sÿst 2045 links to sÿst 1690 XE Jump B.
 *   shïp 704 also gets Speed 900 / Accel 2000 so it keeps up.
 * - mïsn 1118 (bit 9675) "XE Order Target": a sitting yellow disc (kit
 *   shïp 760 made immobile and unarmed, düde 630, neutral gövt 363) on Kit
 *   Sub Mark, for the escort-order runs.
 * Kit mïsn 1063 / 1073 / 1118 / 1120-1122, shïp 704 / 760 and bits
 * 9670-9675 are used for this run only; sÿst 1690 and spöb 1395 / 1396 are
 * new (free) run-only ids.
 */
import kit from "./testkit.mjs";

const misnBase = {
    availStel: 2045, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -6, shipDude: 600, shipGoal: 3, shipBehav: 1,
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
    // Offer text: dësc 4000 + (id - 128), as the kit's own missions.
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (missionescort run-only mission ${id}, bit ${bit}.)` },
];

const kitResource = (type, id) => {
    const r = kit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`testkit has no ${type} ${id}`);
    return r;
};
const escortHull = kitResource("shïp", 704);
const subRange = kitResource("sÿst", 2045);
const subPort = kitResource("spöb", 2045);
const subMark = kitResource("spöb", 2046);
const none16 = Array(16).fill(-1);
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const subjectDisc = kitResource("shïp", 760);

export default {
    name: "xe-escorthail",
    resources: [
        // Speed 900 / Accel 2000 (the kit's 330 / 600 fell far behind the
        // Kit Lancer on the jump runs' fly-out): it keeps formation.
        { ...escortHull, set: { ...escortHull.set, cost: 200000, speed: 900, accel: 2000 } },
        // Jump rig: Kit Sub Range <-> sÿst 1690 XE Jump B (30 map units
        // east; spöb 1395 XE B Port at 0,0 and 1396 XE B Mark 150 px north,
        // the same layout, so a ShipStart -2 escort has its nav default 2).
        { ...subRange, set: { ...subRange.set, links: [1690, ...none16].slice(0, 16) } },
        { ...subRange, id: 1690, name: "XE Jump B",
            set: { ...subRange.set, x: -530, y: -700, links: [2045, ...none16].slice(0, 16),
                spobs: [1395, 1396, ...none16].slice(0, 16) } },
        { ...subPort, id: 1395, name: "XE B Port" },
        { ...subMark, id: 1396, name: "XE B Mark" },
        ...misn(1122, "XE Jump Random", 9673, { returnStel: 2046, shipStart: 0 }),
        ...misn(1120, "XE Jump In", 9674, { returnStel: 2046, shipStart: 1 }),
        // Escort orders (round 2): a sitting yellow disc to order the escort
        // at. shïp 760 AI Subject Disc made immobile and unarmed (Armor
        // 30,000, Shield 1,000); kit düde 630 (AI 1, gövt 363 neutral) flies
        // it; mïsn 1118 (bit 9675) puts it on Kit Sub Mark, no goal.
        { ...subjectDisc, set: { ...subjectDisc.set, speed: 0, accel: 0, turn: 0,
            armor: 30000, shield: 1000, shieldRecharge: 0, armorRecharge: 0,
            weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 } },
        ...misn(1118, "XE Order Target", 9675, { shipDude: 630, shipGoal: -1, shipBehav: -1,
            shipSyst: -1, shipStart: -2, returnStel: -1 }),
        ...misn(1063, "XE Escort Stay", 9670, { returnStel: 2046 }),
        ...misn(1073, "XE Escort Done", 9671, { returnStel: 2045, compText: 4000 + 1073 - 128 }),
        ...misn(1121, "XE Escort Late", 9672, { returnStel: 2046, timeLimit: 1 }),
    ],
};
