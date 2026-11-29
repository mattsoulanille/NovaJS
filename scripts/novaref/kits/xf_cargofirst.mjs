/**
 * Fleet cargo fill / drain order (cargofirst, 2026-11-29; Matthew: "I think
 * we want to fill escorts first to allow space for missions, which can only
 * store in your ship's cargo."): with a player hull and two cargo-carrying
 * hired escorts, which hold does a commodity purchase fill first, which does
 * a sale empty first, and what happens to goods when an escort is released?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit hulls take). In Kit Range (sÿst 2100,
 * no traffic; Kit Port 2100 has the commodity exchange). Two of the kit's
 * escort discs (shïp 721-726, AI 3, Cargo 10) are made cargo carriers
 * (InherentAI 1, the Bible's "only ships with inherent AI of 1 or 2 can be
 * used to carry cargo when they are the player's escorts"), with DIFFERENT
 * holds so a release shows whose goods went:
 * - 721 red:  AI 1, Cargo 50.
 * - 723 blue: AI 1, Cargo 30.
 * The player flies the kit's Kit Lancer (shïp 703, Cargo 200).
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

export default {
    name: "xf-cargofirst",
    resources: [
        hull(721, { ai: 1, cargo: 50 }),
        hull(723, { ai: 1, cargo: 30 }),
    ],
};
