/**
 * NPC plunder of disabled ships by the Association (npcplunder, 2026-12-21,
 * NOVAREF_OWNER=npcplunder).
 *
 * Question (Matthew's playtest, 2026-12-21): "assoc ships are not plundering
 * disabled ships. I think they usually opportunistically do that in the
 * original." The stock Association of Free Traders (gövt 176) is gövt Flags
 * 0x1000 ("Warships will plunder non-mission, trader-type enemies (including
 * the player) before destroying them") but NOT xenophobic: its enemies are
 * classes 9 (the pirate govts 137 / 169 / 170) and 21 (Marauders 178). Do
 * its warships board a disabled ship that is NOT their enemy? An enemy one?
 * A warship-type one? A disabled player?
 *
 * Run-only plug-in (experiment pilots only; installed under its variant file
 * name `xp_<variant>.json`, which sorts after "testkit"). No new ids: run-only
 * overrides of kit sÿst 2100 Kit Range (traffic), spöb 2101 Kit Market (moved
 * next to the player), düde 630 (AI Subject 1: the VICTIM), düde 632 (AI
 * Subject 3: the BOARDER), mïsn 977 (Kit AI 1 subject, bit 9018, offered on
 * landing at Kit Port), shïp 723 Kit Disc Blue, shïp 724 Kit Disc Yellow.
 *
 * Every variant with a victim: mïsn 977 puts ONE yellow disc (shïp 724:
 * immobile, unarmed, Shield 0, Armor 1500, crew 10) on Kit Market, moved to
 * (240, -150), DISABLED from the start (ShipGoal 5) and made ORDINARY by the
 * mission's auto-abort (mïsn Flags 0x0001; wave 61: an aborted mission's
 * ship plunders like any other). The boarder is Kit Range's only traffic
 * (avgShips 2, the victim counting as one): düde 632, AI 3, the blue disc (shïp 723: Speed 250, Accel
 * 400, Turn 60, Shield / Armor 3000, ONE Kit Raider Gun, cargo 50 t,
 * Strength 100), or a stock düde.
 *
 *  n1   victim AI 1 of the neutral kit gövt 363; boarder gövt 176 Association.
 *  p1   victim AI 1 of the stock Pirate gövt 137 (an Association ENEMY).
 *  n3   victim AI 3 of gövt 363 (a warship-type hulk).
 *  f1   victim AI 1 of the stock Federation gövt 128 (neutral to 176).
 *  st   victim as n1; the traffic is the STOCK düde 228 "Association"
 *       (stock hulls: Manticores, Pirate Carriers / Argosies / Enterprises /
 *       Thunderheads / Valkyries, gövt 176).
 *  ctl  victim as n1; the boarder in the kit gövt 360 (no flags, not the
 *       victim's own govt): the control.
 *  u1   n1 with the boarder UNARMED (no weapon at all).
 *  pir  victim as n1; the boarder in the stock Pirate gövt 137 (xenophobic,
 *       0x1000).
 *  pl   no victim: the player (pilot side) disables HIMSELF with the Kit
 *       Big Blast; the boarder is the gövt 176 disc. Does a NON-hostile
 *       0x1000 warship rob a disabled player?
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
const none16 = Array(16).fill(-1), zero16 = Array(16).fill(0);

const victimShip = kitOver("shïp", 724, {
    speed: 0, accel: 0, turn: 30, shield: 0, armor: 1500, shieldRecharge: 0, armorRecharge: 0,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, outfits: none4, outfitCounts: zero4,
    strength: 1, crew: 10, cargo: 50, flags: 0, flags2: 0,
});
const boarderShip = kitOver("shïp", 723, {
    speed: 250, accel: 400, turn: 60, shield: 3000, armor: 3000, shieldRecharge: 0, armorRecharge: 0,
    weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4, outfits: none4, outfitCounts: zero4,
    strength: 100, crew: 20, cargo: 50, flags: 0, flags2: 0,
});
const dude = (id, ai, govt, shipId) => kitOver("düde", id, {
    ai, govt, flags: 0, ships: [shipId, ...none16.slice(1)], probs: [100, ...zero16.slice(1)],
});
const market = kitOver("spöb", 2101, { x: 240, y: -150 });
const victimMission = kitOver("mïsn", 977, {
    shipCount: 1, shipDude: 630, shipGoal: 5, shipBehav: -1, shipStart: -2, flags: 0x0001,
});
// AvgShips 2: the victim, ordinary after its auto-abort, counts toward the
// population (n1 second take, linked, AvgShips 1: still nobody in 4 min).
// Kit Range is LINKED to sÿst 2101 Kit Trader Home for the run: an unlinked
// system got no traffic at all after the take-off (n1's first take: 4 min,
// nobody; wave 40 / 41: arrivals need a link).
const traffic = (dudeId, avgShips = 2) => [
    kitOver("sÿst", 2100, {
        dudes: [dudeId, ...none8.slice(1)], dudeProbs: [100, ...zero8.slice(1)], avgShips,
        links: [2101, ...none16.slice(1)],
    }),
    kitOver("sÿst", 2101, { links: [2100, ...none16.slice(1)] }),
];

const unarmed = { ...boarderShip, set: { ...boarderShip.set, weapons: none4, weaponCounts: zero4 } };

export function build(variant) {
    const withVictim = (victimAi, victimGovt, boarder, hull = boarderShip) => [
        victimShip, hull, market, victimMission,
        dude(630, victimAi, victimGovt, 724),
        ...(boarder === "stock" ? traffic(228) : [dude(632, 3, boarder, 723), ...traffic(632)]),
    ];
    const resources = {
        n1: withVictim(1, 363, 176),
        p1: withVictim(1, 137, 176),
        n3: withVictim(3, 363, 176),
        f1: withVictim(1, 128, 176),
        st: withVictim(1, 363, "stock"),
        ctl: withVictim(1, 363, 360),
        u1: withVictim(1, 363, 176, unarmed),
        pir: withVictim(1, 363, 137),
        pl: [boarderShip, dude(632, 3, 176, 723), ...traffic(632)],
    }[variant];
    if (!resources) throw new Error(`unknown npcplunder variant ${variant}`);
    return { name: `xp-npcplunder-${variant}`, resources };
}

export default build("n1");
