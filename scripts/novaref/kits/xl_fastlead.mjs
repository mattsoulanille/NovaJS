/**
 * Why do the original's escorts catch a FAST leader? (fastlead, 2026-11-29)
 *
 * cloakfollow saw deviceless escorts of a cloaked 132 px/s player come up
 * to 70-150 px behind it every ~9.1 s and overshoot a player that stopped.
 * Matthew's two candidates: (1) one escort acts as the flock's leader (on
 * attack runs too) and the rest follow it; (2) at an advanced combat rating
 * escorts of a shïp Flags 0x0020 hull get an afterburner.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). No new kit ids. Built
 * once per cell from env vars (plugin-make runs this module):
 * - XL_FLAGS     shïp Flags of the escort discs 722-726 (green, blue,
 *                yellow, magenta, cyan; kit: AI 3, Accel 600, Speed 600,
 *                Turn 60): 0, 0x0020 or 0x0040.
 * - XL_ESC_SPEED their Speed (default 600: 262 px/s).
 * - XL_SLOW      "<id>:<speed>": one disc with its own Speed (the flock's
 *                odd one out, to see whether the others follow it).
 * - XL_ARMED     "1": the discs carry the Kit Tickler (wëap 361, 1 damage),
 *                overridden here to a FIXED forward gun (Guidance -1), so
 *                an attack is made in runs, not from a turret.
 * - XL_SPEED     the player's Kit Lancer (shïp 703, inertialess) Speed
 *                (default 300: a steady 132 px/s after one Up pulse).
 * - XL_ANCHOR   "1": shïp 891 is anchored (Accel / Speed 0), so the fight
 *                stays where it launched (on the player's port).
 * - XL_AVG       sÿst 1474 Kit Blind Range's avgShips (default the kit's
 *                1): blfastlead's first defend run met no red disc at all
 *                in 150 s, so its rerun asks for 2.
 * Always: shïp 891 Kit Tough Red (the hostile red disc of sÿst 1474 Kit
 * Blind Range) gets Armor / Shield 30000 so a fight with five ticklers
 * lasts the run.
 */
import testkit from "./testkit.mjs";

const env = process.env;
const FLAGS = Number(env.XL_FLAGS) || 0;
const ESC_SPEED = Number(env.XL_ESC_SPEED) || 600;
const PLAYER_SPEED = Number(env.XL_SPEED) || 300;
const [SLOW_ID, SLOW_SPEED] = (env.XL_SLOW || "0:0").split(":").map(Number);
const ARMED = env.XL_ARMED === "1";
const ANCHOR = env.XL_ANCHOR === "1";
const AVG = Number(env.XL_AVG) || 0;

const kitRes = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kitRes(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const tickler = ARMED ? { weapons: [361, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [0, 0, 0, 0] } : {};

export default {
    name: `xl-fastlead-f${FLAGS}-s${ESC_SPEED}-p${PLAYER_SPEED}-w${SLOW_ID}x${SLOW_SPEED}-a${ARMED ? 1 : 0}${ANCHOR ? "-anchor" : ""}${AVG ? `-v${AVG}` : ""}`,
    resources: [
        ...[722, 723, 724, 725, 726].map((id) => over("shïp", id, {
            flags: FLAGS, flags2: 0, speed: id === SLOW_ID ? SLOW_SPEED : ESC_SPEED,
            outfits: [-1, -1, -1, -1], outfitCounts: [0, 0, 0, 0], ...tickler,
        })),
        over("shïp", 703, { speed: PLAYER_SPEED }),
        over("shïp", 891, { armor: 30000, shield: 30000, ...(ANCHOR ? { accel: 0, speed: 0 } : {}) }),
        ...(ARMED ? [over("wëap", 361, { guidance: -1 })] : []),
        ...(AVG ? [over("sÿst", 1474, { avgShips: AVG })] : []),
    ],
};
