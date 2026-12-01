import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { FormationComponent } from '../npc/index.js';
import { ControlledByComponent, EscortCommandComponent } from '../player/index.js';
import {
    ArmorComponent, DISABLED_COAST_TIME_CONSTANT_S, DisabledComponent,
    makeShip, ShieldComponent, SourceComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent, ReturnComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * A disabled bay fighter drifts; its carrier does not carry it (disfighter)
 * ============================================================================
 *
 * Matthew, 2026-11-30: "I saw a disabled escort that might have been
 * previously trying to return to ship to rearm move while disabled. It sort
 * of had some of my ship's velocity added to it, and its velocity changed as
 * I accelerated and moved in different directions." And: "This doesn't
 * happen in original nova." A disabled fighter coasts like any hulk
 * (DisabledMovementSystem: its speed decays by DISABLED_COAST_TIME_CONSTANT_S,
 * its direction kept), whatever its carrier does and whatever it was doing:
 * holding (or carried on) its formation station, flying home to dock, or
 * still shedding its launch kick (BayLaunchBrakeSystem, which pulls toward
 * the CARRIER's velocity and was the one path still steering a hulk by it).
 *
 * Stock data: the Fed Carrier's Viper Bay (wëap 149, Fed Viper nova:144).
 * The carrier is flown by writing its velocity each tick, a hard turning
 * burn (CARRIER_ACCEL along a heading swinging at CARRIER_TURN), so any
 * pull toward it would show at once.
 */

const FED_CARRIER = 'nova:143';
const VIPER_BAY = 'nova:149';
const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;
const CARRIER_ACCEL = 300;
const CARRIER_TURN = 1.5;
const CARRIER_TOP = 400;

describe('a disabled bay fighter (disfighter)', () => {
    let world: World;
    let carrier: Entity;
    let carrierTick = 0;

    beforeEach(async () => {
        const gameData = await getIntegrationGameData();
        world = await makeSystem('nova:226', gameData, undefined,
            { npcs: false });
        carrier = makeShip(await gameData.data.Ship.get(FED_CARRIER));
        carrier.components.set(MultiplayerData, { owner: 'server' });
        carrier.components.set(ControlledByComponent, { peerId: 'p' });
        await completeEntity(world, carrier);
        carrier.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        world.entities.set('player', carrier);
        carrierTick = 0;
        // The bay's first reload.
        for (let i = 0; i < 3 * TICKS_PER_S; i++) {
            world.step();
        }
    });

    /** One tick with the carrier on a hard, turning burn. */
    function burnStep() {
        const movement = carrier.components.get(MovementStateComponent)!;
        const heading = new Angle(carrierTick * CARRIER_TURN / TICKS_PER_S);
        const velocity = Vector.fromVectorLike(movement.velocity)
            .add(heading.getUnitVector().scale(CARRIER_ACCEL / TICKS_PER_S));
        carrier.components.set(MovementStateComponent, {
            ...movement, rotation: heading,
            velocity: velocity.length > CARRIER_TOP
                ? velocity.normalize(CARRIER_TOP) : velocity,
        });
        carrierTick++;
        world.step();
    }

    function launchViper(): Entity {
        const bay = carrier.components.get(WeaponsStateComponent)!
            .get(VIPER_BAY)!;
        bay.firing = true;
        let fighter: Entity | undefined;
        for (let i = 0; i < 2 * TICKS_PER_S && !fighter; i++) {
            burnStep();
            fighter = [...world.entities.values()].find(entity =>
                entity.components.has(BayFighterComponent)
                && entity.components.get(SourceComponent) === 'player');
        }
        bay.firing = false;
        expect(fighter).withContext('a Viper launched').toBeDefined();
        return fighter!;
    }

    function disable(fighter: Entity) {
        // A fighter inserted this tick has its health stats from the next.
        while (!fighter.components.has(ArmorComponent)) {
            burnStep();
        }
        fighter.components.get(ArmorComponent)!.current = 1;
        const shield = fighter.components.get(ShieldComponent);
        if (shield) {
            shield.current = 0;
        }
        world.step();
        expect(fighter.components.has(DisabledComponent)).toBeTrue();
    }

    /** Flies the carrier hard for `seconds` and checks every tick that the
     * hulk only coasted: same direction, speed down by the coast's drag. */
    function expectOnlyCoasts(fighter: Entity, seconds: number) {
        const keep = Math.exp(-1 / TICKS_PER_S
            / DISABLED_COAST_TIME_CONSTANT_S);
        let worst = 0;
        for (let i = 0; i < seconds * TICKS_PER_S; i++) {
            const before = Vector.fromVectorLike(fighter.components
                .get(MovementStateComponent)!.velocity);
            burnStep();
            const after = Vector.fromVectorLike(fighter.components
                .get(MovementStateComponent)!.velocity);
            if (after.length === 0) {
                // Came to rest (DISABLED_REST_SPEED).
                break;
            }
            worst = Math.max(worst,
                after.subtract(before.scale(keep)).length);
        }
        expect(worst).withContext('px/s off the coast in one tick')
            .toBeLessThan(1e-6);
        expect(fighter.components.has(DisabledComponent)).toBeTrue();
    }

    it('fresh out of the bay, still shedding its kick, drops the launch '
        + 'brake and drifts', () => {
            const fighter = launchViper();
            expect(fighter.components.get(BayFighterComponent)!.launchBrake)
                .withContext('disabled before its kick was shed').toBeTrue();
            disable(fighter);
            expect(fighter.components.get(BayFighterComponent)!.launchBrake)
                .toBeUndefined();
            expectOnlyCoasts(fighter, 4);
        });

    it('carried on its station, drifts off it', () => {
        const fighter = launchViper();
        for (let i = 0; i < 6 * TICKS_PER_S; i++) {
            burnStep();
        }
        disable(fighter);
        expectOnlyCoasts(fighter, 4);
        // It keeps its formation link (formationMembers), and holds no
        // station while disabled.
        expect(fighter.components.get(FormationComponent)?.carried)
            .toBeUndefined();
    });

    it('on its way home to dock, drifts instead of flying home', () => {
        const fighter = launchViper();
        for (let i = 0; i < 2 * TICKS_PER_S; i++) {
            burnStep();
        }
        // Well out, then ordered home.
        const movement = fighter.components.get(MovementStateComponent)!;
        fighter.components.set(MovementStateComponent, {
            ...movement,
            position: Position.fromVectorLike(carrier.components
                .get(MovementStateComponent)!.position)
                .add(new Vector(3000, 0)) as Position,
        });
        fighter.components.set(EscortCommandComponent,
            { command: 'returnToBay' });
        for (let i = 0; i < TICKS_PER_S; i++) {
            burnStep();
        }
        expect(fighter.components.has(ReturnComponent)).toBeTrue();
        disable(fighter);
        expectOnlyCoasts(fighter, 4);
    });
});
