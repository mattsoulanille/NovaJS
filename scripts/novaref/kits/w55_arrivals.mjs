/**
 * Wave 55 (2026-12-17), item A (Forgejo #412): how ORDINARY sÿst traffic
 * (düde, flët) jumps in, beside wave 54's ShipStart 1 mission ships.
 *
 * Run-only plug-in (experiment pilots only; its file name sorts after
 * "testkit", so its overrides of kit resources take). It overrides kit shïp
 * 721 / 722 / 720, düde 560, flët 304, sÿst 1469 / 1470 and spöb 1096, and
 * uses the free spöb 1292 / 1293 run-only, as w54_shipstart.mjs did.
 *
 * sÿst 1469 Kit Chain Alpha and 1470 Kit Chain Bravo, linked only to each
 * other. The only landable stellar of each belongs to gövt 347, an enemy of
 * the traffic's gövt 346, so an AI 1 trader that jumps in finds no stop,
 * turns and jumps out again: a steady stream of arrivals, slow hulls too
 * (wave 16, "Kit Lane None"). Alpha's port (spöb 1096) is the player's start
 * and sits OFF the centre, at (1200, 0); a decoration marks each centre.
 *
 * W55_MODE:
 *   fast   AI 1 red discs, Speed / Accel 1000, AvgShips 5 (default)
 *   slow   the same at Speed / Accel 50
 *   flet   the only traffic is flët 304: a lead (720, white) and two to three
 *          red escorts (721), Speed / Accel 300, AvgShips 4
 */
import testkit from "./testkit.mjs";

const MODE = process.env.W55_MODE ?? "fast";
const SPEED = { fast: 1000, slow: 50, flet: 300 }[MODE];
if (!SPEED) throw new Error(`unknown W55_MODE ${MODE}`);

const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);
const none16 = Array(16).fill(-1);
const zero16 = Array(16).fill(0);
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const hull = {
    speed: SPEED, accel: SPEED, turn: 60, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0, fuel: 3000,
    weapons: [-1, -1, -1, -1], weaponCounts: [0, 0, 0, 0], weaponAmmo: [0, 0, 0, 0], ai: 1, flags: 0, flags2: 0, flags3: 0, strength: 1,
};
const port = kit("spöb", 2154);
const subMark = kit("spöb", 2046);
const traffic = MODE === "flet" ? -304 : 560;
const system = (id, link, spobs) => over("sÿst", id, {
    links: [link, ...none16.slice(1)], spobs: [...spobs, ...none16].slice(0, 16), govt: 347,
    dudes: [traffic, ...none8.slice(1)], dudeProbs: [100, ...zero8.slice(1)], avgShips: MODE === "flet" ? 4 : 5,
});

export default {
    name: `w55-arrivals-${MODE}`,
    resources: [
        over("shïp", 720, hull), over("shïp", 721, hull), over("shïp", 722, hull),
        {
            type: "düde", id: 560, name: "W55 Red", clone: "düde:128",
            set: { ai: 1, govt: 346, flags: 0, infoTypes: 0, ships: [721, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
        },
        {
            type: "flët", id: 304, name: "W55 Fleet", clone: "flët:128",
            set: { "@0:i16": 720, "@2:i16x4": [721, 722, 721, 721], "@10:i16x4": [1, 1, 0, 0], "@18:i16x4": [2, 1, 0, 0],
                "@26:i16": 346, "@28:i16": -1, "@30:str256": "", "@286:i16": -1, "@288:u16": 0 },
        },
        system(1469, 1470, [1096, 1293]),
        system(1470, 1469, [1292]),
        { type: "spöb", id: 1292, name: "W55 Bravo Centre", clone: subMark.clone, set: { ...subMark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1293, name: "W55 Alpha Centre", clone: subMark.clone, set: { ...subMark.set, x: 0, y: 0 } },
        { type: "spöb", id: 1096, name: "Kit Chain Start", clone: port.clone, set: { ...port.set, x: 1200, y: 0, govt: 347 } },
    ],
};
