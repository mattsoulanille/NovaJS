/**
 * Ship-info "Standard Weapons" line (BUG_SHIPINFO_AMMO, 2026-11-28; Matthew:
 * "Has 83 sigma vipers?"): how does the original word a hull's stock ammo
 * on the shipyard Info sheet when more than one weapon carries ammo, when a
 * fighter bay carries fighters, when an AmmoLoad is 0, when two weapons
 * share one supply, and does it list DefaultItems?
 *
 * Run-only plug-in (experiment pilots only; it sorts after "testkit", so its
 * overrides of kit resources take). Four hulls for sale ONLY at Kit Hire
 * Special Port (spöb 1600, SpecialTech 9100; pilot w25_hire_special starts
 * there): run-only overrides of kit shïp 513-516 (their shän stay the
 * kit's), each a clone of the stock Shuttle with TechLevel 9100 and
 * BuyRandom 100, all weapons stock wëap:
 * - 513 SIA Echo: Matthew's Echo Carrier with the stock Viper Bay standing
 *   in for the Sigma Viper Bay: Medium Blaster (129) x1 / -1, Raven Turret
 *   (139) x1 / 80, Viper Bay (149) x1 / 3.
 * - 514 SIA Multi: Light Blaster (128) x2 / -1, IR Missile (134) x2 / 20,
 *   Hail Chaingun (155) x1 / 100, Raven Rocket (138) x1 / 0, then in the
 *   SECOND weapon block Viper Bay (149) x2 / 4, Anaconda Bay (150) x1 / 0.
 *   Per-weapon wording, AmmoLoad x count or not, a 0 load, block order, a
 *   long line's wrap.
 * - 515 SIA Shared: Raven Rocket (138) x1 / 30 and Raven Turret (139) x1 /
 *   50 (one supply: wëap 138's, fed by oütf 143), Medium Blaster (129) x1
 *   / 5 (a load on a weapon that burns none).
 * - 516 SIA Items: Medium Blaster (129) x1 / -1 plus DefaultItems IR
 *   Missile Launcher (oütf 134) x1, IR Missile (oütf 135) x7, Raven Rocket
 *   (oütf 143) x5.
 *
 * Ids: run-only overrides of kit shïp 513-516; nothing new.
 */
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const pad4 = (xs, fill) => [...xs, ...Array(4).fill(fill)].slice(0, 4);
const hull = (id, name, block1, block2 = [], items = []) => ({
    type: "shïp", id, name, clone: "shïp:128",
    set: {
        techLevel: 9100, buyRandom: 100, hireRandom: 0, cost: 10000,
        shortName: name, longName: name, commName: name, subtitle: "",
        weapons: pad4(block1.map((w) => w[0]), -1), weaponCounts: pad4(block1.map((w) => w[1]), 0),
        weaponAmmo: pad4(block1.map((w) => w[2]), 0),
        weapons2: pad4(block2.map((w) => w[0]), -1), weaponCounts2: pad4(block2.map((w) => w[1]), 0),
        weaponAmmo2: pad4(block2.map((w) => w[2]), 0),
        outfits: pad4(items.map((o) => o[0]), -1), outfitCounts: pad4(items.map((o) => o[1]), 0),
        outfits2: none4, outfitCounts2: zero4,
        availability: "", appearOn: "", onPurchase: "", require: 0,
    },
});
export default {
    name: "w62-shipinfoammo",
    resources: [
        hull(513, "SIA Echo", [[129, 1, -1], [139, 1, 80], [149, 1, 3]]),
        hull(514, "SIA Multi", [[128, 2, -1], [134, 2, 20], [155, 1, 100], [138, 1, 0]], [[149, 2, 4], [150, 1, 0]]),
        hull(515, "SIA Shared", [[138, 1, 30], [139, 1, 50], [129, 1, 5]]),
        hull(516, "SIA Items", [[129, 1, -1]], [], [[134, 1], [135, 7], [143, 5]]),
    ],
};
