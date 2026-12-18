/**
 * Wave 55 (2026-12-17), item C: the shän ShieldImage ("shield bubble",
 * EVN Bible shän; offset 64: image, mask, x size, y size). When does it
 * show, for how long, which frame, and how is it blended?
 *
 * Run-only plug-in (experiment pilots only; its file name sorts after
 * "testkit"). Place: Kit Sub Range (sÿst 2045): the player sits on the port
 * and mïsn 1023 (bit 9064, offered on landing) puts ONE ship on the mark
 * 150 px north.
 *
 * W55_MODE:
 *   kit      the ship is shïp 836: a 48 px disc (0, 0, 16) inside a one-frame
 *            96 px bubble disc of one colour (16, 12, 8): its screen colour
 *            over black, the hull and the planet gives the blend and the
 *            curve. Shield 3000 / armor 30000, no recharge, harmless.
 *   npc      the same two hulls, hostile and armed (N Bolt every 1.5 s), and
 *            the bubbles are 36-frame pointers (a ring with a spoke), so a
 *            turning player shows which frame is drawn.
 *   bubbles  stock hulls (target shïp 131 Leviathan, player 133 Starbridge,
 *            pinned) to be run with the ShieldBubbles v1 plug-in's real art.
 * The player's hull is shïp 893 (kit, npc), with the same art.
 *
 * The player's weapons, all secondaries but the last (ids 345-354, free,
 * run-only; `w` steps through them in id order).
 */
import testkit, { pointerFrames } from "./testkit.mjs";
import { discFrame } from "novaparse/plugin_kit/sprites";
import { encodeRled } from "novaparse/synthetic/rled";

const MODE = process.env.W55_MODE ?? "kit";
if (!["kit", "npc", "bubbles"].includes(MODE)) throw new Error(`unknown W55_MODE ${MODE}`);
const zero4 = [0, 0, 0, 0];
const none4 = [-1, -1, -1, -1];
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 0, shieldDamage: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
};
const weap = (id, name, clone, set) => ({ type: "wëap", id, name, clone: `wëap:${clone}`, set: { ...weapBase, ...set } });
const bolt = { guidance: 4, speed: 1500, duration: 30, reload: 45 };
const weapons = [
    weap(345, "S Bolt 1", 131, { ...bolt, flags: 2, shieldDamage: 1, armorDamage: 1 }),
    weap(346, "S Bolt 300", 131, { ...bolt, flags: 2, shieldDamage: 300, armorDamage: 300 }),
    weap(347, "S Armor Only", 131, { ...bolt, flags: 2, shieldDamage: 0, armorDamage: 100 }),
    weap(348, "S Bolt 0", 131, { ...bolt, flags: 2 }),
    weap(349, "S Ion", 131, { ...bolt, flags: 2, ionization: 10 }),
    weap(350, "S Pass", 131, { ...bolt, flags: 0x22, shieldDamage: 10, armorDamage: 10 }),
    weap(351, "S Beam", 170, { guidance: 3, speed: 0, duration: 60, reload: 120, flags: 2, beamLength: 400, beamWidth: 1,
        coronaFalloff: 8, beamColor: 0x0000ff00, coronaColor: 0x00002000, exitType: -1, shieldDamage: 1, armorDamage: 1 }),
    weap(352, "S Blast", 134, { guidance: -1, speed: 300, duration: 2, reload: 45, flags: 0x8102, blastRadius: 300,
        shieldDamage: 10, armorDamage: 10 }),
    weap(353, "S Drain", 131, { ...bolt, flags: 2, shieldDamage: 30000, armorDamage: 0 }),
    weap(354, "P Rapid", 131, { ...bolt, reload: 4, shieldDamage: 1, armorDamage: 1 }),
    weap(355, "N Bolt", 131, { ...bolt, reload: 45, shieldDamage: 1, armorDamage: 1 }),
];
const armed = MODE === "npc" ? { weapons: [355, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 }
    : { weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 };
const bare = { weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, weapons2: none4, weaponCounts2: zero4, weaponAmmo2: zero4,
    outfits: none4, outfitCounts: zero4, outfits2: none4, outfitCounts2: zero4 };
const targetHull = { speed: 0, accel: 0, turn: MODE === "npc" ? 30 : 0, shield: 3000, armor: 30000, shieldRecharge: 0, armorRecharge: 0,
    flags: 0, flags2: 0, strength: 50, ai: MODE === "npc" ? 3 : 1, deionize: 100, ionization: 1000, ...bare, ...armed };
const playerHull = { speed: 0, accel: 0, turn: 30, shield: 3000, armor: 30000, shieldRecharge: 0, armorRecharge: 0, flags: 0, flags2: 0,
    strength: 50, maxGuns: 8, maxTurrets: 8, freeMass: 1000, deionize: 100, ionization: 1000, ...bare };

const rled = (id, name, frames) => ({ type: "rlëD", id, name, hex: Buffer.from(encodeRled(frames, { original: true })).toString("hex") });
const art = MODE === "npc"
    ? [rled(1983, "W55 Hull", Array.from({ length: 36 }, () => discFrame(48, [0, 0, 16], 46))),
        rled(1985, "W55 Bubble", pointerFrames(96, [16, 12, 8], [0, 31, 0], { outer: 47, inner: 38, spokeFrom: 38, spokeTo: 47, spokeHalfWidth: 3 }))]
    : [rled(1983, "W55 Hull", Array.from({ length: 36 }, () => discFrame(48, [0, 0, 16], 46))),
        rled(1985, "W55 Bubble", [discFrame(96, [16, 12, 8], 94)])];
// The player's hull in npc mode keeps the kit ring (a white spoke at the nose).
const shan = (id, name, base, size) => ({ type: "shän", id, name, clone: "shän:128", set: { "@0:i16": base, "@2:i16": base + 1, "@4:i16": 1,
    "@6:i16": size, "@8:i16": size, "@30:i16": -1, "@32:i16": -1, "@54:i16": 0, "@64:i16": 1985, "@66:i16": 1986, "@68:i16": 96, "@70:i16": 96 } });

const kitHulls = [over("shïp", 836, targetHull), over("shïp", 893, playerHull),
    shan(836, "Kit Sub Target", 1983, 48), MODE === "npc" ? shan(893, "Kit Plain Ring", 1955, 24) : shan(893, "Kit Plain Ring", 1983, 48), ...art];
const stockHulls = [
    { type: "shïp", id: 131, name: "W55 Target", clone: "shïp:131", override: true, set: targetHull },
    { type: "shïp", id: 133, name: "W55 Player", clone: "shïp:133", override: true, set: playerHull },
    over("düde", 319, { ships: [131, ...Array(15).fill(-1)] }),
];
export default {
    name: `w55-shield-${MODE}`,
    resources: [...weapons, ...(MODE === "bubbles" ? stockHulls : kitHulls),
        ...(MODE === "npc" ? [over("düde", 319, { ai: 3, govt: 362 })] : [])],
};
