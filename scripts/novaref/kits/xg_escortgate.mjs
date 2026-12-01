/**
 * Mission escorts through hypergates and wormholes (NOVAREF_OWNER=mescgate,
 * 2026-11-30; Matthew: "This pilot has a mission that grants an escort for
 * its duration. That escort should, I believe, appear with me when
 * traveling through wormholes or hypergates (a similar one does in the
 * original game), but instead, they fly in from the edge of the system
 * each time.").
 *
 * His pilot's escort is ARPIA's invisible mïsn 950 "Silent Mission - 949"
 * (Pirate Raid IV's wingman Jullin): ShipCount 1, ShipSyst -6, düde 291,
 * ShipGoal 3, ShipBehav 1, **ShipStart 0**. Pirate Raid I's mïsn 930 is the
 * same with ShipStart 1. This rig is the missionescort jump rig (the Kit
 * Escort, kits/xe_escorthail.mjs) with a hypergate and a wormhole instead
 * of a hyperspace link.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take):
 * - sÿst 1691 XG Gate A (-530, -760): spöb 1390 XG Port at (0, 0) (Kit Sub
 *   Port's station, Flags 0x43), where the missions are offered; spöb 1391
 *   XG Gate A, a usable hypergate (stock gate art, CustSndID 120) at
 *   (200, 0), linked to 1393; spöb 1392 XG Worm A, a wormhole (stock spöb
 *   465's art and flags) at (-170, 0), linked to 1394. Both are inside the
 *   entry windows from the port (a hypergate's 1.7 W = 255, a wormhole's
 *   1.75 W = 182) and on screen, so a click selects either for `l`.
 * - sÿst 1692 XG Gate B (-490, -760): spöb 1393 XG Gate B at (0, 0), linked
 *   back to 1391. sÿst 1693 XG Worm C (-450, -760): spöb 1394 XG Worm C at
 *   (0, 0), linked back to 1392.
 * - shïp 704 Kit Escort with Speed 900 / Accel 2000 (as xe_escorthail), so
 *   it keeps up with the inertialess Kit Lancer (Speed 800).
 * - mïsn 1120 (bit 9674) "XG Escort In": the mïsn 930 escort (ShipSyst -6,
 *   düde 600 = the Kit Escort, ShipGoal 3, ShipBehav 1) with ShipStart 1;
 *   mïsn 1122 (bit 9673) "XG Escort Random": the same with ShipStart 0
 *   (mïsn 950's value). Offered on landing at XG Port (AvailLoc 3); ReturnStel
 *   the unlandable Kit Sub Mark, so neither ever completes.
 * Kit mïsn 1120 / 1122, shïp 704 and bits 9673 / 9674 are used for this run
 * only (as in missionescort); sÿst 1691-1693 and spöb 1390-1394 are new
 * (free) run-only ids.
 */
import kit from "./testkit.mjs";

const none8 = Array(8).fill(-1);
const none16 = Array(16).fill(-1);
const zero8 = Array(8).fill(0);

const misnBase = {
    availStel: 1390, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: 2046, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -6, shipDude: 600, shipGoal: 3, shipBehav: 1,
    shipNameID: -1, shipStart: 1, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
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
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (mescgate run-only mission ${id}, bit ${bit}.)` },
];

const kitResource = (type, id) => {
    const r = kit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`testkit has no ${type} ${id}`);
    return r;
};
const escortHull = kitResource("shïp", 704);
const subPort = kitResource("spöb", 2045);

const system = (id, name, x, y, spobs) => ({
    type: "sÿst", id, name, clone: "sÿst:130",
    set: {
        x, y, links: none16, spobs: [...spobs, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0, govt: 363, buoy: -1, asteroids: 0,
        interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
        visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
    },
});
const stellar = (id, name, x, y, clone, set) => ({
    type: "spöb", id, name, clone: `spöb:${clone}`,
    set: {
        x, y, tribute: 0, techLevel: 0, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
        ...set,
    },
});
// A usable hypergate (the kit's farGate: stock gate 1400's art, Type 1).
const gate = (id, name, x, link) => stellar(id, name, x, 0, 1400, { type: 1, flags: 0x11, flags2: 0x1000,
    custPic: 37, custSnd: 120, hyperlinks: [link, ...none8].slice(0, 8) });
// A wormhole (the kit's wave-34 worm: stock spöb 465's art and flags).
const worm = (id, name, x, link) => stellar(id, name, x, 0, 465, { flags: 0x21, flags2: 0x2200,
    hyperlinks: [link, ...none8].slice(0, 8) });

export default {
    name: "xg-escortgate",
    resources: [
        { ...escortHull, set: { ...escortHull.set, speed: 900, accel: 2000 } },
        system(1691, "XG Gate A", -530, -760, [1390, 1391, 1392]),
        { ...subPort, id: 1390, name: "XG Port" },
        gate(1391, "XG Gate A", 200, 1393),
        worm(1392, "XG Worm A", -170, 1394),
        system(1692, "XG Gate B", -490, -760, [1393]),
        gate(1393, "XG Gate B", 0, 1391),
        system(1693, "XG Worm C", -450, -760, [1394]),
        worm(1394, "XG Worm C", 0, 1392),
        ...misn(1120, "XG Escort In", 9674, { shipStart: 1 }),
        ...misn(1122, "XG Escort Random", 9673, { shipStart: 0 }),
    ],
};
