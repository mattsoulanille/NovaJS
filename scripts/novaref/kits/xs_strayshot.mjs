/**
 * Stray shots and hostility (strayshot, 2026-11-29; Matthew: "I think ships
 * are a bit too eager to become hostile due to stray shots. Is that
 * reasonably testable in nova?"): when the player's fire hits a neutral
 * ship B that he is NOT targeting (nothing targeted, or another ship A
 * targeted), does B turn hostile, after how much damage, and what changes
 * on the player's legal record?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). It reuses wave 43's
 * A13 rig, sÿst 1453 Kit Stray Fire: mïsn 1050 (bit 9285, the landing
 * offer at Kit Stray Fire Port, spöb 1031) puts B, shïp 727 Kit Stray Plain
 * (the kit's 100 px cyan disc), ON the port (ShipStart -1), where the
 * player takes off: every shot he fires starts inside B and hits it,
 * whatever his heading or target (wave 43: the first bolt hit at once).
 * Overridden for the run only:
 * - shïp 727 (B): immobile (Speed / Accel 0, Turn 30, so it can aim), Shield
 *   SS_SH (default 1,000) / Armor SS_AR (default 1,000) with no recharge
 *   (one 10-damage hit = 1 % shield on the target panel), armed with the
 *   kit's Escort Gun (wëap 365, a 30-damage turret) so a provoked B shoots
 *   the player.
 * - düde 538 (B's dude): AI type SS_AI (1-4, default 3), gövt SS_GOVT
 *   (default 363 Kit Neutral Govt, no flags).
 * - shïp 719 / düde 537 / mïsn 1049 (A): the kit's 100 px magenta disc,
 *   targetable (Flags2 0), immobile, unarmed, 30,000 / 30,000, AI 3 of gövt
 *   363 (B's govt, so a provoked B's reach to its govt shows on A), as a
 *   Mission BBS job (bit 9284, DispWeight 30000) placed on SS Mark A, 250 px
 *   east of the port (nav default 2): a ship for the player to target
 *   while his shots hit B.
 * - sÿst 1453 gets two decoration markers: spöb 1292 SS Mark A (250, 0) and
 *   1293 SS Mark B (0, 160); SS_BPOS=mark puts B on Mark B (nav default 3)
 *   instead of the port, for the blast cells (a bomb that bursts by the
 *   player splashes B without its shot touching it).
 * Player weapons (wëap 358-359 are free; pilot edits give them):
 * - wëap 358 SS Pea: turret bolt, 10 shield / 10 armor, Reload 15 (a full
 *   turret: it fires only with a target).
 * - wëap 359 SS Fixed: SECOND trigger forward bolt (fires with or without a
 *   target), SS_FDMG shield / armor (default 10), Reload SS_FREL (default
 *   15; 5 for taps that each land).
 * - the kit's wëap 331 Kit Plain Beam Turret (1 damage a frame, 30 frames;
 *   Reload 30 here, so a held Space keeps it on), 332 Kit Fixed Red Beam
 *   (second trigger here, Reload 30) and 370 Kit Blast Bomb (second
 *   trigger here; 50 / 50, 300 px blast, bursts after 2 frames).
 * SS_ESC=1: B goes on Mark B and A's job puts A on Mark A as before; the
 * pilot's hired escort (the kit's shïp 721 Kit Disc Red, overridden here
 * with wëap 372 Kit Blast Shell, a 400 px blast) is ordered onto A: does
 * its blast, splashing B, turn B on the escort, the player, or nobody?
 */
import testkit from "./testkit.mjs";

const AI = Number(process.env.SS_AI ?? 3);
const GOVT = Number(process.env.SS_GOVT ?? 363);
const BPOS = process.env.SS_BPOS ?? "port";
const TWIN = process.env.SS_TWIN === "1";
const ESC = process.env.SS_ESC === "1" || TWIN;
const SHIELD = Number(process.env.SS_SH ?? 1000);
const ASEQ = process.env.SS_ASEQ === "1";
const FDMG = Number(process.env.SS_FDMG ?? 10);
const FREL = Number(process.env.SS_FREL ?? 15);
const ARMOR = Number(process.env.SS_AR ?? 1000);
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const kit = (type, id) => {
    const r = testkit.resources.find((x) => x.type === type && x.id === id);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const weapBase = {
    ammoType: -1, inaccuracy: 0, flags: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0, impact: 0,
    burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0, armorDamage: 0, shieldDamage: 0,
    subCount: 0, subType: -1, subTheta: 0, subLimit: 0, explosion: -1, proxRadius: 0, blastRadius: 0, decay: 0,
};
const marker = (id, name, x, y) => {
    const port = kit("spöb", 1031);
    return { type: "spöb", id, name, clone: "spöb:132",
        set: { ...port.set, x, y, flags: 0, techLevel: 0, specialTech: [-1, -1, -1] } };
};
const still = { speed: 0, accel: 0, turn: 30, shieldRecharge: 0, armorRecharge: 0, flags: 0, flags2: 0,
    maxGuns: 4, maxTurrets: 4, strength: 10 };
const bOnMark = BPOS === "mark" || ESC;

export default {
    name: `xs-strayshot-ai${AI}-g${GOVT}-sh${SHIELD}-ar${ARMOR}-f${FDMG}r${FREL}-${bOnMark ? "mark" : "port"}${ESC ? "-esc" : ""}${TWIN ? "-twin" : ""}${ASEQ ? "-aseq" : ""}`,
    resources: [
        { ...kit("sÿst", 1453), set: { ...kit("sÿst", 1453).set, spobs: [1031, 1292, 1293, ...Array(13).fill(-1)] } },
        marker(1292, "SS Mark A", 250, 0),
        marker(1293, "SS Mark B", 0, 160),
        over("shïp", 727, { ...still, ai: AI, shield: SHIELD, armor: ARMOR,
            weapons: [365, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 }),
        over("düde", 538, { ai: AI, govt: GOVT }),
        // SS_ASEQ=1: A comes as the NEXT landing's spaceport offer (B's acceptance sets its bit), not a BBS job:
        // a stock BBS job sometimes sat above the kit's and was taken instead (pea, combo).
        over("mïsn", 1050, { shipStart: bOnMark ? -3 : -1, ...(TWIN ? { shipCount: 2 } : {}), ...(ASEQ ? { onAccept: "!b9285 b9284" } : {}) }),
        over("shïp", 719, { ...still, ai: 1, shield: 30000, armor: 30000, weapons: none4, weaponCounts: zero4 }),
        over("düde", 537, { ai: 3, govt: 363 }),
        over("mïsn", 1049, { availLoc: ASEQ ? 3 : 0, dispWeight: 30000, shipStart: -2 }),
        { type: "wëap", id: 358, name: "SS Pea", clone: "wëap:130",
            set: { ...weapBase, reload: 15, duration: 30, speed: 1000, guidance: 4, armorDamage: 10, shieldDamage: 10 } },
        { type: "wëap", id: 359, name: "SS Fixed", clone: "wëap:130",
            set: { ...weapBase, flags: 0x0002, reload: FREL, duration: 30, speed: 1000, guidance: -1, armorDamage: FDMG, shieldDamage: FDMG } },
        // The kit's turret beam (Count-30 pulses, 1 a frame) reloading at once, so a held Space keeps it
        // on (a sustained beam); its fixed beam and blast bomb on the SECOND trigger, so they fire with or
        // without a target.
        over("wëap", 331, { reload: 30 }),
        over("wëap", 332, { flags: 0x0002, reload: 30 }),
        over("wëap", 370, { flags: 0x8000 | 0x0002 }),
        ...(ESC ? [over("shïp", 721, { weapons: [372, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4 })] : []),
    ],
};
