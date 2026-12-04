/**
 * Per-hull jump sequence length (jumpspeed, 2026-12-03): what the
 * original does with MORE THAN ONE jump-speed flag (shïp Flags 0x0001
 * slow 75%, 0x0002 semi-fast 125%, 0x0004 fast 150%; the Bible lists them
 * as alternatives and no stock or installed plug-in hull sets two), and
 * whether the jump BRAKE from cruise scales with the flag.
 *
 * Run-only overrides, no new ids, each in a `zz_` plug-in that loads
 * after the test kit:
 * - `l3` / `l5` / `l6` / `l7`: the Kit Lancer (shïp 703, Flags 0) with
 *   Flags 0x0003 / 0x0005 / 0x0006 / 0x0007, flown like jumpsnd's
 *   js_normal (kits/js_jumpsnd.mjs, which has the single flags).
 * - `hs_slow` / `hs_fast`: the STOCK Heavy Shuttle (shïp 129, Flags
 *   0x0120) with 0x0001 / 0x0004 added, flown like jumpsnd's js_cruise
 *   (a jump from cruise, then chained ones).
 */
import testkit from "./testkit.mjs";

const LANCER = { l3: 0x0003, l5: 0x0005, l6: 0x0006, l7: 0x0007 };
const HEAVY_SHUTTLE_FLAGS = 0x0120;
const SHUTTLE = { hs_slow: 0x0001, hs_fast: 0x0004 };

export function build(variant) {
    if (variant in LANCER) {
        const lancer = testkit.resources.find((r) => r.type === "shïp" && r.id === 703);
        if (!lancer) throw new Error("the test kit has no shïp 703");
        return {
            name: `zz_jumpspeed_${variant}`,
            resources: [{ ...lancer, override: true, set: { ...lancer.set, flags: LANCER[variant] } }],
        };
    }
    if (variant in SHUTTLE) {
        return {
            name: `zz_jumpspeed_${variant}`,
            resources: [{
                type: "shïp", id: 129, name: "Heavy Shuttle", clone: "shïp:129", override: true,
                set: { flags: HEAVY_SHUTTLE_FLAGS | SHUTTLE[variant] },
            }],
        };
    }
    throw new Error(`unknown jumpspeed variant ${variant}`);
}

export const variants = [...Object.keys(LANCER), ...Object.keys(SHUTTLE)];
