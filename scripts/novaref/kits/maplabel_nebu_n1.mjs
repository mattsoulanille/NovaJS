/**
 * maplabel run-only plug-in (not part of the shared kit): does the hypergate map draw nebulae? Moves stock nëbu 129 Obatta
 * Nebula (its own 65 x 90 size and PICTs 9507-9509) over wave 27's Kit Gate N1 (sÿst 1204 at -760, -1860): XPos -790, YPos
 * -1890, so N1 lies strictly inside (wave 53's inside rule) and the explored N1 reveals it. Kit Gate N2 (-700, -1860) and
 * Kit Gate Lane (-820, -1860) stay outside. Overrides a stock resource: install only with an experiment pilot.
 */
export default {
    name: "novaref-maplabel-nebu-n1",
    resources: [
        { type: "nëbu", id: 129, clone: "nëbu:129", override: true, set: { "@0:i16": -790, "@2:i16": -1890 } },
    ],
};
