import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem } from '../make_system.js';
import { TargetComponent, WeaponsStateComponent } from '../ship/index.js';
import {
    completeEntity, loadShipClassGameData, makeNpcShip,
} from '../spawn/index.js';
import { NpcComponent } from './npc_component.js';
import { NPC_FIXED_AIM_TOLERANCE } from './npc_fire_control.js';

/**
 * Matthew's playtest (2026-11-30): "NPCs sometimes fire randomly in all
 * directions rather than firing at their target. They sort of just spin
 * left and right at random, firing their weapons ... a striker doing it
 * while fighting a fed destroyer in kania."
 *
 * The stock Striker (shïp nova:163: AI 4, Flags2 0x0003 swarm + standoff,
 * inertial, 121.5 px/s², two BioRelay Lasers, nova:147, a FIXED beam, and
 * a front-quadrant Wraithii) and a Fed Destroyer (nova:141, AI 3) in Kania
 * (nova:128), 700 px apart. Before the fix the Striker sat at its
 * standoff band's edge turning through about 190° a second, both beams
 * firing the whole time (npc_steering.ts steerNoseOnHold;
 * npc_fire_control.ts npcWeaponBears).
 */
describe('a stock Striker fighting a Fed Destroyer in Kania', () => {
    const STRIKER = 'nova:163';
    const DESTROYER = 'nova:141';
    const BIORELAY = 'nova:147';

    it('holds nose on and fires its fixed beam only at its target',
        async () => {
            const gameData = await getIntegrationGameData();
            const world = await makeSystem('nova:128', gameData, undefined,
                { npcs: false });
            for (const id of [STRIKER, DESTROYER]) {
                await loadShipClassGameData(world, id);
            }
            const strikerData = await gameData.data.Ship.get(STRIKER);
            const destroyerData = await gameData.data.Ship.get(DESTROYER);
            await gameData.data.Govt.get('nova:128');
            await gameData.data.Govt.get('nova:129');
            // Federation against the Aurorans (enemies in the base data).
            const striker = makeNpcShip(strikerData, 0, 'nova:129',
                new Position(0, 0), new Angle(2.4), new Vector(0, 0));
            const destroyer = makeNpcShip(destroyerData, 0, 'nova:128',
                new Position(Math.sin(2.4) * 700, -Math.cos(2.4) * 700),
                new Angle(3.4), new Vector(0, 0));
            await completeEntity(world, striker);
            await completeEntity(world, destroyer);
            world.entities.set('striker', striker);
            world.entities.set('destroyer', destroyer);
            world.step();

            let turned = 0;
            let attackTicks = 0;
            let beamTicks = 0;
            let beamOffTarget = 0;
            let previous: Angle | undefined;
            let before = Infinity;
            for (let tick = 0; tick < 10 * 60; tick++) {
                world.step();
                const npc = striker.components.get(NpcComponent)!;
                const movement = striker.components
                    .get(MovementStateComponent)!;
                const rotation = Angle.fromAngleLike(movement.rotation);
                const target = striker.components.get(TargetComponent)
                    ?.target;
                const other = target === undefined ? undefined
                    : world.entities.get(target)?.components
                        .get(MovementStateComponent);
                if (npc.mode !== 'attack' || !other) {
                    previous = undefined;
                    before = Infinity;
                    continue;
                }
                attackTicks++;
                if (previous) {
                    turned += Math.abs(rotation.distanceTo(previous).angle);
                }
                previous = rotation;
                const off = Math.abs(rotation.distanceTo(
                    other.position.subtract(movement.position).angle).angle);
                if (striker.components.get(WeaponsStateComponent)
                    ?.get(BIORELAY)?.firing) {
                    beamTicks++;
                    if (Math.min(before, off) > NPC_FIXED_AIM_TOLERANCE) {
                        beamOffTarget++;
                    }
                }
                before = off;
            }
            expect(attackTicks).toBeGreaterThan(5 * 60);
            const degreesPerSecond = turned * 180 / Math.PI
                / (attackTicks / 60);
            // Before: about 190°/s, the beams firing off target on more
            // than half the ticks they fired.
            expect(degreesPerSecond).toBeLessThan(30);
            expect(beamTicks).toBeGreaterThan(0);
            expect(beamOffTarget).toBe(0);
        });
});
