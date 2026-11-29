/**
 * The Trade Center's "Other cargo:" line (BUG_TRADE_OTHER_CARGO_NAMES,
 * 2026-11-29; Matthew: "In the trade center, other cargo lists junk by id").
 * How does the original name jünk the port doesn't trade, in what order,
 * and with mission cargo and an untraded standard commodity beside it?
 *
 * Run-only plug-in (experiment pilots only; no test kit). Pilots
 * pilots/oc_a.json / oc_b.json sit on stock Earth (spöb 128: trades no
 * Equipment, buys only the jünk Duranium Alloy) in a stock Argosy with
 * 3 t of Equipment, 1 t of jünk 132 "Stuffed Knup-Knups" and 5 t of jünk
 * 138 "Ancient Vell-os Sculpture" (neither traded at Earth; 132 has the
 * lower id but the later name). oc_b also holds bit 9771, so this mission
 * is offered on landing and puts 4 t of mission cargo (STR# 4000 index 7)
 * aboard at the accept.
 *
 * Ids: mïsn 1100 and its offer dësc 4972 (no stock mïsn or dësc there; the
 * test kit is not loaded); bit 9771 (no stock mission uses it).
 */
const misnBase = {
    availStel: 128, availLoc: 3, availRecord: 0, availRating: 0, availRandom: 100,
    travelStel: 164, returnStel: -1, cargoType: 7, cargoQty: 4, pickupMode: 0, dropoffMode: 0,
    scanMask: 0, payVal: 1000, shipCount: 0, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "!b9771", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 20,
};
export default {
    name: "oc-othercargo",
    resources: [
        { type: "mïsn", id: 1100, name: "OC cargo run", clone: "mïsn:128",
            set: { ...misnBase, availBits: "b9771" } },
        { type: "dësc", id: 4000 + 1100 - 128,
            text: "OC OFFER (mission 1100): 4 tons of cargo to Snowmelt." },
    ],
};
