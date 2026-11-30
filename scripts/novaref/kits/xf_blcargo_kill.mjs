/**
 * Backlog FC1 (cargofirst leftover, 2026-11-30): what does a DESTROYED
 * cargo escort take out of the fleet's pool? cargofirst measured a RELEASE
 * (floor(held x its hold / the fleet's hold) of each good); a death was not.
 *
 * Run-only plug-in (sorts after "testkit"). As xf_cargofirst: the escort
 * discs 721 red (Cargo 50) and 723 blue (Cargo 30) made InherentAI 1 cargo
 * carriers; red is also made FRAGILE (Shield 0, Armor 60, no recharge) so
 * the player's own Kit Blast Bomb (wëap 370, 50 / 50, 300 px blast, which
 * hits the player's own escorts: reference "B-series", B1) disables and
 * then destroys it; blue keeps the kit's 30,000 / 30,000.
 */
import testkit from "./testkit.mjs";

const hull = (id, set) => {
    const r = testkit.resources.find((x) => x.type === "shïp" && x.id === id);
    if (!r) throw new Error(`kit shïp ${id} not found`);
    return { type: "shïp", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};

export default {
    name: "xf-blcargo-kill",
    resources: [
        hull(721, { ai: 1, cargo: 50, shield: 0, armor: 60, shieldRecharge: 0, armorRecharge: 0 }),
        hull(723, { ai: 1, cargo: 30 }),
    ],
};
