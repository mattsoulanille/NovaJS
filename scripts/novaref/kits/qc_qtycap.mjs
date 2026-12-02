/**
 * Outfitter bulk-buy limit (qtycap, 2026-12-01; Matthew, on NovaJS's
 * "Enter quantity: 9999" for an unlimited outfit: "Let's allow this to
 * default to 32000 if that's the actual limit (or 32767 or whatever it
 * is)").
 *
 * Questions: what does the option-click Buy dialog prefill for a zero-mass
 * outfit with no Max, when money is no object (2,000,000,000 credits)?
 * What does an entry above that do? How many can the player own (the
 * pilot keeps outfit counts as 16-bit numbers)? And the trade center's
 * prefill with a hold far above 10,000 tons.
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit"). Kit Port (spöb 2100, SpecialTech 9000). New ids 560-564 in
 * the free oütf gap 522-599 (the shared kit is full; nothing else uses
 * these, and no other run-only kit is loaded with this one). All weigh
 * nothing, cost 1 credit and do nothing (ModType 13, the ignored density
 * scanner) unless noted; DispWeight puts them in the grid's first cells:
 * - 560 "QC Max0":   Max 0
 * - 561 "QC MaxNeg": Max -1
 * - 562 "QC Max32k": Max 32767
 * - 563 "QC Hold":   ModType 2 (cargo) +32000 t, Max 1
 * - 564 "QC Pricey": Max 0, Cost 61,035 (2,000,000,000 / 61,035 = 32,768.1:
 *   one more than 32,767 is affordable)
 */
const KIT_TECH = 9000;
const item = (id, name, displayWeight, set = {}) => ({
    type: "oütf", id, name, clone: "oütf:130",
    set: {
        displayWeight, mass: 0, techLevel: KIT_TECH, modType: 13, modVal: 0, max: 0,
        flags: 0, cost: 1, modType2: -1, modVal2: 0, modType3: -1, modVal3: 0, modType4: -1, modVal4: 0,
        contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "",
        shortName: name, lcName: name.toLowerCase(), lcPlural: name.toLowerCase() + "s",
        itemClass: 0, scanMask: 0, buyRandom: 100,
        ...set,
    },
});
export default {
    name: "qc-qtycap",
    resources: [
        item(560, "QC Max0", 9999),
        item(561, "QC MaxNeg", 9998, { max: -1 }),
        item(562, "QC Max32k", 9997, { max: 32767 }),
        item(563, "QC Hold", 9996, { modType: 2, modVal: 32000, max: 1 }),
        item(564, "QC Pricey", 9995, { cost: 61035 }),
    ],
};
