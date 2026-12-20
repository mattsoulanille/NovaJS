/**
 * Wave 56 (2026-12-20), item C (Forgejo #449): does an AI ship cloak on its
 * shïp Flags2 cloak bits with no cloaking device, or with one listed at count
 * 0? Run-only, over the test kit's sÿst / spöb 1540 Kit Cloak Range and its
 * five 24 px discs (green, blue, orange, yellow, red: shïp 440-444).
 *
 * W56_C:
 *   idle   five hulls alike (AI 3, Flags2 0x0800 "cloak when just flying
 *          around", the Raider Gun, one neutral govt) but for the Wraith
 *          Cloaking Device (oütf 266): GREEN count 1, BLUE count 0, ORANGE
 *          none listed, YELLOW the Polaris organ 268 at count 1, RED the
 *          device without the cloak bit
 *   idle1  the same five as AI 1 traders
 *   run    the bytes of the stock hulls, drawn as discs, as AI 1 traders,
 *          each of its own neutral govt: BLUE shïp 321 as it is (268 at count
 *          0), GREEN 321 with 268 at count 1, ORANGE 185 as it is (no
 *          device), YELLOW 185 with 266 at count 1, RED 321 without cloak
 *          bits. A trader that is fired on runs: 0x0200, "cloak when running
 *          away" (both hulls carry it)
 *   run321, run185  one stock hull at a time, UNARMED (in `run` the armed
 *          traders brawled with the player, and no 185 was ever hit in view):
 *          run321 GREEN and BLUE only, run185 YELLOW and ORANGE only
 */
import { dude, kit, over, pad, traffic, none4, zero4 } from "./w55_lib.mjs";

const MODE = process.env.W56_C ?? "idle";
const COL = ["green", "blue", "orange", "yellow", "red"];
const neutral = kit("gövt", 363);
const govts = COL.map((c, i) => ({ type: "gövt", id: 275 + i, name: `W56 ${c}`, clone: neutral.clone,
    set: { ...neutral.set, commName: `W56 ${c}`, mediumName: `W56 ${c}` } }));
const dev = (id, n) => ({ outfits: id ? pad([id], 4) : none4, outfitCounts: id ? pad([n], 4, 0) : zero4 });
const gun = { weapons: pad([367], 4), weaponCounts: pad([1], 4, 0), weaponAmmo: zero4 };
const system = (dudes, avg) => over("sÿst", 1540, { ...traffic(dudes, avg) });
const names = (n) => ({ shortName: n, commName: n, longName: n });

function idle(ai) {
    const spec = [[266, 1, 0x0800], [266, 0, 0x0800], [0, 0, 0x0800], [268, 1, 0x0800], [266, 1, 0]];
    return [...spec.map(([o, n, flags2], i) => over("shïp", 440 + i, { ...dev(o, n), flags2, flags: 0, ai, ...gun })),
        ...COL.map((c, i) => dude(398 + i, `W56 ${c}`, 440 + i, 363, ai)), system([398, 399, 400, 401, 402], 10)];
}
function run() {
    const hull = (id, name, clone, set) => ({ type: "shïp", id, name, clone: `shïp:${clone}`, set: { ...names(name), subtitle: "", appearOn: "", ai: 1, ...set } });
    const organ = { outfits: [235, 245, 268, -1], outfitCounts: [1, 1, 1, 0] };
    return [...govts,
        hull(440, "C321 count 1", 321, organ), hull(441, "C321 as is", 321, {}), hull(442, "C185 as is", 185, {}),
        hull(443, "C185 device", 185, dev(266, 1)), hull(444, "C321 no bits", 321, { ...organ, flags2: 0x0083 }),
        ...COL.map((c, i) => dude(398 + i, `W56 ${c}`, 440 + i, 275 + i, 1)), system([398, 399, 400, 401, 402], 10)];
}
/** run's hulls without weapons, and only the two düdes given. */
const runOnly = (dudes) => run().filter((r) => r.type !== "sÿst").map((r) => (r.type === "shïp"
    ? { ...r, set: { ...r.set, weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 } } : r)).concat(system(dudes, 5));
const resources = { idle: () => idle(3), idle1: () => idle(1), run, run321: () => runOnly([398, 399]), run185: () => runOnly([400, 401]) }[MODE]?.();
if (!resources) throw new Error(`unknown W56_C ${MODE}`);
export default { name: `w56-cloak-${MODE}`, resources };
