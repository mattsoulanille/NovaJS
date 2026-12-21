/**
 * A held standoff hull out of ammo, and a standoff hull holding beyond
 * 1,200 px (ammohold, 2026-12-21, NOVAREF_OWNER=ammohold).
 *
 * Questions (the hub, for branch t3/fix-empty-ammo-standoff):
 *  1. A stock Fed Patrol Boat (shïp 142: 5 Medium Blasters, 4 Raven Rocket
 *     pods; Flags2 0x008A = 0x0002 standoff + 0x0008 + 0x0080 "run away /
 *     dock if out of ammo for all ammo-using weapons") as a mission's
 *     ShipGoal 0 destroy target with ShipBehav 0: once its Ravens are
 *     spent, does it leave, land, or fight on, and how far out does it hold
 *     before and after? Controls: the same with ShipGoal -1, and the same
 *     hull as ordinary traffic.
 *  2. A loaded standoff hull holding where its missiles reach well beyond
 *     NovaJS's flat 1,200 px NPC fire range: does it fire from there (and
 *     from how far), or close in?
 *
 * Run-only plug-in (experiment pilots only; installed under its variant
 * file name `yb_<variant>.json`, which sorts after "testkit"). No new ids:
 * run-only overrides of kit düde 632 (AI Subject 3), kit mïsn 979 (Kit AI 3
 * subject, bit 9020, offered at Kit Port), kit shïp 760 (AI Subject Disc),
 * kit shïp 763 (the player's Kit Lancer Heavy), kit spöb 2101 (Kit Market),
 * kit sÿst 2100 (Kit Range), stock shïp 142 and stock wëap 135.
 *
 * Every variant: the player's Kit Lancer Heavy (763) with its shield cut to
 * 1,000 (armor 30,000, no recharge), so every Raven (8 shield) and every
 * test missile (15) is a step of the status bar's shield line (154 px).
 *
 *  g0     düde 632 = shïp 142 of the always-hostile gövt 362, its Ravens
 *         cut to 12 rockets; mïsn 979 ShipGoal 0 (destroy), ShipBehav 0
 *         (attack the player), ShipStart -1 (Kit Port, beside the player).
 *  gm1    g0 with ShipGoal -1 (no goal), ShipBehav 0.
 *  traf   no mission: sÿst 2100's traffic is düde 632 alone, avgShips 1.
 *  g0s    g0 with the stock 60 Ravens.
 *  g0b    g0 with ShipBehav -1 (the destroy goal without "attack the
 *         player"; the hull's gövt 362 attacks him anyway).
 *  gbb    g0 with ShipGoal -1 and ShipBehav -1: a plain mission ship.
 *  far_m  düde 632 = the yellow AI Subject Disc (760) of the neutral gövt
 *         363, Flags2 0x0002, armed only with the stock Radar Missile
 *         (wëap 135) made a 3,300 px missile (Duration 300, 15 / 1 damage),
 *         40 rounds; mïsn 979 ShipStart -2 (nav default 2, Kit Market),
 *         Kit Market moved to (1800, 0); the player tickles it from Kit
 *         Port (the Kit Tickler turret reaches 2,250 px).
 *  far_pb the stock Patrol Boat (60 Ravens) of the neutral gövt 363 on Kit
 *         Market moved to (1500, 0), tickled the same way.
 *  far_mq far_m tickled AT ONCE (Tab and the first tickle in the Leave's
 *         own keys step): far_m's disc had flown in to ~1,270 px before its
 *         first tickle reached it.
 *  far_pbq far_pb tickled at once, the same way.
 *  fast_m far_m's disc at Speed 1000 / Accel 1500 on Kit Port beside the
 *         player (ShipStart -1), tickled at once: it should back off about
 *         3.7 s of its top speed, well past 1,200 px.
 *  far_h  far_m's disc of the always-hostile gövt 362 at 1,800 px, never
 *         tickled: where does an on-sight attacker with a 3,300 px missile
 *         hold?
 */
import testkit from "./testkit.mjs";

const kit = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const kitOver = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const stockOver = (type, id, name, set) => ({ type, id, name, clone: `${type}:${id}`, override: true, set });

const none16 = Array(16).fill(-1), zero16 = Array(16).fill(0);
const none8 = Array(8).fill(-1), zero8 = Array(8).fill(0);

const player = kitOver("shïp", 763, { shield: 1000, shieldRecharge: 0, armor: 30000, armorRecharge: 0 });
const dude = (shipId, govt) => kitOver("düde", 632, { govt, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] });
const mission = (set) => kitOver("mïsn", 979, set);
const patrolBoat = (ravens) => stockOver("shïp", 142, "Fed Patrol Boat", { weaponAmmo: [-1, ravens, 0, 0] });
const longMissile = stockOver("wëap", 135, "Radar Missile", { duration: 300, shieldDamage: 15, armorDamage: 1 });
const standoffDisc = kitOver("shïp", 760, {
    flags2: 0x0002, weapons: [135, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [40, 0, 0, 0],
});
const market = (x) => kitOver("spöb", 2101, { x, y: 0 });

export function build(variant) {
    const resources = {
        g0: [player, patrolBoat(12), dude(142, 362), mission({ shipGoal: 0, shipBehav: 0, shipStart: -1 })],
        gm1: [player, patrolBoat(12), dude(142, 362), mission({ shipGoal: -1, shipBehav: 0, shipStart: -1 })],
        g0s: [player, dude(142, 362), mission({ shipGoal: 0, shipBehav: 0, shipStart: -1 })],
        g0b: [player, patrolBoat(12), dude(142, 362), mission({ shipGoal: 0, shipBehav: -1, shipStart: -1 })],
        gbb: [player, patrolBoat(12), dude(142, 362), mission({ shipGoal: -1, shipBehav: -1, shipStart: -1 })],
        traf: [player, patrolBoat(12), dude(142, 362),
            kitOver("sÿst", 2100, { dudes: [632, ...none8.slice(1)], dudeProbs: [100, ...zero8.slice(1)], avgShips: 1 })],
        far_m: [player, longMissile, standoffDisc, dude(760, 363), market(1800),
            mission({ shipGoal: -1, shipBehav: -1, shipStart: -2 })],
        far_pb: [player, dude(142, 363), market(1500), mission({ shipGoal: -1, shipBehav: -1, shipStart: -2 })],
        far_mq: [player, longMissile, standoffDisc, dude(760, 363), market(1800),
            mission({ shipGoal: -1, shipBehav: -1, shipStart: -2 })],
        far_pbq: [player, dude(142, 363), market(1500), mission({ shipGoal: -1, shipBehav: -1, shipStart: -2 })],
        fast_m: [player, longMissile, { ...standoffDisc, set: { ...standoffDisc.set, speed: 1000, accel: 1500 } },
            dude(760, 363), mission({ shipGoal: -1, shipBehav: -1, shipStart: -1 })],
        far_h: [player, longMissile, standoffDisc, dude(760, 362), market(1800),
            mission({ shipGoal: -1, shipBehav: -1, shipStart: -2 })],
    }[variant];
    if (!resources) throw new Error(`unknown ammohold variant ${variant}`);
    return { name: `yb-ammohold-${variant}`, resources };
}

export default build("g0");
