/**
 * Map outfits that explore around each arrival (toposense, 2026-11-29;
 * Matthew: "Do map discovery outfits like vell-os topographic sense and
 * arpian topographic sensor work properly yet? They should discover nearby
 * systems when jumping in.").
 *
 * The two outfits are built from the same parts:
 * - stock Vell-os "Topographic Sense" (oütf 251) sets b450 on purchase;
 *   b450 enables crön 381 (Random 100, Duration 0, holdoffs 0), whose OnEnd
 *   `G342` grants oütf 342 "Area Map - Vell-os" (ModType 16, ModVal 2,
 *   Max 1). Extra Outfits' "Vell-os misc fixes" makes 251 itself a ModType
 *   16 item (ModVal 2) that a mission grants (`G251`) and the pilot keeps.
 * - ARPIA's "Topographic Sensor" (arpia:455, 5000 cr, ModType 19) has
 *   OnPurchase `b972 G492` and OnSell `!b972`; b972 enables crön arpia:388
 *   (the same shape as 381) whose OnEnd `g492` grants arpia:492 "Arpia Area
 *   Map;map" (ModType 16, ModVal 2, Max 0, Flags 0x4000).
 * What does the original do with a map outfit that is GRANTED (not bought)
 * or HELD by the pilot: is it applied when granted, kept aboard, applied
 * again at each arrival (around the arrival or the departure), at a landing?
 *
 * Run-only plug-in, STANDALONE (no test kit). sÿst 1513-1520, spöb
 * 1292-1300, oütf 522-523, crön 601, bits 9780. A comb at map x 640-820,
 * y 550-600, east and south of every stock system (stock x -358..587,
 * y -330..300), all independent (govt -1):
 *
 *   T0 1517   T1 1518   T2 1519   T3 1520      (y 550; spurs: linked ONLY
 *    |         |         |         |           to the C below them)
 *   C0 1513 - C1 1514 - C2 1515 - C3 1516      (y 600, x 640 / 700 / 760 / 820)
 *
 * A radius-1 map applied FROM Ci reveals Ti and Ci's chain neighbours, so
 * which spurs are explored says where each application happened. Link slots
 * put the next chain system FIRST, so Tab on the map picks it.
 *
 * Stellars: C0 port 1292 at (1200, 0) (the pilot starts on it, outside the
 * 1,000 px no-jump zone, on C1's side); C2 / C3 each a west pair at
 * (-1450, 0) and (-1050, 0) (where a jump from the west arrives: `l` finds
 * one within its window after a brake); one port per spur at (0, 0). Every
 * port lands, has a bar and an outfitter (Flags 0x45) selling TechLevel 9780.
 *
 *   oütf 522 TS Map 1    ModType 16, ModVal 1, Max 1, Flags 0x4000, not
 *                        sold (TechLevel 9999): the shape of 342 / arpia:492
 *                        with radius 1.
 *   oütf 523 TS Sensor   1,000 cr, TechLevel 9780, ModType 19 (as
 *                        arpia:455), OnPurchase `b9780 G522`, OnSell `!b9780`.
 *   crön 601 TS Map Cron EnableOn b9780, Random 100, Duration 0, holdoffs 0,
 *                        OnEnd `g522` (arpia:388's shape, lower-case g and all).
 */
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);
const TECH = 9780;

const system = (id, name, x, y, spobs, links) => ({
    type: "sÿst", id, name, clone: "sÿst:130",
    set: {
        x, y, links: [...links, ...none16].slice(0, 16), spobs: [...spobs, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0, govt: -1, buoy: -1, asteroids: 0,
        interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
        visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
    },
});
// spöb 176's art is the 250 px planet (a 437 px landing window, wave 42).
const port = (id, name, x, y) => ({
    type: "spöb", id, name, clone: "spöb:176",
    set: {
        x, y, flags: 0x45, tribute: 0, techLevel: 1, specialTech: [TECH, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
    },
});
const outfit = (id, name, set) => ({
    type: "oütf", id, name, clone: "oütf:130",
    set: {
        displayWeight: 2000, mass: 0, techLevel: TECH, max: 1, flags: 0, cost: 1000,
        modType2: -1, modVal2: 0, modType3: -1, modVal3: 0, modType4: -1, modVal4: 0,
        contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "",
        shortName: name, lcName: name.toLowerCase(), lcPlural: name.toLowerCase() + "s",
        itemClass: 0, scanMask: 0, buyRandom: 100, ...set,
    },
});
// crön layout (novaparse cron_resource.ts; kits/xo_onedaylater.mjs).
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

const C0 = 1513, C1 = 1514, C2 = 1515, C3 = 1516, T0 = 1517, T1 = 1518, T2 = 1519, T3 = 1520;

export default {
    name: "ts-toposense",
    resources: [
        system(C0, "TS C0", 640, 600, [1292], [C1, T0]),
        system(C1, "TS C1", 700, 600, [], [C2, T1, C0]),
        system(C2, "TS C2", 760, 600, [1293, 1294], [C3, T2, C1]),
        system(C3, "TS C3", 820, 600, [1295, 1296], [T3, C2]),
        system(T0, "TS T0", 640, 550, [1297], [C0]),
        system(T1, "TS T1", 700, 550, [1298], [C1]),
        system(T2, "TS T2", 760, 550, [1299], [C2]),
        system(T3, "TS T3", 820, 550, [1300], [C3]),
        port(1292, "TS C0 Port", 1200, 0),
        port(1293, "TS C2 West", -1450, 0),
        port(1294, "TS C2 Mid", -1050, 0),
        port(1295, "TS C3 West", -1450, 0),
        port(1296, "TS C3 Mid", -1050, 0),
        port(1297, "TS T0 Port", 0, 0),
        port(1298, "TS T1 Port", 0, 0),
        port(1299, "TS T2 Port", 0, 0),
        port(1300, "TS T3 Port", 0, 0),
        outfit(522, "TS Map 1", { techLevel: 9999, modType: 16, modVal: 1, flags: 0x4000, cost: 0 }),
        outfit(523, "TS Sensor", { modType: 19, modVal: 0, onPurchase: "b9780 G522", onSell: "!b9780" }),
        cron(601, "TS Map Cron", {
            random: 100, duration: 0, preHoldoff: 0, postHoldoff: 0,
            enableOn: "b9780", onStart: "", onEnd: "g522",
        }),
    ],
};
