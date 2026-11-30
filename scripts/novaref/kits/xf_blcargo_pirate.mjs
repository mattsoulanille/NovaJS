/**
 * Backlog FC2 (cargofirst leftover, 2026-11-30): a 0x1000 pirate boards the
 * DISABLED player while his hired cargo escorts carry the fleet's goods. Does
 * it take from the whole pool (the cargo array the pilot holds) or only from
 * the player's own hold (the pool's overflow past the escorts' room)?
 *
 * Run-only plug-in (sorts after "testkit"). The escort discs 721 red (Cargo
 * 50) and 723 blue (Cargo 30) made InherentAI 1 cargo carriers, as in
 * xf_cargofirst, and UNTARGETABLE (Flags2 0x0004) so the xenophobic Kit
 * Pirate (wave 38 A9: düde 510, gövt 289, mïsn 1019 on Kit Pirate Board
 * Port) goes for the player, not them. They are unarmed (the kit's discs).
 */
import testkit from "./testkit.mjs";

const hull = (id, set) => {
    const r = testkit.resources.find((x) => x.type === "shïp" && x.id === id);
    if (!r) throw new Error(`kit shïp ${id} not found`);
    return { type: "shïp", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};

export default {
    name: "xf-blcargo-pirate",
    resources: [
        hull(721, { ai: 1, cargo: 50, flags2: 0x0004 }),
        hull(723, { ai: 1, cargo: 30, flags2: 0x0004 }),
    ],
};
