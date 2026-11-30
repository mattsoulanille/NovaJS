/**
 * Bay fighters across a jump (fighterjump, 2026-11-29; Matthew: "If I jump
 * with my fighters out and then recall them in the next system, my ammo
 * does not get refunded", and via the hub: bay craft with NO fuel, such as
 * the Star Wars plug-in's TIE fighters (shïp Fuel 75) and the Extra
 * Outfits plug-in's Stand-Off Rocket Launcher (Fuel 0) and Defense Drone
 * (Fuel 10), are they left behind when the carrier jumps?).
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take):
 *
 * - Jump rig: kit sÿst 2045 Kit Sub Range links to sÿst 1690 "XJ Jump B"
 *   (30 map units east, the escorthail rig's run-only ids again: spöb 1395
 *   XJ B Port at 0,0 and 1396 XJ B Mark 150 px north). Kit Sub Range also
 *   gets spöb 1397 "XJ Pad", a decoration stellar (flags 0) 1,150 px EAST
 *   of its centre, outside the 1,000 px no-jump zone and on the jump's own
 *   heading: a pilot started there launches and jumps without flying out,
 *   so the fighters sit in formation, at rest, when `j` is pressed, and
 *   the jump back from B arrives beside the pad.
 * - Fighters (stock bays, stock hulls overridden for this run only):
 *     wëap 149 Viper Bay       -> shïp 144 Fed Viper, Fuel 300 (stock)
 *     wëap 150 Anaconda Bay    -> shïp 145 Fed Anaconda, Fuel 0
 *     wëap 153 Thunderhead Bay -> shïp 157 Thunderhead, Fuel 75 (the TIE's)
 *     wëap 169 Pirate Viper Bay -> shïp 166 Pirate Viper, Fuel 100 (one
 *                                 jump's worth exactly)
 *   Each gets Speed 900 / Accel 2000 / Turn 60 so it keeps formation on
 *   the Kit Lancer (Speed 800) through the jump's turn and burn.
 *
 * No shared-kit ids: sÿst 1690 and spöb 1395-1397 are run-only (free in
 * the kit); kit sÿst 2045 and stock shïp 144 / 145 / 157 / 166 are
 * overridden for the run only.
 */
import kit from "./testkit.mjs";

const kitResource = (type, id) => {
    const r = kit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`testkit has no ${type} ${id}`);
    return r;
};
const subRange = kitResource("sÿst", 2045);
const subPort = kitResource("spöb", 2045);
const subMark = kitResource("spöb", 2046);
const none16 = Array(16).fill(-1);

/** A stock bay fighter made fast enough to keep formation, with `fuel`. */
const fighter = (id, name, fuel) => ({
    type: "shïp", id, name, clone: `shïp:${id}`, override: true,
    set: { fuel, speed: 900, accel: 2000, turn: 60 },
});

export default {
    name: "xj-fighterjump",
    resources: [
        { ...subRange, set: { ...subRange.set, links: [1690, ...none16].slice(0, 16),
            spobs: [2045, 2046, 1397, ...none16].slice(0, 16) } },
        { ...subMark, id: 1397, name: "XJ Pad",
            set: { ...subMark.set, x: 1150, y: 0, flags: 0 } },
        { ...subRange, id: 1690, name: "XJ Jump B",
            set: { ...subRange.set, x: -530, y: -700, links: [2045, ...none16].slice(0, 16),
                spobs: [1395, 1396, ...none16].slice(0, 16) } },
        { ...subPort, id: 1395, name: "XJ B Port" },
        { ...subMark, id: 1396, name: "XJ B Mark" },
        fighter(144, "Fed Viper", 300),
        fighter(145, "Fed Anaconda", 0),
        fighter(157, "Thunderhead", 75),
        fighter(166, "Pirate Viper", 100),
    ],
};
