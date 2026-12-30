// node make_seed.mjs <scene.json> <out seed.json>
// Builds a GameDataSeed (nova client/gamedata/simulation_game_data.ts) holding
// EVERY record of the synthetic set plus ids, control-bit namespaces and the
// settings files makeSystem reads, so the TS engine can be built from a
// SimulationGameData — the data path the game's browser worker uses — with
// no server: in Node and in the headless Chrome worker alike. The benchmark's
// TS traces are then checked against the parity oracle's (aggregator-built)
// trace, so a seed that changed behaviour would fail parity.
import '../ts_harness/own_checkout.mjs';
import fs from 'node:fs';
import { getSyntheticGameData } from 'nova/dist/src/communication/simulation_test_fixture.js';
import { SimulationGameData } from 'nova/dist/src/client/gamedata/simulation_game_data.js';
import { readJson, buildSceneWorld } from '../ts_harness/scene_world.mjs';

const TYPES = ['Ship', 'Outfit', 'Weapon', 'Planet', 'System', 'Govt', 'Dude', 'Fleet', 'Junk', 'Oops',
    'SpriteSheet', 'Asteroid', 'Mission', 'Pers', 'Cron', 'PlayerStart', 'Rank'];

const [scenePath, outPath] = process.argv.slice(2);
const agg = await getSyntheticGameData();
const ids = await agg.ids;
const data = {};
for (const type of TYPES) {
    if (!ids[type] || !agg.data[type]) continue;
    data[type] = {};
    for (const id of ids[type]) {
        data[type][id] = JSON.parse(JSON.stringify(await agg.data[type].get(id)));
    }
}
const seed = { ids, data, controlBitNamespaces: await agg.controlBitNamespaces, settings: {} };

// Discover the settings files a world build reads: serve them from the
// aggregator through the fetch hook, and refuse anything else loudly.
const fetchImpl = async url => {
    const m = /^\/settings\/(.*)$/.exec(String(url));
    if (m && agg.getSettings) {
        const value = await agg.getSettings(m[1]);
        return { ok: true, status: 200, json: async () => value };
    }
    throw new Error(`seed is missing ${url}`);
};
const probe = new SimulationGameData('', fetchImpl, { seed });
for (const mode of ['reduced', 'full']) {
    await buildSceneWorld(readJson(scenePath), mode, [], probe);
}
seed.settings = { ...probe.settingsRead };
fs.writeFileSync(outPath, JSON.stringify(seed));
console.log(`seed: ${Object.values(data).reduce((a, t) => a + Object.keys(t).length, 0)} records, `
    + `settings ${Object.keys(seed.settings).join(',') || '(none)'} -> ${outPath}`);
process.exit(0);
