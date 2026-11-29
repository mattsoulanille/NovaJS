/**
 * Hail the current target and read every answer the box offers (missionescort,
 * 2026-11-28), as a scenario step
 * `{"script": "../loops/hail_probe.mjs", "args": {"label": "h1"}}`.
 *
 *  1. `y` (hail), then a window shot `<label>-hail`.
 *  2. Which box opened, read off the shot:
 *     - the ESCORT box (hail_escort.png: Upgrade / Sell / Release / Close
 *       Channel) has its Close Channel button at window (306, 411);
 *     - the ordinary COMM box (Greetings / Request Assistance / Close
 *       Channel, wave 11's mission escort) ends above y 408, its buttons at
 *       (309, 333), (309, 361) and (309, 389);
 *     - neither: no box (a status-line answer such as "No response.").
 *  3. Comm box: Greetings, shot `<label>-greet`; Request Assistance, shot
 *     `<label>-assist` (and `<label>-assist2` 1.5 s later), Close Channel.
 *     Escort box: Close Channel only (Release / Sell are never pressed).
 *  4. A shot `<label>-closed` (the status line after the channel closes).
 *
 * Returns {ok, box: "comm" | "escort" | "none"}.
 */
import fs from "node:fs";
import { createRequire } from "node:module";

const { PNG } = createRequire(import.meta.url)("pngjs");

/** Share of red-button pixels (R > 110, G and B < 70) in a window rect. */
export function redShare(png, x0, y0, x1, y1) {
    let red = 0, all = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = (y * png.width + x) * 4;
        const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
        all++;
        if (r > 110 && g < 70 && b < 70) red++;
    }
    return red / all;
}

/** "escort" | "comm" | "none" for a window shot of an open (or no) hail box. */
export function hailBox(png) {
    // Button faces: sample left of the centred caption.
    if (redShare(png, 245, 406, 270, 415) > 0.3) return "escort";
    if (redShare(png, 245, 384, 270, 393) > 0.3 && redShare(png, 245, 328, 270, 337) > 0.3) return "comm";
    return "none";
}

export default async function hailProbe(api, args = {}) {
    const label = args.label ?? "hail";
    const shot = async (l) => {
        const r = await api.step({ shot: l, window: true });
        return PNG.sync.read(fs.readFileSync(r.path));
    };
    await api.step({ keys: `y wait ${args.hailWaitMs ?? 1500}` });
    await api.step({ move: true });
    const box = hailBox(await shot(`${label}-hail`));
    api.log({ label, box });
    if (box === "comm") {
        await api.step({ click: [309, 333], win: true });
        await api.step({ move: true });
        await api.step({ wait: 1000 });
        await shot(`${label}-greet`);
        await api.step({ click: [309, 361], win: true });
        await api.step({ move: true });
        await api.step({ wait: 1000 });
        await shot(`${label}-assist`);
        await api.step({ wait: 1500 });
        await shot(`${label}-assist2`);
        await api.step({ click: [309, 389], win: true });
    } else if (box === "escort") {
        await api.step({ click: [306, 411], win: true });
    }
    await api.step({ move: true });
    await api.step({ wait: 600 });
    await shot(`${label}-closed`);
    return { ok: true, box };
}
