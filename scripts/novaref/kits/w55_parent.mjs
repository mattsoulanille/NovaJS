/**
 * Wave 55 (2026-12-17), item F: how often does a jammed wëap Seeker 0x8000
 * missile ("may attack parent ship if jammed") turn on the ship that fired
 * it? Wave 5's rig (mïsn 1000: the target on Kit Market, 900 px east; wave 51
 * reused its hull, shïp 777, so this gives it one +100 jammer again, oütf 522,
 * ModType 33) with the kit's JamM Parent V100 (wëap 236) made countable: a primary,
 * six a second, 600 shield damage a hit on a player (Kit Lancer Lite, shïp
 * 710) of 30000 shield with no recharge. Run-only.
 */
import { anchored, kit, over } from "./w55_lib.mjs";

export default {
    name: "w55-parent",
    resources: [
        { type: "oütf", id: 522, name: "W55 Jammer 100", clone: kit("oütf", 445).clone,
            set: { ...kit("oütf", 445).set, modType: 33, modVal: 100, max: 1, shortName: "Jam100", lcName: "jam100", lcPlural: "jam100s" } },
        over("shïp", 777, { ...anchored, ai: 1, shield: 0, outfits: [522, -1, -1, -1], outfitCounts: [1, 0, 0, 0] }),
        over("wëap", 236, { flags: 0, reload: 5, duration: 240, shieldDamage: 600, armorDamage: 600 }),
        over("shïp", 710, { speed: 0, accel: 0, shield: 30000, shieldRecharge: 0, armor: 30000 }),
    ],
};
