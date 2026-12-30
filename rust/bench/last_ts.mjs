// What last_worker.mjs needs of the game's own TypeScript to enter a system as a client does; bundled for Chrome (build_ts_bundle.mjs), and used by last_prep.mjs.
import '../ts_harness/own_checkout.mjs';
import { liveWireCodec, WireMessageType } from 'nova/dist/src/communication/wire_schemas.js';
import { decodeWireOrThrow } from 'nova/dist/src/communication/wire_codec.js';
import { MessageType } from 'nova/dist/src/communication/communicator_message.js';
import { makeSystem } from 'nova/dist/src/nova_plugin/make_system.js';
import { loadWireSnapshotGameData } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { restoreWireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { SimulationGameData } from 'nova/dist/src/client/gamedata/simulation_game_data.js';
import { weaponsLoaded } from './seeded.mjs';
export { makeSystem, loadWireSnapshotGameData, restoreWireWorldSnapshot };

/** The catch-up message of the game's protocol, with a baseline and an empty log. */
export function baselineBytes(snapshot, tick) {
    const rollback = { kind: 'catchUp', tick, settled: tick, records: [], baseline: { tick, snapshot } };
    return liveWireCodec().encode(WireMessageType.encode({ message: { type: MessageType.message, message: { room: 'x', message: { rollback } } } }));
}
/** {tick, snapshot} of it. */
export const baselineOf = bytes => decodeWireOrThrow(liveWireCodec(), WireMessageType, bytes).message.message.message.rollback.baseline;
/** The worker's data, of a seed that holds all it will ask for. */
export const dataOf = seed => weaponsLoaded(new SimulationGameData('', async url => { throw new Error(`the seed is missing ${url}`); }, { seed }), seed);
