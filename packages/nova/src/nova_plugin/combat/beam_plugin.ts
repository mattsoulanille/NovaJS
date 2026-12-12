import { BEAM_COUNT_RATE, NPC_TURRET_BEAM_COUNT_RATE } from 'novaparse/parsers/constants';
import { BeamWeaponData, WeaponData } from 'novadatainterface/weapon_data';
import { EmitNow, Entities, GetWorld, RunQueryFunction, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { MovementState, MovementStateComponent, MovementSystem } from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import * as t from 'io-ts';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import SAT from "sat";
import { CollisionSystem, CompositeHull, HitboxHullComponent, HurtboxHullComponent, poseHullFromMovement, registerConditionalDeriver, UpdateHitboxHullSystem, UpdateHurtboxHullSystem } from '../core/index.js';
import { CollisionEvent, CollisionHitterComponent } from '../core/index.js';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { gameDataRefType } from '../core/index.js';
import { ShipComponent } from '../ship/index.js';
import { pointDefenseFlockFacts } from './flock.js';
import { pointDefenseMayDamage } from './point_defense.js';
import { isPointDefenseEnemy } from './hostility.js';
import { plunderArmorFloor } from './plunder_spare.js';
import { CreateTime, CreateTimeArgProvider } from '../core/index.js';
import { DamagedEvent } from '../ship/index.js';
import { applyExitPoint, ExitPointData } from './exit_point.js';
import { FireSubs, liveTargetMovement, WeaponConstructors, WeaponEntry } from './fire_weapon_plugin.js';
import { ShotEnd } from './submunition_rule.js';
import { engineLimitsOf, liveComponentCount, roomRulesOf, spawnAllowed } from '../core/index.js';
import { OwnerComponent, SourceComponent } from '../ship/index.js';
import { disabledCancelsImmunity, FiringGroupComponent, firingImmune, immuneToPlayerPassesThrough, victimFiringGroup } from '../ship/index.js';
import { GovtComponent } from '../core/index.js';
import { DisabledComponent } from '../ship/index.js';
import { zeroOrderGuidance } from './guidance.js';
import { SoundEvent } from '../core/index.js';
import { TargetComponent } from '../ship/index.js';
import { intervalElapsed, ORIGINAL_FRAME_MS, WeaponsSystem } from './weapon_plugin.js';
import { DropCloakedTargetSystem, DropExplodingTargetSystem, TargetIndexProvider } from './target_plugin.js';
import { ControlledByComponent, SetControlledShipSystem } from '../player/index.js';
import { StellarAutoClearanceSystem } from '../travel/index.js';


export interface BeamState {
    pointToTarget?: boolean,
    exitPointData?: ExitPointData,
    hitDist?: number;
    targetHit?: string;
    /**
     * The inaccuracy this beam left the ship with, in radians (wëap
     * Inaccuracy: the error "as it leaves the ship"). A beam is rebuilt
     * from its firing ship every tick — position, heading, and for a
     * turret the aim at its target — and this is re-applied on top so
     * the ray keeps ONE error for its whole life rather than a fresh
     * random one per tick (which fanned a 5° Solar Lance over a 10°
     * arc at 60 Hz and cost a PRNG draw per beam per tick). Sampled
     * once in fireFromEntity; 0 for point defense beams, which the
     * Bible exempts. Optional: beams from older snapshots have none.
     */
    aimOffset?: number;
    /**
     * The rate this shot runs its Count (and Decay tail) at, units a
     * second, stamped once when it is fired (beamCountRateFor): an NPC's
     * turreted beam NPC_TURRET_BEAM_COUNT_RATE (30), every other beam
     * BEAM_COUNT_RATE (56), which is also what an absent value means.
     */
    countRate?: number;
}

export const BeamStateComponent = new Component<BeamState>('BeamState');
export const BeamDataComponent = new Component<BeamWeaponData>('BeamData');

/**
 * The Count clock of a beam fired by a ship (`playerControlled`: a peer
 * steers it, ControlledByComponent) from a mount of `guidance`, units a
 * second. MEASURED (reference "The beam Count clock (the hub's item 2,
 * E10), wave 52"): only an NPC's TURRETED beam (Guidance 3, a plain beam
 * and the tractor alike) lives Count / 30 s; an NPC's fixed beam and
 * the player's fixed and turret beams Count / 56. An NPC is any ship no
 * peer steers (traffic, hired escorts, bay fighters), as for
 * WeaponsSystem's isAi. GUESS: a point-defence beam (Guidance 10) is a
 * turreted beam too (it is re-aimed every tick like Guidance 3; its
 * clock is unread). A beam fired by no ship (a submunition) keeps
 * BEAM_COUNT_RATE. Pure.
 */
export function beamCountRateFor(guidance: BeamWeaponData['guidance'],
    playerControlled: boolean): number {
    const turreted = guidance === 'beamTurret'
        || guidance === 'pointDefenseBeam';
    return turreted && !playerControlled
        ? NPC_TURRET_BEAM_COUNT_RATE : BEAM_COUNT_RATE;
}

/**
 * How long a beam shot does damage, ms: its Count at the shot's own clock
 * (BeamState.countRate). The parsed shotDuration is at BEAM_COUNT_RATE.
 */
export function beamShotDuration(beamData: BeamWeaponData,
    beamState: BeamState): number {
    const rate = beamState.countRate ?? BEAM_COUNT_RATE;
    return rate === BEAM_COUNT_RATE ? beamData.shotDuration
        : beamData.shotDuration * BEAM_COUNT_RATE / rate;
}

/**
 * How long a beam shot stays on screen, ms (its Count plus a Decay's
 * tail), at the shot's own clock like beamShotDuration, and never less
 * than one frame of the original's 30 fps game clock (ORIGINAL_FRAME_MS).
 *
 * Why the floor: a continuous beam (Reload 0, Count 1: the Polaron
 * Cannon, Solar Lance, the Vell-os beams, the player's Ion Cannon) fires
 * once per original frame (WeaponsSystem's effectiveReload floor), every
 * second 60 Hz tick, but a Count of 1 at BEAM_COUNT_RATE is 17.9 ms, one
 * tick. So the simulation held the beam on one tick and nothing on the
 * next, and the display, which draws the state of whichever tick each
 * snapshot lands on, showed it or not by that tick's parity: at an even
 * one tick per display frame it alternated, a frame that stepped two
 * ticks (or none) kept it off for two or three frames running, and a
 * beam fired and expired inside one batch of ticks was never drawn at all
 * (Matthew 2026-12-12, "beams sometimes flicker out of existence"; the
 * beam-flicker harness counted half of all display frames without the
 * beam and a third of the beams never drawn). On the original a held
 * continuous beam reads as one unbroken beam on 30 fps video (reference
 * "loopburst": the stock Polaron's beam on for 1.1-1.2 s at a time), and
 * NovaJS's NPC turret beams, whose Count runs at 30 a second, already
 * lived the whole frame. The floor changes only how long a beam is on
 * screen (and the moment its submunitions fire, at its end); its damage
 * window stays its Count (beamShotDuration), so a continuous beam still
 * deals one unit per shot. Every stock beam with a Count of 2 or more is
 * longer than the floor and unchanged.
 */
export function beamOnScreenDuration(beamData: BeamWeaponData,
    beamState: BeamState): number {
    const parsed = beamData.onScreenDuration ?? beamData.shotDuration;
    const rate = beamState.countRate ?? BEAM_COUNT_RATE;
    const onScreen = rate === BEAM_COUNT_RATE ? parsed
        : parsed * BEAM_COUNT_RATE / rate;
    return Math.max(onScreen, ORIGINAL_FRAME_MS);
}

/**
 * BeamState's wire shape: per-beam STATE (not game data — the one of
 * the seven formerly-passthrough component codecs that is), so it has
 * a real codec rather than a reference (core/game_data_ref.ts).
 */
const ExitPointDataType: t.Type<ExitPointData> = t.type({
    position: t.tuple([t.number, t.number, t.number]),
    upCompress: t.tuple([t.number, t.number]),
    downCompress: t.tuple([t.number, t.number]),
});
export const BeamStateType: t.Type<BeamState> = t.exact(t.partial({
    pointToTarget: t.boolean,
    exitPointData: ExitPointDataType,
    hitDist: t.number,
    targetHit: t.string,
    aimOffset: t.number,
    countRate: t.number,
}));

const BeamSubsQuery = new Query([MovementStateComponent] as const);

export function makeBeamHull(data: BeamWeaponData): CompositeHull {
    const { width, length } = data.beamAnimation;
    const beamPoly = new SAT.Polygon(new SAT.Vector(0, 0), [
        new SAT.Vector(-width / 2, 0),
        new SAT.Vector(-width / 2, -length),
        new SAT.Vector(width / 2, -length),
        new SAT.Vector(width / 2, 0),
    ]);
    return new CompositeHull([beamPoly]);
}

class BeamWeaponEntry extends WeaponEntry {
    declare data: BeamWeaponData;

    override refusalReloads(): boolean {
        return engineLimitsOf(this.entities).beams.refusalReloads;
    }
    protected pointDefenseRangeSquared: number;

    private hitTypes: Set<string>;
    constructor(data: WeaponData, runQuery: RunQueryFunction) {
        if (data.type !== 'BeamWeaponData') {
            throw new Error('Data must be BeamWeaponData');
        }
        super(data, runQuery);
        this.pointDefenseRangeSquared = data.beamAnimation.length ** 2;

        this.hitTypes = new Set(['normal']);
        if (data.guidance === 'pointDefenseBeam') {
            this.hitTypes = new Set(['pointDefense']);
        }
        // wëap Flags2 0x0400 (E4 wave 41; beams GUESSED like the turret
        // measured): planet-type ships only.
        if (data.planetType) {
            this.hitTypes = new Set(['planetType']);
        }
    }

    protected override guidance(exitPoint: Position, _movement: MovementState,
        targetMovement: MovementState) {
        return zeroOrderGuidance(exitPoint, targetMovement.position);
    }

    fire(position: Position, angle: Angle, owner?: string, target?: string,
        source?: string, _sourceVelocity?: Vector,
        exitPointData?: ExitPointData, silent = false,
        aimOffset = 0, submunition = false): Entity | undefined {
        // The beam table is full for this kind of spawn: the new beam is
        // refused (engine_limits.ts).
        if (!spawnAllowed(liveComponentCount(this.entities, BeamDataComponent),
            engineLimitsOf(this.entities).beams, submunition)) {
            this.capRefused = true;
            return undefined;
        }

        const beam = new Entity()
            .setName(this.data.name)
            .addComponent(MovementStateComponent, {
                position,
                rotation: angle,
                velocity: new Vector(0, 0),
                accelerating: 0,
                turnBack: false,
                turning: 0,
            }).addComponent(CollisionHitterComponent, {
                hitTypes: this.hitTypes,
            }).addComponent(HurtboxHullComponent, makeBeamHull(this.data)
            ).addComponent(BeamStateComponent, {
                exitPointData,
                pointToTarget: this.data.guidance === "beamTurret" ||
                    this.data.guidance === "pointDefenseBeam",
                aimOffset,
            }).addComponent(BeamDataComponent, this.data);

        if (target) {
            beam.addComponent(TargetComponent, { target });
        }

        if (owner) {
            beam.addComponent(OwnerComponent, { owner });
        }
        if (source) {
            beam.addComponent(SourceComponent, source);
        }

        // See the projectile path: a submunition burst plays its firing
        // sound once, not once per child.
        if (this.data.sound && !silent) {
            this.emit(SoundEvent, {
                id: this.data.sound,
                loop: this.data.loopSound,
            });
        }
        this.entities.set(this.ids.next('beam'), beam);
        return beam;
    }

    /**
     * A ship's shot, stamped with its Count clock (beamCountRateFor) by
     * who fires it: ControlledByComponent is synced, so every peer stamps
     * the same. Only a clock other than BEAM_COUNT_RATE is written.
     */
    override fireFromEntity(source: string, inaccuracy = true,
        weaponTarget?: string): Entity | undefined {
        const beam = super.fireFromEntity(source, inaccuracy, weaponTarget);
        const state = beam?.components.get(BeamStateComponent);
        if (state) {
            const rate = beamCountRateFor(this.data.guidance,
                this.entities.get(source)?.components
                    .has(ControlledByComponent) ?? false);
            if (rate !== BEAM_COUNT_RATE) {
                state.countRate = rate;
            }
        }
        return beam;
    }

    override fireSubs(source: string, end: ShotEnd) {
        const [{ position, rotation }] = this.runQuery(BeamSubsQuery, source)[0];
        const endOfBeam = position.add(rotation.getUnitVector()
            .scale(this.data.beamAnimation.length)) as Position;
        return super.fireSubs(source, end, endOfBeam);
    }
}

export const BeamSystem = new System({
    name: 'BeamSystem',
    // Before BOTH hull updaters: a beam is a hitter, so its hull is a
    // HurtboxHullComponent (see makeBeam), and it must be recomputed
    // from the movement this system writes in the same tick. The
    // hurtbox edge held only by addSystem insertion order (#113/#43).
    before: [UpdateHitboxHullSystem, UpdateHurtboxHullSystem],
    // TimeSystem listed explicitly (determinism rule 4): reads time.time
    // for beam aging. after: [MovementSystem] already pins it after
    // TimeSystem transitively, but the explicit edge keeps it robust.
    // #237 pin (shared: *): after the stellar auto clearance, which runs
    // on the same move.
    after: [TimeSystem, MovementSystem, WeaponsSystem,
        StellarAutoClearanceSystem],
    args: [BeamDataComponent, BeamStateComponent, MovementStateComponent, FireSubs,
        CreateTimeArgProvider, TimeResource, UUID, Entities, Optional(SourceComponent),
        Optional(TargetComponent)] as const,
    step(beamData, beamState, movement, fireSubs, fireTime, { time, delta_ms },
        uuid, entities, source, target) {
        // A beam of Count units lives for Count / BEAM_COUNT_RATE s
        // (reference "Beam Count's unit (E10, ...), wave 41"), an NPC's
        // turret beam Count / 30 s (BeamState.countRate, "The beam Count
        // clock (the hub's item 2, E10), wave 52"), judged to
        // the nearest tick like a reload (intervalElapsed): a strict `>`
        // here once let a 1-frame beam straddle an extra tick when the
        // accumulated clock came out a hair short, and that tick landed
        // damage. A beam with a Decay
        // outlives its Count on screen (onScreenDuration), and so does a
        // Count-1 beam, held for one original frame so a continuous beam
        // is on at every tick (beamOnScreenDuration); the damage window
        // (BeamDamageSystem) still closes at Count.
        const timeSinceFire = time - fireTime;
        if (intervalElapsed(timeSinceFire,
            beamOnScreenDuration(beamData, beamState), delta_ms)) {
            // Beam submunitions are a NovaJS extension (the original has
            // none), and their rule is Matthew's: a beam subs at the far
            // end of its ray when it ends, whether or not the ray lay on
            // a body, subject only to wëap Flags2 0x0020. So it always
            // ends as 'expired', never as a direct hit
            // (submunition_rule.ts).
            fireSubs(beamData.id, uuid, 'expired');
            entities.delete(uuid);
            return;
        }

        // A beam whose source is gone (its firer destroyed, or a
        // submunition beam whose parent shot expired) is not re-anchored,
        // and so must not be re-aimed either: aimBeam adds aimOffset to
        // the rotation it is given, which is only right when that
        // rotation was just rebuilt from the firer. Applied to the
        // beam's own last rotation it compounded every tick and an
        // orphan with an inaccuracy spun. An orphan keeps its last pose,
        // as BeamDisplaySystem (drawnBeamPose) already draws it.
        let anchored = false;
        if (source) {
            const parent = entities.get(source);
            const parentMovement = parent?.components
                .get(MovementStateComponent);
            if (parentMovement) {
                const anchor = anchorBeam(parentMovement,
                    beamState.exitPointData);
                movement.position = anchor.position;
                movement.rotation = anchor.rotation;
                anchored = true;
            }
        }

        // A turret beam is a ray held on its target: every tick it is
        // rebuilt from the firing ship's position/rotation above and then
        // swung back onto the target here. So when the target stops
        // existing, the swing does not happen and the beam is left
        // pointing straight out of the ship's nose — a full-strength beam
        // firing forward, dealing damage to whatever is ahead, for the
        // rest of its shot duration. That is the tick after the beam's
        // own victim dies: the target entity is gone (its uuid outlives
        // it, see liveTargetMovement) or is exploding, and
        // DropExplodingTargetSystem/TargetRemovedSystem clear the lock
        // between one BeamSystem run and the next.
        //
        // The ray ends instead. A beam aimed at nothing is not a beam
        // that fires forward, it is a beam that is over: no entity, so no
        // collision, no damage, and nothing drawn. Submunitions
        // deliberately do NOT fire — this is the beam being cut off, not
        // running its course, and the `sourceExpired` subs above are for
        // a beam that reached the end of its duration.
        //
        // Deleting here (before UpdateHitboxHullSystem and CollisionSystem,
        // which this system is ordered ahead of) is what keeps the
        // stray frame from landing damage.
        let targetPosition: Position | undefined;
        if (beamState.pointToTarget) {
            const targetMovement = liveTargetMovement(entities, target?.target);
            if (!targetMovement) {
                entities.delete(uuid);
                return;
            }
            targetPosition = targetMovement.position;
        }
        if (anchored) {
            movement.rotation = aimBeam(movement.position, movement.rotation,
                beamState, targetPosition);
        }
    }
});

/**
 * Where a beam fired from `parent` starts, and the heading it takes
 * before any turret aim: the parent's position plus the beam's exit
 * point at the parent's heading. A beam is not a free-flying shot; it
 * hangs off the gun that fired it for its whole life.
 *
 * Shared by BeamSystem (the simulation, every tick) and the display's
 * BeamDisplaySystem, which re-anchors every drawn beam to its firing
 * ship's DRAWN movement each frame: the display extrapolates ships
 * between simulation snapshots (MovementExtrapolationPlugin) but not
 * beams, so a beam drawn where the last snapshot left it trailed a
 * moving ship by a frame of its flight.
 */
export function anchorBeam(parent: Pick<MovementState, 'position' | 'rotation'>,
    exitPointData: ExitPointData | undefined): { position: Position, rotation: Angle } {
    let position = Position.fromVectorLike(parent.position);
    const rotation = Angle.fromAngleLike(parent.rotation);
    if (exitPointData) {
        const exitPoint = applyExitPoint(exitPointData, parent.rotation);
        position = position.add(exitPoint) as Position;
    }
    return { position, rotation };
}

/**
 * A beam's heading once anchored (anchorBeam): a turret beam
 * (`pointToTarget`) swung onto `targetPosition` when there is one, then
 * the inaccuracy it left the ship with (BeamState.aimOffset), re-applied
 * so the ray keeps one error for its whole life. Shared by BeamSystem
 * and BeamDisplaySystem like anchorBeam.
 */
export function aimBeam(position: Position, rotation: Angle,
    beamState: BeamState, targetPosition: Position | undefined): Angle {
    if (beamState.pointToTarget && targetPosition) {
        rotation = zeroOrderGuidance(position, targetPosition);
    }
    if (beamState.aimOffset) {
        rotation = rotation.add(beamState.aimOffset);
    }
    return rotation;
}

export const BeamResetSystem = new System({
    name: "BeamResetSystem",
    args: [BeamStateComponent] as const,
    step: (state) => {
        state.hitDist = undefined;
        state.targetHit = undefined;
    },
    before: [CollisionSystem], // Before collisions so we clear previous frame's hits
    // #237 pin: the pair no longer shares state (the provider declares
    // its write with SetComponent now), but the edge carries the
    // transitive order — BeamPlugin registers after TargetPlugin.
    // DropCloakedTarget pin: it reads the whole entity map (Entities, for
    // the own-flock lock), so the pair needs an order; this is the one
    // registration gave it.
    after: [TargetIndexProvider, DropCloakedTargetSystem, DropExplodingTargetSystem],
});

export function beamHullHitFraction(start: Vector, end: Vector,
    shapes: readonly (SAT.Polygon | SAT.Circle)[],
    aimedAtHull = false): number {
    const originInside = aimedAtHull ? 0 : Infinity;
    const sx = start.x;
    const sy = start.y;
    const dx = end.x - sx;
    const dy = end.y - sy;
    let minT = Infinity;
    for (let sIdx = 0; sIdx < shapes.length; sIdx++) {
        const shape = shapes[sIdx];
        if (shape instanceof SAT.Polygon) {
            // SAT.Polygon maintains rotated vertices in calcPoints (relative to
            // shape.pos), so world coordinates are calcPoints[i] + shape.pos
            // with zero trig and zero Vector allocations.
            const calc = shape.calcPoints;
            const n = calc.length;
            const ox = shape.pos.x;
            const oy = shape.pos.y;

            // Point-in-convex-polygon test in pure scalar math.
            if (n >= 3) {
                let hasPositive = false;
                let hasNegative = false;
                let inside = true;
                for (let i = 0; i < n; i++) {
                    const p1 = calc[i];
                    const p2 = calc[i + 1 === n ? 0 : i + 1];
                    // Edges from WORLD vertices, as the Vector-based test
                    // this replaced computed them: (p2 + o) - (p1 + o) is
                    // not bit-identical to p2 - p1 in floating point.
                    const p1x = p1.x + ox;
                    const p1y = p1.y + oy;
                    const ex = (p2.x + ox) - p1x;
                    const ey = (p2.y + oy) - p1y;
                    const tx = sx - p1x;
                    const ty = sy - p1y;
                    const cross = ex * ty - ey * tx;
                    if (cross > 0) {
                        hasPositive = true;
                    } else if (cross < 0) {
                        hasNegative = true;
                    }
                    if (hasPositive && hasNegative) {
                        inside = false;
                        break;
                    }
                }
                if (inside) {
                    return originInside;
                }
            }

            // Ray-segment intersection against each polygon edge in pure scalars.
            for (let i = 0; i < n; i++) {
                const p1 = calc[i];
                const p2 = calc[i + 1 === n ? 0 : i + 1];
                const a0x = p1.x + ox;
                const a0y = p1.y + oy;
                // World-space edge (see the inside test above).
                const s2x = (p2.x + ox) - a0x;
                const s2y = (p2.y + oy) - a0y;
                const denom = -s2x * dy + dx * s2y;
                const rx = sx - a0x;
                const ry = sy - a0y;
                const s = (-dy * rx + dx * ry) / denom;
                const t = (s2x * ry - s2y * rx) / denom;
                if (s >= 0 && s <= 1 && t >= 0 && t <= 1 && t < minT) {
                    minT = t;
                }
            }
        } else if (shape instanceof SAT.Circle) {
            const r = shape.r;
            const fx = sx - shape.pos.x;
            const fy = sy - shape.pos.y;
            const fDotF = fx * fx + fy * fy;
            const rSq = r * r;

            // Beam origin inside the circle: as for a polygon above.
            if (fDotF <= rSq) {
                return originInside;
            }

            const a = dx * dx + dy * dy;
            const b = 2 * (fx * dx + fy * dy);
            const q = fDotF - rSq;

            const discriminant = b * b - 4 * a * q;
            if (discriminant >= 0) {
                const sqrtDisc = Math.sqrt(discriminant);
                // Divide (not multiply by a reciprocal): bit-identical to
                // the raycast this replaced.
                const t1 = (-b - sqrtDisc) / (2 * a);
                const t2 = (-b + sqrtDisc) / (2 * a);

                if (t1 >= 0 && t1 <= 1 && t1 < minT) {
                    minT = t1;
                }
                if (t2 >= 0 && t2 <= 1 && t2 < minT) {
                    minT = t2;
                }
            }
        }
    }
    return minT;
}

export const BeamCollisionSystem = new System({
    name: 'BeamCollisionSystem',
    events: [CollisionEvent],
    args: [CollisionEvent, Entities, Optional(OwnerComponent),
        Optional(FiringGroupComponent), BeamDataComponent,
        BeamStateComponent, MovementStateComponent,
        Optional(SourceComponent), UUID, TimeResource, GetWorld,
        Optional(TargetComponent)] as const,
    step(collision, entities, owner, firingGroup, beamData, beamState,
        movement, source, uuid, time, world, target) {
        // Optional: a test world without game data can't judge hostility
        // and keeps the plain collision rules.
        const gameData = world.resources.get(SimulationGameDataResource);

        const other = entities.get(collision.other);
        if (!other) {
            return;
        }

        // Friendly-fire immunity: the beam passes through its firer's
        // whole firing group (fleet, carrier+fighters); see
        // firing_group.ts. Owner uuid is the group fallback.
        if (firingImmune(
            firingGroup?.group ?? owner?.owner,
            victimFiringGroup(other.components.get(FiringGroupComponent),
                other.components.get(OwnerComponent)?.owner,
                collision.other),
            firingGroup?.govt,
            other.components.get(GovtComponent)?.id,
            disabledCancelsImmunity(collision.other,
                other.components.has(DisabledComponent), source),
            // A beam DOES hit ships of its firer's government (measured:
            // SAME_GOVT_FIRING_IMMUNITY).
            'beam')) {
            return;
        }
        // düde Flags 0x0100 (ship/immune_to_player.ts): a player's beam
        // passes through an immune ship, an immune ship's through his.
        const beam = entities.get(uuid);
        if (beam && immuneToPlayerPassesThrough(beam, collision.other, other,
            id => entities.get(id))) {
            return;
        }

        // A POINT DEFENSE beam hurts only what the turret would have
        // aimed at — a missile flying at us, a ship hostile to us
        // (point_defense.ts); a bystander it sweeps across is not a hit.
        if (beamData.guidance === 'pointDefenseBeam' && gameData) {
            const viewerUuid = owner?.owner ?? source ?? uuid;
            const viewerEntity = entities.get(viewerUuid);
            const isShip = other.components.has(ShipComponent);
            const getEntity = (id: string) => entities.get(id);
            const sourceUuid = source ?? viewerUuid;
            const mayDamage = viewerEntity !== undefined
                && pointDefenseMayDamage({
                    uuid: collision.other,
                    kind: isShip ? 'fighter' : 'missile',
                    owner: other.components.get(OwnerComponent)?.owner
                        ?? collision.other,
                    target: other.components.get(TargetComponent)?.target,
                    hostile: isShip && isPointDefenseEnemy(collision.other,
                        other, {
                            viewerUuid, viewerEntity, entities,
                            gameData, now: time.time,
                            systemId: world.resources.get(SystemIdResource),
                        }),
                    ...pointDefenseFlockFacts(collision.other, other, isShip,
                        viewerUuid, sourceUuid,
                        roomRulesOf(entities).pointDefense, getEntity),
                }, { owner: viewerUuid, source: sourceUuid });
            if (!mayDamage) {
                return;
            }
        }

        const otherHull = other.components.get(HitboxHullComponent);
        if (!otherHull) {
            return;
        }

        // Raycast against the hull
        const start = movement.position;
        const beamVector = movement.rotation.getUnitVector().scale(beamData.beamAnimation.length);
        const end = start.add(beamVector);

        // Aimed at this hull: the beam's own target (a turret beam held on
        // it, or a beam fired with it targeted).
        const aimed = target?.target === collision.other;
        const minT = beamHullHitFraction(start, end, otherHull.shapes, aimed);

        if (minT !== Infinity) {
            // We found a hit.
            const distance = minT * beamData.beamAnimation.length;
            if (beamState.hitDist === undefined || distance < beamState.hitDist) {
                beamState.hitDist = distance;
                beamState.targetHit = collision.other;
            }
        }
    }
});

export const BeamDamageSystem = new System({
    name: 'BeamDamageSystem',
    args: [BeamDataComponent, BeamStateComponent, CreateTimeArgProvider, EmitNow, TimeResource, UUID,
        Optional(SourceComponent), Entities, Optional(SimulationGameDataResource)] as const,
    step(beamData, beamState, fireTime, emitNow, { time, delta_ms }, uuid,
        source, entities, gameData) {
        if (!beamState.targetHit) {
            return;
        }

        // A Count-N beam deals exactly N units of its per-frame damage
        // over its life: 1.0 for a 1-frame Polaron shot, 15.0 for a Pulse
        // Laser. Its damage window is `shotDuration` (Count units at
        // BEAM_COUNT_RATE a second, reference "Beam Count's unit (E10,
        // ...), wave 41"), even when a Decay keeps the beam on screen
        // longer — the shrinking tail does no damage (see
        // BeamWeaponData.onScreenDuration). The window is judged in whole
        // ticks, to the nearest tick like the beam's own expiry
        // (intervalElapsed), and the N units are shared evenly over them:
        // a 56-a-second unit is not a whole number of 60 Hz ticks, so
        // crediting each tick's own slice would lose the sliver past the
        // last tick (a Count-1 beam lives one tick of 16.7 ms against its
        // 17.9). GUESS: the total per shot is the Count, as on the 30 fps
        // clock; the original was not timed for damage per beam unit. An
        // NPC's turret beam spreads the same Count over its longer window
        // (beamShotDuration: Count / 30 s, wave 52's E10; its damage per
        // unit is unread), so a tractor's pull and a beam's damage build
        // about half as fast and last twice as long.
        const shotDuration = beamShotDuration(beamData, beamState);
        const windowTicks = Math.max(1,
            Math.round(shotDuration / delta_ms));
        if (Math.round((time - fireTime) / delta_ms) >= windowTicks) {
            return;
        }
        const scale = beamData.shotDuration * BEAM_COUNT_RATE / 1000
            / windowTicks;

        // A plunderer's beam never kills its prize (plunder_spare.ts).
        const armorFloor = plunderArmorFloor(source,
            entities.get(beamState.targetHit), id => entities.get(id),
            gameData);
        emitNow(DamagedEvent, {
            damage: beamData.damage, damager: uuid, scale, beam: true,
            ...(armorFloor === undefined ? {} : { armorFloor }),
        }, [beamState.targetHit]);
    },
    // TimeSystem listed explicitly (determinism rule 4): computes damage
    // from time and delta_ms. after: [CollisionSystem] already pins it
    // after TimeSystem transitively; the explicit edge keeps it robust.
    after: [TimeSystem, CollisionSystem],
    // #237 pin (shared: *): before player's SetControlledShipSystem, the
    // last system of the step.
    before: [SetControlledShipSystem],
});

export const BeamPlugin: Plugin = {
    name: 'BeamPlugin',
    build(world) {
        const weaponConstructors = world.resources.get(WeaponConstructors);
        if (!weaponConstructors) {
            throw new Error('Expected WeaponConstructors to exist');
        }
        // On the wire as `{id}`, resolved in this world's Weapon data and
        // checked to be a beam weapon (core/game_data_ref.ts).
        world.resources.get(SerializerResource)?.addComponent(
            BeamDataComponent, gameDataRefType<BeamWeaponData>(world, 'Weapon', 'BeamData',
                (data): data is BeamWeaponData =>
                    (data as WeaponData).type === 'BeamWeaponData'));
        world.resources.get(SerializerResource)?.addComponent(
            BeamStateComponent, BeamStateType);
        weaponConstructors.set('BeamWeaponData', BeamWeaponEntry);

        registerConditionalDeriver(world, {
            name: 'BeamCollisionHitterDeriver',
            apply(entity) {
                if (entity.components.has(CollisionHitterComponent)) {
                    return false;
                }
                const beamData = entity.components.get(BeamDataComponent);
                if (!beamData) {
                    return false;
                }
                let hitType = 'normal';
                if (beamData.guidance === 'pointDefenseBeam') {
                    hitType = 'pointDefense';
                }
                if (beamData.planetType) {
                    hitType = 'planetType';
                }
                entity.components.set(CollisionHitterComponent, {
                    hitTypes: new Set([hitType]),
                });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'BeamHurtboxDeriver',
            apply(entity) {
                if (entity.components.has(HurtboxHullComponent)) {
                    return false;
                }
                const beamData = entity.components.get(BeamDataComponent);
                if (!beamData) {
                    return false;
                }
                const hull = makeBeamHull(beamData);
                const movement = entity.components.get(MovementStateComponent);
                if (movement) {
                    poseHullFromMovement(hull, movement);
                }
                entity.components.set(HurtboxHullComponent, hull);
                return true;
            },
        });

        world.addSystem(BeamResetSystem);
        world.addSystem(BeamSystem);
        world.addSystem(BeamCollisionSystem);
        world.addSystem(BeamDamageSystem);
    }
};
