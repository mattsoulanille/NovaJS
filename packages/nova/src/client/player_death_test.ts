import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { Stat } from '../nova_plugin/core/index.js';
import {
    NoRespawnComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    ArmorComponent, DeathEvent, ZeroArmorEvent,
} from '../nova_plugin/ship/index.js';
import {
    cancelPlayerKill, killedLine, PLAYER_KILLED_TITLE_DELAY_MS, playerKilled,
    playerKillPending, setDeathEpilogue, watchPlayerDeath,
} from './player_death.js';
import type { PlayerPersistence } from './player_save.js';

const ME = 'my ship';
const TIME = { time: 0, delta_ms: 0, delta_s: 0 } as never;

describe('player_death (Respawn after death off)', () => {
    let world: World;
    let ship: Entity;
    let ended: number;
    let killed: number;
    let saves: PlayerPersistence;
    let unwatch: () => void;
    let sub: { unsubscribe(): void };

    beforeEach(() => {
        jasmine.clock().install();
        world = new World();
        ship = new Entity('me');
        ship.components.set(PlayerShipSelector, undefined);
        ship.components.set(ArmorComponent,
            new Stat({ current: 0, recharge: 0, max: 100 }));
        world.entities.set(ME, ship);
        ended = 0;
        killed = 0;
        saves = { endGame: () => { ended++; } } as unknown as PlayerPersistence;
        unwatch = watchPlayerDeath(world, saves);
        sub = playerKilled.subscribe(() => { killed++; });
    });

    afterEach(() => {
        unwatch();
        sub.unsubscribe();
        cancelPlayerKill();
        jasmine.clock().uninstall();
    });

    it('stops the saves at the hit and goes to the title 5 s after the '
        + 'death', () => {
            ship.components.set(NoRespawnComponent, {});
            world.emit(ZeroArmorEvent, TIME, [ME]);
            expect(ended).toBe(1);
            expect(playerKillPending()).toBeFalse();

            world.emit(DeathEvent, TIME, [ME]);
            expect(playerKillPending()).toBeTrue();
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS - 1);
            expect(killed).toBe(0);
            jasmine.clock().tick(1);
            expect(killed).toBe(1);
            expect(playerKillPending()).toBeFalse();
        });

    it('does nothing for a ship that respawns (the default)', () => {
        world.emit(ZeroArmorEvent, TIME, [ME]);
        world.emit(DeathEvent, TIME, [ME]);
        jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS * 2);
        expect(ended).toBe(0);
        expect(killed).toBe(0);
    });

    it('ignores other ships\' deaths', () => {
        ship.components.set(NoRespawnComponent, {});
        const other = new Entity('other');
        other.components.set(NoRespawnComponent, {});
        world.entities.set('other', other);
        world.emit(ZeroArmorEvent, TIME, ['other']);
        world.emit(DeathEvent, TIME, ['other']);
        jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS * 2);
        expect(ended).toBe(0);
        expect(killed).toBe(0);
    });

    it('ignores a stale zero-armor event on a full-armor ship', () => {
        ship.components.set(NoRespawnComponent, {});
        ship.components.set(ArmorComponent,
            new Stat({ current: 100, recharge: 0, max: 100 }));
        world.emit(ZeroArmorEvent, TIME, [ME]);
        expect(ended).toBe(0);
    });

    it('goes to the title once however many deaths are heard', () => {
        ship.components.set(NoRespawnComponent, {});
        world.emit(DeathEvent, TIME, [ME]);
        world.emit(DeathEvent, TIME, [ME]);
        jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS * 2);
        expect(killed).toBe(1);
    });

    it('drops the hold when the session ends some other way', () => {
        ship.components.set(NoRespawnComponent, {});
        world.emit(DeathEvent, TIME, [ME]);
        cancelPlayerKill();
        jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS * 2);
        expect(killed).toBe(0);
    });

    /** An epilogue that stays up until `close`. */
    function text() {
        let shown = 0;
        let close = () => { };
        setDeathEpilogue(() => {
            shown++;
            return new Promise<void>(resolve => { close = resolve; });
        });
        return { shown: () => shown, close: () => close() };
    }
    const settle = async () => {
        for (let i = 0; i < 5; i++) {
            await Promise.resolve();
        }
    };

    it('shows what the death left to read at the end of the hold, and waits '
        + 'for it before the title (a bomb\'s dësc, wave 55)', async () => {
            ship.components.set(NoRespawnComponent, {});
            const epilogue = text();
            world.emit(DeathEvent, TIME, [ME]);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS - 1);
            expect(epilogue.shown()).toBe(0);
            jasmine.clock().tick(1);
            expect(epilogue.shown()).toBe(1);
            await settle();
            expect(killed).toBe(0);
            expect(playerKillPending()).toBeTrue();
            epilogue.close();
            await settle();
            expect(killed).toBe(1);
            expect(playerKillPending()).toBeFalse();
        });

    it('shows it as a ship that respawns does, once, and goes to no title',
        async () => {
            const epilogue = text();
            world.emit(DeathEvent, TIME, ['someone else']);
            expect(epilogue.shown()).toBe(0);
            world.emit(DeathEvent, TIME, [ME]);
            expect(epilogue.shown()).toBe(1);
            epilogue.close();
            await settle();
            world.emit(DeathEvent, TIME, [ME]);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS * 2);
            await settle();
            expect(epilogue.shown()).toBe(1);
            expect(killed).toBe(0);
        });

    it('a session ended with the text up goes to the title by itself, and a '
        + 'failed text never keeps it away', async () => {
            ship.components.set(NoRespawnComponent, {});
            const epilogue = text();
            world.emit(DeathEvent, TIME, [ME]);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            cancelPlayerKill();
            epilogue.close();
            await settle();
            expect(killed).toBe(0);

            spyOn(console, 'warn');
            setDeathEpilogue(() => Promise.reject(new Error('no text')));
            world.emit(DeathEvent, TIME, [ME]);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            await settle();
            expect(killed).toBe(1);
        });

    it('names the pilot on the title as the original does', () => {
        expect(killedLine('novaref-death'))
            .toBe('novaref-death has been killed');
    });
});
