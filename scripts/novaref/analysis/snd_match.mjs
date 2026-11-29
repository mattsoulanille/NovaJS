#!/usr/bin/env node
/**
 * Finds which `snd ` resources play in a recording with sound (`record start
 * --audio`), and when: a normalized cross-correlation of every decoded snd
 * against the recording's audio.
 *
 *   node scripts/novaref/analysis/snd_match.mjs <recording.mp4|.wav> \
 *       [--ids 128,129,...] [--min 0.6] [--from s] [--to s] [--rate 11025] \
 *       [--data "packages/nova/Nova_Data/Nova Files/Nova Sounds.ndat"] \
 *       [--extra plugin-file ...] [--head S] [--events recording.events.json]
 *
 * --ids     only these snd ids (default: every snd in the data file(s))
 * --min     report matches whose NCC is at least this (default 0.6; a clean
 *           single sound over silence scores > 0.95, one mixed with engine
 *           noise or another sound scores lower)
 * --from/--to  seconds of the recording's audio to search
 * --head    compare only each snd's first S seconds (escortsounds: a played
 *           voice matched 0.5-0.7 over its first 0.6 s but much less over
 *           its whole length, so --head 0.6 identifies speech reliably)
 * --rate    analysis rate; the snds are 11127 / 22050 Hz, so 11025 keeps
 *           their whole band at a quarter of the work of 44100
 * --events  the run's recording.events.json: each match then names the
 *           last input event before it (key, video_t, gap in ms)
 *
 * Times are in the VIDEO's clock (video_t, like recording.events.json): the
 * audio is decoded through aresample=async, which pads its start offset and
 * any dropped capture buffers with silence.
 *
 * Prints one JSON object: {matches: [{id, name, t, ncc, gain, event?}], ...}
 * sorted by time. Needs the repo's novaparse dist (scripts/setup_worktree.sh)
 * and ffmpeg/ffprobe on the MacBook.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Linear-interpolation resample of a float signal (good enough to correlate). */
export function resampleLinear(x, from, to) {
    if (from === to) return Float64Array.from(x);
    const n = Math.max(1, Math.floor(x.length * to / from));
    const out = new Float64Array(n);
    const step = from / to;
    for (let i = 0; i < n; i++) {
        const p = i * step, j = Math.floor(p), f = p - j;
        const a = x[j] ?? 0, b = x[j + 1] ?? a;
        out[i] = a + (b - a) * f;
    }
    return out;
}

/** In-place iterative radix-2 complex FFT (re, im of a power-of-two length). */
export function fft(re, im, inverse = false) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            [re[i], re[j]] = [re[j], re[i]];
            [im[i], im[j]] = [im[j], im[i]];
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (inverse ? 2 : -2) * Math.PI / len;
        const wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k, b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr; im[b] = im[a] - ti;
                re[a] += tr; im[a] += ti;
                const ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr; cr = ncr;
            }
        }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** The recording's spectrum, computed once and reused for every snd. */
export function prepareSignal(x) {
    let n = 1;
    while (n < x.length) n <<= 1;
    n <<= 1; // room for the template without wrap-around
    const re = new Float64Array(n), im = new Float64Array(n);
    re.set(x);
    fft(re, im);
    const cum = new Float64Array(x.length + 1); // running energy for the NCC denominator
    for (let i = 0; i < x.length; i++) cum[i + 1] = cum[i] + x[i] * x[i];
    return { x, n, re, im, cum };
}

/**
 * Normalized cross-correlation of template `s` against the prepared signal:
 * ncc[t] = <x[t..t+m), s> / (|s| |x[t..t+m)|), for t in [0, len - m].
 * Also the least-squares gain (x ~ gain * s) at each t.
 */
export function ncc(sig, s) {
    const { x, n, re, im, cum } = sig;
    const m = s.length;
    if (m > x.length) return { ncc: new Float64Array(0), gain: new Float64Array(0) };
    let sn = 0;
    for (const v of s) sn += v * v;
    const sr = new Float64Array(n), si = new Float64Array(n);
    // Correlation = conv with the reversed template.
    for (let k = 0; k < m; k++) sr[k] = s[m - 1 - k];
    fft(sr, si);
    for (let i = 0; i < n; i++) {
        const a = re[i], b = im[i], c = sr[i], d = si[i];
        sr[i] = a * c - b * d;
        si[i] = a * d + b * c;
    }
    fft(sr, si, true);
    const len = x.length - m + 1;
    const out = new Float64Array(len), gain = new Float64Array(len);
    const sNorm = Math.sqrt(sn) || 1;
    for (let t = 0; t < len; t++) {
        const dot = sr[t + m - 1];
        const e = cum[t + m] - cum[t];
        out[t] = e > 1e-12 ? dot / (sNorm * Math.sqrt(e)) : 0;
        gain[t] = dot / (sn || 1);
    }
    return { ncc: out, gain };
}

/** Local maxima of `v` at least `min`, at least `sep` samples apart (strongest first wins). */
export function peaks(v, min, sep) {
    const cand = [];
    for (let i = 0; i < v.length; i++) {
        if (v[i] >= min && (i === 0 || v[i] >= v[i - 1]) && (i === v.length - 1 || v[i] >= v[i + 1])) cand.push(i);
    }
    cand.sort((a, b) => v[b] - v[a]);
    const taken = [];
    for (const i of cand) if (taken.every((j) => Math.abs(i - j) >= sep)) taken.push(i);
    return taken.sort((a, b) => a - b);
}

/**
 * Every place each template plays in `x` (rate `rate`): [{id, t, ncc, gain}].
 * A template must be at least 20 ms long. Two matches of one sound are at
 * least half its length apart.
 */
export function matchSounds(x, rate, templates, { min = 0.6 } = {}) {
    const sig = prepareSignal(x);
    const out = [];
    for (const { id, samples } of templates) {
        if (samples.length < rate * 0.02) continue;
        const { ncc: v, gain } = ncc(sig, samples);
        for (const i of peaks(v, min, Math.max(1, Math.floor(samples.length / 2)))) {
            out.push({ id, t: i / rate, ncc: Number(v[i].toFixed(3)), gain: Number(gain[i].toFixed(3)) });
        }
    }
    return out.sort((a, b) => a.t - b.t || b.ncc - a.ncc);
}

/**
 * A float mono copy of a recording's audio at `rate`, on the video's clock.
 * `aresample=async=1:min_hard_comp=0.005:first_pts=0` pads the start offset and every
 * dropped capture buffer with silence, so sample i is at time i / rate (the
 * old Mac's capture still drops a few percent of its 10.7 ms buffers; decoded
 * raw, those gaps would pull every later sound early).
 */
function decodeAudio(file, rate, from, to) {
    const start = from ?? 0;
    const args = ["-v", "error", ...(from != null ? ["-ss", String(from)] : []), ...(to != null ? ["-to", String(to)] : []),
        "-i", file, "-vn", "-af", "aresample=async=1:min_hard_comp=0.005:first_pts=0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"];
    const r = spawnSync("ffmpeg", args, { maxBuffer: 1 << 30 });
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
    const f = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength >> 2);
    return { x: Float64Array.from(f), start };
}

async function loadSnds(files) {
    const { readNovaFile } = await import("novaparse/read_nova_file");
    const { getEmptyNovaResources } = await import("novaparse/resource_parsers/resource_holder_base");
    const res = getEmptyNovaResources();
    for (const f of files) await readNovaFile(f, res);
    return res["snd "];
}

async function main(argv) {
    const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv.splice(i, 2)[1] : def; };
    const ids = opt("--ids")?.split(",").map(Number);
    const min = Number(opt("--min", "0.6"));
    const fromArg = opt("--from"), toArg = opt("--to");
    const from = fromArg != null ? Number(fromArg) : null;
    const to = toArg != null ? Number(toArg) : null;
    const rate = Number(opt("--rate", "11025"));
    const headArg = opt("--head");
    const head = headArg != null ? Math.round(Number(headArg) * rate) : Infinity;
    const data = opt("--data", path.join(ROOT, "packages/nova/Nova_Data/Nova Files/Nova Sounds.ndat"));
    const eventsFile = opt("--events");
    const extra = [];
    for (let e; (e = opt("--extra")) != null;) extra.push(e);
    const file = argv[0];
    if (!file) throw new Error("usage: snd_match.mjs <recording> [--ids a,b] [--min 0.6] [--from s] [--to s] [--events f]");
    const { x, start } = decodeAudio(file, rate, from, to);
    const snds = await loadSnds([data, ...extra]);
    const templates = [];
    for (const [id, r] of Object.entries(snds)) {
        if (ids && !ids.includes(Number(id))) continue;
        let snd;
        try { snd = r.sound; } catch { continue; }
        templates.push({ id: Number(id), name: r.name, samples: resampleLinear(snd.samples, snd.rate, rate).slice(0, head) });
    }
    const names = Object.fromEntries(templates.map((t) => [t.id, t.name]));
    const events = eventsFile ? JSON.parse(fs.readFileSync(eventsFile, "utf8")).events ?? [] : null;
    const matches = matchSounds(x, rate, templates, { min }).map((m) => {
        const t = Number((m.t + start).toFixed(3));
        const out = { id: m.id, name: names[m.id], t, ncc: m.ncc, gain: m.gain };
        if (events) {
            const before = events.filter((e) => e.video_t != null && e.video_t <= t).at(-1);
            if (before) out.event = { kind: before.kind, what: before.what, video_t: before.video_t, gap_ms: Math.round((t - before.video_t) * 1000) };
        }
        return out;
    });
    return { ok: true, file: path.resolve(file), rate, audio_start: start, seconds: Number((x.length / rate).toFixed(2)),
        searched: templates.length, min, matches };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    main(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r)), (e) => {
        console.log(JSON.stringify({ ok: false, error: e.message }));
        process.exitCode = 1;
    });
}
