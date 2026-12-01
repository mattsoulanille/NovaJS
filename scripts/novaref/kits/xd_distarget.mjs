/**
 * Disabled targets (distarget, 2026-11-30; Matthew: "In original nova, I
 * think jammers turn off when the ship is disabled. I think I may have seen
 * a missile not track a disabled ship in novajs." and "While NPCs usually
 * prioritize alive threats, they often come back after to kill the disabled
 * ones. Depends on govt / ai I think. Also, some pirates are stupid and try
 * to board stuff in the middle of a fight").
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Kit sÿst 2153 Kit
 * Fight Range (port spöb 2154 at 0,0) is rebuilt for the run with no
 * traffic and three decoration markers (clones of Kit Sub Mark, flags
 * 0x20): spöb 1292 (nav default 2), 1293 (3), 1294 (4). Every placed ship
 * comes from a mission with mïsn Flags 0x0001 (auto-abort: "sometimes
 * useful to create special ships"), so once the ships exist they are
 * ORDINARY ships, not live mission ships (the Bible's 0x1000 plunder skips
 * mission ships; wave 61: an aborted mission's ship is ordinary).
 *
 * DT_MODE:
 *   jam      ONE target, shïp 724 Kit Disc Yellow overridden: immobile
 *            (Speed / Accel 0, Turn 30), Shield 0, Armor 300, no recharge,
 *            unarmed, ONE "DT Jammer 100" (oütf 626 overridden: ModType 33
 *            Jamming Type 1, ModVal 100); düde 559, AI 3 of the neutral kit
 *            gövt 363. On marker 1292 at (200, 120): 233 px from the port.
 *            The player's JamM TurnAway Long (wëap 383, JamVuln1 100, Seeker
 *            0x0010: a jammed missile turns AWAY from its target; overridden
 *            here to 5 armor / 5 shield damage, so a dozen hits can land before a kill) is jammed 98% of the time
 *            by a +100 jammer (wave 3).
 *   jamlive  the same target with shïp Flags 0x0100 (the pane reads
 *            "Armor: N%"), never disabled: the control.
 *   nojam    the same target with NO jammer.
 *   fight_<attacker>  a three-ship fight. V1 shïp 724 Kit Disc Yellow
 *            (immobile, unarmed, Shield 0, Armor 1500, AI 1 trader: what a
 *            0x1000 govt plunders) on 1293 at (-200, -130); V2 shïp 721 Kit
 *            Disc Red (immobile, unarmed, Shield 0, Armor 4000, shïp Flags
 *            0x0010 so it is disabled only at 10%, AI 3) on 1294 at (220,
 *            150); the attacker shïp 723 Kit Disc Blue (Speed 250, Accel
 *            400, Turn 60, Shield / Armor 3000, ONE Kit Raider Gun, wëap 367,
 *            a 20-damage turret, Strength 100) on 1292 at (-500, -450): 439
 *            px from V1, 937 px from V2, 672 px from the port. V1 / V2
 *            Strength 1.
 *            <attacker>: pirate3 / pirate4 (stock gövt 137 Pirate,
 *            xenophobic + 0x1000, AI 3 / AI 4; victims of stock gövt 128
 *            Federation), navy3 / navy4 (stock gövt 128 Federation, AI 3 /
 *            AI 4; victims of stock gövt 137 Pirate, a Federation enemy),
 *            neutral3 (kit gövt 363, AI 3; victims of gövt 137, which is
 *            xenophobic: reference A1). A "_pre" suffix starts V1 DISABLED
 *            (its mission's ShipGoal 5).
 *            Missions: mïsn 997 (landing offer, bit 9357) places the
 *            attacker; kit mïsn 1049 (bit 9284) and 1073 (bit 9359),
 *            overridden as Mission BBS jobs (AvailLoc 0, DispWeight 30000) at
 *            Kit Fight Port, place V1 and V2. (The first take placed the
 *            attacker from the second BBS job on nav default 4, and it never
 *            appeared.)
 *
 * Run-only ids: spöb 1292-1294, düde 559-561, mïsn 997, kit mïsn 1049 /
 * 1073, kit shïp 721 / 723 / 724, kit oütf 626, kit wëap 383, kit sÿst 2153;
 * bits 9357, 9284, 9359.
 */
import testkit from "./testkit.mjs";

const MODE = process.env.DT_MODE ?? "jam";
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
const subMark = kit("spöb", 2046);
const marker = (id, name, x, y) => ({ type: "spöb", id, name, clone: subMark.clone, set: { ...subMark.set, x, y } });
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
const misn = (id, name, bit, set) => [
    { type: "mïsn", id, name, clone: "mïsn:128",
        set: { ...misnBase, availBits: `b${bit}`, onAccept: `!b${bit}`, ...set } },
    { type: "dësc", id: 4000 + id - 128, text: `${name}. (distarget run-only mission ${id}, bit ${bit}.)` },
];
const dude = (id, name, ai, govt, shipId) => ({
    type: "düde", id, name, clone: "düde:128",
    set: { ai, govt, flags: 0, infoTypes: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] },
});
const immobile = { speed: 0, accel: 0, turn: 30, shieldRecharge: 0, armorRecharge: 0,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, outfits: none4, outfitCounts: zero4, flags: 0, flags2: 0 };
const fight = kit("sÿst", 2153);
const system = (markers) => [
    { ...fight, set: { ...fight.set, spobs: [2154, ...markers.map((m) => m.id), ...none16].slice(0, 16),
        dudes: none8, dudeProbs: zero8, avgShips: 0 } },
    ...markers.map((m) => marker(m.id, m.name, m.x, m.y)),
];

const resources = [];
if (MODE === "jam" || MODE === "jamlive" || MODE === "nojam") {
    const jammer = MODE !== "nojam" ? { outfits: [626, -1, -1, -1], outfitCounts: [1, 0, 0, 0] } : {};
    resources.push(
        ...system([{ id: 1292, name: "DT Near", x: 200, y: 120 }]),
        over("oütf", 626, { modType: 33, modVal: 100, shortName: "DT Jammer 100", lcName: "dt jammer 100",
            lcPlural: "dt jammer 100s" }, "DT Jammer 100"),
        over("wëap", 383, { armorDamage: 5, shieldDamage: 5 }),
        over("shïp", 724, { ...immobile, shield: 0, armor: 300, strength: 1, crew: 10,
            ...(MODE === "jamlive" ? { flags: 0x0100 } : {}), ...jammer }),
        dude(559, "DT Jam Target", 3, 363, 724),
        ...misn(997, "DT Jam Target", 9357, { shipDude: 559, shipStart: -2 }),
    );
} else if (MODE.startsWith("fight_")) {
    // fight_<attacker>_pre: V1 starts DISABLED (its mission's ShipGoal 5, "they start out disabled and stay
    // that way"): does the attacker go for the nearer hulk or the farther live V2 first?
    const pre = MODE.endsWith("_pre");
    const attacker = MODE.slice("fight_".length).replace(/_pre$/, "");
    const cfg = {
        pirate3: { ai: 3, govt: 137, victims: 128 },
        pirate4: { ai: 4, govt: 137, victims: 128 },
        navy3: { ai: 3, govt: 128, victims: 137 },
        navy4: { ai: 4, govt: 128, victims: 137 },
        neutral3: { ai: 3, govt: 363, victims: 137 },
    }[attacker];
    if (!cfg) throw new Error(`unknown DT_MODE ${MODE}`);
    resources.push(
        ...system([
            { id: 1292, name: "DT Attacker", x: -500, y: -450 },
            { id: 1293, name: "DT V1", x: -200, y: -130 },
            { id: 1294, name: "DT V2", x: 220, y: 150 },
        ]),
        over("shïp", 724, { ...immobile, shield: 0, armor: 1500, strength: 1, crew: 10 }),
        over("shïp", 721, { ...immobile, shield: 0, armor: 4000, strength: 1, crew: 10, flags: 0x0010 }),
        over("shïp", 723, { speed: 250, accel: 400, turn: 60, shield: 3000, armor: 3000, shieldRecharge: 0,
            armorRecharge: 0, weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4,
            outfits: none4, outfitCounts: zero4, strength: 100, flags: 0, flags2: 0 }),
        dude(559, "DT V1 Trader", 1, cfg.victims, 724),
        dude(560, "DT V2 Warship", 3, cfg.victims, 721),
        dude(561, `DT Attacker ${attacker}`, cfg.ai, cfg.govt, 723),
        ...misn(997, "DT Attacker", 9357, { shipDude: 561, shipStart: -2 }),
        ...misn(1049, "DT V1", 9284, { shipDude: 559, shipStart: -3, availLoc: 0, dispWeight: 30000,
            ...(pre ? { shipGoal: 5 } : {}) }),
        ...misn(1073, "DT V2", 9359, { shipDude: 560, shipStart: -4, availLoc: 0, dispWeight: 30000 }),
    );
} else {
    throw new Error(`unknown DT_MODE ${MODE}`);
}

export default { name: `dt-distarget-${MODE}`, resources };
