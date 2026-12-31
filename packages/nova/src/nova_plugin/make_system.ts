import { installDeterministicMath } from "nova_ecs/deterministic_math";
import { MultiplayerData, MultiplayerDataType } from "nova_ecs/plugins/multiplayer_plugin";
import { Serializer, SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import { Random, RandomResource } from "nova_ecs/plugins/random_plugin";
import { useFixedTimestep } from "nova_ecs/plugins/time_plugin";
import { fnv1a } from "nova_ecs/plugins/world_hash";
import { World } from "nova_ecs/world";
import {
    buildNpcSpawnTables, DefenseFleetsResource, installReinforcements,
    loadEntityGameData, stageDefenseFleets, stageReinforcements,
} from "./spawn/index.js";
import { configureSnapshotPolicies } from "./snapshot_policies.js";
import { DEFAULT_MISSILE_GUIDANCE, MissileGuidanceResource } from "./combat/index.js";
import { SystemInterferenceResource } from "./combat/index.js";
import { CacheMissPolicyResource, defaultCacheMissPolicy, IdFactory, IdFactoryResource, StagedWeaponIds } from "./core/index.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { loadAsteroidGameData, spawnAsteroids } from "./combat/index.js";
import { spawnNpcs } from "./spawn/index.js";
import { deriveEntityComponents, SimulationGameDataResource } from "./core/index.js";
import { makePlanet } from "./travel/index.js";
import { Platform, PlatformResource } from "./core/index.js";
import { GovtsResource, LegalGeography, LegalGeographyResource, lawSystemOf } from "./reputation/index.js";
import { SystemIdResource } from "./core/index.js";
import { SystemPlugin } from "./system_plugin.js";
import { assertWireRegistryCovers } from "../communication/wire_snapshot_components.js";


/** The simulation runs at a fixed 60Hz. */
export const SIMULATION_STEP_MS = 1000 / 60;

export interface MakeSystemOptions {
    /**
     * Whether to populate the system with its NPC traffic (sÿst
     * DudeTypes / flët fleets). Defaults to true. Genesis state must
     * be identical for every world in a room, so every peer AND the
     * server archive must build the system with the same value; the
     * opt-out exists for choreography-sensitive tests and benchmarks
     * that need a controlled battlefield (the same reason the bay-
     * escort spec pinned itself to an asteroid-free system).
     */
    npcs?: boolean;
}

export async function makeSystem(systemId: string, gameData: SimulationGameDataInterface,
    platformOverride?: Platform, options: MakeSystemOptions = {}) {
    // Every context that simulates builds its worlds here (the browser
    // sim worker, the server's archive, node workers, tests), so this
    // is the chokepoint that makes Math's trig bit-identical across
    // engines before any world steps. Display-only contexts (the
    // browser main thread) never call this and keep native Math.
    installDeterministicMath();
    const world = new World(systemId);

    world.resources.set(SimulationGameDataResource, gameData);
    world.resources.set(SystemIdResource, systemId);
    // Deterministic randomness and entity id allocation for simulation
    // code. Seeded per system so different systems behave differently
    // while identical runs stay identical. This is the GENESIS seed: in
    // a server room the relay's `roomSeed` record reseeds it at tick 1
    // for that room instance (spawn/spawn_bits.ts), so every world of
    // the room builds this same genesis and the log makes it the room's
    // own; a world no seed reaches keeps it. The id factory is PREFIXED
    // with the system id so no two worlds can mint the same uuid: a
    // uuid carried across a transition (a target, an aggressor) then
    // names nothing in the destination rather than an unrelated ship
    // (issue #32; see IdFactory).
    world.resources.set(RandomResource, new Random(fnv1a(systemId)));
    world.resources.set(IdFactoryResource, new IdFactory(systemId));
    // Guided-missile steering mode. Set here (the deterministic World builder
    // that every client and the server's RoomArchive run) so it is identical
    // for every peer in a room, satisfying the rollback determinism
    // constraint. To change the game-wide default, edit
    // DEFAULT_MISSILE_GUIDANCE in guidance.ts ('smart' = hard-to-dodge
    // leading missiles; 'simple' = dodgeable point-at-current-position).
    world.resources.set(MissileGuidanceResource, { mode: DEFAULT_MISSILE_GUIDANCE });
    // Which weapons' closures this world has staged. Simulation worlds
    // stage entities (loadEntityGameData et al.); the dev warning on a
    // bare WeaponEntries.get (#279) keys off this. Worlds that never
    // stage anything (the ship builder, the display world) leave it
    // unset, and the warning stays off there.
    world.resources.set(StagedWeaponIds, new Set<string>());
    // A ProvideFromCache miss in a simulation world is a staging bug:
    // a hard error in development, a retry in production (#345).
    world.resources.set(CacheMissPolicyResource, defaultCacheMissPolicy());
    if (platformOverride) {
        world.resources.set(PlatformResource, platformOverride);
    }
    await world.addPlugin(SystemPlugin);
    world.resources.get(SerializerResource)?.addComponent(MultiplayerData, MultiplayerDataType);
    // Simulation worlds run on a fixed timestep with deterministic,
    // 0-based time. Whoever steps the world converts real elapsed time
    // into a number of steps.
    useFixedTimestep(world, SIMULATION_STEP_MS);

    configureSnapshotPolicies(world);
    // Every component this world can put on the wire must be typed by
    // the socket schema's world-independent registry; one the registry
    // lacks fails here, by name, rather than crossing opaquely.
    assertWireRegistryCovers(world);

    // Load the system's planets before the world ever steps: the
    // simulation must not resolve data asynchronously mid-simulation,
    // so all entities are fully loaded before they are inserted.
    //
    // ONE STAGING PHASE, THEN THE ORDERED BUILD (#368). Everything below
    // up to the Promise.all is REQUESTED TOGETHER: the client batches
    // every get issued in one tick into one round trip, so the cost of
    // genesis is the depth of the deepest dependency chain (sÿst ->
    // düde -> shïp -> oütf -> wëap -> its sub/bay ship ...), not the
    // number of things staged. Awaiting the stellars, the asteroid
    // types, the düdes, the flëts and the përs one after another cost
    // hundreds of sequential round trips — about a minute per system
    // entry on the deployed server. The staging touches only caches
    // (and the world's WeaponEntries, keyed by id), never the Random,
    // the id factory or the entity map; the entities are then built in
    // their fixed order, from staged data, exactly as before.
    const [systemData, allIds] = await Promise.all([
        gameData.data.System.get(systemId), gameData.ids]);
    // Stage EVERY gövt (they are tiny) and publish them as a resource
    // in sorted-id order: ränk revocation and criminal-hostility
    // checks consult arbitrary govts synchronously, and the
    // sorted order makes record-map materialization deterministic on
    // every peer regardless of the data source's id ordering.
    const govtEntries = Promise.all([...allIds.Govt].sort().map(
        async id => [id, await gameData.data.Govt.get(id)] as const));
    // Stage EVERY ränk, for exactly the govts' reason: they are tiny (31
    // in stock data) and the SIMULATION reads them synchronously through
    // `getCached`.
    //
    // Nothing else stages them. The preload bundle carries Outfit, Ship
    // and System; entity staging (entity_data_loader) adds a ship's Govt.
    // A simulation world runs in its own worker — and its own server
    // archive, and its own node worker — each with its own game-data
    // cache, and a ränk resource had never been fetched into any of them.
    // Three privileges were therefore dead in the simulation while the
    // MAIN THREAD's display world, which loads the ränk table for the
    // spaceport dialogs, believed they were live:
    //
    //   0x0200 "all planets of the affiliated government will let the
    //          player land regardless of their MinStatus field" —
    //          AttemptLandingSystem's clearance (planet_plugin's
    //          stellarClearanceFor) and applyHail's. This is the stock
    //          HYPERGATE NETWORK's only key: ränk nova:147 opens the 19
    //          MinStatus-32767 gates, and with the read cold they stayed
    //          shut however the mission ended.
    //   0x0400 "player can always request battle assistance" — applyHail,
    //          an input-apply path replayed on every peer, so a warm peer
    //          set AssistingComponent and a cold one did not: a straight
    //          state fork.
    //   0x0100 "ships of the affiliated government will not automatically
    //          attack the player" — the NPC dispositions. That one is
    //          additionally BAKED into synced state at grant time
    //          (rank_logic.ts's suppressAggressionGovts), because it is
    //          read in a per-tick cross-entity sweep and should cost no
    //          data lookup at all; this staging is what makes the bake's
    //          own inputs, and the two remaining readers, warm.
    //
    // Staging the WHOLE table rather than the ranks an entity happens to
    // hold is what makes it complete: a rank granted mid-flight (a përs
    // ship offer's OnAccept `Kxxx`) reaches other peers as a state delta
    // that carries no game data with it, so per-entity staging would warm
    // the granting peer's cache and nobody else's.
    const ranks = Promise.all([...allIds.Rank].sort().map(
        id => gameData.data.Rank.get(id)));
    // Stage EVERY jünk, for the govts' reason: they are tiny (23 in stock
    // data) and the contraband scan (npc/contraband_target.ts) reads a
    // ship's jünk ScanMasks synchronously through `getCached`. A hold's
    // jünk changes in flight (plunder, scooped debris) and those changes
    // reach other peers as state carrying no game data, so per-entity
    // staging would warm only the peer that made them.
    const junks = Promise.all([...allIds.Junk].sort().map(
        id => gameData.data.Junk.get(id)));
    // Stage EVERY sÿst, for the legal-record spread (ruling #380,
    // reputation/system_records.ts): a crime here changes the record of
    // every system linked to this one, however far, each judged by ITS
    // owner's penalties, and the walk goes by map position. The kill
    // credit reads them synchronously mid-step, so they are staged here
    // on every peer — the browser worker has them warm from the preload
    // bundle, but the server archive stages only this system and its
    // links otherwise — and reduced to what the rule reads (owner, links,
    // position) in LegalGeographyResource.
    const allSystems = Promise.all([...allIds.System].sort().map(
        id => gameData.data.System.get(id)));
    // Stage the linked systems' metadata too: starting a hyperspace
    // jump reads the destination's map position synchronously
    // (getCached) to compute the travel heading, and every peer builds
    // its world through here, so the cache is warm on all of them.
    const links = Promise.all(systemData.links.map(link =>
        gameData.data.System.get(link)));
    // The stellars, made in sÿst order and staged together.
    const planets = (async () => {
        const planetDatas = await Promise.all(systemData.planets.map(
            planetId => gameData.data.Planet.get(planetId)));
        const entities = planetDatas.map(planetData => {
            const planet = makePlanet(planetData);
            planet.components.set(MultiplayerData, { owner: 'server' });
            return planet;
        });
        await Promise.all(entities.map(
            planet => loadEntityGameData(world, planet)));
        return entities;
    })();
    // The asteroid types' closures (spawnAsteroids re-reads them from
    // the cache) and the NPC/përs spawn tables (handed to spawnNpcs).
    const asteroidTypes = Promise.all(systemData.asteroids > 0
        ? systemData.asteroidTypes.map(typeId =>
            loadAsteroidGameData(gameData, typeId))
        : []);
    const npcTables = options.npcs !== false
        ? buildNpcSpawnTables(world, systemId, systemData) : undefined;
    // The system's reinforcement fleet (sÿst ReinfFleet; spawn/
    // reinforcements.ts), staged whether or not the traffic is: nothing
    // calls it but a player's hit on a ship of its govt's side, or such
    // a ship starting an attack on a player, which a controlled
    // battlefield stages deliberately.
    const reinforcements = stageReinforcements(world, systemData);
    // The stellars' defence fleets (spöb DefenseDude / DefCount;
    // encounters/tribute.ts): launched by a demand for tribute, mid-step,
    // so every düde's ships are staged here.
    const defenseFleets = stageDefenseFleets(world, systemData);
    const [govts, , , planetEntities, , , , systems, reinforcementFleet,
        stagedDefenseFleets] =
        await Promise.all([govtEntries, ranks, links, planets,
            asteroidTypes, npcTables, junks, allSystems, reinforcements,
            defenseFleets]);

    world.resources.set(GovtsResource, new Map(govts));
    world.resources.set(DefenseFleetsResource, stagedDefenseFleets);
    world.resources.set(LegalGeographyResource,
        new LegalGeography(systems.map(lawSystemOf), govts));
    // The system's inherent sensor interference confuses Seeker 0x0008 missiles
    // (see jamming_plugin.ts). Set deterministically here, before the world
    // steps, so it is identical for every peer in a room.
    world.resources.set(SystemInterferenceResource,
        { interference: systemData.interference });
    systemData.planets.forEach((planetId, index) => {
        const planet = planetEntities[index]!;
        deriveEntityComponents(world, planet);
        world.entities.set(`planet ${planetId}`, planet);
    });

    // Spawn the system's asteroid field. Deterministic: every peer
    // draws the same positions from the same per-system Random and
    // allocates the same entity ids.
    await spawnAsteroids(world, systemData);

    // Populate the system's NPC traffic (same determinism story: the
    // spawn table and initial population come from the per-system
    // seeded Random, with all game data staged before the world
    // steps).
    if (npcTables) {
        await spawnNpcs(world, systemId, systemData, npcTables);
    }
    if (reinforcementFleet) {
        installReinforcements(world, reinforcementFleet);
    }

    return world;
}

const simulationSerializers =
    new WeakMap<SimulationGameDataInterface, Promise<Serializer>>();

/**
 * Builds and caches the simulation `Serializer` bound to `gameData` (for
 * resolving game-data reference codecs on the main thread) without staging or
 * spawning a system world and without installing deterministic Math/Array.sort
 * overrides on the main thread.
 *
 * Every serializer codec registered by `SystemPlugin` depends only on
 * `gameData`, never on `systemId` or system entities. Caching per `gameData`
 * instance avoids rebuilding a throwaway simulation world on every jump.
 */
export function makeSimulationSerializer(
    gameData: SimulationGameDataInterface): Promise<Serializer> {
    let cached = simulationSerializers.get(gameData);
    if (!cached) {
        cached = buildSimulationSerializer(gameData);
        simulationSerializers.set(gameData, cached);
        cached.catch(() => {
            if (simulationSerializers.get(gameData) === cached) {
                simulationSerializers.delete(gameData);
            }
        });
    }
    return cached;
}

/**
 * A world with every simulation plugin and nothing in it: no system staged,
 * no entity, no deterministic Math installed. What depends on the plugins
 * alone can be read off it: the serializer, the system order.
 */
export async function makeEmptySimulationWorld(
    gameData: SimulationGameDataInterface, platform: Platform): Promise<World> {
    const world = new World('simulation-serializer');
    world.resources.set(SimulationGameDataResource, gameData);
    world.resources.set(SystemIdResource, 'simulation-serializer');
    world.resources.set(RandomResource, new Random(0));
    world.resources.set(IdFactoryResource, new IdFactory('simulation-serializer'));
    world.resources.set(MissileGuidanceResource, { mode: DEFAULT_MISSILE_GUIDANCE });
    world.resources.set(StagedWeaponIds, new Set<string>());
    world.resources.set(CacheMissPolicyResource, defaultCacheMissPolicy());
    world.resources.set(PlatformResource, platform);
    await world.addPlugin(SystemPlugin);
    world.resources.get(SerializerResource)?.addComponent(
        MultiplayerData, MultiplayerDataType);
    useFixedTimestep(world, SIMULATION_STEP_MS);
    configureSnapshotPolicies(world);
    assertWireRegistryCovers(world);
    return world;
}

async function buildSimulationSerializer(
    gameData: SimulationGameDataInterface): Promise<Serializer> {
    const world = await makeEmptySimulationWorld(gameData, 'worker');
    const serializer = world.resources.get(SerializerResource);
    if (!serializer) {
        throw new Error('Expected simulation serializer resource to exist');
    }
    return serializer;
}
