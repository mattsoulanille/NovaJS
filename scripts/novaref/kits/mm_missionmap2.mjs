/**
 * Mission list -> map, round 2 (missionmap, 2026-11-29). Round 1
 * (kits/mm_missionmap.mjs) found that the map opened from the `i` dialog
 * (and from the BBS) marks the selected mission in GREEN only when it is a
 * stock job with mïsn Flags 0x0100 ("Show green arrow on map in initial
 * briefing"); the flagless kit jobs got no green at all. These jobs set
 * 0x0100 to read what the green covers.
 *
 * Run-only plug-in, STANDALONE (stock data, no test kit), Mission BBS jobs at
 * Earth (spöb 128, Sol):
 *
 *   mïsn 1100 MG Pickup Return  0x0100; TravelStel Tau Prime (Tau Ceti),
 *                               ReturnStel Fermia (Arcturus), 1 t picked up
 *                               at Tau Prime: green on travel, return, both?
 *   mïsn 1101 MG Ship Arrow     0x0300; ShipSyst Centauri (1 Pirate),
 *                               ReturnStel Serenity (Lotus): green ShipSyst?
 *   mïsn 1102 MG Ship Plain     0x0100; ShipSyst Wolf 359, ReturnStel Las
 *                               Vegas (Vega)
 *   mïsn 1103 MG Spica Green    0x0100; ReturnStel Spica (Spica)
 *   mïsn 1104 MG Spica Plain    no flag; ReturnStel Spica: an orange on the
 *                               same system as 1103's green
 *   mïsn 1105 MG Hidden Green   0x0102 (green AND no arrows); ReturnStel
 *                               Sirius Prime (Sirius)
 *
 * Ids: mïsn 1100-1105 / dësc 4972-4977 are not stock (stock mïsn stop at
 * 918); never installed beside the kit or round 1's plug-in. No bits.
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
    [1100, "MG Pickup Return", { travelStel: 151, returnStel: 166, cargoType: 0, cargoQty: 1, pickupMode: 1, dropoffMode: 1, flags: 0x0100 },
        "MG Pickup Return (0x0100): pick up 1 ton at Tau Prime (Tau Ceti), deliver to Fermia (Arcturus)."],
    [1101, "MG Ship Arrow", { ...ship, shipSyst: 175, returnStel: 199, flags: 0x0300 },
        "MG Ship Arrow (0x0300): destroy a pirate in Centauri, then land on Serenity (Lotus)."],
    [1102, "MG Ship Plain", { ...ship, shipSyst: 162, returnStel: 140, flags: 0x0100 },
        "MG Ship Plain (0x0100): destroy a pirate in Wolf 359, then land on Las Vegas (Vega)."],
    [1103, "MG Spica Green", { returnStel: 172, flags: 0x0100 },
        "MG Spica Green (0x0100): land on Spica (Spica)."],
    [1104, "MG Spica Plain", { returnStel: 172 },
        "MG Spica Plain (no flag): land on Spica (Spica)."],
    [1105, "MG Hidden Green", { returnStel: 145, flags: 0x0102 },
        "MG Hidden Green (0x0102): land on Sirius Prime (Sirius)."],
];

export default {
    name: "mm-missionmap2",
    resources: missions.flatMap(([id, name, set, text]) => [
        { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
        { type: "dësc", id: 4000 + id - 128, text },
    ]),
};
