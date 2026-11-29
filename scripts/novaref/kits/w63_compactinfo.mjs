/**
 * The compact ship-info sheet (FEATURE_COMPACT_SHIPINFO, 2026-11-28): a hull
 * with no info picture gets PICT 8506 ("Ship description", 250 x 285)
 * instead of the 8507 picture sheet (wave 62's side finding). What is on
 * it, how a long name / a long weapon line / more lines than fit behave,
 * where "No standard weapons" goes, whether the browse PICT or the dësc
 * Graphic decides which sheet a hull gets, and whether the bar's hire
 * dialog shows the same sheet.
 *
 * Run-only plug-in (experiment pilots only; it sorts after "testkit", so its
 * overrides of kit resources take). Six hulls for sale AND for hire ONLY at
 * Kit Hire Special Port (spöb 1600, SpecialTech 9100; pilot
 * w25_hire_special starts there): run-only overrides of kit shïp 511-516
 * (their shän stay the kit's), each a clone of the stock Shuttle with
 * TechLevel 9100, BuyRandom 100 and HireRandom 100, all weapons stock wëap.
 * Each has a distinct name / ShortName / LongName so the sheet's name
 * source shows:
 * - 511 CI Many: eight weapons (128 x1, 129 x2, 134 x1 / 20, 136 x1 / 10,
 *   137 x1 / 32767 under a long run-only oütf name, 139 x1 / 50, Viper Bay
 *   149 x1 / 3, 155 x1 / 100): more lines than the well holds, one
 *   wrapped; a LongName wider than the strip.
 * - 512 CI Browse: Medium Blaster 129 x1, plus a browse PICT (5384, a copy
 *   of the Shuttle's 5000) and no dësc: does a browse picture alone give
 *   the full sheet?
 * - 513 CI Wrap: the long-named launcher 137 x2 / 5 and Light Blaster 128
 *   x1: the wrapped line's continuation indent.
 * - 514 CI None: no weapons, Crew 0: where "No standard weapons" goes,
 *   the Crew row.
 * - 515 CI Info: Medium Blaster 129 x1, plus a dësc 13387 whose Graphic is
 *   the Shuttle's info PICT 20128, and no browse PICT: does the info
 *   picture alone give the full sheet?
 * - 516 CI Plain: Medium Blaster 129 x1, Turrets 2, Guns 1: the control.
 * oütf 140 (Etheric Wake Missile Launcher, the only oütf of wëap 137) is
 * overridden for the run with a 72-character name.
 *
 * Ids: run-only overrides of kit shïp 511-516 and stock oütf 140; new
 * PICT 5384 and dësc 13387 (the ids the game derives from shïp 512 / 515).
 */
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const pad4 = (xs, fill) => [...xs, ...Array(4).fill(fill)].slice(0, 4);
const hull = (id, name, { short, long, block1 = [], block2 = [], set = {} }) => ({
    type: "shïp", id, name, clone: "shïp:128",
    set: {
        techLevel: 9100, buyRandom: 100, hireRandom: 100, cost: 10000,
        shortName: short, longName: long, commName: name, subtitle: "",
        weapons: pad4(block1.map((w) => w[0]), -1), weaponCounts: pad4(block1.map((w) => w[1]), 0),
        weaponAmmo: pad4(block1.map((w) => w[2]), 0),
        weapons2: pad4(block2.map((w) => w[0]), -1), weaponCounts2: pad4(block2.map((w) => w[1]), 0),
        weaponAmmo2: pad4(block2.map((w) => w[2]), 0),
        outfits: none4, outfitCounts: zero4, outfits2: none4, outfitCounts2: zero4,
        availability: "", appearOn: "", onPurchase: "", require: 0,
        ...set,
    },
});
/** A dësc: text, NUL, Graphic (i16), MovieFile (32 bytes), Flags (u16). */
const descWithGraphic = (id, name, text, graphic) => {
    const g = Buffer.alloc(2);
    g.writeInt16BE(graphic);
    return {
        type: "dësc", id, name,
        hex: Buffer.from(text, "latin1").toString("hex") + "00" + g.toString("hex") + "00".repeat(32) + "0000",
    };
};
export const LONG_LAUNCHER = "Etheric Wake Missile Launcher Of Unusual Length For The Compact Sheet Test";
export default {
    name: "w63-compactinfo",
    resources: [
        hull(511, "CI Many", {
            short: "CI Many Short", long: "CI Many Long Name That Is Much Wider Than The Strip",
            block1: [[128, 1, -1], [129, 2, -1], [134, 1, 20], [136, 1, 10]],
            block2: [[137, 1, 32767], [139, 1, 50], [149, 1, 3], [155, 1, 100]],
        }),
        hull(512, "CI Browse", { short: "CI Browse Short", long: "CI Browse Long", block1: [[129, 1, -1]] }),
        hull(513, "CI Wrap", { short: "CI Wrap Short", long: "CI Wrap Long", block1: [[137, 2, 5], [128, 1, -1]] }),
        hull(514, "CI None", { short: "CI None Short", long: "CI None Long", set: { crew: 0 } }),
        hull(515, "CI Info", { short: "CI Info Short", long: "CI Info Long", block1: [[129, 1, -1]] }),
        hull(516, "CI Plain", {
            short: "CI Plain Short", long: "CI Plain Long", block1: [[129, 1, -1]],
            set: { maxGuns: 1, maxTurrets: 2 },
        }),
        { type: "PICT", id: 5000 + 512 - 128, name: "CI Browse", clone: "PICT:5000" },
        descWithGraphic(13000 + 515 - 128, "CI Info", "CI Info: a desc whose Graphic is the Shuttle's info PICT.", 20128),
        { type: "oütf", id: 140, override: true, clone: "oütf:140", name: LONG_LAUNCHER },
    ],
};
