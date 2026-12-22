/**
 * Natural NPC hulks and 0x1000 plunderers (npcboard2, 2026-12-21,
 * NOVAREF_OWNER=npcboard2). Re-test of npcplunder finding 1 ("a 0x1000
 * warship never boards a disabled NPC") with NATURAL victims: ordinary
 * stock TRAFFIC (düde 129 "Trader": Civvies Shuttles etc., AI 1; düde 134
 * "Tough Trader": Pegasus / Starbridge / Valkyrie / IDA Frigate, AI 2,
 * gövt 157) with their real sprites, no mission ship, disabled by the
 * player's own fire (or, in `p`, by the pirates themselves).
 *
 * Run-only plug-in; no new ids. Overrides: kit sÿst 2100 Kit Range (its
 * traffic: stock düdes only; linked to 2101 so arrivals come in) and kit
 * shïp 818 Kit Ring Crawler (the player: Speed 300, Shield / Armor 30000 so
 * pirates cannot hurt him, one wëap 367 Kit Raider Gun turret, 20 / 20 a
 * bolt, tapped one bolt at a time so a trader is disabled, not killed).
 *
 *  a   Association (stock düde 228, gövt 176, flag 0x1000, AI 3) 40 +
 *      Trader 129 30 + Tough Trader 134 30, avgShips 6.
 *  p   Pirate (stock düde 133, gövt 137, xenophobic, 0x1000, AI 3) 40 +
 *      Trader 129 30 + Tough Trader 134 30, avgShips 6. The player carries
 *      the Wraith cloak (pilot side) so the pirates do not just chase him.
 *  k   the kit cell: Association 228 50 + a SLOW stock Pegasus trader 50,
 *      avgShips 6. The trader is ordinary traffic, not a mission ship: düde
 *      630 (run-only: AI 1, the stock Civvies gövt 157) flying shïp 724,
 *      re-cloned for the run from the stock Pegasus (shïp 132: its sprite
 *      via shän 724 = shän 132, its 400 / 110 shield / armor, crew 10, its
 *      gun) with Speed 40 / Accel 100 only, so the player can catch and
 *      disable it by the port and keep the hulk on screen.
 *  kp  the slow Pegasus traders 60 + Pirates 133 40 (avgShips 6): the
 *      pirates make the hulks; the player never fires.
 *  kc  Association 228 50 + the stock Pirate Carrier traders 268 (AI 1,
 *      gövt 169, an Association ENEMY: the flag's "trader-type enemies")
 *      50, avgShips 6; the player never fires.
 */
import testkit from "./testkit.mjs";

const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const kitOver = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const none4 = [-1, -1, -1, -1], zero4 = [0, 0, 0, 0];
const none8 = Array(8).fill(-1), zero8 = Array(8).fill(0);
const none16 = Array(16).fill(-1);

const player = kitOver("shïp", 818, {
    speed: 300, shield: 30000, armor: 30000, shieldRecharge: 0, armorRecharge: 0,
    weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4,
    fuel: 3000,
});
const range = (dudes, probs, avgShips = 6) => [
    kitOver("sÿst", 2100, {
        dudes: [...dudes, ...none8.slice(dudes.length)], dudeProbs: [...probs, ...zero8.slice(probs.length)], avgShips,
        links: [2101, ...none16.slice(1)],
    }),
    kitOver("sÿst", 2101, { links: [2100, ...none16.slice(1)] }),
];

const slowPegasus = [
    { type: "shïp", id: 724, name: "Pegasus", clone: "shïp:132", set: { speed: 40, accel: 100 } },
    { type: "shän", id: 724, name: "Pegasus", clone: "shän:132", set: {} },
    kitOver("düde", 630, { ai: 1, govt: 157, flags: 0, ships: [724, ...none16.slice(1)], probs: [100, ...Array(15).fill(0)] }),
];

export function build(variant) {
    const resources = {
        a: [player, ...range([228, 129, 134], [40, 30, 30])],
        p: [player, ...range([133, 129, 134], [40, 30, 30])],
        k: [player, ...slowPegasus, ...range([228, 630], [50, 50])],
        kp: [player, ...slowPegasus, ...range([133, 630], [40, 60])],
        kc: [player, ...range([228, 268], [50, 50])],
    }[variant];
    if (!resources) throw new Error(`unknown npcboard2 variant ${variant}`);
    return { name: `xq-npcboard2-${variant}`, resources };
}

export default build(process.env.NB2_VARIANT ?? "a");
