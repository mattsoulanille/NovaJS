/**
 * Stack the same window rect of several shots into one PNG (one row per
 * shot), to read a dialog's well across a run at a glance (missionescort,
 * 2026-11-28):
 *
 *   node analysis/crop_stack.mjs out.png x,y,w,h shot1.png shot2.png ...
 */
import fs from "node:fs";
import { createRequire } from "node:module";

const { PNG } = createRequire(import.meta.url)("pngjs");
const [out, rect, ...files] = process.argv.slice(2);
const [x, y, w, h] = rect.split(",").map(Number);
const gap = 2;
const dst = new PNG({ width: w, height: files.length * (h + gap) });
dst.data.fill(80);
files.forEach((f, k) => {
    const src = PNG.sync.read(fs.readFileSync(f));
    PNG.bitblt(src, dst, x, y, w, h, 0, k * (h + gap));
});
fs.writeFileSync(out, PNG.sync.write(dst));
