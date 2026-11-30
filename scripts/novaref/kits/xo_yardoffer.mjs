/**
 * "Go to the shipyard" in the same landing (yardoffer, 2026-11-29; a
 * playtester's ARPIA story: "a mission told him to go to the shipyard, but
 * he went there and saw nothing. He had to leave the system and come back").
 *
 * ARPIA's "Adoption" (arpia:1070: AvailLoc 3, Flags 0x0001 auto-abort,
 * Flags2 0x0002, OnAccept "a978 a961", OnRefuse a961) asks on landing and
 * says "drop by the shipyard"; "Save Terraform Team" (arpia:1071, AvailLoc
 * 5, AvailBits `a961 & !a962`) is the shipyard's offer. Which venues offer
 * a mission whose bit was set EARLIER IN THE SAME LANDING, by which kind of
 * setter?
 *
 * Everything sits on wave 21's Kit Live Port (spöb 1439, sÿst 1148: bar,
 * BBS, trade center, shipyard, outfitter), overriding wave 21's kit mïsn
 * 930-939 for the run only. Bit X = b9775 opens every target:
 * - 930 YO BBS target (AvailLoc 0), 931 YO bar target (1), 932 YO trade
 *   target (4), 933 YO yard target (5), 934 YO outfit target (6), 935 YO
 *   port target (3: asked only at a landing).
 * Setters (one per pilot, by its gate bit):
 * - 936 YO setter abort (AvailLoc 3, gate b9770) = arpia:1070's shape:
 *   auto-abort, OnAccept AND OnRefuse set X. Pilot yo_a: accept; yo_r:
 *   refuse.
 * - 937 YO setter stays (AvailLoc 3, gate b9772): no auto-abort, OnAccept
 *   sets X, stays active.
 * - 938 YO bar setter (AvailLoc 1, gate b9773): auto-abort, OnAccept X.
 * - 939 YO BBS setter (AvailLoc 0, gate b9774): auto-abort, OnAccept X.
 * dësc 1439 (Kit Live Port's spaceport text) is a probe printing X.
 * Its FILE name sorts after "testkit", so its overrides of kit ids take.
 */
const misnBase = {
    availStel: 1439, availLoc: 3, availRecord: 0, availRating: 0, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: -1, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: -1, shipCount: 0, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 20,
};
const misn = (id, name, text, set) => [
    { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
    { type: "dësc", id: 4000 + id - 128, text },
];
const X = "b9775";
const target = (id, name, availLoc, where) => misn(id, name,
    `${name.toUpperCase()} (mission ${id}, AvailLoc ${availLoc}, ${where}): offered because b9775 is set.`,
    { availLoc, availBits: X, dispWeight: 30000 - (id - 930) });
const setter = (id, name, availLoc, gate, text, set) => misn(id, name, text,
    { availLoc, availBits: `b${gate} & !${X}`, onAccept: X, dispWeight: 30100, ...set });

export default {
    name: "xo-yardoffer",
    resources: [
        ...target(930, "YO BBS target", 0, "Mission BBS"),
        ...target(931, "YO bar target", 1, "bar"),
        ...target(932, "YO trade target", 4, "trade center"),
        ...target(933, "YO yard target", 5, "shipyard"),
        ...target(934, "YO outfit target", 6, "outfitter"),
        ...target(935, "YO port target", 3, "main spaceport"),
        ...setter(936, "YO setter abort", 3, 9770,
            "YO SETTER ABORT (mission 936, AvailLoc 3, auto-abort like arpia:1070): Yes or No both set b9775. Go to the shipyard.",
            { flags: 0x0001, flags2: 0x0002, onRefuse: X, canAbort: 0 }),
        ...setter(937, "YO setter stays", 3, 9772,
            "YO SETTER STAYS (mission 937, AvailLoc 3, no auto-abort): Yes sets b9775 and the mission stays active.",
            {}),
        ...setter(938, "YO bar setter", 1, 9773,
            "YO BAR SETTER (mission 938, AvailLoc 1, auto-abort): Yes sets b9775.",
            { flags: 0x0001, flags2: 0x0002, canAbort: 0 }),
        ...setter(939, "YO BBS setter", 0, 9774,
            "YO BBS SETTER (mission 939, AvailLoc 0, auto-abort): accepting sets b9775.",
            { flags: 0x0001, flags2: 0x0002, canAbort: 0 }),
        { type: "dësc", id: 1439, text:
            "Kit Live Port. PROBE: X9775={b9775 \"SET\" \"clear\"}" },
    ],
};
