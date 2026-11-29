/**
 * Special-cargo line experiment (BUG_SPECIAL_CARGO_LINE, 2026-11-28; Matthew
 * on the Wild Geese intro from Sol: "I think it's supposed to say special
 * cargo Michaleen here"). What does the status bar's cargo pane show for a
 * mission whose cargo weighs nothing?
 *
 * Run-only plug-in (experiment pilots only; it sorts after "testkit"). Every
 * mission is a clone of the STOCK mïsn 634 "Take Michaleen to New Ireland;
 * Wild Geese 1" (CargoType 53 "*Michaleen Houge" / STR# 4002 "Michaleen",
 * CargoQty 0, PickupMode 0, DropOffMode 1, Flags2 0x0001), offered on
 * landing at Kit Port (spöb 2100, AvailLoc 3, AvailRandom 100), each gated
 * by its own bit; the OnAccept clears that bit and sets the next one, so a
 * re-landing offers the next mission.
 *
 * - mïsn 640 SC Michaleen 0t: 634's cargo fields unchanged (bit 9640).
 * - mïsn 641 SC Michaleen 1t: CargoQty 1 (bit 9641).
 * - mïsn 642 SC Passengers: CargoType 6 "*Passengers", CargoQty -1,
 *   PickupMode 0, DropOffMode 0 at Kit spöb 2101, as the stock "Ferry
 *   Passengers to <DST>" jobs (nova:201-) (bit 9642).
 * - mïsn 643 SC Food 0t: CargoType 0 "Food" (no '*'), CargoQty 0 (bit 9643).
 * - mïsn 644 SC Later 0t: Michaleen 0 t, PickupMode 1 at Kit spöb 2101 (not
 *   picked up before the shots), like stock nova:608 (bit 9644).
 *
 * - mïsn 645 / 646 (run C): 640 and 643 without Flags2 0x0001 ("don't offer
 *   without the cargo space"), bits 9645 / 9646; 647 is 640 again (b9647).
 *
 * Chains: pilot A (b9642, a FULL hold) is offered 642, then 640, then 643
 * on three landings; pilot B (b9644, 1 t free) 644, then 641; pilot C
 * (b9645, a FULL hold) 645, then 646, then 647. A bit-chained offer is not
 * asked on a re-landing in the same system (reference "AvailLoc 3 offers
 * chained by bits need a jump between them"): only each pilot's first
 * offer was seen (642, 644, 645).
 *
 * Ids: run-only overrides of stock mïsn 640-647 (Wild Geese 7a-6b, never
 * offered to these pilots); bits 9640-9647 (no stock mission uses them).
 */
const misn = (id, name, bit, next, set) => ({
    type: "mïsn", id, name, clone: "mïsn:634", override: true,
    set: {
        availStel: 2100, availLoc: 3, availRecord: 0, availRating: -1, availRandom: 100,
        availShipType: -1, availBits: `b${bit}`,
        onAccept: next ? `!b${bit} b${next}` : `!b${bit}`,
        onRefuse: "", onSuccess: "", onFailure: "", onAbort: "",
        ...set,
    },
});
export default {
    name: "sc-specialcargo",
    resources: [
        misn(640, "SC Michaleen 0t", 9640, 9643, {}),
        misn(641, "SC Michaleen 1t", 9641, null, { cargoQty: 1 }),
        misn(642, "SC Passengers", 9642, 9640, { cargoType: 6, cargoQty: -1, pickupMode: 0, dropoffMode: 0,
            travelStel: 2101 }),
        misn(643, "SC Food 0t", 9643, null, { cargoType: 0, cargoQty: 0 }),
        misn(644, "SC Later 0t", 9644, 9641, { pickupMode: 1, travelStel: 2101 }),
        misn(645, "SC Michaleen NF", 9645, 9646, { flags2: 0 }),
        misn(646, "SC Food 0t NF", 9646, 9647, { cargoType: 0, cargoQty: 0, flags2: 0 }),
        misn(647, "SC Michaleen 0t B", 9647, null, {}),
    ],
};
