import * as esbuild from 'esbuild';
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The bundles are independent of each other (and of tsc's output: they
// read the sources), so they are built concurrently and awaited at the end.
const builds = [];

const define = {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development')
};

// Browser bundle
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/browser.ts')],
    outfile: path.join(__dirname, 'dist/src/browser_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'NovaBrowser',
    define,
}));

// Browser simulation worker bundle
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/communication/simulation_bridge_browser_worker_entry.ts')],
    outfile: path.join(__dirname, 'dist/src/communication/simulation_bridge_browser_worker_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
    define,
}));

// Smooth ship rotation worker bundle (display/smooth_rotation.ts): the
// optical-flow in-betweens are computed off the main thread.
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/display/smooth_rotation_worker.ts')],
    outfile: path.join(__dirname, 'dist/src/display/smooth_rotation_worker_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
}));

// The 3D model renderer (three.js), imported by the game bundle only once
// a display pack has a model to draw (display/models/model_library.ts).
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/display/models/model_renderer.ts')],
    outfile: path.join(__dirname, 'dist/src/display/model_renderer_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
}));

// Nova Parse Worker bundle
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/server/parsing/nova_parse_worker.ts')],
    outfile: path.join(__dirname, 'dist/src/server/parsing/nova_parse_worker_bundle.cjs'),
    bundle: true,
    sourcemap: true,
    platform: 'node',
    format: 'cjs',
    banner: {
        js: "var Lame;",
    },
}));

// ── Bring-your-own data and the installable app (docs/byo_data.md) ────

// novaparse reaches node's fs/path only lazily, on its node paths (the
// filesystem data source, pilot files); they stay imports nobody runs in a
// browser. pngjs's own browser build replaces the node one (zlib/stream).
const parserInBrowser = {
    external: ['fs', 'fs/promises', 'path'],
    alias: { pngjs: 'pngjs/browser.js' },
};

/** `import files from 'nova-objects'`: the app's objects/ folder, embedded. */
const novaObjectsPlugin = {
    name: 'nova-objects',
    setup(build) {
        build.onResolve({ filter: /^nova-objects$/ }, () =>
            ({ path: 'nova-objects', namespace: 'nova-objects' }));
        build.onLoad({ filter: /.*/, namespace: 'nova-objects' }, () => {
            const root = path.join(__dirname, 'objects');
            const lines = [];
            for (const type of fs.readdirSync(root)) {
                const dir = path.join(root, type);
                if (!fs.statSync(dir).isDirectory()) {
                    continue;
                }
                for (const name of fs.readdirSync(dir)) {
                    if (name.startsWith('.')) {
                        continue;
                    }
                    const file = path.join(dir, name);
                    const key = JSON.stringify(`${type}/${name}`);
                    if (name.endsWith('.json')) {
                        lines.push(`${key}: ${JSON.stringify(fs.readFileSync(file, 'utf8'))}`);
                    } else {
                        lines.push(`${key}: bytes(${JSON.stringify(fs.readFileSync(file).toString('base64'))})`);
                    }
                }
            }
            return {
                contents: 'const bytes = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));\n'
                    + `export default {\n${lines.join(',\n')}\n};\n`,
                loader: 'js',
            };
        });
    },
};

// The boot bundle index.html loads first: the service worker, the folder
// mount and the data fingerprint, then the game bundle.
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/client/byo/boot.ts')],
    outfile: path.join(__dirname, 'dist/src/boot_bundle.js'),
    bundle: true,
    sourcemap: true,
    platform: 'browser',
    format: 'iife',
    define,
    ...parserInBrowser,
}));

// The parse worker for the player's own files.
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/client/byo/data_worker_entry.ts')],
    outfile: path.join(__dirname, 'dist/src/byo_data_worker_bundle.js'),
    bundle: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
    define,
    plugins: [novaObjectsPlugin],
    ...parserInBrowser,
}));

// The service worker, with the app shell it precaches. Of settings/, the
// client settings files (what getSettings fetches: controls.json,
// settings.json): not a data or pilot file someone put there to serve it,
// which turbo.json leaves out of the build's inputs.
const settingsFiles = fs.readdirSync(path.join(__dirname, 'settings'))
    .filter(name => !name.startsWith('.') && name.endsWith('.json')
        && name !== 'server.json')
    .map(name => '/settings/' + name);
const shellFiles = [
    '/', '/boot_bundle.js', '/browser_bundle.js',
    '/simulation_bridge_browser_worker_bundle.js', '/byo_data_worker_bundle.js',
    // Smooth ship rotation's worker (display/smooth_rotation.ts): offline it
    // would otherwise fall back to the residual rotation for good.
    '/smooth_rotation_worker_bundle.js',
    '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png',
    ...settingsFiles,
];
builds.push(esbuild.build({
    entryPoints: [path.join(__dirname, 'src/pwa/service_worker.ts')],
    outfile: path.join(__dirname, 'dist/src/service_worker.js'),
    bundle: true,
    sourcemap: false,
    platform: 'browser',
    format: 'iife',
    define: { ...define, NOVA_SHELL_FILES: JSON.stringify(shellFiles) },
}));

await Promise.all(builds);
