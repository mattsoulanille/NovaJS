/**
 * Wave 56 (2026-12-20), item E (Forgejo #417): how often does a stellar
 * without spöb Flags2 0x0010 repeat its landing sound (CustSndID)? Run-only:
 * the kit's spöb 2045 Kit Sub Port with CustSndID W56_SND (a stock snd id)
 * and Flags2 0. The port has an outfitter, so a visit can also sit in a venue.
 */
import { kit } from "./w55_lib.mjs";

const SND = Number(process.env.W56_SND ?? 151);
const port = kit("spöb", 2045);
export default {
    name: `w56-landsnd-${SND}`,
    resources: [{ ...port, set: { ...port.set, custSnd: SND, flags2: 0, flags: 0x47 } }],
};
