#!/usr/bin/env node
/**
 * Runs shell commands concurrently and fails if any of them fails:
 *
 *     node scripts/run_parallel.mjs 'tsc' 'node esbuild.config.js'
 *
 * The build runs tsc (the server and the specs, per file into dist/) beside
 * esbuild (the bundles, which read the sources and not tsc's output), so a
 * build takes the longer of the two rather than their sum. Each command
 * runs to completion (output passes straight through); the exit status is
 * the first failing command's, else 0.
 *
 * It says what it is building before it starts and how long each command
 * took once all are done: neither tsc nor esbuild prints anything on
 * success, and a full nova build is the slowest silent step of a dev
 * server launch.
 */
import { spawn } from 'child_process';

const commands = process.argv.slice(2);
const what = process.env.npm_package_name ?? 'build';
const seconds = ms => (ms / 1000).toFixed(1) + ' s';
console.log(`building ${what}: ${commands.join(', ')}…`);
const start = performance.now();
const took = [];
const codes = await Promise.all(commands.map((command, i) =>
    new Promise(resolve => {
        const child = spawn(command, { shell: true, stdio: 'inherit' });
        child.on('error', error => {
            console.error(`run_parallel: ${command}: ${error.message}`);
            resolve(1);
        });
        child.on('exit', (code, signal) => {
            took[i] = `${command} ${seconds(performance.now() - start)}`;
            resolve(code ?? (signal ? 1 : 0));
        });
    })));
const failed = codes.findIndex(code => code !== 0);
if (failed >= 0) {
    console.error(`run_parallel: \`${commands[failed]}\` failed (exit ${codes[failed]})`);
    process.exit(codes[failed]);
}
console.log(`built ${what} in ${seconds(performance.now() - start)} (${took.join(', ')})`);
