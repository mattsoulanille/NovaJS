/**
 * Stellar owner record (stellarowner, 2026-11-28): when a stellar owned by
 * govt G sits in a system whose own govt is not G (an independent system,
 * or one owned by a third govt H), WHICH legal record decides its MinStatus
 * check and its hail's Status word: the current system's, G's in G's own
 * systems, or something govt-wide? And does a gate follow the same rule as
 * a planet? (Background: Matthew's ARPIA plug-in, HG-P-153 in the
 * independent, unlinked P-153, owned by ARPIA with MinStatus 45, which
 * "Pirate Hunt VI" means to open with CompGovt ARPIA +45.)
 *
 * Run-only plug-in, STANDALONE (no test kit needed; the stock Shuttle of
 * the base pilot flies). sÿst 1531-1534 / 1536-1539, spöb 1310-1326, gövt
 * 270-271, ränk 170, mïsn 997, dësc 4869-4870, bits 9360-9361 are free in
 * the kit too; mïsn 996 (the rank mission) is the KIT's wave-52 id, so do
 * not install this beside the kit.
 *
 *   gövt 270 SO Owner G   (CrimeTol 10, InitialRec 0, class 270)
 *   gövt 271 SO Third H   (CrimeTol 10, InitialRec 0, class 271; no ties)
 *   sÿst 1531 SO Indep X  (govt -1, NO links):
 *       spöb 1311 SO Gate X   (0,0)   hypergate of G, MinStatus 45 -> 1313
 *       spöb 1310 SO Port X   (100,0) planet of G, MinStatus 45
 *       spöb 1312 SO Open X   (0,600) planet, no govt, MinStatus -32767
 *                             (where mïsn 997 is offered and completed)
 *   sÿst 1532 SO Home Y   (govt G): spöb 1313 SO Gate Y (0,0), gate of G,
 *                             open (MinStatus -32767) -> 1311, 1316
 *   sÿst 1533 SO Third Z  (govt H, NO links):
 *       spöb 1316 SO Gate Z   (0,0)   hypergate of G, MinStatus 45 -> 1313
 *       spöb 1315 SO Port Z   (100,0) planet of G, MinStatus 45
 *   sÿst 1534 SO Home Y2  (govt G, no stellar): a second G system, for
 *                             "which of G's systems" follow-ups.
 *   sÿst 1536 SO Home W / 1537 SO Home V / 1538 SO Home U (govt G): each a
 *                             gate of G at (0,0) -> 1313 and a planet of G at
 *                             (100,0), both MinStatus 0 (W: spöb 1318 / 1319),
 *                             45 (V: 1320 / 1321) or -32767 (U: 1322 / 1323):
 *                             does a gate in its owner's own system read the
 *                             record at all (Matthew, 2026-11-28)?
 *   sÿst 1539 SO Home T  (govt G): spöb 1326 SO Open T (-100,0) an open
 *                             planet (no govt) where mïsn 996 grants ränk 170
 *                             (affiliated G, Flags 0x0200 "land regardless of
 *                             MinStatus") while bit 9361 is set; spöb 1324
 *                             SO Gate T (0,0) and 1325 SO Port T (100,0), both
 *                             of G, MinStatus 45: does the rank open them to
 *                             a pilot HOSTILE in T (record -500)?
 *   mïsn 997 SO Pay G    offered on landing at SO Open X while bit 9360 is
 *                             set (OnAccept clears it), ReturnStel SO Open X,
 *                             CompGovt G, CompReward 60, CompText dësc 4870.
 *
 * Pilots start ON a gate (Enter Ship), so the first `l` answers for the
 * gate; a click on the planet 100 px east selects it for the next `l`.
 */
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);

const G = 270, H = 271;
const govt = (id, name) => ({
    type: "gövt", id, name, clone: "gövt:128",
    set: {
        voiceType: -1, flags: 0, flags2: 0, scanFine: 0, crimeTol: 10, smugPenalty: 0,
        disabPenalty: 50, boardPenalty: 50, killPenalty: 100, shootPenalty: 0, initialRec: 0,
        maxOdds: 1000, classes: [id, -1, -1, -1], allies: none4, enemies: none4, skillMult: 100,
        scanMask: 0, commName: name.slice(0, 15), targetCode: "", require: 0, inhJam: zero4,
        mediumName: name,
    },
});
const system = (id, name, x, y, govtId, spobs) => ({
    type: "sÿst", id, name, clone: "sÿst:130",
    set: {
        x, y, links: none16, spobs: [...spobs, ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0, govt: govtId, buoy: -1, asteroids: 0,
        interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
        visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
    },
});
const spob = (id, name, x, y, clone, set) => ({
    type: "spöb", id, name, clone: `spöb:${clone}`,
    set: {
        x, y, tribute: 0, techLevel: 1, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        govt: -1, minStatus: -32767, custPic: -1, custSnd: -1, defenseDude: -1, defenseCount: 0,
        flags2: 0, hyperlinks: none8, onDominate: "", onRelease: "", landingFee: 0, gravity: 0,
        weapon: -1, strength: 0, deadType: -1, deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
        ...set,
    },
});
// The kit's hypergate (wave 28's Kit Gate Deny): spöb 1400's art, Type 1.
const gate = (id, name, govtId, minStatus, links) => spob(id, name, 0, 0, 1400, {
    type: 1, flags: 0x11, flags2: 0x1000, govt: govtId, minStatus, techLevel: 0,
    custPic: 37, custSnd: 120, hyperlinks: [...links, ...none8].slice(0, 8),
});
const planet = (id, name, x, y, govtId, minStatus) => spob(id, name, x, y, 138, { flags: 0x43, govt: govtId, minStatus });

const misnBase = {
    availStel: 1312, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: 1312, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: -1, shipSyst: -1, shipDude: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: 0, compGovt: G, compReward: 60, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: 4870, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0,
    flags2: 0, refuseText: -1, availShipType: -1, availBits: "b9360", onAccept: "!b9360", onRefuse: "",
    onSuccess: "", onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "",
    acceptButton: "", refuseButton: "", dispWeight: 0,
};

export default {
    name: "so-stellarowner",
    resources: [
        govt(G, "SO Owner G"),
        govt(H, "SO Third H"),
        system(1531, "SO Indep X", 1300, 1600, -1, [1311, 1310, 1312]),
        system(1532, "SO Home Y", 1360, 1600, G, [1313]),
        system(1533, "SO Third Z", 1420, 1600, H, [1316, 1315]),
        system(1534, "SO Home Y2", 1480, 1600, G, []),
        gate(1311, "SO Gate X", G, 45, [1313]),
        planet(1310, "SO Port X", 100, 0, G, 45),
        planet(1312, "SO Open X", 0, 600, -1, -32767),
        gate(1313, "SO Gate Y", G, -32767, [1311, 1316]),
        gate(1316, "SO Gate Z", G, 45, [1313]),
        planet(1315, "SO Port Z", 100, 0, G, 45),
        // Matthew's follow-up ("Do hypergates even consider legal record?"):
        // gates of G in G's OWN systems, each with a planet of G 100 px east
        // under the same MinStatus (the planet control).
        system(1536, "SO Home W", 1300, 1660, G, [1318, 1319]),
        gate(1318, "SO Gate W", G, 0, [1313]),
        planet(1319, "SO Port W", 100, 0, G, 0),
        system(1537, "SO Home V", 1360, 1660, G, [1320, 1321]),
        gate(1320, "SO Gate V", G, 45, [1313]),
        planet(1321, "SO Port V", 100, 0, G, 45),
        system(1538, "SO Home U", 1420, 1660, G, [1322, 1323]),
        gate(1322, "SO Gate U", G, -32767, [1313]),
        planet(1323, "SO Port U", 100, 0, G, -32767),
        system(1539, "SO Home T", 1480, 1660, G, [1326, 1324, 1325]),
        planet(1326, "SO Open T", -100, 0, -1, -32767),
        gate(1324, "SO Gate T", G, 45, [1313]),
        planet(1325, "SO Port T", 100, 0, G, 45),
        { type: "ränk", id: 170, name: "SO Land Anywhere G", clone: "ränk:128",
            set: { "@0:i16": 1, "@2:i16": G, "@4:i16": 100, "@6:i32": 0, "@10:i32": 0, "@22:i16": 0x0200 } },
        { type: "mïsn", id: 996, name: "SO Rank G", clone: "mïsn:128",
            set: { ...misnBase, availStel: 1326, returnStel: -1, compGovt: -1, compReward: 0, compText: -1,
                availBits: "b9361", onAccept: "!b9361 K170" } },
        { type: "dësc", id: 4000 + 996 - 128, text: "SO Rank G: accepting grants ränk 170 (land on G's stellars regardless of MinStatus)." },
        { type: "mïsn", id: 997, name: "SO Pay G", clone: "mïsn:128", set: misnBase },
        { type: "dësc", id: 4869, text: "SO Pay G: land here again to finish. Completing it pays SO Owner G +60 (CompReward)." },
        { type: "dësc", id: 4870, text: "SO Pay G complete." },
    ],
};
