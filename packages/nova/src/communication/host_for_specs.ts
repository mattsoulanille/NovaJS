import { appendFileSync } from 'node:fs';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import type { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { SystemIdResource } from '../nova_plugin/core/index.js';
import { DeathAIComponent } from '../nova_plugin/npc/index.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { startBuiltEngine } from '../rust_engine/built_engine.js';
import { comparingCoreFactory } from '../rust_engine/comparing_core.js';
import { RustEngine, rustCoreFactory } from '../rust_engine/rust_core.js';
import { FeedRecorder, firstDifference, HostFeed, playFeed } from './core_comparison.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';

/**
 * The bridge host of a spec that has a room, on the engine that NOVA_SPEC_CORE
 * says (scripts/rust_specs.mjs runs the specs with each):
 *
 *   (not set)  TypeScript.
 *   both       Both at once (comparing_core.ts), and no difference may be found:
 *              the host has all from Rust, and TypeScript plays beside it on the
 *              world that the spec looks into. One that changes that world by itself
 *              makes a difference: rust_specs.mjs has the list of those.
 *   mixed      Every other host as with `both`, and those between on TypeScript:
 *              rooms of both kinds, as far as a spec has more than one host. Which
 *              begins goes by the spec's name.
 *   replay     TypeScript, so that every spec passes as it is, and what the host
 *              was given is recorded. After the spec each core gets it once more
 *              (core_comparison.ts), and all they do must be alike: the state
 *              after every tick, frames, events, answers. Of what the spec did
 *              to the world by itself the cores know nothing.
 */
export type SpecCore = 'both' | 'mixed' | 'replay' | undefined;
export const SPEC_CORE = (process.env.NOVA_SPEC_CORE || undefined) as SpecCore;

type HostOptions = NonNullable<ConstructorParameters<typeof SimulationBridgeHost>[2]>;

interface Recorded { feed: HostFeed, gameData: SimulationGameDataInterface, makeWorld(): Promise<World> }
const recorded: Recorded[] = [];
/** The hosts of this spec that are on another engine. */
const played: SimulationBridgeHost[] = [];
/** One instance for all rooms that are played one after another. */
const kept = new WeakMap<SimulationGameDataInterface, Promise<RustEngine>>();

let spec = '';
/** The hosts of this spec so far ('mixed'). */
let hosts = 0;
const begins = () => [...spec].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 2;
/** A line of the report (NOVA_SPEC_REPORT): how it went, and of which spec. */
function report(what: string, more: object = {}) {
    if (process.env.NOVA_SPEC_REPORT) {
        appendFileSync(process.env.NOVA_SPEC_REPORT, JSON.stringify({ spec, what, ...more }) + '\n');
    }
}

export async function newHost(world: World, gameData: SimulationGameDataInterface,
    options: HostOptions = {}, HostClass = SimulationBridgeHost): Promise<SimulationBridgeHost> {
    const systemId = world.resources.get(SystemIdResource)!;
    const makeWorld = () => makeSystem(systemId, gameData,
        gameData.getSettings ? 'worker' : 'node',
        { npcs: world.entities.has('npc spawner') });
    if (SPEC_CORE === undefined || options.makeCore) {
        return new HostClass(world, gameData, options);
    }
    if (SPEC_CORE === 'mixed' && (begins() + hosts++) % 2 === 1) {
        report('on TypeScript');
        return withWholeShips(new HostClass(world, gameData, options));
    }
    if (SPEC_CORE !== 'replay') {
        const engine = await startBuiltEngine(gameData);
        const ofHost = await makeWorld();
        ofHost.resources.set(CommunicatorResource, world.resources.get(CommunicatorResource)!);
        const host = new HostClass(ofHost, gameData, { ...options,
            makeCore: await comparingCoreFactory(engine, ofHost, () => Promise.resolve(world),
                ({ tick }) => fail(`the engines differ at tick ${tick}`)) });
        played.push(host);
        return withWholeShips(host);
    }
    const communicator = world.resources.get(CommunicatorResource);
    const why = !communicator ? 'no room'
        : (world.resources.get(TimeResource)?.frame ?? 0) !== 0 ? 'its world was played before it had a host'
            : hashSimulationState(world).hash !== hashSimulationState(await makeWorld()).hash
                ? 'its world was changed by hand before it had a host' : undefined;
    if (why) {
        report('not replayed', { why });
        return new HostClass(world, gameData, options);
    }
    const recorder = new FeedRecorder(communicator as MockCommunicator,
        options.directLink?.received as Subject<{ source: string, bytes: Uint8Array }> | undefined);
    recorded.push({ feed: recorder.feed, gameData, makeWorld });
    return withWholeShips(recorder.watch(new HostClass(world, gameData, options)));
}

/** `host`, given ships as a client sends them: many a spec leaves out what every
 * client has set, the owner of a pilot's ship, and of nobody's that it dies
 * like any other. The Rust engine takes no ship without. */
function withWholeShips(host: SimulationBridgeHost): SimulationBridgeHost {
    const addEntity: SimulationBridgeHost['addEntity'] = async (uuid, entity) => {
        const components = [...entity.components];
        const get = (name: string) => components.find(([is]) => is === name);
        const controlled = get(ControlledByComponent.name!)?.[1] as { peerId: string } | undefined;
        if (controlled && !get(MultiplayerData.name!)) {
            components.push([MultiplayerData.name!, { owner: controlled.peerId }]);
        }
        if (!controlled && get(ShipComponent.name!) && !get(DeathAIComponent.name!)) {
            components.push([DeathAIComponent.name!, null]);
        }
        return await host.addEntity(uuid, { ...entity, components });
    };
    return new Proxy(host, {
        get: (target, property) => {
            const value: unknown = property === 'addEntity' ? addEntity
                : Reflect.get(target, property, target);
            return typeof value === 'function' && !Object.hasOwn(target, property)
                ? (...args: unknown[]): unknown => Reflect.apply(value, target, args) : value;
        },
    });
}

async function replay({ feed, gameData, makeWorld }: Recorded) {
    let engine = kept.get(gameData);
    if (!engine) {
        engine = startBuiltEngine(gameData);
        kept.set(gameData, engine);
    }
    const started = await engine;
    const options = { makeWorld, gameData, states: false };
    const standard = await playFeed(feed, options);
    const rust = await playFeed(feed, { ...options,
        prepareCore: world => rustCoreFactory(started, world) });
    const difference = firstDifference(standard, rust);
    const { step = 0, frame = 0, event = 0, rollbackTo = 0 } = standard.counts;
    report(difference ? 'differs' : 'alike', { step, frame, event, rollbackTo,
        ...difference ? { difference } : {} });
    expect(difference).withContext('Rust beside TypeScript on what the host was given').toBeUndefined();
}

if (SPEC_CORE !== undefined) {
    jasmine.getEnv().addReporter({
        specStarted: ({ fullName }) => { spec = fullName; hosts = 0; },
        specDone: ({ status, duration }) => report(status, { ms: duration }),
    });
    // (What a host of beforeAll was given goes to the first spec after it.)
    afterEach(async () => {
        for (const host of played.splice(0)) {
            // (It would have gone on on the standard one, and the spec have passed for that.)
            const { coreRefusal } = host.status();
            report(coreRefusal ? 'refused' : 'played', { why: coreRefusal });
            expect(coreRefusal).withContext('why the Rust engine did not play on').toBeUndefined();
        }
        for (const one of recorded.splice(0)) {
            await replay(one);
        }
    }, 600_000);
}
