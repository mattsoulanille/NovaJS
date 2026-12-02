/**
 * Looping weapon sounds across a BURST reload (loopburst, 2026-12-02).
 * Matthew: "We should perhaps take another look at how looping sounds play
 * on weapons with long burst reloads. Does original nova have them continue
 * to play during the burst reload?"
 *
 * Stock loop-flagged (wëap Flags 0x0010) weapons with a burst: the Hail
 * Chaingun (wëap 155: Reload 0, BurstCount 10, BurstReload 15 = 0.5 s, snd
 * 205 = 0.467 s, ammo itself, Flags3 0x0001), the Polaron Cannon (141: a
 * second-trigger beam, BurstCount 60, BurstReload 30 = 1 s, snd 210 = 1.48 s,
 * fuel), the Pulse Laser (146: Reload 15, BurstCount 15, BurstReload 15) and
 * the Wraith Graviton Beams (BurstCount 1, BurstReload 45). None has a LONG
 * burst reload (1 s at most), so the long-reload rigs are run-only overrides
 * of STOCK wëap 155 (a primary, front-firing gun) flown by one mount:
 *
 *  stockhail  no override: the stock Hail Chaingun (control, a real case)
 *  s3 / l3    Reload 6 (0.2 s), BurstCount 5 (a ~0.8 s burst), BurstReload
 *             90 (3 s), unlimited ammo; s = snd 205 (0.467 s, SHORTER than
 *             the burst), l = snd 214 "Railgun 150" (2.225 s, LONGER than
 *             the burst, shorter than the reload)
 *  s6 / l6    the same with BurstReload 180 (6 s)
 *  ammol      no burst, Reload 6, snd 214, AmmoType itself (27) with
 *             Flags3 0: the pilot carries 8 rounds, so a held trigger runs
 *             dry mid-hold
 *  ammoburst  l3 with AmmoType itself: 7 rounds run out in the 2nd burst
 *  plainl3    l3 WITHOUT the loop flag (control: one play per shot)
 *  loopcont   no burst at all: Reload 6, snd 205, unlimited, a 4 s hold
 *             (does a loop-flagged gun firing on and on loop seamlessly?)
 *
 * `build(variant)` returns the spec (null for stockhail); the evidence
 * folder's tools/gen.mjs writes each as `zz_loopburst_<variant>.json`.
 * No new ids.
 */
const BURST = { reload: 6, burstCount: 5, ammoType: -1, flags3: 0 };
const VARIANTS = {
    stockhail: null,
    s3: { flags: 0x0010, ...BURST, burstReload: 90, sound: 5 },
    l3: { flags: 0x0010, ...BURST, burstReload: 90, sound: 14 },
    s6: { flags: 0x0010, ...BURST, burstReload: 180, sound: 5 },
    l6: { flags: 0x0010, ...BURST, burstReload: 180, sound: 14 },
    ammol: { flags: 0x0010, reload: 6, burstCount: 0, burstReload: 0, sound: 14, ammoType: 27, flags3: 0 },
    ammoburst: { flags: 0x0010, ...BURST, burstReload: 90, sound: 14, ammoType: 27 },
    plainl3: { flags: 0x0000, ...BURST, burstReload: 90, sound: 14 },
    loopcont: { flags: 0x0010, reload: 6, burstCount: 0, burstReload: 0, sound: 5, ammoType: -1, flags3: 0 },
};

export function build(variant) {
    if (!(variant in VARIANTS)) throw new Error(`unknown loopburst variant ${variant}`);
    const set = VARIANTS[variant];
    if (!set) return null;
    return {
        name: `novaref-loopburst-${variant}`,
        resources: [
            { type: "wëap", id: 155, name: "Hail Chaingun", clone: "wëap:155", override: true, set },
        ],
    };
}

export const variants = Object.keys(VARIANTS);
