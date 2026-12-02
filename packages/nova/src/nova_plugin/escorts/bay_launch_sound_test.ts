import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    CommunicatorResource, MultiplayerData,
} from 'nova_ecs/plugins/multiplayer_plugin';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { World } from 'nova_ecs/world';
import { GameDataAggregator } from '../../server/parsing/game_data_aggregator.js';
import { wrapRollbackMessage } from '../../communication/rollback_protocol.js';
import {
    getIntegrationGameData, getPluginGameData, makeSimulationBridgeHarness,
} from '../../communication/simulation_test_fixture.js';
import { ActiveSecondaryWeapon } from '../combat/index.js';
import { SoundEvent, SoundEventData } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { ControlledByComponent } from '../player/index.js';
import {
    makeShip, SourceComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * A bay launch is heard once
 * ============================================================================
 *
 * Matthew, 2026-11-30: "The 'launch fighter from bay' weapon sound is
 * currently playing more times than it should when I launch four hayais
 * from this pilot. It plays 6 times." (pilots_debug/
 * Cade_Connelly_bay_launch_sound.plt: ARPIA's Hayai carrier, arpia:458.)
 *
 * The Hayai Bay's wëap is loop-flagged (Flags 0x0010, snd 229, 0.58 s),
 * and the launch went out as a `{ loop: true }` SoundEvent; the display
 * derived a weapon loop from the held trigger and the bay's 1.5 s reload
 * window, so a press held past the sample played the launch sound again.
 * The sim side of the rule: every launch emits exactly one SoundEvent,
 * marked `loop` for a loop-flagged bay (the display then plays it only
 * while no copy of it is playing, as the original does: bayloop,
 * 2026-11-30), a refused press (reloading, bay empty) emits none, and a
 * rollback that re-simulates the launch tick forwards nothing more to the
 * display. (The display side: looping_sounds_test.ts and
 * sound_plugin_test.ts.)
 */

const ARPIA = 'arpia';
/** The pilot's ship: an ARPIA carrier with a Hayai Bay. */
const HAYAI_CARRIER = 'arpia:458';
const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;

/** The carrier's Hayai Bay weapon id and its launch sound. */
async function hayaiBay(gameData: GameDataAggregator, carrier: Entity) {
    for (const id of carrier.components.get(WeaponsStateComponent)?.keys()
        ?? []) {
        const weapon = await gameData.data.Weapon.get(id);
        if (weapon.type === 'BayWeaponData' && /Hayai/.test(weapon.name)) {
            return { id, sound: weapon.sound!, weapon };
        }
    }
    throw new Error(`${HAYAI_CARRIER} carries no Hayai Bay`);
}

function park(entity: Entity) {
    entity.components.set(MovementStateComponent, {
        accelerating: 0,
        position: new Position(0, 0),
        rotation: new Angle(0),
        turnBack: false,
        turning: 0,
        velocity: new Vector(0, 0),
    });
}

function fightersOf(world: World, carrier: string) {
    return [...world.entities].filter(([, entity]) =>
        entity.components.has(BayFighterComponent)
        && entity.components.get(SourceComponent) === carrier).length;
}

/**
 * These specs parse the ARPIA plug-in on top of the real game data, which
 * passes in a few seconds on an idle machine but went past Jasmine's 5 s
 * default twice while several builds ran at once (2026-12-02).
 */
const ARPIA_SPEC_TIMEOUT_MS = 30_000;

describe('a Hayai Bay launch is heard exactly once (ARPIA)', () => {
    it('emits one SoundEvent per launch and none for a refused '
        + 'press, the trigger held throughout', async () => {
            const gameData = await getPluginGameData(ARPIA);
            if (!gameData) {
                pending('ARPIA plug-in not installed');
                return;
            }
            const world = await makeSystem('nova:226', gameData, undefined,
                { npcs: false });
            const carrier = makeShip(
                await gameData.data.Ship.get(HAYAI_CARRIER));
            carrier.components.set(MultiplayerData, { owner: 'server' });
            carrier.components.set(ControlledByComponent, { peerId: 'p' });
            await completeEntity(world, carrier);
            park(carrier);
            world.entities.set('player', carrier);
            const bay = await hayaiBay(gameData, carrier);
            expect(bay.weapon.loopSound).withContext('the data under test')
                .toBeTrue();

            const heard: SoundEventData[] = [];
            world.events.get(SoundEvent).subscribe(({ data }) => {
                if (data.id === bay.sound) {
                    heard.push(data);
                }
            });
            // The worst case: one press held for the whole bay and well
            // past it (every reload tick in between is a refused press).
            carrier.components.get(WeaponsStateComponent)!.get(bay.id)!
                .firing = true;
            let launches = 0;
            let fighters = 0;
            const reloadTicks = Math.ceil(bay.weapon.reload
                / SIMULATION_STEP_MS);
            for (let i = 0; i < 12 * reloadTicks; i++) {
                world.step();
                const now = fightersOf(world, 'player');
                launches += Math.max(0, now - fighters);
                fighters = now;
                expect(heard.length).withContext(`tick ${i}`)
                    .toEqual(launches);
            }
            expect(launches).withContext('the bay emptied').toBeGreaterThan(1);
            // Marked as the loop-flagged sound it is: the display plays it
            // only while no copy is playing (bayloop), never as a loop.
            expect(heard.every(data => data.loop === true && !data.stop))
                .toBeTrue();
        }, ARPIA_SPEC_TIMEOUT_MS);

    it('forwards the launch sound to the display once across a rollback '
        + 'that re-simulates the launch tick', async () => {
            const pluginData = await getPluginGameData(ARPIA);
            if (!pluginData) {
                pending('ARPIA plug-in not installed');
                return;
            }
            const { client, world, gameData } =
                await makeSimulationBridgeHarness(Promise.resolve(pluginData));
            const carrier = makeShip(
                await gameData.data.Ship.get(HAYAI_CARRIER));
            carrier.components.set(MultiplayerData, { owner: 'server' });
            carrier.components.set(ControlledByComponent,
                { peerId: 'server' });
            await completeEntity(world, carrier);
            park(carrier);
            world.entities.set('player', carrier);
            const bay = await hayaiBay(gameData, carrier);

            // Let the new ship's weapons finish their first reload, then
            // select the Hayai Bay as the pilot does (`w`).
            client.step(2 * TICKS_PER_S);
            for (let i = 0; i < 20; i++) {
                if (carrier.components.get(ActiveSecondaryWeapon)
                    ?.secondary === bay.id) {
                    break;
                }
                client.controlEvents([{ action: 'nextSecondary',
                    state: 'start' }]);
                client.step();
                client.controlEvents([{ action: 'nextSecondary',
                    state: false }]);
                client.step();
            }
            expect(carrier.components.get(ActiveSecondaryWeapon)?.secondary)
                .toBe(bay.id);
            client.snapshot();

            const launchSounds = (frame: ReturnType<typeof client.snapshot>) =>
                frame.events.filter(event => event.name === SoundEvent.name
                    && (event.data as SoundEventData).id === bay.sound);

            // One tap: the launch.
            client.controlEvents([{ action: 'fireSecondary',
                state: 'start' }]);
            let launchTick: number | undefined;
            for (let i = 0; i < 10 && launchTick === undefined; i++) {
                client.step();
                if (fightersOf(world, 'player') > 0) {
                    launchTick = client.status().tick;
                }
            }
            client.controlEvents([{ action: 'fireSecondary', state: false }]);
            client.step();
            expect(launchTick).withContext('launched').toBeDefined();
            const first = client.snapshot();
            expect(launchSounds(first).length).toBe(1);
            expect(launchSounds(first)[0].data)
                .toEqual({ id: bay.sound, loop: true });

            // Another peer's record, stamped before the launch, arrives
            // late: the host rolls back and re-simulates the launch tick.
            const rollbacksBefore = client.status()
                .rollbackEvents?.['rollback'] ?? 0;
            const communicator = world.resources
                .get(CommunicatorResource) as MockCommunicator;
            communicator.messages.next({
                source: 'server',
                message: wrapRollbackMessage({
                    kind: 'inputs',
                    record: {
                        peerId: 'peer-b', tick: launchTick! - 3,
                        inputs: [{ kind: 'setTarget', target: null }],
                    },
                }),
            });
            client.step();
            expect(client.status().rollbackEvents?.['rollback'] ?? 0)
                .withContext('a rollback happened')
                .toBeGreaterThan(rollbacksBefore);
            expect(fightersOf(world, 'player')).toBe(1);
            const after = client.snapshot();
            expect(launchSounds(after).length)
                .withContext('the re-simulated launch is not heard again')
                .toBe(0);
        }, ARPIA_SPEC_TIMEOUT_MS);
});

/**
 * The stock Polaris Raven's Manta Bays (wëap 154, Flags 0x0002: no loop
 * flag; no stock bay has it) — the bayloop reference's control: every
 * launch played the sound, so every launch is a plain one-shot event.
 */
describe('a stock fighter bay launch', () => {
    it('emits one plain SoundEvent per launch (the Raven\'s Manta Bay)',
        async () => {
            const gameData = await getIntegrationGameData();
            const world = await makeSystem('nova:226', gameData, undefined,
                { npcs: false });
            const raven = makeShip(await gameData.data.Ship.get('nova:164'));
            raven.components.set(MultiplayerData, { owner: 'server' });
            raven.components.set(ControlledByComponent, { peerId: 'p' });
            await completeEntity(world, raven);
            park(raven);
            world.entities.set('player', raven);
            const bay = await gameData.data.Weapon.get('nova:154');
            expect(bay.loopSound).withContext('the data under test')
                .toBeFalse();
            const heard: SoundEventData[] = [];
            world.events.get(SoundEvent).subscribe(({ data }) => {
                if (data.id === bay.sound) {
                    heard.push(data);
                }
            });
            raven.components.get(WeaponsStateComponent)!.get('nova:154')!
                .firing = true;
            let launches = 0;
            let fighters = 0;
            for (let i = 0; i < 10 * TICKS_PER_S; i++) {
                world.step();
                const now = fightersOf(world, 'player');
                launches += Math.max(0, now - fighters);
                fighters = now;
            }
            expect(launches).withContext('the bay emptied').toBe(8);
            expect(heard).toEqual(Array.from({ length: 8 },
                () => ({ id: bay.sound! })));
        });
});
