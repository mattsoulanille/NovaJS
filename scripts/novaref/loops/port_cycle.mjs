/**
 * Land on the nearest stellar and leave again, reading every dialog on the
 * way (missionescort, 2026-11-28), as a scenario step
 * `{"script": "../loops/port_cycle.mjs", "args": {"label": "d2"}}`.
 *
 *  1. `l wait 1500 l wait 9000` (the ship must already sit in the landing
 *     window, e.g. on the port it took off from), shot `<label>-landed`; one
 *     retry when the spaceport's Leave button is not up.
 *  2. While the Leave button (window ~650, 512) is up, press Return (it
 *     accepts an AvailLoc-3 offer, dismisses a mission dialog, or presses
 *     Leave) and shoot `<label>-rN`, at most `maxReturns` (default 4) times.
 *     `args.land: false` skips step 1 (already landed).
 *
 * Returns {ok, returns, left}. `left` is false when the Leave button was
 * still up after the last Return.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { redShare } from "./hail_probe.mjs";

const { PNG } = createRequire(import.meta.url)("pngjs");

export function leaveUp(png) {
    return redShare(png, 600, 508, 700, 516) > 0.3;
}

export default async function portCycle(api, args = {}) {
    const label = args.label ?? "port";
    const shot = async (l) => {
        const r = await api.step({ shot: l, window: true });
        return PNG.sync.read(fs.readFileSync(r.path));
    };
    let png;
    if (args.land !== false) {
        await api.step({ keys: "l wait 1500 l wait 9000" });
        await api.step({ move: true });
        png = await shot(`${label}-landed`);
        if (!leaveUp(png)) {
            await api.step({ keys: "l wait 1500 l wait 9000" });
            png = await shot(`${label}-landed2`);
        }
    } else {
        png = await shot(`${label}-port`);
    }
    if (!leaveUp(png)) return { ok: false, error: "never landed", returns: 0, left: false };
    const max = args.maxReturns ?? 4;
    let n = 0;
    while (leaveUp(png) && n < max) {
        n++;
        await api.step({ keys: `Return wait ${args.returnWaitMs ?? 3000}` });
        png = await shot(`${label}-r${n}`);
    }
    api.log({ label, returns: n, left: !leaveUp(png) });
    return { ok: !leaveUp(png), returns: n, left: !leaveUp(png) };
}
