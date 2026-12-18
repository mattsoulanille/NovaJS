/**
 * Wave 55 (2026-12-17), item M (Forgejo #307): the sÿst message buoy line
 * (an entry of STR# 1000). sÿst 1469 Kit Chain Alpha (buoy 3, a one-line
 * text) and 1470 Kit Chain Bravo (buoy 9, a long one), linked to each other,
 * empty but for Alpha's port (spöb 1096, off centre so a take-off can jump).
 * Run-only.
 */
import { kit, over, pad, traffic } from "./w55_lib.mjs";

const port = kit("spöb", 2154);
const system = (id, link, spobs, buoy) => over("sÿst", id, { links: pad([link], 16), spobs: pad(spobs, 16), buoy, ...traffic([], 0) });
export default {
    name: "w55-buoy",
    resources: [
        system(1469, 1470, [1096], 3), system(1470, 1469, [], 9),
        { type: "spöb", id: 1096, name: "Kit Chain Start", clone: port.clone, set: { ...port.set, x: 1200, y: 0 } },
    ],
};
