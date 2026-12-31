// Both engines at once (comparing_core.ts) as the second core of `late_inputs_fuzz.mjs --cores=scripts/lib/both_cores.mjs`: a difference is
// written to the file that NOVA_DIFFERENCE names, for rust/ts_harness/replay_difference.mjs.
import fs from 'node:fs';
import { startBuiltEngine } from '../../dist/src/rust_engine/built_engine.js';
import { comparingCoreFactory } from '../../dist/src/rust_engine/comparing_core.js';
import { makeSystem } from '../../dist/src/nova_plugin/make_system.js';
import { SystemIdResource } from '../../dist/src/nova_plugin/core/index.js';

export const givesStates = false;

let engine;
export async function prepareCore(world, gameData) {
    engine ??= startBuiltEngine(gameData);
    return await comparingCoreFactory(await engine, world,
        () => makeSystem(world.resources.get(SystemIdResource), gameData, 'worker'),
        ({ report }) => {
            if (process.env.NOVA_DIFFERENCE) { fs.writeFileSync(process.env.NOVA_DIFFERENCE, report); }
        });
}
