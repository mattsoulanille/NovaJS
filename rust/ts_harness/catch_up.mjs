import v8 from 'node:v8';
import vm from 'node:vm';

// How a joiner catches up with a room that goes on, of times that were measured (load_time.mjs, load_time_ts.mjs): it got what it loads when that was `behind` ms old, was `load` ms
// about it, and then plays tick after tick, `step[k]` ms for the k-th, while real time goes on.
export function caughtUp(load, step, speed, behind) {
    const tick = 1000 / 60 / speed;
    let at = 0, spent = 0;
    while (at < step.length && at < (behind + load + spent) / tick) spent += step[at++];
    return { gone: Math.ceil((behind + load) / tick), at, spent, there: at < step.length ? load + spent : Infinity };
}
export const ms = v => `${v.toFixed(1)} ms`;
export const median = l => l.toSorted((a, b) => a - b)[l.length >> 1];
/** How many ticks a stretch has (`pace`). */
const STRETCH = 20;
/** The time a tick took of the time that the game has for one, over the ticks that were played to catch up: of the median tick of all runs, and of the slowest
 *  STRETCH of them in a row. Below 1 the catching up ends, whatever the room was behind. */
export function pace(runs, speed) {
    const tick = 1000 / 60 / speed, mean = l => l.reduce((a, b) => a + b, 0) / l.length;
    const stretches = runs.flatMap(l => Array.from({ length: Math.max(1, l.length - STRETCH + 1) }, (_, k) => mean(l.slice(k, k + STRETCH))));
    return { median: median(runs.flat()) / tick, slowest: Math.max(...stretches) / tick };
}
/** For 1x and 2x, three lines: the middle one of `runs`, [{load, step}], and the worst, each by when it is there after it `got` that, and the pace. `ends`: whether every run got there. */
export function tell(runs, behind, got = 'the bundle') {
    let ends = true;
    const say = ({ load, gone, at, spent, there }) => there < Infinity ? `there ${ms(there)} after it got ${got}: load ${ms(load)}, catching up ${ms(spent)} (gone on ${gone} ticks when loaded, ${at} played)` : `not there in the ${at} ticks there are`;
    const text = [1, 2].flatMap(speed => {
        const all = runs.map(r => ({ load: r.load, ...caughtUp(r.load, r.step, speed, behind) })).sort((a, b) => a.there - b.there);
        ends &&= all.at(-1).there < Infinity;
        const p = pace(runs.map(r => r.step.slice(0, caughtUp(r.load, r.step, speed, behind).at)).filter(l => l.length), speed), part = v => `${(100 * v).toFixed(0)}%`;
        return [`at ${speed}x, median: ${say(all[all.length >> 1])}`, `at ${speed}x, worst:  ${say(all.at(-1))}`,
            `at ${speed}x, a tick takes ${part(p.median)} of the time the game has for one; in the slowest ${STRETCH} in a row ${part(p.slowest)}`];
    }).join('\n');
    return { text, ends };
}
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
/** Whatever the harness and the runs before have left is collected now, not on the clock. */
export const clean = () => gc();
