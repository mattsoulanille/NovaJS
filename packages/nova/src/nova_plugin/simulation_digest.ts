import { hashSimulation, SimulationHash } from "nova_ecs/plugins/world_hash";
import { World } from "nova_ecs/world";
import { PEER_LOCAL_COMPONENTS } from "./player/index.js";
import { SIMULATION_DIGEST_RESOURCES } from "./snapshot_policies.js";

/**
 * The SIMULATION digest every desync comparison uses (#398): checkpoint
 * hashes peers send, the archive's reference hashes, the determinism
 * harness and the incident tooling. It is nova_ecs hashWorld's
 * order-independent entity hash (peer-local components excluded)
 * combined with the simulation resources (snapshot_policies.ts
 * SIMULATION_RESOURCES: time, RNG state, id counter), so a divergence in
 * the RNG or the id counter shows at the very next digest, not only once
 * it reaches an entity. `resources` and `entities` name what differs
 * (nova_ecs diffSimulationHashes).
 */
export function hashSimulationState(world: World,
    excludeComponents: ReadonlySet<string> = PEER_LOCAL_COMPONENTS): SimulationHash {
    return hashSimulation(world, SIMULATION_DIGEST_RESOURCES, excludeComponents);
}
