/**
 * Armor / shield outfits bought, sold and repaired around a landing
 * (armorbuy, 2026-11-28; Matthew: "I bought a bunch of matrix steel,
 * pushing my current armor percentage less than 33%. Then, I left the
 * spaceport, but my armor wasn't repaired, so I was immediately
 * disabled." and "while disabled, I was able to land again").
 *
 * Questions: is a damaged ship repaired on LANDING (Player Info while
 * docked) or only at take-off; does buying armor (ModType 6) / shield
 * (ModType 4) outfits keep the ship full, before and after the take-off;
 * does selling them clamp; and what do `l` / `j` say while disabled?
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). Kit Port (spöb
 * 2100, Kit Range sÿst 2100), the pilot in the kit's Kit Lancer Lite
 * (shïp 710: shield 1500, armor 3000, no recharge, default 33 % disable).
 * NO new ids:
 * - kit oütf 501 "Kit Plain Item" -> AB Armor: ModType 6, +1000 armor,
 *   max 10, mass 0, DispWeight 9999 (the outfitter's first cell).
 * - kit oütf 502 "Kit Prize Gadget" -> AB Shield: ModType 4, +1000
 *   shield, max 10, DispWeight 9998 (the second cell).
 * - kit wëap 370 "Kit Blast Bomb" -> 300 shield / 300 armor damage (was
 *   50): one Space tap is one muzzle blast on the player (B1), so the
 *   Lancer Lite's shield falls in 5 taps, then its armor 300 a tap.
 * - kit sÿst 2100 Kit Range gains a hyperlink to sÿst 2101 Kit Trader
 *   Home (and back), so `j` has somewhere to go.
 */
const KIT_TECH = 9000;
const item = (id, name, modType, displayWeight) => ({
    type: "oütf", id, name, clone: "oütf:130",
    set: {
        displayWeight, mass: 0, techLevel: KIT_TECH, modType, modVal: 1000, max: 10,
        flags: 0, cost: 1000, modType2: -1, modVal2: 0, modType3: -1, modVal3: 0, modType4: -1, modVal4: 0,
        contribute: 0, require: 0, availability: "", onPurchase: "", onSell: "",
        shortName: name, lcName: name.toLowerCase(), lcPlural: name.toLowerCase() + "s",
        itemClass: 0, scanMask: 0, buyRandom: 100,
    },
});
const zero4 = [0, 0, 0, 0];
const none8 = new Array(8).fill(-1);
const zero8 = new Array(8).fill(0);
const none16 = new Array(16).fill(-1);
export default {
    name: "ub-armorbuy",
    resources: [
        item(501, "AB Armor", 6, 9999),
        item(502, "AB Shield", 4, 9998),
        { type: "wëap", id: 370, name: "Kit Blast Bomb", clone: "wëap:134",
            set: { ammoType: -1, inaccuracy: 0, flags2: 0, flags3: 0, ionization: 0, recoil: 0,
                burstCount: 0, burstReload: 0, proxSafety: 0, jamVuln: zero4, maxAmmo: 0,
                subCount: 0, subType: -1, subTheta: 0, subLimit: 0,
                reload: 45, duration: 2, armorDamage: 300, shieldDamage: 300, guidance: -1, speed: 300,
                proxRadius: 0, blastRadius: 300, flags: 0x8000, guidedTurn: 0 } },
        { type: "sÿst", id: 2100, name: "Kit Range", clone: "sÿst:130",
            set: {
                x: -600, y: -600, links: [2101, ...none16.slice(1)],
                spobs: [2100, 2101, 2102, 2103, 2104, 2105, 2106, 2107, ...none16.slice(8)],
                dudes: none8, dudeProbs: zero8, avgShips: 0, govt: 360, buoy: -1, asteroids: 0,
                interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
                visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
            } },
        { type: "sÿst", id: 2101, name: "Kit Trader Home", clone: "sÿst:130",
            set: {
                x: -640, y: -600, links: [2100, ...none16.slice(1)], spobs: none16,
                dudes: none8, dudeProbs: zero8, avgShips: 0, govt: 361, buoy: -1, asteroids: 0,
                interference: 0, persons: none8, personProbs: zero8, murk: 0, asteroidTypes: 0,
                visibility: "", reinfFleet: -1, reinfTime: 0, reinfInterval: 0,
            } },
    ],
};
