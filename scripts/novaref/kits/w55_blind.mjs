/**
 * Wave 55 (2026-12-17), item B: turret blind spots, the WEAPON's own (wëap
 * Flags 0x1000 front / 0x2000 sides / 0x4000 rear) against the SHIP's (shïp
 * Flags, the same bits), each alone and both at once. Waves 45, 47 and 50
 * read the weapon's three sectors and the hull's rear one; this rig has every
 * pair, a beam turret, a fixed gun and a front-quadrant gun with the bits, a
 * lead that falls in another sector than the target, and NPC shooters.
 *
 * Every weapon fires at once (primaries, held Space) and each draws its own
 * 6 px disc of one exact colour at its own speed, so one spin reads them all:
 *   356 white   turret, no flags (the control)
 *   357 red     turret, 0x1000 front
 *   358 green   turret, 0x2000 sides
 *   359 blue    turret, 0x4000 rear
 *   360 yellow  front-quadrant gun (Guidance 7), 0x1000 front
 *   361 magenta fixed gun (Guidance -1), 0x7000
 *   362 white / 363 green (0x4000) / 364 red (0x1000)  beam turrets
 *
 * Place: wave 47's Kit Blind Spin (sÿst 1484): the player on the port, mïsn
 * 1070 (bit 9305) puts the ship(s) on the marker 300 px north.
 * Run-only (experiment pilots only; its file name sorts after "testkit").
 *
 * W55_MODE  spin (default) | beam | lead | npc
 * W55_HULL  none (default) | front | side | rear | all3: the player hull's
 *           shïp Flags in the first three modes
 */
import testkit, { pointerFrames } from "./testkit.mjs";
import { discFrame } from "novaparse/plugin_kit/sprites";
import { encodeRled } from "novaparse/synthetic/rled";

const MODE = process.env.W55_MODE ?? "spin";
const HULL = { none: 0, front: 0x1000, side: 0x2000, rear: 0x4000, all3: 0x7000 }[process.env.W55_HULL ?? "none"];
if (!["spin", "beam", "lead", "npc"].includes(MODE) || HULL === undefined) throw new Error("bad W55_MODE / W55_HULL");
const FRONT = 0x1000, SIDE = 0x2000, REAR = 0x4000;
const zero4 = [0, 0, 0, 0];
const none4 = [-1, -1, -1, -1];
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
// Graphic 40-45 = spïn 3040-3045 (stock stops at 3032), drawn by six of the kit's rlëD ids that this run doesn't use.
const COLOURS = [["White", [31, 31, 31]], ["Red", [31, 0, 0]], ["Green", [0, 31, 0]], ["Blue", [0, 0, 31]], ["Yellow", [31, 31, 0]], ["Magenta", [31, 0, 31]]];
const art = COLOURS.flatMap(([name, rgb], i) => {
    const rled = 1987 + 2 * i;
    const spin = new DataView(new ArrayBuffer(12));
    [rled, rled + 1, 6, 6, 6, 6].forEach((v, k) => spin.setInt16(2 * k, v));
    return [
        { type: "rlëD", id: rled, name: `W55 ${name}`, hex: Buffer.from(encodeRled(Array.from({ length: 36 }, () => discFrame(6, rgb, 6)), { original: true })).toString("hex") },
        { type: "spïn", id: 3040 + i, name: `W55 ${name}`, hex: Buffer.from(spin.buffer).toString("hex") },
    ];
});
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 1, shieldDamage: 1,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
};
const weap = (id, name, clone, set) => ({ type: "wëap", id, name, clone: `wëap:${clone}`, set: { ...weapBase, ...set } });
const LEAD = MODE === "lead", NPC = MODE === "npc";
const speed = (v) => LEAD ? 500 + (1000 - v) / 2 : v; // lead: 500 / 550 / 600 / 650
const bolt = { guidance: 4, reload: LEAD ? 4 : NPC ? 20 : 3, duration: LEAD ? 90 : 60, exitType: -1 };
const beam = { guidance: 3, speed: 0, duration: 90, reload: 60, exitType: -1, coronaFalloff: 16 };
const weapons = [
    weap(356, "T White", 131, { ...bolt, speed: speed(1000), graphic: 40 }),
    weap(357, "T Red F", 131, { ...bolt, speed: speed(900), graphic: 41, flags: FRONT }),
    weap(358, "T Green S", 131, { ...bolt, speed: speed(800), graphic: 42, flags: SIDE }),
    weap(359, "T Blue R", 131, { ...bolt, speed: speed(700), graphic: 43, flags: REAR }),
    weap(360, "Q Yellow F", 131, { ...bolt, guidance: 7, speed: 600, graphic: 44, flags: FRONT }),
    weap(361, "G Magenta FSR", 131, { ...bolt, guidance: -1, speed: 1000, duration: 30, graphic: 45, flags: 0x7000 }),
    weap(362, "B White", 170, { ...beam, beamLength: 120, beamWidth: 1, beamColor: 0x00ffffff, coronaColor: 0 }),
    weap(363, "B Green R", 170, { ...beam, beamLength: 280, beamWidth: 1, beamColor: 0x0000ff00, coronaColor: 0, flags: REAR }),
    weap(364, "B Red F", 170, { ...beam, beamLength: 200, beamWidth: 3, beamColor: 0x00ff0000, coronaColor: 0, flags: FRONT }),
];
// The player: the 96 px kit ring, whose white spoke (36-46 px out) clears the port's 72 px planet.
const player = [
    over("shïp", 893, { speed: LEAD ? 250 : 0, accel: LEAD ? 2000 : 0, turn: LEAD ? 30 : 10, flags: HULL, flags2: 0 }),
    { ...kit("shän", 893), set: { ...kit("shän", 893).set, "@0:i16": 1957, "@2:i16": 1958, "@6:i16": 96, "@8:i16": 96 } },
];
// W55_SHIPS (npc mode): the hulls to draw from, by default all five.
const SHIPS = (process.env.W55_SHIPS ?? "837,838,840,841,842").split(",").map(Number);
// npc: five hostile anchored hulls, one per case, each with its own colour.
const npcHull = (id, w, flags) => over("shïp", id, { speed: 0, accel: 0, turn: 30, shield: 30000, armor: 30000, ai: 3, strength: 50,
    flags, flags2: 0, weapons: [w, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 });
const npc = [
    npcHull(837, 356, 0), npcHull(838, 357, 0),
    npcHull(840, 365, FRONT), npcHull(841, 359, 0), npcHull(842, 366, REAR),
    weap(365, "T Green", 131, { ...bolt, speed: 800, graphic: 42 }), weap(366, "T Yellow", 131, { ...bolt, speed: 600, graphic: 44 }),
    over("düde", 319, { ai: 3, govt: 362, ships: [...SHIPS, ...none16].slice(0, 16),
        probs: [...SHIPS.map(() => 100 / SHIPS.length), ...zero16].slice(0, 16) }),
    over("mïsn", 1070, { shipCount: 12 }),
];
export default {
    name: `w55-blind-${MODE}`,
    resources: [...art, ...weapons, ...player, ...(NPC ? npc : [over("shïp", 836, { armor: 30000, armorRecharge: 1000 })])],
};
