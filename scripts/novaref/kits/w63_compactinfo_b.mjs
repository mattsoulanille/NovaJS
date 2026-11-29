/**
 * The compact ship-info sheet, second pass (FEATURE_COMPACT_SHIPINFO,
 * 2026-11-29), after w63_compactinfo.mjs found that (a) the compact sheet's
 * title is the shïp's resource name or CommName (they were equal), never
 * its LongName; and (b) the bar's hire dialog showed the COMPACT sheet for
 * a hull whose shipyard dësc (13000 + id - 128) has an info Graphic, which
 * the shipyard showed on the picture sheet. In stock data every hireable
 * hull's hire dësc (14000 + id - 128) carries the same Graphic as its
 * shipyard dësc, so the hypothesis is that the hire dialog reads the hire
 * dësc's Graphic.
 *
 * Run-only plug-in at Kit Hire Special Port (pilot w25_hire_special), the
 * same arrangement as w63_compactinfo: run-only overrides of kit shïp
 * 511-514, Shuttle clones with TechLevel 9100, BuyRandom / HireRandom 100,
 * Medium Blaster 129 x1:
 * - 511 CI Hire Pict: a HIRE dësc 14383 whose Graphic is the Shuttle's
 *   20128, no shipyard dësc and no browse PICT. Predicted: compact in the
 *   shipyard, the picture sheet in the hire dialog.
 * - 512 "CI Semi;suffix" with CommName "CI Comm Name", ShortName /
 *   LongName distinct: which string titles the compact sheet, and is the
 *   resource name's ";" note stripped?
 * - 513 "CI Name Much Wider Than The Two Hundred Fifty Pixel Frame Strip":
 *   a title wider than the strip (clipped where? centred?).
 * - 514 CI Both Picts: a shipyard dësc 13386 AND a hire dësc 14386 with
 *   Graphic 20128 (the stock arrangement): the picture sheet in both.
 *
 * Ids: run-only overrides of kit shïp 511-514; new dësc 14383, 13386,
 * 14386 (the ids the game derives from those hulls).
 */
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const hull = (id, name, { short, long, comm }) => ({
    type: "shïp", id, name, clone: "shïp:128",
    set: {
        techLevel: 9100, buyRandom: 100, hireRandom: 100, cost: 10000,
        shortName: short, longName: long, commName: comm, subtitle: "",
        weapons: [129, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: zero4,
        weapons2: none4, weaponCounts2: zero4, weaponAmmo2: zero4,
        outfits: none4, outfitCounts: zero4, outfits2: none4, outfitCounts2: zero4,
        availability: "", appearOn: "", onPurchase: "", require: 0,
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
export default {
    name: "w63-compactinfo-b",
    resources: [
        hull(511, "CI Hire Pict", { short: "CI HirePict Short", long: "CI Hire Pict Long", comm: "CI Hire Pict Comm" }),
        hull(512, "CI Semi;suffix", { short: "CI Semi Short", long: "CI Semi Long", comm: "CI Comm Name" }),
        hull(513, "CI Name Much Wider Than The Two Hundred Fifty Pixel Frame Strip", {
            short: "CI Wide Short", long: "CI Wide Long", comm: "CI Wide Comm",
        }),
        hull(514, "CI Both Picts", { short: "CI Both Short", long: "CI Both Long", comm: "CI Both Comm" }),
        descWithGraphic(14000 + 511 - 128, "CI Hire Pict", "CI Hire Pict: a hire desc whose Graphic is the Shuttle's info PICT.", 20128),
        descWithGraphic(13000 + 514 - 128, "CI Both Picts", "CI Both Picts: shipyard desc with the Shuttle's info PICT.", 20128),
        descWithGraphic(14000 + 514 - 128, "CI Both Picts", "CI Both Picts: hire desc with the Shuttle's info PICT.", 20128),
    ],
};
