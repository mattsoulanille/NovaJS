import 'jasmine';
import { getDefaultBeamWeaponData, getDefaultProjectileWeaponData,
    ProjectileWeaponData } from 'novadatainterface/weapon_data';
import { Component } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { BOUNDARY, Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { makeSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { AsteroidComponent, CollisionEvent, CollisionHitterComponent,
    CollisionVulnerabilityComponent, CreateTime, EarlyRefusalsResource,
    GovtComponent, ProjectileComponent, ProjectileDataComponent,
    spatialBroadphase } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { makeNpc } from '../npc/index.js';
import { ArmorComponent, DisabledComponent, disabledCancelsImmunity,
    FiringGroupComponent, firingImmune, OwnerComponent, ShieldComponent,
    SourceComponent, TargetComponent, victimFiringGroup } from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import { BeamDataComponent } from './beam_plugin.js';
import { makeEarlyRefusals } from './early_refusal.js';
import { WeaponEntries } from './fire_weapon_plugin.js';
import { projectileMayStrike } from './projectile_plugin.js';

/** A fixed LCG, so every run sees the same scenes. */
function lcg(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

const NOW = 5000;

/** Components are set whatever the scene: a marker's value is undefined. */
function mark(entity: Entity, component: Component<any>) {
    entity.components.set(component, undefined);
}

describe('the hit rules CollisionSystem applies early', () => {
    it('refuse no pair the hit handlers would act on', () => {
        const random = lcg(2718);
        const pick = <T>(...list: T[]) => list[Math.floor(random() * list.length)];
        const world = new World();
        const { entities } = world;
        const names = Array.from({ length: 12 }, (_, i) => `e${i}`);
        let refusedCount = 0;
        let allowed = 0;
        for (let n = 0; n < 6000; n++) {
            entities.clear();
            for (const name of names.slice(0, 8)) {
                const entity = new Entity(name);
                if (random() < 0.6) {
                    entity.components.set(FiringGroupComponent,
                        { group: pick('e0', 'e1', name) });
                }
                if (random() < 0.2) {
                    entity.components.set(OwnerComponent,
                        { owner: pick('e0', 'e1') });
                }
                if (random() < 0.6) {
                    entity.components.set(GovtComponent,
                        { id: pick('g0', 'g1') });
                }
                if (random() < 0.3) mark(entity, DisabledComponent);
                if (random() < 0.2) mark(entity, AsteroidComponent);
                if (random() < 0.1) {
                    entity.components.set(ProjectileComponent,
                        { id: 'x' } as any);
                }
                if (random() < 0.2) {
                    entity.components.set(CollisionHitterComponent,
                        { hitTypes: new Set([pick('normal', 'pointDefense')]) });
                }
                entities.set(name, entity);
            }
            const data: ProjectileWeaponData = {
                ...getDefaultProjectileWeaponData(),
                proxHitAll: random() < 0.6,
                proxSafety: random() < 0.2 ? 2 : 0,
                guidance: pick('unguided', 'guided', 'turret') as any,
            };
            data.seeker = { ...data.seeker, passOverAsteroids: random() < 0.5 };
            const isBeam = random() < 0.3;
            const shot = new Entity('shot');
            if (isBeam) {
                shot.components.set(BeamDataComponent, getDefaultBeamWeaponData());
            } else {
                shot.components.set(ProjectileDataComponent, data);
                shot.components.set(CreateTime, pick(1000, 2999, 3000, 4500));
            }
            if (random() < 0.8) {
                shot.components.set(OwnerComponent, { owner: pick('e0', 'e1') });
            }
            if (random() < 0.7) {
                shot.components.set(FiringGroupComponent,
                    { group: pick('e0', 'e1'), govt: pick(undefined, 'g0', 'g1') });
            }
            if (random() < 0.8) {
                shot.components.set(SourceComponent, pick('e0', 'e1', 'e2'));
            }
            if (random() < 0.8) {
                shot.components.set(TargetComponent,
                    { target: pick(undefined, ...names) });
            }
            if (random() < 0.3) {
                shot.components.set(CollisionVulnerabilityComponent,
                    { vulnerableTo: new Set(['pointDefense']) });
            }
            entities.set('shot', shot);

            const refusals = makeEarlyRefusals(entities);
            const early = refusals.shot('shot', NOW)!;
            expect(early).toBeDefined();
            const owner = shot.components.get(OwnerComponent);
            const firingGroup = shot.components.get(FiringGroupComponent);
            const source = shot.components.get(SourceComponent);
            for (const name of names) {
                const other = entities.get(name);
                const victim = refusals.victim(name);
                if (!other || other.components.has(ProjectileComponent)) {
                    // Gone, or a shot itself: the handlers' to judge.
                    expect(victim).toBeUndefined();
                    continue;
                }
                const strikes = isBeam
                    ? !firingImmune(firingGroup?.group ?? owner?.owner,
                        victimFiringGroup(
                            other.components.get(FiringGroupComponent),
                            other.components.get(OwnerComponent)?.owner, name),
                        firingGroup?.govt,
                        other.components.get(GovtComponent)?.id,
                        disabledCancelsImmunity(name,
                            other.components.has(DisabledComponent), source),
                        'beam')
                    : projectileMayStrike({
                        uuid: 'shot', projectileData: data, owner, firingGroup,
                        target: shot.components.get(TargetComponent), source,
                        createTime: shot.components.get(CreateTime)!,
                        time: { time: NOW }, entities, world,
                    }, name, other);
                const mutual = shot.components.has(CollisionVulnerabilityComponent)
                    && !!other.components.get(CollisionHitterComponent)
                        ?.hitTypes.has('pointDefense');
                // No game data here, so nothing but these rules decides.
                expect(refusals.refuses(early, victim!))
                    .withContext(`scene ${n}, ${name}`)
                    .toBe(!strikes && !mutual);
                strikes ? allowed++ : refusedCount++;
            }
        }
        expect(refusedCount).toBeGreaterThan(5000);
        expect(allowed).toBeGreaterThan(5000);
    });

    it('ask nothing of an entity that is no weapon', () => {
        const { entities } = new World();
        entities.set('rock', new Entity('rock'));
        const refusals = makeEarlyRefusals(entities);
        expect(refusals.shot('rock', NOW)).toBeUndefined();
        expect(refusals.shot('gone', NOW)).toBeUndefined();
    });
});

/** What the two factions fire, and how often (one ship in `every` a tick). */
const ARSENAL: readonly (readonly [string, number])[] = [
    ['nova:128', 9], // bolts, with a wëap ProxSafety here
    ['nova:129', 40], // guided, target-only fuse, blast
    ['nova:130', 12], // beam
    ['nova:132', 7], // point defense
    ['nova:134', 14], // turreted beam
    ['nova:142', 25], // unguided rocket with a fuse here, blast
    ['nova:143', 90], // a wide blast
];

/**
 * Two factions in Ossory Shoal's asteroid field with one of everything
 * (ARSENAL), all around `center`.
 */
async function makeBrawl(gameData: ReturnType<typeof makeSyntheticGameData>,
    center: readonly [number, number]) {
    const world = await makeSystem('nova:130', gameData, 'worker');
    const ships: string[] = [];
    for (let i = 0; i < 16; i++) {
        const npc = makeNpc(await gameData.data.Ship.get(
            ['nova:129', 'nova:130'][Math.floor(i / 2) % 2]));
        npc.components.set(MultiplayerData, { owner: 'server' });
        npc.components.set(GovtComponent, { id: ['nova:128', 'nova:129'][i % 2] });
        await completeEntity(world, npc);
        npc.components.set(MovementStateComponent, {
            position: new Position(center[0] + 95 * (i % 4 - 1.5),
                center[1] + 95 * (Math.floor(i / 4) - 1.5)),
            velocity: new Vector(0, 0),
            rotation: new Angle(i),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        world.entities.set(`brawler-${i}`, npc);
        ships.push(`brawler-${i}`);
    }
    const weapons = world.resources.get(WeaponEntries)!;
    await loadWeaponsGameData(world, ARSENAL.map(([id]) => id));
    await Promise.all(ARSENAL.map(([id]) => weapons.get(id)));
    return { world, ships, weapons };
}

describe('a brawl with every kind of shot', () => {
    afterEach(() => {
        spatialBroadphase.enabled = true;
    });

    const cases: [number, string, readonly [number, number]][] = [
        [5, 'mid-system', [0, 0]],
        [23, 'across the system\'s corner', [BOUNDARY, -BOUNDARY]],
    ];
    for (const [seed, where, center] of cases) {
        it(`goes as when every overlap was left to the handlers (${where})`, async () => {
            const gameData = makeSyntheticGameData();
            const bolt = await gameData.data.Weapon.get('nova:128') as ProjectileWeaponData;
            bolt.proxSafety = 0.15;
            const rocket = await gameData.data.Weapon.get('nova:142') as ProjectileWeaponData;
            rocket.proxRadius = 25;
            // [the old way, the new way]
            const brawls = [await makeBrawl(gameData, center),
                await makeBrawl(gameData, center)];
            brawls[0].world.resources.delete(EarlyRefusalsResource);
            expect(brawls[1].world.resources.has(EarlyRefusalsResource)).toBeTrue();
            const events = [0, 0];
            brawls.forEach(({ world }, i) => world.events.get(CollisionEvent)
                .subscribe(() => { events[i]++; }));
            const randoms = [lcg(seed), lcg(seed)];
            const fired = new Set<string>();
            let struck = false;
            for (let tick = 0; tick < 160; tick++) {
                const hashes = brawls.map(({ world, ships, weapons }, b) => {
                    spatialBroadphase.enabled = b === 1;
                    const random = randoms[b];
                    ships.forEach((ship, i) => {
                        for (const [id, every] of ARSENAL) {
                            const fires = random() * every < 1;
                            const foe = ships[(i + 1
                                + 2 * Math.floor(random() * 8)) % 16];
                            if (fires && world.entities.has(ship)
                                && weapons.getCached(id)!.fireFromEntity(ship,
                                    true, world.entities.has(foe) ? foe : undefined)) {
                                fired.add(id);
                            }
                        }
                    });
                    world.step();
                    struck ||= ships.some(s => {
                        const components = world.entities.get(s)?.components;
                        const shield = components?.get(ShieldComponent);
                        const armor = components?.get(ArmorComponent);
                        return (shield && shield.current < shield.max)
                            || (armor && armor.current < armor.max);
                    });
                    return tick % 8 === 7 ? hashWorld(world).hash : undefined;
                });
                expect(hashes[1]).withContext(`tick ${tick}`).toBe(hashes[0]);
                if (hashes[1] !== hashes[0]) {
                    return;
                }
            }
            expect([...fired].sort()).toEqual(ARSENAL.map(([id]) => id).sort());
            expect(struck).toBeTrue();
            // The early rules did take pairs away from the handlers.
            expect(events[1]).toBeGreaterThan(0);
            expect(events[1]).toBeLessThan(events[0]);
        }, 120000);
    }
});
