/**
 * Escort cloaking (escortcloak, 2026-11-28; Matthew: "When the parent ship
 * cloaks and escorts have a cloak, should they cloak too?" and "there's a
 * flag on cloaking devices that makes them cloak your escorts, too, I
 * think? I don't know if it ever actually worked in Nova, though."): when
 * the player cloaks, do its escorts cloak (with their own device, or
 * under an oütf ModType 17 ModVal 0x1000 "Area cloak")?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit hulls take). All in Kit Sub Range
 * (sÿst 2045, no traffic). The six kit escort discs (shïp 721-726, Kit Disc
 * Red .. Cyan: AI 3, Speed 600, 30,000 / 30,000) are overridden for the run
 * only; their art (one exact colour each) is the kit's:
 * - 721 red:     the stock Wraith Cloaking Device (oütf 266, ModVal 0x0002:
 *                no drain, visible on radar), shïp Flags2 0.
 * - 722 green:   oütf 266, Flags2 0x0800 ("cloak when just flying around").
 * - 723 blue:    oütf 266, Flags2 0 (the pilot holds it CAPTURED).
 * - 724 yellow:  NO cloak (control).
 * - 725 magenta: oütf 632 XC Drain Cloak (ModVal 0x0802: 8 shield a second,
 *                visible on radar), Shield 100 with no recharge: a cloak it
 *                cannot sustain for more than about 12 s.
 * - 726 cyan:    oütf 266, the stock Wraith's Flags2 0x5F00 (captured).
 * Player outfits (pilot edits; ids 630-633 are run-only here):
 * - oütf 630 XC Area Cloak: ModVal 0x1000 (area cloak, no drain, hidden
 *   from radar).
 * - oütf 631 XC Area Drain: ModVal 0x1000 | 0x0800 (8 shield a second): whose
 *   drain does an area cloak use, and does it scale with the flock?
 * - oütf 633 XC Plain Drain: ModVal 0x0800 (the same drain, no area bit):
 *   the control for 631.
 * - shïp 703 Kit Lancer (the player) overridden to Shield 1,000 with NO
 *   recharge, so an 8-a-second drain reads off the shield bar (16 % in
 *   20 s); its Armor stays 30,000.
 *
 * `XC_NPC=1` (env, at build time) also overrides shïp 720 Kit Disc Leader
 * (the white lead of the kit's disc fleets flët 312-316) with oütf 634 XC
 * Area Radar (ModVal 0x1002: area cloak, visible on radar) and Flags2
 * 0x0800, AI 1, and gives 721-726 NO cloak: does an NPC fleet leader's
 * area cloak hide its escorts? `XC_NPC=2` is the control: the same lead
 * with the stock Wraith Cloaking Device (oütf 266, no area bit).
 */
import testkit from "./testkit.mjs";

const NPC = process.env.XC_NPC === "1" || process.env.XC_NPC === "2";
// XC_NPC=2: the control, the lead's cloak WITHOUT the area bit (the stock Wraith device, 0x0002).
const LEAD_CLOAK = process.env.XC_NPC === "2" ? 266 : 634;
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
const cloakOutfit = (id, name, modVal) => ({
    type: "oütf", id, name, clone: "oütf:266",
    set: { modVal, cost: 1000, techLevel: 9000, shortName: name, lcName: name.toLowerCase(), lcPlural: name.toLowerCase() + "s" },
});

const escorts = NPC
    ? [721, 722, 723, 724, 725, 726].map((id) => hull(id, { ...noCloak, flags2: 0 }))
    : [
        hull(721, { ...cloakWith(266), flags2: 0 }),
        hull(722, { ...cloakWith(266), flags2: 0x0800 }),
        hull(723, { ...cloakWith(266), flags2: 0 }),
        hull(724, { ...noCloak, flags2: 0 }),
        hull(725, { ...cloakWith(632), flags2: 0, shield: 100, shieldRecharge: 0 }),
        hull(726, { ...cloakWith(266), flags2: 0x5F00 }),
    ];

export default {
    name: NPC ? `xc-escortcloak-npc${process.env.XC_NPC}` : "xc-escortcloak",
    resources: [
        cloakOutfit(630, "XC Area Cloak", 0x1000),
        cloakOutfit(631, "XC Area Drain", 0x1800),
        cloakOutfit(632, "XC Drain Cloak", 0x0802),
        cloakOutfit(633, "XC Plain Drain", 0x0800),
        cloakOutfit(634, "XC Area Radar", 0x1002),
        ...escorts,
        hull(703, { shield: 1000, shieldRecharge: 0 }),
        ...(NPC ? [hull(720, { ...cloakWith(LEAD_CLOAK), flags2: 0x0800, ai: 1 })] : []),
    ],
};
