// Records the rooms that TS's own servers and netcode drivers play (DESIGN_DERIVE.md section 10,
// "Real client play"). A Node preload: nothing in packages/ is changed.
//
//   NOVA_RECORD_ROOMS=<dir> NOVA_RECORD_LABEL=<driver> \
//       node --import <this file> <a script that has a server in it>
//   (a server that a script spawns: NODE_OPTIONS="--import <this file>")
//
// A room is what its RoomArchive simulates, so a recording is: the input records in the order the archive
// applied them, from tick 0 (kept from the relay as it trims its log), the archive's digest every 60 ticks,
// and the baselines it captured, each what a late joiner gets. One file per room, a V8 serialization, for
// JSON would lose -0 and undefined: replay_rooms.mjs reads it. Written when the archive closes and as the
// process exits.
//
//   NOVA_RECORD_PATCHES=<json>   {type: {id: partial record}}, as a scene's `patches`: the server's own game data, which its
//                                clients get from it, with these over it. The recording holds them, for the replay
//   NOVA_RECORD_SEED=<n>         the rooms' seeds come from this and not from the system
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { RoomArchive } from 'nova/dist/src/communication/room_archive.js';
import { RollbackRelay } from 'nova/dist/src/communication/rollback_relay.js';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';

const DIR = process.env.NOVA_RECORD_ROOMS;
const LABEL = process.env.NOVA_RECORD_LABEL ?? 'room';
/** Which of the installed data it is played on, 'stock' or 'installed' (NOVA_LOCAL_DATA for the replay); nothing: what the server was given is the synthetic set. */
const SET = process.env.NOVA_RECORD_SET;
const PATCHES = process.env.NOVA_RECORD_PATCHES ? JSON.parse(fs.readFileSync(process.env.NOVA_RECORD_PATCHES, 'utf8')) : undefined;
/** archive -> its recording. (Strong: it is written at the exit, too.) */
const rooms = new Map();
/** relay -> the records it has trimmed off its log, in order. */
const trimmed = new WeakMap();
/** record -> the tick the relay was at as it came: `arrived` of the recording, beside `records`. (Nothing for the server's own.) Where it is past the record's own, the archive and the other pilots had it late. */
const arrived = new WeakMap();
let count = 0;

function recordingOf(archive) {
    if (!rooms.has(archive)) {
        rooms.set(archive, { label: LABEL, argv: process.argv.slice(2), room: archive.name ?? 'nova:128',
            file: path.join(DIR, `${LABEL}_${process.pid}_${String(count++).padStart(3, '0')}.room`),
            patches: PATCHES, ...(SET ? { set: SET } : {}), endTick: 0, records: [], hashes: {}, baselines: [], refusals: [] });
    }
    return rooms.get(archive);
}

/** What the archive has now, that the recording does not. */
function take(archive) {
    const r = recordingOf(archive);
    if (archive.quarantined) r.quarantined = true;
    r.endTick = archive.tick;
    for (const [tick, hash] of archive.recentHashes) r.hashes[tick] = hash;
    for (const { tick, snapshot } of archive.baselines()) {
        // (Copied now: nothing says that a snapshot stays as it was.)
        if (!r.baselines.some(b => b.tick === tick)) r.baselines.push({ tick, snapshot: v8.serialize(snapshot) });
    }
    return r;
}

function write(archive) {
    const { file, ...r } = take(archive);
    const relay = archive.relay;
    r.records = [...trimmed.get(relay) ?? [], ...relay.inputLog].filter(({ tick }) => tick <= r.endTick);
    r.arrived = r.records.map(x => arrived.get(x) ?? null);
    if (r.endTick > 0) fs.writeFileSync(file, v8.serialize(r));
}

/** (As scene_world.mjs mergePatch, which would bring the whole simulation in here.) */
function merge(into, patch) {
    for (const [k, v] of Object.entries(patch)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && into[k] && typeof into[k] === 'object' && !Array.isArray(into[k])) merge(into[k], v);
        else into[k] = v;
    }
}
if (DIR && PATCHES) {
    // The constructor calls this once its tables stand, before anybody can read one.
    const { getPreloadData } = GameDataAggregator.prototype;
    GameDataAggregator.prototype.getPreloadData = function () {
        for (const [type, records] of Object.entries(PATCHES)) {
            const table = this.data[type], load = table.getFunction, done = new Set();
            table.getFunction = async (id, priority) => {
                const record = await load(id, priority);
                if (records[id] && !done.has(id)) { done.add(id); merge(record, records[id]); }
                return record;
            };
        }
        return getPreloadData.call(this);
    };
}
if (DIR && process.env.NOVA_RECORD_SEED !== undefined) {
    // mintRoomSeed (rollback_relay.ts) is the one that asks for a single word.
    const { getRandomValues } = globalThis.crypto;
    let word = Number(process.env.NOVA_RECORD_SEED) >>> 0;
    globalThis.crypto.getRandomValues = function (into) {
        if (!(into instanceof Uint32Array) || into.length !== 1) return getRandomValues.call(globalThis.crypto, into);
        word = (word + 0x9E3779B9) >>> 0;
        let x = Math.imul(word ^ (word >>> 16), 0x85EBCA6B);
        x = Math.imul(x ^ (x >>> 13), 0xC2B2AE35);
        into[0] = (x ^ (x >>> 16)) >>> 0;
        return into;
    };
}

if (DIR) {
    fs.mkdirSync(DIR, { recursive: true });
    const { trimLog, handleMessage } = RollbackRelay.prototype;
    RollbackRelay.prototype.handleMessage = function (...args) {
        const had = this.inputLog.length;
        try { return handleMessage.apply(this, args); } finally { for (const record of this.inputLog.slice(had)) arrived.set(record, this.tick); }
    };
    RollbackRelay.prototype.trimLog = function (upto) {
        const gone = this.inputLog.filter(record => record.tick <= upto);
        trimmed.set(this, [...trimmed.get(this) ?? [], ...gone]);
        return trimLog.call(this, upto);
    };
    const { update, close } = RoomArchive.prototype;
    RoomArchive.prototype.update = async function () {
        try {
            return await update.call(this);
        } finally {
            take(this);
        }
    };
    RoomArchive.prototype.close = function () {
        if (rooms.has(this)) {
            write(this);
            rooms.delete(this);
        }
        return close.call(this);
    };
    process.on('exit', () => { for (const archive of rooms.keys()) write(archive); });
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
}
