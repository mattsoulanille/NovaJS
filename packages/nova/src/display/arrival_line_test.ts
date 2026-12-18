import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SimulationGameDataResource, SystemIdResource } from '../nova_plugin/core/index.js';
import { GameDateComponent, PlayerShipSelector } from '../nova_plugin/player/index.js';
import { ArrivalRoute } from './status_bar_content.js';
import {
    ArrivalShownResource, DateSuffixResource, DrawStatusMessage,
    BUOY_LINE_HOLD_MS, setArrivalAbandoned, setArrivalJumped,
    setArrivalRoute, StatusLineResource,
} from './status_message_plugin.js';

/**
 * The arrival line names how the player came in: "Jumping into the ..."
 * after a jump, "Exiting hypergate in the ..." after a hypergate (measured:
 * reference "Gate map, wave 27"), "Passing through a wormhole into the ..."
 * after a wormhole (stock STR# 2002's own form). The client's system entry
 * tells the fresh display world the route (setArrivalRoute) before its first
 * step composes the line.
 */
describe('the arrival status line', () => {
    function makeWorld(messageBuoy: string | null = null) {
        const world = new World();
        const lines: string[] = [];
        const holds: (number | undefined)[] = [];
        world.resources.set(StatusLineResource, {
            setMessage: (message: string, _time: number, hold?: number) => {
                lines.push(message);
                holds.push(hold);
            },
            update: () => { },
        } as never);
        world.resources.set(TimeResource,
            { time: 1000, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.resources.set(SimulationGameDataResource, {
            data: {
                System: {
                    getCached: (id: string) => id === 'nova:1206'
                        ? { name: 'Kit Gate N3', messageBuoy } : undefined,
                },
            },
        } as never);
        world.resources.set(SystemIdResource, 'nova:1206');
        world.resources.set(DateSuffixResource, { prefix: '', suffix: ' NC' });
        world.resources.set(ArrivalShownResource,
            { shown: false, route: 'hyperspace' });
        world.addSystem(DrawStatusMessage);
        world.entities.set('me', new Entity()
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(GameDateComponent, { day: 23, month: 6, year: 1177 }));
        return { world, lines, holds };
    }

    const HYPERSPACE_LINE =
        /^(Jumping into|Arriving in|Entering) the Kit Gate N3 system on June 23rd, 1177 NC\.$/;

    it('picks one of the three hyperspace leads when no route is set', () => {
        const { world, lines } = makeWorld();
        world.step();
        world.step();
        expect(lines.length).toBe(1);
        expect(lines[0]).toMatch(HYPERSPACE_LINE);
    });

    const fixedCases: [ArrivalRoute, string][] = [
        ['hypergate',
            'Exiting hypergate in the Kit Gate N3 system on June 23rd, 1177 NC.'],
        ['wormhole', 'Passing through a wormhole into the Kit Gate N3 system '
            + 'on June 23rd, 1177 NC.'],
    ];
    for (const [route, line] of fixedCases) {
        it(`says "${line.split(' Kit')[0]} ..." after a ${route} entry`, () => {
            const { world, lines } = makeWorld();
            setArrivalRoute(world, route);
            world.step();
            expect(lines).toEqual([line]);
        });
    }

    it('uses one of the three STR# 2002 42-44 leads after a hyperspace entry',
        () => {
            const seen = new Set<string>();
            for (let i = 0; i < 60; i++) {
                const { world, lines } = makeWorld();
                setArrivalRoute(world, 'hyperspace');
                world.step();
                expect(lines.length).toBe(1);
                expect(lines[0]).toMatch(HYPERSPACE_LINE);
                seen.add(lines[0].split(' Kit')[0]);
            }
            expect(seen).toEqual(new Set([
                'Jumping into the', 'Arriving in the', 'Entering the',
            ]));
        });

    it('ignores a route set after the line is up, and a world without the '
        + 'plugin', () => {
        const { world, lines } = makeWorld();
        world.step();
        setArrivalRoute(world, 'hypergate');
        expect(world.resources.get(ArrivalShownResource)?.route)
            .toBe('hyperspace');
        expect(lines.length).toBe(1);
        expect(() => setArrivalRoute(new World(), 'wormhole')).not.toThrow();
    });

    // Reference "Message buoys, animated stellars and looped landing
    // sounds" (#307, wave 55).
    it('gives the message buoy\'s line in the arrival line\'s place after a '
        + 'jump, once, for 8.6 s', () => {
            const BUOY = 'Message Buoy: Welcome to Porto Rillia.';
            const { world, lines, holds } = makeWorld(BUOY);
            setArrivalJumped(world);
            world.step();
            world.step();
            expect(lines).toEqual([BUOY]);
            expect(holds).toEqual([BUOY_LINE_HOLD_MS]);
        });

    it('keeps the buoy quiet at any other entry, and the arrival line where '
        + 'there is no buoy', () => {
            const entered = makeWorld('Message Buoy: Hello.');
            entered.world.step();
            expect(entered.lines[0]).toMatch(HYPERSPACE_LINE);
            const gate = makeWorld('Message Buoy: Hello.');
            setArrivalRoute(gate.world, 'hypergate');
            gate.world.step();
            expect(gate.lines[0]).toMatch(/^Exiting hypergate/);
            const quiet = makeWorld();
            setArrivalJumped(quiet.world);
            quiet.world.step();
            expect(quiet.lines[0]).toMatch(HYPERSPACE_LINE);
            expect(() => setArrivalJumped(new World())).not.toThrow();
        });

    // Reference "Fighters across a jump (fighterjump)": "Arriving in the XJ
    // Jump B system on June 24th, 1177 NC.  (Two fighters abandoned)".
    it('ends "(Two fighters abandoned)" after a jump that abandoned two',
        () => {
            const { world, lines } = makeWorld();
            setArrivalAbandoned(world, 2);
            world.step();
            expect(lines.length).toBe(1);
            expect(lines[0]).toMatch(
                /^(Jumping into|Arriving in|Entering) the Kit Gate N3 system on June 23rd, 1177 NC\.  \(Two fighters abandoned\)$/);
        });

    it('adds nothing for none, and "(One fighter abandoned)" for one', () => {
        const none = makeWorld();
        setArrivalAbandoned(none.world, 0);
        none.world.step();
        expect(none.lines.length).toBe(1);
        expect(none.lines[0]).toMatch(HYPERSPACE_LINE);
        const one = makeWorld();
        setArrivalAbandoned(one.world, 1);
        one.world.step();
        expect(one.lines[0]).toMatch(/NC\.  \(One fighter abandoned\)$/);
        expect(() => setArrivalAbandoned(new World(), 3)).not.toThrow();
    });
});
