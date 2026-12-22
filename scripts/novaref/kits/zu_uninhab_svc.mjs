/**
 * uninhab, variant: zu_uninhab.mjs plus a run-only override of stock spöb
 * 187 Hourglass (Flags 0x21) to 0x1000006F: land, commodities (food at a
 * low price), outfitter, shipyard, UNINHABITED, bar. Do the service flags
 * bring their buttons (and Recharge, Mission BBS) back on an uninhabited
 * planet?
 */
import base from "./zu_uninhab.mjs";

export default {
    name: "zu_uninhab_svc",
    resources: [
        ...base.resources,
        { type: "spöb", id: 187, name: "Hourglass", clone: "spöb:187", override: true,
            set: { flags: 0x1000006F } },
    ],
};
