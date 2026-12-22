/**
 * A point-defense turret against a SHIP out of its reach (pdrange,
 * 2026-12-21, NOVAREF_OWNER=pdrange).
 *
 * Question (the hub, Matthew's playtest "Abomination is sitting out of
 * chaingun range just wasting his ammo"): the stock Abomination
 * (shïp 239) carries two Storm Chainguns (wëap 161, Guidance 9 point
 * defense, a 180 px reach). Reference "Point defense at ships (pdships)"
 * found an always-hostile AI 3's PD turret shoots the player's PD-vulnerable
 * hull (shïp Flags2 0x0008), but only at 233 and 322 px with a 900 px
 * turret. Does a PD turret also fire at that ship when the ship is beyond
 * the turret's own reach, and if not, from how far relative to its reach
 * does it open fire?
 *
 * Run-only plug-in (experiment pilots only; installed under its variant
 * file name `yc_<variant>.json`, which sorts after "testkit"). No new ids:
 * run-only overrides of kit düde 632, kit mïsn 979 (bit 9020, offered at
 * Kit Port), kit shïp 760 (AI Subject Disc), kit shïp 763 (the player's
 * Kit Lancer Heavy, Flags2 0x00C8: PD prey), kit spöb 2101 (Kit Market)
 * and kit wëap 367 (Kit Raider Gun).
 *
 * Every variant: the player's Kit Lancer Heavy with its shield cut to
 * 1,000 (armor 30,000, no recharge), so each 20-damage bolt is a step of
 * the status bar's shield line; it sits on Kit Port (0, 0) and never
 * moves. düde 632 = the yellow AI Subject Disc (760), AI 3 of the
 * always-hostile gövt 362, IMMOBILE (Speed / Accel 0), its one weapon kit
 * wëap 367 made a point-defense turret (Guidance 9, Speed 1500 = 15 px a
 * frame, inaccuracy 0) whose Duration sets its reach (15 px x frames);
 * mïsn 979 ShipStart -2 puts it on Kit Market, moved to (x, 0).
 *
 *   out400  Market at 400 px, Duration 10: a 150 px reach (0.38 of the
 *           distance).
 *   in400   Market at 400 px, Duration 40: a 600 px reach (positive
 *           control at the same distance).
 *   edge400 Market at 400 px, Duration 24: a 360 px reach (just out).
 *   out250  Market at 250 px, Duration 10: a 150 px reach.
 *   far800  Market at 800 px, Duration 40: a 600 px reach (1.33 x, +200).
 *   mid200  Market at 200 px, Duration 10: a 150 px reach (1.33 x, +50).
 */
import testkit from "./testkit.mjs";

const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const kitOver = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const none16 = Array(16).fill(-1), zero16 = Array(16).fill(0);

const player = kitOver("shïp", 763, { shield: 1000, shieldRecharge: 0, armor: 30000, armorRecharge: 0 });
if (player.set.flags2 !== 0x00C8) throw new Error("kit shïp 763 Flags2 changed; recheck pdrange");
const disc = kitOver("shïp", 760, {
    speed: 0, accel: 0, turn: 30, shieldRecharge: 0, armorRecharge: 0,
    weapons: [367, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [0, 0, 0, 0],
});
const dude = kitOver("düde", 632, { ai: 3, govt: 362, ships: [760, ...none16.slice(1)], probs: [100, ...zero16.slice(1)] });
const mission = kitOver("mïsn", 979, { shipGoal: -1, shipBehav: -1, shipStart: -2 });
const pd = (duration) => kitOver("wëap", 367, { guidance: 9, speed: 1500, duration, inaccuracy: 0 });
const market = (x) => kitOver("spöb", 2101, { x, y: 0 });

export function build(variant) {
    const v = {
        out400: [market(400), pd(10)],
        in400: [market(400), pd(40)],
        edge400: [market(400), pd(24)],
        out250: [market(250), pd(10)],
        far800: [market(800), pd(40)],
        mid200: [market(200), pd(10)],
    }[variant];
    if (!v) throw new Error(`unknown pdrange variant ${variant}`);
    return { name: `yc-pdrange-${variant}`, resources: [player, disc, dude, mission, ...v] };
}

export default build("out400");
