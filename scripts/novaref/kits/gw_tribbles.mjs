/**
 * CHECK_GWAARK_GROWTH (2026-11-29): the jünk Flags bits 0x0001 "Tribbles"
 * ("When in your cargo bay, the commodity multiplies like tribbles") and
 * 0x0002 "Perishable" ("gradually decays away"). ARPIA's Gwaark Bacteria
 * (jünk arpia:151) sets 0x0001. How much, how often, and up to what?
 *
 * Run-only plug-in (experiment pilots only; no test kit, so its jünk ids
 * 205-210 clash with nothing). Six jünk, traded nowhere, so nothing but
 * the flags can change the tonnage:
 *   205 GW Tribbles  Flags 0x0001
 *   206 GW Perish    Flags 0x0002
 *   207 GW Plain     Flags 0 (control)
 *   208 GW Small Tribbles 0x0001, 209 GW Small Perish 0x0002 (gw_c: small
 *   amounts), 210 GW Both 0x0003
 * Pilots pilots/gw_a-d.json, scenarios scenarios/gw_days_a / gw_c / gw_b /
 * gw_d.json; analysis/freeocr.mjs reads the Free: readout per frame.
 */
const none8 = [-1, -1, -1, -1, -1, -1, -1, -1];
const junk = (id, name, flags, abbrev) => ({
    type: "jünk", id, name, clone: "jünk:128",
    set: { soldAt: none8, boughtAt: none8, basePrice: 1000, flags, scanMask: 0,
        lcName: name.toLowerCase(), abbrev, buyOn: "", sellOn: "" },
});
export default {
    name: "gw-tribbles",
    resources: [
        junk(205, "GW Tribbles", 0x0001, "Tribs"),
        junk(206, "GW Perish", 0x0002, "Perish"),
        junk(207, "GW Plain", 0x0000, "Plain"),
        junk(208, "GW Small Tribbles", 0x0001, "STribs"),
        junk(209, "GW Small Perish", 0x0002, "SPerish"),
        junk(210, "GW Both", 0x0003, "Both"),
    ],
};
