/**
 * Point defense covering the rest of the fleet (pdcover, 2026-11-29;
 * Matthew: "Escorts should collaboratively try to shoot down threats with
 * their point defense. For example, if one of them, or the main ship, is
 * targeted by a missile that's in range of another's point defense, that
 * one should try to shoot it down."). Does a point defense weapon on the
 * original fire at a missile aimed at SOMEONE ELSE of its fleet?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Ids 348-354 are
 * run-only wëap ids here (the kit has none there; other run-only rigs used
 * 336-347 / 351-359 in their own plug-ins).
 * - wëap 348 PC Missile: a slow homing missile (Guidance 1, Speed 300,
 *   Duration 450: 1,350 px of reach, GuidedTurn 30, Reload 90), 1 / 1
 *   damage, Durability 30000 so point defense never destroys it (every PD
 *   frame on it can be counted), PD-VULNERABLE (Flags 0, no 0x0080), no
 *   seeker / jamming quirks. `PC_IMMUNE=1` builds it with Flags 0x0080
 *   (the control: nothing should be shot at all).
 * - wëap 349 / 350 / 352 / 353 PD beams (Guidance 10, Reload 0, Duration
 *   1, BeamLength 600, BeamWidth 3, 1 armor damage): each its own exact
 *   colour, found by colour in the recordings:
 *     349 PC PD Orange (0xFF8000)  on the red disc 721 (escort A),
 *     350 PC PD Violet (0x8000FF)  on the green disc 722 (escort B),
 *     352 PC PD Cyan   (0x00FFFF)  the player's (pilot weapon),
 *     353 PC PD White  (0xFFFFFF)  on the white disc 720 (an NPC fleet lead).
 * - shïp 707 Kit Raider (düde 602, AI 3 of gövt 362 "always attacks the
 *   player"): armed only with wëap 348 (Armor / Shield 30000, Flags 0,
 *   Flags2 0: NOT PD-vulnerable, so a PD frame is never at the ship).
 * - sÿst 2045 Kit Sub Range: its traffic is düde 602 (avgShips 1).
 * - shïp 703 Kit Lancer (the player): Flags2 PC_PLAYER_F2 (default 0x00C0,
 *   the kit's 0x00C8 less 0x0008, so no PD fires at the player).
 * - shïp 721 / 722 (escorts A / B, red / green discs): their PD beam, Flags2
 *   PC_A_F2 / PC_B_F2 (default 0). Flags2 0x0004 ("can't be targeted by
 *   NPCs", wave 41) steers the raider's missiles at the one that lacks it.
 * - `PC_FLEET=1`: NPC fleet case, Kit Fleet Six (sÿst 1252, flët 312: the
 *   white lead 720, red x2, green x2, blue, yellow): 720 / 721 / 722 carry
 *   their PD beams (white / orange / violet), 723 / 724 nothing; the player
 *   fires wëap 348 at one member.
 * - `PC_STRANGER=1`: a STRANGER, the kit's Kit Sub Target (shïp 836, an
 *   immobile magenta disc, AI 1 of the neutral gövt 363, placed on Kit Sub
 *   Mark 150 px north of the port by kit mïsn 1023, bit 9064), carries wëap
 *   354 PC PD Yellow (0xFFFF00): the raider's missiles at the player pass
 *   well inside its 600 px reach. Does a PD fire at a missile aimed at a
 *   ship that is not of its fleet? `PC_ENEMY=1` also makes the stranger's
 *   gövt 363 list the raider's gövt 362 as an enemy: a stranger HOSTILE to
 *   the shooter but not of the target's fleet.
 * - `PC_FLEET_ARMED=1` (with PC_FLEET): every fleet disc also carries the
 *   1-damage Kit Tickler (wëap 361) so a fleet hostile to the player
 *   (pilot record) closes in.
 */
import testkit from "./testkit.mjs";

const env = (k, d) => (process.env[k] === undefined ? d : Number(process.env[k]));
const IMMUNE = process.env.PC_IMMUNE === "1";
const FLEET = process.env.PC_FLEET === "1";
const STRANGER = process.env.PC_STRANGER === "1";
// PC_ENEMY=1: gövt 363 (the stranger's, and the disc fleets') lists the raider gövt 362 as an ENEMY.
const ENEMY = process.env.PC_ENEMY === "1";
// PC_FLEET_ARMED=1: every disc of the fleet also carries the kit's 1-damage Kit Tickler (wëap 361), so a fleet
// hostile to the player closes in (an unarmed AI 3 never approaches, wave 36).
const FLEET_ARMED = process.env.PC_FLEET_ARMED === "1";
// PC_SHOOTER=1: no raider traffic; instead the Kit Sub Target (shïp 836, placed 150 px north of the port by kit mïsn
// 1023, bit 9064) is an ANCHORED NEUTRAL shooter (düde 319 made AI 3, gövt 363, Turn 60, wëap 348), and escort A also
// carries the 1-damage Kit Tickler (wëap 361): ordered to attack it (`f`), A provokes it, so its missiles go at A.
const SHOOTER = process.env.PC_SHOOTER === "1";
const kitRes = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const hull = (id, set) => {
    const r = kitRes("shïp", id);
    return { type: "shïp", id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const zero4 = [0, 0, 0, 0];
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0,
};
const weap = (id, name, clone, set) => ({ type: "wëap", id, name, clone: `wëap:${clone}`, set: { ...weapBase, ...set } });
const pdBeam = (id, name, rgb) => weap(id, name, 170, {
    reload: 0, duration: 1, speed: 0, armorDamage: 1, shieldDamage: 0, guidance: 10, beamLength: 600, beamWidth: 3,
    coronaFalloff: 0, beamColor: 0xff000000 | rgb, coronaColor: 0, decay: 0, impact: 0, flags: 0, explosion: -1, sound: -1,
});
const armed = (wid) => (FLEET_ARMED
    ? { weapons: [wid, 361, -1, -1], weaponCounts: [1, 1, 0, 0], weaponAmmo: [0, 0, 0, 0] }
    : { weapons: [wid, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [0, 0, 0, 0] });
const unarmed = FLEET_ARMED
    ? { weapons: [361, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 }
    : { weapons: [-1, -1, -1, -1], weaponCounts: zero4, weaponAmmo: zero4 };
const neutralGovt = kitRes("gövt", 363);
const shooterDude = kitRes("düde", 319);

const sub = kitRes("sÿst", 2045);
export default {
    name: FLEET ? `xp-pdcover-fleet${FLEET_ARMED ? "-armed" : ""}`
        : `xp-pdcover${IMMUNE ? "-immune" : ""}${STRANGER ? "-stranger" : ""}${ENEMY ? "-enemy" : ""}${SHOOTER ? "-shooter" : ""}`,
    resources: [
        weap(348, "PC Missile", 134, {
            reload: 90, duration: 450, armorDamage: 1, shieldDamage: 1, guidance: 1, speed: 300, guidedTurn: 30,
            proxRadius: 0, blastRadius: 0, flags: IMMUNE ? 0x0080 : 0, seekerFlags: 0, durability: 30000, impact: 0,
        }),
        pdBeam(349, "PC PD Orange", 0xff8000),
        pdBeam(350, "PC PD Violet", 0x8000ff),
        pdBeam(352, "PC PD Cyan", 0x00ffff),
        pdBeam(353, "PC PD White", 0xffffff),
        pdBeam(354, "PC PD Yellow", 0xffff00),
        hull(707, { ...armed(348), armor: 30000, shield: 30000, accel: 300, speed: 250, turn: 40, flags: 0, flags2: 0 }),
        ...(SHOOTER ? [] : [{ type: "sÿst", id: 2045, name: sub.name, clone: sub.clone,
            set: { ...sub.set, dudes: [602, -1, -1, -1, -1, -1, -1, -1], dudeProbs: [100, 0, 0, 0, 0, 0, 0, 0], avgShips: env("PC_AVG", 1) } }]),
        hull(703, { flags2: env("PC_PLAYER_F2", 0x00C0) }),
        ...(STRANGER ? [hull(836, armed(354))] : []),
        ...(SHOOTER ? [
            hull(836, { ...armed(348), armor: 30000, shield: 30000, turn: 60, ai: 3, flags2: 0 }),
            { type: "düde", id: 319, name: shooterDude.name, clone: shooterDude.clone, set: { ...shooterDude.set, ai: 3 } },
        ] : []),
        ...(ENEMY ? [{ type: "gövt", id: 363, name: neutralGovt.name, clone: neutralGovt.clone,
            set: { ...neutralGovt.set, enemies: [362, -1, -1, -1] } }] : []),
        ...(FLEET
            // PC_FLEET_ESC_F2: the fleet ESCORTS' shïp Flags2 (4 = 0x0004: Tab skips them, so Tab picks the lead).
            ? [hull(720, armed(353)), ...[[721, armed(349)], [722, armed(350)], [723, unarmed], [724, unarmed]]
                .map(([id, w]) => hull(id, { ...w, flags2: env("PC_FLEET_ESC_F2", 0) }))]
            : [hull(721, { ...(SHOOTER ? { weapons: [349, 361, -1, -1], weaponCounts: [1, 1, 0, 0], weaponAmmo: zero4 } : armed(349)),
                flags2: env("PC_A_F2", 0) }),
            hull(722, { ...armed(350), flags2: env("PC_B_F2", 0) })]),
    ],
};
