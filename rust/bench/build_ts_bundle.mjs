// node build_ts_bundle.mjs <out.js> [module.mjs ...]   (more modules to export, relative to bench/)
// Bundles bench/ts_engine.mjs + bench/protocol.mjs for the Chrome worker
// (and for Node, so both hosts run identical code) with esbuild, like the
// game's worker bundle (packages/nova/esbuild.config.js: platform browser,
// esm, minified, NODE_ENV=production baked in).
// The harness's Node-only imports are replaced: node:fs serves the two JSON
// files scene_world.mjs reads at load (embedded at bundle time), node:path /
// node:url get minimal shims, and the synthetic aggregator (filesystem
// parsing; the bench uses the seed instead) becomes a stub that throws. So do
// the installed data (local_data.mjs) and node:crypto; own_checkout.mjs, which
// looks whose packages are linked, has already run here, in this script.
import '../ts_harness/own_checkout.mjs';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rustDir = path.resolve(here, '..');
const embedded = {
    'slices.json': fs.readFileSync(path.join(rustDir, 'slices.json'), 'utf8'),
    'trace_schema.json': fs.readFileSync(path.join(rustDir, 'trace_schema.json'), 'utf8'),
};
const shims = {
    'node:fs': `const E = ${JSON.stringify(embedded)};
export default { readFileSync(p) { for (const k in E) if (String(p).endsWith('/' + k)) return E[k]; throw new Error('bench bundle: no file ' + p); } };`,
    'node:path': `export default { resolve: (...a) => a.join('/'), dirname: p => String(p).replace(/\\/[^/]*$/, ''), join: (...a) => a.join('/') };`,
    'node:url': `export const fileURLToPath = u => String(u);`,
    'node:crypto': `export function createHash() { throw new Error('bench bundle: no node:crypto'); }`,
    'own_checkout': '',
    'pngjs': 'module.exports = {};', // (Of novaparse, which reads no picture here.)
    'local_data': `export async function localGameData() { throw new Error('bench bundle: use the seed'); }`,
    'fixture': `export async function getSyntheticGameData() { throw new Error('bench bundle: use the seed'); }
export function makeSyntheticGameData() { throw new Error('bench bundle: use the seed'); }`,
};
const plugin = {
    name: 'bench-shims',
    setup(b) {
        b.onResolve({ filter: /^node:(fs|path|url|crypto)$/ }, a => ({ path: a.path, namespace: 'shim' }));
        b.onResolve({ filter: /^pngjs$/ }, a => ({ path: a.path, namespace: 'shim' }));
        b.onResolve({ filter: /simulation_test_fixture\.js$/ }, () => ({ path: 'fixture', namespace: 'shim' }));
        b.onResolve({ filter: /\/(own_checkout|local_data)\.mjs$/ }, a => ({ path: /(\w+)\.mjs$/.exec(a.path)[1], namespace: 'shim', sideEffects: false }));
        b.onLoad({ filter: /.*/, namespace: 'shim' }, a => ({ contents: shims[a.path], loader: 'js' }));
    },
};
const out = path.resolve(process.argv[2]);
const entry = path.join(here, 'ts_bundle_entry.mjs');
fs.writeFileSync(entry, `export * from './ts_engine.mjs';\nexport * from './protocol.mjs';\n`
    + process.argv.slice(3).map(m => `export * from './${m}';\n`).join(''));
await esbuild.build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [plugin],
    // (novaparse asks for them only on its node paths: packages/nova/esbuild.config.js.)
    external: ['fs', 'fs/promises', 'path'],
    logLevel: 'warning',
    absWorkingDir: path.resolve(rustDir, '..'),
    nodePaths: [path.resolve(rustDir, '..', 'node_modules')],
});
fs.unlinkSync(entry);
console.log(`TS bench bundle -> ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KiB)`);
