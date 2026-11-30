/**
 * What a CLOAKED player can do (cloakland, 2026-11-29). Matthew: "I don't
 * think Nova lets you board ships while cloaked or land while cloaked.
 * Worth testing, though." While cloaked the player presses `l` at a
 * planet, a station, a hypergate and a wormhole, `b` at a derelict, `y` at
 * a ship and the planet (and Request Assistance), `j`, fires a weapon
 * without and with wëap Flags2 0x4000 ("can be fired while cloaked"),
 * launches a fighter and jettisons cargo.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). NO new kit ids:
 * - sÿst 2020 Kit Board Range (its derelict Kit Hulk traffic, düde 287)
 *   gains a live Kit Escort (düde 600, AI 3, gövt 360) to hail, avgShips 2,
 *   a hyperlink to sÿst 2100 Kit Range, and three more stellars around its
 *   port (Kit Board Port 2020, a 72 px planet at (0, 0), where the pilot
 *   starts), each inside its own clearance square and entry window from
 *   the start:
 *     spöb 1761 (Kit Land S315 230: the 315 x 200 station art, flags 0x11)
 *       at (0, 230);
 *     spöb 1699 (Kit Gate Far 206: the 150 px HG-V01 gate art, flags 0x11,
 *       Flags2 0x1000, HyperLinks to N1's gate 1610) at (-206, 0);
 *     spöb 1874 (Kit Worm 170: the stock 104 px wormhole, flags 0x21,
 *       Flags2 0x2200, to Kit Worm Dest 1847) at (170, 0).
 *   Their own rig systems (sÿst 1286, 1258, 1339) keep only their
 *   decorations for the run, so no stellar is listed twice.
 * - wëap 358 CL Cloak Gun (the Kit Tickler, wëap 361, slowed to 400 and
 *   unguided so its bolts show, Flags2 0x4000, self-fed: AmmoType 230 makes
 *   it a SECONDARY) and wëap 359 CL Plain Gun (the same with no 0x4000, no
 *   ammo: the PRIMARY). Run-only ids (below the pilot's 383 cap).
 */
import testkit from "./testkit.mjs";

const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);
const kit = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const moved = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const gun = (id, name, set) => {
    const r = kit("wëap", 361);
    return {
        type: "wëap", id, name, clone: r.clone,
        set: { ...r.set, speed: 400, duration: 60, reload: 30, guidance: -1, armorDamage: 1, shieldDamage: 1, ...set },
    };
};
const board = kit("sÿst", 2020);

export default {
    name: "xk-cloakland",
    resources: [
        {
            type: "sÿst", id: 2020, name: board.name, clone: board.clone,
            set: {
                ...board.set,
                links: [2100, ...none16.slice(1)],
                spobs: [2020, 1761, 1699, 1874, ...none16.slice(4)],
                // XK_LIVE (env, build time; run 2): only the live Kit Escort, to hail.
                ...(process.env.XK_LIVE
                    ? { dudes: [600, ...none8.slice(1)], dudeProbs: [100, ...zero8.slice(1)], avgShips: 2 }
                    : { dudes: [287, 600, ...none8.slice(2)], dudeProbs: [50, 50, ...zero8.slice(2)], avgShips: 2 }),
            },
        },
        moved("sÿst", 1286, { spobs: [1760, ...none16.slice(1)] }),
        moved("sÿst", 1258, { spobs: [1698, ...none16.slice(1)] }),
        moved("sÿst", 1339, { spobs: [1873, ...none16.slice(1)] }),
        moved("spöb", 1761, { x: 0, y: 230 }),
        moved("spöb", 1699, { x: -206, y: 0 }),
        moved("spöb", 1874, { x: 170, y: 0 }),
        gun(358, "CL Cloak Gun", { flags2: 0x4000, ammoType: 358 - 128, maxAmmo: 100 }),
        gun(359, "CL Plain Gun", { flags2: 0 }),
    ],
};
