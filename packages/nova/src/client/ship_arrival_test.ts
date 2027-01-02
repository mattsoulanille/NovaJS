import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import type Stats from 'stats.js';
import type {
    AsyncSimulationBridgeClient,
} from '../communication/async_simulation_bridge_client.js';
import type { SimulationFrame } from '../communication/simulation_frame.js';
import { SAVE_KEY, setActiveSaveKey } from '../nova_plugin/pilot/index.js';
import {
    CreditsComponent, EscortIdentityComponent, NO_DEAL, PlayerEscortComponent,
    PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import {
    arrive, beginTransit, claimSystem, ClientStateSlot, land, LiveSystem,
    loseSync, releaseClaim, strand,
} from './client_state.js';
import {
    flushCarriedJumpEscorts, FleetLedger, getPlayerShipEntity,
} from './fleet_ledger.js';
import { FramePump } from './frame_pump.js';
import type { SimulationGameData } from './gamedata/simulation_game_data.js';
import { PlayerPersistence } from './player_save.js';
import type { ClientRuntime } from './runtime.js';
import { shipOnItsWay, waitForPlayerShip } from './ship_arrival.js';

const PLAYER = 'player-uuid', HULL = 'nova:128';

function movement() {
    return {
        accelerating: 0, position: new Position(0, 0), rotation: new Angle(0),
        turnBack: false, turning: 0, velocity: new Vector(0, 0),
    };
}

/** The player's ship with `credits`, as a display world holds it. */
function playerShip(credits: number): Entity {
    return new Entity('player')
        .addComponent(ShipComponent, { id: HULL })
        .addComponent(CreditsComponent, { credits })
        .addComponent(MovementStateComponent, movement())
        .addComponent(PlayerShipSelector, undefined);
}

const serializer = { encode: (e: Entity) => ({ name: e.name, components: [] }) };

function system(systemId: string, entryFrames: SimulationFrame[] = []) {
    return {
        systemId, world: new World(systemId), entryFrames, serializer,
    } as unknown as LiveSystem;
}

/**
 * Escape, or the page closing, in the moment of an arrival: the system is
 * up and its display world has no player ship yet (#523).
 */
describe('leaving the game in the moment of an arrival (#523)', () => {
    let original: PropertyDescriptor | undefined;
    let items: Map<string, string>;
    let warn: jasmine.Spy;
    /** The warnings of an exit. Only these: another spec file's game data, still
     * loading in this process, warns through the same console. */
    const ownWarnings = () => warn.calls.allArgs().map(([text]) => String(text))
        .filter(text => text.startsWith('Leaving the game:'));

    beforeEach(() => {
        items = new Map();
        original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true, writable: true, value: {
                getItem: (key: string) => items.get(key) ?? null,
                setItem: (key: string, value: string) => items.set(key, value),
                removeItem: (key: string) => items.delete(key),
            },
        });
        setActiveSaveKey(SAVE_KEY);
        warn = spyOn(console, 'warn');
    });
    afterEach(() => {
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
        setActiveSaveKey(SAVE_KEY);
    });

    const saved = () => {
        const { data } = JSON.parse(items.get(SAVE_KEY)!);
        return { system: data.system, credits: data.credits };
    };

    /**
     * A pilot saved in A with 100 credits, who then earned 400 more and is
     * on the way to B, whose entry stepped `entryFrames`.
     */
    function bench(entryFrames: SimulationFrame[] = []) {
        const a = system('A'), b = system('B', entryFrames);
        const transit = {
            kind: 'gate' as const, from: 'A', to: 'B', uuid: PLAYER,
            entity: playerShip(500),
        };
        const state = new ClientStateSlot({ kind: 'inSpace', system: a });
        const fleet = new FleetLedger();
        const saves = new PlayerPersistence(state, fleet,
            {} as SimulationGameData);
        a.world.entities.set(PLAYER, playerShip(100));
        expect(saves.saveNow()).toBeTrue();
        return {
            a, b, state, fleet, saves,
            depart: () => {
                a.world.entities.delete(PLAYER);
                state.apply(s => claimSystem(beginTransit(s, transit),
                    { systemId: 'B' }));
            },
            arrive: () => { state.apply(s => arrive(s, b)); },
            /** The simulation's frame with the ship in it is applied. */
            shipShows: () => { b.world.entities.set(PLAYER, playerShip(500)); },
        };
    }

    /** A wait that has to be over on its own, long before its limit. */
    const settled = async (b: ReturnType<typeof bench>) => {
        let over = false;
        const wait = waitForPlayerShip(b, 60_000).then(() => { over = true; });
        for (let i = 0; i < 100 && !over; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(over).toBeTrue();
        await wait;
    };

    it('a save takes up the frames the entry stepped, and holds the '
        + 'journey: no ticker frame has run', () => {
        const b = bench([{} as SimulationFrame]);
        const pump = new FramePump(b as unknown as ClientRuntime,
            new World('outer'), {} as Stats);
        const applied = spyOn(pump as unknown as { applyFrame(): void },
            'applyFrame').and.callFake(b.shipShows);
        b.saves.arrivalTaker = () => pump.takeUpArrival();
        b.depart();
        b.arrive();
        expect(getPlayerShipEntity(b.b.world)).toBeUndefined();
        expect(b.saves.saveNow()).toBeTrue();
        expect(saved()).toEqual({ system: 'B', credits: 500 });
        // The ticker's own take-up then finds it done: no frame twice.
        pump.takeUpArrival();
        b.saves.saveNow();
        expect(applied).toHaveBeenCalledTimes(1);
    });

    it('an exit waits for a ship that comes later, and its save holds the '
        + 'journey', async () => {
        const b = bench();
        b.depart();
        b.arrive();
        const wait = waitForPlayerShip(b, 60_000);
        setTimeout(b.shipShows, 30);
        await wait;
        expect(b.saves.saveNow()).toBeTrue();
        expect(saved()).toEqual({ system: 'B', credits: 500 });
        expect(ownWarnings()).toEqual([]);
    });

    it('an exit between two systems waits for the far side', async () => {
        const b = bench();
        b.depart();
        expect(shipOnItsWay(b.state.state)).toBeTrue();
        setTimeout(b.arrive, 15);
        setTimeout(b.shipShows, 30);
        await waitForPlayerShip(b, 60_000);
        expect(b.saves.saveNow()).toBeTrue();
        expect(saved()).toEqual({ system: 'B', credits: 500 });
    });

    it('gives up on a ship that never comes, says so, and leaves the last '
        + 'save whole', async () => {
        const b = bench();
        b.depart();
        b.arrive();
        await waitForPlayerShip(b, 30);
        expect(ownWarnings()).toEqual([
            jasmine.stringMatching(/never came into B; the last save stands/)]);
        expect(b.saves.saveNow()).toBeFalse();
        expect(saved()).toEqual({ system: 'A', credits: 100 });
    });

    it('does not wait where no ship is to come', async () => {
        // In flight, and docked: the client has the ship.
        const flying = bench();
        await settled(flying);
        flying.state.apply(s => land(s, {
            uuid: PLAYER, entity: playerShip(500), planetId: 'p' }));
        flying.a.world.entities.delete(PLAYER);
        await settled(flying);
        // Stranded: no world will ever have it.
        const stranded = bench();
        stranded.depart();
        stranded.state.apply(releaseClaim);
        stranded.state.apply(s => strand(s, 'x'));
        await settled(stranded);
        expect(ownWarnings()).toEqual([]);
    });

    it('stops waiting when sync is lost, or the pilot\'s game ends',
        async () => {
            const lost = bench();
            lost.depart();
            lost.arrive();
            setTimeout(() => lost.state.apply(loseSync), 15);
            await settled(lost);
            const dead = bench();
            dead.a.world.entities.delete(PLAYER);
            setTimeout(() => dead.saves.endGame(), 15);
            await settled(dead);
            expect(ownWarnings()).toEqual([]);
        });
});

/**
 * A gate arrival's escorts go in only once the player is out of the gate
 * (flushCarriedJumpEscorts), and the display shows them a frame later still.
 */
describe('a save while escorts go in beside a flying player (#523)', () => {
    const ESCORT = 'escort-identity';

    function bench() {
        const live = system('B');
        const player = playerShip(1);
        live.world.entities.set(PLAYER, player);
        const escort = new Entity('escort')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(MovementStateComponent, movement())
            .addComponent(EscortIdentityComponent, { id: ESCORT })
            .addComponent(PlayerEscortComponent, { player: PLAYER,
                parent: PLAYER, provenance: 'hired', deal: NO_DEAL });
        const fleet = new FleetLedger();
        fleet.jumping.push({ player: PLAYER, uuid: 'old', entity: escort });
        const state = new ClientStateSlot({ kind: 'inSpace', system: live });
        const gameData = new MockGameData();
        gameData.data.Ship.map.set(HULL, { ...getDefaultShipData(), id: HULL });
        const saves = new PlayerPersistence(state, fleet,
            gameData as unknown as SimulationGameData);
        /** How many escorts a save taken now would hold. */
        const held = () => saves.buildSaveData()!.escorts.length;
        const knobs = { refuse: false, breakDown: false };
        const during: number[] = [];
        let uuid = '';
        const bridge = {
            addEntity: async (id: string) => {
                uuid = id;
                during.push(held());
                await Promise.resolve();
                if (knobs.refuse) {
                    throw new Error('refused');
                }
            },
        } as unknown as AsyncSimulationBridgeClient;
        const flush = () => flushCarriedJumpEscorts({
            fleet, gameData: gameData as unknown as SimulationGameData,
            ownerUuid: () => {
                if (knobs.breakDown) {
                    throw new Error('broke down');
                }
                return 'peer-1';
            },
        }, bridge, live.world);
        return {
            live, escort, fleet, held, during, flush, knobs, uuid: () => uuid,
        };
    }

    it('holds them until the display shows them, and once after', async () => {
        const b = bench();
        expect(b.held()).toBe(1);
        const flush = b.flush();
        expect(b.held()).toBe(1);
        await flush;
        expect(b.during).toEqual([1]);
        // In the simulation, and not on the screen: an exit here used to
        // save the ship without its escorts.
        expect(b.fleet.jumping).toEqual([]);
        expect(b.live.world.entities.has(b.uuid())).toBeFalse();
        expect(b.held()).toBe(1);
        // The frame that shows it (frame_pump.ts applyFrame).
        b.live.world.entities.set(b.uuid(), b.escort);
        b.fleet.escortReturned(b.uuid(), b.escort);
        expect(b.held()).toBe(1);
        // From then on the world has the word: one sent away is gone.
        b.live.world.entities.delete(b.uuid());
        expect(b.held()).toBe(0);
    });

    it('lets go of one that died before it was ever shown', async () => {
        const b = bench();
        await b.flush();
        b.fleet.noteDeath(b.uuid());
        expect(b.held()).toBe(0);
    });

    it('has one that was refused back on its roster, once', async () => {
        spyOn(console, 'warn');
        const b = bench();
        b.knobs.refuse = true;
        await b.flush();
        expect(b.fleet.jumping.length).toBe(1);
        expect(b.held()).toBe(1);
        b.fleet.jumping.length = 0;
        expect(b.held()).toBe(0);
    });

    it('has them back on the roster, once, when the flush breaks down before '
        + 'anything went in', async () => {
            const b = bench();
            b.knobs.breakDown = true;
            await expectAsync(b.flush()).toBeRejectedWithError('broke down');
            expect(b.fleet.jumping.map(row => row.uuid)).toEqual(['old']);
            expect(b.held()).toBe(1);
            b.fleet.jumping.length = 0;
            expect(b.held()).toBe(0);
        });

    it('forgets them with the world they were going into', async () => {
        const b = bench();
        await b.flush();
        b.fleet.resetSlotFloor();
        expect(b.held()).toBe(0);
    });

    it('lets go of one that is carried out again before it was ever shown',
        async () => {
            // In with the frame that lands it: the display never holds it.
            const b = bench();
            await b.flush();
            b.fleet.pushCarried(b.fleet.landed,
                { player: PLAYER, uuid: b.uuid(), entity: b.escort });
            expect(b.held()).toBe(1);
            // Sold in the port (or lifted off again, and lost in a fight).
            b.fleet.landed.length = 0;
            expect(b.held()).toBe(0);
        });

    it('lets go of one that shows under another uuid', async () => {
        const b = bench();
        await b.flush();
        const again = new Entity('escort', b.escort.components);
        b.live.world.entities.set('another', again);
        b.fleet.escortReturned('another', again);
        expect(b.held()).toBe(1);
        b.live.world.entities.delete('another');
        expect(b.held()).toBe(0);
    });
});
