/**
 * Bay fighters out of ammo (bayammo, 2026-11-29; Matthew: "Have we
 * implemented 'runs away if out of ammo' for bay escorts? They should run
 * back to the parent ship and dock to refill. An easy one to see is the fed
 * carrier's anaconda."). The stock Fed Anaconda (shïp 145, Flags2 0x0089)
 * carries 2 Light Blasters AND 2 IR Missile launchers with 6 missiles, so
 * the question is also which reading of shïp Flags2 0x0080 ("run away/dock
 * if out of ammo for all ammo-using weapons") the original uses.
 *
 * Run-only plug-in (experiment pilots only; its FILE names sort after
 * "testkit", so its overrides of kit hulls take). `build(variant)` returns
 * the spec of one rig; tools/gen.mjs in the evidence folder writes each as
 * `xb_<variant>.json`.
 *
 *  ana1          kit shïp 790 (Kit Fed Carrier Anchored: the stock Fed
 *                Carrier with Speed / Accel 0, placed beside the player by
 *                kit mïsn 1002, bit 9043) keeps its turrets (132 x2, 133
 *                x2) but carries ONLY the stock Anaconda Bay (wëap 150)
 *                with ONE stock Fed Anaconda: no Viper bay, no Radar
 *                Missiles, so one fighter can be followed through its
 *                cycles.
 *  ana1_noflag   ana1 + the stock Fed Anaconda (shïp 145) with Flags2
 *                0x0009 (0x0080 cleared): does the flag drive the return?
 *  ana1_rockets  ana1 + the Fed Anaconda with a SECOND ammo weapon, one
 *                stock Raven Rocket launcher (wëap 138) with 30 rockets,
 *                beside its blasters and 6 IR Missiles: does it go home
 *                when the missiles are spent, or only when every ammo
 *                weapon is?
 *  combo         ana1_rockets and ana1_noflag in ONE run: the anchored
 *                carrier with one Viper Bay (1) and one Anaconda Bay (1);
 *                the Anaconda as in ana1_rockets, and the stock Fed Viper
 *                (shïp 144) made the no-flag test: its 3 Light Blasters
 *                plus 2 IR Missile launchers with 6 missiles, Flags2 0x0009
 *                (0x0080 cleared). The two are told apart by their art.
 *  mobile1       the STOCK Fed Carrier (shïp 143, mobile: the traffic of
 *                kit sÿst 2011 Kit Fed Carrier Range, always-hostile gövt
 *                362) with ana1's loadout (turrets, ONE Anaconda): does an
 *                NPC carrier that fights relaunch a docked fighter?
 *  tough         kit shïp 891 Kit Tough Red at 30,000 / 30,000, so the
 *                player's own Anacondas cannot kill it in the watch.
 *  w1gun         a NON-bay ship (the brief's question 3, and the W1 guess
 *                "the red W1 hull with a gun added"): kit shïp 435 Kit
 *                Hull red (hostile AI 3, Flags2 0x0080, 5 Kit Ammo
 *                Missiles) with the Kit Raider Gun turret (wëap 367) added,
 *                and kit sÿst 1535 Kit Hull Flags Range's traffic cut to
 *                red alone (avgShips 2).
 *
 * Backlog follow-up (2026-11-30, NOVAREF_OWNER=backlog): where a fighter
 * docks and how soon the bay can launch it again.
 *  paur / plev / pshu  tough + the player's Kit Lancer Heavy (763) drawn in
 *                the Aurora Carrier's (shän 153, 184 px), Leviathan's (131,
 *                144 px) or Shuttle's (128, 24 px) art, so the dock reach
 *                can be read against the carrier's frame width; pshu also
 *                raises the stock Anaconda Bay's Reload to 150 (5 s).
 *  nslow         ana1 with the carrier at Speed / Accel 2 (barely mobile):
 *                does a carrier that is not anchored relaunch?
 *
 * No new ids: run-only overrides of kit shïp 435 / 790 / 891, kit shän
 * 763, kit sÿst 1535 and stock shïp 145 / wëap 150.
 */
import testkit from "./testkit.mjs";

const kitShip = (id) => {
    const r = testkit.resources.find((x) => x.type === "shïp" && x.id === id);
    if (!r) throw new Error(`kit shïp ${id} not found`);
    return r;
};
const hull = (id, set) => {
    const r = kitShip(id);
    return { type: "shïp", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const kitSystem = (id, set) => {
    const r = testkit.resources.find((x) => x.type === "sÿst" && x.id === id);
    if (!r) throw new Error(`kit sÿst ${id} not found`);
    return { type: "sÿst", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};

/** The anchored carrier with one Anaconda and its turrets only. */
const carrierAna1 = hull(790, {
    weapons: [132, 150, -1, -1], weaponCounts: [2, 1, 0, 0], weaponAmmo: [-1, 1, 0, 0],
});
/** The player's Kit Lancer Heavy (763) drawn in a stock hull's art. */
const playerArt = (shan) => ({ type: "shän", id: 763, name: "Kit Lancer Heavy", clone: `shän:${shan}` });
const anaconda = (set) => ({ type: "shïp", id: 145, name: "Fed Anaconda", clone: "shïp:145", override: true, set });

export function build(variant) {
    const resources = {
        ana1: [carrierAna1],
        ana1_noflag: [carrierAna1, anaconda({ flags2: 0x0009 })],
        ana1_rockets: [carrierAna1, anaconda({
            weapons: [128, 134, 138, -1], weaponCounts: [2, 2, 1, 0], weaponAmmo: [-1, 6, 30, 0],
        })],
        combo: [
            hull(790, {
                weapons: [132, 149, 150, -1], weaponCounts: [2, 1, 1, 0], weaponAmmo: [-1, 1, 1, 0],
            }),
            anaconda({ weapons: [128, 134, 138, -1], weaponCounts: [2, 2, 1, 0], weaponAmmo: [-1, 6, 30, 0] }),
            { type: "shïp", id: 144, name: "Fed Viper", clone: "shïp:144", override: true, set: {
                weapons: [128, 134, -1, -1], weaponCounts: [3, 2, 0, 0], weaponAmmo: [-1, 6, 0, 0], flags2: 0x0009,
            } },
        ],
        mobile1: [{ type: "shïp", id: 143, name: "Fed Carrier", clone: "shïp:143", override: true, set: {
            weapons: [132, 150, -1, -1], weaponCounts: [2, 1, 0, 0], weaponAmmo: [-1, 1, 0, 0],
        } }],
        tough: [hull(891, { armor: 30000, shield: 30000 })],
        paur: [hull(891, { armor: 30000, shield: 30000 }), playerArt(153)],
        plev: [hull(891, { armor: 30000, shield: 30000 }), playerArt(131)],
        pshu: [hull(891, { armor: 30000, shield: 30000 }), playerArt(128),
            { type: "wëap", id: 150, name: "Anaconda Bay", clone: "wëap:150", override: true, set: { reload: 150 } }],
        nslow: [hull(790, {
            weapons: [132, 150, -1, -1], weaponCounts: [2, 1, 0, 0], weaponAmmo: [-1, 1, 0, 0], speed: 2, accel: 2,
        })],
        w1gun: [
            hull(435, { weapons: [289, 367, -1, -1], weaponCounts: [1, 1, 0, 0], weaponAmmo: [5, 0, 0, 0] }),
            kitSystem(1535, { dudes: [393, -1, -1, -1, -1, -1, -1, -1], dudeProbs: [100, 0, 0, 0, 0, 0, 0, 0], avgShips: 2 }),
        ],
    }[variant];
    if (!resources) throw new Error(`unknown bayammo variant ${variant}`);
    return { name: `xb-bayammo-${variant}`, resources };
}

export default build("ana1");
