/**
 * Point defense at SHIPS (pdships, 2026-11-30). unarmed's `pd` run saw an
 * immobile always-hostile AI 3 whose only weapon was a point-defense turret
 * (wëap Guidance 9) fire its bolts at the PLAYER'S SHIP. That player flew
 * shïp 703 Kit Lancer, whose Flags2 0x00C8 carries 0x0008 ("Ship can be
 * fired on by point defense systems"). Does the turret need that flag, and
 * does it need the player to be its enemy?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). It is unarmed's
 * scaffold (kits/xu_unarmed.mjs, imported here in its `pd` mode: sÿst 2153
 * Kit Fight Range with no traffic, shïp 724 Kit Disc Yellow on UA Near at
 * 233 px, 721 Kit Disc Red on UA Far at 322 px, both immobile, one landing
 * places both) with the discs re-armed per PD_MODE:
 *
 *   safe     the player's Kit Lancer WITHOUT Flags2 0x0008 (0x00C0);
 *            Near and Far both carry UA PD only, both of the always-hostile
 *            gövt 362 (red). unarmed's `pd` run is the positive control.
 *   neutral  the player's Kit Lancer as the kit has it (0x00C8, PD prey);
 *            Near carries UA PD only as an AI 3 of NO government (-1, an
 *            independent: neutral to a clean player); Far carries UA PD
 *            only of gövt 362 (red), the in-run control.
 *
 * Run-only ids are unarmed's (spöb 1292 / 1293, düde 559 / 560, wëap 341,
 * mïsn 997 / kit mïsn 1049, bits 9357 / kit 9284), plus this file's
 * override of kit shïp 703 in `safe`.
 */
const MODE = process.env.PD_MODE ?? "safe";
process.env.UA_MODE = "pd";
const { default: unarmed } = await import("./xu_unarmed.mjs");
import testkit from "./testkit.mjs";

const pdOnly = { weapons: [341, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [0, 0, 0, 0] };
const lancer = testkit.resources.filter((x) => x.type === "shïp" && x.id === 703).at(-1);
if (!lancer || lancer.set.flags2 !== 0x00C8) throw new Error("kit shïp 703 Kit Lancer changed; recheck pdships");

const MODES = {
    safe: { near: pdOnly, far: pdOnly, nearGovt: 362, player: { flags2: 0x00C0 } },
    neutral: { near: pdOnly, far: pdOnly, nearGovt: -1, player: undefined },
};
const m = MODES[MODE];
if (!m) throw new Error(`PD_MODE ${MODE}?`);

const resources = unarmed.resources.map((r) => {
    if (r.type === "shïp" && r.id === 724) return { ...r, set: { ...r.set, ...m.near } };
    if (r.type === "shïp" && r.id === 721) return { ...r, set: { ...r.set, ...m.far } };
    if (r.type === "düde" && r.id === 559) return { ...r, set: { ...r.set, govt: m.nearGovt } };
    return r;
});
if (m.player) {
    resources.push({ type: "shïp", id: 703, name: lancer.name, clone: lancer.clone, set: { ...lancer.set, ...m.player } });
}

export default { name: `xp-pdships-${MODE}`, resources };
