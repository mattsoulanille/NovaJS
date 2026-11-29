/**
 * Mission list -> map (missionmap, 2026-11-29): Matthew, "I should be able
 * to open the map after I open the missions list, and it should highlight
 * the selected mission's destination (check original nova, though)."
 *
 * Run-only plug-in, STANDALONE (stock data, no test kit): five Mission BBS
 * jobs at Earth (spöb 128, Sol) whose destinations sit in distinct systems
 * near Sol, so each one's map mark is readable. Accept them all, then `i`
 * (the active-missions list) and `m`, row by row.
 *
 *   mïsn 1100 MM Pickup Return  TravelStel Tau Prime (Tau Ceti), ReturnStel
 *                               Fermia (Arcturus); 1 t picked up at Tau Prime
 *   mïsn 1101 MM Ship Arrow     ShipSyst Centauri (1 Pirate, destroy), Flags
 *                               0x0200 (ShipSyst arrow), ReturnStel Serenity
 *                               (Lotus)
 *   mïsn 1102 MM Ship Plain     ShipSyst Wolf 359 (1 Pirate, destroy), no
 *                               0x0200, ReturnStel Las Vegas (Vega)
 *   mïsn 1103 MM Plain          ReturnStel Spica (Spica)
 *   mïsn 1104 MM Hidden         ReturnStel Sirius Prime (Sirius), Flags 0x0002
 *                               (no destination arrows)
 *
 * Ids: mïsn 1100-1104 and their BBS dësc 4972-4976 are not stock (stock mïsn
 * stop at 918); the kit's own wave-29+ use of mïsn ids up to 1127 does not
 * matter because this plug-in is never installed beside the kit. No bits.
 */
const misnBase = {
    availStel: 128, availLoc: 0, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 1000, shipCount: -1, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, availBits: "", onAccept: "", onRefuse: "",
    onSuccess: "", onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "",
    acceptButton: "", refuseButton: "", dispWeight: 0,
};
const ship = { shipCount: 1, shipDude: 133, shipGoal: 0, shipBehav: -1, shipStart: 0 };

const missions = [
    [1100, "MM Pickup Return", { travelStel: 151, returnStel: 166, cargoType: 0, cargoQty: 1, pickupMode: 1, dropoffMode: 1 },
        "MM Pickup Return: pick up 1 ton at Tau Prime (Tau Ceti), deliver to Fermia (Arcturus)."],
    [1101, "MM Ship Arrow", { ...ship, shipSyst: 175, returnStel: 199, flags: 0x0200 },
        "MM Ship Arrow: destroy a pirate in Centauri (Flags 0x0200), then land on Serenity (Lotus)."],
    [1102, "MM Ship Plain", { ...ship, shipSyst: 162, returnStel: 140 },
        "MM Ship Plain: destroy a pirate in Wolf 359 (no 0x0200), then land on Las Vegas (Vega)."],
    [1103, "MM Plain", { returnStel: 172 },
        "MM Plain: land on Spica (Spica)."],
    [1104, "MM Hidden", { returnStel: 145, flags: 0x0002 },
        "MM Hidden: land on Sirius Prime (Sirius); Flags 0x0002 hides the arrows."],
];

export default {
    name: "mm-missionmap",
    resources: missions.flatMap(([id, name, set, text]) => [
        { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
        { type: "dësc", id: 4000 + id - 128, text },
    ]),
};
