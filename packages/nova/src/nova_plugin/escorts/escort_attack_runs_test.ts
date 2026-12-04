import 'jasmine';
import { ShipPhysics } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    ControlledByComponent, EscortCommandComponent, NO_DEAL,
    PlayerEscortComponent,
} from '../player/index.js';
import {
    FiringGroupComponent, makeShip, OutfitsStateComponent,
    ShipDataComponent, ShipPhysicsComponent, TargetComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';

/**
 * ============================================================================
 * The escort attack order flies ATTACK RUNS through the victim
 * ============================================================================
 *
 * Matthew (2026-12-03): "I think escorts with no weapons just do nothing
 * when you tell them to attack another ship. Example weaponless large ship
 * is leviathan." Reference "Unarmed escorts and the attack order
 * (unarmedesc)": on the original every escort, armed or not, leaves
 * formation on `f` and flies straight through the victim at top speed,
 * on out past it, turns, and comes back through, again and again. The
 * kit escorts (Speed / Accel 600, Turn 60: 262 px/s, about 100 px/s²,
 * 180°/s) passed an anchored disc every ~7 s (a run each way every ~14
 * s), out to ~590 px past it each side, on one straight line.
 * (escort_command_plugin.ts steerAttack; escort_attack_runs_browser.mjs
 * for the stock Leviathan.)
 */

const SKIFF = SYNTHETIC.ships.skiff;
const TICK_S = 1 / 60;
/** Within this of the victim's centre counts as a pass through it. */
const PASS_RADIUS = 40;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

/** The kit escort hull of the reference runs: Speed 600, Accel 600, Turn
 * 60 by NovaJS's unit conversions (novaparse constants.ts). */
const KIT: Partial<ShipPhysics> = {
    speed: 270, acceleration: 108, turnRate: Math.PI,
};
/** The stock Leviathan (shïp nova:131): Speed 100, Accel 50, Turn 10 and
 * no weapon. */
const LEVIATHAN: Partial<ShipPhysics> = {
    speed: 45, acceleration: 9, turnRate: Math.PI / 6, mass: 10000,
};

interface Trace {
    /** Distance from the victim, every tick from the order on. */
    distance: number[];
    /** Distance from the escort's formation slot beside the player. */
    fromSlot: number[];
    /** The escort's offset from the victim, every tick. */
    offsets: Vector[];
    /** Ticks of the passes: closest approaches inside PASS_RADIUS. */
    passes: number[];
    /** The farthest the escort got from the victim between successive
     * passes (one apex per run out). */
    apexes: number[];
}

describe('Escort attack runs (synthetic data)', () => {
    let gameData: GameData;
    let world: World;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
    });

    async function addShip(uuid: string, x: number, y: number,
        physics: Partial<ShipPhysics> = {},
        setup: (ship: Entity) => void = () => { }) {
        const shipData = (await gameData.data.Ship.get(SKIFF))!;
        const ship = makeShip(shipData);
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(ShipDataComponent, {
            ...ship.components.get(ShipDataComponent)!,
            physics: { ...shipData.physics, ...physics, inertialess: false },
        });
        ship.components.delete(ShipPhysicsComponent);
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
        return ship;
    }

    /**
     * The reference rig: the player at the origin, one hired escort in
     * formation 40 px beside it, and an anchored victim (Speed / Accel 0)
     * at `victimAt`; the escort given `f` on the victim, then flown for
     * `seconds`.
     */
    async function fly(physics: Partial<ShipPhysics>, seconds: number,
        { armed = true, victimAt = new Position(-260, -190),
            victimVelocity = new Vector(0, 0) } = {})
        : Promise<Trace> {
        await addShip('player', 0, 0, {}, ship => {
            ship.components.set(ControlledByComponent, { peerId: 'p' });
        });
        const victim = await addShip('victim', victimAt.x, victimAt.y,
            { speed: victimVelocity.length, acceleration: 0, shield: 1e6,
                armor: 1e6 });
        const escort = await addShip('escort', -40, 0, physics, ship => {
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: undefined });
            ship.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            ship.components.set(EscortCommandComponent,
                { command: 'formation' });
            ship.components.set(FiringGroupComponent, { group: 'player' });
            ship.components.set(PlayerEscortComponent, {
                player: 'player', parent: 'player', provenance: 'hired',
                deal: NO_DEAL,
            });
        });
        if (!armed) {
            escort.components.set(WeaponsStateComponent, new Map());
            escort.components.set(OutfitsStateComponent, new Map());
        }
        // Settle into the slot first.
        for (let i = 0; i < 120; i++) {
            world.step();
        }
        const slot = escort.components.get(MovementStateComponent)!.position;
        const victimMovement = victim.components.get(MovementStateComponent)!;
        victimMovement.velocity = victimVelocity;
        escort.components.set(EscortCommandComponent,
            { command: 'attack', target: 'victim' });
        const trace: Trace = { distance: [], fromSlot: [], offsets: [],
            passes: [], apexes: [] };
        for (let i = 0; i < seconds * 60; i++) {
            world.step();
            const at = escort.components.get(MovementStateComponent)!.position;
            const offset = Vector.fromVectorLike(
                at.subtract(victimMovement.position));
            trace.distance.push(offset.length);
            trace.offsets.push(offset);
            trace.fromSlot.push(at.subtract(slot).length);
        }
        if (!armed) {
            expect(escort.components.get(WeaponsStateComponent)?.size ?? 0)
                .withContext('the escort stayed unarmed').toBe(0);
        }
        const d = trace.distance;
        for (let i = 1; i < d.length - 1; i++) {
            if (d[i] < PASS_RADIUS && d[i] <= d[i - 1] && d[i] < d[i + 1]) {
                trace.passes.push(i);
            }
        }
        for (let p = 1; p < trace.passes.length; p++) {
            trace.apexes.push(Math.max(
                ...d.slice(trace.passes[p - 1], trace.passes[p])));
        }
        if (process.env.ESCORT_RUNS_LOG) {
            console.log(`\n${JSON.stringify(physics)} armed ${armed}: `
                + `passes at ${trace.passes.map(t => (t * TICK_S).toFixed(1))
                    .join(', ')} s; apexes ${trace.apexes
                    .map(a => Math.round(a)).join(', ')} px; `
                + `min ${Math.round(Math.min(...d))} px; max from the slot `
                + `${Math.round(Math.max(...trace.fromSlot))} px`);
        }
        return trace;
    }

    /** How far off one line through the victim the escort strays once
     * its runs have settled (after its second pass): the line through
     * its first apex after that. */
    function lateralSpread(trace: Trace) {
        const settled = trace.passes[1];
        let apexAt = settled;
        for (let i = settled; i < trace.passes[2]; i++) {
            if (trace.distance[i] > trace.distance[apexAt]) {
                apexAt = i;
            }
        }
        const along = trace.offsets[apexAt].normalize(1);
        return Math.max(...trace.offsets.slice(settled).map(offset =>
            Math.abs(offset.x * along.y - offset.y * along.x)));
    }

    /** Seconds between successive passes (half a run's period). */
    function halfPeriods(trace: Trace) {
        return trace.passes.slice(1)
            .map((t, i) => (t - trace.passes[i]) * TICK_S);
    }

    for (const armed of [true, false]) {
        const kind = armed ? 'an armed' : 'an UNARMED';
        it(`${kind} kit escort makes the reference's runs: through the `
            + 'victim, ~590 px out past it, back through, every ~7 s',
            async () => {
                const trace = await fly(KIT, 80, { armed });
                // Out of its slot within a second of the order.
                expect(trace.fromSlot.findIndex(r => r > 30) * TICK_S)
                    .toBeLessThan(1);
                // The reference's 75-80 s held 10-11 passes.
                expect(trace.passes.length).toBeGreaterThanOrEqual(9);
                // Apex: the original's 585-625 px (coast while the nose
                // comes round at 180°/s, then a straight brake); the
                // first run, from a standing start in the slot, is
                // shorter.
                expect(trace.apexes[0]).toBeGreaterThan(450);
                for (const apex of trace.apexes.slice(1)) {
                    expect(apex).toBeGreaterThan(550);
                    expect(apex).toBeLessThan(650);
                }
                // The original's ~7.2 s between passes.
                for (const half of halfPeriods(trace).slice(1)) {
                    expect(half).toBeGreaterThan(6.2);
                    expect(half).toBeLessThan(8);
                }
                // A run, never a standoff: it does not settle anywhere
                // near the victim. Over the last 20 s it is out past
                // 300 px a good part of the time.
                const late = trace.distance.slice(-20 * 60);
                expect(late.filter(d => d > 300).length / late.length)
                    .toBeGreaterThan(0.3);
                // Out and back on one straight line through the victim
                // (the reference's back-through path lay within ~10 px of
                // the way out): no curl.
                expect(lateralSpread(trace)).toBeLessThan(25);
            });
    }

    it('a Leviathan-like hull (slow, no weapon) leaves formation and runs '
        + 'through a victim it starts 200 px from', async () => {
        // A victim already inside the old 250 px standoff: the escort
        // used to turn its nose to it and wait, with only a moment's burn
        // each time it drifted out to 250 px, so it crept about 75-250 px
        // off the victim at a few px/s for the whole two minutes and
        // never came within 74 px of it — "they just do nothing".
        const trace = await fly(LEVIATHAN, 120,
            { armed: false, victimAt: new Position(-200, -100) });
        expect(Math.max(...trace.fromSlot)).toBeGreaterThan(200);
        expect(trace.passes.length).toBeGreaterThanOrEqual(2);
        for (const apex of trace.apexes) {
            expect(apex).toBeGreaterThan(150);
        }
    });

    it('runs through a victim on the move too', async () => {
        // The victim drifting at 60 px/s across the escort's line: the
        // nose has less than half a turn to come round after each pass,
        // so the runs are shorter (about 290-370 px, a pass every ~5 s),
        // but they are still runs through it. (Not measured: the
        // reference's victims were anchored.)
        const trace = await fly(KIT, 60, { victimVelocity: new Vector(0, 60) });
        expect(trace.passes.length).toBeGreaterThanOrEqual(8);
        for (const apex of trace.apexes) {
            expect(apex).toBeGreaterThan(250);
        }
    });
});
