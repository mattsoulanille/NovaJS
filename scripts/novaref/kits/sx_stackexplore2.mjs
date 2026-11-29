/**
 * stackexplore run 2 (2026-11-28): sx_stackexplore.mjs with mïsn 1073 SX
 * Swap Home gated on `!b9391` alone. In run 1 its `b9390 & !b9391` gate was
 * never offered (three landings with b9390 set, cause not read), so run 2
 * starts the pilot with b9390 already set and offers the in-system swap on
 * the first landing at SX Home Port.
 */
import base from "./sx_stackexplore.mjs";

export default {
    name: "sx-stackexplore2",
    resources: base.resources.map(r => r.type === "mïsn" && r.id === 1073
        ? { ...r, set: { ...r.set, availBits: "!b9391" } }
        : r),
};
