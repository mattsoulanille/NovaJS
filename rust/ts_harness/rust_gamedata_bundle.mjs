#!/usr/bin/env node
// Replace a scene bundle's gameData with the Rust parser's output, so the
// Rust engine runs on game data parsed by the Rust parser.
//   node rust/ts_harness/rust_gamedata_bundle.mjs <bundle.json> <parsed.json> <out.json>
// <parsed.json> is `nova_sim parse <root> <parsed.json>` on the root the
// bundle's game data came from (the synthetic set for the checked-in
// scenes). The bundle holds every Ship/Weapon/Outfit record of that root, so
// the id sets must match exactly; anything else is an error.
import fs from 'node:fs';

const [bundlePath, parsedPath, outPath] = process.argv.slice(2);
if (!outPath) throw new Error('usage: rust_gamedata_bundle.mjs <bundle.json> <parsed.json> <out.json>');
const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
const parsed = JSON.parse(fs.readFileSync(parsedPath, 'utf8'));
const gameData = {};
for (const type of Object.keys(bundle.gameData)) {
    const want = Object.keys(bundle.gameData[type]).sort().join(',');
    const have = Object.keys(parsed[type] ?? {}).sort().join(',');
    if (want !== have) throw new Error(`${type}: bundle ids [${want}] != parsed ids [${have}]`);
    for (const [id, rec] of Object.entries(parsed[type])) {
        if (rec.__error !== undefined) throw new Error(`${type} ${id}: ${rec.__error}`);
    }
    gameData[type] = parsed[type];
}
bundle.gameData = gameData;
fs.writeFileSync(outPath, JSON.stringify(bundle));
