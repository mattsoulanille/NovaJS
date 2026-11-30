#!/usr/bin/env node
// node freeocr.mjs <window-cropped recording.mp4> <knownFrame=value>...
// Reads the status bar's Free: number in every frame: the digits (window x 754-805, y 458-474) are split
// into glyphs at blank columns; glyph bitmaps are named from the known frames given (e.g. 121=3397), and
// every change of the read value is printed with frame and pts (unknown glyphs print as '?').
import { spawn, spawnSync } from "node:child_process";
const [file, ...known] = process.argv.slice(2);
const X0 = 754, X1 = 806, Y0 = 458, Y1 = 474, W = 832, H = 604, FRAME = W * H * 3;
const pts = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time",
    "-of", "csv=p=0", file], { maxBuffer: 1 << 28 }).stdout.toString().trim().split("\n").map(parseFloat);
const knownAt = new Map(known.map((k) => k.split("=")).map(([f, v]) => [Number(f), v]));
function glyphs(f) {
    const lit = (x, y) => f[3 * (y * W + x)] > 140;
    const cols = [];
    for (let x = X0; x < X1; x++) {
        let s = "";
        for (let y = Y0; y < Y1; y++) s += lit(x, y) ? "1" : "0";
        cols.push(s);
    }
    const out = [];
    let cur = [];
    for (const c of cols) {
        if (c.includes("1")) cur.push(c);
        else if (cur.length) { out.push(cur.join("|")); cur = []; }
    }
    if (cur.length) out.push(cur.join("|"));
    return out;
}
const frames = [];
let buf = Buffer.alloc(0);
const ff = spawn("ffmpeg", ["-v", "error", "-i", file, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
ff.stdout.on("data", (c) => {
    buf = buf.length ? Buffer.concat([buf, c]) : c;
    while (buf.length >= FRAME) { frames.push(glyphs(buf.subarray(0, FRAME))); buf = buf.subarray(FRAME); }
});
ff.on("close", () => {
    const table = new Map();
    for (const [f, v] of knownAt) {
        const g = frames[f];
        if (!g || g.length !== v.length) { console.error(`known frame ${f}: ${g?.length} glyphs, expected ${v.length}`); continue; }
        g.forEach((gl, i) => table.set(gl, v[i]));
    }
    let prev = null;
    frames.forEach((g, i) => {
        const v = g.map((gl) => table.get(gl) ?? "?").join("");
        if (v !== prev) { console.log(`frame ${i} pts ${pts[i]?.toFixed(3)} value ${v}`); prev = v; }
    });
});
