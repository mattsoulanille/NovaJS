// What TS's run of a scene depends on, as one hash:
//   node ts_harness/ref_key.mjs <scene.json> [options of run_scene.mjs...]
// the scene, the options, all of ts_harness/, the slices and the trace's fields, the built packages with the data they read (the
// synthetic set too), the installed ones by the lock file, and node itself. tiny.sh keeps it with a reference, which
// counts only as long as it is the same. (Rather too much than too little: an edit of any script here makes all anew.)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const RUST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), PACKAGES = path.join(RUST, '../packages');
const hash = createHash('sha256').update(process.version);
const file = f => {
    const text = fs.readFileSync(f);
    hash.update(`\n${path.relative(RUST, f)} ${text.length}\n`).update(text);
};
const all = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
        const f = path.join(dir, e.name);
        // (Neither is run.)
        if (e.name === 'node_modules' || /\.map$|\.d\.ts$/.test(e.name)) continue;
        if (fs.statSync(f).isDirectory()) all(f); else file(f);
    }
};
for (const f of ['trace_schema.json', 'slices.json', '../package-lock.json']) file(path.join(RUST, f));
all(path.join(RUST, 'ts_harness'));
for (const p of fs.readdirSync(PACKAGES).sort()) {
    for (const dir of ['dist', 'objects', 'settings', 'test_fixtures']) {
        if (fs.existsSync(path.join(PACKAGES, p, dir))) all(path.join(PACKAGES, p, dir));
    }
}
hash.update(`\n${process.argv.slice(3).join(' ')}\nscene\n`).update(fs.readFileSync(process.argv[2]));
console.log(hash.digest('hex'));
