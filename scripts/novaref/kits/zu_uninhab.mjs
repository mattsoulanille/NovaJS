/**
 * Landing on an UNINHABITED planet (uninhab, 2026-12-22, NOVAREF_OWNER=uninhab).
 *
 * Stock data plus this run-only plug-in (no test kit). The rig is the stock
 * Horizon system (sÿst 161): Greenwich (spöb 185, inhabited, bar +
 * outfitter + commodities) at (0, 0), and its two uninhabited moons Chronos
 * (186, Flags 0x21, at 20,150) and Hourglass (187, Flags 0x21, at -150,20).
 * Missions (ids above the stock maximum 918; dësc 5500+):
 *  960 "UNH Drop Hourglass"   on Greenwich's BBS (AvailLoc 0, top weight):
 *       1 ton of Food loaded at accept, dropped at Hourglass (TravelStel
 *       187, ReturnStel -1): does the drop-off text and the completion
 *       come up at an uninhabited planet?
 *  961 "UNH Pickup Chronos"   on Greenwich's BBS (AvailLoc 0, top weight):
 *       cargo picked up at Chronos (TravelStel 186, PickupMode 1), returned
 *       to Greenwich (ReturnStel 185): is the load-cargo text shown at an
 *       uninhabited planet?
 *  962 "UNH Offer Hourglass"  AvailStel 187, AvailLoc 3: is a landing
 *       offer made at an uninhabited planet?
 *  963 "UNH BBS Hourglass"    AvailStel 187, AvailLoc 0 (BBS).
 *  964 "UNH Bar Hourglass"    AvailStel 187, AvailLoc 1 (bar).
 * Each offer sets its own bit on accept, so it is not offered again.
 */
const misnBase = {
    availStel: 185, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: -1, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 30000,
};
let d = 5500;
const res = [];
const misn = (id, name, bit, set, texts) => {
    const s = { ...misnBase, availBits: `!b${bit}`, onAccept: `b${bit}`, ...set };
    for (const [field, text] of Object.entries(texts)) {
        s[field] = d;
        res.push({ type: "dësc", id: d++, text });
    }
    res.push({ type: "mïsn", id, name, clone: "mïsn:128", set: s });
    res.push({ type: "dësc", id: 4000 + id - 128, text: `${name}: uninhab offer ${id}.` });
};
misn(960, "UNH Drop Hourglass", 9400,
    { availLoc: 0, travelStel: 187, cargoType: 0, cargoQty: 1, pickupMode: 0, dropoffMode: 0, payVal: 1000 },
    { briefText: "UNH 960 brief.", dropCargText: "UNH 960 DROP-OFF at Hourglass.", compText: "UNH 960 COMPLETE at Hourglass." });
misn(961, "UNH Pickup Chronos", 9401,
    { availLoc: 0, travelStel: 186, returnStel: 185, cargoType: 0, cargoQty: 1, pickupMode: 1, dropoffMode: 1, payVal: 2000 },
    { loadCargText: "UNH 961 LOAD at Chronos.", dropCargText: "UNH 961 drop at Greenwich.", compText: "UNH 961 complete at Greenwich." });
misn(962, "UNH Offer Hourglass", 9402, { availStel: 187, availLoc: 3 }, { briefText: "UNH 962 brief." });
misn(963, "UNH BBS Hourglass", 9403, { availStel: 187, availLoc: 0 }, {});
misn(964, "UNH Bar Hourglass", 9404, { availStel: 187, availLoc: 1 }, {});

export default { name: "zu_uninhab", resources: res };
