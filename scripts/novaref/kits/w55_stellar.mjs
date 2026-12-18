/**
 * Wave 55 (2026-12-17), item H: which NPCs does an armed stellar fire at?
 * Kit Sub Port belongs to gövt 346 (whose only enemy class is 347) and fires
 * small white bolts from a turret (a beam never fires: the Bible rules beams
 * out for a stellar). The traffic is unarmed, immobile discs, one colour per
 * case; W55_CASES picks the cases of a run, because a stellar fires at its
 * nearest enemy only and one case could hide another:
 *   red     347 AI 3   the stellar's enemy
 *   cyan    347 AI 1   the enemy's unarmed-trader AI
 *   blue    340 AI 3   counts 346 an enemy, but 346 doesn't list it
 *   green   363 AI 3   neutral
 *   yellow  362 AI 3   Flags 0x0004 always attacks the player
 *   magenta 341 AI 3   Flags 0x0001 xenophobic
 *   white   -1  AI 3   no government
 * Run-only. W55_CASES: colours, comma-separated (default all). W55_PROVOKED=1 adds Flags2 0x0200 (fires only when provoked).
 */
import { over, shotArt, colourBolt, anchored, dude, traffic } from "./w55_lib.mjs";

const ALL = { red: [721, 347, 3], cyan: [726, 347, 1], blue: [723, 340, 3], green: [722, 363, 3], yellow: [724, 362, 3], magenta: [725, 341, 3], white: [720, -1, 3] };
const CASES = (process.env.W55_CASES ?? Object.keys(ALL).join(",")).split(",").map((c) => {
    if (!ALL[c]) throw new Error(`unknown case ${c}`);
    return ALL[c];
});
export default {
    name: "w55-stellar",
    resources: [
        ...shotArt(), colourBolt(345, "white", { speed: 1200, duration: 120, reload: 20 }),
        over("gövt", 340, { flags: 0, flags2: 0, classes: [340, -1, -1, -1], allies: [-1, -1, -1, -1], enemies: [346, -1, -1, -1] }),
        over("gövt", 341, { flags: 1, flags2: 0, classes: [341, -1, -1, -1], allies: [-1, -1, -1, -1], enemies: [-1, -1, -1, -1] }),
        ...CASES.map(([ship, , ai]) => over("shïp", ship, { ...anchored, ai })),
        ...CASES.map(([ship, govt, ai], i) => dude(560 + i, `W55 H${i}`, ship, govt, ai)),
        over("spöb", 2045, { govt: 346, weapon: 345, strength: 10000, flags2: process.env.W55_PROVOKED ? 0x0200 : 0 }),
        over("sÿst", 2045, { govt: 346, ...traffic(CASES.map((_, i) => 560 + i), 4) }),
    ],
};
