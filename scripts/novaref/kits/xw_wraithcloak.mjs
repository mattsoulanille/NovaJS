/**
 * When AI ships cloak, one shïp Flags2 cloak bit at a time (wraithcloak,
 * 2026-11-30; Matthew: "Wraith (except children) generally are supposed to
 * fly around cloaked, but they don't.").
 *
 * Run-only plug-in (experiment pilots only; its FILE name sorts after
 * "testkit", so its overrides of kit resources take). It reuses wave 15's
 * sÿst/spöb 1540 Kit Cloak Range (port at 0,0) and its five disc hulls
 * with the stock Wraith Cloaking Device (oütf 266, ModVal 0x0002: visible
 * on radar, no drain): shïp 440 green, 441 blue, 442 orange, 443 yellow,
 * 444 red (düde 398-402), all overridden per WC_MODE below. Every armed
 * disc carries one kit wëap 367 Kit Raider Gun (a 20-damage turret,
 * Reload 20) unless the mode says otherwise.
 *
 * Run-only ids (not in the kit): gövt 275-279 (one neutral government per
 * colour, so provoking one disc leaves the others alone), wëap 358 WC Burst
 * Gun (the Raider Gun with BurstCount 3, BurstReload 90).
 *
 * WC_MODE (colour: AI, government, Flags2):
 *   idle      traffic, avgShips 6. green AI 3 neutral 0x0800; blue AI 4
 *             neutral 0x0800; orange AI 3 neutral, no bits (control);
 *             yellow AI 2 neutral 0x0800 (the measured trader case); red
 *             AI 3 always-hostile (gövt 362) 0x0800.
 *   approach  traffic, avgShips 6, every disc always-hostile (362): red AI
 *             3 0x1000; green AI 3 0x1800; blue AI 4 0x1800; orange AI 3
 *             no bits (control); yellow AI 4 0x5F00 (the stock Wraith
 *             cloak bits).
 *   provoke   traffic, avgShips 6, every disc AI 3 of its own neutral
 *             government (275-279): red 0x4000; green 0x0200 (Shield 150,
 *             Armor 300, so a beam drives it to run); blue 0x0100 with the
 *             WC Burst Gun; orange no bits (control); yellow 0x5F00.
 *   provoke4  provoke with every disc AI 4.
 *   stock144  no disc: the traffic is the STOCK düde 144 "Wraith (nasty)"
 *             (AI 4, gövt 138; Adult 40 / Youth 40 / Child 10 / Youth
 *             10), avgShips 6, so stock Wraith fly around the player in
 *             empty space (no planet or rocks behind them).
 *   stock143  the same with the stock düde 143 "Wraith (nice)" (AI 2,
 *             gövt 139; Adult 30 / Youth 25 / Child 25 / Youth 20).
 */
import testkit from "./testkit.mjs";

const MODE = process.env.WC_MODE ?? "idle";
const none4 = [-1, -1, -1, -1];
const zero4 = [0, 0, 0, 0];
const none8 = Array(8).fill(-1);
const zero8 = Array(8).fill(0);
const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const over = (type, id, set) => {
    const r = kit(type, id);
    return { type, id, name: r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const arm = (wid) => ({ weapons: [wid, -1, -1, -1], weaponCounts: [1, 0, 0, 0], weaponAmmo: [0, 0, 0, 0] });
const unarmed = { weapons: none4, weaponCounts: zero4, weaponAmmo: zero4 };
const raider = kit("wëap", 367);
const neutral = kit("gövt", 363);

// colour -> [shïp, düde]
const DISCS = { green: [440, 398], blue: [441, 399], orange: [442, 400], yellow: [443, 401], red: [444, 402] };
const GOVT = { green: 275, blue: 276, orange: 277, yellow: 278, red: 279 };

/** Per mode: colour -> {ai, govt, flags2, ...ship overrides}. */
const MODES = {
    idle: {
        green: { ai: 3, govt: 363, flags2: 0x0800 },
        blue: { ai: 4, govt: 363, flags2: 0x0800 },
        orange: { ai: 3, govt: 363, flags2: 0 },
        yellow: { ai: 2, govt: 363, flags2: 0x0800, ...unarmed },
        red: { ai: 3, govt: 362, flags2: 0x0800 },
    },
    approach: {
        red: { ai: 3, govt: 362, flags2: 0x1000 },
        green: { ai: 3, govt: 362, flags2: 0x1800 },
        blue: { ai: 4, govt: 362, flags2: 0x1800 },
        orange: { ai: 3, govt: 362, flags2: 0 },
        yellow: { ai: 4, govt: 362, flags2: 0x5F00 },
    },
    provoke: {
        red: { ai: 3, govt: GOVT.red, flags2: 0x4000 },
        green: { ai: 3, govt: GOVT.green, flags2: 0x0200, shield: 150, armor: 300 },
        blue: { ai: 3, govt: GOVT.blue, flags2: 0x0100, ...arm(358) },
        orange: { ai: 3, govt: GOVT.orange, flags2: 0 },
        yellow: { ai: 3, govt: GOVT.yellow, flags2: 0x5F00 },
    },
};
// provoke2: the bits provoke left unprovoked (its red and green never came
// up on Tab), with avgShips 8: green AI 3 0x0200 (Shield 150 / Armor 300);
// blue AI 1 0x0200 (a trader runs when attacked); red AI 3 0x4000; yellow
// AI 1 no bits (the trader control); orange AI 3 no bits (control).
MODES.provoke2 = {
    green: { ai: 3, govt: GOVT.green, flags2: 0x0200, shield: 150, armor: 300 },
    blue: { ai: 1, govt: GOVT.blue, flags2: 0x0200, ...unarmed },
    red: { ai: 3, govt: GOVT.red, flags2: 0x4000 },
    yellow: { ai: 1, govt: GOVT.yellow, flags2: 0, ...unarmed },
    orange: { ai: 3, govt: GOVT.orange, flags2: 0 },
};
MODES.provoke4 = Object.fromEntries(Object.entries(MODES.provoke).map(([c, s]) => [c, { ...s, ai: 4 }]));
const STOCK = { stock144: 144, stock143: 143 };
const range = kit("sÿst", 1540);
const traffic = (dudes, probs, avgShips = 6) => ({ ...range, set: { ...range.set, dudes: [...dudes, ...none8].slice(0, 8),
    dudeProbs: [...probs, ...zero8].slice(0, 8), avgShips } });

function discResources(spec) {
    const out = [
        ...Object.entries(GOVT).map(([c, id]) => ({ type: "gövt", id, name: `WC Neutral ${c}`, clone: neutral.clone,
            set: { ...neutral.set, commName: `WC ${c}`, mediumName: `WC Neutral ${c}` } })),
        { type: "wëap", id: 358, name: "WC Burst Gun", clone: raider.clone, set: { ...raider.set, burstCount: 3, burstReload: 90 } },
    ];
    for (const [c, [shipId, dudeId]] of Object.entries(DISCS)) {
        const { ai, govt, ...ship } = spec[c];
        out.push(over("shïp", shipId, { ai, ...arm(367), ...ship }));
        out.push(over("düde", dudeId, { ai, govt }));
    }
    out.push(traffic([398, 399, 400, 401, 402], [20, 20, 20, 20, 20], MODE === "provoke2" ? 8 : 6));
    return out;
}

let resources;
if (STOCK[MODE]) {
    // Stock Wraith traffic only: nothing of the kit's but the empty system.
    resources = [traffic([STOCK[MODE]], [100])];
} else if (MODES[MODE]) {
    resources = discResources(MODES[MODE]);
} else {
    throw new Error(`WC_MODE ${MODE}?`);
}

export default { name: `xw-wraithcloak-${MODE}`, resources };
