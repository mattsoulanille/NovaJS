/**
 * The ion turn on STOCK hulls under a STOCK ion weapon (ionstock,
 * 2026-12-21, NOVAREF_OWNER=ionstock).
 *
 * Question (Matthew, playtesting): "Too many ships become unable to turn
 * when ionized. I think in the original, the leviathan was one of them,
 * but most others could turn slowly." Waves 39-52 measured the ion turn
 * cut only on kit hulls (IonizeMax 100, Deionize 1) under kit ion guns.
 * Here the player flies a stock hull with its own IonizeMax / Deionize /
 * Turn, ionized by the stock Ion Cannon (wëap 142: a Duration-1 beam
 * turret, Reload 0, Ionization 2 a frame, BeamLength 240, Impact 20,
 * disable-only), which stock Manticores carry eight of.
 *
 * Run-only plug-in (experiment pilots only; it sorts after "testkit"). No
 * new ids, run-only overrides only:
 *  - kit shïp 774 (wave 50's Kit Ion Shot Target: immobile, AI 3, Turn 60,
 *    of the always-hostile gövt 362, put ON Kit Knock Grid Port by mïsn
 *    963 / bit 9329) armed with N stock Ion Cannons instead of the kit's
 *    Kit Ion Shot 30;
 *  - the stock player hulls with ONLY their shield / armor raised (30,000
 *    each, shield recharge 30,000) so the disable-only beam can never
 *    disable them; Turn, IonizeMax, Deionize, mass, speed and accel stay
 *    stock.
 *
 * Variants: `<n>` = the number of Ion Cannons on the target (8 as a
 * Manticore, 1 for a slower feed).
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
const tough = { shield: 30000, shieldRecharge: 30000, armor: 30000 };
const stockHull = (id, name) => ({ type: "shïp", id, name, clone: `shïp:${id}`, override: true, set: tough });

/** Stock player hulls flown (shïp id: name, Turn / IonizeMax / Deionize). */
export const HULLS = {
    189: "Heavy Shuttle", // Turn 30, IonizeMax 7, Deionize 3
    129: "Heavy Shuttle", // Turn 39, IonizeMax 7, Deionize 2 (the shipyard's)
    131: "Leviathan", // Turn 10, IonizeMax 250, Deionize 25
    193: "Pegasus", // Turn 20, IonizeMax 175, Deionize 20
    146: "Manticore", // Turn 30, IonizeMax 225, Deionize 30
    206: "Argosy", // Turn 30, IonizeMax 200, Deionize 15
    128: "Shuttle", // Turn 40, IonizeMax 5, Deionize 1
    138: "Argosy", // Turn 35, IonizeMax 200, Deionize 15
};

export function build(cannons = 8) {
    const target = kitOver("shïp", 774, {
        weapons: [142, -1, -1, -1], weaponCounts: [cannons, 0, 0, 0], weaponAmmo: [-1, 0, 0, 0],
        // The Ion Cannon burns fuel (AmmoType -1005: 0.5 a shot): a deep tank so the feed never stops.
        fuel: 30000,
    });
    return {
        name: `ys-ionstock-${cannons}`,
        resources: [target, ...Object.entries(HULLS).map(([id, name]) => stockHull(Number(id), name))],
    };
}

export default build(8);
