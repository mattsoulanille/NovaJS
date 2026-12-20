/**
 * Wave 56 (2026-12-20), item B (Forgejo #437, #303): what does `Sxxx` do to a
 * mission that is already active? Run-only, over the test kit; it OVERRIDES
 * the stock mïsn 891 / 892 "Auroran Interception Fleet" and përs 225, so
 * experiment pilots only.
 *
 * 891 / 892 keep every stock field (invisible, no travel or return stellar,
 * ShipSyst -6, ShipStart 1, ShipGoal 0, ShipBehav 0, OnShipDone `S` of the
 * other) except the fleet: 891 brings two RED discs, 892 three YELLOW ones,
 * weak (armor 25, no shield), hostile, with a 1-damage gun, so they fly up to
 * the player, whose Kit Beam Turret (380 px here) kills one a shot. The kit's R15 rig places them:
 * sÿst 1415 Kit R15 Range (port spöb 1976) <-> 1421 Kit R15 Next; mïsn 1026
 * (bit 9259, offered on landing) has no ships and OnAccept `S891`.
 *
 * W56_B:
 *   pair    as above
 *   chain   892's OnShipDone is empty: after the 892 fleet nothing may come
 *           (the control: does a done fleet come back by itself?)
 *   top     the pair with ShipStart -1 ("on top of nav default 1", the port) in
 *           place of the stock 1 ("jump in"): wave 40's R15 had -1
 *   abort   the pair, and 892's OnShipDone also sets bit 9361, which offers mïsn
 *           997 at the next landing, OnAccept `A891`: does it end one copy or all?
 *   accept  #303: përs 225 in sÿst 1488 (wave 48's in-flight offer rig) hails
 *           with LinkMission 1066, which has one GREEN ship of its own
 *           (ShipSyst -1, ShipStart -1) and OnAccept `S1027 S997`: one YELLOW
 *           ship with ShipStart -1 and one RED ship with ShipStart 1, both
 *           ShipSyst -6
 */
import { colourBolt, dude, kit, none4, over, pad, shotArt, zero4 } from "./w55_lib.mjs";
import w48 from "./w48_pers225.mjs";

const MODE = process.env.W56_B ?? "pair";
if (!["pair", "chain", "top", "abort", "accept"].includes(MODE)) throw new Error(`unknown W56_B ${MODE}`);
const weak = { shield: 0, armor: 25, shieldRecharge: 0, armorRecharge: 0, fuel: 3000, flags: 0, flags2: 0, flags3: 0, strength: 10, deathDelay: 10 };
const still = { ...weak, speed: 0, accel: 0, turn: 0, ai: 1, weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 };
const fleet = { ...weak, speed: 900, accel: 900, turn: 60, ai: 3, weapons: pad([350], 4), weaponCounts: pad([1], 4, 0), weaponAmmo: zero4 };
const top = MODE === "top" ? { shipStart: -1 } : {};
const stock = (id, set) => ({ type: "mïsn", id, name: `W56 fleet ${id}`, clone: `mïsn:${id}`, override: true, set });
const common = [
    over("mïsn", 1026, { shipCount: -1, shipDude: -1, shipGoal: -1, onAccept: "!b9259 S891", onShipDone: "" }),
    over("sÿst", 1415, { links: pad([1421], 16) }), over("sÿst", 1421, { links: pad([1415], 16) }),
];
const accept = [
    ...w48.resources, over("shïp", 722, still), over("shïp", 724, still), dude(560, "W56 Green", 722, 363, 1), dude(561, "W56 Yellow", 724, 363, 1),
    over("shïp", 721, { ...still, speed: 900, accel: 900, turn: 60 }), dude(562, "W56 Red", 721, 363, 1),
    over("mïsn", 1066, { availBits: "", onAccept: "S1027 S997", shipCount: 1, shipSyst: -1, shipStart: -1, shipDude: 560 }),
    over("mïsn", 1027, { shipDude: 561 }),
    { type: "mïsn", id: 997, name: "W56 red jump-in", clone: "mïsn:128", set: { ...kit("mïsn", 1027).set, shipDude: 562, shipStart: 1 } },
];
const enders = MODE !== "abort" ? [] : [
    { type: "mïsn", id: 997, name: "W56 ender", clone: "mïsn:128", set: { ...kit("mïsn", 1026).set, availBits: "b9361", onAccept: "!b9361 A891",
        shipCount: -1, shipDude: -1, shipGoal: -1, onShipDone: "" } },
    { type: "dësc", id: 4000 + 997 - 128, text: "W56 ender: A891." },
];
const pair = [
    ...enders,
    over("wëap", 360, { beamLength: 380, reload: 15 }), // the player's beam reaches only what is on screen, so every kill is seen
    ...shotArt(), colourBolt(350, "white", { duration: 30 }),
    over("shïp", 721, fleet), over("shïp", 724, fleet), dude(560, "W56 Red", 721, 362, 3), dude(561, "W56 Yellow", 724, 362, 3),
    stock(891, { shipDude: 560, shipCount: 2, ...top }),
    stock(892, { shipDude: 561, shipCount: 3, ...top, ...(MODE === "chain" ? { onShipDone: "" } : MODE === "abort" ? { onShipDone: "S891 b9361" } : {}) }),
];
export default { name: `w56-pingpong-${MODE}`, resources: MODE === "accept" ? accept : [...common, ...pair] };
