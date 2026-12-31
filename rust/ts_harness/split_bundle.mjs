#!/usr/bin/env node
// Turns a bundle from before the engine made its spawned ships itself into the two files of today: the bundle, and
// beside it (<out>.ships.json) TypeScript's own of those ships, for `nova_sim derive`.
//   node ts_harness/split_bundle.mjs <old.json> <out.json>
import fs from 'node:fs';
import { shipsFile, writeBundle } from './bundle_text.mjs';

const [from, to] = process.argv.slice(2);
if (!to?.endsWith('.json')) throw new Error('usage: split_bundle.mjs <old.json> <out.json>');
const { added, missionShips, refusedShips, oddRounds, oddCounts, ...bundle } = JSON.parse(fs.readFileSync(from, 'utf8'));
const { spawnTemplates, fighterTemplates, ...travel } = bundle.travel;
if (!spawnTemplates) throw new Error(`${from}: no old bundle (it has no travel.spawnTemplates)`);
writeBundle(to, { ...bundle, travel, tsShips: { spawnTemplates, beyond: Object.keys(spawnTemplates), fighterTemplates: fighterTemplates ?? {}, added: added ?? [], missionShips: missionShips ?? [],
    ...(refusedShips ? { refusedShips } : {}), ...(oddRounds ? { oddRounds } : {}), ...(oddCounts ? { oddCounts } : {}) } });
console.log(`${to} and ${shipsFile(to)}`);
