/**
 * "Come back exactly one day later" (onedaylater, 2026-11-29; a playtester's
 * ARPIA pilot: "One of the missions tells him to come back exactly one day
 * later. He leaves and lands, but it doesn't fire.").
 *
 * ARPIA's chain, copied field for field onto Kit FF Port (spöb 2047, Kit FF
 * Range sÿst 2047), with run-only bits 9760-9764 in place of ARPIA's:
 * - mïsn 1063 (kit "Kit CU cargo job"; paytiming used it run-only too) ->
 *   OD trade tip = arpia:1021 "Silent mission - X4", but offered in the BAR
 *   (AvailLoc 1; ARPIA's is AvailLoc 4, the trade center, which Kit FF Port
 *   has no button for: its 0x02 flag shows no Trade Center without
 *   commodity tiers, first run), AvailBits `b9760 & !b9761`, OnAccept b9761, TimeLimit 1,
 *   Flags 0x0405 (auto-abort, can't refuse, invisible), Flags2 0x0002,
 *   DispWeight 20.
 * - mïsn 967 (kit "Kit NK destroy the prey", wave 52) -> OD next day =
 *   arpia:1022 "Silent mission - X5": AvailLoc 3 (offered on landing),
 *   AvailBits `b9761 & !(b9762 | b9764)`, OnAccept / OnRefuse b9762,
 *   Flags 0x0401 (auto-abort, invisible), Flags2 0x0002, DispWeight 20.
 * - crön 600 (free: stock crön stop at 252, the game takes 128-639) ->
 *   OD avail cron = arpia:392 "X5 Mission Avail Cron": EnableOn
 *   `b9761 & !(b9763 | b9764)`, Random 100, PreHoldoff 1, Duration 1,
 *   PostHoldoff 0, OnStart b9763, OnEnd `b9764 & !b9763` (ARPIA's text,
 *   "&" and all).
 * - dësc 2047 (Kit FF Port's landing text; the kit has none) -> a probe
 *   that prints each bit through dësc conditionals, so every landing shot
 *   reads the bits as they stand when the spaceport opens.
 * The pilot holds b9760 (the tip is on offer) and nothing else.
 * Its FILE name sorts after "testkit", so its overrides of kit ids take.
 */
const misnBase = {
    availStel: 2047, availLoc: 3, availRecord: 0, availRating: 0, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: -1, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: -1, shipCount: 0, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 0, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 20,
};
const misn = (id, name, text, set) => [
    { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
    { type: "dësc", id: 4000 + id - 128, text },
];
// crön layout (novaparse cron_resource.ts, 822 bytes): six date fields,
// Random, Duration, PreHoldoff, PostHoldoff, IndNewsStr, Flags, EnableOn
// (255), OnStart (255), OnEnd (256), Contribute, Require, 4 govts, 4 STR#.
const cron = (id, name, f) => ({
    type: "crön", id, name, clone: "crön:128",
    set: {
        "@0:i16": -1, "@2:i16": -1, "@4:i16": -1, "@6:i16": -1, "@8:i16": -1, "@10:i16": -1,
        "@12:i16": f.random, "@14:i16": f.duration, "@16:i16": f.preHoldoff,
        "@18:i16": f.postHoldoff, "@20:i16": -1, "@22:u16": 0,
        "@24:str255": f.enableOn, "@279:str255": f.onStart, "@534:str256": f.onEnd,
        "@790:u64": 0, "@798:u64": 0,
        "@806:i16x4": [-1, -1, -1, -1], "@814:i16x4": [-1, -1, -1, -1],
    },
});
export default {
    name: "xo-onedaylater",
    resources: [
        ...misn(1063, "OD trade tip",
            "OD BAR TIP (mission 1063, AvailLoc 1): be in the spaceport tomorrow.",
            { availLoc: 1, availBits: "b9760 & !b9761", onAccept: "b9761", timeLimit: 1,
                flags: 0x0405, flags2: 0x0002 }),
        ...misn(967, "OD next day",
            "OD NEXT DAY (mission 967, AvailLoc 3): the meeting the tip promised.",
            { availLoc: 3, availBits: "b9761 & !(b9762 | b9764)", onAccept: "b9762",
                onRefuse: "b9762", flags: 0x0401, flags2: 0x0002 }),
        cron(600, "OD avail cron", {
            random: 100, duration: 1, preHoldoff: 1, postHoldoff: 0,
            enableOn: "b9761 & !(b9763 | b9764)", onStart: "b9763", onEnd: "b9764 & !b9763",
        }),
        { type: "dësc", id: 2047, text:
            "Kit FF Port. PROBE: tip9761={b9761 \"SET\" \"clear\"} start9763={b9763 \"SET\" \"clear\"} "
            + "end9764={b9764 \"SET\" \"clear\"} met9762={b9762 \"SET\" \"clear\"}" },
    ],
};
