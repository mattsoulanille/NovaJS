#!/usr/bin/env node
/**
 * Which short UI sound (or pair of sounds played together) is a burst in a
 * recording with sound? gateapproach (2026-11-30): snd_match.mjs scored the
 * gate's `l` burst only 0.3-0.4 against every beep, because its 11025 Hz
 * analysis rate folds Beep2's (snd 151) 5.1 / 6.0 kHz tones around the
 * 5.5 kHz Nyquist limit, and even at 44.1 kHz the waveform NCC of these
 * 0.04-0.2 s beeps stays low (the Mac's playback resampling of the 11127 Hz
 * snds shifts their phase). So this compares POWER SPECTRA: each burst's
 * (Hann window over --len seconds from its onset) against every single
 * candidate's and every pair's (the sum of the two power spectra), by
 * cosine similarity of the log-free power from 300 Hz to 10 kHz in 50 Hz
 * bands, and prints the best, first. A burst is a candidate when one
 * candidate scores well above the rest; a pair winning by a small margin
 * over its larger member is not evidence of the other.
 *
 *   node scripts/novaref/analysis/beep_id.mjs <recording> --at t1,t2,...
 *        [--ids 150,151,152,153,154] [--len 0.12]
 *
 * --at   burst onsets in the VIDEO's clock (from an RMS envelope)
 * Prints one JSON line per burst: {at, best: [{ids, sim}]}.
 * Needs the repo's novaparse dist (scripts/setup_worktree.sh) and ffmpeg.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { fft, resampleLinear } from "./snd_match.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv.splice(i, 2)[1] : def; };
const at = opt("--at", "").split(",").filter(Boolean).map(Number);
const ids = opt("--ids", "150,151,152,153,154").split(",").map(Number);
const len = Number(opt("--len", "0.12"));
const rate = 44100;
const file = argv[0];
if (!file || !at.length) throw new Error("usage: beep_id.mjs <recording> --at t1,t2 [--ids a,b] [--len s]");

const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-af", "aresample=async=1:min_hard_comp=0.005:first_pts=0",
    "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
const x = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength >> 2);

/** Power in 50 Hz bands from 300 Hz to 10 kHz of a Hann-windowed segment. */
function bands(seg) {
    const n = 8192;
    const re = new Float64Array(n), im = new Float64Array(n);
    const m = Math.min(n, seg.length);
    for (let i = 0; i < m; i++) re[i] = seg[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / m));
    fft(re, im);
    const out = new Float64Array(194);
    for (let k = 1; k < n / 2; k++) {
        const hz = k * rate / n;
        const b = Math.floor((hz - 300) / 50);
        if (b >= 0 && b < out.length) out[b] += re[k] * re[k] + im[k] * im[k];
    }
    return out;
}
const cos = (a, b) => { let d = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return aa && bb ? d / Math.sqrt(aa * bb) : 0; };
const norm = (a) => { const s = a.reduce((p, v) => p + v, 0) || 1; return a.map((v) => v / s); };

const { readNovaFile } = await import("novaparse/read_nova_file");
const { getEmptyNovaResources } = await import("novaparse/resource_parsers/resource_holder_base");
const res = getEmptyNovaResources();
await readNovaFile(path.join(ROOT, "packages/nova/Nova_Data/Nova Files/Nova Sounds.ndat"), res);
const cands = [];
const single = new Map();
for (const id of ids) {
    const snd = res["snd "][id]?.sound;
    if (!snd) continue;
    const s = resampleLinear(snd.samples, snd.rate, rate);
    single.set(String(id), norm(bands(s.slice(0, Math.round(len * rate)))));
}
for (const [k, v] of single) cands.push([k, v]);
const keys = [...single.keys()];
for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    cands.push([`${keys[i]}+${keys[j]}`, single.get(keys[i]).map((v, b) => v + single.get(keys[j])[b])]);
}
for (const t of at) {
    const seg = x.slice(Math.round(t * rate), Math.round((t + len) * rate));
    const p = bands(seg);
    const out = cands.map(([ids, c]) => ({ ids, sim: +cos(p, c).toFixed(3) })).sort((a, b) => b.sim - a.sim);
    console.log(JSON.stringify({ at: t, best: out.slice(0, 5) }));
}
