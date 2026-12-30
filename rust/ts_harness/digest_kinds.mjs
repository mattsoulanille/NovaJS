// node digest_kinds.mjs [scene.json]
// Prints how nova_ecs hashWorld treats every serializer-registered component
// of the scene's reduced TS world (digest.mjs componentKinds): its codec
// kind (marker, primitive, stat, gameDataRef, animationRef, movementState,
// movementPhysics, fixedPrimitives + the codec's keys, identity, generic +
// the codec's type). A porter writing a digest encoder
// (crates/sim/src/digest/components.rs) starts here.
import { buildSceneWorld, readJson, RUST_DIR } from './scene_world.mjs';
import { componentKinds } from './digest.mjs';
import path from 'node:path';

const scene = readJson(process.argv[2] ?? path.join(RUST_DIR, 'scenes/combat.json'));
const { world } = await buildSceneWorld(scene);
const ks = [...componentKinds(world).values()].sort((a, b) => a.name < b.name ? -1 : 1);
for (const k of ks) {
    const extra = k.fixedKeys ? k.fixedKeys.join(',') : (k.kind === 'generic' || k.kind === 'identity') ? k.codec.name : '';
    console.log(`${k.name}\t${k.kind}\t${extra}`);
}
process.exit(0);
