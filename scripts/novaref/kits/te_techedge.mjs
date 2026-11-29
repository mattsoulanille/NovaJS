/**
 * Tech-level markdown edge (techedge, 2026-11-29): the hirefee run found
 * that ports of TechLevel 5 or less mark a hull below their level down 3% a
 * level and ports of 6 and 7 do not, but across real ports that differ in
 * many ways. Matthew: "That sounds wrong. Is there a govt discount or
 * something?" This rig varies ONE field per run.
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's stock Shuttle
 * flies). `build({ tl, govt })` returns the spec for one cell:
 *
 *   sÿst 1620 TE Yard     (govt = the cell's, NO links, no traffic) at
 *                          map (1700, -1700)
 *   spöb 1390 TE Port     (0, 0), Flags 0x4D (land, outfitter, shipyard,
 *                          bar), TechLevel = the cell's, NO SpecialTech,
 *                          govt = the cell's, MinStatus -32767
 *
 * Fourteen stock hulls the port would never stock (TechLevels 14-15) are
 * overridden to the TechLevel and Cost in HULLS, BuyRandom and HireRandom
 * 100, no Availability / Require, ShortName "T<tl> <cost>" (the tile names
 * its own list price and level). Every stock hull of TechLevel 5 or less
 * that a shipyard could offer at random (BuyRandom > 0) is overridden to
 * BuyRandom / HireRandom 0, so the grid holds only the rig's hulls (the
 * pilot's own Shuttle, shïp 128, is left alone: a hull of the class you fly
 * shows no price anyway).
 *
 * Ids: sÿst 1620 and spöb 1390 are free in the kit too (the kit's 1390 is a
 * sÿst); no gövt of its own (the cells use -1, stock 128 Federation and
 * stock 144 Wild Geese).
 */
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);

// [stock shïp id, TechLevel, Cost]
export const HULLS = [
    [141, 1, 100000],
    [142, 1, 123456],
    [144, 1, 999],
    [145, 1, 150],
    [155, 1, 100],
    [156, 1, 99],
    [161, 2, 100000],
    [163, 2, 54321],
    [177, 3, 100000],
    [143, 3, 87654],
    [187, 4, 100000],
    [178, 5, 100000],
    [179, 6, 100000],
    [274, 8, 100000],
];
// Stock hulls of TechLevel <= 5 with BuyRandom > 0 (besides the Shuttle 128).
const CLUTTER = [361, 362, 363, 379, 129, 136, 167, 364, 369, 370, 133, 135, 137, 140, 157, 367, 368, 371, 372];

export function build({ tl, govt = -1, name = `te-techedge-tl${tl}` }) {
    return {
        name,
        resources: [
            { type: "sÿst", id: 1620, name: "TE Yard", clone: "sÿst:130", set: {
                x: 1700, y: -1700, links: none16, spobs: [1390, ...none16].slice(0, 16),
                dudes: none8, dudeProbs: zero8, avgShips: 0, govt, buoy: -1, asteroids: 0,
                interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
                visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
            } },
            { type: "spöb", id: 1390, name: "TE Port", clone: "spöb:138", set: {
                x: 0, y: 0, flags: 0x4D, tribute: 0, techLevel: tl, specialTech: [-1, -1, -1],
                specialTech2: [-1, -1, -1, -1, -1], govt, minStatus: -32767, custPic: -1, custSnd: -1,
                defenseDude: -1, defenseCount: 0, flags2: 0, hyperlinks: none8, onDominate: "",
                onRelease: "", landingFee: 0, gravity: 0, weapon: -1, strength: 0, deadType: -1,
                deadTime: 0, explodeType: -1, onDestroy: "", onRegen: "",
            } },
            ...HULLS.map(([id, techLevel, cost]) => ({
                type: "shïp", id, name: `T${techLevel} ${cost}`, clone: `shïp:${id}`, override: true,
                set: {
                    techLevel, cost, buyRandom: 100, hireRandom: 100, availability: "", require: 0n,
                    shortName: `T${techLevel} ${cost}`,
                },
            })),
            ...CLUTTER.map((id) => ({
                type: "shïp", id, clone: `shïp:${id}`, override: true,
                set: { buyRandom: 0, hireRandom: 0 },
            })),
        ],
    };
}

// The default cell (TechLevel 5, independent); the queue builds the others.
export default build({ tl: 5 });
