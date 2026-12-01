/**
 * A loop-flagged bay's launch sound (bayloop, 2026-11-30). NovaJS played
 * ARPIA's Hayai Bay launch sound 6 times for 4 launches: bays whose wëap has
 * Flags 0x0010 ("Weapon's sound is looped rather than played repeatedly")
 * were treated like looping guns. Matthew: "I suspect that it plays the
 * sound in a loop if the bay fires faster than the sound can play, and
 * otherwise, it probably plays it on each launch. Try the Nil'kemorya
 * Polaris Raven for example."
 *
 * NO stock bay carries the loop flag (every stock bay wëap is Flags 0x0002
 * or 0x0042). ARPIA's Hayai / Akarui Bays are the stock Manta Bay (wëap
 * 154: Reload 45 = 1.5 s, snd 229 "Manta Bay" = 0.578 s, the Polaris
 * Raven's 2 bays with 8 Mantas) plus the loop flag. So the rigs are run-only
 * overrides of STOCK wëap 154 flown in the stock Raven (shïp 164):
 *
 *  stock45   no override: the stock Manta Bay (Flags 0x0002), the control
 *  loop45    Flags 0x0012 (loop), Reload 45: the reload LONGER than the
 *            sound (ARPIA's Hayai exactly)
 *  loop12    Flags 0x0012, Reload 12 (0.4 s): a launch every 0.4 s or
 *            faster, SHORTER than the 0.578 s sound
 *  plain12   Flags 0x0002, Reload 12: the short reload without the flag,
 *            so loop12 can be told from overlapping one-shots
 *  loop24    Flags 0x0012, Reload 24: the 2 bays alternate, so a held
 *            trigger launches every 0.4 s, between half and all of the
 *            sound: a loop would restart every 0.578 s, "only while not
 *            already playing" every OTHER launch (0.8 s)
 *
 * `build(variant)` returns the spec (null for stock45); the evidence
 * folder's tools/gen.mjs writes each as `zz_bayloop_<variant>.json`.
 * No new ids.
 */
const VARIANTS = {
    stock45: null,
    loop45: { flags: 0x0012, reload: 45 },
    loop12: { flags: 0x0012, reload: 12 },
    plain12: { flags: 0x0002, reload: 12 },
    loop24: { flags: 0x0012, reload: 24 },
};

export function build(variant) {
    if (!(variant in VARIANTS)) throw new Error(`unknown bayloop variant ${variant}`);
    const set = VARIANTS[variant];
    if (!set) return null;
    return {
        name: `novaref-bayloop-${variant}`,
        resources: [
            { type: "wëap", id: 154, name: "Manta Bay", clone: "wëap:154", override: true, set },
        ],
    };
}

export const variants = Object.keys(VARIANTS);
