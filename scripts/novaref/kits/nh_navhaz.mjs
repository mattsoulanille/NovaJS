/**
 * navhaz run-only plug-in (2026-11-30, not part of the shared kit): the star map's "Navigation Hazards:" line. Which sÿst
 * fields feed it, at which thresholds, in which order and with which separators? The pieces live in the stock STR# 2002
 * "misc strings" 311-324: "Navigation Hazards:", "gravity shear", "sparse" / "moderate" / "dense", "asteroid field",
 * "light" / "moderate" / "heavy", "interference", "reduced" / "severely reduced" / "greatly reduced", "visibility".
 *
 * Overrides STOCK always-visible systems (clones keep their map positions, links and stellars) and renames each one
 * "NHnnn" (a probe number), so a map Find of "NHnnn" shows it and the shot names the probe. Every probe sets Asteroids,
 * AstTypes, Interference and Murk; the gravity probes also override the system's first stellar with a Gravity value.
 * Stock data, the stock Shuttle (no test kit). Overrides stock resources: install only with an experiment pilot.
 *
 * PROBES (exported) is the table the scenario and the evidence read: [probe, sÿst id, asteroids, astTypes, interference,
 * murk, gravity of the first stellar or null].
 */
export const PROBE_SETS = {
    // Run 1 (coarse).
    1: [
        // Asteroids 0-16 with Uroa's AstTypes (0x0711: röid 128, 132, 136-138), nothing else.
        ...Array.from({ length: 17 }, (_, a) => [a, 0x0711, 0, 0, null]),
        // Asteroids with no AstTypes, a single small type, the two huge types; out-of-range counts.
        [4, 0, 0, 0, null], [16, 0, 0, 0, null], [4, 0x0001, 0, 0, null], [4, 0x0088, 0, 0, null],
        [20, 0x0711, 0, 0, null], [-1, 0x0711, 0, 0, null],
        // Interference alone.
        ...[1, 2, 3, 4, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 101, 150]
            .map(i => [0, 0, i, 0, null]),
        // Murk alone.
        ...[-1, -50, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 150]
            .map(m => [0, 0, 0, m, null]),
        // Stellar gravity alone, and everything at once.
        [0, 0, 0, 0, 10], [0, 0, 0, 0, -10], [0, 0, 0, 0, 1],
        [8, 0x0711, 50, 50, null], [8, 0x0711, 50, 50, 10], [0, 0, 50, 50, null], [0, 0, 50, 0, 10],
    ],
    // Run 2 (fine): run 1 put the interference steps between 30 / 35 and 65 / 70 and the murk steps between 6 / 8,
    // 30 / 35 and 60 / 65.
    2: [
        ...[31, 32, 33, 34, 66, 67, 68, 69].map(i => [0, 0, i, 0, null]),
        ...[7, 31, 32, 33, 34, 61, 62, 63, 64].map(m => [0, 0, 0, m, null]),
        // Asteroids and murk alone together; light interference beside a sparse field.
        [2, 0x0711, 0, 20, null], [2, 0x0711, 10, 0, null],
    ],
};

// Always-visible stock systems that have at least one stellar (the gravity probes need one), in id order. None of them is
// Tichel (129, the pilot's start) or South Manchester (198, Matthew's sighting, left stock as a control).
export const SYSTEMS = [
    [211, 224], [213, 228], [215, 235], [216, 230], [217, 236], [219, 237], [220, 233], [221, 234], [222, 238],
    [223, 239], [224, 240], [225, 241], [226, 242], [227, 244], [229, 245], [230, 246], [231, 247], [232, 248],
    [234, 250], [235, 251], [236, 252], [237, 254], [240, 258], [241, 259], [242, 261], [243, 264], [245, 267],
    [246, 268], [247, 271], [248, 272], [249, 273], [250, 275], [252, 276], [253, 277], [254, 279], [255, 281],
    [256, 282], [257, 283], [259, 286], [260, 287], [261, 288], [266, 296], [269, 297], [270, 298], [271, 299],
    [272, 300], [273, 301], [274, 302], [275, 303], [276, 304], [277, 305], [278, 306], [279, 308], [280, 309],
    [281, 310], [283, 313], [285, 315], [286, 316], [287, 317], [288, 318], [291, 319], [292, 320], [293, 321],
    [295, 322], [305, 331], [306, 332], [312, 335], [313, 336], [314, 337], [316, 341], [317, 342], [319, 343],
    [322, 344], [328, 348], [331, 349], [334, 350], [335, 351], [336, 352], [342, 358], [347, 365], [350, 366],
    [353, 367], [355, 368], [357, 371], [358, 372], [359, 373], [363, 376], [370, 383], [372, 384], [373, 385],
    [374, 386], [375, 387], [378, 388], [380, 390], [381, 391], [384, 393], [389, 396], [390, 397], [393, 398],
];

export function probes(set) {
    return PROBE_SETS[set].map(([asteroids, astTypes, interference, murk, gravity], i) => {
        const [syst, spob] = SYSTEMS[i];
        return { probe: `NH${String(i).padStart(3, "0")}`, syst, spob, asteroids, astTypes, interference, murk, gravity };
    });
}

export function spec(set) {
    const resources = [];
    for (const p of probes(set)) {
        resources.push({
            type: "sÿst", id: p.syst, name: p.probe, clone: `sÿst:${p.syst}`, override: true,
            set: { asteroids: p.asteroids, asteroidTypes: p.astTypes, interference: p.interference, murk: p.murk },
        });
        if (p.gravity !== null) {
            resources.push({
                type: "spöb", id: p.spob, clone: `spöb:${p.spob}`, override: true, set: { gravity: p.gravity },
            });
        }
    }
    return { name: `novaref-navhaz-${set}`, resources };
}

export default spec(1);
