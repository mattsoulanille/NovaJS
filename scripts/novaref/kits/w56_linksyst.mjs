/**
 * Wave 56 (2026-12-20), item D (Forgejo #467): where does a përs whose
 * LinkSyst is 30000 + govt, or 29999, turn up? Run-only. It OVERRIDES EVERY
 * stock përs (128-643, all alive in the base pilot): experiment pilots only.
 *
 * Person n is one of eight kinds (n mod 8), each named after its LinkSyst and
 * flying its own colour; "g" is gövt 275, so the mïsn-style value is 30147:
 *   red      30147  (30000 + g)
 *   green    29999
 *   yellow   10147  (10000 + g: "any system of this government")
 *   blue     -1     (any system)
 *   magenta  1470   (one other system)
 *   cyan     31147  (31000 + g)
 *   orange   9999   (the plain form of 29999)
 *   white    5000   (a value no përs range covers)
 * They are fast AI 1 traders, so each flies to the port, where the player
 * sits, and hovers there in view.
 *
 * W56_D = <whose system>-<how>:
 *   g     gövt 275           mate  gövt 276, a class mate of g (class 90)
 *   other gövt 277           none  govt -1
 *   slot  sÿst 1540's eight Person slots name one person of each kind at 100 % (a slot turned out to ignore LinkSyst:
 *         all eight came, the one linked to sÿst 1470 too; the kit's cloak discs stay as its traffic)
 *   rand  no Person slot: 30 ships of grey AI 1 traffic, linked to sÿst 1470, so persons come by the 5 % roll
 */
import { rled, dude, kit, over, pad, traffic, none4, zero4 } from "./w55_lib.mjs";
import { discFrame, shanForSprite } from "novaparse/plugin_kit/sprites";

const [WHERE, HOW] = (process.env.W56_D ?? "g-slot").split("-");
const OWNER = { g: 275, mate: 276, other: 277, none: -1 }[WHERE];
if (OWNER === undefined || !["slot", "rand"].includes(HOW)) throw new Error(`W56_D ${process.env.W56_D}?`);
/** [name, LinkSyst, colour, shïp id, rlëD id] */
export const KINDS = [
    ["red", 30147, [31, 0, 0], 440], ["green", 29999, [0, 31, 0], 441], ["yellow", 10147, [31, 31, 0], 442], ["blue", -1, [0, 0, 31], 443],
    ["magenta", 1470, [31, 0, 31], 444], ["cyan", 31147, [0, 31, 31], 720], ["orange", 9999, [31, 15, 0], 721], ["white", 5000, [31, 31, 31], 722],
];
const bare = { speed: 500, accel: 500, turn: 60, shield: 600, armor: 900, shieldRecharge: 0, armorRecharge: 0, fuel: 3000,
    weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, outfits: none4, outfitCounts: zero4, ai: 1, flags: 0, flags2: 0, flags3: 0, strength: 1 };
const disc = (ship, id, name, rgb, size) => [
    rled(id, `W56 ${name}`, Array.from({ length: 36 }, () => discFrame(size, rgb, size - 2))),
    { type: "shän", id: ship, name: `W56 ${name}`, hex: Buffer.from(shanForSprite(id, size, 36)).toString("hex") },
];
const neutral = kit("gövt", 363);
const govt = (id, cls) => ({ type: "gövt", id, name: `W56 govt ${id}`, clone: neutral.clone, set: { ...neutral.set, classes: pad([cls], 4), commName: `W56 ${id}`, mediumName: `W56 govt ${id}` } });
const persons = Array.from({ length: 643 - 128 + 1 }, (_, i) => 128 + i).map((id) => {
    const [name, link, , ship] = KINDS[id % 8];
    return { type: "përs", id, name: `${name} ${link}`, clone: `përs:${id}`, override: true, set: {
        linkSystem: link, govt: 363, ai: 1, aggression: 1, cowardice: 0, ship, weapons: none4, weaponCounts: zero4, weaponAmmo: zero4, credits: 0,
        shieldMod: 100, hailPict: 0, commQuote: -1, hailQuote: -1, linkMission: -1, flags: 0, activeOn: "", grantClass: 0, grantCount: 0,
        grantChance: 0, subtitle: "", color: 0, flags2: 0 } };
});
const rand = HOW === "rand";
export default {
    name: `w56-linksyst-${WHERE}-${HOW}`,
    resources: [
        govt(275, 90), govt(276, 90), govt(277, 91),
        ...KINDS.flatMap(([name, , rgb, ship], k) => [over("shïp", ship, bare), ...disc(ship, 1987 + k, name, rgb, 24)]),
        ...disc(723, 1995, "grey", [9, 9, 9], 8), over("shïp", 723, bare), dude(560, "W56 grey", 723, 363, 1),
        ...persons.filter((p) => p),
        over("sÿst", 1540, { govt: OWNER, links: pad(rand ? [1470] : [], 16), ...(rand ? traffic([560], 30) : {}),
            persons: rand ? Array(8).fill(-1) : [224, 225, 226, 227, 228, 229, 230, 231], personProbs: Array(8).fill(rand ? 0 : 100) }),
        over("sÿst", 1470, { links: pad([1540], 16) }),
    ],
};
