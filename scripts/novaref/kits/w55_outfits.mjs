/**
 * Wave 55 (2026-12-17), item K (Forgejo #309): oütf ModTypes 43 paint, 47
 * bomb, 48 IFF scrambler and 50 nonlethal bomb. Run-only; the pilot holds the
 * outfits (free ids 522-527) or buys them at Kit Sub Port, given an outfitter.
 *   522 Paint A 43 / (31, 16, 8)    523 Paint B 43 / (4, 28, 31)
 *   524 Bomb 47 / dësc 4792         525 Scrambler 48 / class 50
 *   526 Fizz Bomb 50 / bööm 139     527 Dud Bomb 47 / -1
 * The player's hull (shïp 893) is a 96 px square of six bands, 16 px each:
 * white, grey (16), red, green, blue, yellow: paint's effect on each.
 * Traffic of Kit Sub Range with W55_MODE=iff, anchored and armed, one colour
 * of hull and bolt per case:
 *   red     340  Flags 0x0004 always attacks the player, class 50
 *   blue    341  the same without class 50 (the control)
 *   magenta 342  class 50, hostile only by the player's record: it owns the
 *                system and the pilot's record there is bad
 * W55_MODE=iffx: green, 344, Flags 0x0001 xenophobic, class 50, and the blue control
 * (the greens then shoot the blues). W55_MODE=iffo: the green ones alone.
 */
import { over, rled, shotArt, colourBolt, anchored, armedWith, dude, traffic, weap } from "./w55_lib.mjs";
import { rgb15 } from "novaparse/synthetic/raster";

const IFF = ["iff", "iffx", "iffo"].includes(process.env.W55_MODE);
const BANDS = [[31, 31, 31], [16, 16, 16], [31, 0, 0], [0, 31, 0], [0, 0, 31], [31, 31, 0]];
const bands = { width: 96, height: 96, pixels: Array.from({ length: 96 * 96 }, (_, i) => rgb15(...BANDS[Math.floor(Math.floor(i / 96) / 16)])) };
/** Listed first in the outfitter, 522 at the top left. */
const outf = (id, name, modType, modVal) => ({ type: "oütf", id, name, clone: "oütf:128", set: {
    displayWeight: 32000 - id, mass: 0, techLevel: 1, modType, modVal, max: 99, flags: 0, cost: 100, modType2: -1, modVal2: 0, modType3: -1, modVal3: 0,
    modType4: -1, modVal4: 0, contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "", shortName: name, lcName: name, lcPlural: name,
    itemClass: 0, scanMask: 0, buyRandom: 100 } });
const paint = (r, g, b) => (r << 10) | (g << 5) | b;
const govt = (id, flags, classes) => over("gövt", id, { flags, flags2: 0, crimeTol: 10, initialRec: 0, classes: [...classes, -1, -1, -1, -1].slice(0, 4),
    allies: [-1, -1, -1, -1], enemies: [-1, -1, -1, -1] });
const CASES = process.env.W55_MODE === "iffo" ? [[722, 344, "green", 359]]
    : process.env.W55_MODE === "iffx" ? [[722, 344, "green", 359], [723, 341, "blue", 357]]
    : [[721, 340, "red", 356], [723, 341, "blue", 357], [725, 342, "magenta", 358]];
export default {
    name: "w55-outfits",
    resources: [
        outf(522, "Paint A", 43, paint(31, 16, 8)), outf(523, "Paint B", 43, paint(4, 28, 31)),
        outf(524, "Bomb", 47, 4792), outf(525, "Scrambler", 48, 50), outf(526, "Fizz Bomb", 50, 139), outf(527, "Dud Bomb", 47, -1),
        { type: "dësc", id: 4792, text: "W55 bomb text: the bomb went off." },
        rled(1983, "W55 Bands", Array.from({ length: 36 }, () => bands)),
        { type: "shän", id: 893, name: "Kit Plain Ring", clone: "shän:128", set: { "@0:i16": 1983, "@2:i16": 1984, "@4:i16": 1, "@6:i16": 96, "@8:i16": 96,
            "@30:i16": -1, "@32:i16": -1, "@54:i16": 0 } },
        over("shïp", 893, { speed: 0, accel: 0, shield: 3000, armor: 3000, shieldRecharge: 0, armorRecharge: 0 }),
        weap(345, "S Blast", 134, { guidance: -1, speed: 300, duration: 2, reload: 45, flags: 0x8102, blastRadius: 900, shieldDamage: 10, armorDamage: 10 }),
        over("spöb", 2045, { flags: 0x47 }), // 0x43 plus an outfitter (0x04): the paint has to be bought
        ...(IFF ? [
            ...shotArt(), govt(340, 4, [50, 340]), govt(341, 4, [341]), govt(342, 0, [50, 342]), govt(344, 1, [50, 344]),
            ...CASES.flatMap(([ship, g, colour, w], i) => [over("shïp", ship, { ...anchored, ...armedWith(w), ai: 3 }), colourBolt(w, colour),
                dude(560 + i, `W55 K${i}`, ship, g, 3)]),
            over("sÿst", 2045, { govt: 342, ...traffic(CASES.map((_, i) => 560 + i), CASES.length === 1 ? 4 : 9) }),
        ] : []),
    ],
};
