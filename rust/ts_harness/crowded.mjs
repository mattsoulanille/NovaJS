#!/usr/bin/env node
// A scene with so many npcs more: node ts_harness/crowded.mjs <scene.json> <how many> <out.json> [--seed 1]
// back_at_once with 125 of them (all of one govt, or they thin each other out) has 126 ships and four pilots who come and go, so it crosses 128 ships, a room's most, some fifty times. For kept_rooms.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { draws } from './late_room.mjs';

const args = process.argv.slice(2), i = args.indexOf('--seed'), seed = i < 0 ? 1 : Number(args.splice(i, 2)[1]), [from, n, to] = args;
if (!to) { console.error('usage: see the head of crowded.mjs'); process.exit(2); }
const scene = JSON.parse(fs.readFileSync(from, 'utf8')), rand = draws(seed), by = r => Math.round((2 * rand() - 1) * r), pick = l => l[Math.floor(rand() * l.length)];
const crowd = Array.from({ length: Number(n) }, (_, k) => ({ uuid: `crowd${k}`, shipId: pick(['nova:128', 'nova:129', 'nova:133']), aiType: 3, govt: 'nova:129',
    x: by(2500), y: by(2500), rotation: rand() * 6, vx: by(80), vy: by(80) }));
fs.writeFileSync(to, JSON.stringify({ ...scene, name: path.basename(to, '.json'), overShipCap: true, npcs: [...scene.npcs, ...crowd] }));
