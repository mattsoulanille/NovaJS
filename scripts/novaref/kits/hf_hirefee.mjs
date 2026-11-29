/**
 * Hire fee (hirefee, 2026-11-28): is hiring an escort cheaper on New
 * Ireland (spöb 139, Wild Geese gövt 144)? What is the bar's hire-fee
 * formula across hull prices (rounding included), and does a rank's
 * PriceMod (Knight of Red Branch, ränk 138: Wild Geese, PriceMod 50; Fed
 * Commander, ränk 128: Federation, PriceMod 85) bend the fee, the shipyard
 * price and the daily wage?
 *
 * Run-only plug-in, STANDALONE (no test kit; the base pilot's stock Shuttle
 * flies). It overrides nine stock hulls the test ports never stock (their
 * TechLevels are 14-19), making each TechLevel 1, BuyRandom and HireRandom
 * 100, no Availability / Require, so every bar and shipyard offers all
 * nine every day, with a Cost chosen to expose the rounding of 10%
 * (x.5, x.9, x.1, sub-credit fees) and a ShortName "HF <cost>" so each
 * tile names its own price. No new ids.
 */
const hulls = [
    [141, 987655],  // Fed Destroyer
    [142, 123456],  // Fed Patrol Boat
    [144, 15],      // Fed Viper
    [145, 1005],    // Fed Anaconda
    [155, 12345],   // Firebird
    [156, 150],     // Phoenix (v1, the hf_ni run: 12349)
    [161, 999],     // Manta (v1: 12341)
    [163, 99999],   // Striker
    [177, 500],     // Rebel Viper (v1: 7)
];

export default {
    name: "hf-hirefee",
    resources: hulls.map(([id, cost]) => ({
        type: "shïp", id, name: `HF ${cost}`, clone: `shïp:${id}`, override: true,
        set: {
            techLevel: 1, cost, buyRandom: 100, hireRandom: 100, availability: "", require: 0n,
            shortName: `HF ${cost}`,
        },
    })),
};
