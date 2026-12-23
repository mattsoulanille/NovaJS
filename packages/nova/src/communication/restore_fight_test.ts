import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { Random } from 'nova_ecs/plugins/random_plugin';
import { RollbackSimulation } from 'nova_ecs/plugins/rollback_plugin';
import { restoreWorld, wireSnapshotOfSnapshot, WorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { World } from 'nova_ecs/world';
import { WeaponEntries } from '../nova_plugin/combat/index.js';
import {
    deriveEntityComponents, GovtComponent, SimulationGameDataResource,
    staleDerivedComponents,
} from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { makeNpc } from '../nova_plugin/npc/index.js';
import {
    OutfitsStateComponent, outfitsEdited, ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { completeEntity, loadWeaponsGameData } from '../nova_plugin/spawn/index.js';
import { makeSyntheticGameData } from './simulation_test_fixture.js';

/**
 * Restores that keep what did not change (nova_ecs restoreWorld), in a fight:
 * shots and fighters come and go within every rollback, ships spend
 * ammunition, and outfits change in flight. A world that rolls back must be,
 * at every tick, the world that never did.
 */

const MISSILE = 'nova:129';
const POINT_DEFENSE = 'nova:132';
const BRAWLERS = 16;
const TICKS = 240;

/** What a tick's input does: a volley drawn from this seed, and an outfit more or less. */
interface FightInput {
    volley: number;
    outfit?: { ship: string, id: string, delta: number };
}

async function makeFight(): Promise<World> {
    const gameData = makeSyntheticGameData();
    // (Every outfit and weapon: an input may give any of them.)
    const ids = await gameData.ids;
    await Promise.all(ids.Outfit.map(id => gameData.data.Outfit.get(id)));
    const world = await makeSystem('nova:130', gameData, 'worker');
    await loadWeaponsGameData(world, ids.Weapon);
    for (let i = 0; i < BRAWLERS; i++) {
        // Gannet Corsairs and Heron Wardens (skiff bay: fighters).
        const npc = makeNpc(await gameData.data.Ship.get(
            ['nova:129', 'nova:130'][(i >> 1) % 2]));
        npc.components.set(MultiplayerData, { owner: 'server' });
        npc.components.set(GovtComponent, { id: ['nova:128', 'nova:129'][i % 2] });
        await completeEntity(world, npc);
        npc.components.set(MovementStateComponent, {
            position: new Position((i % 4) * 200 - 300, (i >> 2) * 200 - 300),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turning: 0, turnBack: false,
        });
        world.entities.set(`brawler-${i}`, npc);
    }
    world.resources.get(WeaponEntries)!.get(MISSILE);
    world.resources.get(WeaponEntries)!.get(POINT_DEFENSE);
    return world;
}

function applyInput(world: World, { volley, outfit }: FightInput) {
    const random = new Random(volley);
    const entries = world.resources.get(WeaponEntries)!;
    const pick = (side: number) => {
        const uuid = `brawler-${2 * random.below(BRAWLERS / 2) + side}`;
        return world.entities.has(uuid) ? uuid : undefined;
    };
    for (let i = random.below(4); i > 0; i--) {
        const side = random.below(2);
        const shooter = pick(side);
        const target = pick(1 - side);
        if (shooter && target) {
            entries.getCached(MISSILE)!.fireFromEntity(shooter, true, target);
        }
    }
    const turret = pick(random.below(2));
    if (turret) {
        entries.getCached(POINT_DEFENSE)!.fireFromEntity(turret);
    }
    const ship = outfit && world.entities.get(outfit.ship);
    const outfits = ship?.components.get(OutfitsStateComponent);
    if (ship && outfits) {
        const count = Math.max(0, (outfits.get(outfit.id)?.count ?? 0) + outfit.delta);
        const delta = count - (outfits.get(outfit.id)?.count ?? 0);
        outfits.set(outfit.id, { count });
        outfitsEdited(ship, world.resources.get(SimulationGameDataResource)!,
            [[outfit.id, delta]]);
    }
}

/** Every tick's input, as it really was. */
async function makeInputs(world: World, seed: number): Promise<FightInput[]> {
    const random = new Random(seed);
    const gameData = world.resources.get(SimulationGameDataResource)!;
    const ids = [...(await gameData.ids).Outfit].sort();
    return Array.from({ length: TICKS + 1 }, () => ({
        volley: random.below(1 << 30),
        ...(random.next() < 0.3 ? {
            outfit: {
                ship: `brawler-${random.below(BRAWLERS)}`,
                id: ids[random.below(ids.length)]!,
                delta: random.next() < 0.7 ? 1 : -1,
            },
        } : {}),
    }));
}

/** The digest, the entities' order, and the physics it does not cover. */
function describeWorld(world: World): string {
    return [hashSimulationState(world).hash,
        ...[...world.entities].map(([uuid, { components }]) => uuid
            + JSON.stringify(components.get(ShipPhysicsComponent) ?? ''))].join();
}

describe('rollbacks in a fight', () => {
    it('leave every tick as it is in a world that never rolled back', async () => {
        const reference = await makeFight();
        const inputs = await makeInputs(reference, 7);
        const expected = new Map<number, string>();
        for (let tick = 1; tick <= TICKS; tick++) {
            applyInput(reference, inputs[tick]!);
            reference.step();
            expected.set(tick, describeWorld(reference));
        }

        const world = await makeFight();
        const seen = new Map<number, string>();
        const rollback = new RollbackSimulation<FightInput>(world, {
            applyInputs: applyInput,
            complete: deriveEntityComponents,
            onStep: tick => { seen.set(tick, describeWorld(world)); },
        });
        const random = new Random(99);
        /** Ticks whose real input is on its way, and when it comes. */
        const late = new Map<number, number>();
        let came = 0;
        let went = 0;
        for (let tick = 1; tick <= TICKS; tick++) {
            // A third of the inputs is something else until the real one comes,
            // up to 25 ticks late: some come after ones given later, so that a
            // rollback goes back past where the last one did.
            const isLate = random.next() < 0.33 && tick < TICKS - 30;
            rollback.setInputs(tick, isLate
                ? { volley: random.below(1 << 30), outfit: inputs[tick - 1]!.outfit }
                : inputs[tick]!);
            if (isLate) {
                late.set(tick, tick + random.below(25));
            }
            rollback.step();
            const arrived = [...late.keys()].filter(of => late.get(of)! <= tick);
            if (arrived.length > 0) {
                for (const of of arrived) {
                    rollback.setInputs(of, inputs[of]!);
                    late.delete(of);
                }
                const before = new Set(world.entities.keys());
                expect(rollback.rollbackTo(arrived[0]! - 1)).toBeTrue();
                for (const uuid of world.entities.keys()) {
                    came += before.has(uuid) ? 0 : 1;
                }
                for (const uuid of before) {
                    went += world.entities.has(uuid) ? 0 : 1;
                }
                expect(staleDerivedComponents(world)).toEqual([]);
            }
        }
        for (let tick = 1; tick <= TICKS; tick++) {
            expect(seen.get(tick) === expected.get(tick))
                .withContext(`tick ${tick}`).toBeTrue();
        }
        // The corrections did change the fight.
        expect(came).toBeGreaterThan(10);
        expect(went).toBeGreaterThan(10);
    }, 120_000);

    it('never write to a snapshot somebody kept', async () => {
        const world = await makeFight();
        const inputs = await makeInputs(world, 11);
        const rollback = new RollbackSimulation<FightInput>(world, {
            applyInputs: applyInput,
            complete: deriveEntityComponents,
            capacity: 20,
        });
        const kept: { snapshot: WorldSnapshot, wire: string, world: string }[] = [];
        const wireOf = (snapshot: WorldSnapshot) =>
            JSON.stringify(wireSnapshotOfSnapshot(world, snapshot));
        const random = new Random(5);
        for (let tick = 1; tick <= 160; tick++) {
            rollback.setInputs(tick, inputs[tick]!);
            rollback.step();
            if (tick % 20 === 0) {
                // As the bridge pins its checkpoints.
                const snapshot = rollback.snapshotAt(tick)!;
                kept.push({
                    snapshot, wire: wireOf(snapshot), world: describeWorld(world),
                });
            }
            if (random.next() < 0.2) {
                const to = Math.max(rollback.earliestTick, tick - random.below(18));
                for (let at = to + 1; at <= tick; at++) {
                    rollback.setInputs(at, { volley: random.below(1 << 30) });
                }
                rollback.rollbackTo(to);
            }
        }
        expect(kept.length).toBe(8);
        for (const { snapshot, wire } of kept) {
            expect(wireOf(snapshot) === wire).toBeTrue();
        }
        // Nor does going back to one, twice over, and playing on from it.
        for (const { snapshot, wire, world: was } of kept) {
            for (let again = 0; again < 2; again++) {
                restoreWorld(world, snapshot, deriveEntityComponents);
                expect(describeWorld(world) === was).toBeTrue();
                for (let i = 1; i <= 5; i++) {
                    applyInput(world, inputs[i]!);
                    world.step();
                }
            }
            expect(wireOf(snapshot) === wire).toBeTrue();
        }
    }, 120_000);
});
