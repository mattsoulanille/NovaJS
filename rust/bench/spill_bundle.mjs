// A fight whose ships have more kinds of oütf aboard than fit inline, to time
// what that costs (DESIGN_CAPS.md 6.4).
//   node bench/spill_bundle.mjs <fight dir> <ships> [kinds=33] [out dir]
//
// <fight dir>: with bundle.json (and inputs.json, scene.json, seed.json, which go
// along). Its first <ships> ships ("all": every one) get more oütfs until each has
// <kinds> of them, each with count 0. Those are records of their own, added to the
// bundle's game data, that do nothing: so the ticks are the same, only the lists
// are longer. The TS engine is not needed.
// The result goes beside the fight by default, as <fight dir>-spill<kinds>-<ships>:
// what comes from a real fight must stay in rust/out with it.
import fs from 'node:fs';
import path from 'node:path';
import { bundleText } from '../ts_harness/scene_world.mjs';

const [dir, shipsArg, kindsArg = '33', outArg] = process.argv.slice(2);
if (!dir || !shipsArg) {
    console.error('usage: spill_bundle.mjs <fight dir> <ships|all> [kinds=33] [out dir]');
    process.exit(2);
}
const from = path.resolve(dir), kinds = Number(kindsArg);
const out = path.resolve(outArg ?? `${from}-spill${kinds}-${shipsArg}`);
const local = p => p.includes(`${path.sep}rust${path.sep}out${path.sep}`);
if (local(from) && !local(out)) throw new Error('a fight of rust/out stays there');

const bundle = JSON.parse(fs.readFileSync(path.join(from, 'bundle.json'), 'utf8'));
const records = bundle.gameData.Outfit;
// Any record's fields, with nothing in them that does anything.
const some = Object.values(records)[0];
const nothing = Object.fromEntries(Object.entries(some).map(([k, v]) => [k,
    typeof v === 'number' ? 0 : typeof v === 'boolean' ? false : Array.isArray(v) ? v.map(() => 0) : null]));
for (const k of ['cloak', 'cloakScanner']) {
    if (some[k]) nothing[k] = Object.fromEntries(Object.entries(some[k]).map(([f, v]) => [f, typeof v === 'boolean' ? false : 0]));
}
const spare = k => {
    const id = `nova:${30000 + k}`;
    records[id] ??= { ...nothing, id, name: `Spare ${k}`, prefix: some.prefix, writerPrefix: some.writerPrefix, weapons: {}, physics: {},
        contribute: '0x0', require: '0x0', availability: '', onPurchase: '', onSell: '', desc: '', requireGovtScope: some.requireGovtScope,
        lcName: `spare ${k}`, lcPlural: `spares ${k}`, shortName: `Spare ${k}` };
    return id;
};
const flying = bundle.genesis.entities.filter(e => e.components.OutfitsStateComponent);
const chosen = shipsArg === 'all' ? flying : flying.slice(0, Number(shipsArg));
for (const e of chosen) {
    const aboard = e.components.OutfitsStateComponent;
    for (let k = 0; aboard.length < kinds; k++) aboard.push([spare(k), { count: 0 }]);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'bundle.json'), bundleText(bundle));
for (const f of ['inputs.json', 'scene.json', 'seed.json']) {
    if (fs.existsSync(path.join(from, f))) fs.copyFileSync(path.join(from, f), path.join(out, f));
}
console.log(`${out}: ${chosen.length} of ${flying.length} ships with at least ${kinds} kinds of oütf`);
