/**
 * Shared parts of wave 55's run-only plug-ins (w55_*.mjs): kit resources with
 * fields changed, a clean weapon base, and shots drawn as small discs of one
 * exact colour. Not a plug-in itself.
 */
import testkit from "./testkit.mjs";
import { discFrame } from "novaparse/plugin_kit/sprites";
import { encodeRled } from "novaparse/synthetic/rled";

export const zero4 = [0, 0, 0, 0];
export const none4 = [-1, -1, -1, -1];
export const pad = (list, n, v = -1) => [...list, ...Array(n).fill(v)].slice(0, n);

/** The shared kit's resource. */
export const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
/** A kit resource with some fields changed: it replaces the kit's in the run. */
export const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 0, shieldDamage: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
};
export const weap = (id, name, clone, set) => ({ type: "wëap", id, name, clone: `wëap:${clone}`, set: { ...weapBase, ...set } });

export const rled = (id, name, frames) => ({ type: "rlëD", id, name, hex: Buffer.from(encodeRled(frames, { original: true })).toString("hex") });
/** A spïn: rlëD id, frame size and sheet layout. */
export const spin = (id, name, rledId, w, h, nx, ny) => {
    const v = new DataView(new ArrayBuffer(12));
    [rledId, rledId + 1, w, h, nx, ny].forEach((x, k) => v.setInt16(2 * k, x));
    return { type: "spïn", id, name, hex: Buffer.from(v.buffer).toString("hex") };
};

/** Shot graphics 40-45 (spïn 3040-3045; stock stops at 3032) in six exact colours, drawn by kit rlëDs the runs don't use. */
export const SHOT = { white: 40, red: 41, green: 42, blue: 43, yellow: 44, magenta: 45 };
const RGB = { white: [31, 31, 31], red: [31, 0, 0], green: [0, 31, 0], blue: [0, 0, 31], yellow: [31, 31, 0], magenta: [31, 0, 31] };
export const shotArt = () => Object.entries(SHOT).flatMap(([name, g], i) => [
    rled(1987 + 2 * i, `W55 ${name}`, Array.from({ length: 36 }, () => discFrame(6, RGB[name], 6))),
    spin(3000 + g, `W55 ${name}`, 1987 + 2 * i, 6, 6, 6, 6),
]);
/** A 1-damage turret bolt in one of SHOT's colours. */
export const colourBolt = (id, colour, set = {}) => weap(id, `T ${colour}`, 131,
    { guidance: 4, speed: 1000, duration: 120, reload: 20, shieldDamage: 1, armorDamage: 1, exitType: -1, graphic: SHOT[colour], ...set });

/** An unarmed, immobile, very tough hull's fields. */
export const anchored = {
    speed: 0, accel: 0, turn: 30, shield: 30000, armor: 30000, shieldRecharge: 0, armorRecharge: 0, flags: 0, flags2: 0, flags3: 0,
    strength: 50, weapons: none4, weaponCounts: zero4, weaponAmmo: zero4,
};
export const armedWith = (id) => ({ weapons: pad([id], 4), weaponCounts: pad([1], 4, 0), weaponAmmo: zero4 });
/** A düde of one hull. */
export const dude = (id, name, ship, govt, ai) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai, govt, flags: 0, infoTypes: 0, ships: pad([ship], 16), probs: pad([100], 16, 0) },
});
/** Traffic fields of a sÿst: equal shares of the düdes. */
export const traffic = (dudes, avgShips) => ({ dudes: pad(dudes, 8), dudeProbs: pad(dudes.map(() => Math.floor(100 / dudes.length)), 8, 0), avgShips });
