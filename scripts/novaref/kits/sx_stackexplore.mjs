/**
 * Stacked-system exploration (stackexplore, 2026-11-28): when a control
 * bit swaps which copy of a STACKED system (several sÿst at one map
 * position, picked by Visibility) exists for a pilot, does the newly
 * visible copy count as explored when the old copy was? (Matthew: ARPIA's
 * Residio has 13 copies at one spot, arpia:769-844, each with its own
 * Culuria spöb, and its missions swap them while you are landed on
 * Culuria; NovaJS showed the new copy unexplored.)
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's stock Shuttle
 * flies). sÿst 1560-1570, spöb 1340-1350, mïsn 1063-1067 / 1073 (kit ids
 * on the retire list; never install this beside the kit), dësc 4935-4939 /
 * 4945, bits 9390-9391. Systems sit at map x 620-744, y 410-490, east and
 * south of every stock system (stock x -358..587, y -330..300).
 *
 *   Home stack, (700,450), every copy linked to every group below:
 *     sÿst 1560 SX Home   !b9391  spöb 1340 SX Home Port (0,0), 0x43
 *     sÿst 1570 SX Home    b9391  spöb 1350 SX Home Moon (0,0), 0x4D
 *   Group 1: same position, same name (Residio's case), (660,410):
 *     sÿst 1561 SX Alpha  !b9390  spöb 1341 SX Alpha Port, 0x43
 *     sÿst 1562 SX Alpha   b9390  spöb 1342 SX Alpha Moon, 0x4D
 *   Group 2: same name, B four map units east and two south:
 *     sÿst 1563 SX Beta   !b9390  (740,410)  spöb 1343 SX Beta Port, 0x43
 *     sÿst 1564 SX Beta    b9390  (744,412)  spöb 1344 SX Beta Moon, 0x4D
 *   Group 3: same position, different name, (660,490):
 *     sÿst 1565 SX Gamma  !b9390  spöb 1345 SX Gamma Port, 0x43
 *     sÿst 1566 SX Delta   b9390  spöb 1346 SX Delta Moon, 0x4D
 *   Group 4: as group 1, but A is only level 1 (entered, never landed),
 *     (740,490):
 *     sÿst 1567 SX Eps    !b9390  spöb 1347 SX Eps Port, 0x43
 *     sÿst 1568 SX Eps     b9390  spöb 1348 SX Eps Moon, 0x4D
 *   sÿst 1569 SX Far (620,410), spöb 1349 SX Far Port: linked to 1561 and
 *     1562 only, so it is drawn after the swap only if 1562 counts as
 *     explored (or the map keeps drawing A's neighbours).
 *
 *   mïsn 1063 SX Swap Groups  landing dialog (AvailLoc 3) at SX Home Port,
 *                             !b9390, OnAccept b9390 (A copies -> B copies)
 *   mïsn 1073 SX Swap Home    landing dialog at SX Home Port, b9390 & !b9391,
 *                             OnAccept b9391: swaps the system you are in
 *   mïsn 1064-1067 SX E <x>   BBS jobs anywhere (AvailStel -1), AvailBits
 *                             E1562 / E1561 / E1569 / E1570: the NCB
 *                             "explored" test on B1, A1 (control yes), Far
 *                             (control no) and the home B copy.
 */
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);

const system = (id, name, x, y, visibility, spobs, links) => ({
    type: "sÿst", id, name, clone: "sÿst:130",
    set: {
        x, y, links: [...links, ...none16].slice(0, 16), spobs: [...spobs, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0, govt: -1, buoy: -1, asteroids: 0,
        interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
        visibility, reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
    },
});
const planet = (id, name, flags) => ({
    type: "spöb", id, name, clone: "spöb:138",
    set: {
        x: 0, y: 0, flags, tribute: 0, techLevel: 1, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
    },
});

const HOME_A = 1560, HOME_B = 1570;
const A1 = 1561, B1 = 1562, A2 = 1563, B2 = 1564, A3 = 1565, B3 = 1566, A4 = 1567, B4 = 1568, FAR = 1569;
const GROUPS = [A1, B1, A2, B2, A3, B3, A4, B4];
const PORT = 0x43, MOON = 0x4D;

const misnBase = {
    availStel: 1340, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: -1, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, availBits: "", onAccept: "", onRefuse: "",
    onSuccess: "", onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "",
    acceptButton: "", refuseButton: "", dispWeight: 30000,
};
const mission = (id, name, set, text) => [
    { type: "mïsn", id, name, clone: "mïsn:128", set: { ...misnBase, ...set } },
    { type: "dësc", id: 4000 + id - 128, text },
];
const eTest = (id, syst, label) => mission(id, `SX E ${label}`,
    { availStel: -1, availLoc: 0, availBits: `E${syst}` },
    `SX E ${label}: listed only while the NCB test E${syst} (has the player explored sÿst ${syst}) is true.`);

export default {
    name: "sx-stackexplore",
    resources: [
        system(HOME_A, "SX Home", 700, 450, "!b9391", [1340], GROUPS),
        system(HOME_B, "SX Home", 700, 450, "b9391", [1350], GROUPS),
        planet(1340, "SX Home Port", PORT),
        planet(1350, "SX Home Moon", MOON),
        system(A1, "SX Alpha", 660, 410, "!b9390", [1341], [HOME_A, HOME_B, FAR]),
        system(B1, "SX Alpha", 660, 410, "b9390", [1342], [HOME_A, HOME_B, FAR]),
        planet(1341, "SX Alpha Port", PORT),
        planet(1342, "SX Alpha Moon", MOON),
        system(A2, "SX Beta", 740, 410, "!b9390", [1343], [HOME_A, HOME_B]),
        system(B2, "SX Beta", 744, 412, "b9390", [1344], [HOME_A, HOME_B]),
        planet(1343, "SX Beta Port", PORT),
        planet(1344, "SX Beta Moon", MOON),
        system(A3, "SX Gamma", 660, 490, "!b9390", [1345], [HOME_A, HOME_B]),
        system(B3, "SX Delta", 660, 490, "b9390", [1346], [HOME_A, HOME_B]),
        planet(1345, "SX Gamma Port", PORT),
        planet(1346, "SX Delta Moon", MOON),
        system(A4, "SX Eps", 740, 490, "!b9390", [1347], [HOME_A, HOME_B]),
        system(B4, "SX Eps", 740, 490, "b9390", [1348], [HOME_A, HOME_B]),
        planet(1347, "SX Eps Port", PORT),
        planet(1348, "SX Eps Moon", MOON),
        system(FAR, "SX Far", 620, 410, "", [1349], [A1, B1]),
        planet(1349, "SX Far Port", PORT),
        ...mission(1063, "SX Swap Groups", { availBits: "!b9390", onAccept: "b9390" },
            "SX Swap Groups: accepting sets b9390, which hides SX Alpha / Beta / Gamma / Eps (copy A) and shows their B copies."),
        ...mission(1073, "SX Swap Home", { availBits: "b9390 & !b9391", onAccept: "b9391" },
            "SX Swap Home: accepting sets b9391, which hides the SX Home you are landed in (sÿst 1560) and shows its copy 1570."),
        ...eTest(1064, B1, "B1 1562"),
        ...eTest(1065, A1, "A1 1561"),
        ...eTest(1066, FAR, "Far 1569"),
        ...eTest(1067, HOME_B, "HomeB 1570"),
    ],
};
