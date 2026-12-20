/**
 * Wave 56 (2026-12-20), item A (Forgejo #431): do the player's hired escorts,
 * and mission ships, count against a system's AvgShips?
 *
 * Run-only (experiment pilots only; its file name sorts after "testkit"). It
 * is wave 55's `fast` arrivals rig (w55_arrivals.mjs: sÿst 1469 Kit Chain
 * Alpha, whose only port, the player's start at (1200, 0), is an enemy of its
 * AI 1 red traffic, so every trader that jumps in turns and jumps out: a
 * steady stream of arrivals), AvgShips 5, with companions beside the player:
 *
 * W56_A:
 *   traffic  nothing else. The escort runs use this mode too: the pilot
 *            brings the escorts (shïp 722, green).
 *   misn     mïsn 997 (bit 9360, offered on landing) puts five immobile green
 *            ships (ShipSyst -1, ShipStart -1, ShipGoal 0) on the port. (The
 *            first try, run arr_misn, gave them no goal and Turn 60: they flew
 *            off and were gone within seconds.)
 *   misn3    the same with three ships (do they each take a place?)
 *   guard    the same mission with ShipGoal 3 / ShipBehav 1: five mobile green
 *            ships that protect the player and stay in formation
 */
import { dude, kit, over, pad, zero4, none4 } from "./w55_lib.mjs";

const MODE = process.env.W56_A ?? "traffic";
if (!["traffic", "misn", "misn3", "guard"].includes(MODE)) throw new Error(`unknown W56_A ${MODE}`);
const bare = { turn: 60, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0, fuel: 3000,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, ai: 1, flags: 0, flags2: 0, flags3: 0, strength: 1 };
const port = kit("spöb", 2154), mark = kit("spöb", 2046);
const system = (id, link, spobs) => over("sÿst", id, { links: pad([link], 16), spobs: pad(spobs, 16), govt: 347,
    dudes: pad([560], 8), dudeProbs: pad([100], 8, 0), avgShips: 5 });
const job = kit("mïsn", 1027);
export default {
    name: `w56-avgships-${MODE}`,
    resources: [
        over("shïp", 721, { ...bare, speed: 1000, accel: 1000 }),
        over("shïp", 722, MODE.startsWith("misn") ? { ...bare, speed: 0, accel: 0, turn: 0 } : { ...bare, speed: 600, accel: 600 }),
        dude(560, "W56 Red", 721, 346, 1), dude(561, "W56 Green", 722, 363, 1),
        system(1469, 1470, [1096, 1293]), system(1470, 1469, [1292]),
        { type: "spöb", id: 1292, name: "W56 Bravo Centre", clone: mark.clone, set: { ...mark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1293, name: "W56 Alpha Centre", clone: mark.clone, set: { ...mark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1096, name: "Kit Chain Start", clone: port.clone, set: { ...port.set, x: 1200, y: 0, govt: 347 } },
        { type: "mïsn", id: 997, name: "W56 five ships", clone: "mïsn:128", set: { ...job.set, availStel: 1096, availBits: "b9360",
            onAccept: "!b9360", shipSyst: -1, shipStart: -1, shipCount: MODE === "misn3" ? 3 : 5, shipDude: 561, ...(MODE === "guard" ? { shipGoal: 3, shipBehav: 1 } : { shipGoal: 0 }) } },
        { type: "dësc", id: 4000 + 997 - 128, text: "W56 five ships (run-only mission 997)." },
    ],
};
