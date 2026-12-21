#!/usr/bin/env node
/**
 * Where, how fast and how much of one `snd ` resource plays in a recording
 * with sound (`record start --audio`): a playback-RATE scan plus a TIME-WARP
 * fit (jumpsnd 2026-12-03, rebuilt 2026-12-20 for jumpsnd2x).
 *
 *   node scripts/novaref/analysis/snd_timewarp.mjs <recording.mp4> --id 128 \
 *       --at 18.02,30.1,... [--before 0.3] [--after 8] [--kmin 0.5] [--kmax 5] \
 *       [--piece 0.15] [--min 0.85] [--rate 11025] [--data Nova Sounds.ndat]
 *
 * For each time in --at (video seconds, e.g. each `j` press), the window
 * [t - before, t + after] is searched:
 * 1. Rate scan: the snd resampled as if played k times faster (pitch and
 *    speed together, as the Sound Manager's rate does), its loudest
 *    `--scan` seconds (default the whole sound) correlated against the
 *    window, for k in [kmin, kmax] (0.02 steps, then 0.002 around the best).
 * 2. Time warp: the sound, played at the best k, cut into `--piece` second
 *    pieces of SOUND time; each piece is located in the window (its NCC
 *    peak). The pieces at NCC >= min are fitted with a straight line,
 *    t = start + s / k_fit: k_fit is the rate, start is where sound time 0
 *    would have played, `first_s`/`last_s` are the earliest and latest
 *    sound times heard, `end_t` = start + length / k_fit is where the whole
 *    sound would have ended.
 *
 * Times are video times (the audio is decoded through aresample=async onto
 * the video's clock; novaref README "Audio"). A `.f32` file is read as raw
 * mono 22,050 Hz float (packages/nova/scripts/jump_sound_browser.mjs's
 * capture). Prints one JSON object.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ncc, prepareSignal, resampleLinear } from "./snd_match.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function decodeAudio(file, rate) {
    // A raw capture (jump_sound_browser.mjs's OUT/<run>.f32: mono 22050 Hz).
    const input = file.endsWith(".f32") ? ["-f", "f32le", "-ar", "22050", "-ac", "1", "-i", file] : ["-i", file];
    const args = ["-v", "error", ...input, "-vn", "-af", "aresample=async=1:min_hard_comp=0.005:first_pts=0",
        "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"];
    const r = spawnSync("ffmpeg", args, { maxBuffer: 1 << 30 });
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
    return Float64Array.from(new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength >> 2));
}

export async function loadSnd(id, data) {
    const { readNovaFile } = await import("novaparse/read_nova_file");
    const { getEmptyNovaResources } = await import("novaparse/resource_parsers/resource_holder_base");
    const res = getEmptyNovaResources();
    await readNovaFile(data, res);
    const r = res["snd "][id];
    if (!r) throw new Error(`no snd ${id} in ${data}`);
    return { name: r.name, ...r.sound };
}

/** The snd played k times faster, at the analysis rate. */
const played = (snd, k, rate) => resampleLinear(snd.samples, snd.rate * k, rate);

function bestPeak(v) {
    let bi = 0;
    for (let i = 1; i < v.length; i++) if (v[i] > v[bi]) bi = i;
    return bi;
}

export function scanRate(sig, snd, rate, { kmin, kmax, scanFrom = 0, scanTo = Infinity }) {
    const tryK = (k) => {
        const full = played(snd, k, rate);
        const a = Math.floor(scanFrom * snd.rate / (snd.rate * k) * rate);
        const b = Math.min(full.length, Math.floor(Math.min(scanTo, snd.samples.length / snd.rate) / k * rate));
        const tpl = full.slice(a, b);
        if (tpl.length < rate * 0.05) return { k, ncc: 0, i: 0 };
        const { ncc: v } = ncc(sig, tpl);
        const i = bestPeak(v);
        return { k, ncc: v[i] ?? 0, i: i - a };
    };
    let best = { ncc: -1 };
    for (let k = kmin; k <= kmax + 1e-9; k += 0.02) { const r = tryK(k); if (r.ncc > best.ncc) best = r; }
    const c = best.k;
    for (let k = c - 0.02; k <= c + 0.02 + 1e-9; k += 0.002) { const r = tryK(k); if (r.ncc > best.ncc) best = r; }
    return best;
}

export function timeWarp(sig, snd, rate, k, { piece = 0.15, min = 0.85 }) {
    const len = snd.samples.length / snd.rate;
    const full = played(snd, k, rate);
    const pts = [];
    const all = [];
    for (let s = 0; s + piece <= len + 1e-9; s += piece) {
        const a = Math.floor(s / k * rate), b = Math.floor((s + piece) / k * rate);
        const tpl = full.slice(a, b);
        let e = 0;
        for (const v of tpl) e += v * v;
        if (tpl.length < 16 || e < 1e-9) continue;
        const { ncc: v } = ncc(sig, tpl);
        const i = bestPeak(v);
        const rec = { s: Number(s.toFixed(3)), t: i / rate, ncc: Number((v[i] ?? 0).toFixed(3)) };
        all.push(rec);
        if (rec.ncc >= min) pts.push(rec);
    }
    // Robust line t = c + s * m: fit, drop points > 40 ms off, refit.
    const fit = (p) => {
        const n = p.length;
        if (n < 2) return null;
        let sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (const { s, t } of p) { sx += s; sy += t; sxx += s * s; sxy += s * t; }
        const m = (n * sxy - sx * sy) / (n * sxx - sx * sx);
        return { m, c: (sy - m * sx) / n };
    };
    let f = fit(pts);
    let inl = pts;
    for (let it = 0; it < 3 && f; it++) {
        inl = pts.filter(({ s, t }) => Math.abs(t - (f.c + f.m * s)) < 0.04);
        const g = fit(inl);
        if (!g) break;
        f = g;
    }
    if (!f || inl.length < 3) return { pieces: inl.length, all };
    const resid = Math.max(...inl.map(({ s, t }) => Math.abs(t - (f.c + f.m * s))));
    return {
        k_fit: Number((1 / f.m).toFixed(4)), start: f.c, pieces: inl.length,
        first_s: Math.min(...inl.map((p) => p.s)), last_s: Math.max(...inl.map((p) => p.s)) + piece,
        end_t: f.c + f.m * len, resid_ms: Math.round(resid * 1000),
        min_ncc: Math.min(...inl.map((p) => p.ncc)), all,
    };
}

async function main(argv) {
    const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv.splice(i, 2)[1] : def; };
    const id = Number(opt("--id"));
    const at = (opt("--at") ?? "").split(",").filter(Boolean).map(Number);
    const before = Number(opt("--before", "0.3")), after = Number(opt("--after", "8"));
    const kmin = Number(opt("--kmin", "0.5")), kmax = Number(opt("--kmax", "5"));
    const piece = Number(opt("--piece", "0.15")), min = Number(opt("--min", "0.85"));
    const rate = Number(opt("--rate", "11025"));
    const scanFrom = Number(opt("--scan-from", "0")), scanTo = Number(opt("--scan-to", "Infinity"));
    const fixedK = opt("--k");
    const verbose = argv.includes("--pieces");
    const data = opt("--data", path.join(ROOT, "packages/nova/Nova_Data/Nova Files/Nova Sounds.ndat"));
    const file = argv.find((a) => !a.startsWith("--"));
    if (!file || !id || !at.length) throw new Error("usage: snd_timewarp.mjs <recording> --id N --at t1,t2,...");
    const snd = await loadSnd(id, data);
    const x = decodeAudio(file, rate);
    const out = [];
    for (const t0 of at) {
        const a = Math.max(0, Math.floor((t0 - before) * rate)), b = Math.min(x.length, Math.floor((t0 + after) * rate));
        const sig = prepareSignal(x.subarray(a, b));
        const scan = fixedK ? { k: Number(fixedK), ncc: null } : scanRate(sig, snd, rate, { kmin, kmax, scanFrom, scanTo });
        const w = timeWarp(sig, snd, rate, scan.k, { piece, min });
        const base = a / rate;
        const r = { at: t0, scan_k: Number(scan.k.toFixed(3)), scan_ncc: scan.ncc == null ? null : Number(scan.ncc.toFixed(3)), pieces: w.pieces };
        if (w.k_fit) {
            Object.assign(r, { k_fit: w.k_fit, start_t: Number((base + w.start).toFixed(3)), start_after_ms: Math.round((base + w.start - t0) * 1000),
                first_s: Number(w.first_s.toFixed(2)), last_s: Number(w.last_s.toFixed(2)),
                first_heard_t: Number((base + w.start + w.first_s / w.k_fit).toFixed(3)),
                last_heard_t: Number((base + w.start + w.last_s / w.k_fit).toFixed(3)),
                end_t: Number((base + w.end_t).toFixed(3)), resid_ms: w.resid_ms, min_ncc: w.min_ncc });
        }
        if (verbose) r.all = w.all.map((p) => ({ s: p.s, t: Number((base + p.t).toFixed(3)), ncc: p.ncc }));
        out.push(r);
    }
    return { ok: true, file: path.resolve(file), id, name: snd.name, length_s: Number((snd.samples.length / snd.rate).toFixed(3)), rate, results: out };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    main(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r)), (e) => {
        console.log(JSON.stringify({ ok: false, error: e.message }));
        process.exitCode = 1;
    });
}
