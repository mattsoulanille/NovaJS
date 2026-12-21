import 'jasmine';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementState, MovementStateComponent,
} from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import {
    getIntegrationGameData, getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { NpcComponent } from '../npc/index.js';
import { ControlledByComponent, EscortCommandComponent } from '../player/index.js';
import {
    makeShip, OutfitsStateComponent, ShipPhysicsComponent, TargetComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent, ReturnComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * Bay fighters ordered home dock with their carrier; they do not orbit it
 * ============================================================================
 *
 * Matthew's screenshot (2026-11-28): an NPC carrier's fighters "trying to
 * return to the NPC's ship, but they're orbiting instead". ReturnAI held
 * an inertial fighter's nose on its carrier at full thrust: a central
 * force, so a fighter with velocity across the line home settled into a
 * circle of radius speed^2 / acceleration round the carrier (a stock Fed
 * Viper's is 365 px; the synthetic Skiff's 253 px), outside its hull for
 * good. Measured before the fix on the base data: a Viper crossing 150 px
 * from a Fed Carrier at top speed never came within 136 px of it in 40 s,
 * the carrier still or under way, an NPC's or the player's. The original's
 * fighters fly back and vanish into the carrier within about 5-10 s.
 *
 * These fly the real MovementSystem and the real hull collision: a dock is
 * the fighter's deletion on contact, refunding its round to the bay.
 */

const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;
/** Every start below must dock within this. The original's took about
 * 5-10 s (from wherever the fight left them). Most starts here dock in 3-7
 * s; the slowest is the synthetic Skiff flying straight away at top speed
 * from a cruising carrier (about 10 s): it must turn round (1 s at its
 * 180 deg/s), stop (about 2 s at its 72 px/s^2: it is a sluggish hull) and
 * come all the way back, which is the hull's own limit, not the steering's
 * (at rest, the same start takes 7.5 s against about 8 s worked out by
 * hand for turn, stop and run in at top speed). Before the fix the
 * crossing starts never docked at all. */
const DOCK_WITHIN_S = 12;

type Start = 'crossing at top speed close in'
    | 'crossing at top speed farther out' | 'flying away at top speed'
    | 'at rest';
const STARTS: Array<[Start, Vector, (speed: number) => Vector]> = [
    // Inside its own old orbit radius: the case that circled for good.
    ['crossing at top speed close in', new Vector(150, 0),
        speed => new Vector(0, speed)],
    ['crossing at top speed farther out', new Vector(400, -200),
        speed => new Vector(0, speed)],
    ['flying away at top speed', new Vector(-300, 0),
        speed => new Vector(-speed, 0)],
    ['at rest', new Vector(600, 0), () => new Vector(0, 0)],
];

type Owner = 'no AI' | 'the player';
type Motion = 'at rest' | 'under way';

function at(entity: Entity): MovementState {
    return entity.components.get(MovementStateComponent)!;
}

/**
 * A carrier of `carrierShip` (nothing steers it: at rest, or coasting at
 * `carrierSpeed`) that has launched ONE wing, which is placed at `start`
 * relative to it and ordered home. Returns how many seconds the wing took
 * to dock (undefined: it had not after `limitS`) and the bay's magazine
 * before and after.
 */
async function flyHome(gameData: Awaited<ReturnType<typeof getSyntheticGameData>>,
    systemId: string, carrierShip: string, owner: Owner, carrierSpeed: number,
    [, offset, velocity]: [Start, Vector, (speed: number) => Vector],
    limitS: number) {
    const world: World = await makeSystem(systemId, gameData, undefined,
        { npcs: false });
    const carrier = makeShip(await gameData.data.Ship.get(carrierShip));
    carrier.components.set(MultiplayerData, { owner: 'server' });
    carrier.components.set(TargetComponent, { target: undefined });
    if (owner === 'the player') {
        carrier.components.set(ControlledByComponent, { peerId: 'p' });
    }
    await completeEntity(world, carrier);
    carrier.components.set(MovementStateComponent, {
        position: new Position(0, 0), velocity: new Vector(0, 0),
        rotation: new Angle(0), accelerating: 0, turning: 0, turnBack: false,
    });
    world.entities.set('carrier', carrier);
    world.step();
    const wings = () => [...world.entities].filter(([, entity]) =>
        entity.components.has(BayFighterComponent));
    const weapons = carrier.components.get(WeaponsStateComponent)!;
    for (let i = 0; i < 10 * TICKS_PER_S && wings().length < 1; i++) {
        for (const [, weapon] of weapons) {
            weapon.firing = true;
        }
        world.step();
    }
    for (const [, weapon] of weapons) {
        weapon.firing = false;
    }
    expect(wings().length).withContext('a wing launched').toBe(1);
    const [[uuid, wing]] = wings();
    const bayFighter = wing.components.get(BayFighterComponent)!;
    delete bayFighter.launchBrake;
    delete bayFighter.launchCoast;
    const magazine = () => {
        let total = 0;
        for (const [id, outfit] of carrier.components
            .get(OutfitsStateComponent) ?? []) {
            if (gameData.data.Outfit.getCached(id)?.ammoFor
                === bayFighter.bayWeaponId) {
                total += outfit.count;
            }
        }
        return total;
    };
    const before = magazine();

    const speed = wing.components.get(ShipPhysicsComponent)!.speed;
    const movement = at(wing);
    const v = velocity(speed);
    movement.position = Position.fromVectorLike(at(carrier).position)
        .add(offset);
    movement.velocity = v;
    movement.rotation = v.length > 0 ? v.angle
        : new Angle(0).add(Math.PI);
    movement.turnTo = null;
    movement.turning = 0;
    movement.accelerating = 0;
    // Under way: coasting across the line the wing starts on.
    at(carrier).velocity = new Vector(1, 2).normalize(carrierSpeed);
    wing.components.set(EscortCommandComponent, { command: 'returnToBay' });
    world.step();
    expect(wing.components.has(ReturnComponent)).toBeTrue();

    let ticks = 1;
    let closest = Infinity;
    for (; ticks < limitS * TICKS_PER_S && world.entities.has(uuid);
        ticks++) {
        world.step();
        if (world.entities.has(uuid)) {
            closest = Math.min(closest, at(wing).position
                .subtract(at(carrier).position).length);
        }
    }
    return {
        dockedS: world.entities.has(uuid) ? undefined : ticks / TICKS_PER_S,
        closest, before, after: magazine(),
    };
}

describe('Bay fighters ordered home (synthetic data)', () => {
    const WARDEN = SYNTHETIC.ships.warden;
    for (const owner of ['no AI', 'the player'] as Owner[]) {
        for (const motion of ['at rest', 'under way'] as Motion[]) {
            for (const start of STARTS) {
                it(`dock with a carrier (${owner}, ${motion}) from `
                    + `${start[0]} within ${DOCK_WITHIN_S} s`, async () => {
                        const gameData = await getSyntheticGameData();
                        // Half its top speed: the synthetic Warden is
                        // unusually fast for its Skiffs (108 px/s against
                        // 135; a stock Fed Carrier makes 58 against its
                        // Vipers' 236), and the stock spec below runs the
                        // carriers at full speed.
                        const carrierSpeed = motion === 'under way'
                            ? 0.5 * (await gameData.data.Ship.get(WARDEN))
                                .physics.speed
                            : 0;
                        const result = await flyHome(gameData,
                            SYNTHETIC.systems.thessaly, WARDEN, owner,
                            carrierSpeed, start, DOCK_WITHIN_S);
                        expect(result.dockedS).withContext(
                            `closest ${result.closest.toFixed(0)} px`)
                            .toBeDefined();
                        // Docking restocked the bay.
                        expect(result.after).toBe(result.before + 1);
                    });
            }
        }
    }

    for (const [name, offset, velocity] of STARTS.slice(0, 3)) {
        it(`an NPC carrier that stops fighting gets back a wing recalled `
            + `${name} within ${DOCK_WITHIN_S} s`, async () => {
                // The whole chain: NpcWingCommandSystem orders the wing
                // home when the carrier stops fighting, and the carrier
                // patrols off (under way, turning) while it comes. (A
                // patrolling Warden wanders across the old orbit, so the
                // old steering sometimes got these home by luck: only the
                // flying-away start failed it. The matrix above is the
                // regression pin; this pins the chain end to end.)
                const gameData = await getSyntheticGameData();
                const world = await makeSystem(SYNTHETIC.systems.thessaly,
                    gameData, undefined, { npcs: false });
                async function addShip(uuid: string, shipId: string,
                    x: number, setup: (ship: Entity) => void) {
                    const ship = makeShip(
                        await gameData.data.Ship.get(shipId));
                    ship.components.set(MultiplayerData, { owner: 'server' });
                    setup(ship);
                    await completeEntity(world, ship);
                    ship.components.set(MovementStateComponent, {
                        position: new Position(x, 0),
                        velocity: new Vector(0, 0), rotation: new Angle(0),
                        accelerating: 0, turning: 0, turnBack: false,
                    });
                    world.entities.set(uuid, ship);
                    return ship;
                }
                // 300 px: inside the Warden's guns (an NPC fires each weapon
                // only within its own reach, npc_fire_control.ts). With its
                // guns silent all fight (the raider out of their reach) the
                // flying-away wing misses its 12 s, on main's flat 1,200 px
                // fire range as well (raider 1,500 px out): not pinned here.
                await addShip('raider', SYNTHETIC.ships.corsair, 300, ship =>
                    ship.components.set(GovtComponent,
                        { id: SYNTHETIC.govts.raiders }));
                const carrier = await addShip('carrier', WARDEN, 0, ship => {
                    ship.components.set(NpcComponent,
                        { aiType: 3, aggressor: 'raider' });
                    ship.components.set(GovtComponent,
                        { id: SYNTHETIC.govts.meridian });
                    ship.components.set(TargetComponent, { target: 'raider' });
                });
                const wings = () => [...world.entities].filter(([, entity]) =>
                    entity.components.has(BayFighterComponent));
                for (let i = 0; i < 10 * TICKS_PER_S && wings().length < 1;
                    i++) {
                    world.step();
                }
                const [[uuid, wing]] = wings();
                // Out on its sortie, clear of the carrier (one still
                // alongside docks on contact the moment it is recalled).
                at(wing).position = Position.fromVectorLike(
                    at(carrier).position).add(new Vector(3000, 3000));
                // The fight ends: the carrier thinks at once and recalls
                // its wing.
                world.entities.delete('raider');
                carrier.components.get(NpcComponent)!.nextDecision = 0;
                for (let i = 0; i < TICKS_PER_S
                    && !wing.components.has(ReturnComponent); i++) {
                    world.step();
                }
                expect(world.entities.has(uuid)).toBeTrue();
                expect(wing.components.has(ReturnComponent)).toBeTrue();
                expect(carrier.components.get(NpcComponent)!.mode)
                    .not.toBe('attack');
                // ...while the wing is mid-pass.
                const speed = wing.components.get(ShipPhysicsComponent)!
                    .speed;
                const movement = at(wing);
                const v = velocity(speed);
                movement.position = Position.fromVectorLike(
                    at(carrier).position).add(offset);
                movement.velocity = v;
                movement.rotation = v.angle;
                let ticks = 0;
                let closest = Infinity;
                for (; ticks < DOCK_WITHIN_S * TICKS_PER_S
                    && world.entities.has(uuid); ticks++) {
                    world.step();
                    if (world.entities.has(uuid)) {
                        closest = Math.min(closest, at(wing).position
                            .subtract(at(carrier).position).length);
                    }
                }
                expect(world.entities.has(uuid)).withContext(
                    `closest ${closest.toFixed(0)} px`).toBeFalse();
            });
    }
});

/**
 * Matthew's case on the base data itself (pending without Nova_Data): a
 * stock Fed Carrier (nova:143) and an Aurora Carrier (nova:153), each
 * with its first bay's stock fighter (Fed Viper, Firebird).
 */
describe('Stock bay fighters ordered home (base data)', () => {
    for (const carrierShip of ['nova:143', 'nova:153']) {
        for (const motion of ['at rest', 'under way'] as Motion[]) {
            for (const start of STARTS.slice(0, 3)) {
                it(`${carrierShip} (${motion}): its fighter docks from `
                    + `${start[0]} within ${DOCK_WITHIN_S} s`, async () => {
                        const gameData = await getIntegrationGameData();
                        const ids = await gameData.ids;
                        const systemId = [...ids.System].sort()[0]!;
                        const carrierSpeed = motion === 'under way'
                            ? (await gameData.data.Ship.get(carrierShip))
                                .physics.speed
                            : 0;
                        const result = await flyHome(gameData, systemId,
                            carrierShip, 'no AI', carrierSpeed, start,
                            DOCK_WITHIN_S);
                        expect(result.dockedS).withContext(
                            `closest ${result.closest.toFixed(0)} px`)
                            .toBeDefined();
                        expect(result.after).toBe(result.before + 1);
                    });
            }
        }
    }
});
