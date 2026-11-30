/**
 * NPC-caused reinforcement calls, backlog follow-up (2026-11-30, NOVAREF_OWNER=backlog; Forgejo #382's guesses):
 *
 *  R1 (RN_CELL=idle) In an NPC fight, are the ENEMIES summed by GOVT (every ship of the attacker's govt in the
 *     system) or only the ships that are attacking? Wave 35-37's Kit Reinf Pair rig (sÿst 1369, owner gövt 297
 *     Kit Reinf Hunter, MaxOdds 100, ReinfFleet 317; the player watches from the port at the centre) with:
 *     - the Kit RH Hunter Full (düde 488, S10, 100% shield through any fight), as before;
 *     - the attacker, an armed AI 3 prey of gövt 296 at Strength 2 (shïp 574 / düde 497 overridden: one or two of
 *       them are 0.2 / 0.4 of one hunter, under the measured "more than half" edge, so they never call alone);
 *     - an IDLE ship of the attacker's govt 296, Strength 30: an unarmed, slow (Speed 20) AI 1 trader (shïp 573 /
 *       düde 496 overridden, magenta pointer). It never attacks; counted by govt, the 296 side is 32 against 10.
 *     avgShips 3 (hunter 40 : prey 30 : idle 30); the composition of each visit is read from Tab censuses.
 *
 *     RN_CELL=idle2: the same at avgShips 4 (hunter 35 : prey 30 : idle 35).
 *
 *  R2 (RN_CELL=trader) The trader (AI 1 / AI 2) call range in an NPC fight: NovaJS applies the player-caused
 *     475 / 700 px range from the ATTACKER (a GUESS). sÿst 1364 (owner 297, ReinfFleet 317, the player at the port
 *     at the centre) with:
 *     - the victim, an AI 1 trader of the fleet's govt 297: shïp 572 / düde 495 overridden (unarmed, Speed / Accel
 *       100, 3,000 shield with no recharge so each 30-damage hit shows as 1 %, 30,000 armor, Strength 10, magenta);
 *     - the attacker, an armed AI 3 prey of 296 at Strength 30 (shïp 571 / düde 494 overridden, 100% shield);
 *     - a second landable port 4,000 px east (run-only spöb 1294), so traders also head away from the player.
 *     avgShips 3 (trader 60 : prey 40). A fight near the player (on screen) and one far from him (radar / off it)
 *     tell "from the attacker" (both call) from "from the player" (only the near one).
 *
 * Run-only (experiment pilots only); its FILE name sorts after "testkit", so its overrides take.
 */
import testkit from "./testkit.mjs";

const CELL = process.env.RN_CELL ?? "idle";
const zero4 = [0, 0, 0, 0];
const none4 = [-1, -1, -1, -1];
const kit = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set, name) => {
    const r = kit(type, id);
    return { type, id, name: name ?? r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const named = (n) => ({ shortName: n, longName: n, commName: n });
const MAGENTA = 1959;
const recolour = (shipId, rled) => over("shän", shipId, { "@0:i16": rled, "@2:i16": rled + 1 });
const full = { armor: 30000, shield: 30000, shieldRecharge: 30000 };

// idle2 (a second run, after idle's one three-kind visit): avgShips 4 and more hunters / idlers, so more visits
// hold all three kinds (two S2 preys against one hunter are still 0.4).
const idle = (n = 3, probs = [40, 30, 30]) => [
    over("sÿst", 1369, { avgShips: n, dudes: [488, 497, 496, -1, -1, -1, -1, -1], dudeProbs: [...probs, 0, 0, 0, 0, 0] },
        "Kit Reinf Idle"),
    over("shïp", 574, { strength: 2, ...named("Kit RH Prey S2") }, "Kit RH Prey S2"),
    over("shïp", 573, { ai: 1, speed: 20, accel: 50, strength: 30, ...full, weapons: none4, weaponCounts: zero4,
        weaponAmmo: zero4, ...named("Kit RH Idle S30") }, "Kit RH Idle S30"),
    recolour(573, MAGENTA),
    over("düde", 496, { ai: 1, govt: 296 }, "Kit RH Idle S30"),
];

// far (RN_CELL=far, added after the trader run, whose victims could not be told apart on the radar): the player
// starts at, and re-lands on, the second port moved 6,000 px east of the centre, far beyond the radar's ~2,600 px
// from where the traffic gathers; a call with no ship on his radar is a fight far from him.
const trader = (farX = 4000) => {
    const port = kit("spöb", 1911);
    return [
        over("sÿst", 1364, { avgShips: 3, spobs: [1911, 1294, ...Array(14).fill(-1)],
            dudes: [495, 494, -1, -1, -1, -1, -1, -1], dudeProbs: [60, 40, 0, 0, 0, 0, 0, 0] }, "Kit Reinf Trader"),
        { type: "spöb", id: 1294, name: "RN Far Port", clone: port.clone, set: { ...port.set, x: farX, y: 0 } },
        over("shïp", 572, { ai: 1, speed: 100, accel: 100, strength: 10, armor: 30000, shield: 3000, shieldRecharge: 0,
            weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, ...named("Kit RH Trader S10") }, "Kit RH Trader S10"),
        recolour(572, MAGENTA),
        over("düde", 495, { ai: 1, govt: 297 }, "Kit RH Trader S10"),
        over("shïp", 571, { strength: 30, ...full, ...named("Kit RH Prey S30") }, "Kit RH Prey S30"),
        over("düde", 494, { ai: 3, govt: 296 }, "Kit RH Prey S30"),
    ];
};

export default {
    name: `xr-reinfnpc-${CELL}`,
    resources: CELL === "trader" ? trader() : CELL === "far" ? trader(6000) : CELL === "idle2" ? idle(4, [35, 30, 35]) : idle(),
};
