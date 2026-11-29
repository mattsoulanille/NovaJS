/**
 * Click the disc hull of one colour in the play area (escortcloak,
 * 2026-11-28: target one of the player's own escorts, which Tab skips, by
 * where it actually is rather than by a slot guessed in advance). Run as
 * `{"script": "../loops/click_disc.mjs", "args": {"colour": "magenta"}}`.
 *
 *  - `args.colour`: a key of tab_to.mjs's COLOUR_TESTS (full-brightness
 *    discs only: an escort that is already cloaked is too dim).
 *  - takes a window shot, clicks the centroid of that colour's pixels in
 *    the play area (x < 636) when at least `args.minN` (default 60) are
 *    found, then a second shot.
 *
 * Returns {ok, found, at, n, shot}.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { COLOUR_TESTS } from "./tab_to.mjs";

const { PNG } = createRequire(import.meta.url)("pngjs");

export default async function clickDisc(api, args = {}) {
    const colour = args.colour ?? "magenta";
    const test = COLOUR_TESTS[colour];
    if (!test) throw new Error(`unknown colour ${colour}`);
    const label = args.label ?? `click-${colour}`;
    const r = await api.step({ shot: `${label}-before`, window: true });
    const png = PNG.sync.read(fs.readFileSync(r.path));
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < Math.min(636, png.width); x++) {
            const i = (y * png.width + x) * 4;
            if (test(png.data[i], png.data[i + 1], png.data[i + 2])) {
                n++; sx += x; sy += y;
            }
        }
    }
    if (n < (args.minN ?? 60)) {
        api.log({ colour, n, found: false });
        return { ok: true, found: false, n, shot: r.path };
    }
    const at = [Math.round(sx / n), Math.round(sy / n)];
    await api.step({ click: at, win: true });
    const after = await api.step({ shot: `${label}-after`, window: true });
    api.log({ colour, n, at, found: true });
    return { ok: true, found: true, at, n, shot: after.path };
}
