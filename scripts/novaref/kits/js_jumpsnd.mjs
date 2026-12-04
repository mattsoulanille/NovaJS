/**
 * The hyperspace jump sound (jumpsnd, 2026-12-03). Matthew: "sound for
 * jumping at 2x speed is definitely wrong. At 1x, it also seems wrong,
 * slightly. Maybe the wrong snd? Maybe the wrong speed?"
 *
 * The data's hyperspace sounds are snd 128 "Warp up" (6.08 s), 129 "Warp
 * up.x2" (4.21 s) and 130 "Warp out" (2.52 s). Which warp-up plays may
 * depend on the hull's jump speed (shïp Flags 0x0001 slow 75%, 0x0002
 * semi-fast 125%, 0x0004 fast 150%), so the rigs fly the test kit's Kit
 * Lancer (shïp 703, Flags 0) and run-only copies of it with one jump-speed
 * flag set. Each copy OVERRIDES shïp 703 and must load after the test kit:
 * the plug-in's file name starts "zz_" (the evidence folder's gen.mjs
 * writes `zz_jumpsnd_<variant>.json`). No new ids.
 */
import testkit from "./testkit.mjs";

const VARIANTS = { fast: 0x0004, semifast: 0x0002, slow: 0x0001 };

export function build(variant) {
    if (!(variant in VARIANTS)) throw new Error(`unknown jumpsnd variant ${variant}`);
    const lancer = testkit.resources.find((r) => r.type === "shïp" && r.id === 703);
    if (!lancer) throw new Error("the test kit has no shïp 703");
    return {
        name: `zz_jumpsnd_${variant}`,
        resources: [{ ...lancer, override: true, set: { ...lancer.set, flags: VARIANTS[variant] } }],
    };
}

export const variants = Object.keys(VARIANTS);
