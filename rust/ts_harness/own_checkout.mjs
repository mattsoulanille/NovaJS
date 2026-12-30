// The TS that the harness plays against must be that of this checkout. With another's node_modules linked here whole, `nova` is what that one has built: other rules, and nothing would say so.
// Nor may `dist` be older than the sources: tsc writes down the sha256 of every source it built from, and that is what is compared (90 ms).
// Every script that imports nova imports this first, itself or by a module of ours that does (`node ts_harness/own_checkout.mjs --check`, in tiny.sh); it ends the script if not.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..'), require_ = createRequire(import.meta.url), PACKAGES = ['nova', 'nova_ecs', 'novadatainterface', 'novaparse'];
for (const name of PACKAGES) {
    const link = require_.resolve.paths(name).map(d => path.join(d, name)).find(d => fs.existsSync(d)), theirs = link && fs.realpathSync(link);
    if (theirs === fs.realpathSync(path.join(ROOT, 'packages', name))) continue;
    console.error(`the package ${name} is ${theirs ?? 'nowhere'}, not this checkout's (${ROOT}): it needs a node_modules of its own (npm ci)`);
    process.exit(2);
}
for (const name of [...PACKAGES, 'resource_fork']) {
    const at = path.join(ROOT, 'packages', name, 'dist'), info = path.join(at, 'tsconfig.tsbuildinfo');
    const { fileNames, fileInfos } = fs.existsSync(info) ? JSON.parse(fs.readFileSync(info, 'utf8')) : {};
    const other = fileNames?.find((f, k) => {
        const g = path.resolve(at, f);
        // (What tsc was given and is no longer there was generated for the build.)
        if (/\/(node_modules|dist)\/|\.d\.ts$/.test(path.relative(ROOT, g).replace(/^/, '/')) || !fs.existsSync(g)) return false;
        return createHash('sha256').update(fs.readFileSync(g, 'utf8').replace(/^\uFEFF/, '')).digest('hex') !== (fileInfos[k].version ?? fileInfos[k]);
    });
    if (fileNames && !other) continue;
    console.error(`packages/${name}/dist ${fileNames ? `was built from another ${path.relative(ROOT, path.resolve(at, other))}` : 'is not built'}: npx turbo run build`);
    process.exit(2);
}

/** The files of ours that import one of the packages before this one has looked. */
function unguarded() {
    const imports = f => [...fs.readFileSync(f, 'utf8').matchAll(/^(?:import|export) (?:[^'"`]*? from )?['"]([^'"]+)['"]|\bimport\(['"]([^'"]+)['"]\)/gm)].map(m => m[1] ?? m[2]), known = new Map();
    const theirs = new RegExp(`^(${PACKAGES.join('|')})/`);
    /** 'guarded', 'bare' (nova comes first) or undefined (neither). */
    const first = f => {
        if (f === import.meta.filename) return 'guarded';
        if (known.has(f)) return known.get(f);
        known.set(f, undefined);
        let is;
        for (const i of imports(f)) {
            if (theirs.test(i)) is = 'bare';
            else if (i.startsWith('.')) { const g = path.resolve(path.dirname(f), i); if (/\.m?js$/.test(g) && fs.existsSync(g)) is = first(g); }
            if (is) break;
        }
        known.set(f, is);
        return is;
    };
    const files = ['ts_harness', 'bench'].flatMap(d => fs.readdirSync(path.join(ROOT, 'rust', d), { recursive: true }).filter(f => f.endsWith('.mjs') && !f.includes('node_modules')).map(f => path.join(ROOT, 'rust', d, f)));
    return { files, bare: files.filter(f => first(f) === 'bare') };
}
if (process.argv[1] === import.meta.filename && process.argv.includes('--check')) {
    const { files, bare } = unguarded();
    for (const f of bare) console.error(`${path.relative(ROOT, f)} imports a package before own_checkout.mjs has looked whose it is`);
    console.log(`${files.length} scripts, ${bare.length} of them unguarded`);
    process.exit(bare.length ? 1 : 0);
}
