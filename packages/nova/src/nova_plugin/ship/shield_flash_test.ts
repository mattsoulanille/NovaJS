import 'jasmine';
import { EmitNow } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { restoreWorld, snapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { getDefaultAnimationImage } from 'novadatainterface/animation';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { Stat } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { completeEntity } from '../spawn/index.js';
import { DamagedEvent } from './death_plugin.js';
import { ShieldComponent } from './health_plugin.js';
import { makeShip } from './make_ship.js';
import {
    ShieldFlashComponent, shieldFlashLevel, shieldFlashOf,
} from './shield_flash.js';

// Reference "The shän ShieldImage (wave 55)".

const SHIP = 'ship under test';

/** `data` with a shield image on its shän. */
function withShieldImage(data: ShipData): ShipData {
    return {
        ...data,
        animation: {
            ...data.animation,
            images: {
                ...data.animation.images,
                shieldImage: { ...getDefaultAnimationImage(), id: 'bubble' },
            },
        },
    };
}

describe('the shield bubble\'s strength', () => {
    const ship = withShieldImage(getDefaultShipData());
    const at = (current: number, data: ShipData | null = ship) =>
        shieldFlashOf(data ?? undefined,
            new Stat({ current, max: 3000, min: -150, recharge: 0 }),
            { time: 5000, delta_ms: 0, delta_s: 0, frame: 0 })?.level;

    it('is the shield\'s remaining fraction in 32nds', () => {
        expect(at(3000)).toBe(32);
        expect(at(2370)).toBe(25); // 79%: the kit run's 88 of 111.
        expect(at(1500)).toBe(16);
    });

    it('is nothing with the shield down, or no shield image', () => {
        expect(at(0)).toBeUndefined();
        expect(at(-50)).toBeUndefined();
        expect(at(3000, getDefaultShipData())).toBeUndefined();
        expect(at(3000, null)).toBeUndefined();
    });

    it('loses one 32nd every 1/30 s, so a weak one ends sooner', () => {
        const full = { level: 32, since: 1000 };
        expect(shieldFlashLevel(full, 1000)).toBe(32);
        expect(shieldFlashLevel(full, 1033)).toBe(32);
        expect(shieldFlashLevel(full, 1034)).toBe(31);
        expect(shieldFlashLevel(full, 1500)).toBe(17);
        expect(shieldFlashLevel(full, 2066)).toBe(1);
        expect(shieldFlashLevel(full, 2067)).toBe(0);
        expect(shieldFlashLevel(full, 60_000)).toBe(0);
        expect(shieldFlashLevel({ level: 8, since: 1000 }, 1267)).toBe(0);
    });

    it('is nothing on a clock the hit is still ahead of', () => {
        expect(shieldFlashLevel({ level: 32, since: 1000 }, 999)).toBe(0);
    });
});

describe('a hit on a ship with a shield image', () => {
    async function shipWorld({ image = true } = {}) {
        // Its own game data, so the image is on the ship's shän itself.
        const gameData = makeSyntheticGameData();
        const shipData = await gameData.data.Ship.get(SYNTHETIC.ships.skiff);
        if (image) {
            shipData.animation = withShieldImage(shipData).animation;
        }
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        // Round numbers, and no recharge to blur them.
        shipData.physics = {
            ...shipData.physics, shield: 100, shieldRecharge: 0,
        };
        const ship = makeShip(shipData);
        await completeEntity(world, ship);
        world.entities.set(SHIP, ship);
        world.step();
        expect(ship.components.get(ShieldComponent)!.current).toBe(100);

        /** The hits the next step lands, as every damage source does it. */
        const hits: Record<string, unknown>[] = [];
        world.addSystem(new System({
            name: 'TestHits',
            args: [EmitNow, SingletonComponent] as const,
            step(emitNow) {
                for (const damage of hits) {
                    emitNow(DamagedEvent,
                        { damage: damage as never, damager: 'attacker' },
                        [SHIP]);
                }
            },
            after: [TimeSystem],
        }));
        const step = (...damages: Record<string, unknown>[]) => {
            hits.splice(0, hits.length, ...damages.map(damage => ({
                shield: 0, armor: 0, ionization: 0, ionizationColor: 0,
                knockback: 0, passThroughShield: false, ...damage,
            })));
            world.step();
        };
        const live = (): Entity => world.entities.get(SHIP)!;
        const now = () => world.resources.get(TimeResource)!.time;
        const level = () => {
            const flash = live().components.get(ShieldFlashComponent);
            return flash ? shieldFlashLevel(flash, now()) : 0;
        };
        return { world, live, step, level, now };
    }

    it('lights it, whatever the damage', async () => {
        for (const damage of [
            { shield: 1 }, { shield: 0, armor: 50 }, { shield: 0, armor: 0 },
            { ionization: 10 },
        ]) {
            const { step, level } = await shipWorld();
            step(damage);
            expect(level()).withContext(JSON.stringify(damage)).toBe(32);
        }
    });

    it('reads the shield after the hit', async () => {
        const { step, level } = await shipWorld();
        step({ shield: 50 });
        expect(level()).toBe(16);
    });

    it('lights nothing for a shot that passes through shields', async () => {
        const { step, live } = await shipWorld();
        step({ armor: 1, passThroughShield: true });
        expect(live().components.has(ShieldFlashComponent)).toBeFalse();
    });

    it('lights nothing when it takes the shield down or finds it down',
        async () => {
            const { step, live } = await shipWorld();
            step({ shield: 100 });
            expect(live().components.has(ShieldFlashComponent)).toBeFalse();
            step({ shield: 1 });
            expect(live().components.has(ShieldFlashComponent)).toBeFalse();
        });

    it('starts again at a new hit, and is held by one every tick',
        async () => {
            const { step, level } = await shipWorld();
            step({});
            for (let i = 0; i < 30; i++) {
                step();
            }
            expect(level()).toBe(17);
            for (let i = 0; i < 30; i++) {
                step({});
                expect(level()).withContext(`tick ${i}`).toBe(32);
            }
        });

    it('is taken off the ship when it is over', async () => {
        const { step, live } = await shipWorld();
        step({ shield: 75 });
        const lit = () => live().components.has(ShieldFlashComponent);
        let ticks = 0;
        while (lit() && ticks < 100) {
            step();
            ticks++;
        }
        // Level 8: 8/30 s, 16 ticks.
        expect(ticks).toBe(16);
    });

    it('is never put on a ship without one', async () => {
        const { step, live } = await shipWorld({ image: false });
        step({ shield: 1 });
        expect(live().components.has(ShieldFlashComponent)).toBeFalse();
    });

    // Why it is state: a rollback that re-runs the hit's tick neither
    // loses the bubble, nor keeps one whose hit never happened.
    it('follows a rollback over the hit', async () => {
        const { world, step, level, live } = await shipWorld();
        step();
        const before = snapshotWorld(world);

        // Mispredicted: no hit. Corrected: a hit two ticks in.
        for (let i = 0; i < 10; i++) {
            step();
        }
        expect(level()).toBe(0);
        restoreWorld(world, before);
        step();
        step({ shield: 25 });
        for (let i = 0; i < 8; i++) {
            step();
        }
        expect(level()).toBe(20);
        const withHit = hashWorld(world).hash;

        // The same again gives the same world.
        restoreWorld(world, before);
        step();
        step({ shield: 25 });
        for (let i = 0; i < 8; i++) {
            step();
        }
        expect(hashWorld(world).hash).toBe(withHit);

        // And the hit corrected away takes the bubble with it.
        restoreWorld(world, before);
        for (let i = 0; i < 10; i++) {
            step();
        }
        expect(live().components.has(ShieldFlashComponent)).toBeFalse();
    });
});
