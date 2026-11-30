/**
 * How a cloak fades (cloakfade, 2026-11-29; Matthew: "Nit: Cloak and
 * decloak happens too fast"). Frame-by-frame recordings of the player's
 * ship, its escorts and an NPC cloaking and decloaking against open space,
 * with the stock Wraith Cloaking Device (oütf 266, ModVal 0x0002) and a
 * "Faster fading" one (ModVal 0x0001).
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). NO new kit ids:
 * - oütf 636 CF Fast Cloak: oütf 266 with ModVal 0x0003 (faster fading,
 *   visible on radar, no drain). Run-only id.
 * - The six kit escort discs (shïp 721-726, solid 255 discs of one colour
 *   each, art only, no lights) for the run:
 *     721 red:    a cloaking device (CF_FAST=1: 636, else the stock 266);
 *     723 blue:   the stock 266 (the in-run comparison for CF_FAST);
 *     724 yellow: NO cloak (control);
 *     726 cyan:   no outfits: the PLAYER's hull (a disc: one flat colour,
 *                 so its brightness is the fade's alpha).
 *   All Flags2 0 (no AI cloak bits).
 * - CF_NPC=1: sÿst 1540 Kit Cloak Range's traffic is the green AI 1 0x0800
 *   trader alone (düde 398, the stock Wraith device: cloaked while flying,
 *   uncloaked at the stellar), avgShips 6, so NPC fades happen on screen
 *   beside the port. CF_NPC=2 is the control: the same system with the
 *   plain green AI 1 trader (düde 404, shïp 446: the same disc, no cloak,
 *   no Flags2) instead, to tell a decloak from a take-off.
 */
import testkit from "./testkit.mjs";

const FAST = process.env.CF_FAST === "1";
const NPC = process.env.CF_NPC === "1" || process.env.CF_NPC === "2";
const NPC_DUDE = process.env.CF_NPC === "2" ? 404 : 398;
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const kit = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const moved = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const cloakWith = (outfit) => ({ outfits: [outfit, -1, -1, -1], outfitCounts: [1, 0, 0, 0] });
const noCloak = { outfits: [-1, -1, -1, -1], outfitCounts: [0, 0, 0, 0] };

export default {
    name: `xz-cloakfade${FAST ? "-fast" : ""}${NPC ? `-npc${process.env.CF_NPC}` : ""}`,
    resources: [
        {
            type: "oütf", id: 636, name: "CF Fast Cloak", clone: "oütf:266",
            set: { modVal: 0x0003, cost: 1000, techLevel: 9000, shortName: "CF Fast Cloak", lcName: "cf fast cloak", lcPlural: "cf fast cloaks" },
        },
        moved("shïp", 721, { ...cloakWith(FAST ? 636 : 266), flags2: 0 }),
        moved("shïp", 723, { ...cloakWith(266), flags2: 0 }),
        moved("shïp", 724, { ...noCloak, flags2: 0 }),
        moved("shïp", 726, { ...noCloak, flags2: 0 }),
        ...(NPC
            ? [moved("sÿst", 1540, { dudes: [NPC_DUDE, ...none8.slice(1)], dudeProbs: [100, ...zero8.slice(1)], avgShips: 6 })]
            : []),
    ],
};
