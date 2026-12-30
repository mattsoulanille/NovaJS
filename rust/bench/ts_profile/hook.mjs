// Per-system timers and collision counters for the TS engine, added from
// outside: `node --import <this file> <any program that imports the engine>`.
// A module load hook adds the timer calls to the text of three compiled
// engine modules as they are loaded; nothing on disk changes, and a patch
// whose place is not found exactly once throws.
//
// What it adds, all in globalThis.__tsProfile:
//  - World.runEvent (nova_ecs world.js): per system, the time of its query
//    (getResult) and its step calls, and the entities it ran on. An event's
//    handlers are systems too, run from the queue, so they time separately;
//    EmitNow runs them inside the emitter, and that time is taken off the
//    emitter's (self time).
//  - RollbackSimulation (rollback_plugin.js): restore, snapshot, inputs and
//    step time, kept apart per rollback depth and for forward play.
//  - collisions_plugin.js (TS_PROFILE_PAIRS=1 only): grid candidates, pairs
//    whose boxes overlap, and pairs reported.
//
// TS_PROFILE_OUT=<file> writes the totals there as JSON when the process
// exits. A timer read costs about 40 ns, twice per system and event; compare
// the step totals with an unhooked run (README "Dense scenes and the
// full-sim gap").
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { performance, PerformanceObserver } from 'node:perf_hooks';

const PAIRS = process.env.TS_PROFILE_PAIRS === '1';
const now = () => performance.now();

/** Entity kinds, by the first component an entity has of these. */
const KINDS = [
    ['Ship', 'ship'], ['BeamData', 'beam'], ['Projectile', 'projectile'],
    ['ProjectileData', 'projectile'], ['BlastComponent', 'blast'], ['Asteroid', 'asteroid'], ['Debris', 'debris'], ['Planet', 'planet'],
];

/** One bucket per phase: 'forward', 'rollback8', 'rollback60', ... */
const phases = new Map();
const newPhase = () => ({
    ticks: 0, reps: 0, wallMs: 0, restoreMs: 0, snapshotMs: 0, inputsMs: 0, stepMs: 0,
    systems: new Map(), pairs: { candidates: 0, boxPairs: 0, reported: 0 },
    entities: 0, kinds: {},
});
let phaseName = 'forward';
let phase = newPhase();
phases.set(phaseName, phase);
function setPhase(name) {
    phaseName = name;
    phase = phases.get(name);
    if (!phase) phases.set(name, phase = newPhase());
}

let childMs = 0; // time of the timed calls inside the current one
const P = globalThis.__tsProfile = {
    now, phases, setPhase,
    get phaseName() { return phaseName; },
    warming: false, // set by a driver: its rollbacks go to 'warm<K>'
    enter() { const saved = childMs; childMs = 0; return saved; },
    system(name, start, saved, n) {
        const ms = now() - start;
        let s = phase.systems.get(name);
        if (!s) phase.systems.set(name, s = { ms: 0, runs: 0, entities: 0 });
        s.ms += ms - childMs;
        s.runs++;
        s.entities += n;
        childMs = saved + ms;
    },
    restore(ms) { phase.restoreMs += ms; },
    snapshot(ms) { phase.snapshotMs += ms; },
    inputs(ms) { phase.inputsMs += ms; },
    step(world, ms) { phase.stepMs += ms; phase.ticks++; phase.entities += world.entities.size; },
    /** (Only in a pair-counting run: it walks the world.) */
    countKinds(world) {
        for (const e of world.entities.values()) {
            const names = new Set([...e.components.keys()].map(c => c.name));
            const kind = KINDS.find(([has]) => names.has(has))?.[1] ?? 'other';
            phase.kinds[kind] = (phase.kinds[kind] ?? 0) + 1;
            if (kind === 'projectile') {
                for (const [c, v] of e.components) {
                    if (c.name === 'ProjectileData') phase.kinds[`${v.guidance} shot`] = (phase.kinds[`${v.guidance} shot`] ?? 0) + 1;
                }
            }
        }
    },
    pairs: PAIRS,
    count(what, n) { phase.pairs[what] += n; },
    result() {
        return Object.fromEntries([...phases].map(([name, p]) => [name, {
            ...p, systems: Object.fromEntries(p.systems),
        }]));
    },
};

const PATCHES = {
    'nova_ecs/dist/world.js': [
        [`            const useStepQuery = isStepEvent && entities === undefined`,
            `            const $start = __tsProfile.now(), $saved = __tsProfile.enter();\n            const useStepQuery = isStepEvent && entities === undefined`],
        [`                        callStepBatch(system.step, pendingArgs, system.query.args.length);
                    }
                }
            }
`,
        `                        callStepBatch(system.step, pendingArgs, system.query.args.length);
                    }
                }
            }
            __tsProfile.system(system.name, $start, $saved, argList.length);
`],
    ],
    'nova_ecs/dist/plugins/rollback_plugin.js': [
        // step()
        [`            this.options.applyInputs(this.world, inputs);
        }
        this.world.step();
        this.takeSnapshot();`,
        `            const $i = __tsProfile.now();
            this.options.applyInputs(this.world, inputs);
            __tsProfile.inputs(__tsProfile.now() - $i);
        }
        const $s = __tsProfile.now();
        this.world.step();
        __tsProfile.step(this.world, __tsProfile.now() - $s);
        if (__tsProfile.pairs) __tsProfile.countKinds(this.world);
        this.takeSnapshot();`],
        // rollbackTo()
        [`        restoreWorld(this.world, entry.snapshot, this.options.complete);
        // Snapshots after the restore point belong`,
        `        const $phase = __tsProfile.phaseName;
        __tsProfile.setPhase((__tsProfile.warming ? 'warm' : 'rollback') + (target - tick));
        const $r = __tsProfile.now();
        restoreWorld(this.world, entry.snapshot, this.options.complete);
        __tsProfile.restore(__tsProfile.now() - $r);
        // Snapshots after the restore point belong`],
        [`        while (this.tick < target) {
            this.step();
        }
        return true;`,
        `        while (this.tick < target) {
            this.step();
        }
        __tsProfile.phases.get(__tsProfile.phaseName).reps++;
        __tsProfile.phases.get(__tsProfile.phaseName).wallMs += __tsProfile.now() - $r;
        __tsProfile.setPhase($phase);
        return true;`],
        [`        this.snapshots.push({ tick: this.tick, snapshot: snapshotWorld(this.world) });`,
            `        const $n = __tsProfile.now();
        this.snapshots.push({ tick: this.tick, snapshot: snapshotWorld(this.world) });
        __tsProfile.snapshot(__tsProfile.now() - $n);`],
    ],
    ...(PAIRS ? {
        'nova/dist/src/nova_plugin/core/collisions_plugin.js': [
            [`    const candCount = candidateScratch.length;`,
                `    const candCount = candidateScratch.length;\n    __tsProfile.count('candidates', candCount);`],
            [`        const rSum = hurtR + hbRadius[idx];`,
                `        __tsProfile.count('boxPairs', 1);\n        const rSum = hurtR + hbRadius[idx];`],
            [`        const collisions = finalizeChosenPairs(chosen);`,
                `        const collisions = finalizeChosenPairs(chosen);\n        __tsProfile.count('reported', collisions.length);`],
        ],
    } : {}),
};
const applied = new Set();

registerHooks({
    load(url, context, nextLoad) {
        const result = nextLoad(url, context);
        for (const [suffix, patches] of Object.entries(PATCHES)) {
            if (!url.replace('/packages/', '/').endsWith('/' + suffix)) continue;
            let text = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
            for (const [from, to] of patches) {
                if (text.split(from).length !== 2) {
                    throw new Error(`ts_profile: ${suffix} has changed; expected exactly once:\n${from}`);
                }
                text = text.replace(from, () => to);
            }
            applied.add(suffix);
            return { ...result, source: text };
        }
        return result;
    },
});

// GC pauses by phase are not separable here (the observer reports late):
// one total for the process.
let gcMs = 0;
new PerformanceObserver(l => { for (const e of l.getEntries()) gcMs += e.duration; }).observe({ type: 'gc' });

process.on('exit', () => {
    if (process.env.TS_PROFILE_OUT) {
        const missing = Object.keys(PATCHES).filter(k => !applied.has(k));
        if (missing.length) {
            console.error(`ts_profile: never loaded: ${missing.join(', ')}`);
            process.exitCode = 1;
        }
        fs.writeFileSync(process.env.TS_PROFILE_OUT, JSON.stringify({
            argv: process.argv.slice(2), pairs: PAIRS, gcMs, phases: P.result(),
        }));
    }
});
