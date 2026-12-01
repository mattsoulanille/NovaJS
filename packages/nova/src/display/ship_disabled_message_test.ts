import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { ShipDisabledEvent, ShipRepairedEvent } from '../nova_plugin/encounters/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { ArmorComponent, ZeroArmorEvent } from '../nova_plugin/ship/index.js';
import { Stat } from '../nova_plugin/core/index.js';
import {
    JUMP_COLLAPSED_MESSAGE, SHIP_DESTROYED_MESSAGE, SHIP_DISABLED_MESSAGE,
    SHIP_REPAIRED_MESSAGE,
} from './status_bar_content.js';
import {
    ShowShipDestroyedMessage, ShowShipDisabledMessage,
    ShowShipRepairedMessage, StatusLineResource,
} from './status_message_plugin.js';

/**
 * Reference "A disabled player (A10), wave 37", finding 3: the original
 * prints "Ship disabled." (stock STR# 2002 0-based 286) on the status line
 * at the moment the player's ship is disabled.
 */
describe('ShowShipDisabledMessage (A10, wave 37)', () => {
    const ME = 'my-ship';
    const OTHER = 'their-ship';

    function makeDisplayWorld() {
        const world = new World();
        const lines: string[] = [];
        world.resources.set(StatusLineResource, {
            setMessage: (message: string) => lines.push(message),
        } as never);
        world.resources.set(TimeResource,
            { time: 1_700_000_000_000, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.addSystem(ShowShipDisabledMessage);
        world.entities.set(ME, new Entity()
            .addComponent(PlayerShipSelector, undefined));
        world.entities.set(OTHER, new Entity());
        return { world, lines };
    }

    it('says "Ship disabled." when this player\'s ship is disabled', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ShipDisabledEvent, {}, [ME]);
        world.step();
        expect(lines).toEqual([SHIP_DISABLED_MESSAGE]);
        expect(SHIP_DISABLED_MESSAGE).toBe('Ship disabled.');
    });

    it('says "Ship disabled - hyperspace field collapsed." when the disable '
        + 'cut a jump short (U8, wave 38)', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ShipDisabledEvent, { jumpCollapsed: true }, [ME]);
        world.step();
        expect(lines).toEqual([JUMP_COLLAPSED_MESSAGE]);
        expect(JUMP_COLLAPSED_MESSAGE)
            .toBe('Ship disabled - hyperspace field collapsed.');
    });

    it('says nothing for another player\'s ship', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ShipDisabledEvent, {}, [OTHER]);
        world.step();
        expect(lines).toEqual([]);
    });
});

/**
 * Reference "Wave-37 leftovers, wave 38", A10: Repair Droids repair the
 * disabled player with "Propulsion systems repaired." (stock STR# 2002
 * 0-based 36) on the status line.
 */
describe('ShowShipRepairedMessage (A10, wave 38)', () => {
    const ME = 'my-ship';
    const OTHER = 'their-ship';

    function makeDisplayWorld() {
        const world = new World();
        const lines: string[] = [];
        world.resources.set(StatusLineResource, {
            setMessage: (message: string) => lines.push(message),
        } as never);
        world.resources.set(TimeResource,
            { time: 1_700_000_000_000, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.addSystem(ShowShipRepairedMessage);
        world.entities.set(ME, new Entity()
            .addComponent(PlayerShipSelector, undefined));
        world.entities.set(OTHER, new Entity());
        return { world, lines };
    }

    it('says "Propulsion systems repaired." when this player\'s ship repairs', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ShipRepairedEvent, {}, [ME]);
        world.step();
        expect(lines).toEqual([SHIP_REPAIRED_MESSAGE]);
        expect(SHIP_REPAIRED_MESSAGE).toBe('Propulsion systems repaired.');
    });

    it('says nothing for another player\'s ship', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ShipRepairedEvent, {}, [OTHER]);
        world.step();
        expect(lines).toEqual([]);
    });
});

/**
 * Reference "The player's death (death)": the original prints "Ship
 * destroyed." (stock STR# 2002 0-based 287) at the killing hit.
 */
describe('ShowShipDestroyedMessage (death)', () => {
    const ME = 'my-ship';
    const OTHER = 'their-ship';
    const TIME = { time: 0, delta_ms: 0, delta_s: 0 } as never;

    function makeDisplayWorld() {
        const world = new World();
        const lines: string[] = [];
        world.resources.set(StatusLineResource, {
            setMessage: (message: string) => lines.push(message),
        } as never);
        world.resources.set(TimeResource,
            { time: 1_700_000_000_000, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.addSystem(ShowShipDestroyedMessage);
        const me = new Entity().addComponent(PlayerShipSelector, undefined)
            .addComponent(ArmorComponent,
                new Stat({ current: 0, recharge: 0, max: 100 }));
        world.entities.set(ME, me);
        world.entities.set(OTHER, new Entity());
        return { world, lines, me };
    }

    it('says "Ship destroyed." when this player\'s ship is destroyed', () => {
        const { world, lines } = makeDisplayWorld();
        world.emit(ZeroArmorEvent, TIME, [ME]);
        world.step();
        expect(lines).toEqual([SHIP_DESTROYED_MESSAGE]);
        expect(SHIP_DESTROYED_MESSAGE).toBe('Ship destroyed.');
    });

    it('says nothing for another ship, or for a stale event on a ship '
        + 'already respawned', () => {
        const { world, lines, me } = makeDisplayWorld();
        world.emit(ZeroArmorEvent, TIME, [OTHER]);
        world.step();
        me.components.set(ArmorComponent,
            new Stat({ current: 100, recharge: 0, max: 100 }));
        world.emit(ZeroArmorEvent, TIME, [ME]);
        world.step();
        expect(lines).toEqual([]);
    });

    it('is not overwritten by "Ship disabled." for the wreck (the disable '
        + 'check still sees a hull under its threshold)', () => {
        const { world, lines } = makeDisplayWorld();
        world.addSystem(ShowShipDisabledMessage);
        world.emit(ZeroArmorEvent, TIME, [ME]);
        world.emit(ShipDisabledEvent, {}, [ME]);
        world.step();
        expect(lines).toEqual([SHIP_DESTROYED_MESSAGE]);
    });

    it('still says "Ship disabled." over the disable floor', () => {
        const { world, lines, me } = makeDisplayWorld();
        world.addSystem(ShowShipDisabledMessage);
        me.components.set(ArmorComponent,
            new Stat({ current: 1, recharge: 0, max: 100 }));
        world.emit(ShipDisabledEvent, {}, [ME]);
        world.step();
        expect(lines).toEqual([SHIP_DISABLED_MESSAGE]);
    });
});
