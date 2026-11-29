/**
 * Radar dots per frame, relative to the player's own dot at the radar's
 * centre (missionescort, 2026-11-28): for following an escort or a stellar
 * across a jump when it is off the play area.
 *
 *   node analysis/radar_dots.mjs <t0 seconds> <fps> frame1.png frame2.png ...
 *
 * The radar is window x 646-826, y 8-186 (its centre, the player, near
 * (736, 97)); a dot is any pixel with a channel above 100. Prints one line
 * per frame: t and the dots as dx,dy in radar pixels (about 31.5 world px
 * each, wave 46), grouped into blobs.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { components } from "./brackets.mjs";

const { PNG } = createRequire(import.meta.url)("pngjs");
const [t0, fps, ...files] = process.argv.slice(2);
const X0 = 648, Y0 = 10, W = 176, H = 174;
files.forEach((f, k) => {
    const png = PNG.sync.read(fs.readFileSync(f));
    const mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = ((Y0 + y) * png.width + X0 + x) * 4;
        if (Math.max(png.data[i], png.data[i + 1], png.data[i + 2]) > 100) mask[y * W + x] = 1;
    }
    const blobs = components(mask, W, H, 1).map((c) => ({ x: c.cx + X0, y: c.cy + Y0, n: c.n }));
    // The player's own dot: the blob nearest the radar centre.
    const cx = X0 + W / 2, cy = Y0 + H / 2;
    const me = blobs.reduce((a, b) => (a && Math.hypot(a.x - cx, a.y - cy) < Math.hypot(b.x - cx, b.y - cy) ? a : b), null);
    const rel = blobs.filter((b) => b !== me).map((b) => `${Math.round(b.x - me.x)},${Math.round(b.y - me.y)}(${b.n})`);
    console.log((Number(t0) + k / Number(fps)).toFixed(2), me ? `me@${Math.round(me.x)},${Math.round(me.y)}` : "no-me", rel.join(" "));
});
