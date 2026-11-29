/**
 * Target a ship by clicking it, chosen by colour (missionescort, 2026-11-28),
 * as a scenario step
 * `{"script": "../loops/click_colour.mjs", "args": {"label": "fighter", "colour": "green"}}`.
 *
 * Tab never selects the player's own escorts or fighters (wave 9), but a
 * click on a ship does. One window shot `<label>-scan`; the largest blob of
 * `colour` in the play area (x < 636) is clicked at its own pixel nearest
 * its centroid, the mouse parked, and `<label>-click` shot after
 * `settleMs` (target panel). Up to `tries` rounds (default 3) until a blob
 * is found.
 *
 * Colours: "green" (the kit's green discs, Kit Bay Disc), "bright" (any
 * bright pixel that is not green-disc), both away from the player at the
 * centre (`exclude` px, default 14). `pick: "nearest"` clicks the blob
 * nearest the player instead of the largest (a formation slot beside the
 * player rather than a station further out).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { components } from "../analysis/brackets.mjs";

const { PNG } = createRequire(import.meta.url)("pngjs");
const CX = 318, CY = 302, PLAY_W = 636;

const isGreen = (r, g, b) => g > 200 && r < 90 && b < 90;
const isBright = (r, g, b) => r + g + b >= 150 && !isGreen(r, g, b);

export function colourBlobs(png, colour, { minN = 40, exclude = 14, reach = 2 } = {}) {
    const test = colour === "green" ? isGreen : isBright;
    const H = Math.min(png.height, 604);
    const mask = new Uint8Array(PLAY_W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < PLAY_W; x++) {
        if ((x - CX) ** 2 + (y - CY) ** 2 <= exclude * exclude) continue;
        const i = (y * png.width + x) * 4;
        if (test(png.data[i], png.data[i + 1], png.data[i + 2])) mask[y * PLAY_W + x] = 1;
    }
    const out = [];
    for (const c of components(mask, PLAY_W, H, reach)) {
        if (c.n < minN) continue;
        let best = null, bd = Infinity;
        for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
            if (!mask[y * PLAY_W + x]) continue;
            const d = (x - c.cx) ** 2 + (y - c.cy) ** 2;
            if (d < bd) { bd = d; best = [x, y]; }
        }
        out.push({ x: best[0], y: best[1], n: c.n, bbox: [c.x0, c.y0, c.x1, c.y1] });
    }
    return out.sort((a, b) => b.n - a.n);
}

export default async function clickColour(api, args = {}) {
    const label = args.label ?? "click";
    const tries = args.tries ?? 3;
    for (let t = 0; t < tries; t++) {
        const r = await api.step({ shot: `${label}-scan${t}`, window: true });
        const blobs = colourBlobs(PNG.sync.read(fs.readFileSync(r.path)), args.colour ?? "green", args);
        api.log({ label, t, blobs: blobs.slice(0, 6) });
        if (blobs.length) {
            const d2 = (b) => (b.x - CX) ** 2 + (b.y - CY) ** 2;
            const b = args.pick === "nearest"
                ? blobs.reduce((a, c) => (d2(c) < d2(a) ? c : a)) : blobs[0];
            await api.step({ click: [b.x, b.y], win: true });
            await api.step({ move: true });
            await api.step({ wait: args.settleMs ?? 700 });
            await api.step({ shot: `${label}-click`, window: true });
            return { ok: true, clicked: b, blobs: blobs.length };
        }
        await api.step({ wait: 1500 });
    }
    return { ok: false, error: "no blob of that colour" };
}
