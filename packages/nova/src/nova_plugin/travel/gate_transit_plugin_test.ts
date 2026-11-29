import "jasmine";
import { MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { World } from "nova_ecs/world";
import {
    getIntegrationGameData, getSyntheticGameData,
} from "../../communication/simulation_test_fixture.js";
import { SYNTHETIC } from "novaparse/synthetic/universe";
import { completeEntity } from "../spawn/index.js";
import { makeShip } from "../ship/index.js";
import { makeSystem } from "../make_system.js";
import { PlayerShipSelector } from "../player/index.js";
import { LandEvent } from "./planet_plugin.js";
import { PlayerSoundEvent } from "../core/index.js";
import { WARP_OUT_SOUND } from "./jump_plugin.js";
import { ShipPhysicsComponent, getShipMovementPhysics } from "../ship/index.js";
import {
    GateArrivalComponent, GateTransit, GateTransitEvent, GATE_EMERGENCE_SPEED_FRACTION,
} from "./gate_transit_plugin.js";
import { GateDestinationResolver } from "./gate_destination_resolver.js";
import type {
    SimulationGameDataInterface,
} from "../../client/gamedata/simulation_game_data.js";
import { gateMapDestinations } from "../../spaceport/hypergate_network.js";
import { landable } from "../core/index.js";
import { EscortCommandComponent } from "../player/index.js";
import { FiringGroupComponent } from "../ship/index.js";
import { FormationComponent } from "../npc/index.js";
import { PlayerEscortComponent } from "../player/index.js";
import {
    EscortLanded, EscortLandedEvent,
} from "../escorts/index.js";
import { ControlledByComponent } from "../player/index.js";
import { applyRoomRules, DEFAULT_ROOM_RULES } from "../core/index.js";
import { makeNpc } from "../npc/index.js";
import { PlanetDataComponent } from "./planet_plugin.js";
import { SIMULATION_STEP_MS } from "../make_system.js";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { Angle } from "nova_ecs/datatypes/angle";
import { Position } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import { hashWorld } from "nova_ecs/plugins/world_hash";
import { isRight } from "fp-ts/lib/Either.js";
import {
    GateArrival, WORMHOLE_WINDOW_MS, WormholeWindowComponent, wormholeExit,
} from "./gate_transit_plugin.js";

// The synthetic hypergate pair: Kestrel Gate (in Kestrel Drift, emergence
// angle 90° from CustSndID) links to Vael Gate (in Vael Hollow, 270°), and
// back. Ossory Shoal holds the link-less wormhole Ossory Rift, whose twin
// is Vael Rift (the Bible's "random wormhole"). Kestrel Rock is the
// ordinary landable stellar sharing a system with a gate.
const GATE_A_SPOB = SYNTHETIC.planets.kestrelGate;
const GATE_B_SPOB = SYNTHETIC.planets.vaelGate;
const SYSTEM_A = SYNTHETIC.systems.kestrel;
const SYSTEM_B = SYNTHETIC.systems.vael;
const PLAIN_SPOB = SYNTHETIC.planets.kestrelRock;
const WORMHOLE_SPOB = SYNTHETIC.planets.ossoryRift;
const WORMHOLE_TWIN = SYNTHETIC.planets.vaelRift;
const WORMHOLE_SYSTEM = SYNTHETIC.systems.ossory;
const SHIP_UUID = 'gate test ship';
// STOCK ids, for the one transitivity spec that stays on the real data: it
// needs a hypergate NETWORK of three or more gates, which the synthetic
// scenario's single linked pair cannot be. HG-V0a (spöb nova:1402, in
// Vellos) is a LEAF of the stock network: its only HyperLink is HG-V02
// (nova:1401). HG-Moash (spöb nova:1416) is four lanes away in Moash (sÿst
// nova:366, plus its stacked NCB copies) — same network, not adjacent.
const LEAF_GATE_SPOB = 'nova:1402';
const LEAF_GATE_LINK = 'nova:1401';
const FAR_GATE_SPOB = 'nova:1416';
const FAR_GATE_SYSTEMS = ['nova:366', 'nova:535', 'nova:605'];

async function makeGateHarness(systemId: string) {
    const gameData = await getSyntheticGameData();
    const ids = await gameData.ids;
    const world = await makeSystem(systemId, gameData);

    const shipId = [...ids.Ship].sort()[0]!;
    const shipData = await gameData.data.Ship.get(shipId);
    const ship = makeShip(shipData);
    ship.components.set(PlayerShipSelector, undefined);
    // A gate transit carries the pilot's escorts (EscortFollowGateSystem),
    // which only acts on a player-CONTROLLED ship.
    ship.components.set(ControlledByComponent, { peerId: 'test peer' });
    await completeEntity(world, ship);
    world.entities.set(SHIP_UUID, ship);

    /** An escort of the harness ship, in formation on it. */
    async function addEscort(uuid: string) {
        const escort = makeShip(shipData);
        escort.components.set(FormationComponent,
            { leader: SHIP_UUID, slot: 0 });
        escort.components.set(EscortCommandComponent,
            { command: 'formation' });
        escort.components.set(FiringGroupComponent, { group: SHIP_UUID });
        await completeEntity(world, escort);
        world.entities.set(uuid, escort);
        return escort;
    }

    return { gameData, world, ship, addEscort };
}

function stepUntil(world: World, predicate: () => boolean, maxSteps = 600) {
    for (let i = 0; i < maxSteps; i++) {
        if (predicate()) {
            return i;
        }
        world.step();
    }
    throw new Error(`Condition not met within ${maxSteps} steps`);
}

describe('gate transit', () => {
    it('does NOT auto-transit when landing on a hypergate', async () => {
        // Hypergate landings dock the ship and open the hypergate map (the
        // browser's flow); the sim must not choose a destination on its own.
        const { world } = await makeGateHarness(SYSTEM_A);
        world.step();

        let transit: GateTransit | undefined;
        world.events.get(GateTransitEvent).subscribe(({ data }) => {
            transit = data;
        });
        world.emit(LandEvent,
            { id: GATE_A_SPOB, uuid: `planet ${GATE_A_SPOB}` }, [SHIP_UUID]);
        world.step();
        world.step();
        expect(transit).toBeUndefined();
        expect(world.entities.has(SHIP_UUID)).toBeTrue();
    }, 30_000);

    it('transits immediately when landing on a wormhole', async () => {
        // Wormholes offer no choice: the sim removes the ship and carries it
        // on a GateTransitEvent. Ossory Rift is link-less, so the destination
        // is null (a random other wormhole, resolved by the browser from the
        // replicated draw).
        const { world } = await makeGateHarness(WORMHOLE_SYSTEM);
        world.step();

        let transit: GateTransit | undefined;
        world.events.get(GateTransitEvent).subscribe(({ data }) => {
            transit = data;
        });
        world.emit(LandEvent,
            { id: WORMHOLE_SPOB, uuid: `planet ${WORMHOLE_SPOB}` }, [SHIP_UUID]);
        stepUntil(world, () => transit !== undefined);

        expect(world.entities.has(SHIP_UUID)).toBeFalse();
        expect(transit!.uuid).toEqual(SHIP_UUID);
        expect(transit!.fromSpob).toEqual(WORMHOLE_SPOB);
        expect(transit!.destinationSpob).toBeNull();

        const arrival = transit!.entity.components.get(GateArrivalComponent)!;
        expect(arrival).toBeDefined();
        expect(arrival.destinationSpob).toBeNull();
        expect(arrival.randomDraw).toBeGreaterThanOrEqual(0);
        expect(arrival.randomDraw).toBeLessThan(1);
    }, 30_000);

    it('does not transit when landing on an ordinary planet', async () => {
        const { world } = await makeGateHarness(SYSTEM_A);
        world.step();

        let transit: GateTransit | undefined;
        world.events.get(GateTransitEvent).subscribe(({ data }) => {
            transit = data;
        });
        world.emit(LandEvent,
            { id: PLAIN_SPOB, uuid: `planet ${PLAIN_SPOB}` }, [SHIP_UUID]);
        world.step();
        world.step();
        expect(transit).toBeUndefined();
        expect(world.entities.has(SHIP_UUID)).toBeTrue();
    }, 30_000);

    it('arrives flying out of the destination gate with the jump-in sound',
        async () => {
        // The browser (hypergate map pick, or wormhole exit resolution) tags
        // the ship with a GateArrivalComponent and re-inserts it into the
        // destination system; the first tick there positions it flying out.
        const { gameData } = await makeGateHarness(SYSTEM_A);
        const destWorld = await makeSystem(SYSTEM_B, gameData);

        const ids = await gameData.ids;
        const shipData = await gameData.data.Ship.get([...ids.Ship].sort()[0]!);
        const ship = makeShip(shipData);
        ship.components.set(GateArrivalComponent, {
            destinationSpob: GATE_B_SPOB,
            emergenceAngle: null,
            randomDraw: 0.25,
        });
        await completeEntity(destWorld, ship);
        destWorld.entities.set(SHIP_UUID, ship);

        const sounds: string[] = [];
        destWorld.events.get(PlayerSoundEvent).subscribe(({ data }) => {
            sounds.push(data.id);
        });
        destWorld.step();
        expect(ship.components.has(GateArrivalComponent)).toBeFalse();

        // Positioned AT the gate's centre (reference wave 59; it may have
        // coasted outward for a tick before we observe it)...
        const gatePlanet = destWorld.entities.get(`planet ${GATE_B_SPOB}`)!;
        const gatePos = gatePlanet.components.get(MovementStateComponent)!.position;
        const movement = ship.components.get(MovementStateComponent)!;
        const offset = movement.position.subtract(gatePos);
        const physics = ship.components.get(ShipPhysicsComponent)!;
        const speed = getShipMovementPhysics(physics).maxVelocity
            * GATE_EMERGENCE_SPEED_FRACTION;
        expect(GATE_EMERGENCE_SPEED_FRACTION).toBe(0.5);
        expect(offset.length).toBeLessThan(speed * 0.05 + 1e-6);

        // ...coasting outward at HALF the ship's top speed, facing the way
        // it flies...
        expect(movement.velocity.length).toBeCloseTo(speed, 3);
        expect(movement.targetSpeed).toBeCloseTo(speed, 6);
        if (offset.length > 1e-6) {
            // Any coast so far is outward, along the velocity.
            expect(movement.velocity.dot(offset)).toBeGreaterThan(0);
        }
        expect(movement.rotation.angle)
            .toBeCloseTo(movement.velocity.angle.angle, 6);

        // ...with the "jump in" sound (snd 130 Warp out) for the pilot.
        expect(sounds).toContain(WARP_OUT_SOUND);

        // The destination gate's own emergence angle (Vael Gate's CustSndID
        // 270°) decides the direction: 270° in clock-angle radians.
        const expected = 270 * Math.PI / 180;
        const angleOff = Math.abs(movement.rotation.angle - (
            expected >= Math.PI ? expected - 2 * Math.PI : expected));
        expect(angleOff).toBeLessThan(1e-6);
    }, 30_000);

    // Stays on REAL data: the transitivity rule needs a hypergate NETWORK
    // (a leaf gate four lanes from another), which a single linked pair
    // cannot supply.
    it('carries the ship to a NON-ADJACENT gate under hypergate transitivity',
        async () => {
        // HG-V0a (nova:1402, Vellos) has exactly ONE HyperLink — HG-V02 — so
        // in the original game HG-Moash (nova:1416, Moash nova:366) is simply
        // not on offer. With the server's hypergateTransitivity on, the gate
        // map offers it (same network, four lanes away) and the transit is a
        // single hop: the ship arrives at HG-Moash exactly the way an
        // adjacent transit arrives, because nothing in the sim knows or cares
        // how far the named destination was.
        const gameData = await getIntegrationGameData();
        const leafGate = await gameData.data.Planet.get(LEAF_GATE_SPOB);
        expect(leafGate.gate!.destinations).toEqual([LEAF_GATE_LINK]);
        expect(leafGate.gate!.destinations).not.toContain(FAR_GATE_SPOB);

        // Off: not offered at all. On: offered.
        const planets = await Promise.all(
            (await gameData.ids).Planet.map(id => gameData.data.Planet.get(id)));
        const links = new Map<string, string[]>();
        const destroyed = new Set<string>();
        for (const planet of planets) {
            if (!landable(planet)) {
                destroyed.add(planet.id);
            }
            if (planet.gate?.kind === 'hypergate') {
                links.set(planet.id, planet.gate.destinations);
            }
        }
        const network = { links, destroyed };
        expect(gateMapDestinations(network, LEAF_GATE_SPOB, false))
            .not.toContain(FAR_GATE_SPOB);
        expect(gateMapDestinations(network, LEAF_GATE_SPOB, true))
            .toContain(FAR_GATE_SPOB);

        // The far gate resolves to the right system...
        const resolver = new GateDestinationResolver(gameData);
        const farSystem = await resolver.systemOf(FAR_GATE_SPOB, new Set());
        expect(FAR_GATE_SYSTEMS).toContain(farSystem!);

        // ...and arriving there puts the ship at that gate.
        const destWorld = await makeSystem(farSystem!, gameData);
        const ids = await gameData.ids;
        const shipData = await gameData.data.Ship.get([...ids.Ship].sort()[0]!);
        const ship = makeShip(shipData);
        ship.components.set(GateArrivalComponent, {
            destinationSpob: FAR_GATE_SPOB,
            emergenceAngle: null,
            randomDraw: 0.5,
        });
        await completeEntity(destWorld, ship);
        destWorld.entities.set(SHIP_UUID, ship);
        destWorld.step();

        expect(ship.components.has(GateArrivalComponent)).toBeFalse();
        const gatePlanet = destWorld.entities.get(`planet ${FAR_GATE_SPOB}`)!;
        expect(gatePlanet).toBeDefined();
        const gatePos =
            gatePlanet.components.get(MovementStateComponent)!.position;
        const movement = ship.components.get(MovementStateComponent)!;
        const offset = movement.position.subtract(gatePos);
        const physics = ship.components.get(ShipPhysicsComponent)!;
        const speed = getShipMovementPhysics(physics).maxVelocity
            * GATE_EMERGENCE_SPEED_FRACTION;
        expect(offset.length).toBeLessThan(speed * 0.05 + 1e-6);
        expect(movement.velocity.length).toBeCloseTo(speed, 3);
    }, 60_000);

    it('resolves a hypergate pair end-to-end (system and position)',
        async () => {
        const gameData = await getSyntheticGameData();
        const resolver = new GateDestinationResolver(gameData);

        // The destination spöb resolves to the system that contains it.
        // (On stock data this had to admit the NCB-stacked duplicate
        // systems; the scenario has exactly one system per gate.)
        expect(await resolver.systemOf(GATE_B_SPOB, new Set()))
            .toEqual(SYSTEM_B);

        // And the reverse link resolves back to system A.
        expect(await resolver.systemOf(GATE_A_SPOB, new Set()))
            .toEqual(SYSTEM_A);
    }, 30_000);
});

describe('escorts following a gate', () => {
    it('carries the flock through a hypergate on the land event',
        async () => {
            const { world, addEscort } = await makeGateHarness(SYSTEM_A);
            await addEscort('escort a');
            await addEscort('escort b');
            // MarkPlayerEscortsSystem stamps ownership from the live chain.
            world.step();
            expect(world.entities.get('escort a')!.components
                .get(PlayerEscortComponent)?.player).toEqual(SHIP_UUID);

            const landed: EscortLanded[] = [];
            world.events.get(EscortLandedEvent).subscribe(
                ({ data }) => landed.push(data));
            world.emit(LandEvent,
                { id: GATE_A_SPOB, uuid: `planet ${GATE_A_SPOB}` },
                [SHIP_UUID]);
            world.step();

            expect(landed.map(({ uuid }) => uuid))
                .toEqual(['escort a', 'escort b']);
            expect(world.entities.has('escort a')).toBeFalse();
            expect(world.entities.has('escort b')).toBeFalse();
            // The hypergate flow docks the PLAYER a frame later (the browser
            // removes it and opens the map); the sim leaves it in place.
            expect(world.entities.has(SHIP_UUID)).toBeTrue();
        }, 30_000);

    for (const wormholes of ['novajs', 'original'] as const) {
    it('hands the flock over before the wormhole carries the player away '
        + `(wormholes rule '${wormholes}')`,
        async () => {
            // The ordering guarantee: EscortFollowGateSystem is ordered
            // before GateDepartureSystem, so the client has collected the
            // batch by the time it follows the transit and tears the origin
            // system down. The escorts ride with the pilot whatever the
            // wormholes rule: the exit window is not how they follow.
            const { world, addEscort } = await makeGateHarness(WORMHOLE_SYSTEM);
            applyRoomRules(world, { ...DEFAULT_ROOM_RULES, wormholes });
            await addEscort('escort a');
            world.step();

            const order: string[] = [];
            world.events.get(EscortLandedEvent).subscribe(
                ({ data }) => order.push(`escort ${data.uuid}`));
            world.events.get(GateTransitEvent).subscribe(
                () => order.push('player transit'));
            world.emit(LandEvent,
                { id: WORMHOLE_SPOB, uuid: `planet ${WORMHOLE_SPOB}` },
                [SHIP_UUID]);
            stepUntil(world, () => order.includes('player transit'));

            expect(order).toEqual(['escort escort a', 'player transit']);
            expect(world.entities.has('escort a')).toBeFalse();
            expect(world.entities.has(SHIP_UUID)).toBeFalse();
        }, 30_000);
    }

    it('leaves the flock alone at an ordinary planet', async () => {
        const { world, addEscort } = await makeGateHarness(SYSTEM_A);
        await addEscort('escort a');
        world.step();

        const landed: EscortLanded[] = [];
        world.events.get(EscortLandedEvent).subscribe(
            ({ data }) => landed.push(data));
        // An ordinary planet that is NOT in this system (Port Amberline,
        // nova:128, in Thessaly Reach — the shape the stock version had
        // with Earth): the gate path has nothing to do with the landing,
        // and the escort-landing rule for a planet in the SAME system
        // (which would land the flock with the player, and rightly so)
        // is not what this spec is about.
        const elsewhere = SYNTHETIC.planets.port;
        world.emit(LandEvent, { id: elsewhere, uuid: `planet ${elsewhere}` },
            [SHIP_UUID]);
        world.step();

        expect(landed.length).toEqual(0);
        expect(world.entities.has('escort a')).toBeTrue();
    }, 30_000);
});

describe('GateDestinationResolver random wormhole', () => {
    it('picks a link-less wormhole exit deterministically from a draw',
        async () => {
        const gameData = await getSyntheticGameData();
        const resolver = new GateDestinationResolver(gameData);
        // A random wormhole exit is another link-less wormhole, chosen by
        // the seeded draw. Ossory Rift is link-less (destinations empty),
        // and so is its twin in Vael Hollow.
        const exit0 = await resolver.randomWormholeExit(WORMHOLE_SPOB, 0,
            new Set());
        const exitSame = await resolver.randomWormholeExit(WORMHOLE_SPOB, 0,
            new Set());
        expect(exit0).toBeDefined();
        // Same draw => same exit (deterministic).
        expect(exit0).toEqual(exitSame);
        // Never returns the departure wormhole itself.
        expect(exit0).not.toEqual(WORMHOLE_SPOB);
        expect(exit0).toEqual(WORMHOLE_TWIN);
        // The chosen exit is itself a resolvable wormhole in some system.
        const exitSystem = await resolver.systemOf(exit0!, new Set());
        expect(exitSystem).toEqual(SYSTEM_B);
    }, 30_000);
});

/**
 * A gate listed by NCB-stacked copies of one system resolves to the copy
 * the player can SEE. Playtest 2026-11-27 ("Speak With Polaris" never
 * offered): HG-Aurora (nova:1414) is in both pre-coup Aurora nova:315
 * ("!b323") and post-coup Aurora nova:603 ("b323"); the resolver took the
 * first copy whatever the bits, so a pilot with b323 who travelled by
 * hypergate always arrived in nova:315 — whose Aurora (nova:338) is not
 * the Aurora (nova:439) mïsn 680 is offered at.
 */
describe('GateDestinationResolver stacked systems', () => {
    /** A catalog of just these systems (no planets need loading). */
    function catalog(systems: {
        id: string, visibility: string, planets: string[],
    }[]): SimulationGameDataInterface {
        const byId = new Map(systems.map(s => [s.id, s]));
        return {
            ids: Promise.resolve({
                System: systems.map(s => s.id), Planet: [],
            }),
            data: {
                System: { get: async (id: string) => byId.get(id)! },
                Planet: { get: async () => { throw new Error('unused'); } },
            },
        } as unknown as SimulationGameDataInterface;
    }
    const AURORA_COPIES = [
        // Listed out of id order: the pick must not depend on it.
        {
            id: 'nova:603', visibility: 'b323',
            planets: ['nova:439', 'nova:1414'],
        },
        {
            id: 'nova:315', visibility: '!b323',
            planets: ['nova:338', 'nova:1414'],
        },
        { id: 'nova:313', visibility: '', planets: ['nova:330'] },
    ];

    it('picks the copy whose Visibility the bits satisfy', async () => {
        const resolver = new GateDestinationResolver(catalog(AURORA_COPIES));
        expect(await resolver.systemOf('nova:1414', new Set()))
            .toEqual('nova:315');
        expect(await resolver.systemOf('nova:1414', new Set([229, 323])))
            .toEqual('nova:603');
        // A spöb in one system ignores the bits; an unplaced one is none.
        expect(await resolver.systemOf('nova:330', new Set([323])))
            .toEqual('nova:313');
        expect(await resolver.systemOf('nova:999', new Set()))
            .toBeUndefined();
    });

    it('falls back to a blank-Visibility copy, else the first by id, when '
        + 'no copy is visible', async () => {
        const resolver = new GateDestinationResolver(catalog([
            { id: 'nova:700', visibility: 'b1', planets: ['nova:900'] },
            { id: 'nova:701', visibility: '', planets: ['nova:900'] },
            { id: 'nova:703', visibility: 'b3', planets: ['nova:901'] },
            { id: 'nova:702', visibility: 'b2', planets: ['nova:901'] },
        ]));
        expect(await resolver.systemOf('nova:900', new Set()))
            .toEqual('nova:701');
        expect(await resolver.systemOf('nova:900', new Set([1])))
            .toEqual('nova:700');
        expect(await resolver.systemOf('nova:901', new Set()))
            .toEqual('nova:702');
        expect(await resolver.systemOf('nova:901', new Set([3])))
            .toEqual('nova:703');
    });

    it('sends the stock HG-Aurora traveller to post-coup Aurora once b323 '
        + 'is set (real data)', async () => {
        const gameData = await getIntegrationGameData();
        const resolver = new GateDestinationResolver(gameData);
        // HG-Aurora's copies, as the stock data stacks them.
        const pre = await gameData.data.System.get('nova:315');
        const post = await gameData.data.System.get('nova:603');
        expect(pre.planets).toContain('nova:1414');
        expect(post.planets).toContain('nova:1414');
        expect(pre.visibility).toBe('!b323');
        expect(post.visibility).toBe('b323');
        expect(post.planets).toContain('nova:439');
        expect(pre.planets).not.toContain('nova:439');
        expect(await resolver.systemOf('nova:1414', new Set()))
            .toEqual('nova:315');
        // The reporter's pilot: b229 and b323 (mïsn 679 "Duel with Moash
        // Thurokiir" OnSuccess "b229 K142 b323 b8896").
        expect(await resolver.systemOf('nova:1414', new Set([229, 323])))
            .toEqual('nova:603');
        // HG-Heraan's three copies: nova:344 "!((b90 | b323) | b3004)",
        // nova:540 "b90 | b3004", nova:604 "b323".
        expect(await resolver.systemOf('nova:1415', new Set()))
            .toEqual('nova:344');
        expect(await resolver.systemOf('nova:1415', new Set([323])))
            .toEqual('nova:604');
    }, 60_000);
});

/**
 * A wormhole exits only into a system the traveller can see. Playtest
 * 2026-11-28 ("can't get to Culuria"): ARPIA's NGC-1317 Wormhole links to
 * the wormholes of BOTH NCB-stacked copies of P-153 — "!b983" and "P-153;
 * after Scheall", "b983" — and the exit was drawn over both, so a pilot
 * without b983 came out half the time in the copy that does not exist for
 * him, at a hypergate whose every route is in a b983 system ("no routes").
 * The ids below are made up; the shape is ARPIA's.
 */
describe('GateDestinationResolver wormhole exits and visibility', () => {
    interface FakeSystem { id: string, visibility: string, planets: string[] }
    interface FakeWormhole { id: string, destinations: string[] }
    function catalog(systems: FakeSystem[], wormholes: FakeWormhole[])
        : SimulationGameDataInterface {
        const systemsById = new Map(systems.map(s => [s.id, s]));
        const planetsById = new Map(wormholes.map(w => [w.id, {
            id: w.id,
            gate: {
                kind: 'wormhole', destinations: w.destinations,
                emergenceAngle: null,
            },
        }]));
        return {
            ids: Promise.resolve({
                System: systems.map(s => s.id),
                Planet: wormholes.map(w => w.id),
            }),
            data: {
                System: { get: async (id: string) => systemsById.get(id)! },
                Planet: { get: async (id: string) => planetsById.get(id)! },
            },
        } as unknown as SimulationGameDataInterface;
    }

    const STACKED_BIT = 20123;
    const FAR = 'test:520';      // the far-side wormhole, linked to both
    const BEFORE = 'test:521';   // its exit in the "!b" copy
    const AFTER = 'test:532';    // its exit in the "b" copy
    const STACKED = catalog([
        { id: 'test:500', visibility: '', planets: [FAR] },
        {
            id: 'test:771', visibility: `!b${STACKED_BIT}`,
            planets: [BEFORE, 'test:522'],
        },
        {
            id: 'test:784', visibility: `b${STACKED_BIT}`,
            planets: [AFTER, 'test:531'],
        },
    ], [
        { id: FAR, destinations: [BEFORE, AFTER] },
        { id: BEFORE, destinations: [FAR] },
        { id: AFTER, destinations: [FAR] },
    ]);
    const DRAWS = [0, 0.1, 0.25, 0.49, 0.5, 0.51, 0.75, 0.999];

    it('exits only at the link in the copy of the system the pilot can see',
        async () => {
        const resolver = new GateDestinationResolver(STACKED);
        const without = new Set<number>();
        const withBit = new Set([STACKED_BIT]);
        for (const draw of DRAWS) {
            // Whatever the sim's provisional pick over both links...
            const { destinationSpob: drawn } = wormholeExit(
                [BEFORE, AFTER], undefined, 0, draw);
            // ...a pilot without the bit always comes out in the "!b" copy,
            const exit = await resolver.wormholeExit(FAR, drawn, draw,
                without);
            expect(exit).withContext(`draw ${draw}`).toBe(BEFORE);
            expect(await resolver.systemOf(exit!, without)).toBe('test:771');
            // ...and one with it in the "b" copy.
            const exitWith = await resolver.wormholeExit(FAR, drawn, draw,
                withBit);
            expect(exitWith).withContext(`draw ${draw}`).toBe(AFTER);
            expect(await resolver.systemOf(exitWith!, withBit))
                .toBe('test:784');
        }
        // The way back has one link, in an always-visible system.
        expect(await resolver.wormholeExit(AFTER, FAR, 0.7, without))
            .toBe(FAR);
    });

    it('keeps the sim\'s own pick whenever every link is visible',
        async () => {
        const links = ['test:11', 'test:12', 'test:13'];
        const resolver = new GateDestinationResolver(catalog([
            { id: 'test:1', visibility: '', planets: ['test:10'] },
            { id: 'test:2', visibility: 'b5', planets: ['test:11'] },
            { id: 'test:3', visibility: '', planets: ['test:12'] },
            { id: 'test:4', visibility: '!b6', planets: ['test:13'] },
        ], [
            { id: 'test:10', destinations: links },
            ...links.map(id => ({ id, destinations: ['test:10'] })),
        ]));
        for (const draw of DRAWS) {
            const { destinationSpob: drawn } = wormholeExit(
                links, undefined, 0, draw);
            expect(await resolver.wormholeExit('test:10', drawn, draw,
                new Set([5]))).withContext(`draw ${draw}`).toBe(drawn!);
        }
        // With test:2 hidden (no b5) the draw spreads over the other two.
        const exits = new Set<string>();
        for (const draw of DRAWS) {
            const { destinationSpob: drawn } = wormholeExit(
                links, undefined, 0, draw);
            exits.add((await resolver.wormholeExit('test:10', drawn, draw,
                new Set()))!);
        }
        expect([...exits].sort()).toEqual(['test:12', 'test:13']);
    });

    it('lets the sim\'s pick stand when no link is visible', async () => {
        const resolver = new GateDestinationResolver(STACKED);
        // Both copies hidden: a contradiction no real bit set produces
        // here, so hide them through a catalog where both need a bit.
        const hidden = new GateDestinationResolver(catalog([
            { id: 'test:500', visibility: '', planets: [FAR] },
            { id: 'test:771', visibility: 'b1', planets: [BEFORE] },
            { id: 'test:784', visibility: 'b2', planets: [AFTER] },
        ], [{ id: FAR, destinations: [BEFORE, AFTER] }]));
        expect(await hidden.wormholeExit(FAR, AFTER, 0.9, new Set()))
            .toBe(AFTER);
        // A pick that is not one of the wormhole's links is left alone.
        expect(await resolver.wormholeExit(FAR, 'test:999', 0.1, new Set()))
            .toBe('test:999');
    });

    it('draws a random wormhole\'s exit only among visible link-less '
        + 'wormholes', async () => {
        const randoms = catalog([
            { id: 'test:1', visibility: '', planets: ['test:10'] },
            { id: 'test:2', visibility: 'b7', planets: ['test:11'] },
            { id: 'test:3', visibility: '', planets: ['test:12'] },
        ], [
            { id: 'test:10', destinations: [] },
            { id: 'test:11', destinations: [] },
            { id: 'test:12', destinations: [] },
        ]);
        const resolver = new GateDestinationResolver(randoms);
        for (const draw of DRAWS) {
            // test:11's system is hidden without b7: from test:10 the only
            // exit is test:12.
            expect(await resolver.wormholeExit('test:10', null, draw,
                new Set())).withContext(`draw ${draw}`).toBe('test:12');
        }
        // With b7 both others are candidates, as before.
        const exits = new Set<string>();
        for (const draw of DRAWS) {
            exits.add((await resolver.wormholeExit('test:10', null, draw,
                new Set([7])))!);
        }
        expect([...exits].sort()).toEqual(['test:11', 'test:12']);
        // No visible candidate at all: the whole pool, as before.
        const allHidden = new GateDestinationResolver(catalog([
            { id: 'test:2', visibility: 'b7', planets: ['test:11'] },
            { id: 'test:3', visibility: 'b8', planets: ['test:12'] },
        ], [
            { id: 'test:11', destinations: [] },
            { id: 'test:12', destinations: [] },
        ]));
        expect(await allHidden.wormholeExit('test:11', null, 0.2, new Set()))
            .toBe('test:12');
    });
});

describe('wormhole exit window (room rule `wormholes`)', () => {
    const WORMHOLE_UUID = `planet ${WORMHOLE_SPOB}`;
    /** Ticks in one window: an entry this many ticks after the last one
     * is past it. */
    const WINDOW_TICKS = Math.ceil(WORMHOLE_WINDOW_MS / SIMULATION_STEP_MS);

    /** A ship in the harness world, at a fixed place (makeShip's is
     * random): a pilot, or an NPC. */
    async function addShip(world: World,
        gameData: SimulationGameDataInterface, uuid: string,
        kind: 'pilot' | 'npc', index: number) {
        const ids = await gameData.ids;
        const shipData = await gameData.data.Ship.get([...ids.Ship].sort()[0]!);
        const ship = kind === 'npc' ? makeNpc(shipData) : makeShip(shipData);
        if (kind === 'pilot') {
            ship.components.set(PlayerShipSelector, undefined);
            ship.components.set(ControlledByComponent, { peerId: uuid });
        }
        const movement = ship.components.get(MovementStateComponent)!;
        ship.components.set(MovementStateComponent, {
            ...movement,
            position: new Position(300 + 100 * index, -200),
            rotation: new Angle(0),
            velocity: new Vector(0, 0),
        });
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
    }

    /** `uuid` goes into the wormhole: its arrival and the sim time of
     * the entry. */
    function enter(world: World, uuid: string) {
        let transit: GateTransit | undefined;
        let time = NaN;
        const subscription = world.events.get(GateTransitEvent).subscribe(
            ({ data }) => {
                if (data.uuid === uuid) {
                    transit = data;
                    time = world.resources.get(TimeResource)!.time;
                }
            });
        world.emit(LandEvent, { id: WORMHOLE_SPOB, uuid: WORMHOLE_UUID },
            [uuid]);
        stepUntil(world, () => transit !== undefined);
        subscription.unsubscribe();
        const arrival = transit!.entity.components.get(GateArrivalComponent)!;
        // The event and the component agree on the exit.
        expect(transit!.destinationSpob).toEqual(
            arrival.destinationSpob ?? null);
        return { arrival, time };
    }

    function step(world: World, ticks: number) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    function exitOf(arrival: GateArrival) {
        return {
            destinationSpob: arrival.destinationSpob ?? null,
            randomDraw: arrival.randomDraw,
        };
    }

    /** A deterministic world (no traffic, ships at fixed places) holding
     * the pilot SHIP_UUID and `others`, under `wormholes` (else no rules
     * record: the defaults). */
    async function harness(wormholes?: 'novajs' | 'original',
        others: Array<[string, 'pilot' | 'npc']> = [['pilot b', 'pilot']]) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(WORMHOLE_SYSTEM, gameData, 'worker',
            { npcs: false });
        if (wormholes) {
            applyRoomRules(world, { ...DEFAULT_ROOM_RULES, wormholes });
        }
        const ships: Array<[string, 'pilot' | 'npc']> =
            [[SHIP_UUID, 'pilot'], ...others];
        for (const [index, [uuid, kind]] of ships.entries()) {
            await addShip(world, gameData, uuid, kind, index);
        }
        world.step();
        return { world, gameData };
    }

    /** Gives Ossory Rift (link-less in the scenario) eight linked exits,
     * so an entry's draw shows in the exit itself. */
    function linkWormhole(world: World) {
        const destinations = Array.from({ length: 8 },
            (_, i) => `test:exit ${i}`);
        const planet = world.entities.get(WORMHOLE_UUID)!;
        const data = planet.components.get(PlanetDataComponent)!;
        planet.components.set(PlanetDataComponent, {
            ...data, gate: { ...data.gate!, destinations },
        });
        return destinations;
    }

    it('is a 7 s window and the default rule', () => {
        expect(WORMHOLE_WINDOW_MS).toBe(7000);
        expect(DEFAULT_ROOM_RULES.wormholes).toBe('novajs');
    });

    it('holds an open window\'s exit and draws once it lapses (pure)', () => {
        const window = { destinationSpob: 'b', randomDraw: 0.4, until: 7000 };
        const links = ['a', 'b', 'c', 'd'];
        expect(wormholeExit(links, window, 6999.9, 0.9))
            .toEqual({ destinationSpob: 'b', randomDraw: 0.4 });
        // Expired exactly at `until`: a fresh draw.
        expect(wormholeExit(links, window, 7000, 0.9))
            .toEqual({ destinationSpob: 'd', randomDraw: 0.9 });
        expect(wormholeExit(links, undefined, 0, 0.3))
            .toEqual({ destinationSpob: 'b', randomDraw: 0.3 });
        // Link-less: null, the draw carried for the browser to resolve.
        expect(wormholeExit([], undefined, 0, 0.3))
            .toEqual({ destinationSpob: null, randomDraw: 0.3 });
        expect(wormholeExit([], { destinationSpob: null, randomDraw: 0.6,
            until: 100 }, 50, 0.3))
            .toEqual({ destinationSpob: null, randomDraw: 0.6 });
    });

    it('gives a second pilot entering within 7 s the first one\'s exit',
        async () => {
            const { world } = await harness();
            const first = enter(world, SHIP_UUID);
            step(world, WINDOW_TICKS - 30);
            const second = enter(world, 'pilot b');
            expect(second.time - first.time).toBeLessThan(WORMHOLE_WINDOW_MS);
            expect(exitOf(second.arrival)).toEqual(exitOf(first.arrival));
            // The second entry restarted the window.
            expect(world.entities.get(WORMHOLE_UUID)!.components
                .get(WormholeWindowComponent)).toEqual({
                    ...exitOf(first.arrival),
                    until: second.time + WORMHOLE_WINDOW_MS,
                });
        }, 60_000);

    it('gives an NPC entering behind a pilot the pilot\'s exit', async () => {
        // The window is the wormhole's, not a pilot's: anything the sim
        // carries through it within the window takes the same exit.
        const { world } = await harness(undefined, [['npc c', 'npc']]);
        const pilot = enter(world, SHIP_UUID);
        step(world, 60);
        const npc = enter(world, 'npc c');
        expect(exitOf(npc.arrival)).toEqual(exitOf(pilot.arrival));
    }, 60_000);

    it('keeps a quick chain together: each entry restarts the 7 s',
        async () => {
            const { world } = await harness(undefined,
                [['pilot b', 'pilot'], ['pilot c', 'pilot']]);
            const first = enter(world, SHIP_UUID);
            const gap = Math.ceil(5000 / SIMULATION_STEP_MS);
            step(world, gap);
            const second = enter(world, 'pilot b');
            step(world, gap);
            const third = enter(world, 'pilot c');
            // Over 7 s after the first entry, but inside the window the
            // second one restarted.
            expect(third.time - first.time)
                .toBeGreaterThan(WORMHOLE_WINDOW_MS);
            expect(exitOf(second.arrival)).toEqual(exitOf(first.arrival));
            expect(exitOf(third.arrival)).toEqual(exitOf(first.arrival));
        }, 60_000);

    it('draws afresh once 7 s have passed since the last entry',
        async () => {
            const { world } = await harness();
            const destinations = linkWormhole(world);
            const first = enter(world, SHIP_UUID);
            step(world, WINDOW_TICKS + 1);
            const second = enter(world, 'pilot b');
            expect(second.time - first.time)
                .toBeGreaterThanOrEqual(WORMHOLE_WINDOW_MS);
            expect(second.arrival.randomDraw)
                .not.toEqual(first.arrival.randomDraw);
            // The fresh draw picks the exit, as any entry's does.
            expect(second.arrival.destinationSpob).toEqual(destinations[
                Math.floor(second.arrival.randomDraw * destinations.length)]);
            expect(world.entities.get(WORMHOLE_UUID)!.components
                .get(WormholeWindowComponent)!.until)
                .toEqual(second.time + WORMHOLE_WINDOW_MS);
        }, 60_000);

    it('holds a linked wormhole\'s chosen exit', async () => {
        const { world } = await harness();
        const destinations = linkWormhole(world);
        const first = enter(world, SHIP_UUID);
        step(world, 120);
        const second = enter(world, 'pilot b');
        expect(destinations).toContain(first.arrival.destinationSpob!);
        expect(second.arrival.destinationSpob)
            .toEqual(first.arrival.destinationSpob);
    }, 60_000);

    it("draws every entry independently under the 'original' rule",
        async () => {
            const { world } = await harness('original');
            const destinations = linkWormhole(world);
            const first = enter(world, SHIP_UUID);
            step(world, 60);
            const second = enter(world, 'pilot b');
            expect(second.arrival.randomDraw)
                .not.toEqual(first.arrival.randomDraw);
            for (const { arrival } of [first, second]) {
                expect(arrival.destinationSpob).toEqual(destinations[
                    Math.floor(arrival.randomDraw * destinations.length)]);
            }
            // Nothing is held.
            expect(world.entities.get(WORMHOLE_UUID)!.components
                .has(WormholeWindowComponent)).toBeFalse();
        }, 60_000);

    it('draws the same random numbers under either rule', async () => {
        // The draw happens on every entry, held window or not, so the
        // rule never shifts the room's random stream: the first entry of
        // each world, and the second's fresh draw past the window, match.
        const draws: number[][] = [];
        for (const rule of ['novajs', 'original'] as const) {
            const { world } = await harness(rule);
            const first = enter(world, SHIP_UUID);
            step(world, WINDOW_TICKS + 1);
            const second = enter(world, 'pilot b');
            draws.push([first.arrival.randomDraw, second.arrival.randomDraw]);
        }
        expect(draws[0]).toEqual(draws[1]);
    }, 60_000);

    it('is the same on two peers, and a baseline carries the window',
        async () => {
            // Two worlds of one room run the same entries on the same
            // ticks: the same exits, the same window, the same hash.
            const peers = [await harness(), await harness()];
            const results = peers.map(({ world }) => {
                const first = enter(world, SHIP_UUID);
                step(world, 90);
                const second = enter(world, 'pilot b');
                return { first, second };
            });
            expect(results[1]).toEqual(results[0]);
            expect(exitOf(results[0].second.arrival))
                .toEqual(exitOf(results[0].first.arrival));
            expect(hashWorld(peers[1].world).hash)
                .toEqual(hashWorld(peers[0].world).hash);

            // The window is serializer-registered state on the wormhole's
            // entity, so it crosses the wire in a baseline.
            const world = peers[0].world;
            const serializer = world.resources.get(SerializerResource)!;
            const wormhole = world.entities.get(WORMHOLE_UUID)!;
            const decoded = serializer.decode(serializer.encode(wormhole));
            expect(isRight(decoded)).toBeTrue();
            if (isRight(decoded)) {
                expect(decoded.right.components.get(WormholeWindowComponent))
                    .toEqual(wormhole.components.get(WormholeWindowComponent));
            }
        }, 120_000);
});
