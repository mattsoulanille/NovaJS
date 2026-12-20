import * as t from 'io-ts';
import { FleetData } from 'novadatainterface/fleet_data';
import { GovtData } from 'novadatainterface/govt_data';
import { PersData } from 'novadatainterface/pers_data';
import { ShipData } from 'novadatainterface/ship_data';
import { SystemData } from 'novadatainterface/system_data';
import { GetWorld, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Optional } from 'nova_ecs/optional';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { loadOutfitsGameData, loadShipGameData, primeWeaponEntries } from './entity_data_loader.js';
import { deriveEntityComponents } from '../core/index.js';
import { DisabledComponent, ShipSpawnKind, shipSlotFree } from '../ship/index.js';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { GovtComponent } from '../core/index.js';
import { ArmorComponent, ShieldComponent, shieldFloor } from '../ship/index.js';
import { IdFactory, IdFactoryResource } from '../core/index.js';
import {
    beginArrivalBrake, HYPERSPACE_ARRIVAL_DISTANCE, HYPERSPACE_ARRIVAL_SPEED,
} from '../travel/index.js';
import { loadWithRetries } from '../core/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import { ControlledByComponent, GOAL_RESCUE } from '../player/index.js';
import { DeathAIComponent } from '../npc/index.js';
import {
    FiringGroupComponent, markDudeBooty, markImmuneToPlayer, markPersBooty,
} from '../ship/index.js';
import { FormationComponent, NpcComponent, formationSlotPosition, formationSpacing } from '../npc/index.js';
import {
    GATE_ARRIVAL_LEAD_MS, GATE_ARRIVAL_SPACING_MS, GATE_SILHOUETTE_MS,
    gateEmergenceKinematics, gateEmergenceState, gateUse, isWorkingHypergate,
    MAY_GATE_ARRIVAL_CHANCE,
} from '../npc/index.js';
import { PlanetDataComponent } from '../travel/index.js';
import { PersComponent } from './pers_plugin.js';
import {
    classifySpawnTest, effectiveNpcSpawnEntries, effectivePersEntries,
    latchedSpawnBits, NO_SPAWN_BITS, spawnTableBits,
} from './spawn_bits.js';
import { ShipComponent, ShipDataComponent, ShipPhysicsComponent } from '../ship/index.js';
import { Stat } from '../core/index.js';
import { SystemHoldComponent, flockPlayer } from '../npc/index.js';
import { TargetComponent } from '../ship/index.js';

/**
 * ============================================================================
 * NPC population (sÿst DudeTypes + flët fleets)
 * ============================================================================
 *
 * Each system maintains a deterministic NPC population drawn from its
 * sÿst dude table: the population target is AvgShips itself (measured;
 * the Bible's "+/- 50%" is not what the original does, see
 * populationTarget), and the initial population is drawn at world genesis
 * from the per-system seeded Random, so every peer builds the same
 * population. Ships jump
 * out when their AI decides to (npc_ai_plugin) and a respawn system
 * tops the population back up with ships "jumping in" at the system
 * edge — the same deterministic-spawner shape as the asteroid field.
 *
 * The spawn TABLE is computed once at genesis and stored on a spawner
 * entity, because computing it requires async game-data loads (dude,
 * fleet, ship, govt resources) that must never happen mid-simulation.
 * Every ship class the table can ever spawn — and its transitive
 * weapon/bay closure, and its govt — is staged at genesis, so the
 * respawn system's getCached reads behave identically on every world
 * (see entity_data_loader.ts's staging contract).
 *
 * Fleets come from two sources:
 *  - sÿst DudeTypes entries -128..-383 reference flët -id directly and
 *    inherit that entry's probability weight.
 *  - Roaming fleets: every flët whose LinkSyst matches this system
 *    (specific system / this govt's systems / an ally's / an enemy's /
 *    anyone else's — resolved through GovtData class numbers) is
 *    folded into the table under a shared ROAMING_FLEET_WEIGHT so
 *    fleets stay occasional rather than dominating the dude traffic.
 *
 * MULTIPLAYER DESIGN CONSTRAINT (AppearOn, #140): control bits are
 * per-player mission state, but fleet spawning is shared-sim state that
 * must be identical for every peer in a room — so ONE bit set gates the
 * room's spawns: the bits of the first player to enter the system while
 * it was empty, latched into the spawner as synced state (spawn_bits.ts
 * has the whole design). flët AppearOn, the shïp AppearOn that gates the
 * ship classes a düde may pick from, and përs ActiveOn all read it. In a
 * room the relay seeded (every server room), the genesis population is
 * replaced by one rolled at the first entrant's tick from the room's
 * seed, under those bits (applyRoomSeed / populateForEntrant). A world
 * no seed reaches keeps the genesis population, drawn against the empty
 * set exactly as every spawn was before the latch existed.
 *
 * përs unique characters ride the same machinery: the Bible's "When
 * ships are created, there is a 5% chance that a specific AI-person
 * will also be created" is a roll on each spawn draw against a genesis
 * përs table. WHICH people that table holds comes from the sÿst Person
 * fields when the system has any — the Bible: "Want to make a 'pers'
 * type ship always appear? Put its ID into one of the Person fields
 * that appear at the end of the syst resource." Sol (sÿst nova:130)
 * lists exactly four: Terrapin 12%, Valkyrie 1%, a Drifting Derelict
 * Heavy Shuttle 2%, Galadriel 15%.
 *
 * Composition (see maybeSpawnPers): the 5% is the whole window and each
 * listed person's percent is its share of it, so a person appears on
 * 5% x chance% of spawn draws (Sol's derelict: 0.1%, rare but real; a
 * përs Sol does not list: zero). A system whose listed chances sum to
 * 100 uses the full 5%; sums past 100 saturate it.
 *
 * A listed person is ALSO rolled once, at their own percent, when the
 * system is populated (spawnListedPersons), whatever the traffic: the
 * 5% window rides on spawn draws, so a system with no DudeTypes (stock
 * S7evyn, sÿst nova:472, whose cast is eight developer përs at 60-80%)
 * would otherwise never show anyone, where the original shows a 100%
 * person in a trafficless system every time (reference wave 43).
 *
 * LinkSyst ("Which systems the person can be created in") is NOT
 * ANDed with an authored list. Stock data forbids it: of the 228
 * Person entries in the 65 systems that have any, 160 name a person
 * whose own LinkSyst excludes the listing system (Sol's Valkyrie përs
 * nova:227 is bound to gövt nova:134's systems, yet Sol lists it at
 * 1% — a deliberate rare cameo). An authored list is the system's
 * cast, full stop.
 *
 * The other 480 stock systems list nobody, and there LinkSyst is the
 * only thing that speaks: those systems fall back to the pool of përs
 * whose LinkSyst admits them, spread evenly across the same 5% window.
 * The fallback is not optional — only 48 of the game's 516 përs are
 * named in any system's Person fields, so list-only selection would
 * strand 91% of the cast (përs nova:142, a Terrapin bound by LinkSyst
 * to sÿst nova:136 Fomalhaut and named by nobody, is typical). It
 * leaves 23 përs unreachable even so: those whose LinkSyst admits only
 * systems that DO have an authored list, e.g. përs nova:140, bound to
 * sÿst nova:134 Kerella, whose Person fields name three other people.
 * Nova itself must resolve that overlap somehow; nothing in the Bible
 * says how, and every alternative reading costs more (see above).
 *
 * ActiveOn is evaluated under the same room-spawn-bits rule as flët
 * AppearOn either way, and ship/govt are staged like everything else. At most one living instance of a person exists in the system
 * at a time. See pers_plugin.ts for what of the përs resource is and
 * isn't applied.
 */

/** Hard cap on the NPC population. AvgShips reaches 20 in stock data
 * (and 50 in plugins); ships are far heavier than asteroids (outfits,
 * weapons, AI, per-frame snapshot encoding), so populations are capped
 * well below the asteroid cap. */
export const MAX_NPC_POPULATION = 12;
/**
 * How soon the system replaces a departed or destroyed NPC: a delay drawn
 * uniformly from [NPC_RESPAWN_MIN_MS, NPC_RESPAWN_MAX_MS) the first tick
 * the population is seen below its target, the replacement spawning when
 * it runs out (one ship per draw; a second shortfall draws again after
 * it).
 *
 * MEASURED (reference "Traffic respawn (A11), wave 41"): in an AvgShips-2
 * system the next trader showed on the radar 4.5-11 s after each departure
 * (median about 7 s, seven gaps), the population holding at AvgShips. The
 * gap includes the newcomer's flight from its jump-in point into radar
 * view, so the spawn itself can come a little earlier than the dot. GUESS:
 * uniform 4-10 s (median 7 s; a random delay and a clock checked every few
 * seconds are not separable from seven gaps). Was a fixed 15 s clock that
 * ran from the previous spawn, so a ship leaving long after it was
 * replaced at once.
 */
export const NPC_RESPAWN_MIN_MS = 4_000;
export const NPC_RESPAWN_MAX_MS = 10_000;
/** NpcSpawner.nextSpawn while no replacement is owed (the population is at
 * its target): the next shortfall draws a fresh delay. */
export const NPC_RESPAWN_NONE_PENDING = -1;

/** The replacement delay for a shortfall first seen now, drawn from the
 * world's Random (one draw). */
export function npcRespawnDelay(random: Random): number {
    return NPC_RESPAWN_MIN_MS
        + random.next() * (NPC_RESPAWN_MAX_MS - NPC_RESPAWN_MIN_MS);
}
/**
 * The ships already in a system when a player enters it (the starting
 * population: genesis, or a seeded room's first entrant) are spread evenly
 * over a square of this half-size round the system centre, px, each moving
 * at its own cruise (alreadyThereState).
 *
 * MEASURED (reference "Ordinary hyperspace arrivals (Forgejo #412, wave
 * 55)", "Already there at the player's entry", finding 6): 27 ships in 8
 * entries, x and y each within 775 px of the centre, 120-1,003 px from it,
 * spread evenly, moving at their cruise; they did not jump in. Medium
 * confidence in the 800 (27 ships, largest coordinate 772). NovaJS had them
 * over 2,000 px, at rest. Matthew ruled yes on 2026-12-20 (#412).
 */
export const INITIAL_SPAWN_HALF_SIZE = 800;
/**
 * ...but a ship that STARTS DISABLED (gövt Flags1 0x0800: the Drifting
 * Derelicts, applyStartsDisabled) is not traffic and was not part of that
 * measurement: it keeps the spread it always had, this half-size, and is at
 * rest (a hulk has no cruise).
 */
export const DERELICT_SPAWN_HALF_SIZE = 2000;
/** Total table weight given to all roaming (LinkSyst) fleets combined,
 * relative to dude weights that typically sum to ~100. */
const ROAMING_FLEET_WEIGHT = 15;

/*
 * The `appearOn` / `activeOn` / `roamingShare` / `evenShare` fields below
 * are all OPTIONAL and present only on a table some test gates on a
 * control bit (see spawn_bits.ts): an ungated table's state is exactly
 * what it was before the room spawn bits existed.
 */
const WeightedShip = t.intersection([
    t.type({ id: t.string, weight: t.number }),
    t.partial({
        /** This class's shïp AppearOn, when it reads a control bit. */
        appearOn: t.string,
    }),
]);

export const DudeSpawn = t.intersection([t.type({
    /** Düde AIType; 0 = each ship's InherentAI. */
    aiType: t.number,
    govt: t.union([t.string, t.null]),
    ships: t.array(WeightedShip),
}), t.partial({
    /** düde Flags 0x0100 (ship/immune_to_player.ts). Written only when
     * set, so a table without such a düde keeps its bytes. */
    immuneToPlayer: t.boolean,
    /** düde booty Flags (ship/booty.ts), written only when not 0. */
    booty: t.number,
})]);
export type DudeSpawn = t.TypeOf<typeof DudeSpawn>;

/** A flët as the spawner keeps it: what spawnFleet needs, staged. */
export const FleetSpawn = t.type({
    leadShip: t.string,
    escorts: t.array(t.type({
        id: t.string,
        min: t.number,
        max: t.number,
    })),
    govt: t.union([t.string, t.null]),
});
export type FleetSpawn = t.TypeOf<typeof FleetSpawn>;

export const NpcSpawnEntry = t.intersection([t.type({
    weight: t.number,
}), t.partial({
    dude: DudeSpawn,
    fleet: FleetSpawn,
    /** The fleet's flët AppearOn, when it reads a control bit. */
    appearOn: t.string,
    /**
     * A roaming (LinkSyst) fleet whose `weight` is the WHOLE roaming
     * weight, shared evenly by the roaming fleets the room's bits admit.
     * Set on every roaming entry of a table where some roaming fleet is
     * gated; otherwise each carries its fixed share, as always.
     */
    roamingShare: t.boolean,
})]);
export type NpcSpawnEntry = t.TypeOf<typeof NpcSpawnEntry>;

/** One person eligible to appear in this system (the genesis-staged
 * projection of PersData the 5% roll draws from). */
export const PersSpawnEntry = t.intersection([t.type({
    /** PersData id. */
    id: t.string,
    name: t.string,
    subtitle: t.string,
    /** Global shïp id (staged at genesis). */
    ship: t.string,
    govt: t.union([t.string, t.null]),
    /** 1-4 (përs AIType). */
    aiType: t.number,
    /**
     * This person's percent share of the Bible's 5% AI-person window
     * (sÿst Person "% Prob"), so the per-spawn-draw chance of seeing
     * them is 5% x chance%. Systems with no authored Person list
     * spread 100% evenly over their LinkSyst pool, reproducing the
     * Bible's flat 5%.
     */
    chance: t.number,
}), t.partial({
    /**
     * This person's LinkMission is a RESCUE mission (mïsn ShipGoal 5,
     * "Rescue them") — the stock Refuel Traders, mïsn 141/650/651/652.
     * Such a person is stranded by definition, so they are spawned held
     * in the system until their offer is taken: see system_hold.ts for
     * the ruling and maybeSpawnPers for the stamp.
     *
     * Resolved at GENESIS, where the mïsn resource is already being
     * loaded off disk, rather than at spawn time — the simulation must
     * never depend on a getCached hit for a decision. Optional so
     * pre-hold snapshots still decode (absent means "no hold", which is
     * what every other person gets anyway).
     */
    holdsForOffer: t.boolean,
    /** This person's përs ActiveOn, when it reads a control bit. */
    activeOn: t.string,
    /**
     * A LinkSyst-pool person (a system with no Person list) in a pool
     * some ActiveOn gates: `chance` is recomputed as an even share of
     * 100% over the people the room's bits admit.
     */
    evenShare: t.boolean,
    /**
     * Named in the system's own sÿst Person list (never set on a
     * LinkSyst-pool person): besides the 5% window, this person is
     * rolled once at `chance`% when the system is populated, whatever
     * its traffic (spawnListedPersons).
     */
    listed: t.boolean,
    /** përs Credits, when above 0 (ship/booty.ts). */
    credits: t.number,
    /**
     * përs GrantClass / GrantCount / GrantProb, with the class resolved
     * at GENESIS to the oütfs of that ItemClass (sorted ids, staged with
     * their weapons like the ship: the grant edits the boarder's loadout
     * in flight). Absent when the person grants nothing or no outfit has
     * the class.
     */
    grant: t.type({
        outfits: t.array(t.string),
        count: t.number,
        chance: t.number,
    }),
})]);
export type PersSpawnEntry = t.TypeOf<typeof PersSpawnEntry>;

/**
 * A traffic arrival through a hypergate that has been drawn but is not out
 * yet (npc/npc_hypergate.ts; reference "NPC hypergate traffic, wave 60":
 * the gate opens about 2 s before the ship comes out). The respawn tick
 * that draws it records what comes out, and NpcRespawnSystem inserts it at
 * `emergeAt`; meanwhile every peer's display opens the gate and fades the
 * hull's silhouette in (display/gate_animation_plugin.ts,
 * gate_silhouette_plugin.ts).
 */
export const NpcGateArrivalType = t.intersection([t.type({
    /** The gate's entity uuid. */
    gate: t.string,
    /** Sim time (ms) the ship comes out. */
    emergeAt: t.number,
    /** The heading (radians) it comes out on, drawn with the arrival. */
    heading: t.number,
    /** The hull that comes out (a fleet's lead): what the silhouette
     * shows. */
    ship: t.string,
}), t.partial({
    /** A düde ship: its AI type and govt (and düde Flags 0x0100, written
     * only when set). */
    dude: t.intersection([
        t.type({ aiType: t.number, govt: t.union([t.string, t.null]) }),
        t.partial({ immuneToPlayer: t.boolean, booty: t.number }),
    ]),
    /** A whole flët (its escorts' counts are drawn as it comes out). */
    fleet: FleetSpawn,
})]);
export type NpcGateArrival = t.TypeOf<typeof NpcGateArrivalType>;

/**
 * Per-system NPC spawner state, attached to a dedicated entity with
 * the deterministic uuid 'npc spawner' (like 'asteroid field').
 */
export const NpcSpawnerType = t.intersection([t.type({
    /** How many NPC ships the system wants alive. */
    targetCount: t.number,
    /** The weighted spawn table (see the module comment). */
    entries: t.array(NpcSpawnEntry),
    /** Sim time (ms) at which the owed replacement spawns, or
     * NPC_RESPAWN_NONE_PENDING (negative) while none is owed. */
    nextSpawn: t.number,
}), t.partial({
    /** The people eligible to appear here (see the module comment).
     * Optional so pre-përs snapshots still decode. */
    persEntries: t.array(PersSpawnEntry),
    /**
     * The ROOM'S SPAWN BITS (#140, spawn_bits.ts): the control bits of
     * the first player ship this world contained, restricted to the
     * bits this spawner's tests read, sorted. Absent until that ship
     * appears — and forever, on a table no test gates — and never
     * rewritten once set.
     */
    spawnBits: t.array(t.number),
    /**
     * The sÿst AvgShips, kept on a gated table only: a system whose
     * empty-set table spawned nothing at genesis rolls its population
     * target when the latch admits something (spawn_bits.ts). A room
     * seed (applyRoomSeed) sets it on every table: the population is
     * then always rolled at the first entrant's tick.
     */
    avgShips: t.number,
    /**
     * Set by the room's seed record (applyRoomSeed, spawn_bits.ts): the
     * genesis population is gone and the system waits, empty, for its
     * first entrant, whose arrival tick rolls and spawns the initial
     * population under the entrant's bits. Cleared on that tick. Absent
     * in a world no room seed reached (offline play, the determinism
     * harness, specs), which keeps its genesis population as it always
     * did.
     */
    awaitingEntrant: t.boolean,
    /**
     * The gate arrivals drawn and not out yet, in the order they were
     * drawn (NpcGateArrivalType). Absent while there are none, and on
     * pre-staging snapshots.
     */
    gateArrivals: t.array(NpcGateArrivalType),
})]);
export type NpcSpawnerType = t.TypeOf<typeof NpcSpawnerType>;
export const NpcSpawnerComponent = new Component<NpcSpawnerType>('NpcSpawner');

/**
 * Picks an entry from a weighted list with a single Random draw (so
 * the PRNG stream stays in lockstep no matter which entry wins).
 * Returns undefined only for an empty/zero-weight list. The random
 * source is structural so input-record-path callers (mission ships)
 * can pass plain randomness.
 */
export function pickWeighted<T extends { weight: number }>(
    entries: readonly T[], random: { next(): number }): T | undefined {
    const total = entries.reduce((sum, entry) =>
        sum + Math.max(0, entry.weight), 0);
    if (total <= 0) {
        return undefined;
    }
    let roll = random.next() * total;
    for (const entry of entries) {
        roll -= Math.max(0, entry.weight);
        if (roll < 0) {
            return entry;
        }
    }
    return entries[entries.length - 1];
}

/**
 * Whether a fleet's LinkSyst admits it into the given system.
 * `systemGovt` is the spawn system's owning government id (null for
 * independent). The relational ranges (an ally's / an enemy's systems)
 * resolve through govt class numbers, evaluated from the system govt's
 * side: it must list the LinkSyst govt's classes among its allies (or
 * enemies); `systemGovtData`/`linkGovtData` supply those class lists.
 */
export function fleetAllowedInSystem(link: FleetData['linkSyst'],
    systemId: string, systemGovt: string | null,
    systemGovtData: GovtData | undefined,
    linkGovtData: GovtData | undefined): boolean {
    switch (link.type) {
        case 'any':
            return true;
        case 'system':
            return link.id === systemId;
        case 'govtSystems':
            return systemGovt === link.govt;
        case 'notGovtSystems':
            return systemGovt !== link.govt;
        case 'allySystems':
        case 'enemySystems': {
            if (!systemGovtData || !linkGovtData) {
                return false;
            }
            if (systemGovtData.id === linkGovtData.id) {
                // A govt is its own ally and never its own enemy.
                return link.type === 'allySystems';
            }
            const lists = link.type === 'allySystems'
                ? systemGovtData.allies : systemGovtData.enemies;
            return linkGovtData.classes.some(c => lists.includes(c));
        }
    }
}

/**
 * Whether a përs's LinkSyst admits it into the given system. The
 * shared govt-relative cases delegate to fleetAllowedInSystem (the
 * ranges are identical); përs adds 9999 = independent systems and
 * 'none' (an unrecognised LinkSyst: no system at all, Forgejo #467).
 */
export function persAllowedInSystem(link: PersData['linkSyst'],
    systemId: string, systemGovt: string | null,
    systemGovtData: GovtData | undefined,
    linkGovtData: GovtData | undefined): boolean {
    if (link.type === 'independentSystems') {
        return systemGovt === null;
    }
    if (link.type === 'none') {
        return false;
    }
    return fleetAllowedInSystem(link, systemId, systemGovt,
        systemGovtData, linkGovtData);
}

/**
 * Stages a ship class's full closure plus a govt, with retries; see
 * the staging contract note in the module comment. Also primes the
 * world's lazily-constructed WeaponEntries for every weapon in the
 * closure — WeaponsSystem gates firing on `weaponEntries.getCached`,
 * so an unprimed entry materializes at a load-timing-dependent tick
 * and each world starts firing that NPC's weapons at a different
 * time (the exact recorded desync class from the weapons work; the
 * live nova:141 pirate-system desync during this feature's bringup
 * was this line missing).
 */
async function stageShip(world: World, shipId: string, govt: string | null) {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    const weaponIds = await loadWithRetries(
        () => loadShipGameData(gameData, shipId), `NPC ship ${shipId}`);
    // Same prime-and-record as every other staging path: these ids are
    // staged, so the dev warning on a bare WeaponEntries.get (#279)
    // must stay silent for them.
    await primeWeaponEntries(world, weaponIds);
    if (govt) {
        await loadWithRetries(() => gameData.data.Govt.get(govt),
            `NPC govt ${govt}`);
    }
}

/**
 * Stages every ship class of a flët (with its weapon closure) and the
 * flët's govt, and returns the spawner's form of it (FleetSpawn). Genesis
 * only: the spawn table's fleets and the system's reinforcement fleet
 * (reinforcements.ts) both come through here.
 */
export async function stageFleetSpawn(world: World, fleet: FleetData)
    : Promise<FleetSpawn> {
    await Promise.all([fleet.leadShip, ...fleet.escorts.map(({ id }) => id)]
        .map(shipId => stageShip(world, shipId, fleet.govt)));
    return {
        leadShip: fleet.leadShip,
        escorts: fleet.escorts.map(({ id, min, max }) =>
            ({ id, min, max })),
        govt: fleet.govt,
    };
}

/**
 * Stages a düde's every ship class (with its weapon closure) and its govt,
 * and returns the spawner's form of it, for a spawn that draws from the
 * düde directly: a stellar's defence fleet (spöb DefenseDude,
 * encounters/tribute.ts). Undefined for a düde with no ship classes. Ship
 * AppearOn is NOT applied: a stellar's defenders are its own, not the
 * system's traffic. Genesis only.
 */
export async function stageDudeSpawn(world: World, dudeId: string)
    : Promise<DudeSpawn | undefined> {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    const dude = await loadWithRetries(() => gameData.data.Dude.get(dudeId),
        `düde ${dudeId}`);
    await Promise.all(dude.ships.map(ship =>
        stageShip(world, ship.id, dude.govt)));
    const ships = dude.ships.filter(ship => ship.weight > 0)
        .map(ship => ({ id: ship.id, weight: ship.weight }));
    return ships.length > 0
        ? {
            aiType: dude.aiType, govt: dude.govt, ships,
            ...(dude.immuneToPlayer ? { immuneToPlayer: true } : {}),
            ...(dude.booty ? { booty: dude.booty } : {}),
        } : undefined;
}

/**
 * Builds the system's CANDIDATE NPC spawn table: resolves the sÿst
 * dude/fleet entries and the roaming LinkSyst fleets, decides every flët
 * AppearOn and düde ship class's shïp AppearOn that reads no control
 * bit, keeps the ones that do with their test for the room's spawn bits
 * (spawn_bits.ts; see the multiplayer constraint above), and stages
 * every ship class and govt the table can ever spawn. Reads only
 * genesis-staged data — never a player's bits — so every peer builds the
 * same table.
 */
export async function buildNpcSpawnTable(world: World, systemId: string,
    systemData: SystemData): Promise<NpcSpawnEntry[]> {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }

    // LOAD FAILURES FAIL CONSTRUCTION (#60). This table is genesis state
    // that every world in a room must compute identically, and a world
    // that quietly dropped an entry after a transient fetch failure
    // rolls a different population — and consumes the per-system
    // Random differently — from tick 0: a fork no rollback can repair
    // (memory item 8: a flaky Android link). So nothing here catches:
    // loadWithRetries absorbs micro-blips, and anything longer rejects
    // out of makeSystem, whose callers retry or resync the whole build
    // — exactly the asteroid loader's ruling (see load_retry.ts). An
    // entry that does not EXIST is not a load failure: the aggregator
    // resolves an unknown id to default data, identically everywhere.
    // Neither is an entry the data GATES OUT (AppearOn, below): that is
    // the same answer on every world.

    // AppearOn: a test that reads no control bit is decided here, once,
    // as it always was; one that reads a bit stays in the table WITH its
    // test, staged like everything else, for the room's spawn bits to
    // decide (spawn_bits.ts — the first entrant's bits, latched by
    // NpcRespawnSystem). Under the empty set the effective table is
    // exactly the one this builder used to produce. An unparseable test
    // is false under every bit set: dropped here, warned about.
    //
    // `Exxx` ("has the player explored system xxx") reads false under
    // every bit set: discovery is per-CLIENT, per-pilot state that lives
    // in the browser (discovery_store.ts), and threading the local
    // pilot's record in here would make one player's map knowledge decide
    // what spawns for everybody — and desync a system the moment two
    // pilots with different maps met in it. (Moot in practice: no flët
    // AppearOn in stock or in any installed plug-in uses `Exxx` — see
    // ncb.ts's hasExplored — but the ruling is what keeps it that way.)
    //
    // Returns undefined to DROP the entry, else the test to store (absent
    // for an always-true one).
    const gate = (expression: string, what: string):
        { appearOn?: string } | undefined => {
        const test = classifySpawnTest(expression);
        switch (test.kind) {
            case 'invalid':
                console.warn(`Bad AppearOn for ${what}: ${test.error}`);
                return undefined;
            case 'constant':
                return test.value ? {} : undefined;
            case 'gated':
                return { appearOn: expression };
        }
    };
    // shïp AppearOn — "Ships of this type will not show up in dude
    // resources if this expression evaluates to false" (Bible ~:2594) —
    // is the same gate one level down, on each of a düde's ship classes,
    // read from the ShipData the staging below warms anyway. Gated: the
    // stock story-beat variants (the Polaris cloaking hulls nova:257-273
    // `b1301`/`b323`..., the `b8888` pirate variants nova:398-404, düde
    // nova:182's four nova:406 `b1307`) spawn once the first entrant has
    // the bit; the negated-bit majority (every `!b333` Fed/Auroran
    // capital ship) spawns until they do. A düde none of whose classes the
    // room's bits admit is dropped from the effective table — data, not
    // a load failure: its weight goes to the rest of the table.
    //
    // CONCURRENT, ORDER-PRESERVING (#368): the three sections below, and
    // every load inside them, are requested together — over a ~100 ms
    // round trip, awaiting each düde, flët and ship class in turn made
    // this table alone cost hundreds of sequential round trips. Each
    // section maps its input in input order and the entries are
    // assembled from those arrays, so the table is the one the
    // sequential build produced, whatever order the loads complete in.
    const defined = <T>(value: T | undefined): value is T => value !== undefined;

    const dudeEntries = Promise.all(systemData.dudes.map(
        async ({ id, weight }): Promise<NpcSpawnEntry | undefined> => {
            const dude = await loadWithRetries(
                () => gameData.data.Dude.get(id), `düde ${id}`);
            const ships = (await Promise.all(dude.ships.map(async ship => {
                const shipData = await loadWithRetries(
                    () => gameData.data.Ship.get(ship.id),
                    `NPC ship ${ship.id}`);
                const gated = gate(shipData.appearOn, `ship ${shipData.id}`);
                if (!gated) {
                    return undefined;
                }
                await stageShip(world, ship.id, dude.govt);
                return { id: ship.id, weight: ship.weight, ...gated };
            }))).filter(defined);
            return ships.length > 0 ? {
                weight,
                dude: {
                    aiType: dude.aiType, govt: dude.govt, ships,
                    ...(dude.immuneToPlayer ? { immuneToPlayer: true } : {}),
                    ...(dude.booty ? { booty: dude.booty } : {}),
                },
            } : undefined;
        }));

    const stageFleet = (fleet: FleetData) => stageFleetSpawn(world, fleet);

    // Fleets referenced directly by the sÿst DudeTypes table.
    const directFleetEntries = Promise.all(systemData.fleets.map(
        async ({ id, weight }): Promise<NpcSpawnEntry | undefined> => {
            const fleet = await loadWithRetries(
                () => gameData.data.Fleet.get(id), `flët ${id}`);
            const gated = gate(fleet.appearOn, `fleet ${fleet.id}`);
            if (!gated) {
                return undefined;
            }
            return { weight, fleet: await stageFleet(fleet), ...gated };
        }));

    // Roaming fleets: scan every flët's LinkSyst against this system.
    // Sorted ids so the table is identical on every world. The govt
    // loads used to swallow failures into `undefined`, which silently
    // flips fleetAllowedInSystem's ally/enemy answers on that world
    // alone — the same fork as a dropped entry (#60).
    const roamingEntries = (async (): Promise<NpcSpawnEntry[]> => {
        const [systemGovtData, allIds] = await Promise.all([
            systemData.govt
                ? loadWithRetries(() => gameData.data.Govt.get(systemData.govt!),
                    `system govt ${systemData.govt}`)
                : undefined,
            gameData.ids,
        ]);
        const fleetIds = [...allIds.Fleet].sort();
        const roaming = (await Promise.all(fleetIds.map(async fleetId => {
            const fleet = await loadWithRetries(
                () => gameData.data.Fleet.get(fleetId), `flët ${fleetId}`);
            const link = fleet.linkSyst;
            const linkGovtData =
                (link.type === 'allySystems' || link.type === 'enemySystems')
                    ? await loadWithRetries(() => gameData.data.Govt.get(link.govt),
                        `flët ${fleetId} link govt ${link.govt}`)
                    : undefined;
            const allowed = fleetAllowedInSystem(link, systemId,
                systemData.govt, systemGovtData, linkGovtData);
            const gated = allowed ? gate(fleet.appearOn, `fleet ${fleet.id}`)
                : undefined;
            return gated ? { fleet, gated } : undefined;
        }))).filter(defined);
        // The roaming fleets share ROAMING_FLEET_WEIGHT evenly. When some
        // of them are gated, HOW MANY share it is the room's bits' call, so
        // each entry carries the whole weight and is marked to be divided
        // by the admitted count (spawn_bits.ts effectiveNpcSpawnEntries) —
        // the same division as here, so the empty set's weights are these.
        const roamingShare = roaming.some(({ gated }) => gated.appearOn !== undefined);
        return Promise.all(roaming.map(async ({ fleet, gated }) => ({
            weight: roamingShare ? ROAMING_FLEET_WEIGHT
                : ROAMING_FLEET_WEIGHT / roaming.length,
            fleet: await stageFleet(fleet),
            ...gated,
            ...(roamingShare ? { roamingShare: true } : {}),
        })));
    })();

    const [dudes, directFleets, roamingFleets] = await Promise.all(
        [dudeEntries, directFleetEntries, roamingEntries]);
    return [
        ...dudes.filter(defined),
        ...directFleets.filter(defined),
        ...roamingFleets,
    ];
}

/**
 * Builds the system's përs table (see the module comment for where the
 * people come from and what the chances mean): the sÿst Person list
 * when the system has one, otherwise the LinkSyst pool spread evenly.
 * ActiveOn is read like flët AppearOn either way (decided here when it
 * reads no control bit, kept for the room's spawn bits when it does —
 * spawn_bits.ts), and every ship class and govt the table can ever
 * spawn is staged. Resource order (and sorted ids, and order-
 * preserving loads) so the table is identical on every world.
 *
 * Every load at one level is requested at once (#368): the client's
 * BatchDataFetcher coalesces them into a single round trip, so the
 * fallback scan of several hundred përs resources costs one round trip
 * rather than hundreds/8 (the old 8-wide pool predates batching, when
 * each get was its own HTTP request).
 */
export async function buildPersSpawnTable(world: World, systemId: string,
    systemData: SystemData): Promise<PersSpawnEntry[]> {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }

    // ActiveOn exactly as buildNpcSpawnTable reads AppearOn: decided here
    // when it reads no control bit, stored for the room's spawn bits when
    // it does (spawn_bits.ts), false (and warned about) when it does not
    // parse. `Exxx` reads false — per-player map knowledge; see there.
    // Returns undefined to drop the person, else the test to store.
    const active = (pers: PersData): { activeOn?: string } | undefined => {
        if (!pers.activeOn) {
            return {};
        }
        const test = classifySpawnTest(pers.activeOn);
        switch (test.kind) {
            case 'invalid':
                console.warn(`Bad ActiveOn for përs ${pers.id}: ${test.error}`);
                return undefined;
            case 'constant':
                return test.value ? {} : undefined;
            case 'gated':
                return { activeOn: pers.activeOn };
        }
    };
    type Eligible = { pers: PersData, chance: number, activeOn?: string };

    // Load failures fail construction rather than dropping the person
    // or their ship class (#60) — see buildNpcSpawnTable's ruling; the
    // përs table is the same genesis state.
    let eligible: Eligible[];
    /** A LinkSyst pool that some ActiveOn gates (see evenShare). */
    let evenShare = false;
    /** The authored cast, rolled on arrival too (spawnListedPersons). */
    const listed = systemData.persons.length > 0;
    if (listed) {
        // The authored cast. LinkSyst is deliberately not consulted
        // (see the module comment: 160 of 228 stock entries would die).
        eligible = (await Promise.all(systemData.persons.map(
            async ({ id, chance }) => {
                const pers = await loadWithRetries(
                    () => gameData.data.Pers.get(id),
                    `përs ${id} listed by ${systemId}`);
                const gated = active(pers);
                return gated ? { pers, chance, ...gated } : undefined;
            }))).filter((entry): entry is Eligible => entry !== undefined);
    } else {
        const [systemGovtData, allIds] = await Promise.all([
            systemData.govt
                ? loadWithRetries(
                    () => gameData.data.Govt.get(systemData.govt!),
                    `system govt ${systemData.govt}`)
                : undefined,
            gameData.ids,
        ]);
        const persIds = [...allIds.Pers].sort();
        const pool = (await Promise.all(persIds.map(async persId => {
            const pers = await loadWithRetries(
                () => gameData.data.Pers.get(persId), `përs ${persId}`);
            const link = pers.linkSyst;
            const linkGovtData =
                (link.type === 'allySystems' || link.type === 'enemySystems')
                    ? await loadWithRetries(
                        () => gameData.data.Govt.get(link.govt),
                        `përs ${persId} link govt ${link.govt}`)
                    : undefined;
            if (!persAllowedInSystem(link, systemId, systemData.govt,
                systemGovtData, linkGovtData)) {
                return undefined;
            }
            const gated = active(pers);
            return gated ? { pers, ...gated } : undefined;
        }))).filter((entry): entry is { pers: PersData, activeOn?: string } =>
            entry !== undefined);
        // Evenly over the whole 5% window: the Bible's flat rate. With a
        // gated member, how many share it is the room's bits' call, so
        // the share is recomputed over the admitted people
        // (spawn_bits.ts effectivePersEntries) by this same division.
        evenShare = pool.some(({ activeOn }) => activeOn !== undefined);
        eligible = pool.map(entry => ({
            ...entry,
            chance: evenShare ? 100 : 100 / pool.length,
        }));
    }

    // Stage each distinct ship-class/govt pair once.
    const staged = new Map<string, Promise<void>>();
    const stageOnce = (ship: string, govt: string | null) => {
        const key = `${ship}\0${govt ?? ''}`;
        let promise = staged.get(key);
        if (!promise) {
            promise = stageShip(world, ship, govt);
            staged.set(key, promise);
        }
        return promise;
    };
    const staging = Promise.all(eligible.map(
        ({ pers }) => stageOnce(pers.ship, pers.govt)));

    // "Does this person's LinkMission ask to be rescued?" — resolved
    // HERE, where mïsn resources can be awaited, so the spawner never
    // has to consult mission game data (see PersSpawnEntry's
    // holdsForOffer). Deduped per mission id: 63 stock përs share the
    // four Refuel Trader missions. Loaded alongside the ship staging.
    const missionIds = [...new Set(eligible
        .map(({ pers }) => pers.linkMission)
        .filter((id): id is string => !!id))].sort();
    const rescueMissions = new Set<string>();
    await Promise.all([staging, ...missionIds.map(async missionId => {
        // A mïsn that fails to LOAD fails construction like everything
        // else here: `holdsForOffer` is synced genesis state, and a
        // world that could not read the mission would hold nobody
        // while every other world held the person (#60).
        const mission = await loadWithRetries(
            () => gameData.data.Mission.get(missionId), `mïsn ${missionId}`);
        if (mission.shipGoal === GOAL_RESCUE) {
            rescueMissions.add(missionId);
        }
    })]);

    // përs GrantClass: the oütfs of that ItemClass, resolved and staged
    // HERE for the same reason as holdsForOffer above: the board that
    // grants one (encounters/boarding_plugin.ts) must not consult game
    // data. Every oütf is read once, and only for a cast that grants.
    const grantClasses = new Set(eligible.map(({ pers }) => pers)
        .filter(pers => pers.grantClass > 0 && pers.grantCount > 0
            && pers.grantChance > 0)
        .map(pers => pers.grantClass));
    const grantOutfits = new Map<number, string[]>();
    if (grantClasses.size > 0) {
        const outfitIds = [...(await gameData.ids).Outfit].sort();
        const outfits = await Promise.all(outfitIds.map(id =>
            loadWithRetries(() => gameData.data.Outfit.get(id), `oütf ${id}`)));
        for (const outfit of outfits) {
            if (grantClasses.has(outfit.itemClass)) {
                const list = grantOutfits.get(outfit.itemClass) ?? [];
                list.push(outfit.id);
                grantOutfits.set(outfit.itemClass, list);
            }
        }
        await loadOutfitsGameData(world, [...grantOutfits.values()].flat());
    }
    const grantOf = (pers: PersData) => {
        const outfits = grantOutfits.get(pers.grantClass);
        return outfits && outfits.length > 0 && pers.grantCount > 0
            && pers.grantChance > 0
            ? {
                grant: {
                    outfits, count: pers.grantCount, chance: pers.grantChance,
                },
            } : {};
    };

    return eligible.map(({ pers, chance, activeOn }) => ({
            id: pers.id,
            name: pers.name,
            subtitle: pers.subtitle,
            ship: pers.ship,
            govt: pers.govt,
            aiType: pers.aiType,
            chance,
            ...(pers.linkMission && rescueMissions.has(pers.linkMission)
                ? { holdsForOffer: true } : {}),
            ...(activeOn !== undefined ? { activeOn } : {}),
            ...(evenShare ? { evenShare: true } : {}),
            ...(listed ? { listed: true } : {}),
            ...(pers.credits > 0 ? { credits: pers.credits } : {}),
            ...grantOf(pers),
        }));
}

/** The Bible's chance that a spawn draw also creates a person. */
export const PERS_SPAWN_CHANCE = 0.05;

/**
 * Which person a spawn draw creates, from a single uniform roll in
 * [0, 1) — or undefined for the overwhelmingly common "nobody".
 *
 * The Bible's 5% is the whole AI-person window and each entry's percent
 * chance is its share of it: entry i owns the sub-interval of width
 * 5% x chance_i%, laid end to end in table order, so P(person i) =
 * 0.05 * chance_i / 100 and P(nobody) is whatever is left of the 5%.
 * Chances that sum past 100 (stock data reaches 600) would overflow the
 * window, so they saturate it instead — the window never exceeds 5%,
 * and the entries keep their relative shares.
 *
 * One roll decides both "does anyone appear" and "who", so a spawn
 * attempt consumes exactly one draw whatever the table holds.
 */
export function pickPersEntry<T extends { chance: number }>(
    entries: readonly T[], roll: number): T | undefined {
    const total = entries.reduce((sum, entry) =>
        sum + Math.max(0, entry.chance), 0);
    if (total <= 0) {
        return undefined;
    }
    const scale = PERS_SPAWN_CHANCE / Math.max(100, total);
    let remaining = roll;
    for (const entry of entries) {
        const width = Math.max(0, entry.chance) * scale;
        if (remaining < width) {
            return entry;
        }
        remaining -= width;
    }
    return undefined;
}

/**
 * The Bible's "When ships are created, there is a 5% chance that a
 * specific AI-person will also be created", weighted by the sÿst Person
 * chances (see pickPersEntry and the module comment): rolled on each
 * spawn draw. A person already alive in the system is not duplicated.
 *
 * Deterministic: seeded Random, staged getCached reads, ids from the
 * IdFactory — and structurally EXACTLY ONE draw per spawn attempt, no
 * matter whether the table is empty, the roll picks nobody, or the
 * person picked is already flying around. Only an actual spawn draws
 * further (for placement), exactly as the dude path does.
 */
function maybeSpawnPers(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    persEntries: readonly PersSpawnEntry[], atEdge: boolean): number {
    const pers = pickPersEntry(persEntries, random.next());
    if (!pers) {
        return 0;
    }
    return spawnPers(world, gameData, ids, random, pers, atEdge);
}

/**
 * The sÿst Person list's ARRIVAL roll: when a system is populated (at
 * genesis, or at a seeded room's first entrant: spawnNpcs /
 * populateForEntrant), each person the system's own Person list names
 * (and the bits admit) is there with probability `chance`%, scattered
 * through the system like the initial traffic, WHATEVER the system's
 * traffic: a system with no DudeTypes or AvgShips 0 still gets its cast.
 * Returns how many people it created.
 *
 * MEASURED (reference "The deferred (përs) auto-abort (R16), wave 43",
 * r16_b-r16_d): a përs in the Person slot of a system with NO traffic
 * (AvgShips 0, no DudeTypes) at 100% "was there at once every time"
 * (three of three Enter Ships). The 5% window alone (maybeSpawnPers)
 * rides on spawn draws, so it never fires in such a system; it is how
 * stock sÿst nova:472 S7evyn (no DudeTypes, eight developer përs at
 * 60-80%) came out empty. The Bible agrees: "Want to make a 'pers' type
 * ship always appear? Put its ID into one of the Person fields".
 *
 * GUESS: the chance is an independent roll per listed person (only
 * 100% is measured). GUESS: the listed people are not counted against
 * AvgShips here (they arrive on top of the traffic, as the 100% person
 * did in a system with none), and they stay in the 5% window as well
 * (so a person killed or departed can reappear on a later spawn draw).
 *
 * Deterministic: exactly one draw per admitted listed person, spawned
 * or not, then the placement draws of an actual spawn; table order.
 */
export function spawnListedPersons(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    persCandidates: readonly PersSpawnEntry[],
    bits: ReadonlySet<number> = NO_SPAWN_BITS): number {
    let spawned = 0;
    for (const pers of effectivePersEntries(persCandidates, bits)) {
        if (!pers.listed) {
            continue;
        }
        if (random.next() * 100 >= pers.chance) {
            continue;
        }
        spawned += spawnPers(world, gameData, ids, random, pers, false);
    }
    return spawned;
}

/**
 * Creates `pers` (at the system edge, jumping in, or scattered through
 * the system), unless that person is already alive here. Returns 1 if
 * it created them.
 */
function spawnPers(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    pers: PersSpawnEntry, atEdge: boolean): number {
    for (const entity of world.entities.values()) {
        if (entity.components.get(PersComponent)?.id === pers.id) {
            // Only one of each person at a time.
            return 0;
        }
    }
    const shipData = gameData.data.Ship.getCached(pers.ship);
    if (!shipData) {
        // Staged at genesis, so a miss is identical on every world.
        return 0;
    }
    let state;
    if (atEdge) {
        state = jumpInState(random);
    } else {
        state = alreadyThereState(gameData, pers.govt, shipData, random);
    }
    const ship = makeNpcShip(shipData, pers.aiType, pers.govt,
        state.position, state.rotation, state.velocity);
    ship.name = pers.name;
    ship.components.set(PersComponent, {
        id: pers.id,
        name: pers.name,
        subtitle: pers.subtitle,
    });
    markPersBooty(ship, pers);
    deriveEntityComponents(world, ship);
    if (atEdge) {
        // After the derive: the brake lifts the speed cap it made.
        beginArrivalBrake(ship);
    }
    // Drifting Derelict përs belong to the derelict govt (Flags1 0x0800),
    // so they spawn disabled — a hulk drifting in space (the origin of the
    // "; Only show hail quote when disabled" derelict përs flavour).
    applyStartsDisabled(ship, gameData);
    // A person whose LinkMission asks to be RESCUED (a Refuel Trader) is
    // stranded, and stays in this system until somebody takes the offer
    // off their hands — otherwise the radio call the player is flying
    // across the system to answer belongs to a ship that has warped out.
    // See system_hold.ts; released by applyAcceptMission.
    if (pers.holdsForOffer) {
        ship.components.set(SystemHoldComponent, { reason: 'shipOffer' });
    }
    // The 'npc' uuid prefix: a person IS an NPC (population counting,
    // system-furniture checks); the PersComponent is the tag. A full
    // system refuses the person like any NPC (ship/ship_cap.ts).
    if (!shipSlotFree(world)) {
        return 0;
    }
    world.entities.set(ids.next('npc'), ship);
    return 1;
}

/**
 * How many NPCs a system holds: AvgShips itself, capped at
 * MAX_NPC_POPULATION. The Bible says "this number of ships, +/- 50%", but
 * the original FILLS TO EXACTLY AvgShips and stays there, never above it,
 * with nothing arriving while it is full (docs/reference_experiments.md,
 * "Stock Sol, wave 16" 6 of 6 and "Stock traffic, wave 17" Arcturus 4 of
 * 4 and Tau Ceti 4 of 4; seventeen frozen censuses in all). So no roll,
 * and no PRNG draw. (A fleet still arrives whole and can overshoot by its
 * escorts: spawnNpcs.)
 */
export function populationTarget(avgShips: number): number {
    if (avgShips <= 0) {
        return 0;
    }
    return Math.min(MAX_NPC_POPULATION, Math.round(avgShips));
}

/**
 * Creates one NPC ship entity. All game data must already be staged;
 * this is synchronous so the respawn system can call it mid-sim.
 */
export function makeNpcShip(shipData: ShipData, aiType: number,
    govt: string | null, position: Position, rotation: Angle,
    velocity: Vector): Entity {
    const npc = new Entity(shipData.name);
    npc.components
        .set(ShipComponent, { id: shipData.id })
        .set(MovementStateComponent, {
            accelerating: 0,
            position,
            rotation,
            turnBack: false,
            turning: 0,
            velocity,
        })
        .set(NpcComponent, {
            aiType: aiType > 0 ? aiType : shipData.inherentAI,
        })
        .set(TargetComponent, { target: undefined })
        .set(DeathAIComponent, undefined);
    if (govt) {
        npc.components.set(GovtComponent, { id: govt });
    }
    return npc;
}

/**
 * Ships of a government with the "start disabled (derelicts)" flag (gövt
 * Flags1 0x0800; the "Derelicts" govt nova:160 that owns the Drifting
 * Derelict përs) spawn as drifting hulks. The existing disable machinery
 * (disabled_plugin.ts) keeps a ship disabled only while its armor is at or
 * below the disable threshold, so this pins the fresh hull's armor to that
 * threshold and drops its shields, then attaches DisabledComponent so the
 * ship reads as disabled from tick 0 (gray target corners, drifting to
 * rest, no thrust/turn/fire, no recharge). repairAt is null — an NPC hulk
 * never self-repairs — so this consumes no Random and is pure genesis
 * state, identical on every peer (a late joiner receives the armor/shield
 * values and DisabledComponent through the wire snapshot). A no-op for
 * ordinary governments, and must run AFTER deriveEntityComponents has
 * provided the armor/shield/ship-data components.
 */
export function applyStartsDisabled(entity: Entity,
    gameData: SimulationGameDataInterface): void {
    const govt = entity.components.get(GovtComponent)?.id;
    if (!govt) {
        return;
    }
    const govtData = gameData.data.Govt.getCached(govt);
    if (govtData === undefined) {
        // The staged-at-genesis contract says every govt a spawn table can
        // produce is cached before spawning. A miss here would silently
        // spawn a would-be derelict ALIVE (the exact bug the hulk feature
        // fixes), so make the contract violation loud (review finding M2).
        console.warn(`applyStartsDisabled: govt ${govt} not cached; `
            + `a starts-disabled ship would spawn alive`);
    }
    const shipData = entity.components.get(ShipDataComponent);
    const physics = entity.components.get(ShipPhysicsComponent);
    if (!shipData || !physics) {
        return;
    }
    applyStartsDisabledData(entity, govtData, {
        disableArmorFraction: shipData.disableArmorFraction,
        armor: physics.armor,
        armorRecharge: physics.armorRecharge,
        shield: physics.shield,
        shieldRecharge: physics.shieldRecharge,
    });
}

/**
 * The data-driven core of {@link applyStartsDisabled}, for spawn paths
 * that hold the govt/ship data directly instead of derived entity
 * components — mission special ships are built client-side and inserted
 * through the input-record path BEFORE any provider system has run, so
 * there is no ShipPhysicsComponent to read yet (the Kontik-probe derelict
 * Aurora flew around happily because this never applied there).
 */
export function applyStartsDisabledData(entity: Entity,
    govtData: GovtData | undefined,
    stats: {
        disableArmorFraction: number,
        armor: number, armorRecharge: number,
        shield: number, shieldRecharge: number,
    }): void {
    if (!govtData?.flags.startsDisabled) {
        return;
    }
    makeHulk(entity, stats);
}

/**
 * Makes a freshly built (not yet inserted) ship a HULK: disabled from
 * tick 0, with FULL shields and armor, and marked so nothing can lift the
 * disable except an external repair.
 *
 * Two callers, two different reasons for the same state:
 *  - gövt Flags1 0x0800, "ships of this govt start out disabled" — the
 *    Drifting Derelicts (applyStartsDisabledData above);
 *  - mïsn ShipGoal 5, "Rescue them (they start out disabled and stay that
 *    way until you board them)" — where it is the MISSION, not the
 *    government, that makes the ship a hulk (mission_ship_spawn).
 *
 * The Bible's "and stay that way" is exactly what the `hulk` flag buys:
 * ShipDisableSystem refuses to re-enable a hulk however healthy its armor
 * is, so only something that DELETES DisabledComponent — a boarding —
 * brings it back online.
 */
export function makeHulk(entity: Entity, stats: {
    armor: number, armorRecharge: number,
    shield: number, shieldRecharge: number,
}): void {
    // deriveEntityComponents provides ShipData/physics but NOT armor or
    // shields (those are provider systems that first run a tick later), so
    // seed proper Stats here to make the hull fully formed at insertion.
    // FULL armor and shields: the original's derelicts read "disabled" yet
    // take a whole hull's worth of shots to destroy (Matthew's playtest
    // observation vs the Kontik Aurora, 2026-08-14) — the disabled state
    // is the `hulk` flag, not a low armor value, and ShipDisableSystem
    // leaves a hulk disabled regardless of its armor. The provider systems
    // preserve `current` on the next tick (armor?.current ?? physics.armor);
    // recharge stays suspended while disabled.
    entity.components.set(ArmorComponent, new Stat({
        current: stats.armor,
        max: stats.armor,
        min: 0,
        recharge: stats.armorRecharge,
    }));
    entity.components.set(ShieldComponent, new Stat({
        current: stats.shield,
        max: stats.shield,
        min: shieldFloor(stats.shield),
        recharge: stats.shieldRecharge,
    }));
    // Disabled from tick 0 (repairAt null: an NPC hulk never self-repairs,
    // so no Random is drawn — pure, peer-identical genesis state).
    entity.components.set(DisabledComponent, { repairAt: null, hulk: true });
}

/**
 * Where a ship that is ALREADY IN THE SYSTEM when a player enters it is,
 * and how it moves (the starting population; not an arrival): somewhere in
 * the INITIAL_SPAWN_HALF_SIZE square round the centre, flying at its hull's
 * cruise (reference wave 55, finding 6). GUESS: its heading, a uniform
 * draw (the recordings gave the ships' speed, not where they were going).
 * A ship of a starts-disabled govt (a derelict) is at rest, anywhere in the
 * DERELICT_SPAWN_HALF_SIZE square, as it always was.
 *
 * Deterministic: the staged govt cache, and exactly three draws whatever
 * the ship (x, y, heading), the same three as before #412's scatter change.
 */
export function alreadyThereState(gameData: SimulationGameDataInterface,
    govt: string | null, shipData: ShipData, random: { next(): number }) {
    const derelict = govt !== null
        && !!gameData.data.Govt.getCached(govt)?.flags.startsDisabled;
    const halfSize = derelict ? DERELICT_SPAWN_HALF_SIZE
        : INITIAL_SPAWN_HALF_SIZE;
    const position = new Position(
        (random.next() * 2 - 1) * halfSize,
        (random.next() * 2 - 1) * halfSize);
    const rotation = new Angle(random.next() * 2 * Math.PI);
    return {
        position,
        rotation,
        velocity: derelict ? new Vector(0, 0)
            : rotation.getUnitVector().scale(shipData.physics.speed),
    };
}

/**
 * Jump-in kinematics: where an NPC arriving from hyperspace appears and how
 * it moves. Whatever its hull: at a random bearing (also right after a
 * player's own jump), HYPERSPACE_ARRIVAL_DISTANCE from the system centre,
 * flying straight for the centre at HYPERSPACE_ARRIVAL_SPEED. The caller
 * puts the arrival brake on the ship it makes from this (beginArrivalBrake,
 * travel/arrival_brake.ts), which takes it down to its own cruise in 0.8 s.
 *
 * MEASURED (reference "Ordinary hyperspace arrivals (Forgejo #412, wave
 * 55)", 145 arrivals of düde ships and flëts): exactly a ShipStart 1
 * mission ship's arrival (wave 54) but for the bearing, which is random.
 * A përs was not run (GUESS: the same).
 *
 * Deterministic: exactly two draws, the bearing and then the distance (one,
 * the bearing, before #412). The random source is structural so callers on
 * the input-record path (mission ships) can pass plain randomness.
 */
export function jumpInState(random: { next(): number }) {
    const out = new Angle(random.next() * 2 * Math.PI).getUnitVector();
    const { min, max } = HYPERSPACE_ARRIVAL_DISTANCE;
    const distance = min + random.next() * (max - min);
    const inward = out.scale(-1);
    return {
        position: new Position(out.x * distance, out.y * distance),
        rotation: inward.angle,
        velocity: inward.scale(HYPERSPACE_ARRIVAL_SPEED),
    };
}

/**
 * A traffic arrival THROUGH A HYPERGATE (npc/npc_hypergate.ts, reference
 * "NPC hypergate traffic, wave 60"): for a respawn of `govtId` in this
 * world, the gate emergence it makes instead of a jump-in, or undefined
 * for a jump-in. A govt with gövt Flags2 0x0020 never comes through a
 * gate, one with 0x0040 always does when the system has a working one, one
 * with neither flag does with MAY_GATE_ARRIVAL_CHANCE. The gate's govt and
 * MinStatus do not matter (the stock gates lock the player out and let
 * every NPC through).
 *
 * Deterministic: genesis planet state and the staged govt cache, and the
 * draws are structural: none without a working gate or for a 0x0020 /
 * 0x0040 govt with one gate; one for the neither-flag roll, one to pick
 * among several gates (no stock system has two), one for a random
 * emergence angle (gateEmergenceState).
 */
export function gateArrivalState(world: World,
    gameData: SimulationGameDataInterface, govtId: string | null,
    shipData: ShipData, random: Random) {
    const govt = govtId ? gameData.data.Govt.getCached(govtId) : undefined;
    const use = gateUse(govt);
    if (use === 'never') {
        return undefined;
    }
    const gates: [string, Entity][] = [];
    for (const [uuid, entity] of world.entities) {
        const data = entity.components.get(PlanetDataComponent);
        if (data && isWorkingHypergate(data)
            && entity.components.has(MovementStateComponent)) {
            gates.push([uuid, entity]);
        }
    }
    if (gates.length === 0) {
        return undefined;
    }
    if (use === 'may' && random.next() >= MAY_GATE_ARRIVAL_CHANCE) {
        return undefined;
    }
    gates.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const [gateUuid, gate] = gates.length === 1 ? gates[0]
        : gates[random.below(gates.length)];
    const position = gate.components.get(MovementStateComponent)!.position;
    const data = gate.components.get(PlanetDataComponent)!;
    return {
        gate: gateUuid,
        ...gateEmergenceState(Position.fromVectorLike(position),
            data.gate?.emergenceAngle ?? null, shipData.physics.speed,
            random),
    };
}

/**
 * Where a gate arrival STAGED now (spawnNpc with a GateStaging) is due:
 * GATE_ARRIVAL_LEAD_MS from now, the gate's whole opening; or, when one is
 * already pending at that gate, out of the same opening
 * GATE_ARRIVAL_SPACING_MS after the last of them (and never sooner than
 * its silhouette needs).
 */
export function gateEmergeTime(pending: readonly NpcGateArrival[],
    gate: string, now: number): number {
    let last: number | undefined;
    for (const arrival of pending) {
        if (arrival.gate === gate) {
            last = Math.max(last ?? -Infinity, arrival.emergeAt);
        }
    }
    return last === undefined ? now + GATE_ARRIVAL_LEAD_MS
        : Math.max(now + GATE_SILHOUETTE_MS, last + GATE_ARRIVAL_SPACING_MS);
}

/** Where spawnNpc puts a gate arrival instead of inserting it at once: the
 * spawner's pending list and the sim time it is drawn at. */
export interface GateStaging {
    readonly pending: NpcGateArrival[];
    readonly now: number;
}

/**
 * Brings out every staged gate arrival due by `now` (in the order they were
 * drawn), dropping it from `spawner.gateArrivals`: a düde ship or a whole
 * flët at the gate's centre on its drawn heading, leaving at once
 * (leaveFromGate), exactly as an unstaged gate arrival used to appear. A
 * full system (the ship cap) or a gate gone from the world drops it.
 * Returns how many ships came out. Deterministic: synced state, staged
 * caches, and the fleet's escort counts from the world's Random.
 */
export function emergeGateArrivals(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    spawner: NpcSpawnerType, now: number): number {
    const pending = spawner.gateArrivals;
    if (!pending || pending.length === 0) {
        return 0;
    }
    // The epsilon: the sim clock advances in 1000/60 ms steps, so the tick
    // an arrival staged LEAD_MS ahead is due on can fall a rounding error
    // short of it.
    const isDue = (arrival: NpcGateArrival) =>
        arrival.emergeAt <= now + 1e-6;
    const due = pending.filter(isDue);
    if (due.length === 0) {
        return 0;
    }
    const rest = pending.filter(arrival => !isDue(arrival));
    if (rest.length > 0) {
        spawner.gateArrivals = rest;
    } else {
        delete spawner.gateArrivals;
    }
    let count = 0;
    for (const arrival of due) {
        const gatePosition = world.entities.get(arrival.gate)
            ?.components.get(MovementStateComponent)?.position;
        const shipData = gameData.data.Ship.getCached(arrival.ship);
        if (!gatePosition || !shipData) {
            continue;
        }
        const state = gateEmergenceKinematics(
            Position.fromVectorLike(gatePosition), new Angle(arrival.heading),
            shipData.physics.speed);
        if (arrival.fleet) {
            const inserted = spawnFleet(world, gameData, ids, random,
                arrival.fleet, shipData, state);
            const lead = inserted.length > 0
                ? world.entities.get(inserted[0]) : undefined;
            if (lead) {
                leaveFromGate(lead, state.rotation);
            }
            count += inserted.length;
        } else if (arrival.dude) {
            const ship = makeNpcShip(shipData, arrival.dude.aiType,
                arrival.dude.govt, state.position, state.rotation,
                state.velocity);
            markImmuneToPlayer(ship, arrival.dude);
            markDudeBooty(ship, arrival.dude);
            leaveFromGate(ship, state.rotation);
            if (insertNpc(world, gameData, ids.next('npc'), ship)) {
                count++;
            }
        }
    }
    return count;
}

/** Marks a ship that has just come out of a hypergate: it leaves at once,
 * flying on along the gate's emergence angle and jumping out past the
 * no-jump zone (wave 60: straight out, no stop at a port, AI 1 and AI 3
 * alike). */
function leaveFromGate(ship: Entity, heading: Angle) {
    const npc = ship.components.get(NpcComponent);
    if (npc) {
        npc.mode = 'depart';
        npc.departHeading = heading.angle;
    }
}

/**
 * Spawns one draw from the spawn table — the candidate tables as `bits`
 * see them (spawn_bits.ts; the empty set by default): a single dude
 * ship, or a whole fleet (lead + escorts in formation slots). `atEdge` selects jump-in
 * kinematics (respawns; jumpInState) vs. a ship already under way in the
 * system (the starting population; alreadyThereState).
 * Deterministic: seeded Random only, ids from the IdFactory, and
 * getCached reads staged at genesis.
 *
 * NPCs are inserted FULLY FORMED (deriveEntityComponents, from the
 * staged caches) rather than left for the provider systems to fill in.
 * This is a determinism requirement, not an optimization: a bare ship
 * joins each system's query cache when its derived components attach
 * (a tick or two after insertion), so it iterates AFTER any
 * already-formed ship even if it sits earlier in the entity map. A
 * world restored from a wire snapshot rebuilds its caches in entity-
 * map order, so the two worlds would fire weapons (and consume Random)
 * in different orders — a divergence the wire-snapshot lockstep test
 * caught when genesis NPCs first landed.
 */
export function spawnNpc(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    candidates: readonly NpcSpawnEntry[], atEdge: boolean,
    persCandidates: readonly PersSpawnEntry[] = [],
    bits: ReadonlySet<number> = NO_SPAWN_BITS,
    gateStaging?: GateStaging): number {
    // The tables `bits` (the room's spawn bits, or the empty set before
    // the latch — spawn_bits.ts) admit; for an ungated table, the table.
    const entries = effectiveNpcSpawnEntries(candidates, bits);
    const persEntries = effectivePersEntries(persCandidates, bits);
    // Each spawn draw may also create a unique person (see
    // maybeSpawnPers); rolled first so the draw count per spawn stays
    // fixed regardless of what the dude/fleet pick does.
    const spawnedPers = maybeSpawnPers(world, gameData, ids, random,
        persEntries, atEdge);
    const entry = pickWeighted(entries, random);
    if (!entry) {
        return spawnedPers;
    }
    const insert = (uuid: string, entity: Entity) =>
        insertNpc(world, gameData, uuid, entity);

    if (entry.dude) {
        const choice = pickWeighted(entry.dude.ships, random);
        if (!choice) {
            return spawnedPers;
        }
        const shipData = gameData.data.Ship.getCached(choice.id);
        if (!shipData) {
            // Staged at genesis, so a miss is identical on every world.
            return spawnedPers;
        }
        let state;
        let throughGate = false;
        if (atEdge) {
            // Every respawn jumps in, a SHUTTLE too (reference "Shuttles
            // and T1 traders, wave 15": all five came in from the edge;
            // none took off from a stellar) — unless its govt comes
            // through the system's hypergate (gateArrivalState).
            const gate = gateArrivalState(world, gameData, entry.dude.govt,
                shipData, random);
            if (gate && gateStaging) {
                // It comes out once the gate has opened (NpcGateArrivalType).
                gateStaging.pending.push({
                    gate: gate.gate,
                    emergeAt: gateEmergeTime(gateStaging.pending, gate.gate,
                        gateStaging.now),
                    heading: gate.rotation.angle,
                    ship: choice.id,
                    dude: {
                        aiType: entry.dude.aiType, govt: entry.dude.govt,
                        ...(entry.dude.immuneToPlayer
                            ? { immuneToPlayer: true } : {}),
                        ...(entry.dude.booty
                            ? { booty: entry.dude.booty } : {}),
                    },
                });
                return spawnedPers;
            }
            throughGate = gate !== undefined;
            state = gate ?? jumpInState(random);
        } else {
            state = alreadyThereState(gameData, entry.dude.govt, shipData,
                random);
        }
        const ship = makeNpcShip(shipData,
            entry.dude.aiType, entry.dude.govt,
            state.position, state.rotation, state.velocity);
        markImmuneToPlayer(ship, entry.dude);
        markDudeBooty(ship, entry.dude);
        if (throughGate) {
            leaveFromGate(ship, state.rotation);
        }
        const inserted = insert(ids.next('npc'), ship);
        if (inserted && atEdge && !throughGate) {
            // A jump-in (jumpInState). After the insert, which derives the
            // speed cap the brake lifts.
            beginArrivalBrake(ship);
        }
        return spawnedPers + (inserted ? 1 : 0);
    }

    if (!entry.fleet) {
        return spawnedPers;
    }
    const fleet = entry.fleet;
    const leadData = gameData.data.Ship.getCached(fleet.leadShip);
    if (!leadData) {
        return spawnedPers;
    }
    let leadState;
    let throughGate = false;
    if (atEdge) {
        const gate = gateArrivalState(world, gameData, fleet.govt, leadData,
            random);
        if (gate && gateStaging) {
            gateStaging.pending.push({
                gate: gate.gate,
                emergeAt: gateEmergeTime(gateStaging.pending, gate.gate,
                    gateStaging.now),
                heading: gate.rotation.angle,
                ship: fleet.leadShip,
                fleet,
            });
            return spawnedPers;
        }
        throughGate = gate !== undefined;
        leadState = gate ?? jumpInState(random);
    } else {
        // The escorts sit in their slots at the lead's velocity
        // (spawnFleet), so the flët is under way as one group.
        leadState = alreadyThereState(gameData, fleet.govt, leadData,
            random);
    }
    const inserted = spawnFleet(world, gameData, ids, random, fleet,
        leadData, leadState);
    if (atEdge && !throughGate) {
        // A jump-in: the whole flët arrives as one group, the escorts in
        // their slots at the lead's velocity, and brakes together
        // (reference wave 55, finding 5).
        for (const uuid of inserted) {
            const ship = world.entities.get(uuid);
            if (ship) {
                beginArrivalBrake(ship);
            }
        }
    }
    if (throughGate && inserted.length > 0) {
        // The lead leaves at once; its escorts go with it
        // (fleetLeaderLeaving).
        const lead = world.entities.get(inserted[0]);
        if (lead) {
            leaveFromGate(lead, leadState.rotation);
        }
    }
    return spawnedPers + inserted.length;
}

/**
 * Inserts an NPC built by makeNpcShip, fully formed (see spawnNpc), with
 * a derelict govt's ships disabled (gövt Flags1 0x0800). Exported for the
 * other in-sim spawners (a stellar's defence fleet, encounters/tribute.ts).
 * Returns false, inserting nothing, when the system is full for `kind`
 * (the room's ship cap, ship/ship_cap.ts).
 */
export function insertNpc(world: World, gameData: SimulationGameDataInterface,
    uuid: string, entity: Entity, kind: ShipSpawnKind = 'npc'): boolean {
    if (!shipSlotFree(world, kind)) {
        return false;
    }
    deriveEntityComponents(world, entity);
    applyStartsDisabled(entity, gameData);
    world.entities.set(uuid, entity);
    return true;
}

/**
 * Inserts a whole flët: the lead (`leadData`) at `leadState`, then its
 * escorts in formation slots on it, every escort count drawn from
 * `random` first. Returns the uuids inserted, the lead first. The traffic
 * spawner (spawnNpc) and the reinforcement fleet (reinforcements.ts) both
 * spawn fleets through here. Deterministic: seeded Random, the IdFactory,
 * and staged caches only.
 */
export function spawnFleet(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    fleet: FleetSpawn, leadData: ShipData,
    leadState: { position: Position, rotation: Angle, velocity: Vector })
    : string[] {
    const insert = (uuid: string, entity: Entity) =>
        insertNpc(world, gameData, uuid, entity);
    const leadUuid = ids.next('npc');
    const leadShip = makeNpcShip(leadData, 0, fleet.govt,
        leadState.position, leadState.rotation, leadState.velocity);
    // The whole fleet shares one firing group so members' weapons pass
    // through each other (see firing_group.ts): in the original game an
    // NPC and its escorts simply cannot hit each other, so a stray
    // escort shot must never turn the leader hostile to its own fleet.
    leadShip.components.set(FiringGroupComponent, { group: leadUuid });
    if (!insert(leadUuid, leadShip)) {
        // A full system: no lead, so no fleet (escorts without their lead
        // would fly formation on nothing).
        return [];
    }
    const spawned = [leadUuid];
    let slot = 0;
    // Every escort count is drawn first (the same draws, in the same order,
    // as when they were drawn inside the placement loop), so the formation
    // step can come from the WHOLE fleet: it scales with the largest sprite
    // frame among the leader and its escorts (reference F1b).
    const groups: Array<readonly [ShipData, number]> = [];
    for (const escort of fleet.escorts) {
        const count = escort.min
            + random.below(Math.max(1, escort.max - escort.min + 1));
        const escortData = gameData.data.Ship.getCached(escort.id);
        if (escortData) {
            groups.push([escortData, count] as const);
        }
    }
    let frameWidth = leadData.spriteFrameWidth;
    for (const [escortData, count] of groups) {
        if (count > 0) {
            frameWidth = Math.max(frameWidth, escortData.spriteFrameWidth);
        }
    }
    const spacing = formationSpacing(frameWidth);
    // ...and the layout from the fleet's whole escort count (reference
    // F1c: the original lays out each count differently).
    let total = 0;
    for (const [, count] of groups) {
        total += count;
    }
    for (const [escortData, count] of groups) {
        for (let i = 0; i < count; i++) {
            // Escorts materialize already sitting in their slots.
            const slotPosition = formationSlotPosition(
                leadState.position, leadState.rotation, slot, spacing,
                total);
            const escortEntity = makeNpcShip(escortData, 0, fleet.govt,
                slotPosition, leadState.rotation,
                Vector.fromVectorLike(leadState.velocity));
            escortEntity.components.set(FormationComponent, {
                leader: leadUuid,
                slot,
            });
            escortEntity.components.set(FiringGroupComponent,
                { group: leadUuid });
            const escortUuid = ids.next('npc');
            if (insert(escortUuid, escortEntity)) {
                spawned.push(escortUuid);
            }
            slot++;
        }
    }
    return spawned;
}

/** A system's candidate NPC and përs spawn tables, staged. */
export interface NpcSpawnTables {
    entries: NpcSpawnEntry[];
    persEntries: PersSpawnEntry[];
}

/**
 * Builds (and stages everything in) both of a system's spawn tables,
 * concurrently. Touches no Random and no entity — only the game-data
 * caches and the world's WeaponEntries — so makeSystem can start it
 * alongside the rest of genesis staging (#368) and hand the result to
 * spawnNpcs, whose draws then run in their usual place.
 */
export async function buildNpcSpawnTables(world: World, systemId: string,
    systemData: SystemData): Promise<NpcSpawnTables> {
    const [entries, persEntries] = await Promise.all([
        buildNpcSpawnTable(world, systemId, systemData),
        buildPersSpawnTable(world, systemId, systemData),
    ]);
    return { entries, persEntries };
}

/**
 * Genesis entry point: sets the population target, builds and stages
 * the spawn table, spawns the initial population scattered through the
 * system, and installs the spawner entity that keeps it topped up.
 * Call from makeSystem before the world steps. `tables`, when given, is
 * buildNpcSpawnTables for this same world and system, already started.
 */
export async function spawnNpcs(world: World, systemId: string,
    systemData: SystemData,
    tables: Promise<NpcSpawnTables> = buildNpcSpawnTables(world, systemId,
        systemData)) {
    const gameData = world.resources.get(SimulationGameDataResource);
    const random = world.resources.get(RandomResource);
    const ids = world.resources.get(IdFactoryResource);
    if (!gameData || !random || !ids) {
        throw new Error('Expected game data, random, and id factory resources');
    }

    // The CANDIDATE tables (spawn_bits.ts): genesis runs before anyone
    // has entered, so the initial population sees them under the empty
    // bit set — the very tables, weights and draws of the empty-set rule.
    const { entries, persEntries } = await tables;
    const targetCount =
        effectiveNpcSpawnEntries(entries, NO_SPAWN_BITS).length === 0 ? 0
            : populationTarget(systemData.avgShips);

    let population = 0;
    // Fleets can overshoot the target by their escort count; that's
    // the Bible's own behavior (a fleet arrives whole) and the excess
    // decays as ships depart.
    for (let guard = 0; population < targetCount && guard < 100; guard++) {
        population += spawnNpc(world, gameData, ids, random, entries,
            false, persEntries, NO_SPAWN_BITS);
    }
    // The system's own cast, whatever its traffic.
    spawnListedPersons(world, gameData, ids, random, persEntries,
        NO_SPAWN_BITS);

    const gated = spawnTableBits({ entries, persEntries }).length > 0;
    const spawner = new Entity('npc spawner')
        .addComponent(NpcSpawnerComponent, {
            targetCount,
            entries,
            nextSpawn: NPC_RESPAWN_NONE_PENDING,
            persEntries,
            // Only a gated table can need it (latchSpawnBits).
            ...(gated ? { avgShips: systemData.avgShips } : {}),
        });
    world.entities.set('npc spawner', spawner);
}

/** Every NPC, with its hold and id: the traffic count leaves out the
 * reinforcement fleet and the players' companions (trafficCount). */
const LiveNpcsQuery = new Query(
    [NpcComponent, Optional(SystemHoldComponent), UUID] as const);

/**
 * How many of `npcs` count as the system's TRAFFIC against its population
 * target: every NPC but
 *  - a reinforcement fleet's ships (held with reason 'reinforcement',
 *    reinforcements.ts). Reference "R19 reinforcement fleets, wave 19":
 *    with AvgShips 2 a new trader arrived while the three-ship fleet was
 *    still there, so the fleet does not fill the system's slots;
 *  - a stellar's defence ships ('defense', defense_fleet_system.ts: GUESS,
 *    the same footing as a reinforcement fleet);
 *  - every ship that flies WITH a player: its flock chain tops out at a
 *    player-controlled ship (flockPlayer, npc/allegiance.ts — the same walk
 *    the HUD's friendly corners use). That is hired and captured escorts,
 *    bay fighters (the player's and the escorts'), and mission ships in the
 *    player's formation (ShipBehav 1, escort goal). Reference "Escorts,
 *    mission ships and a system's AvgShips" (#431, wave 56): in an
 *    AvgShips-5 system five hired escorts, or five ShipBehav 1 mission
 *    ships, left the arrivals as they were (38 and 37 in 240 s against 33
 *    with none). ANY player's: the walk stops at whichever player it
 *    reaches, so one peer's fleet no more empties a shared system than the
 *    local player's does.
 * Other mission ships still take a place each: five parked ones (ShipGoal
 * 0) stopped the arrivals altogether, three let in about half as many.
 *
 * Pure over synced components (the flock links, ControlledByComponent), and
 * a count is order-independent, so every peer gets the same number.
 */
export function trafficCount(
    npcs: ReadonlyArray<readonly [unknown, { reason: string } | undefined,
        string]>,
    getEntity: (uuid: string) => Entity | undefined): number {
    let count = 0;
    for (const [, hold, uuid] of npcs) {
        if (hold?.reason === 'reinforcement' || hold?.reason === 'defense') {
            continue;
        }
        if (flockPlayer(uuid, getEntity) !== undefined) {
            continue;
        }
        count++;
    }
    return count;
}
/** Player ships: the room's entrants (spawn_bits.ts). */
const EntrantsQuery = new Query(
    [ControlledByComponent, Optional(ControlBitsComponent), UUID] as const);

type Entrant = readonly [unknown, ReadonlySet<number> | undefined, string];

/**
 * The room's spawn bits as the first entrant gives them: among the
 * player ships present (all arrived on the same, first tick), the
 * lowest uuid's bits, restricted to the ones the spawner's tests read
 * (`read`, sorted). A ship with no ControlBitsComponent has none set.
 */
function entrantSpawnBits(entrants: readonly Entrant[],
    read: readonly number[]): number[] {
    let first = entrants[0]!;
    for (const entrant of entrants) {
        if (entrant[2] < first[2]) {
            first = entrant;
        }
    }
    const own = first[1];
    return own ? read.filter(bit => own.has(bit)) : [];
}

/**
 * Latches the room's spawn bits (spawn_bits.ts) from the first player
 * ship this world contains: on the first tick one is present, keep the
 * bits of the lowest-uuid player ship among those the spawner's tests
 * read. Once set, never rewritten. A table no test gates never latches
 * (it has nothing to decide). Deterministic: synced state in, synced
 * state out, uuid-sorted, and no PRNG draw. The deferred population
 * target (AvgShips, populationTarget) is set only on a gated table that
 * spawned nothing at genesis and now has something to spawn.
 */
export function latchSpawnBits(spawner: NpcSpawnerType,
    entrants: readonly Entrant[]) {
    if (spawner.spawnBits !== undefined || entrants.length === 0) {
        return;
    }
    const read = spawnTableBits(spawner);
    if (read.length === 0) {
        return;
    }
    spawner.spawnBits = entrantSpawnBits(entrants, read);
    if (spawner.targetCount === 0 && spawner.avgShips !== undefined
        && effectiveNpcSpawnEntries(spawner.entries,
            latchedSpawnBits(spawner)).length > 0) {
        spawner.targetCount = populationTarget(spawner.avgShips);
        // A population the latch has just admitted is not a departure:
        // its first ship is due at once (as before the drawn respawn
        // delay), the rest one delay apart.
        spawner.nextSpawn = 0;
    }
}

/**
 * The room's seed record (the `roomSeed` input the relay logs when it
 * opens a room; spawn_bits.ts has the design). Applied before anyone has
 * entered, it makes this room instance's world its own:
 *
 *  - the world's Random is reseeded from `seed`, so every draw from here
 *    on — the population below, respawns, AI choices, weapon spread,
 *    asteroid respawns — belongs to this visit, not to the system id;
 *  - the genesis population, drawn from the system-id seed against the
 *    empty bit set, is removed (the NPCs nobody owns: a peer's escorts
 *    and mission ships carry MultiplayerData and are never touched);
 *  - the spawner waits for the first entrant (`awaitingEntrant`), whose
 *    arrival tick sets the population target and spawns the initial
 *    population under the entrant's bits (populateForEntrant).
 *
 * Synchronous and a pure function of synced state and the seed, so it is
 * idempotent under rollback (a resimulation restores the state before it
 * and applies it again). The sÿst it reads for AvgShips is staged by
 * makeSystem itself. A world without NPC traffic only reseeds.
 */
export function applyRoomSeed(world: World, seed: number) {
    const random = world.resources.get(RandomResource);
    if (random) {
        random.setState(new Random(seed).getState());
    }
    const spawner = world.entities.get('npc spawner')
        ?.components.get(NpcSpawnerComponent);
    if (!spawner) {
        return;
    }
    for (const [uuid, entity] of [...world.entities]) {
        if (entity.components.has(NpcComponent)
            && !entity.components.has(MultiplayerData)) {
            world.entities.delete(uuid);
        }
    }
    const systemId = world.resources.get(SystemIdResource);
    const avgShips = systemId === undefined ? undefined
        : world.resources.get(SimulationGameDataResource)
            ?.data.System.getCached(systemId)?.avgShips;
    spawner.targetCount = 0;
    spawner.avgShips = avgShips ?? spawner.avgShips ?? 0;
    delete spawner.spawnBits;
    // A staged gate arrival belongs to the genesis draw too.
    delete spawner.gateArrivals;
    spawner.awaitingEntrant = true;
}

/**
 * The first entrant's tick in a seeded room (applyRoomSeed): latch the
 * room's spawn bits as latchSpawnBits does (only on a table some test
 * gates), set the population target from AvgShips against the table
 * those bits admit, and spawn the initial population scattered through
 * the system exactly as genesis used to — but from the room's seed and
 * under the entrant's bits, so an admitted story variant is there from
 * the start and an excluded one never appears.
 */
export function populateForEntrant(world: World,
    gameData: SimulationGameDataInterface, ids: IdFactory, random: Random,
    spawner: NpcSpawnerType, entrants: readonly Entrant[]) {
    if (entrants.length === 0) {
        return;
    }
    delete spawner.awaitingEntrant;
    const read = spawnTableBits(spawner);
    if (read.length > 0) {
        spawner.spawnBits = entrantSpawnBits(entrants, read);
    }
    const bits = latchedSpawnBits(spawner);
    const persEntries = spawner.persEntries ?? [];
    spawner.targetCount =
        effectiveNpcSpawnEntries(spawner.entries, bits).length === 0 ? 0
            : populationTarget(spawner.avgShips ?? 0);
    let population = 0;
    // The genesis loop, verbatim (fleets may overshoot; see spawnNpcs).
    for (let guard = 0; population < spawner.targetCount && guard < 100;
        guard++) {
        population += spawnNpc(world, gameData, ids, random, spawner.entries,
            false, persEntries, bits);
    }
    // The system's own cast, as at genesis (spawnListedPersons).
    spawnListedPersons(world, gameData, ids, random, persEntries, bits);
}

/**
 * Replaces departed/destroyed NPCs one at a time, jumping in at the
 * system edge, until the population is back at target. Mirrors
 * AsteroidRespawnSystem. Also latches the room's spawn bits, first, so
 * a respawn on the entrant's own tick already sees them — or, in a
 * seeded room still waiting for its first entrant, spawns nothing until
 * that entrant's tick, which spawns the initial population instead.
 *
 * A replacement that comes through a hypergate is STAGED
 * (NpcGateArrivalType) and counts against the target while it waits; this
 * system brings it out, last thing on the tick it is due
 * (emergeGateArrivals), so the count never sees a ship both staged and
 * live.
 */
export const NpcRespawnSystem = new System({
    name: 'NpcRespawnSystem',
    args: [NpcSpawnerComponent, LiveNpcsQuery, EntrantsQuery, TimeResource,
        GetWorld, RandomResource, IdFactoryResource,
        SimulationGameDataResource] as const,
    step(spawner, liveNpcs, entrants, time, world, random, ids, gameData) {
        if (spawner.awaitingEntrant) {
            populateForEntrant(world, gameData, ids, random, spawner,
                entrants);
            return;
        }
        respawnTraffic(world, gameData, ids, random, spawner,
            trafficCount(liveNpcs, uuid => world.entities.get(uuid)),
            entrants, time.time);
        emergeGateArrivals(world, gameData, ids, random, spawner, time.time);
    },
    // After TimeSystem for the same late-join determinism reason as
    // AsteroidMotionSystem.
    after: [TimeSystem],
});

/** NpcRespawnSystem's replacement clock, given the live traffic count. */
function respawnTraffic(world: World, gameData: SimulationGameDataInterface,
    ids: IdFactory, random: Random, spawner: NpcSpawnerType, live: number,
    entrants: readonly Entrant[], now: number) {
    latchSpawnBits(spawner, entrants);
    const staged = spawner.gateArrivals?.length ?? 0;
    if (live + staged >= spawner.targetCount) {
        // Nothing owed. Written only on the change, so a full system's
        // spawner state stays still.
        if (spawner.nextSpawn !== NPC_RESPAWN_NONE_PENDING) {
            spawner.nextSpawn = NPC_RESPAWN_NONE_PENDING;
        }
        return;
    }
    if (spawner.nextSpawn < 0) {
        // A shortfall first seen: the replacement comes after a drawn
        // delay (NPC_RESPAWN_MIN_MS..MAX_MS, reference A11 wave 41).
        spawner.nextSpawn = now + npcRespawnDelay(random);
        return;
    }
    if (now < spawner.nextSpawn) {
        return;
    }
    spawner.nextSpawn = NPC_RESPAWN_NONE_PENDING;
    const pending = [...spawner.gateArrivals ?? []];
    spawnNpc(world, gameData, ids, random, spawner.entries, true,
        spawner.persEntries ?? [], latchedSpawnBits(spawner),
        { pending, now });
    if (pending.length > staged) {
        spawner.gateArrivals = pending;
    }
}

export const NpcSpawnPlugin: Plugin = {
    name: 'NpcSpawnPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(NpcSpawnerComponent, NpcSpawnerType);
        world.addSystem(NpcRespawnSystem);
    },
};
