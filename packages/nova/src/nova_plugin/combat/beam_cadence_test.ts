import 'jasmine';
import { BeamWeaponData } from 'novadatainterface/weapon_data';
import { RunQuery, UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getIntegrationGameData, getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import {
    BEAM_COUNT_RATE, NPC_TURRET_BEAM_COUNT_RATE,
} from 'novaparse/parsers/constants';
import {
    BeamDataComponent, beamCountRateFor, BeamStateComponent,
} from './beam_plugin.js';
import { ControlledByComponent } from '../player/index.js';
import { DamagedEvent } from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import {
    OwnerComponent, VulnerableToPD, WeaponConstructors, WeaponEntries,
} from './fire_weapon_plugin.js';
import { zeroOrderGuidance } from './guidance.js';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { TargetComponent } from '../ship/index.js';
import { ORIGINAL_FRAME_MS } from './weapon_plugin.js';
import { WeaponsStateComponent } from '../ship/index.js';

const SHIP_ID = SYNTHETIC.ships.skiff;
const NEEDLE_BEAM = SYNTHETIC.weapons.needleBeam;  // beam, Reload 0, Count 1, Inaccuracy 5.
const WIDE_LANCE = SYNTHETIC.weapons.wideLance;    // beam, Count 15, Decay 0.

/**
 * How far ahead of the shooter the victim sits. The Wren Skiff's hull is
 * a narrow polygon (x from -4 to +4), and the shooter's beam exit point
 * is 8 px ahead of its centre, so the ray starts (VICTIM_AHEAD - 8) px
 * out: at 30 the Needle Beam's ±5° error can throw it at most
 * 22 * tan 5° = 1.9 px sideways, which cannot clear a 4 px half-width.
 * (At the stock spec's 60 px it could: 4.5 px, and it missed 3 shots in
 * 30.)
 */
const VICTIM_AHEAD = 30;

/**
 * Beams against the original's 30 fps clock (#23, #93, #101). The Needle
 * Beam is the review's measured case: Reload 0 and Count 1, so the
 * original fires it once per frame and each shot deals one frame of its
 * damage — 30 beams and 30 frame-damages per second. Measured at
 * 7f4e013e (on the stock weapon of the same shape): 60 beams and 78
 * frame-damages (2.0x shots, 2.6x damage), from firing per 60 Hz tick and
 * a 1-frame beam straddling a third tick.
 *
 * Battlefield as in beam_turret_stale_target_test: Thessaly Reach
 * (asteroid-free), shooter facing -y with the victim straight ahead, well
 * inside the Needle Beam's 200 px reach.
 */
describe('beam fire cadence and damage on the original frame clock', () => {
    let damaged: Array<{
        uuid: string, damager: string, scale: number, beam?: boolean,
    }>;

    type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

    async function makeBattlefield() {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
        damaged = [];
        world.addSystem(new System({
            name: 'BeamCadenceDamageRecorder',
            events: [DamagedEvent],
            args: [DamagedEvent, UUID] as const,
            step({ damager, scale, beam }, uuid) {
                damaged.push({ uuid, damager, scale: scale ?? 1, beam });
            },
        }));
        return { gameData, world };
    }

    function pin(ship: Entity, x: number, y: number) {
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
    }

    async function addShip(world: World, gameData: GameData, uuid: string,
        x: number, y: number) {
        const ship = makeShip(await gameData.data.Ship.get(SHIP_ID));
        ship.components.set(MultiplayerData, { owner: 'server' });
        await completeEntity(world, ship);
        pin(ship, x, y);
        world.entities.set(uuid, ship);
        return ship;
    }

    async function setUp() {
        const { gameData, world } = await makeBattlefield();
        const shooter = await addShip(world, gameData, 'shooter', 1000, 1000);
        const victim = await addShip(world, gameData, 'victim',
            1000, 1000 - VICTIM_AHEAD);
        // No staged entity carries the beams below, so stage them the
        // way the loader stages a ship's own weapons: closure plus this
        // world's entries. A bare WeaponEntries.get builds the entry
        // from the wëap alone — the unstaged-closure pattern #279 warns
        // about, which passes or fails with the shared cache's warmth.
        await loadWeaponsGameData(world, [NEEDLE_BEAM, WIDE_LANCE]);
        for (let i = 0; i < 20; i++) {
            world.step();
        }
        pin(shooter, 1000, 1000);
        pin(victim, 1000, 1000 - VICTIM_AHEAD);
        return { gameData, world, shooter, victim };
    }

    /** Staged in setUp, so the cache read is the contract. */
    async function holdFire(world: World, shooter: Entity, id: string) {
        // WeaponsState is a plain Map (outfit_plugin.ts): mount the
        // weapon explicitly rather than relying on a lookup creating it.
        shooter.components.get(WeaponsStateComponent)!.set(id,
            { count: 1, fireGroup: 'primary', firing: true });
    }

    function beamUuids(world: World): string[] {
        const uuids: string[] = [];
        for (const [uuid, entity] of world.entities) {
            if (entity.components.has(BeamDataComponent)) {
                uuids.push(uuid);
            }
        }
        return uuids;
    }

    /** Runs `ticks` steps; returns every beam seen and the ticks each lived. */
    function run(world: World, ticks: number) {
        const beams = new Map<string, number>();
        for (let i = 0; i < ticks; i++) {
            world.step();
            for (const uuid of beamUuids(world)) {
                beams.set(uuid, (beams.get(uuid) ?? 0) + 1);
            }
        }
        return beams;
    }

    function frameDamages(uuid: string) {
        return damaged.filter(d => d.uuid === uuid)
            .reduce((sum, d) => sum + d.scale, 0);
    }

    it('Needle Beam: 30 beams and 30 frames of damage per second (#23)',
        async () => {
            const { world, shooter } = await setUp();
            await holdFire(world, shooter, NEEDLE_BEAM);
            damaged = [];

            // 60 ticks = 1 s. The last beam fired may still be alive
            // when we stop, so the damage tally is over the beams that
            // have run their course.
            const beams = run(world, 60);
            expect(beams.size).withContext('beams spawned in 1 s').toEqual(30);
            for (const ticks of beams.values()) {
                // On screen for one original frame (beamOnScreenDuration's
                // floor); its damage window is still the one tick.
                expect(ticks).withContext('a 1-frame beam lives 2 ticks')
                    .toBeLessThanOrEqual(2);
            }
            expect(frameDamages('victim'))
                .withContext('frame-equivalents of damage in 1 s')
                .toBeCloseTo(30, 6);
            // Marked as a beam's, for KnockbackSystem's lower cap
            // (BEAM_KNOCKBACK_TOP_SPEED_FRACTION, reference KB wave 48).
            expect(damaged.length).toBeGreaterThan(0);
            expect(damaged.every(d => d.beam === true)).toBeTrue();
        }, 120_000);

    it('a held continuous beam is on at the end of EVERY tick (beam flicker)',
        async () => {
            // Reload 0 fires once per original frame (every 2nd tick) and
            // a Count of 1 is 17.9 ms: before beamOnScreenDuration's
            // one-frame floor the beam lived one tick and was gone the
            // next, so whichever tick a display snapshot landed on decided
            // whether the beam was drawn (Matthew 2026-12-12). Every tick's
            // end state is what some snapshot shows; each must hold a beam.
            const { world, shooter } = await setUp();
            await holdFire(world, shooter, NEEDLE_BEAM);
            // Let the first shot leave.
            for (let i = 0; i < 2; i++) {
                world.step();
            }
            damaged = [];
            const lives = new Map<string, number>();
            const empty: number[] = [];
            for (let tick = 0; tick < 60; tick++) {
                world.step();
                const alive = beamUuids(world);
                if (alive.length === 0) {
                    empty.push(tick);
                }
                expect(alive.length).withContext(`beams alive after tick ${tick}`)
                    .toBeLessThanOrEqual(1);
                for (const uuid of alive) {
                    lives.set(uuid, (lives.get(uuid) ?? 0) + 1);
                }
            }
            expect(empty).withContext('ticks that ended with no beam').toEqual([]);
            expect(lives.size).withContext('shots in 1 s: still 30').toBeGreaterThanOrEqual(30);
            expect(lives.size).toBeLessThanOrEqual(31);
            // Every shot that ran its course was on for exactly one
            // original frame (two ticks): the first and last seen may be cut
            // by the window.
            const runs = [...lives.values()].slice(1, -1);
            expect(runs.every(ticks => ticks === 2))
                .withContext(`ticks each shot was on: ${runs.join(',')}`).toBeTrue();
            // The damage window is still the Count: one unit a shot.
            expect(frameDamages('victim')).toBeGreaterThan(29);
            expect(frameDamages('victim')).toBeLessThan(31.000001);
        }, 120_000);

    it('Wide Lance: on screen for its 15 units, damaging for all of them '
        + '(#93)', async () => {
            const { world, shooter } = await setUp();
            // Staged in setUp; the cache read is the contract.
            const lance = world.resources.get(WeaponEntries)!
                .getCached(WIDE_LANCE);
            damaged = [];
            const beam = lance!.fireFromEntity('shooter', false)!;
            expect(beam).toBeDefined();

            // Count 15 with Decay 0, so no shrinking corona tail: 15
            // units of 1/56 s (reference "Beam Count's unit (E10, ...),
            // wave 41") = 268 ms = 16 ticks alive, then gone. (The stock
            // Pulse Laser spec below is the Decay > 0 case, where the
            // tail adds 16 - CoronaFalloff units of screen time.)
            const beams = run(world, 70);
            expect(beams.size).toEqual(1);
            expect([...beams.values()][0]).toEqual(16);
            expect(frameDamages('victim')).toBeCloseTo(15, 6);
        }, 120_000);

    describe('inaccuracy is sampled once, as the beam leaves the ship (#101)', () => {
        /** A long-lived Needle Beam, so the ray can be watched over many ticks. */
        async function longLance(world: World, gameData: GameData,
            over: Partial<BeamWeaponData> = {}) {
            const construct = world.resources
                .get(WeaponConstructors)!.get('BeamWeaponData')!;
            const data = await gameData.data.Weapon.get(NEEDLE_BEAM) as BeamWeaponData;
            return new construct({
                ...data,
                id: 'test:long_lance',
                shotDuration: 30 * ORIGINAL_FRAME_MS,
                onScreenDuration: 30 * ORIGINAL_FRAME_MS,
                ...over,
            }, world.resources.get(RunQuery)!);
        }

        function rotations(world: World, uuid: string, ticks: number) {
            const seen: number[] = [];
            for (let i = 0; i < ticks; i++) {
                world.step();
                const beam = world.entities.get(uuid);
                if (beam) {
                    seen.push(beam.components.get(MovementStateComponent)!
                        .rotation.angle);
                }
            }
            return seen;
        }

        it('keeps one error for its whole life', async () => {
            const { gameData, world } = await setUp();
            const lance = await longLance(world, gameData);
            const beam = lance.fireFromEntity('shooter', true)!;
            const offset = beam.components.get(BeamStateComponent)!.aimOffset;
            expect(offset).withContext('the sampled error is stored').toBeDefined();
            expect(Math.abs(offset!)).toBeGreaterThan(0);
            expect(Math.abs(offset!)).toBeLessThanOrEqual(5 * Math.PI / 180);

            const seen = rotations(world, beam.uuid, 20);
            expect(seen.length).toEqual(20);
            for (const angle of seen) {
                expect(angle).toBeCloseTo(offset!, 12);
            }
        }, 120_000);

        it('an orphaned beam keeps its last pose instead of spinning',
            async () => {
                const { gameData, world } = await setUp();
                const lance = await longLance(world, gameData);
                const beam = lance.fireFromEntity('shooter', true)!;
                const offset = beam.components.get(BeamStateComponent)!.aimOffset!;
                expect(Math.abs(offset)).toBeGreaterThan(0);
                // Let it anchor a few ticks, then take its firer away.
                rotations(world, beam.uuid, 3);
                const movement = () => beam.components.get(MovementStateComponent)!;
                const lastAngle = movement().rotation.angle;
                const lastX = movement().position.x;
                const lastY = movement().position.y;
                expect(lastAngle).toBeCloseTo(offset, 12);
                world.entities.delete('shooter');

                const seen = rotations(world, beam.uuid, 15);
                expect(seen.length).withContext('the beam runs its course')
                    .toEqual(15);
                for (const angle of seen) {
                    expect(angle).toBeCloseTo(lastAngle, 12);
                }
                expect(movement().position.x).toEqual(lastX);
                expect(movement().position.y).toEqual(lastY);
            }, 120_000);

        it('a point defense beam has no error at all', async () => {
            const { gameData, world } = await setUp();
            const pd = await longLance(world, gameData, { guidance: 'pointDefenseBeam' });
            const incoming = new Entity()
                .addComponent(VulnerableToPD, undefined)
                .addComponent(OwnerComponent, { owner: 'victim' })
                .addComponent(TargetComponent, { target: 'shooter' });
            pin(incoming, 1100, 1000);
            world.entities.set('incoming', incoming);

            const beam = pd.fireFromEntity('shooter', true)!;
            expect(beam).toBeDefined();
            expect(beam.components.get(BeamStateComponent)!.aimOffset).toEqual(0);
            const exact = zeroOrderGuidance(
                beam.components.get(MovementStateComponent)!.position,
                new Position(1100, 1000)).angle;
            expect(beam.components.get(MovementStateComponent)!.rotation.angle)
                .toBeCloseTo(exact, 12);
            for (const angle of rotations(world, beam.uuid, 10)) {
                expect(angle).toBeCloseTo(exact, 12);
            }
        }, 120_000);
    });

    /**
     * Reference "The beam Count clock (the hub's item 2, E10), wave 52":
     * a Count-30 beam showed 30 recorded frames (about 1 s) only when an
     * NPC fired it from a TURRET; an NPC's fixed beam and the player's
     * turret beam showed 16-18, like the player's fixed beam (Count / 56).
     */
    describe('the Count clock by firer and mount (E10, wave 52)', () => {
        /** A Count-30 beam (its parsed durations at BEAM_COUNT_RATE). */
        async function count30(world: World, gameData: GameData,
            guidance: BeamWeaponData['guidance']) {
            const construct = world.resources
                .get(WeaponConstructors)!.get('BeamWeaponData')!;
            const data = await gameData.data.Weapon.get(WIDE_LANCE) as BeamWeaponData;
            return new construct({
                ...data,
                id: `test:count30_${guidance}`,
                guidance,
                // Harmless: a turret beam ends with its target, so the
                // victim must outlive the whole shot.
                damage: { ...data.damage, shield: 0, armor: 0 },
                shotDuration: 30 * 1000 / BEAM_COUNT_RATE,
                onScreenDuration: 30 * 1000 / BEAM_COUNT_RATE,
            }, world.resources.get(RunQuery)!);
        }

        async function fly(guidance: BeamWeaponData['guidance'],
            player: boolean) {
            const { gameData, world, shooter } = await setUp();
            if (player) {
                shooter.components.set(ControlledByComponent,
                    { peerId: 'pilot' });
            }
            shooter.components.set(TargetComponent, { target: 'victim' });
            const entry = await count30(world, gameData, guidance);
            damaged = [];
            const beam = entry.fireFromEntity('shooter', false)!;
            expect(beam).toBeDefined();
            const rate = beam.components.get(BeamStateComponent)!.countRate;
            const beams = run(world, 90);
            expect(beams.size).toEqual(1);
            return { ticks: [...beams.values()][0], rate,
                damage: frameDamages('victim') };
        }

        it('runs an NPC\'s turret beam at 30 units a second: a Count-30 '
            + 'shot lives 1 s (60 ticks), its 30 units spread over it',
            async () => {
                const { ticks, rate, damage } = await fly('beamTurret', false);
                expect(rate).toBe(NPC_TURRET_BEAM_COUNT_RATE);
                expect(ticks).toBe(60);
                expect(damage).toBeCloseTo(30, 6);
            }, 120_000);

        it('runs an NPC\'s fixed beam and the player\'s turret and fixed '
            + 'beams at Count / 56 (32 ticks), unstamped', async () => {
                for (const [guidance, player] of [
                    ['beam', false], ['beamTurret', true], ['beam', true],
                ] as const) {
                    const { ticks, rate, damage } = await fly(guidance, player);
                    const context = `${guidance}, player ${player}`;
                    expect(rate).withContext(context).toBeUndefined();
                    expect(ticks).withContext(context).toBe(32);
                    expect(damage).withContext(context).toBeCloseTo(30, 6);
                }
            }, 120_000);

        it('picks the clock by firer and mount (GUESS: a point-defence '
            + 'beam is a turreted one)', () => {
            expect(beamCountRateFor('beamTurret', false)).toBe(30);
            expect(beamCountRateFor('pointDefenseBeam', false)).toBe(30);
            expect(beamCountRateFor('beamTurret', true)).toBe(BEAM_COUNT_RATE);
            expect(beamCountRateFor('pointDefenseBeam', true))
                .toBe(BEAM_COUNT_RATE);
            expect(beamCountRateFor('beam', false)).toBe(BEAM_COUNT_RATE);
            expect(beamCountRateFor('beam', true)).toBe(BEAM_COUNT_RATE);
        });
    });
});

/**
 * The other half of #93 — the shrinking CORONA TAIL — stays on the real
 * Nova data. Every beam in the synthetic scenario carries Decay 0
 * (synthetic/resources.ts writes the field as a literal zero), and the
 * tail only exists for Decay > 0, so nothing there can express
 * "Count + 16 - CoronaFalloff frames on screen while damaging for Count".
 * The stock Pulse Laser (nova:146: Count 15, Decay 100, Falloff 0) can.
 */
describe('a beam with a positive Decay outlives its damage (real data)', () => {
    const SHUTTLE = 'nova:128';
    const PULSE_LASER = 'nova:146';

    it('Pulse Laser: on screen 31 units, damaging for its 15 (#93)',
        async () => {
            const gameData = await getIntegrationGameData();
            const world = await makeSystem('nova:226', gameData, undefined,
                { npcs: false });
            const damaged: Array<{ uuid: string, scale: number }> = [];
            world.addSystem(new System({
                name: 'StockBeamCadenceDamageRecorder',
                events: [DamagedEvent],
                args: [DamagedEvent, UUID] as const,
                step({ scale }, uuid) {
                    damaged.push({ uuid, scale: scale ?? 1 });
                },
            }));
            const place = (ship: Entity, x: number, y: number) =>
                ship.components.set(MovementStateComponent, {
                    position: new Position(x, y), velocity: new Vector(0, 0),
                    rotation: new Angle(0), accelerating: 0, turning: 0,
                    turnBack: false,
                });
            const add = async (uuid: string, x: number, y: number) => {
                const ship = makeShip(await gameData.data.Ship.get(SHUTTLE));
                ship.components.set(MultiplayerData, { owner: 'server' });
                await completeEntity(world, ship);
                place(ship, x, y);
                world.entities.set(uuid, ship);
                return ship;
            };
            const shooter = await add('shooter', 1000, 1000);
            const victim = await add('victim', 1000, 940);
            // No staged entity carries the Pulse Laser, so stage it the
            // way the loader stages a ship's own weapons (#279).
            await loadWeaponsGameData(world, [PULSE_LASER]);
            for (let i = 0; i < 20; i++) {
                world.step();
            }
            place(shooter, 1000, 1000);
            place(victim, 1000, 940);

            // Staged above; the cache read is the contract.
            const laser = world.resources.get(WeaponEntries)!
                .getCached(PULSE_LASER);
            damaged.length = 0;
            expect(laser!.fireFromEntity('shooter', false)).toBeDefined();

            // Count 15 + 16 - CoronaFalloff 0 = 31 units of 1/56 s =
            // 554 ms = 33 ticks alive, then gone (E10 wave 41).
            const beams = new Map<string, number>();
            for (let i = 0; i < 70; i++) {
                world.step();
                for (const [uuid, entity] of world.entities) {
                    if (entity.components.has(BeamDataComponent)) {
                        beams.set(uuid, (beams.get(uuid) ?? 0) + 1);
                    }
                }
            }
            expect(beams.size).toEqual(1);
            expect([...beams.values()][0]).toEqual(33);
            expect(damaged.filter(d => d.uuid === 'victim')
                .reduce((sum, d) => sum + d.scale, 0)).toBeCloseTo(15, 6);
        }, 120_000);
});
