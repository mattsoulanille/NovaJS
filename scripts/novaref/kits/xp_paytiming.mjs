/**
 * Mission pay timing (paytiming, 2026-11-29; Matthew: "I think nova pays
 * the player after they dismiss the dialog that shows up on mission
 * success (so the player can see they were paid).").
 *
 * Questions: while a mission's success dialog (CompText) is up, does the
 * status bar's Credits line already show the pay? When do the mission's
 * other effects land (cargo drop-off, OnSuccess outfit / bits)? And the
 * same for a mission completed in flight.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Everything at Kit FF
 * Port (spöb 2047, Kit FF Range sÿst 2047, govt 363). NO new kit ids;
 * bits 9740-9745 are run-only:
 * - mïsn 1063 (kit "Kit CU cargo job") -> PT landing job: offered on
 *   landing (AvailLoc 3) while b9740; 7 t of Food picked up at accept and
 *   dropped at the end; ReturnStel Kit FF Port; PayVal 12,345; CompGovt 363
 *   / CompReward 50; CompText dësc 11740; OnSuccess "b9741 G501".
 * - mïsn 967 (kit "Kit NK destroy the prey", wave 52) -> PT flight job:
 *   offered on landing while b9741 (A's OnSuccess bit), OnAccept starts the
 *   kit's anchored hunter mïsn 1060 (wave 12), which kills the prey (Kit NK
 *   Prey 20, düde 552, on nav default 2) within a second of the take-off
 *   (wave 52). ShipGoal 0, ReturnStel -1 (no return stellar), PayVal
 *   6,789, CompText dësc 11741, OnShipDone b9743, OnSuccess b9742.
 * - kit oütf 501 "Kit Plain Item" -> PT Hold: ModType 2 (+50 t cargo
 *   space), mass 0: A's OnSuccess grant shows on the status bar's Free.
 */
const misnBase = {
    availStel: 2047, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: -1, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 0,
};
const misn = (id, name, set) => [
    { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (novaref paytiming mission ${id}.)` },
];
export default {
    name: "xp-paytiming",
    resources: [
        ...misn(1063, "PT landing job", {
            availBits: "b9740", onAccept: "!b9740", returnStel: 2047,
            cargoType: 0, cargoQty: 7, pickupMode: 0, dropoffMode: 1,
            payVal: 12345, compGovt: 363, compReward: 50, compText: 11740, onSuccess: "b9741 G501",
        }),
        { type: "dësc", id: 11740, text: "PT landing job: COMPLETE (mission 1063 CompText, PayVal 12,345)." },
        ...misn(967, "PT flight job", {
            availBits: "b9741", onAccept: "!b9741 S1060", returnStel: -1,
            shipCount: 1, shipSyst: -1, shipDude: 552, shipGoal: 0, shipBehav: -1, shipStart: -2,
            payVal: 6789, compText: 11741, onSuccess: "b9742", onShipDone: "b9743", onFailure: "b9744",
        }),
        { type: "dësc", id: 11741, text: "PT flight job: COMPLETE (mission 967 CompText, PayVal 6,789)." },
        { type: "oütf", id: 501, name: "PT Hold", clone: "oütf:130",
            set: {
                displayWeight: 9999, mass: 0, techLevel: 9000, modType: 2, modVal: 50, max: 10,
                flags: 0, cost: 1000, modType2: -1, modVal2: 0, modType3: -1, modVal3: 0, modType4: -1, modVal4: 0,
                contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "",
                shortName: "PT Hold", lcName: "pt hold", lcPlural: "pt holds", itemClass: 0, scanMask: 0, buyRandom: 100,
            } },
    ],
};
