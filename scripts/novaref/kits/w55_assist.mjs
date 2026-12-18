/**
 * Wave 55 (2026-12-18), item L: the ränk Flags 0x0400 "request battle
 * assistance". Waves 17-19 asked traders, and warships that were already
 * fighting: all refused. Here the warships of the ränk's government (blue,
 * gövt 363, AI 3) have nothing to do, the only attacker (red, gövt 362,
 * always attacks the player) is no enemy of theirs, and their government has
 * a reinforcement fleet (flët 304: a white lead, two green escorts) that the
 * system can call. The pilot holds the kit's ränk 200 (AffilGovt 363, 0x0400)
 * or doesn't. Place: Kit Sub Range (sÿst 2045), owned by 363. Run-only.
 */
import { anchored, armedWith, colourBolt, dude, none4, over, shotArt, traffic, zero4 } from "./w55_lib.mjs";

const mobile = { ...anchored, speed: 250, accel: 250, turn: 60, shield: 3000, armor: 3000, fuel: 3000, ai: 3, strength: 50 };
export default {
    name: "w55-assist",
    resources: [
        ...shotArt(),
        colourBolt(356, "blue", { shieldDamage: 30, armorDamage: 30 }), colourBolt(357, "red", { shieldDamage: 60, armorDamage: 60, reload: 30 }),
        colourBolt(358, "green", { shieldDamage: 30, armorDamage: 30 }),
        over("shïp", 723, { ...mobile, ...armedWith(356) }), over("shïp", 721, { ...mobile, shield: 30000, armor: 30000, ...armedWith(357) }),
        over("shïp", 720, { ...mobile, ...armedWith(358) }), over("shïp", 722, { ...mobile, ...armedWith(358) }),
        dude(560, "W55 Friend", 723, 363, 3), dude(561, "W55 Foe", 721, 362, 3),
        { type: "flët", id: 304, name: "W55 Help Fleet", clone: "flët:128", set: { "@0:i16": 720, "@2:i16x4": [722, 722, 722, 722],
            "@10:i16x4": [2, 0, 0, 0], "@18:i16x4": [2, 0, 0, 0], "@26:i16": 363, "@28:i16": 1470, "@30:str256": "", "@286:i16": -1, "@288:u16": 0 } },
        over("sÿst", 2045, { govt: 363, ...traffic([560, 561], 5), reinfFleet: 304, reinfTime: 150, reinfInterval: 1 }),
        over("shïp", 893, { speed: 0, accel: 0, shield: 6000, armor: 6000, shieldRecharge: 0, armorRecharge: 0, weapons: none4, weaponCounts: zero4 }),
    ],
};
