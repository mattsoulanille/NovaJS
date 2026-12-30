// node compare_digests.mjs <a_digest.jsonl> <b_digest.jsonl>
//     [--allow <nova_sim>]                                    refuse TS components Rust cannot encode
//     [--diagnose <scene.json> <inputs.json> <bundle.json> <nova_sim>]   token diff on a mismatch
//
// Compares two whole-state digest files (ts_harness/digest.mjs digestLine,
// sim::digest::digest_line) checkpoint by checkpoint. Prints "DIGEST OK"
// or the first differing checkpoint with nova_ecs diffSimulationHashes'
// list of differing resources/entities; --diagnose then re-derives both
// sides' token streams at that tick and names the first differing
// component value of each differing entity.
import './own_checkout.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { diffSimulationHashes } from 'nova_ecs/plugins/world_hash';
import { readScene } from './visitors.mjs';

const lines = p => fs.readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
const asHash = d => ({
    hash: d.hash, entityHash: d.entityHash,
    resources: new Map(Object.entries(d.resources)), entities: new Map(Object.entries(d.entities)),
});
const arg = (flag, n) => {
    const i = process.argv.indexOf(flag);
    return i < 0 ? undefined : process.argv.slice(i + 1, i + 1 + n);
};

export function refusals(tsLines, encodable) {
    const allowed = new Set(encodable);
    const out = new Map();
    for (const l of tsLines) {
        for (const [name, uuid] of Object.entries(l.comps ?? {})) {
            if (!allowed.has(name) && !out.has(name)) out.set(name, `${uuid} at tick ${l.tick}`);
        }
    }
    return out;
}

async function diagnose(tick, diffs, [scenePath, inputsPath, bundlePath, nativePath]) {
    const { buildSceneWorld, readJson, applyInputs } = await import('./scene_world.mjs');
    const { applyPlayerRecords, recordsByTick, stageRecords } = await import('./player_scene.mjs');
    const { digestTokens } = await import('./digest.mjs');
    const scene = readScene(scenePath), inputs = readJson(inputsPath);
    const { world, gameData } = await buildSceneWorld(scene);
    await (await import('./missions_scene.mjs')).stageInputShips(scene, world, gameData, inputs);
    await stageRecords(world, inputs);
    const records = recordsByTick(inputs);
    for (let t = 0; t < tick; t++) {
        applyInputs(world, scene, inputs.frames[t]);
        applyPlayerRecords(world, records, t);
        world.step();
    }
    const ts = digestTokens(world);
    // NOVA_SIM_EXTRA: extra digest-tokens args (digest_perturb.sh passes the
    // test perturbation through, so the Rust side shows it).
    const extra = (process.env.NOVA_SIM_EXTRA ?? '').split(' ').filter(Boolean);
    const rs = JSON.parse(execFileSync(nativePath, ['digest-tokens', bundlePath, inputsPath, String(tick), ...extra],
        { maxBuffer: 1 << 28 }).toString());
    const byUuid = d => new Map(d.entities.map(e => [e.uuid, e]));
    const [tsE, rsE] = [byUuid(ts), byUuid(rs)];
    const show = toks => JSON.stringify(toks);
    for (const r of ts.resources) {
        const o = rs.resources.find(x => x.name === r.name);
        if (show(r.tokens) !== show(o?.tokens)) console.log(`  resource ${r.name}: TS ${show(r.tokens)} vs Rust ${show(o?.tokens)}`);
    }
    const uuids = new Set([...tsE.keys(), ...rsE.keys()]);
    let shown = 0;
    for (const uuid of uuids) {
        const a = tsE.get(uuid), b = rsE.get(uuid);
        if (!a || !b) { console.log(`  ${uuid}: only in ${a ? 'TS' : 'Rust'}`); continue; }
        if ((a.name ?? null) !== (b.name ?? null)) console.log(`  ${uuid}: entity name TS ${JSON.stringify(a.name)} vs Rust ${JSON.stringify(b.name)}`);
        const ca = new Map(a.comps.map(c => [c.name, c.tokens])), cb = new Map(b.comps.map(c => [c.name, c.tokens]));
        for (const name of new Set([...ca.keys(), ...cb.keys()])) {
            const ta = ca.get(name), tb = cb.get(name);
            if (!ta || !tb) { console.log(`  ${uuid} ${name}: only in ${ta ? 'TS' : 'Rust'}`); continue; }
            if (show(ta) === show(tb)) continue;
            let k = 0;
            while (k < ta.length && k < tb.length && show(ta[k]) === show(tb[k])) k++;
            console.log(`  ${uuid} ${name}: first difference at token ${k}: TS ${show(ta.slice(Math.max(0, k - 3), k + 3))} vs Rust ${show(tb.slice(Math.max(0, k - 3), k + 3))}`);
            if (++shown >= 20) return;
        }
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const [aPath, bPath] = process.argv.slice(2);
    const a = lines(aPath), b = lines(bPath);
    const allow = arg('--allow', 1);
    if (allow) {
        const encodable = JSON.parse(execFileSync(allow[0], ['digest-components']).toString());
        const refused = refusals(a, encodable);
        if (refused.size) {
            for (const [name, where] of refused) {
                console.log(`DIGEST REFUSED: TS component ${name} (first on ${where}) has no Rust digest ` +
                    'encoder (crates/sim/src/digest/components.rs); its owning domain must port it');
            }
            process.exit(1);
        }
    }
    if (a.length !== b.length || a.some((l, i) => l.tick !== b[i].tick)) {
        console.log(`DIGEST DIVERGED: checkpoint ticks differ: [${a.map(l => l.tick)}] vs [${b.map(l => l.tick)}]`);
        process.exit(1);
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i].hash === b[i].hash) continue;
        const diffs = diffSimulationHashes(asHash(a[i]), asHash(b[i]));
        console.log(`DIGEST DIVERGED at checkpoint tick ${a[i].tick} (first differing): ${a[i].hash} vs ${b[i].hash}` +
            (i > 0 ? ` (previous checkpoint tick ${a[i - 1].tick} identical)` : ''));
        for (const d of diffs.slice(0, 20)) console.log(`  ${d}`);
        if (diffs.length > 20) console.log(`  ... ${diffs.length - 20} more`);
        const dx = arg('--diagnose', 4);
        if (dx) await diagnose(a[i].tick, diffs, dx);
        process.exit(1);
    }
    const lastL = a[a.length - 1];
    console.log(`DIGEST OK: ${a.length} checkpoints identical (ticks ${a.map(l => l.tick).join(',').replace(/^(\d+,\d+,).*(,\d+,\d+)$/, '$1...$2')}); ` +
        `${Object.keys(lastL.entities).length} entities at the last, resources ${Object.keys(lastL.resources).join('/')}`);
    process.exit(0);
}
