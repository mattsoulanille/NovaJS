// ionstock heading reader: node heading.mjs <recording.mp4> <shïpId> [--cx 318 --cy 302 --search 6] > hd.jsonl
// Per video frame: the player's sprite frame, matched at the screen centre
// against EVERY frame of the hull's stock base rlëD (all sets: the banking
// sets too), by lit-pixel SHAPE (lit = max channel > LIT), so the ion
// tint's colour does not matter. Once locked on the position, only the
// frames within --near (4) rotation steps of the last good match are tried. heading = (index mod framesPer) * 360 /
// framesPer. Output: {i, t (video s, from pts), idx, rot, hd, err, err2}.
// Run from the NovaJS worktree root (stock data in packages/nova/Nova_Data).
import { spawnSync } from "node:child_process";
import { IDSpaceHandler } from "novaparse/id_space_handler";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const [file, shipArg] = args;
const W = 832, H = 604, LIT = Number(opt("--lit", 45));
let CX = opt("--cx", 318), CY = opt("--cy", 302);
const SEARCH = opt("--search", 6);
const space = await new IDSpaceHandler("packages/nova/Nova_Data", { novaFiles: "Nova Files", novaPlugins: null }).getIDSpace();
const shan = await space.shän[`nova:${shipArg}`];
const per = shan.framesPer;
const frames = space.rlëD[`nova:${shan.images.baseImage.ID}`].frames;
// Each sprite frame: its box pixels as (dx, dy, expectLit).
const fw = frames[0].width, fh = frames[0].height;
// Big sprites: every STRIDE-th pixel each way (about 48 x 48 samples).
const STRIDE = Math.max(1, Math.round(Math.max(fw, fh) / 48));
const NEAR = opt("--near", 4);
// --ncc 1: score = 1 - the Pearson correlation of luminance over the frame's
// OPAQUE pixels (an ion tint is a blend, an affine change of the luminance,
// which the correlation ignores; for near-symmetric hulls like the Pegasus
// disc, whose lit shape hardly changes with the heading).
const NCC = opt("--ncc", 0) === 1;
const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const tmpl = frames.map((f) => {
    const px = [];
    for (let y = 0; y < fh; y += STRIDE) for (let x = 0; x < fw; x += STRIDE) {
        const i = (y * fw + x) * 4;
        const lit = f.data[i + 3] > 128 && Math.max(f.data[i], f.data[i + 1], f.data[i + 2]) > LIT;
        if (NCC) {
            if (f.data[i + 3] > 128) px.push([x - fw / 2, y - fh / 2, lum(f.data[i], f.data[i + 1], f.data[i + 2])]);
        } else px.push([x - fw / 2, y - fh / 2, lit ? 1 : 0]);
    }
    return px;
});
const pts = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file],
    { maxBuffer: 2 ** 28 }).stdout.toString().trim().split("\n").map(Number);
const raw = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vsync", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 2 ** 33 }).stdout;
const FB = W * H * 3, N = Math.floor(raw.length / FB);
const litAt = (o, x, y) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return 0;
    const p = o + 3 * (y * W + x);
    return Math.max(raw[p], raw[p + 1], raw[p + 2]) > LIT ? 1 : 0;
};
function score(o, k, ox, oy) {
    if (NCC) {
        let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
        for (const [dx, dy, l] of tmpl[k]) {
            const x = Math.round(ox + dx), y = Math.round(oy + dy);
            if (x < 0 || y < 0 || x >= W || y >= H) continue;
            const p = o + 3 * (y * W + x), v = lum(raw[p], raw[p + 1], raw[p + 2]);
            n++; sa += l; sb += v; saa += l * l; sbb += v * v; sab += l * v;
        }
        const cov = sab - sa * sb / n, va = saa - sa * sa / n, vb = sbb - sb * sb / n;
        return va > 0 && vb > 0 ? 1 - cov / Math.sqrt(va * vb) : 2;
    }
    let e = 0;
    for (const [dx, dy, l] of tmpl[k]) if (litAt(o, Math.round(ox + dx), Math.round(oy + dy)) !== l) e++;
    return e / tmpl[k].length;
}
let locked = false, prevRot = null;
const near = (k) => {
    if (!locked || prevRot === null) return true;
    const d = Math.abs((k % per) - prevRot);
    return Math.min(d, per - d) <= NEAR;
};
for (let f = 0; f < N; f++) {
    const o = f * FB;
    const s = locked ? 1 : SEARCH;
    let best = { err: 2 }, second = 2;
    for (let k = 0; k < tmpl.length; k++) {
        if (!near(k)) continue;
        let kb = 2, kx = 0, ky = 0;
        for (let dy = -s; dy <= s; dy++) for (let dx = -s; dx <= s; dx++) {
            const e = score(o, k, CX + dx, CY + dy);
            if (e < kb) { kb = e; kx = dx; ky = dy; }
        }
        if (kb < best.err) { if (best.idx !== undefined && best.idx % per !== k % per) second = Math.min(second, best.err); best = { err: kb, idx: k, dx: kx, dy: ky }; }
        else if (k % per !== best.idx % per) second = Math.min(second, kb);
    }
    if (!locked && best.err < (NCC ? 0.3 : 0.08) && f > 5) { CX += best.dx; CY += best.dy; locked = true; console.error(`locked at ${CX},${CY}`); }
    const rot = best.idx % per;
    // A poor match (the frame is covered: a planet, an explosion) does not move the search window.
    if (best.err < (NCC ? 0.5 : 0.2)) prevRot = rot;
    console.log(JSON.stringify({ i: f, t: +(pts[f] - pts[0]).toFixed(4), idx: best.idx, rot, hd: +(rot * 360 / per).toFixed(3),
        err: +best.err.toFixed(4), err2: +second.toFixed(4), dx: best.dx, dy: best.dy }));
}
