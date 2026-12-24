import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { ChangeSecondaryEvent } from '../nova_plugin/combat/index.js';
import { makeNpc } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, ShipControlEvent, ShipControlStateComponent,
} from '../nova_plugin/player/index.js';
import {
    DamagedEvent, DeathEvent, ExplodingComponent, makeShip, ShipDataComponent,
    ZeroArmorEvent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import {
    getSyntheticGameData, makeSimulationBridgeHarness,
} from './simulation_test_fixture.js';

const LETHAL_DAMAGE = {
    shield: 1e9, armor: 1e9, ionization: 0, ionizationColor: 0,
    knockback: 0, passThroughShield: true, recoil: 0,
} as never;
/** Ticks per presented frame, as when the page catches up. */
const TICKS = 6;

/**
 * #483: a frame's events are sent when the frame's last tick is done, so an
 * event that carried a live object arrived with that tick's contents.
 */
describe('bridge events of a frame of several ticks', () => {
    async function harness(ship: Entity) {
        const made = await makeSimulationBridgeHarness(getSyntheticGameData());
        await completeEntity(made.world, ship);
        made.world.entities.set('subject', ship);
        // Its armor and weapons derive.
        made.client.stepAndSnapshot(2);
        return made;
    }
    const clock = (world: World) => world.resources.get(TimeResource)!.time;

    it('carry the time of the tick that emitted them', async () => {
        const gameData = await getSyntheticGameData();
        const { world, client } = await harness(makeNpc(
            await gameData.data.Ship.get(SYNTHETIC.ships.skiff)));
        // What the simulation's own handlers read, on the event's tick.
        const handled: [string, number][] = [];
        for (const event of [ZeroArmorEvent, DeathEvent]) {
            world.addSystem(new System({
                name: `Record${event.name}`,
                events: [event],
                args: [event] as const,
                step: ({ time }) => { handled.push([event.name!, time]); },
            }));
        }
        world.emit(DamagedEvent,
            { damage: LETHAL_DAMAGE, damager: 'test' }, ['subject']);
        const sent: [string, number][] = [];
        let early = 0;
        for (let i = 0; i < 100 && world.entities.has('subject'); i++) {
            const { events } = client.stepAndSnapshot(TICKS).frame;
            for (const { name, data } of events) {
                if (name === ZeroArmorEvent.name || name === DeathEvent.name) {
                    const { time } = data as { time: number };
                    sent.push([name, time]);
                    early += time < clock(world) ? 1 : 0;
                }
            }
        }
        expect(sent.map(([name]) => name))
            .toEqual([ZeroArmorEvent.name!, DeathEvent.name!]);
        expect(sent).toEqual(handled);
        // Not vacuous: some event came before its frame's last tick.
        expect(early).toBeGreaterThan(0);
    });

    it('date a self-destruct as the simulation does', async () => {
        // Its event is emitted by the control input, before the tick's
        // clock advances, and handled after.
        const gameData = await getSyntheticGameData();
        const ship = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
        ship.components.set(ControlledByComponent, { peerId: 'server' });
        const { world, client } = await harness(ship);
        client.controlEvents([{ action: 'selfDestruct', state: 'start' }]);
        const { events } = client.stepAndSnapshot(TICKS).frame;
        const [zeroArmor] = events.filter(
            ({ name }) => name === ZeroArmorEvent.name);
        const { components } = world.entities.get('subject')!;
        const { time } = zeroArmor.data as { time: number };
        expect(time).toBeLessThan(clock(world));
        expect(time + components.get(ShipDataComponent)!.deathDelay * 1000)
            .toBe(components.get(ExplodingComponent)!);
    });

    it('carry the secondary that was selected then', async () => {
        const gameData = await getSyntheticGameData();
        const ship = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.corsair));
        ship.components.set(ControlledByComponent, { peerId: 'server' });
        const { world, client } = await harness(ship);
        const press = () => {
            world.entities.get('subject')!.components.set(
                ShipControlStateComponent,
                new Map([['nextSecondary', 'start' as const]]));
            world.emit(ShipControlEvent, undefined, ['subject']);
        };
        // On to the missile, then (still in this frame) off to none.
        press();
        press();
        const { events } = client.stepAndSnapshot(TICKS).frame;
        expect(events.filter(({ name }) => name === ChangeSecondaryEvent.name)
            .map(({ data }) => data)).toEqual([
            { secondary: SYNTHETIC.weapons.missile }, { secondary: null }]);
    });
});
