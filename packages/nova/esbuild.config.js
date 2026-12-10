import * as esbuild from 'esbuild';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Browser bundle
await esbuild.build({
    entryPoints: [path.join(__dirname, 'src/browser.ts')],
    outfile: path.join(__dirname, 'dist/src/browser_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'NovaBrowser',
    define: {
        'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development')
    }
});

// Browser simulation worker bundle
await esbuild.build({
    entryPoints: [path.join(__dirname, 'src/communication/simulation_bridge_browser_worker_entry.ts')],
    outfile: path.join(__dirname, 'dist/src/communication/simulation_bridge_browser_worker_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
    define: {
        'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development')
    }
});

// Smooth ship rotation worker bundle (display/smooth_rotation.ts): the
// optical-flow in-betweens are computed off the main thread.
await esbuild.build({
    entryPoints: [path.join(__dirname, 'src/display/smooth_rotation_worker.ts')],
    outfile: path.join(__dirname, 'dist/src/display/smooth_rotation_worker_bundle.js'),
    bundle: true,
    minify: true,
    sourcemap: true,
    platform: 'browser',
    format: 'esm',
});

// Nova Parse Worker bundle
await esbuild.build({
    entryPoints: [path.join(__dirname, 'src/server/parsing/nova_parse_worker.ts')],
    outfile: path.join(__dirname, 'dist/src/server/parsing/nova_parse_worker_bundle.cjs'),
    bundle: true,
    sourcemap: true,
    platform: 'node',
    format: 'cjs',
    banner: {
        js: "var Lame;",
    },
});
