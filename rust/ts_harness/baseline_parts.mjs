#!/usr/bin/env node
// What is in a TS baseline (DESIGN_BASELINE.md section 1): node rust/ts_harness/baseline_parts.mjs <room files of record_rooms.mjs...>
// Per kind of entity and component: in how many baselines, how it crosses, whether the digest has it, and its fields. And
// what does not cross: components that the joiner derives, and any for which there is no way.
import './own_checkout.mjs';
import fs from 'node:fs';
import v8 from 'node:v8';
const { makeSystem } = await import('nova/dist/src/nova_plugin/make_system.js');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { SnapshotPoliciesResource } = await import('nova_ecs/plugins/snapshot_plugin');
const { PEER_LOCAL_COMPONENTS } = await import('nova/dist/src/nova_plugin/player/index.js');
const { sceneGameData } = await import('./scene_world.mjs');
const say = console.log;
console.log = console.warn = console.info = () => { };
const world = await makeSystem('nova:128', await sceneGameData({ slice: 'missions' }), 'node');
const policies = world.resources.get(SnapshotPoliciesResource), serializer = world.resources.get(SerializerResource);
const kindOf = names => names.has('ControlledBy') ? 'pilot' : names.has('Ship') ? 'ship' : names.has('ProjectileData') ? 'projectile' : names.has('BeamData') ? 'beam' : names.has('Asteroid') ? 'asteroid' : names.has('Planet') ? 'stellar' : `other (${[...names].filter(n => !/Movement|Multiplayer|CreateTime|Animation|ProjectileFireTime/.test(n)).slice(0, 3).join(', ')})`;
const seen = new Map();
let baselines = 0;
for (const file of process.argv.slice(2)) for (const { snapshot } of v8.deserialize(fs.readFileSync(file)).baselines) {
    const wire = v8.deserialize(snapshot), here = new Set();
    baselines++;
    for (const [kind, components] of [['singleton', wire.singleton], ...wire.entities.map(e => [kindOf(new Set(e.components.map(([n]) => n))), e.components])]) {
        for (const [name, value, way] of components) {
            const key = `${name}\t${way}`, s = seen.get(key) ?? { kinds: new Map(), fields: new Set() };
            if (!here.has(`${key}\t${kind}`)) { here.add(`${key}\t${kind}`); s.kinds.set(kind, (s.kinds.get(kind) ?? 0) + 1); }
            if (value && typeof value === 'object' && !Array.isArray(value)) for (const f of Object.keys(value)) s.fields.add(f);
            seen.set(key, s);
        }
    }
}
const hashed = name => serializer.componentsByName.has(name) ? PEER_LOCAL_COMPONENTS.has(name) ? 'peer-local, not hashed' : 'hashed' : 'NOT hashed';
say(`${baselines} baselines\n\n| Component | crosses by | digest | in baselines, by kind | fields |\n|---|---|---|---|---|`);
for (const [key, s] of [...seen].sort()) { const [name, way] = key.split('\t'); say(`| ${name} | ${way} | ${hashed(name)} | ${[...s.kinds].map(([k, n]) => `${k} ${n}`).join(', ')} | ${[...s.fields].join(' ').slice(0, 160)} |`); }
const never = [...serializer.componentsByName.keys()].filter(n => ![...seen.keys()].some(k => k.startsWith(`${n}\t`)));
say(`\nThe serializer knows, and none of these baselines had: ${never.join(', ')}`);
say(`\nNot sent, derived by the joiner: always ${[...policies.wireDerived].map(c => c.name).join(', ')}; of some entities ${[...policies.wireDerivedPredicates.keys()].map(c => c.name).join(', ')}`);
say(`\nNot sent, skipped: ${[...policies.components].filter(([c, p]) => p.policy === 'skip' && !serializer.hasComponent(c)).map(([c]) => c.name).join(', ')}`);
process.exit(0);
