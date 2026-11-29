/**
 * onedaylater control B: xo_onedaylater with the tip moved from the bar to
 * the MAIN SPACEPORT (mïsn 1063 AvailLoc 3, offered on the first landing).
 * Question: is the next-day mission (967, AvailLoc 3) still asked on the
 * next day's re-landing in the same system when the bit that enables it
 * came from an AvailLoc 3 accept? (Run A, the bar tip, asked it.)
 */
import base from "./xo_onedaylater.mjs";

export default {
    name: "xo-onedaylater-b",
    resources: base.resources.map(r => {
        if (r.type === "mïsn" && r.id === 1063) {
            return { ...r, set: { ...r.set, availLoc: 3 } };
        }
        if (r.type === "dësc" && r.id === 4000 + 1063 - 128) {
            return { ...r, text: "OD SPACEPORT TIP (mission 1063, AvailLoc 3): be in the spaceport tomorrow." };
        }
        return r;
    }),
};
