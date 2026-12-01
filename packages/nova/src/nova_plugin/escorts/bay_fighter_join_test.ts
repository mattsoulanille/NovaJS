import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { FormationComponent } from '../npc/index.js';
import { ControlledByComponent } from '../player/index.js';
import {
    makeShip, ShipPhysicsComponent, SourceComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * Bay fighters JOIN a carrier faster than they are
 * ============================================================================
 *
 * Matthew, 2026-11-30: "With afterburner on, spawning Hayai results in them
 * lagging behind, while in original Nova, they join formation
 * successfully." Measured on the original (reference "Fighters joining an
 * afterburning carrier (fighterjoin)"): three stock Fed Vipers (236 px/s)
 * launched from a Starbridge burning about 315 px/s sat in their slots
 * about 0.6 s after the launch and stayed there, carried, through the
 * burn. NovaJS bled the carrier speed a fresh fighter inherits off to its
 * own top speed before it could settle, and it fell behind for good.
 *
 * Stock data: the Fed Carrier's Viper Bay (wëap 149, Fed Viper nova:144),
 * the carrier's hull made to cruise at CARRIER_SPEED, well over the Viper's
 * top speed (what the afterburner does to the Starbridge).
 */

const FED_CARRIER = 'nova:143';
const VIPER_BAY = 'nova:149';
const CARRIER_SPEED = 330;
const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;

function fighters(world: World) {
    return [...world.entities].filter(([, entity]) =>
        entity.components.has(BayFighterComponent)
        && entity.components.get(SourceComponent) === 'player')
        .map(([, entity]) => entity);
}

describe('bay fighters launched from a carrier faster than they are '
    + '(reference fighterjoin)', () => {
    it('join it: each is carried in its slot at the carrier\'s speed',
        async () => {
            const gameData = await getIntegrationGameData();
            const world = await makeSystem('nova:226', gameData, undefined,
                { npcs: false });
            const carrier: Entity = makeShip(
                await gameData.data.Ship.get(FED_CARRIER));
            carrier.components.set(MultiplayerData, { owner: 'server' });
            carrier.components.set(ControlledByComponent, { peerId: 'p' });
            await completeEntity(world, carrier);
            const fast = () => {
                const physics = carrier.components.get(ShipPhysicsComponent)!;
                if (physics.speed !== CARRIER_SPEED) {
                    carrier.components.set(ShipPhysicsComponent,
                        { ...physics, speed: CARRIER_SPEED });
                }
            };
            fast();
            const heading = new Angle(0);
            carrier.components.set(MovementStateComponent, {
                accelerating: 0, position: new Position(0, 0),
                rotation: heading, turnBack: false, turning: 0,
                velocity: heading.getUnitVector().scale(CARRIER_SPEED),
            });
            world.entities.set('player', carrier);
            const viperTop = (await gameData.data.Ship.get('nova:144'))
                .physics.speed;
            expect(viperTop).withContext('the data under test')
                .toBeLessThan(CARRIER_SPEED - 50);

            // Let the bay finish its first reload, then launch two.
            for (let i = 0; i < 3 * TICKS_PER_S; i++) {
                fast();
                world.step();
            }
            const bay = carrier.components.get(WeaponsStateComponent)!
                .get(VIPER_BAY)!;
            bay.firing = true;
            while (fighters(world).length < 2) {
                fast();
                world.step();
            }
            bay.firing = false;
            for (let i = 0; i < 8 * TICKS_PER_S; i++) {
                fast();
                world.step();
            }
            const launched = fighters(world);
            expect(launched.length).toBe(2);
            const carrierAt = carrier.components.get(MovementStateComponent)!;
            for (const fighter of launched) {
                const formation = fighter.components.get(FormationComponent)!;
                const movement = fighter.components.get(MovementStateComponent)!;
                expect(formation.carried).withContext('carried').toBeTrue();
                expect(formation.joining).toBeUndefined();
                expect(movement.velocity.length)
                    .toBeCloseTo(carrierAt.velocity.length, 6);
                expect(Position.fromVectorLike(movement.position)
                    .subtract(carrierAt.position).length).toBeLessThan(300);
            }
        });
});
