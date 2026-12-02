/**
 * FFP Turret reach (ffpturret, 2026-12-01; Matthew: "We should measure how
 * far 'FFP Turret' from 'ForceField Weapons' fires. I think in NovaJS, it may
 * be firing too short. Maybe, in the original, the subs get some velocity
 * from the original shot").
 *
 * The plug-in's wëap 363 "FFP Turret" is a turret bolt (Guidance 4, Speed
 * 1500, Count 1, Inaccuracy 20) whose only job is to submunition, on expiry,
 * into ONE wëap 360 "FFP anti ship": a freeflight rocket (Guidance 6) of
 * Speed 0, Count 500, prox 40 / blast 48, ProxSafety 5, that subs into
 * itself (SubLimit 19) on a proximity detonation only (Flags2 0x0020). With
 * no velocity of its own, how far the rocket goes depends entirely on what
 * it is launched with.
 *
 * The ForceField Weapons plug-in (Matthew's, installed per run) uses wëap
 * 359-372 and oütf 600-610, which the test kit ALSO uses, so the kit (file
 * name "testkit", loading after "ForceField Weapons") overrides them. This
 * run-only plug-in (file name sorts after "testkit") therefore carries
 * BYTE-EXACT copies of the plug-in's 363 / 360 at free ids, only the SubType
 * remapped; the plug-in itself is installed for its graphics (spïn 3100 ->
 * its rlëD) and its explosion (bööm 160).
 *
 *   wëap 350 FT FFP Turret      = FF 363, SubType 351
 *   wëap 351 FT FFP anti ship   = FF 360, SubType 351 (itself, SubLimit 19)
 *   wëap 352 FT FFP Turret Aim0 = FF 363 with Inaccuracy 0, SubType 351
 *   wëap 353 FT Probe A          primary fixed gun, Speed 600, Count 6 (120
 *                                px), no damage -> ONE 354
 *   wëap 354 FT Probe A Sub      unguided, Speed 200, Count 60, SubTheta 0
 *   wëap 355 FT Probe B          primary fixed gun, Speed 300, Count 6 (60
 *                                px), no damage -> ONE 356
 *   wëap 356 FT Probe B Sub      unguided, Speed 0, Count 60
 *   oütf 590-593 launchers for 350 / 352 / 353 / 355 (a landing keeps
 *   only weapons with an oütf).
 *
 * The range: kit sÿst 2153 Kit Fight Range (port spöb 2154 at 0,0), no
 * traffic, rebuilt with the target marker spöb 1292 at (FT_DIST, 0) (nav
 * default 2) and moon decorations (spöb 1293-1304) as a 2-D ruler: x / y =
 * +-300 / +-600 and the four diagonals at 425 px. The target: kit shïp 724
 * Kit Disc Yellow made immobile, unarmed, Shield 0, Armor 400 (one wëap 360
 * hit, 2 mass damage, is 0.5% on the target pane), shïp Flags 0x0100
 * (the pane reads "Armor: N%"); düde 559 AI 3 of the neutral kit gövt 363;
 * mïsn 997 (landing offer at the port, bit 9357, Flags 0x0001 auto-abort so
 * the ship is ordinary) puts it on the marker (ShipStart -2).
 *
 * FT_DIST: the target's distance east of the port (default 1500).
 *
 * wëap 357 FT Rocket 600 (rocket from the ship, Speed 600), 348 FT Rocket Parent (fixed, Speed 900, Count 6)
 * -> 349 FT Rocket Sub 300 (rocket, Speed 300): how a rocket reaches its Speed from its launcher's velocity.
 *
 * Run-only ids: wëap 348-349 / 350-357, oütf 590-595, spöb 1292-1304, düde 559, mïsn
 * 997 (bit 9357), kit shïp 724, kit sÿst 2153.
 */
import fs from "node:fs";
import os from "node:os";
import testkit from "./testkit.mjs";
import { parseResourceFork } from "resource_fork";

const DIST = Number(process.env.FT_DIST ?? 1500);
const FF_PATH = process.env.FT_FF ?? `${os.homedir()}/.local/share/novaref/evidence/20261201-ffpturret/plugins/ForceField Weapons`;

const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);
const none16 = Array(16).fill(-1);
const zero16 = Array(16).fill(0);
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set, name) => {
    const r = kit(type, id);
    return { type, id, name: name ?? r.name, clone: r.clone, set: { ...r.set, ...set } };
};

/** The plug-in's own wëap bytes (its resource fork), by id. */
function ffWeap(id) {
    const fork = fs.readFileSync(`${FF_PATH}/..namedfork/rsrc`);
    const map = parseResourceFork(fork.buffer.slice(fork.byteOffset, fork.byteOffset + fork.byteLength));
    const type = Object.keys(map).find((t) => t.startsWith("w") && t.endsWith("ap"));
    const r = map[type]?.[id];
    if (!r) throw new Error(`ForceField Weapons has no wëap ${id} (${FF_PATH})`);
    return { name: r.name, hex: Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength).toString("hex") };
}
const copy = (id, from, name, set) => {
    const src = ffWeap(from);
    return { type: "wëap", id, name, hex: src.hex, set };
};

const probeBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 0, shieldDamage: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
    exitType: -1,
};
const probe = (id, name, set) => ({ type: "wëap", id, name, clone: "wëap:128", set: { ...probeBase, ...set } });
const gun = (id, name, wid) => ({
    type: "oütf", id, name, clone: "oütf:130",
    set: {
        displayWeight: 1000 + id, mass: 0, techLevel: 1, modType: 1, modVal: wid, max: 32,
        flags: 0, cost: 1000, modType2: -1, modVal2: 0, modType3: -1, modVal3: 0, modType4: -1, modVal4: 0,
        contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "",
        shortName: name, lcName: name.toLowerCase(), lcPlural: name.toLowerCase() + "s",
        itemClass: 0, scanMask: 0, buyRandom: 100,
    },
});

const subMark = kit("spöb", 2046);
const marker = (id, name, x, y) => ({ type: "spöb", id, name, clone: subMark.clone, set: { ...subMark.set, x, y } });
const port = kit("spöb", 2154);
const decoration = (id, name, x, y) => ({
    type: "spöb", id, name, clone: "spöb:132",
    set: { ...port.set, x, y, flags: 0, techLevel: 0, specialTech: [-1, -1, -1], specialTech2: [-1, -1, -1, -1, -1],
        defenseDude: -1, defenseCount: 0, custPic: -1, custSnd: -1, weapon: -1, strength: 0 },
});
const D = 425;
const ruler = [[300, 0], [-300, 0], [0, 300], [0, -300], [600, 0], [-600, 0], [0, 600], [0, -600],
    [D, D], [D, -D], [-D, D], [-D, -D]];
const fight = kit("sÿst", 2153);
const misnBase = {
    availStel: 2154, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
    travelStel: -1, returnStel: -1, cargoType: -1, cargoQty: 0, pickupMode: -1, dropoffMode: -1,
    scanMask: 0, payVal: 0, shipCount: 1, shipSyst: -1, shipGoal: -1, shipBehav: -1,
    shipNameID: -1, shipStart: -2, compGovt: -1, compReward: 0, shipSubtitle: -1, briefText: -1,
    quickBrief: -1, loadCargText: -1, dropCargText: -1, compText: -1, failText: -1, timeLimit: -1,
    canAbort: 1, shipDoneText: -1, auxShipCount: -1, auxShipDude: -1, auxShipSyst: -1, flags: 0x0001,
    flags2: 0, refuseText: -1, availShipType: -1, onAccept: "", onRefuse: "", onSuccess: "",
    onFailure: "", onAbort: "", require: 0, datePostInc: 0, onShipDone: "", acceptButton: "",
    refuseButton: "", dispWeight: 0,
};

export default {
    name: `xf-ffpturret-d${DIST}`,
    resources: [
        { ...fight, set: { ...fight.set, spobs: [2154, 1292, ...ruler.map((_, k) => 1293 + k), ...none16].slice(0, 16),
            dudes: none8, dudeProbs: zero8, avgShips: 0, persons: none8, personProbs: zero8 } },
        marker(1292, "FT Target Mark", DIST, 0),
        ...ruler.map(([x, y], k) => decoration(1293 + k, `FT Ruler ${x},${y}`, x, y)),
        over("shïp", 724, { speed: 0, accel: 0, turn: 30, shield: 0, armor: 400, shieldRecharge: 0, armorRecharge: 0,
            weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, outfits: none4, outfitCounts: zero4,
            flags: 0x0100, flags2: 0, strength: 1, crew: 10 }),
        { type: "düde", id: 559, name: "FT Target", clone: "düde:128",
            set: { ai: 3, govt: 363, flags: 0, infoTypes: 0, ships: [724, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] } },
        { type: "mïsn", id: 997, name: "FT Target", clone: "mïsn:128",
            set: { ...misnBase, availBits: "b9357", onAccept: "!b9357", shipDude: 559 } },
        { type: "dësc", id: 4000 + 997 - 128, text: "FT Target. (ffpturret run-only mission 997, bit 9357.)" },
        copy(350, 363, "FT FFP Turret", { subType: 351 }),
        copy(351, 360, "FT FFP anti ship", { subType: 351 }),
        copy(352, 363, "FT FFP Turret Aim0", { subType: 351, inaccuracy: 0 }),
        probe(353, "FT Probe A", { reload: 30, duration: 6, guidance: -1, speed: 600, graphic: 0,
            subCount: 1, subType: 354, subTheta: 0 }),
        probe(354, "FT Probe A Sub", { reload: 30, duration: 60, guidance: -1, speed: 200, graphic: 3, sound: -1 }),
        probe(355, "FT Probe B", { reload: 30, duration: 6, guidance: -1, speed: 300, graphic: 0,
            subCount: 1, subType: 356, subTheta: 0, sound: -1 }),
        probe(356, "FT Probe B Sub", { reload: 30, duration: 60, guidance: -1, speed: 0, graphic: 4, sound: -1 }),
        // Rocket probes (secondaries): how a freeflight rocket (Guidance 6) gets up to its Speed from
        // its launcher's velocity, fired from the ship and as a submunition.
        probe(357, "FT Rocket 600", { reload: 30, duration: 90, guidance: 6, speed: 600, graphic: 3, flags: 0x0002 }),
        probe(348, "FT Rocket Parent", { reload: 30, duration: 6, guidance: -1, speed: 900, graphic: 0, flags: 0x0002,
            subCount: 1, subType: 349, subTheta: 0 }),
        probe(349, "FT Rocket Sub 300", { reload: 30, duration: 90, guidance: 6, speed: 300, graphic: 4, sound: -1 }),
        gun(594, "FT Rocket 600", 357),
        gun(595, "FT Rocket Parent", 348),
        gun(590, "FT FFP Turret", 350),
        gun(591, "FT FFP Turret Aim0", 352),
        gun(592, "FT Probe A", 353),
        gun(593, "FT Probe B", 355),
    ],
};
