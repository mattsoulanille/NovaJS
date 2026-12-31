// A recorded room (record_rooms.mjs) in TS: its game data, and its world at its start or at a baseline. For replay_rooms.mjs and bench/bridge/check.mjs.
import './own_checkout.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import v8 from 'node:v8';
import { makeSystem } from 'nova/dist/src/nova_plugin/make_system.js';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { loadWireSnapshotGameData } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { loadOutfitsGameData, loadShipGameData, loadWeaponsGameData } from 'nova/dist/src/nova_plugin/spawn/entity_data_loader.js';
import { SimulationGameDataResource } from 'nova/dist/src/nova_plugin/core/game_data_resource.js';
import { loadInputRecordsGameData } from 'nova/dist/src/communication/simulation_input.js';
import { restoreWireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { sceneGameData } from './scene_world.mjs';
import { loadPlayerData } from './player_scene.mjs';

/** The synthetic set with a recording's patches; each kind of recording has its own. */
const sets = new Map();
let local;
/** What the caller of this process says its rooms are of (`real_joiners.mjs`). */
const ASKED = process.env.NOVA_LOCAL_DATA;
export async function useData(patches, set) {
    // (A room that forgot what it is of would be played on the synthetic set.)
    if (ASKED && set !== ASKED) throw new Error(`WRONG DATA: a room of ${set ? `'${set}'` : 'the synthetic set, or that does not say of which'}, where NOVA_LOCAL_DATA=${ASKED}`);
    // (A recording on this machine's own game data: `set` is 'stock' or 'installed'. One process reads one of them: local_data.mjs.)
    const key = JSON.stringify([set ?? null, patches ?? null]);
    if (!sets.has(key)) {
        // (Asked for the other one, it would give the first, and nothing would match.)
        if (set && set !== (local ??= set)) throw new Error(`rooms on '${local}' and on '${set}' data in one process: give them to two`);
        if (set) process.env.NOVA_LOCAL_DATA = set; else delete process.env.NOVA_LOCAL_DATA;
        const data = await sceneGameData({ slice: 'missions', patches });
        await loadPlayerData(data);
        sets.set(key, data);
    }
    return sets.get(key);
}
/** By which data are known again: all ids there are, and the record of the room's system. (Not every record: that takes minutes of installed data.) */
export async function dataMark(gameData, system) {
    const ids = Object.entries(await gameData.ids).map(([kind, list]) => [kind, [...list].sort()]).sort(([a], [b]) => a < b ? -1 : 1);
    // (Other data may have no such system.)
    return createHash('sha256').update(JSON.stringify([ids, await gameData.data.System.get(system).catch(() => null)])).digest('hex');
}
export function readRoom(file) {
    const room = v8.deserialize(fs.readFileSync(file));
    // (The fuzz harness calls its one archive 'fuzz'; its room is nova:128.)
    if (!room.room.includes(':')) room.room = 'nova:128';
    return room;
}


/** What a joiner of a scene lacks and its server has, for these scenes alone and each with its reason, so that no other gap goes unseen. The report says each time what was staged so. */
const BY_HAND = {
    // No bug: a joiner stages what the persons of the system's cast grant, and the scene's are not of it.
    player_boarding: { outfits: ['nova:130', 'nova:134', 'nova:143'], why: 'the gift of a person whom only the scene has' },
};
export const byHand = new Set();
async function stageByHand(world, snapshot, room) {
    // (No bug either: the tables of the system are what a joiner stages its spawner's shïps by, and a scene's spawner has its own.)
    if (room.tables?.length) {
        const wëaps = new Set();
        for (const id of room.tables) await loadShipGameData(world.resources.get(SimulationGameDataResource), id, wëaps);
        await loadWeaponsGameData(world, wëaps);
        byHand.add(`shïp ${room.tables.join(', ')} (the tables of the scene's spawner)`);
    }
    const { outfits = [], why } = BY_HAND[room.scene] ?? {}, of = name => snapshot.entities.flatMap(e => e.components.filter(c => c[0] === name).map(c => c[1]));
    const gifts = new Set(of('Booty').flatMap(b => b.grant?.outfits ?? []));
    const given = outfits.filter(id => gifts.has(id));
    if (given.length) { await loadOutfitsGameData(world, given); byHand.add(`${given.map(id => `oütf ${id}`).join(', ')} (${why})`); }
}

/** A world of the room at its start: genesis, or a baseline. */
export async function worldAt(room, start, records, gameData, mode = 'node') {
    if (room.data !== undefined && room.data !== await dataMark(gameData, room.room)) throw new Error('WRONG DATA: the room was made on other data than it is played on');
    const world = await makeSystem(room.room, gameData, mode);
    if (start) {
        const snapshot = v8.deserialize(start.snapshot);
        await loadWireSnapshotGameData(world, snapshot);
        await stageByHand(world, snapshot, room);
        restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);
    }
    await loadInputRecordsGameData(world, structuredClone(records));
    return world;
}

export const byTick = records => {
    const by = new Map();
    for (const r of records) by.set(r.tick, [...by.get(r.tick) ?? [], r]);
    return by;
};
