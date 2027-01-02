import 'jasmine';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { SimulationTimeResource } from '../display/simulation_time.js';
import { Stat } from '../nova_plugin/core/index.js';
import { SAVE_KEY, setActiveSaveKey } from '../nova_plugin/pilot/index.js';
import {
    NoRespawnComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    ArmorComponent, DeathEvent, ShipComponent, ShipDataComponent,
    ZeroArmorEvent,
} from '../nova_plugin/ship/index.js';
import { ClientStateSlot, LiveSystem } from './client_state.js';
import { FleetLedger } from './fleet_ledger.js';
import type { SimulationGameData } from './gamedata/simulation_game_data.js';
import {
    cancelPlayerKill, killedLine, PLAYER_KILLED_TITLE_DELAY_MS, playerKilled,
    playerKillPending, seenDestroyed, setDeathEpilogue, watchPlayerDeath,
} from './player_death.js';
import { PlayerPersistence } from './player_save.js';

const ME = 'my ship';
const TIME = { time: 0, delta_ms: 0, delta_s: 0 } as never;

describe('player_death (Respawn after death off)', () => {
    let world: World;
    let ship: Entity;
    let ended: number;
    let held: number;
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
        held = 0;
        saves = {
            endGame: () => { ended++; },
            holdSavesForDeath: () => { held++; },
        } as unknown as PlayerPersistence;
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
            expect(held).toBe(1);
            expect(ended).toBe(0);
            expect(playerKillPending()).toBeFalse();

            world.emit(DeathEvent, TIME, [ME]);
            // The death's removal (PlayerDeathSystem, NoRespawn).
            world.entities.delete(ME);
            expect(playerKillPending()).toBeTrue();
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS - 1);
            expect(killed).toBe(0);
            expect(ended).toBe(0);
            jasmine.clock().tick(1);
            expect(ended).toBe(1);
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

    it('a ship is seen destroyed from its last hit to the end of its '
        + 'explosion, unless it got its armor back', () => {
            const seen = (at: number, uuid = ME) =>
                seenDestroyed(world, uuid, ship, at);
            ship.components.set(NoRespawnComponent, {});
            ship.components.set(ShipDataComponent,
                { ...getDefaultShipData(), deathDelay: 2 });
            expect(seen(0)).toBeFalse();
            world.emit(ZeroArmorEvent, TIME, [ME]);
            expect(seen(0)).toBeTrue();
            expect(seen(2000)).toBeTrue();
            expect(seen(0, 'other')).toBeFalse();
            // Still flying long after: the hit was taken back.
            expect(seen(4000)).toBeFalse();
            ship.components.set(ArmorComponent,
                new Stat({ current: 40, recharge: 0, max: 100 }));
            expect(seen(0)).toBeFalse();
            ship.components.delete(ArmorComponent);
            expect(seen(0)).toBeTrue();
            // What respawns now was not destroyed for good.
            ship.components.delete(NoRespawnComponent);
            expect(seen(0)).toBeFalse();
        });

    it('a ship whose armor is full is not seen destroyed, even if the hit was '
        + 'told before the armor it took', () => {
            ship.components.set(NoRespawnComponent, {});
            ship.components.set(ArmorComponent,
                new Stat({ current: 100, recharge: 0, max: 100 }));
            world.emit(ZeroArmorEvent, TIME, [ME]);
            expect(seenDestroyed(world, ME, ship, 0)).toBeFalse();
        });

    it('a ship that respawns is never seen destroyed for good', () => {
        world.emit(ZeroArmorEvent, TIME, [ME]);
        expect(seenDestroyed(world, ME, ship, 0)).toBeFalse();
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
        expect(held).toBe(0);
    });

    it('goes to the title once however many deaths are heard', () => {
        ship.components.set(NoRespawnComponent, {});
        world.emit(DeathEvent, TIME, [ME]);
        world.emit(DeathEvent, TIME, [ME]);
        world.entities.delete(ME);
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
            world.entities.delete(ME);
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
            const removed = world.entities.get(ME)!;
            world.entities.delete(ME);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            cancelPlayerKill();
            world.entities.set(ME, removed);
            epilogue.close();
            await settle();
            expect(killed).toBe(0);

            spyOn(console, 'warn');
            setDeathEpilogue(() => Promise.reject(new Error('no text')));
            world.emit(DeathEvent, TIME, [ME]);
            world.entities.delete(ME);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            await settle();
            expect(killed).toBe(1);
        });

    it('names the pilot on the title as the original does', () => {
        expect(killedLine('novaref-death'))
            .toBe('novaref-death has been killed');
    });
});

/**
 * Issue #428: with "Respawn after death" off, a predicted fatal hit that a
 * rollback takes back must not stop the saves for the rest of the session.
 * The display hears the predicted ZeroArmorEvent (and maybe the DeathEvent)
 * and never a retraction; only the corrected STATE shows the ship alive.
 * A real death still writes nothing from the hit on.
 */
describe('player_death: a fatal hit a rollback takes back (#428)', () => {
    /** localStorage, in memory. */
    class MemoryStorage {
        private readonly items = new Map<string, string>();
        get length() { return this.items.size; }
        key(i: number) { return [...this.items.keys()][i] ?? null; }
        getItem(k: string) { return this.items.get(k) ?? null; }
        setItem(k: string, v: string) { this.items.set(k, String(v)); }
        removeItem(k: string) { this.items.delete(k); }
        clear() { this.items.clear(); }
    }
    const DEATH_DELAY_S = 1;
    const at = (time: number) => ({ time, delta_ms: 0, delta_s: 0 }) as never;
    let original: PropertyDescriptor | undefined;
    let store: MemoryStorage;
    let world: World;
    let ship: Entity;
    let saves: PlayerPersistence;
    let unwatch: () => void;
    let killed: number;
    let sub: { unsubscribe(): void };

    const armor = (current: number) => ship.components.set(ArmorComponent,
        new Stat({ current, recharge: 0, max: 100 }));
    const simTime = (time: number) => world.resources.set(
        SimulationTimeResource, { time, delta_ms: 0, delta_s: 0, frame: 0 });
    const savedShip = () => {
        const raw = store.getItem(SAVE_KEY);
        return raw === null ? undefined
            : (JSON.parse(raw) as { data: { ship: string } }).data.ship;
    };

    beforeEach(() => {
        jasmine.clock().install();
        store = new MemoryStorage();
        original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            value: store, configurable: true, writable: true,
        });
        setActiveSaveKey(SAVE_KEY);
        world = new World('display');
        simTime(10_000);
        ship = new Entity('me')
            .addComponent(ShipComponent, { id: 'nova:128' })
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(NoRespawnComponent, {})
            .addComponent(ShipDataComponent, {
                ...getDefaultShipData(), id: 'nova:128',
                deathDelay: DEATH_DELAY_S,
            });
        armor(40);
        world.entities.set(ME, ship);
        const live = { systemId: 'A', world } as unknown as LiveSystem;
        saves = new PlayerPersistence(
            new ClientStateSlot({ kind: 'inSpace', system: live }),
            new FleetLedger(), {} as SimulationGameData);
        unwatch = watchPlayerDeath(world, saves);
        killed = 0;
        sub = playerKilled.subscribe(() => { killed++; });
    });

    afterEach(() => {
        unwatch();
        sub.unsubscribe();
        cancelPlayerKill();
        jasmine.clock().uninstall();
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    /**
     * The hit: armor to 0 and its event. As the display's state shows it,
     * a hull with armor recharge sits a tick of recharge above zero by
     * then, and stays there (armorFullyRestored, death_plugin.ts).
     */
    const predictedHit = (hulk = 0) => {
        armor(hulk);
        world.emit(ZeroArmorEvent, at(10_000), [ME]);
    };

    it('saves again once the corrected state shows the ship\'s armor back',
        () => {
            expect(saves.saveNow()).toBeTrue();
            predictedHit();
            expect(saves.saveNow()).toBeFalse();
            // The rollback's correction: the hit never happened.
            armor(40);
            ship.components.set(ShipComponent, { id: 'nova:129' });
            expect(saves.saveNow()).toBeTrue();
            expect(savedShip()).toBe('nova:129');
        });

    it('saves again once the death sequence is long over and the ship is '
        + 'still flying, whatever its armor', () => {
            predictedHit();
            // Corrected to a ship at (almost) the same armor.
            simTime(10_000 + DEATH_DELAY_S * 1000);
            expect(saves.saveNow()).toBeFalse();
            simTime(10_000 + DEATH_DELAY_S * 1000 + 5_000);
            expect(saves.saveNow()).toBeTrue();
        });

    it('does not send a pilot whose death was taken back to the title, and '
        + 'saves it again', () => {
            predictedHit();
            world.emit(DeathEvent, at(11_000), [ME]);
            // The predicted removal, then the correction putting it back.
            world.entities.delete(ME);
            expect(saves.saveNow()).toBeFalse();
            world.entities.set(ME, ship);
            armor(40);
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            expect(killed).toBe(0);
            expect(playerKillPending()).toBeFalse();
            expect(saves.saveNow()).toBeTrue();
        });

    it('a real death writes nothing from the hit on, and goes to the title',
        () => {
            expect(saves.saveNow()).toBeTrue();
            const before = store.getItem(SAVE_KEY);
            predictedHit(0.01);
            // The hulk keeps taking hits during its death sequence, and
            // nothing is saved.
            armor(0);
            ship.components.set(ShipComponent, { id: 'nova:129' });
            simTime(10_500);
            expect(saves.saveNow()).toBeFalse();
            simTime(11_000);
            world.emit(DeathEvent, at(11_000), [ME]);
            world.entities.delete(ME);
            simTime(20_000);
            expect(saves.saveNow()).toBeFalse();
            jasmine.clock().tick(PLAYER_KILLED_TITLE_DELAY_MS);
            expect(killed).toBe(1);
            expect(saves.saveNow()).toBeFalse();
            expect(saves.gameEnded).toBeTrue();
            expect(store.getItem(SAVE_KEY)).toBe(before);
        });

    it('a real death with Escape during its hold writes nothing either', () => {
        predictedHit();
        world.emit(DeathEvent, at(11_000), [ME]);
        world.entities.delete(ME);
        cancelPlayerKill();
        simTime(20_000);
        expect(saves.saveNow()).toBeFalse();
    });
});
