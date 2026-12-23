/**
 * Compares rollback_benchmark.mjs between two built trees (checkouts). Each
 * round runs both, side by side (each on a core of its own, swapped every
 * round) or, with `--turns`, one after the other, so that whatever else the
 * machine is doing falls on both. Both do the same work.
 *
 * Usage: node scripts/rollback_compare.mjs OLD_ROOT NEW_ROOT
 *     [--rounds 6] [--turns] [--cores 4,6] [any rollback_benchmark.mjs option]
 * Prints each figure's median over the rounds, the spread (half the range
 * between the quartiles, % of the median), and new/old, the median of the
 * rounds' own ratios.
 */
import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';

const [oldRoot, newRoot, ...rest] = process.argv.slice(2);
let rounds = 6;
const at = rest.indexOf('--rounds');
if (at >= 0) {
    rounds = Number(rest.splice(at, 2)[1]);
}
let cores;
const coresAt = rest.indexOf('--cores');
if (coresAt >= 0) {
    cores = rest.splice(coresAt, 2)[1].split(',');
}
const turnsAt = rest.indexOf('--turns');
const turns = turnsAt >= 0;
if (turns) {
    rest.splice(turnsAt, 1);
}
const roots = [oldRoot, newRoot];
const runs = [[], []];
async function run(i, core) {
    const command = [process.execPath, '--expose-gc',
        'scripts/rollback_benchmark.mjs', '--json', ...rest];
    if (core !== undefined) {
        command.unshift('taskset', '-c', core);
    }
    const { stdout } = await promisify(execFile)(command[0], command.slice(1), {
        cwd: path.join(roots[i], 'packages/nova'), maxBuffer: 1 << 26,
    });
    runs[i].push(JSON.parse(stdout.trim().split('\n').at(-1)));
}
for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? [1, 0] : [0, 1];
    if (turns) {
        for (const i of order) {
            await run(i);
        }
    } else {
        await Promise.all(order.map((i, at) => run(i, cores?.[at])));
    }
}
function quantile(list, q) {
    const sorted = [...list].sort((a, b) => a - b);
    const at = (sorted.length - 1) * q;
    const low = Math.floor(at);
    return sorted[low] + (at - low) * ((sorted[low + 1] ?? sorted[low]) - sorted[low]);
}
const table = {};
for (const name of Object.keys(runs[0][0])) {
    const [before, after] = runs.map(list => list.map(run => run[name]));
    const spread = list => `±${(50 * (quantile(list, 0.75) - quantile(list, 0.25))
        / quantile(list, 0.5)).toFixed(1)}%`;
    table[name] = {
        old: +quantile(before, 0.5).toFixed(3), 'old ±': spread(before),
        new: +quantile(after, 0.5).toFixed(3), 'new ±': spread(after),
        'new/old': +quantile(before.map((value, i) => after[i] / value), 0.5).toFixed(3),
    };
}
console.log(rest.join(' '));
console.table(table);
