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
 */
import { spawn } from 'child_process';

const commands = process.argv.slice(2);
const codes = await Promise.all(commands.map(command =>
    new Promise(resolve => {
        const child = spawn(command, { shell: true, stdio: 'inherit' });
        child.on('error', error => {
            console.error(`run_parallel: ${command}: ${error.message}`);
            resolve(1);
        });
        child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    })));
const failed = codes.findIndex(code => code !== 0);
if (failed >= 0) {
    console.error(`run_parallel: \`${commands[failed]}\` failed (exit ${codes[failed]})`);
    process.exit(codes[failed]);
}
