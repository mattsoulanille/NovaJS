/**
 * Does an NPC that is hostile to the player AND fighting a third ship switch
 * to the player when he comes nearer (npctarget, 2026-12-21,
 * NOVAREF_OWNER=npctarget).
 *
 * Matthew's playtest (NovaJS): "A fed destroyer that was hostile to me due
 * to a bountyhunter mission was then attacked by an auroran cruiser. It
 * became hostile to the cruiser, but if I went closer to it than the
 * cruiser, it would focus on me instead, even though I wasn't attacking it
 * yet. I think this differs from the original game."
 *
 * Run-only plug-in (experiment pilots only; installed under its variant file
 * name `yc_<variant>.json`, which sorts after "testkit"). No new ids:
 * run-only overrides of the wave-12 IFF rig in kit sÿst 2047 Kit FF Range
 * (port spöb 2047 at (0, 0), marks 2048 / 2049), the anchored Kit Prey /
 * Kit Hunter hulls (shïp 867 cyan / 866 yellow, düde 353 / 352; gövt 357
 * Kit Prey and 356 Kit Hunter are each other's enemies and both neutral to
 * the player), kit mïsn 1060 (the spaceport offer, bit 9110) and 1061 (made
 * a Mission BBS job, bit 9111), kit wëap 367 Kit Raider Gun, kit shïp 818
 * Kit Ring Crawler (the player: the inertialess white-spoke 24 px ring).
 *
 * Every variant:
 *  - S, the SUBJECT: the cyan Kit Prey Anchored (immobile, Turn 60) on mark
 *    2048 moved to (1800, 0), Shield / Armor 30000, no recharge.
 *  - T, its ATTACKER: the yellow Kit Hunter Anchored on mark 2049 moved to
 *    (1800, 400), 400 px from S; Shield 1500 (so S's hits show on the
 *    target pane), Armor 30000, no recharge; placed by the BBS job, made an
 *    ordinary ship by the mission's auto-abort (mïsn Flags 0x0001).
 *  - Both carry ONE Kit Raider Gun, made a 600 px turret (Speed 1000,
 *    Duration 60) of 5 shield / 5 armor a shot (Reload 20: 15 a second):
 *    S reaches T and a player within 600 px, not one at the port 1,800 px
 *    away.
 *  - The player: the Kit Ring Crawler at Speed 400, Shield 3000 without
 *    recharge (each of S's hits a step of the status bar's shield line),
 *    Armor 30000, with the Kit Tickler turret (1 damage, 2,250 px).
 *
 *  mh   S is the spaceport offer's mission ship (mïsn 1060) with ShipBehav 0
 *       ("always attack the player"), of its neutral gövt 357: hostile to
 *       the player only through the mission.
 *  oh   S's gövt 357 made always-hostile to the player (gövt Flags 0x0004,
 *       its enemies unchanged) and the offer an auto-abort one (ShipBehav
 *       -1, Flags 0x0001): an ordinary hostile.
 *  nn   the CONTROL: S as in oh but its gövt 357 left neutral to the
 *       player: does S fight T at all in this rig?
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

const common = [
    kitOver("spöb", 2048, { x: 1800, y: 0 }),
    kitOver("spöb", 2049, { x: 1800, y: 400 }),
    kitOver("wëap", 367, { speed: 1000, duration: 60, reload: 20, shieldDamage: 5, armorDamage: 5 }),
    kitOver("shïp", 867, { shield: 30000, armor: 30000, shieldRecharge: 0, armorRecharge: 0 }),
    kitOver("shïp", 866, { shield: 1500, armor: 30000, shieldRecharge: 0, armorRecharge: 0 }),
    kitOver("shïp", 818, { speed: 400, shield: 3000, armor: 30000, shieldRecharge: 0, armorRecharge: 0 }),
    kitOver("mïsn", 1061, {
        availStel: 2047, availLoc: 0, availBits: "b9111", onAccept: "!b9111", dispWeight: 30000,
        shipDude: 352, shipStart: -3, shipGoal: -1, shipBehav: -1, flags: 0x0001,
    }),
];

export function build(variant) {
    const resources = {
        mh: [...common, kitOver("mïsn", 1060, { shipDude: 353, shipStart: -2, shipGoal: -1, shipBehav: 0, flags: 0 })],
        oh: [...common, kitOver("gövt", 357, { flags: 0x0004 }),
            kitOver("mïsn", 1060, { shipDude: 353, shipStart: -2, shipGoal: -1, shipBehav: -1, flags: 0x0001 })],
        nn: [...common, kitOver("mïsn", 1060, { shipDude: 353, shipStart: -2, shipGoal: -1, shipBehav: -1, flags: 0x0001 })],
    }[variant];
    if (!resources) throw new Error(`unknown npctarget variant ${variant}`);
    return { name: `yc-npctarget-${variant}`, resources };
}

export default build("mh");
