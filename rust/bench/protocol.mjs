// The benchmark protocol, shared by every JS-hosted engine (TS engine in Node
// and in Chrome's worker, wasm in Node and in Chrome's worker). The native
// Rust bench (bench/native/src/main.rs) mirrors it step for step; keep the
// two in sync. See bench/README.md for the method.
//
// An engine is driven through an ADAPTER:
//   snapshot(slot) / restore(slot)   the engine's real snapshot/restore
//   apply(t)                         recorded inputs frames[t] (before step t+1)
//   step()                           one simulation tick
//   ringSnapshot()                   snapshot into the next slot of a rollback ring
//   ringSlot(s), ringStart()         ... into slot s; the next one is slot 0
//   display()                        the per-tick output a renderer needs
//                                    (wasm: display_state() copied out of
//                                    linear memory; TS and native: none)
//   trace(tick) -> string            the parity trace line (never timed)
//
// Snapshot slots: 0 genesis, 1..POINTS rollback points, 16+j the restore
// partner of point 1 at depth KS[j], 15 scratch, RING_BASE.. the rollback
// ring (RING_SIZE slots, the game's ROLLBACK_HISTORY_CAPACITY).

export const SLOT_GENESIS = 0;
export const SLOT_SCRATCH = 15;
export const SLOT_PARTNER = 16;
export const RING_BASE = 40;
export const RING_SIZE = 360; // = ROLLBACK_HISTORY_CAPACITY (simulation_bridge_host.ts)

export const DEFAULT_PARAMS = {
    // Rollback depths in ticks (60 Hz): 1 = a one-tick correction, 8 = ~133 ms
    // (the delayed-echo validation depth; a typical late input), 30 = 500 ms
    // (a bad connection), 60 = 1 s (the relay's SETTLE_WINDOW_MS, the deepest
    // a late input is accepted).
    ks: [1, 8, 30, 60],
    points: 8,           // distinct rollback points, cycled through
    firstPoint: 60,      // first point's tick (after the scene has developed)
    targetBatchMs: 2,    // a sample is a batch of reps lasting at least this
    minSamples: 40,
    maxSamples: 2000,
    budgetMs: 1500,      // time per measurement (after its warm-up)
    warmupMs: 300,       // untimed reps of a measurement before it is timed
    globalWarmupMs: 1500, // untimed full passes over the protocol first
    singleRepMs: 0.1,    // reps at least this long are timed individually
    only: undefined,     // names of measurements: the others are left out (all of them)
};

export function pointTicks(nTicks, params) {
    const kmax = Math.max(...params.ks);
    const last = nTicks - kmax - 1;
    if (last <= params.firstPoint) throw new Error(`scene too short: ${nTicks} ticks for K up to ${kmax}`);
    const out = [];
    for (let i = 0; i < params.points; i++) {
        out.push(Math.round(params.firstPoint + (last - params.firstPoint) * i / Math.max(1, params.points - 1)));
    }
    return out;
}

/** Straight run from genesis, the parity trace (lines for ticks 0..N). */
export function runTrace(a, nTicks) {
    a.restore(SLOT_GENESIS);
    const lines = [a.trace(0)];
    for (let t = 0; t < nTicks; t++) {
        a.apply(t);
        a.step();
        lines.push(a.trace(t + 1));
    }
    return lines;
}

export function stats(samples) {
    const s = Float64Array.from(samples).sort();
    const q = p => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
    let sum = 0;
    for (const v of s) sum += v;
    return { n: s.length, median: q(0.5), p95: q(0.95), p99: q(0.99), mean: sum / s.length, min: s[0], max: s[s.length - 1] };
}

/** Untimed, before anything is timed: every slot of the ring gets every state that a timed rollback ever puts there, the largest too, so that
 * no memory grows within one. A measurement begins at slot 0 (`ringStart`), and each rollback of depth k writes the next k slots: so slot s only
 * ever gets the tick p + 1 + s % k of a point p, as long as k goes into the ring. */
export function fillRing(a, points, ks, ring = RING_SIZE) {
    const odd = ks.filter(k => ring % k);
    if (odd.length) throw new Error(`a ring of ${ring} slots is not filled by rollbacks of ${odd} ticks: take depths that go into it`);
    // (Whose snapshots are new objects each time has nothing to grow: the ring only has to be full.)
    if (a.ringOfObjects) { a.restore(1); for (let s = 0; s < ring; s++) a.ringSlot(s); return; }
    const kmax = Math.max(...ks);
    for (const [i, p] of points.entries()) {
        a.restore(1 + i);
        for (let j = 0; j < kmax; j++) {
            a.apply(p + j);
            a.step();
            for (let s = 0; s < ring; s++) if (ks.some(k => s % k === j)) a.ringSlot(s);
        }
    }
}

/**
 * Runs every measurement. `now()` is the host's clock in ms; `mark(name,
 * phase)` brackets each timed region (GC attribution). Returns
 * { meta, measurements: { name: { unit, batch, ...stats } } }, all times in
 * microseconds per rep.
 */
export function runProtocol(a, nTicks, params, now, mark = () => {}) {
    params = { ...DEFAULT_PARAMS, ...params };
    const points = pointTicks(nTicks, params);
    const P = points.length;

    // Setup: genesis is slot 0 (the adapter snapshots it on load). One
    // straight run snapshots each point, the partners, and records the
    // reference trace at every point + K (rollback correctness check).
    const ref = new Map();
    const want = new Set();
    for (const p of points) for (const k of params.ks) want.add(p + k);
    a.restore(SLOT_GENESIS);
    for (let t = 0; t < nTicks; t++) {
        a.apply(t);
        a.step();
        const tick = t + 1;
        const pi = points.indexOf(tick);
        if (pi >= 0) a.snapshot(1 + pi);
        const ki = params.ks.indexOf(tick - points[0]);
        if (ki >= 0) a.snapshot(SLOT_PARTNER + ki);
        if (want.has(tick)) ref.set(tick, a.trace(tick));
    }

    fillRing(a, points, params.ks);

    // Resim and rollback reps run on ONE timeline, as RollbackSimulation.
    // rollbackTo does: the world sits at point p + K, a rep restores p
    // (K ticks back) and resimulates K ticks, ending at p + K again. Each
    // sample picks the next point and first primes the world to p + K
    // untimed (restore p, K ticks), so every timed rep restores from the
    // state the game would restore from. (Restoring from a far-away state
    // costs TS more than Rust: TS rebuilds every entity that differs.)
    let cursor = 0; // the current sample's point
    const resimPrime = k => () => {
        cursor = (cursor + 1) % P;
        a.restore(1 + cursor);
        const p = points[cursor];
        for (let t = p; t < p + k; t++) { a.apply(t); a.step(); }
    };
    const resim = (k, withSnapshots, displayEach) => () => {
        const p = points[cursor];
        a.restore(1 + cursor);
        for (let t = p; t < p + k; t++) {
            a.apply(t);
            a.step();
            if (withSnapshots) a.ringSnapshot();
            if (displayEach) a.display();
        }
        if (!displayEach) a.display();
        return p + k;
    };

    // Plain stepping: consecutive ticks from point 1 onwards. The sample
    // hook restarts at point 1 when a sample would run past the frames, so
    // the restore never lands inside a timed sample.
    let stepT = nTicks;
    const stepPrime = reps => {
        if (stepT + reps > nTicks) {
            a.restore(1);
            stepT = points[0];
        }
    };
    const stepRep = () => {
        if (stepT >= nTicks) { a.restore(1); stepT = points[0]; } // warm-up only
        a.apply(stepT);
        a.step();
        stepT++;
    };

    const defs = [];
    defs.push({ name: 'step', rep: stepRep, unit: 'tick', sample: stepPrime });
    defs.push({ name: 'snapshot', rep: () => a.snapshot(SLOT_SCRATCH), unit: 'snapshot', before: () => a.restore(1 + (cursor = (cursor + 1) % P)) });
    if (a.hasDisplay) defs.push({ name: 'display', rep: () => a.display(), unit: 'readout', before: () => a.restore(1) });
    defs.push({ name: 'apply', rep: (() => { let t = points[0]; return () => { a.apply(t); t = t + 1 < nTicks ? t + 1 : points[0]; }; })(), unit: 'tick (inputs only)', before: () => a.restore(1) });
    params.ks.forEach((k, j) => {
        // Restore from a state K ticks away: alternate point 1 and its
        // partner at point 1 + K (each restore really changes the world).
        let flip = false;
        defs.push({ name: `restore_k${k}`, rep: () => { a.restore(flip ? SLOT_PARTNER + j : 1); flip = !flip; }, unit: 'restore' });
    });
    for (const k of params.ks) {
        defs.push({ name: `resim_k${k}`, rep: resim(k, false, false), sample: resimPrime(k), unit: 'rollback', check: k });
        defs.push({ name: `rollback_k${k}`, rep: resim(k, true, false), sample: resimPrime(k), unit: 'rollback', check: k });
        if (a.hasDisplay) defs.push({ name: `resim_k${k}_display_each`, rep: resim(k, false, true), sample: resimPrime(k), unit: 'rollback', check: k });
    }

    if (params.only) defs.splice(0, defs.length, ...defs.filter(d => params.only.includes(d.name)));

    // Global warm-up: run each measurement's rep repeatedly, round robin,
    // so every code path is JIT-compiled before anything is timed.
    const gEnd = now() + params.globalWarmupMs;
    let passes = 0;
    while (now() < gEnd) {
        for (const d of defs) {
            d.before?.();
            d.sample?.(4);
            for (let r = 0; r < 4; r++) d.rep();
        }
        passes++;
    }

    const out = {};
    for (const d of defs) {
        a.ringStart();
        d.before?.();
        // Per-measurement warm-up, which also calibrates the batch size.
        let reps = 0;
        d.sample?.(1 << 30);
        const w0 = now();
        while (now() - w0 < params.warmupMs || reps < 3) { d.rep(); reps++; }
        const perRep = (now() - w0) / reps;
        const batch = Math.max(1, Math.ceil(params.targetBatchMs / Math.max(perRep, 1e-6)));
        // Reps of at least singleRepMs are timed one by one (the 5 µs Chrome
        // timer is then <5% of a rep), so tails (p95/p99) are of single reps
        // and a GC pause shows up in the rep it hit. Shorter reps are timed
        // as a batch and each sample is the batch mean. The mean (total time
        // / reps) is the headline statistic either way.
        const single = perRep >= params.singleRepMs;
        const samples = [];
        mark(d.name, 'start');
        const tStart = now();
        let last, timedMs = 0, timedReps = 0;
        while (samples.length < params.minSamples
            || (samples.length < params.maxSamples && now() - tStart < params.budgetMs)) {
            d.sample?.(batch); // untimed: pick/prime the sample's point
            if (single) {
                for (let b = 0; b < batch; b++) {
                    const t0 = now();
                    last = d.rep();
                    const dt = now() - t0;
                    samples.push(dt * 1000);
                    timedMs += dt;
                }
            } else {
                const t0 = now();
                for (let b = 0; b < batch; b++) last = d.rep();
                const dt = now() - t0;
                samples.push(dt * 1000 / batch);
                timedMs += dt;
            }
            timedReps += batch;
        }
        const elapsed = now() - tStart;
        mark(d.name, 'end');
        const m = { from: tStart, to: tStart + elapsed, unit: d.unit, batch, single, elapsedMs: elapsed, timedMs, ...stats(samples), mean: timedMs * 1000 / timedReps };
        if (d.check !== undefined) {
            // The last rep resimulated to tick `last`: its state must be the
            // straight run's at that tick.
            m.check = a.trace(last) === ref.get(last) ? 'ok' : `MISMATCH at tick ${last}`;
        }
        out[d.name] = m;
    }
    // wasm: linear memory after the run (the 360-slot ring included).
    return { meta: { points, params, warmupPasses: passes, memoryBytes: a.memoryBytes?.() }, measurements: out };
}

/** Smallest nonzero difference between consecutive now() readings (ms). */
export function timerResolution(now) {
    let best = Infinity;
    for (let i = 0; i < 2000; i++) {
        const a = now();
        let b = now();
        while (b === a) b = now();
        best = Math.min(best, b - a);
    }
    return best;
}
