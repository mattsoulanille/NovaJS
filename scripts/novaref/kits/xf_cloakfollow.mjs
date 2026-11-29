/**
 * A deviceless escort following a cloaked leader (cloakfollow, 2026-11-29).
 * escortcloak (finding 7) saw a deviceless escort of a cloaked player lose
 * its slot and park. Matthew: "I think under 'radar visible cloak' at
 * least, they might still follow with gradual updates, and they sort of go
 * to the last known position on radar and then stop, repeating this
 * periodically." Here the player flies a steady straight line cloaked and
 * the escorts' tracks are read off the recording.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit hulls take). Kit Sub Range (sÿst
 * 2045, no traffic). The kit escort discs (shïp 721-726, Kit Disc Red ..
 * Cyan: AI 3, Speed 600, one exact colour each) are overridden for the run:
 * - 721 red:   the stock Wraith Cloaking Device (oütf 266, ModVal 0x0002):
 *              the control that cloaks with the player and keeps its slot.
 * - 722-726 green, blue, yellow, magenta, cyan: NO cloak, Flags2 0.
 * - shïp 703 Kit Lancer (the player, inertial) overridden to Speed
 *   XF_SPEED (env at build time, default 300) so a short Up pulse sets a
 *   steady coast the escorts can match.
 * Player devices (pilot edits):
 * - oütf 266 (stock Wraith, ModVal 0x0002: visible on radar, no drain).
 * - oütf 635 XF Radar Hidden: oütf 266 with ModVal 0 (hidden from radar,
 *   no drain). Run-only id; 635 is free in the kit.
 */
import testkit from "./testkit.mjs";

const SPEED = Number(process.env.XF_SPEED) || 300;
const kitShip = (id) => {
    const r = testkit.resources.find((x) => x.type === "shïp" && x.id === id);
    if (!r) throw new Error(`kit shïp ${id} not found`);
    return r;
};
const hull = (id, set) => {
    const r = kitShip(id);
    return { type: "shïp", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const cloakWith = (outfit) => ({ outfits: [outfit, -1, -1, -1], outfitCounts: [1, 0, 0, 0] });
const noCloak = { outfits: [-1, -1, -1, -1], outfitCounts: [0, 0, 0, 0] };

export default {
    name: `xf-cloakfollow-s${SPEED}`,
    resources: [
        { type: "oütf", id: 635, name: "XF Radar Hidden", clone: "oütf:266",
            set: { modVal: 0, cost: 1000, techLevel: 9000, shortName: "XF Radar Hidden", lcName: "xf radar hidden", lcPlural: "xf radar hiddens" } },
        hull(721, { ...cloakWith(266), flags2: 0 }),
        ...[722, 723, 724, 725, 726].map((id) => hull(id, { ...noCloak, flags2: 0 })),
        hull(703, { speed: SPEED }),
    ],
};
