import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { Entity } from 'nova_ecs/entity';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { ClientStateSlot, LiveSystem } from '../client/client_state.js';
import { onLeaveSpaceport } from '../client/docking.js';
import type { ClientRuntime } from '../client/runtime.js';
import { GameDateComponent } from '../nova_plugin/player/index.js';
import { DockedShip, DockedShipResource } from './docked_ship.js';
import { TAKE_OFF_LEADS, takeOffMessage } from './status_bar_content.js';
import {
    DateSuffixResource, STATUS_LINE_HOLD_MS, StatusLineLanded,
    StatusLineResource, TAKE_OFF_LINE_HOLD_MS,
} from './status_message_plugin.js';

/**
 * The status line across a landing (reference "The status line while
 * landed (landedline)", three landings at Earth on the original): the
 * clearance line ("..., you're cleared to land. Commence final
 * approach."), still fresh when the ship touches down, goes AT the
 * landing; the spaceport shows nothing at the bottom left (the status bar
 * stays drawn); the take-off says "<lead> <stellar> on <date>." with one
 * of STR# 2002's five leads, for about 4.4 s, and then the line is empty.
 */
describe('the status line across a landing (reference landedline)', () => {
    /** A stand-in StatusLine that records what it was told. */
    function fakeLine() {
        const line = {
            message: 'Landed Line, you\'re cleared to land. Commence final '
                + 'approach.',
            hold: STATUS_LINE_HOLD_MS,
            clears: 0,
            container: { visible: true, alpha: 1 },
            setMessage(message: string, _time: number,
                holdMs = STATUS_LINE_HOLD_MS) {
                line.message = message;
                line.hold = holdMs;
            },
            clear() {
                line.message = '';
                line.clears++;
                line.container.alpha = 0;
            },
            update() { },
        };
        return line;
    }

    function displayWorld() {
        const world = new World('display');
        const line = fakeLine();
        world.resources.set(StatusLineResource, line as never);
        world.resources.set(DockedShipResource, {});
        world.resources.set(DateSuffixResource, { prefix: '', suffix: ' NC' });
        world.resources.set(TimeResource,
            { time: 1000, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.addSystem(StatusLineLanded);
        return { world, line };
    }

    it('clears the clearance line at the landing and draws nothing while '
        + 'landed', () => {
            const { world, line } = displayWorld();
            world.step();
            expect(line.container.visible).toBeTrue();
            expect(line.clears).toBe(0);

            world.resources.get(DockedShipResource)!.current =
                new DockedShip(new Entity());
            world.step();
            expect(line.message).toBe('');
            expect(line.container.visible).toBeFalse();

            // A line posted under the spaceport (the world keeps
            // simulating: a distress call) is not drawn there, and the
            // landing's clear is not repeated over it.
            line.setMessage('Kit Shipping: Mayday, Mayday!', 2000);
            world.step();
            world.step();
            expect(line.clears).toBe(1);
            expect(line.container.visible).toBeFalse();

            // Back in flight: the line draws again.
            world.resources.get(DockedShipResource)!.current = undefined;
            world.step();
            expect(line.container.visible).toBeTrue();
        });

    it('clears it again at the next landing', () => {
        const { world, line } = displayWorld();
        const docked = world.resources.get(DockedShipResource)!;
        for (let landing = 1; landing <= 2; landing++) {
            line.setMessage('You are cleared to land. Commence final '
                + 'approach.', 0);
            docked.current = new DockedShip(new Entity());
            world.step();
            expect(line.clears).toBe(landing);
            docked.current = undefined;
            world.step();
        }
    });

    it('says "<lead> <stellar> on <date>." at the take-off, held 4.4 s, '
        + 'and a landed Qxxx message takes its place', async () => {
            const { world, line } = displayWorld();
            const data = new MockGameData();
            data.data.Planet.map.set('nova:128', {
                ...getDefaultPlanetData(), id: 'nova:128', name: 'Earth',
            });
            // Warm, as a landing leaves it (makeSystem loads the system's
            // stellars before the world steps).
            await data.data.Planet.get('nova:128');
            const hull = new Entity('player').addComponent(GameDateComponent,
                { day: 24, month: 6, year: 1177 });
            const state = new ClientStateSlot({
                kind: 'landed',
                system: { systemId: 'nova:128', world } as unknown as LiveSystem,
                ship: { uuid: 'player', entity: hull, planetId: 'nova:128' },
            });
            const runtime = {
                state, gameData: data,
                saves: { recordCheckpointNow: () => undefined },
            } as unknown as ClientRuntime;
            world.resources.get(DockedShipResource)!.current =
                new DockedShip(hull);
            world.step();

            onLeaveSpaceport(runtime, hull);
            expect(line.message).toMatch(
                /^(Launching from|Blasting off from|Taking off from|Leaving|Departing) Earth on June 24th, 1177 NC\.$/);
            expect(line.hold).toBe(TAKE_OFF_LINE_HOLD_MS);
            expect(state.state.kind).toBe('landed');

            // The spaceport closes: the line draws, nothing clears it.
            world.resources.get(DockedShipResource)!.current = undefined;
            world.step();
            expect(line.container.visible).toBeTrue();
            expect(line.message).toContain('Earth on June 24th');

            // With a Qxxx message the message stands.
            const again = displayWorld();
            const state2 = new ClientStateSlot({
                kind: 'landed',
                system: { systemId: 'nova:128', world: again.world } as
                    unknown as LiveSystem,
                ship: { uuid: 'player', entity: hull, planetId: 'nova:128' },
            });
            onLeaveSpaceport({ ...runtime, state: state2 } as ClientRuntime,
                hull, ['Your cargo has been unloaded.']);
            expect(again.line.message).toBe('Your cargo has been unloaded.');
        });

    it('uses STR# 2002\'s five take-off leads (54-58)', () => {
        expect(TAKE_OFF_LEADS.map(l => l.index)).toEqual([54, 55, 56, 57, 58]);
        const date = { day: 25, month: 6, year: 1177 };
        expect(takeOffMessage('Earth', date, ' NC', 0))
            .toBe('Launching from Earth on June 25th, 1177 NC.');
        expect(takeOffMessage('Earth', date, ' NC', 2))
            .toBe('Taking off from Earth on June 25th, 1177 NC.');
        expect(takeOffMessage('Earth', date, ' NC', 4))
            .toBe('Departing Earth on June 25th, 1177 NC.');
        expect(takeOffMessage('Kit FF Port', date, ' NC', 3))
            .toBe('Leaving Kit FF Port on June 25th, 1177 NC.');
        expect(takeOffMessage('Earth', date, ' NC', 6))
            .toBe('Blasting off from Earth on June 25th, 1177 NC.');
    });
});
