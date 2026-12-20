import * as t from 'io-ts';
import { BayWeaponData, WeaponData } from 'novadatainterface/weapon_data';
import { ShipAccelerationConversionFactor } from 'novaparse/parsers/constants';
import { Emit, EmitFunction, Entities, GetEntity, GetWorld, RunQueryFunction, UUID } from 'nova_ecs/arg_types';
import { EntityMap } from 'nova_ecs/entity_map';
import { Component } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { DeltaResource } from 'nova_ecs/plugins/delta_plugin';
import {
    MovementPhysics, MovementPhysicsComponent, MovementState,
    MovementStateComponent, MovementSystem, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { markerType, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { Optional } from 'nova_ecs/optional';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { SingletonComponent, World } from 'nova_ecs/world';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import { deriveEntityComponents, SimulationGameDataResource } from '../core/index.js';
import { outfitsEdited, OutfitsStateComponent, ShipPhysicsComponent } from '../ship/index.js';
import { HitboxHullComponent, HurtboxHullComponent, registerConditionalDeriver } from '../core/index.js';
import { CollisionEvent, CollisionHitterComponent, CollisionSystem, CollisionVulnerabilityComponent, UpdateHitboxHullSystem, UpdateHurtboxHullSystem } from '../core/index.js';
import { EscortCommandComponent, findControlledEntity } from '../player/index.js';
import { ExitPointData } from '../combat/index.js';
import { GovtComponent } from '../core/index.js';
import { WeaponConstructors, WeaponEntry, WeaponsComponent } from '../combat/index.js';
import { BeamCollisionSystem, BeamDamageSystem, BeamResetSystem, BeamSystem, BlastCollisionSystem, DropExplodingTargetSystem, ProjectileProximityFuseSystem, TargetIndexProvider } from '../combat/index.js';
import { OwnerComponent, SourceComponent } from '../ship/index.js';
import { DeathAIComponent } from '../npc/index.js';
import { FormationCarrySystem, FormationComponent, formationsIn, FormationSystem, NpcAfterburnerSystem, NpcComponent, NpcSteeringSystem, nextFormationSlot } from '../npc/index.js';
import { GravitySystem, StellarAutoClearanceSystem } from '../travel/index.js';
import { EscortLandingComponent, PlayerEscortComponent, SetControlledShipSystem } from '../player/index.js';
import { ShipComponent, ShipDataComponent, shipSlotFree } from '../ship/index.js';
import { SoundEvent } from '../core/index.js';
import { TargetComponent } from '../ship/index.js';
import { WeaponsStateComponent } from '../ship/index.js';
import { BayFighter, BayFighterComponent } from '../ship/index.js';
import { DisabledComponent, ExplodingComponent } from '../ship/index.js';

/** Exported so a landing order can cancel an in-progress return
 * (player_escort_plugin): a fighter whose carrier is leaving the system
 * lands on the planet instead of chasing a bay that is about to vanish. */
export const CollectableEscortComponent = new Component<undefined>('CollectableEscort');
export const ReturnComponent = new Component<undefined>('ReturnComponent');
/**
 * Marks a bay-launched fighter — the ships that CAN return to a bay.
 * (Historical name: it once triggered auto-return when the fighter's
 * target vanished; fighters now launch into formation and dock only on
 * the returnToBay escort command. The name is kept because the marker
 * is serializer-registered and renaming would churn wire compat for no
 * behavior change.)
 */
export const ReturnWhenTargetRemovedComponent = new Component<undefined>('ReturnWhenTargetRemoved');

// BayFighterComponent lives in `ship` (the formation layer reads it to put
// hired escorts ahead of fighters); re-exported here, its old home.
export { BayFighter, BayFighterComponent } from '../ship/index.js';

/**
 * Credits one round of `bayWeaponId` ammo back to `carrier`'s magazine,
 * for a fighter that just docked. Returns whether a round was actually
 * refunded.
 *
 * Policy (deliberately the mirror image of weapon_plugin's
 * consumeAmmo): the round goes to the LOWEST-sorted outfit id that
 * supplies this weapon, so every peer picks the same outfit. Two
 * further rules:
 *
 *  - The count is bumped IN PLACE on an existing OutfitsState entry
 *    rather than reassigning OutfitsStateComponent. Provide's change
 *    detection only fires on component reassignment (see
 *    nova_ecs/provide.ts), so an in-place bump — exactly what
 *    consumeAmmo does — leaves WeaponsStateComponent and the
 *    WeaponsComponent local state (reload timers, burst counters)
 *    alone. Reassigning would re-derive both and reset every weapon's
 *    reload clock mid-flight, which is the tracker issue noted at
 *    fire_weapon_plugin.ts WeaponsComponentProvider.
 *  - It never pushes the magazine past capacity (the bay's MaxAmmo
 *    times the number of bays the carrier mounts), so a carrier that
 *    somehow restocked while its fighters were out cannot end up
 *    over-full. In normal play the deployed-fighter accounting in the
 *    outfitter (outfitter_rules deployedCounts) keeps this from ever
 *    biting.
 *
 * A carrier with no entry at all for any supplying outfit gets the
 * round back in the outfit the fighter was launched from
 * (`ammoOutfit`, BayFighter.ammoOutfit: weapon_plugin records it at the
 * launch), as a new entry, provided the carrier still mounts the bay.
 * consumeAmmo leaves a spent outfit at zero rather than deleting it, but
 * the entry does not survive everything a carrier goes through while its
 * fighters are out: the player's ship is rebuilt on every jump, and the
 * jump's date advance (the crons' outfit commit, spaceport/
 * mission_session.ts) used to drop zero-count entries — a bay whose
 * fighters were ALL out came through the jump with no entry, and its
 * fighters docked for nothing (Matthew 2026-11-30, six Sigma Vipers
 * launched in Sol, recalled in Alphara). Without `ammoOutfit` (a peer
 * that predates it) such a carrier still gets nothing: nothing here can
 * find an outfit id on its own, which would need an async scan of every
 * outfit in the game data. The recorded outfit is staged with the
 * fighter (spawn/entity_data_loader.ts), so its ammoFor check reads the
 * same cache on every peer.
 */
export function refundFighterToBay(carrier: Entity, bayWeaponId: string,
    gameData: SimulationGameDataInterface, ammoOutfit?: string): boolean {
    const outfits = carrier.components.get(OutfitsStateComponent);
    if (!outfits) {
        return false;
    }
    const supplying = [...outfits.keys()]
        .filter(id => gameData.data.Outfit.getCached(id)?.ammoFor
            === bayWeaponId)
        .sort();
    const bays = carrier.components.get(WeaponsStateComponent)
        ?.get(bayWeaponId)?.count ?? 0;
    if (supplying.length === 0) {
        if (ammoOutfit === undefined || bays <= 0
            || gameData.data.Outfit.getCached(ammoOutfit)?.ammoFor
            !== bayWeaponId) {
            return false;
        }
        // Back into the outfit it came out of, as a new entry. In place,
        // like the bump below: reassigning the component would re-derive
        // the carrier's weapons and reset their reload clocks.
        outfits.set(ammoOutfit, { count: 0 });
        supplying.push(ammoOutfit);
    }

    // Capacity: MaxAmmo per bay times the bays mounted. MaxAmmo <= 0
    // means the bay defers to the outfit's Max field (matching
    // outfitter_rules ammoCapacity), which is not simulation state, so
    // treat it as uncapped here.
    const bay = gameData.data.Weapon.getCached(bayWeaponId);
    if (bay && bay.maxAmmo > 0) {
        const capacity = bay.maxAmmo * bays;
        let held = 0;
        for (const id of supplying) {
            held += outfits.get(id)!.count;
        }
        if (held >= capacity) {
            return false;
        }
    }

    outfits.get(supplying[0])!.count++;
    // An in-place edit like consumeAmmo's: a fighter outfit that carries
    // physics changes the carrier's.
    outfitsEdited(carrier, gameData, [[supplying[0]!, 1]], { rounds: true });
    return true;
}

/**
 * ============================================================================
 * Nested bays: a fighter that carries fighters of its own
 * ============================================================================
 *
 * A bay can launch a hull that mounts a bay itself (the "Advanced Vell-os
 * Beams" plug-in's Javelin Bay puts out a Vell-os Javelin, which carries
 * Create Dart and three Darts). Matthew's ruling (2026-11-27, after a
 * playtester saw both levels fly at the player on "return to ship"):
 *
 *  - A second-level fighter returns to ITS OWN carrier, the first-level
 *    fighter, while that carrier is in space ({@link fighterHome}).
 *  - With its carrier gone (docked into the player's ship, or destroyed)
 *    it returns to the player's ship instead, docks there and is credited
 *    to nothing: it is NEVER credited to the player's own bay, even one of
 *    the same type, since it belongs to its carrier's bay.
 *
 * DOCKING REPLENISHES (Matthew's ruling, 2026-11-27: "Docking an escort
 * with ammo (including fighters) should replenish the ammo, for now at
 * least. This is what the base game does I believe."). A docked fighter
 * is nothing but one round of its carrier's bay ammo (the carrier's own
 * OutfitsState count, credited by refundFighterToBay): the entity is
 * deleted, and a relaunch builds a fresh hull with its ship's default
 * outfits, so it comes back out with a full magazine and a full bay of
 * its own fighters, whatever it spent before docking. Nothing about a
 * docked fighter is kept but that count, so nothing about it rides
 * snapshots, the wire or a pilot save. A second-level fighter still out
 * when its carrier docks is not re-pointed at the relaunched carrier:
 * ordered home, it flies to the player's ship (fighterHome) and docks
 * there, credited to nothing, and the relaunched carrier comes out with
 * its bay full anyway.
 *
 * (An earlier version kept a per-carrier Hangar record of each docked
 * fighter's bays and magazine so a relaunch restored them; the ruling
 * above removed it.)
 */

/** Whether `entity` is in space and can take a fighter aboard: present and
 * not in its death sequence. */
function canDockWith(entity: Entity | undefined): entity is Entity {
    return !!entity && !entity.components.has(ExplodingComponent);
}

/**
 * The ship a returning fighter flies to and docks with: its own carrier
 * (SourceComponent) while that is in space; failing that, for one of a
 * player's fighters, the player's ship (Matthew's nested-bay ruling, see
 * above). Undefined when neither is here (an NPC wing whose carrier is
 * gone is OrphanedBayFighterSystem's).
 *
 * For a fighter launched straight from the player's bays the two are the
 * same ship. Pure over synced components.
 */
export function fighterHome(fighter: Entity,
    entities: { get(uuid: string): Entity | undefined }): string | undefined {
    const source = fighter.components.get(SourceComponent);
    if (source !== undefined && canDockWith(entities.get(source))) {
        return source;
    }
    const player = fighter.components.get(PlayerEscortComponent)?.player;
    if (player !== undefined && canDockWith(entities.get(player))) {
        return player;
    }
    return undefined;
}

/**
 * A bay fighter DOCKED with its carrier and was deleted for it
 * (BayDockRangeSystem / CollectableEscortAI). Forwarded to the display like DeathEvent, for
 * the one consumer that needs to tell this deletion from a loss: the
 * client's fleet ledger reads a removal that neither a death nor a
 * docking explains as a LOST fighter and refunds its round at the
 * next fleet re-entry (client/fleet_ledger.ts, issue #258); a docking
 * already refunded the round here, so it must not be recorded.
 * Targets the fighter's uuid.
 */
export const FighterDockedEvent =
    new EcsEvent<FighterDocked>('FighterDockedEvent');
const FighterDockedType = t.type({
    /** The carrier the fighter docked with (its SourceComponent). */
    carrier: t.string,
});
export type FighterDocked = t.TypeOf<typeof FighterDockedType>;
registerSimulationBridgeEvent({ event: FighterDockedEvent });

/**
 * ============================================================================
 * The refund of a LOST fighter (issue #258)
 * ============================================================================
 *
 * A bay fighter that left the world WITHOUT dying and without docking —
 * an insertion that never took, a rollback correction, a desync — is
 * ammunition that vanished from the magazine for no reason the game
 * gives. The maintainer's ruling: when the client is SURE the fighter
 * was not destroyed (the same lost-versus-destroyed evidence the escort
 * ledger uses, client/fleet_ledger.ts), give the bay its round back; a
 * fighter that was DESTROYED gets nothing. The refund is exactly what a
 * docking fighter does to its carrier's magazine ({@link
 * refundFighterToBay}) — one round, to the lowest-sorted supplying
 * outfit, never past the bay's ceiling — and nothing is respawned.
 *
 * The magazine is simulation state, so the refund enters the sim the
 * way every other client decision does: as a `{ kind: 'refundFighter' }`
 * SimulationInput (communication/simulation_input.ts), applied here on
 * every peer at the same tick, from a record the wire codec validates
 * like every other. The record names the CARRIER and the BAY; who may
 * refund whom is recomputed against synced state: the carrier must be
 * the acting player's own ship or one of that player's escorts (a
 * hired carrier), and must still mount the bay. A record for a carrier
 * that is gone, or is somebody else's, does nothing.
 *
 * The refund is a pure function of the world and the record, so a
 * rollback that restores the state before its tick and re-applies it
 * credits the round exactly once — the same idempotence every input
 * has under resimulation.
 */
export interface FighterRefund {
    /** The carrier whose bay lost the fighter (the fighter's
     * SourceComponent, as the client last saw it). */
    carrier: string;
    /** Global id of the bay wëap the fighter was launched from. */
    bayWeaponId: string;
}
export const FighterRefundType: t.Type<FighterRefund> = t.type({
    carrier: t.string,
    bayWeaponId: t.string,
});

/**
 * Applies a lost-fighter refund record deterministically on every peer.
 * Returns whether a round was credited (for specs; the input path
 * ignores it).
 */
export function applyRefundFighter(world: World, peerId: string | undefined,
    refund: FighterRefund): boolean {
    const found = findControlledEntity(world, peerId);
    if (!found) {
        return false;
    }
    const carrier = world.entities.get(refund.carrier);
    if (!carrier) {
        return false;
    }
    // The player's own ship, or one of the player's escorts (a hired
    // carrier whose bays launched the fighter). Read off the durable
    // ownership marker, so a ship that merely holds formation on the
    // player cannot be handed rounds.
    const own = refund.carrier === found.uuid
        || carrier.components.get(PlayerEscortComponent)?.player
        === found.uuid;
    if (!own) {
        return false;
    }
    // A bay that is no longer mounted has no magazine to credit.
    const bays = carrier.components.get(WeaponsStateComponent)
        ?.get(refund.bayWeaponId)?.count ?? 0;
    if (bays <= 0) {
        return false;
    }
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        return false;
    }
    return refundFighterToBay(carrier, refund.bayWeaponId, gameData);
}

/**
 * Speed, in px/s, a fighter is pushed out of the bay at, on top of the
 * carrier's own velocity: the bay's own wëap Speed, read like a shot's
 * (BaseWeaponData.shotSpeed, Speed / 100 px a 30 fps frame).
 *
 * MEASURED (reference "Bay fighter launch speed (E8), wave 40"): the
 * stock Viper Bay's Speed 400 put a fighter out at about 1.5-2 px a frame
 * and a Speed-1000 bay at up to about 10, each then braking to its
 * station on its own AI. GUESS, the section's proposal: Speed / 100 px a
 * frame (400 -> 4, 1000 -> 10), close to the readings once the frames of
 * the fighter clearing the carrier's sprite are discounted. Was a
 * constant 10 px/s for every bay. Wave 41 ("Bay launch kick (E8, the
 * hub's question), wave 41") confirmed the Speed-1000 bay's fighter
 * leaving at about 10 px a frame and KEEPING it, twice its own top speed,
 * straight off screen; a kick under the fighter's top speed is braked off
 * at once (BAY_LAUNCH_BRAKE).
 */
export function bayExitKick(bay: Pick<BayWeaponData, 'shotSpeed'>): number {
    return bay.shotSpeed;
}

/**
 * How fast, in px/s², a fighter whose launch kick was no faster than its
 * own top speed sheds the kick (its velocity relative to its carrier),
 * before its formation AI takes over.
 *
 * MEASURED (reference "Bay launch kick (E8, the hub's question), wave
 * 41"): from the Speed-400 bay (a 4 px a frame kick) the fighter, a Kit
 * Bay Disc with a 4.5 px a frame top speed, 54 px/s² of acceleration and
 * a 90 deg/s turn, cleared the carrier, slowed to 1-1.5 px a frame and
 * stopped about 35 px out 0.7 s after launch (wave 40: the same 35 px),
 * then flew back to its station. Its own engine could not do that: a
 * turn-and-burn needs 2 s just to face about, and NovaJS's formation
 * controller, flying exactly that, coasted the kick out about 190 px.
 * From the Speed-1000 bay (10 px a frame, over its top speed) the fighter
 * did not brake at all. GUESS: a kick within the fighter's top speed is
 * shed at a constant 200 px/s² (4 px a frame stops 36 px out in 0.6 s),
 * one over it coasts like any overspeed (the afterburner's coast-down).
 */
export const BAY_LAUNCH_BRAKE = 200;

/**
 * A fighter with a STRONGER engine than this (px/s², shïp Accel 300)
 * does not brake its kick at once: it coasts BAY_LAUNCH_COAST_S, then
 * sheds the kick at BAY_LAUNCH_FAST_BRAKE.
 *
 * MEASURED (reference "Bay launch kicks under the fighter's top speed (E8
 * leftover), wave 42"): the Kit Bay Disc Fast (Speed / Accel 1000) from
 * the Speed-400 bay held the 4 px a frame kick for about 0.8 s (about 25
 * frames, out to about 130 px), then stopped within about 8 frames (about
 * 500 px/s²), about 145 px out; the Accel-300 Kit Bay Disc stops about 18
 * / 35 px out from the Speed-200 / -400 bays (BAY_LAUNCH_BRAKE, at once).
 * GUESS, the section's proposal: two fighters cannot pin the law, so a
 * step at Accel 300 (the slow disc) between braking at once and a fixed
 * 0.8 s coast with a 500 px/s² brake.
 */
export const BAY_LAUNCH_COAST_MIN_ACCEL =
    300 * ShipAccelerationConversionFactor;
export const BAY_LAUNCH_COAST_S = 0.8;
export const BAY_LAUNCH_FAST_BRAKE = 500;

class BayWeaponEntry extends WeaponEntry {
    declare data: BayWeaponData;
    protected pointDefenseRangeSquared;
    //    private factoryQueue: FactoryQueue<Entity>;

    constructor(data: WeaponData, runQuery: RunQueryFunction) {
        if (data.type !== 'BayWeaponData') {
            throw new Error('Data type must be BayWeaponData');
        }

        super(data, runQuery);
        
        this.pointDefenseRangeSquared = 0;

        // const queueHolder = {} as { queue: FactoryQueue<Entity> };
        // this.factoryQueue = new FactoryQueue(() => {
        //     const ship = new Entity();
        //     ship.components.set(ShipComponent, {
        //         id: data.shipID,
        //     }).set(MovementStateComponent, {
        //         accelerating: 0,
        //         position: new Position(0, 0),
        //         rotation: new Angle(0),
        //         turnBack: false,
        //         turning: 0,
        //         velocity: new Vector(0, 0),
        //     }).set(ReturnToQueueComponent, queueHolder)
        //         .set(DeathAIComponent, undefined);
        //     return ship;
        // });
        // queueHolder.queue = this.factoryQueue;
    }

    private makeShip() {
        const ship = new Entity();
        ship.components.set(ShipComponent, {
            id: this.data.shipID,
        }).set(MovementStateComponent, {
            accelerating: 0,
            position: new Position(0, 0),
            rotation: new Angle(0),
            turnBack: false,
            turning: 0,
            velocity: new Vector(0, 0),
        }).set(DeathAIComponent, undefined)
            .set(ReturnWhenTargetRemovedComponent, undefined)
        return ship;
    }

    fire(position: Position, angle: Angle, owner: string, target = undefined, source: string, sourceVelocity?: Vector, exitPointData?: ExitPointData, silent?: boolean): Entity | undefined {
        // A full system (the room's ship cap, ship/ship_cap.ts) refuses
        // the launch like a full table refuses a shot: nothing spawns, so
        // the firing loop takes no fighter from the bay.
        const [world] = this.runQuery(BayWorldQuery)[0];
        if (!shipSlotFree(world)) {
            return undefined;
        }
        // In input-driven multiplayer every peer simulates every bay
        // deterministically; ownership tags along for identity only.
        const q = this.runQuery(BaySourceQuery, source)[0];
        const multiplayerOwner = q?.[0]?.owner ?? 'sim';
        const sourceGovt = q?.[1];

        // Vector is immutable: add() RETURNS the sum, so these must be
        // chained. They used to be called for effect, which threw both
        // terms away and launched every fighter at a dead stop next to
        // a carrier at full speed.
        let velocity = new Vector(0, 0);
        if (sourceVelocity) {
            velocity = velocity.add(sourceVelocity);
        }
        velocity = velocity.add(
            angle.getUnitVector().scale(bayExitKick(this.data)));

        const ship = this.makeShip();
        ship.components.set(OwnerComponent, {owner});
        ship.components.set(BayFighterComponent,
            { bayWeaponId: this.data.id });
        ship.components.set(SourceComponent, source);
        ship.components.set(TargetComponent, { target: undefined });
        if (sourceGovt) {
            // A fighter flies its carrier's flag. Without this it is a
            // govt-less independent, and a XENOPHOBIC carrier — pirates,
            // and the stock Pirate Carrier is one — reads "hostile" off
            // its own wing the instant it launches: govtDisposition puts
            // xenophobes at war with independents, and the new fighter is
            // sitting at range ~0, so chooseNearest hands the carrier its
            // own fighter as the nearest enemy. Inheriting the govt makes
            // the wing an ALLY of its carrier, and makes the carrier's
            // enemies willing to engage it.
            //
            // A no-op for player-launched fighters, which is why player
            // behavior is untouched: a player's ship carries no
            // GovtComponent, so there is nothing to copy. Fighters from a
            // player's hired carrier ESCORT do inherit that escort's govt.
            ship.components.set(GovtComponent, { ...sourceGovt });
        }
        ship.components.set(MovementStateComponent, {
            accelerating: 0,
            position: Position.fromVectorLike(position),
            velocity: Vector.fromVectorLike(velocity),
            rotation: Angle.fromAngleLike(angle),
            turnBack: false,
            turning: 0,
        });
        ship.components.set(MultiplayerData, {owner: multiplayerOwner});

        // Fighters launch as ESCORTS: into a formation slot on their
        // carrier, under the default escort command. They no longer
        // launch straight at the carrier's target — attacking is the
        // 'attack' escort command's job (escort_command_plugin), so a
        // launch needs no target at all.
        const slot = nextFormationSlot(
            this.runQuery(BayFormationQuery).map(([formation]) => formation),
            source);
        // It JOINS the formation in its carrier's frame (Formation.joining,
        // npc_formation.ts formationJoinSpeedCap): the carrier's velocity
        // it inherits is not bled off down to its own top speed before it
        // reaches its slot, so it joins an afterburning carrier faster than
        // it (reference "Fighters joining an afterburning carrier
        // (fighterjoin)").
        ship.components.set(FormationComponent,
            { leader: source, slot, joining: true });
        ship.components.set(EscortCommandComponent,
            { command: 'formation' });

        // Inserted FULLY FORMED, like every other mid-tick spawn (see
        // spawnNpc): derived last, once the govt its jamming reads is
        // set. A bare fighter got ShipData, outfits and physics from the
        // provider systems on the NEXT step, but a snapshot restore
        // derives them at once — so a world restored from a launch-tick
        // snapshot (a late joiner's baseline, a rollback) held a
        // fighter one tick ahead of the live one's, and forked (#134).
        // (`world` from the ship-cap check above.)
        deriveEntityComponents(world, ship);
        // A kick within the fighter's own top speed is braked off
        // (BAY_LAUNCH_BRAKE, reference E8 wave 41), at once by a weak
        // engine and after a coast by a strong one (BAY_LAUNCH_COAST_S,
        // E8 wave 42); a faster kick coasts on.
        const shipPhysics = ship.components.get(ShipPhysicsComponent);
        if (shipPhysics !== undefined
            && bayExitKick(this.data) <= shipPhysics.speed) {
            ship.components.set(BayFighterComponent,
                shipPhysics.acceleration > BAY_LAUNCH_COAST_MIN_ACCEL
                    ? {
                        bayWeaponId: this.data.id, launchBrake: true,
                        launchCoast: BAY_LAUNCH_COAST_S,
                    }
                    : { bayWeaponId: this.data.id, launchBrake: true });
        }
        // A fresh hull with its default outfits: a fighter that docked
        // earlier comes back out fully stocked (docking replenishes, see
        // fighterHome's section above).
        this.entities.set(this.ids.next(`bay:${multiplayerOwner}`), ship);
        const ownerVuln = this.entities.get(source)?.components
            .get(CollisionVulnerabilityComponent);
        ownerVuln?.vulnerableTo.add(`return_escorts`);

        // A BAY IS A WEAPON, so a launch is heard exactly like any other
        // shot: the wëap resource's own snd, on the untargeted SoundEvent
        // channel that everyone hears (not the self-only PlayerSoundEvent),
        // so ANY ship's launch is audible. 22 of the 23 stock bays carry a
        // sound (only nova:175 "Create Dart", a mission-spawn utility, has
        // none) — launching was silent purely because this path never
        // emitted, unlike ProjectileWeaponEntry/BeamWeaponEntry.fire.
        //
        // The projectile pattern, including `silent` (used by submunition
        // bursts so one volley is heard once). A launch never starts a
        // LOOP, even from a bay whose wëap carries the loop flag (Flags
        // 0x0010: ARPIA's Hayai and Akarui Bays); the display derives no
        // loop from a bay (display/looping_sounds.ts wantedWeaponLoops),
        // where the held trigger and the 1.5 s reload had kept the launch
        // sound looping past the launch ("plays 6 times" for four Hayai,
        // 2026-11-30).
        //
        // What the flag DOES do, measured on the original (bayloop,
        // 2026-11-30, the Polaris Raven's Manta Bay with the flag added):
        // a launch is heard unless the same sound is STILL PLAYING. With
        // the stock 1.5 s reload every launch is heard once, exactly like
        // the unflagged bay, however long the trigger is held; with a
        // 0.4 s reload (launches 0.2 s apart, the 0.578 s sound) six
        // launches played it twice — the launch after the first play
        // ended started the second — and nothing rang on past the last
        // launch. Without the flag every launch played (overlapping). So
        // a loop-flagged launch goes out as `{ loop: true }`, which the
        // display plays as a one-shot only while that sound is silent
        // (display/sound_plugin.ts LoopReconcileSystem).
        //
        // A press the bay refuses (reloading, empty, ship cap, cloaked)
        // spawns nothing and returns before this, so it is silent
        // (measured: reloading and empty, bayloop; cloaked, cloakland).
        //
        // Emitting an event touches no simulation state and draws no PRNG,
        // so this cannot move the sim. The "how many copies of one sound
        // may start this frame" cap is display-side (display/
        // sound_plugin.ts, sound_limiter.ts), so a carrier emptying its
        // bays gets it for free. Under rollback the bridge forwards each
        // tick's events once (SimulationBridgeHost eventsForwardedThrough),
        // so a re-simulated launch is not heard again.
        if (this.data.sound && !silent) {
            this.emit(SoundEvent, this.data.loopSound
                ? { id: this.data.sound, loop: true }
                : { id: this.data.sound });
        }

        return ship;
    }
}

const BayFormationQuery = new Query([FormationComponent] as const);

/**
 * Sheds a freshly launched fighter's kick (BAY_LAUNCH_BRAKE): while its
 * BayFighter carries `launchBrake`, its velocity relative to its carrier
 * (SourceComponent) falls by BAY_LAUNCH_BRAKE x the tick, and the flag is
 * dropped the tick it matches the carrier's (or the carrier is gone). A
 * strong-engined fighter's `launchCoast` first counts down untouched,
 * and its brake is BAY_LAUNCH_FAST_BRAKE.
 * Runs whatever the fighter's AI is doing, after the formation keeper's
 * own velocity nudge and before the ship moves. Deterministic: synced
 * state and the tick's delta, the velocity replaced, never mutated.
 *
 * NOT ON A DISABLED FIGHTER (disfighter; Matthew 2026-11-30 on a disabled
 * escort whose velocity "changed as I accelerated and moved in different
 * directions": "This doesn't happen in original nova"). The brake pulls
 * the fighter toward its CARRIER's velocity, so it was the one system
 * still steering a hulk by its carrier: DisabledMovementSystem runs after
 * it, but only bleeds a direct velocity write by the coast's drag, so for
 * as long as the kick lasted (about a second; longer while the carrier
 * kept pulling away) a fighter disabled fresh out of the bay followed its
 * carrier's turns and burns. Now a disabled fighter drops the brake on
 * the spot and drifts from the velocity it had, like any disabled ship.
 */
export const BayLaunchBrakeSystem = new System({
    name: 'BayLaunchBrakeSystem',
    args: [BayFighterComponent, MovementStateComponent, SourceComponent,
        Entities, TimeResource, Optional(DisabledComponent)] as const,
    step(fighter, movement, source, entities, time, disabled) {
        if (!fighter.launchBrake) {
            return;
        }
        if (disabled) {
            delete fighter.launchBrake;
            delete fighter.launchCoast;
            return;
        }
        const carrier = entities.get(source)?.components
            .get(MovementStateComponent);
        if (!carrier) {
            delete fighter.launchBrake;
            delete fighter.launchCoast;
            return;
        }
        // A strong engine's coast counts down to 0 and stays there (the
        // field's presence marks the faster brake) until the kick is shed.
        if (fighter.launchCoast !== undefined && fighter.launchCoast > 0) {
            fighter.launchCoast = Math.max(0,
                fighter.launchCoast - time.delta_s);
            return;
        }
        const carrierVelocity = Vector.fromVectorLike(carrier.velocity);
        const relative = Vector.fromVectorLike(movement.velocity)
            .subtract(carrierVelocity);
        const shed = (fighter.launchCoast !== undefined
            ? BAY_LAUNCH_FAST_BRAKE : BAY_LAUNCH_BRAKE) * time.delta_s;
        if (relative.length <= shed) {
            movement.velocity = carrierVelocity;
            delete fighter.launchBrake;
            delete fighter.launchCoast;
            return;
        }
        movement.velocity = Vector.fromVectorLike(movement.velocity)
            .subtract(relative.normalize(shed));
    },
    // #237 pins (shared: *): last of the steering and physics writers
    // before the move (encounters' DisabledMovementSystem, which coasts a
    // hulk, runs after it).
    after: [TimeSystem, FormationSystem, GravitySystem,
        NpcAfterburnerSystem, FormationCarrySystem],
    before: [MovementSystem],
});

/** The world, for deriving a launched fighter's components. */
const BayWorldQuery = new Query([GetWorld, SingletonComponent] as const);

/** The launching carrier's identity bits: its multiplayer owner (for the
 * fighter's entity id) and its government (which the fighter inherits). */
const BaySourceQuery = new Query(
    [Optional(MultiplayerData), Optional(GovtComponent)] as const);

/**
 * Keeps a carrier SCOOPABLE while any of its collectable fighters exist.
 *
 * A returning fighter docks by colliding with its carrier through the
 * 'return_escorts' collision channel, which requires the CARRIER's
 * CollisionVulnerability to list that tag. The tag used to be added only
 * as a side effect of BayWeaponEntry.fire — but the carrier entity is
 * REBUILT on landing/departure (the providers derive a fresh
 * vulnerability set), so fighters deployed before a landing could not
 * return afterwards until a NEW launch happened to re-add the tag
 * (shipped bug: "return to ship" silently failed post-departure until
 * another fighter was launched). Deriving the tag from current state
 * makes the launch-time add merely an optimization.
 *
 * Deterministic: an idempotent in-place set add, commutative across
 * entity iteration order; no PRNG, no time.
 */
const ReturnVulnerabilitySystem = new System({
    name: 'ReturnVulnerability',
    args: [SourceComponent, CollectableEscortComponent, GetEntity,
        Entities] as const,
    step(_source, _collectable, entity, entities) {
        // The ship it will dock with: its carrier, or (a nested fighter
        // whose carrier is gone) the player's ship. See fighterHome.
        const home = fighterHome(entity, entities);
        if (home === undefined) {
            return;
        }
        entities.get(home)?.components
            .get(CollisionVulnerabilityComponent)
            ?.vulnerableTo.add('return_escorts');
    },
    // #237 pins (shared: *): BayPlugin registers after TargetPlugin and
    // BeamPlugin.
    after: [BeamResetSystem, DropExplodingTargetSystem],
});

/**
 * Docks returning fighter `uuid` into `home` (fighterHome) and deletes it.
 *
 * Docking restocks the bay: the round is credited back BEFORE the fighter
 * is deleted, while its link to the launching bay is still readable. A
 * fighter with no BayFighterComponent (state from a peer that predates it,
 * or a collectable escort that a bay never launched) just docks and
 * vanishes. Only its own carrier's bay takes the round back. A nested
 * fighter whose carrier is gone docks at the player's ship and is
 * credited to nothing: never to the player's own bay, and a carrier that
 * docked comes back out with a full bay anyway (docking replenishes, see
 * fighterHome's section).
 *
 * THE BAY RELOADS FROM THE DOCK. MEASURED (reference "Bay fighters out of
 * ammo (bayammo)", backlog follow-up, 2026-11-30): the player's dry
 * Anaconda, docked, could not be launched again until the bay's Reload
 * later, however long before it had been launched (launch taps every
 * 0.65 s from the dock: the stock Anaconda Bay, Reload 70 frames = 2.33 s,
 * refused taps up to 2.18 s after the dock frame and took them from 2.16 s,
 * 66 docks; the same bay at Reload 150 = 5 s refused up to 4.87 s and took
 * them from 4.95 s, 25 docks; a tap's launch shows 0.04-0.21 s later). So
 * the credited bay's reload clock restarts at the dock, here. GUESS for an
 * NPC carrier (the same weapon rule; whether it relaunches at all is
 * open, escort_command_plugin's out-of-ammo note).
 *
 * Deterministic: synced components and the tick's clock; the reload clock
 * is the carrier's WeaponsComponent local state, which rollback snapshots
 * clone and the wire carries (snapshot_policies).
 *
 * Also the board of the player's OWN disabled fighter (boarding_plugin's
 * BoardingGateSystem, disfighter): the original picks it up into the bay.
 */
export function dockFighter(entity: Entity, uuid: string, home: string,
    entities: EntityMap, gameData: SimulationGameDataInterface,
    emit: EmitFunction, now: number) {
    const source = entity.components.get(SourceComponent);
    const bayFighter = entity.components.get(BayFighterComponent);
    const carrier = entities.get(home);
    if (bayFighter && carrier && home === source
        && refundFighterToBay(carrier, bayFighter.bayWeaponId, gameData,
            bayFighter.ammoOutfit)) {
        const reloadClock = carrier.components.get(WeaponsComponent)
            ?.get(bayFighter.bayWeaponId);
        if (reloadClock) {
            reloadClock.lastFired = now;
        }
    }
    entities.delete(uuid);
    // Tell the display this deletion was a docking (issue #258): an event
    // touches no simulation state and draws no PRNG.
    emit(FighterDockedEvent, { carrier: home }, [uuid]);
}

const CollectableEscortAI = new System({
    name: 'CollectableEscortAI',
    events: [CollisionEvent],
    args: [CollisionEvent, Entities, UUID, SimulationGameDataResource,
        CollectableEscortComponent, Emit, GetEntity, TimeResource] as const,
    step(collision, entities, uuid, gameData, _c, emit, entity, time) {
        // It docks with the ship it is flying home to: its carrier, or
        // for a nested fighter whose carrier is gone, the player's ship
        // (fighterHome). Contact with anything else is not a docking.
        // Only for a home with no sprite frame width to measure a reach
        // by: otherwise BayDockRangeSystem docks it at bayDockReach, and
        // contact alone does not (MEASURED: the original's Anaconda
        // overlapped a Shuttle-sized carrier's sprite before it docked).
        const home = fighterHome(entity, entities);
        if (home === undefined || collision.other !== home
            || (entities.get(home)?.components.get(ShipDataComponent)
                ?.spriteFrameWidth ?? 0) > 0) {
            return;
        }
        dockFighter(entity, uuid, home, entities, gameData, emit, time.time);
    },
    // #237 pins (shared: *): among the CollisionEvent handlers, after
    // beam's and before blast's. Reads the clock (the bay's reload
    // restarts at the dock): after TimeSystem.
    after: [TimeSystem, BeamCollisionSystem],
    before: [BlastCollisionSystem],
});

/**
 * How near its carrier a returning fighter docks: max(|dx|, |dy|) between
 * their centres under this many px, for a carrier whose base sprite frame
 * is `carrierFrameWidth` px wide (ShipData.spriteFrameWidth). See
 * BayDockRangeSystem for the measurement: the reach is the frame width
 * itself (a square twice the sprite's), up to BAY_DOCK_REACH_CAP.
 */
export function bayDockReach(carrierFrameWidth: number): number {
    return Math.min(carrierFrameWidth, BAY_DOCK_REACH_CAP);
}
/** The largest bayDockReach, px. MEASURED: see BayDockRangeSystem. */
export const BAY_DOCK_REACH_CAP = 145;

/**
 * A returning fighter docks when it is within bayDockReach of its home,
 * whether or not the two touch.
 *
 * MEASURED (reference "Bay fighters out of ammo (bayammo)", backlog
 * follow-up, 2026-11-30: the player's own carrier, whose centre is the
 * screen's, so the dock point reads straight off the frames; ~90 docks of
 * a dry Fed Anaconda flying home): the fighter vanished in place, at the
 * same max(|dx|, |dy|) from the carrier's centre whatever its angle of
 * approach (the circle distance scattered by up to 60 px). Its last frame
 * before the dock, by the carrier's sprite frame width W:
 *    W  24 (Shuttle art)        21-24 px, median 23 (21 docks)
 *    W 128 (Fed Carrier)       122-129, median 127 (9; bayammo's NPC ana1
 *                              carrier alike, ~135 by eye)
 *    W 144 (Leviathan art)     138-144, median 141 (26)
 *    W 184 (Aurora Carrier art) 140-152, median 148 (31)
 * Less half a frame's flight (2-3 px), the reach is W up to a cap near 145
 * (the Leviathan's ~139 is 3-5 px inside its W: within the centre and
 * centroid reading). So well off a big carrier's hull, and overlapping a
 * small one's sprite (contact alone does not dock it). NovaJS docked on
 * hull contact (66-74 px from a Fed Carrier). Like U9's landing square
 * (1.7 W capped near 212), a frame-width square with a cap.
 *
 * Runs after the move, so it reads where the ships now are.
 * Deterministic: synced positions and frame widths; fighters handled in
 * the query's order, each deletion its own; no PRNG.
 */
export const BayDockRangeSystem = new System({
    name: 'BayDockRange',
    args: [ReturnComponent, CollectableEscortComponent,
        MovementStateComponent, Optional(EscortLandingComponent), Entities,
        UUID, SimulationGameDataResource, Emit, GetEntity,
        TimeResource] as const,
    step(_return, _collectable, movement, landing, entities, uuid, gameData,
        emit, entity, time) {
        if (landing) {
            // Landing with the player wins over the bay (ReturnAI).
            return;
        }
        const home = fighterHome(entity, entities);
        if (home === undefined) {
            return;
        }
        const homeEntity = entities.get(home);
        const homeMovement = homeEntity?.components.get(MovementStateComponent);
        if (!homeMovement) {
            return;
        }
        const reach = bayDockReach(homeEntity!.components
            .get(ShipDataComponent)?.spriteFrameWidth ?? 0);
        const dx = Math.abs(movement.position.x - homeMovement.position.x);
        const dy = Math.abs(movement.position.y - homeMovement.position.y);
        if (Math.max(dx, dy) >= reach) {
            return;
        }
        dockFighter(entity, uuid, home, entities, gameData, emit, time.time);
    },
    // After the move (it reads where the ships now are) and before
    // anything that hits, fuses on or clears a ship this tick, so a docked
    // fighter takes no part in them (#237 pins, shared: *).
    after: [TimeSystem, MovementSystem],
    before: [UpdateHitboxHullSystem, UpdateHurtboxHullSystem,
        CollisionSystem, ProjectileProximityFuseSystem, BeamSystem,
        BeamDamageSystem, StellarAutoClearanceSystem,
        SetControlledShipSystem],
});

/**
 * An NPC carrier's fighters outlive it: one in a fight finishes it, the
 * rest (and it, once done) leave by the ordinary NPC jump-out.
 *
 * MEASURED (reference "A carrier's fighters when it dies (the hub's
 * question), wave 45"): twelve seconds after a stock Fed Carrier blew up,
 * two of its fighters were still targetable and a Fed Viper went on
 * attacking the player for 45 s more, its shield recharging. Nothing
 * like "every fighter gone in the same second". And reference "What
 * becomes of a dead carrier's fighters (CD leftover), wave 46": the ones
 * NOT fighting flew straight out, paused and jumped out 12-31 s after the
 * death (an ordinary departure; none vanished, none landed), even the
 * always-hostile carrier's fighters right beside the hostile player.
 * Was (4f3975ce): an idle orphan became an AI 3 warship with its
 * departure due, which hunted any hostile in reach first; before that,
 * every orphan departed at once, the Viper included.
 *
 * WHY SOMETHING MUST HAPPEN AT ALL: a bay fighter is steered entirely by
 * escort machinery that its carrier drives (NpcWingCommandSystem mirrors
 * the carrier's fight onto it). With the carrier gone nothing re-orders
 * it, FormationSystem has no leader to keep it on, and NpcDecisionSystem
 * / NpcSteeringSystem bail on any ship holding an EscortCommandComponent
 * (and a bay fighter has no NpcComponent to fall back to anyway): left
 * alone, it would drift forever on its last velocity.
 *
 * WHAT IT DOES:
 *  - A fighter still on an 'attack' order against a live victim KEEPS IT:
 *    nothing is touched, and EscortCommandBehaviorSystem flies the attack
 *    as before (it needs no leader for that). The fight ends when the
 *    victim is destroyed or leaves the system (the order reverts to
 *    'formation'), and the next tick lands in the case below (GUESS: the
 *    Viper was not watched past its fight; it departs like the idle ones).
 *  - Any other orphan (between victims, in formation, flying home to
 *    dock) DEPARTS AT ONCE: escort command, formation, the return-to-bay
 *    flow and its target dropped, it becomes an NPC of its carrier's
 *    government (it flies its carrier's flag already:
 *    BayWeaponEntry.fire) in mode 'depart', NpcSteeringSystem's ordinary
 *    jump-out: straight out past the no-jump zone, then the jump. A
 *    departing NPC decides nothing (NpcDecisionSystem returns on
 *    'depart', and only it engages), so it neither hunts a hostile in
 *    reach nor turns on one that shoots it. AI 3 (GUESS: the warship
 *    brain; nothing reads it while departing). No delay is added (GUESS:
 *    cd_b's first fighter lingered about 8 s by the player before its
 *    run out; the 12-31 s are the run out, the pause and the jump), and
 *    cd_b's one craft parked 1,250 px out is not modelled.
 *  - A DISABLED orphan cannot jump and stays, like any disabled ship.
 *  - No refund: with the carrier dead there is no hangar to dock in.
 *
 * DETERMINISM: no PRNG draw and no clock read here. 'depart' is set
 * explicitly, so NpcDecisionSystem returns at its `mode === 'depart'`
 * guard before its `rollDepartureTime` draw (a draw whose count depended
 * on how many carriers happened to die would shift every later draw);
 * `departAt` 0 is set as well, so nothing that clears the mode later
 * draws one either.
 *
 * PLAYER-LAUNCHED FIGHTERS ARE EXEMPT: PlayerEscortComponent is stamped
 * whenever the escort chain tops out at a player ship and is NEVER
 * cleared (that is the whole point of it — see player_escort.ts), so it
 * still marks a player's fighter after the carrier escort it flew from
 * has died. Those stay the player's: OrphanedPlayerFighterSystem (below)
 * re-parents them onto the player's ship (#430). A dead carrier escort's
 * wing is still dropped at the next carry (save_game.ts's SavedFleetOwner
 * note).
 */
export const OrphanedBayFighterSystem = new System({
    name: 'OrphanedBayFighterAI',
    args: [BayFighterComponent, SourceComponent, Entities, GetEntity,
        Optional(PlayerEscortComponent), Optional(NpcComponent),
        Optional(EscortCommandComponent)] as const,
    step(_bayFighter, source, entities, entity, playerEscort, npc,
        command) {
        if (playerEscort || npc) {
            // Not ours to retire, or already retired (idempotent: the
            // NpcComponent it gains below stops it running again).
            return;
        }
        if (entities.has(source)) {
            return; // Carrier still alive.
        }
        if (command?.command === 'attack' && command.target !== undefined) {
            const victim = entities.get(command.target);
            if (victim && !victim.components.has(ExplodingComponent)) {
                // Still fighting: it keeps its fight (wave 45's Viper).
                return;
            }
        }
        entity.components.delete(EscortCommandComponent);
        entity.components.delete(FormationComponent);
        // A wing that was flying home to dock (NpcWingCommandSystem's
        // recovery) has no hangar left: drop the return flow, or ReturnAI
        // would keep steering it at a carrier that is gone.
        entity.components.delete(ReturnComponent);
        entity.components.delete(CollectableEscortComponent);
        // Off by the ordinary jump-out, ignoring hostiles (CD wave 46).
        const target = entity.components.get(TargetComponent);
        if (target) {
            target.target = undefined;
        }
        entity.components.set(NpcComponent,
            { aiType: 3, mode: 'depart', departAt: 0 });
    },
    before: [NpcSteeringSystem],
    // #237 pin (shared: *): BayPlugin's registration order.
    after: [ReturnVulnerabilitySystem],
});

/**
 * A PLAYER'S FIGHTER WHOSE CARRIER IS GONE becomes the player's own direct
 * escort (#430).
 *
 * A fighter launched by a carrier ESCORT (or by one of the player's own
 * fighters, the nested bays above) is the player's (PlayerEscortComponent)
 * but hangs off its carrier: its formation, its OwnerComponent and its
 * marker's `parent` all name the carrier, and its orders only reach it
 * through the carrier (EscortCommandPropagationSystem). Once the carrier
 * has left the world (destroyed, or docked into the player's ship) every
 * one of those links named a ship that is not there: FormationSystem
 * dropped the formation, escortParent still answered "the carrier", so the
 * player's order keys skipped it, and with its fight over nothing steered
 * it: it flew off in a straight line for as long as the player stayed.
 *
 * So the links are re-pointed at the player, all together, as the nested-
 * bay ruling above already reads a fighter with its carrier gone: the
 * owner and the marker's parent become the player, and, unless it is
 * already flying home, it takes a formation slot on the player. Its
 * current order stands: a fight with a live victim goes on, and once it is
 * over the fighter keeps station on the player (FormationSystem) and takes
 * the player's orders directly. Ordered home it docks at the player's
 * ship, credited to nothing (fighterHome, dockFighter: no refund unless
 * home is its own carrier). SourceComponent keeps naming the dead carrier
 * for exactly that reason.
 *
 * UNMEASURED: nothing in docs/reference_experiments.md records what the
 * original does with a dead escort carrier's fighters (the wave-45 runs
 * watched an NPC carrier's, and an escort carrier whose victim outlived
 * the watch). This is the smallest change that gives them back to the
 * player; it waits on a reference run.
 *
 * Waits while the player is out of the world (EscortReattachSystem's
 * case) and while the carrier is still in it, death sequence included.
 *
 * DETERMINISM: one pass per tick on the singleton, in uuid order, as
 * EscortReattachSystem and ReturnHomeSupersededSystem do: nextFormationSlot
 * takes a max over the live formations and each re-parent writes one, so
 * two fighters orphaned on the same tick would otherwise get their slots
 * in entity-map order. Synced components only; no PRNG, no clock. The
 * replaced components are written whole (OwnerComponent's snapshot policy
 * is 'share'), never edited in place.
 */
const PlayerFightersQuery = new Query([UUID, GetEntity, BayFighterComponent,
    SourceComponent, PlayerEscortComponent] as const, 'PlayerFighters');

export const OrphanedPlayerFighterSystem = new System({
    name: 'OrphanedPlayerFighter',
    args: [PlayerFightersQuery, Entities, SingletonComponent] as const,
    step(fighters, entities) {
        const orphans = fighters.filter(([uuid, entity, , source, owned]) =>
            source !== owned.player && source !== uuid
            && !entities.has(source) && entities.has(owned.player)
            && (owned.parent !== owned.player
                || entity.components.get(OwnerComponent)?.owner
                !== owned.player))
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
        for (const [, entity, , , owned] of orphans) {
            const player = owned.player;
            entity.components.set(OwnerComponent, { owner: player });
            entity.components.set(PlayerEscortComponent,
                { ...owned, parent: player });
            if (entity.components.has(ReturnComponent)
                || entity.components.get(FormationComponent)?.leader
                === player) {
                continue;
            }
            entity.components.set(FormationComponent, {
                leader: player,
                slot: nextFormationSlot(formationsIn(entities), player),
            });
        }
    },
    // #237 pins (shared: *): in OrphanedBayFighterSystem's place, just
    // ahead of it, so it inherits that system's order against everything
    // else (EscortCommandPropagationSystem, NpcSteeringSystem, the jump
    // and NPC brains). The two never touch the same fighter
    // (OrphanedBayFighterSystem skips PlayerEscort-marked ones).
    after: [ReturnVulnerabilitySystem],
    before: [OrphanedBayFighterSystem],
});

/** Flips a fighter into the return-and-collect flow: fly home and be
 * scooped up within bayDockReach of the carrier (BayDockRangeSystem). Triggered by the returnToBay
 * escort command (escort_command_plugin). */
export function startReturnHome(entity: Entity) {
    entity.components.set(ReturnComponent, undefined);
    entity.components.set(CollectableEscortComponent, undefined);
    entity.components.set(CollisionHitterComponent, {
        hitTypes: new Set([`return_escorts`]),
    });
    const hitbox = entity.components.get(HitboxHullComponent);
    if (hitbox) {
        entity.components.set(HurtboxHullComponent, hitbox);
    }
}

/** Undoes {@link startReturnHome}: the fighter stops flying home and can
 * no longer be scooped up. The docking plumbing goes with it (on a ship
 * hull startReturnHome is the only thing that stamps CollisionHitter and
 * HurtboxHull; boarding_plugin's convertToEscort sheds the same set).
 * The caller puts it back on a formation station
 * (escort_command_plugin's ReturnHomeSupersededSystem). */
export function cancelReturnHome(entity: Entity) {
    entity.components.delete(ReturnComponent);
    entity.components.delete(CollectableEscortComponent);
    entity.components.delete(CollisionHitterComponent);
    entity.components.delete(HurtboxHullComponent);
}

/**
 * A returning fighter's nose is held this far (as a fraction of its top
 * speed) toward its carrier on top of its velocity error (steerHome), so
 * once the error has shrunk to nothing the nose settles on the carrier
 * rather than on floating-point residue. Fitted, the arrival's own figure
 * (npc_steering's ARRIVE_GOAL_PULL_FRACTION, not imported: the return
 * path keeps clear of the NPC steering module).
 */
export const HOME_PULL_FRACTION = 0.25;
/** A returning inertial fighter thrusts only while its nose is within
 * this many radians of where it wants it (steerHome). Fitted, the
 * arrival's cruise figure: farther off, the burn would mostly add drift. */
export const HOME_THRUST_ALIGNMENT = 0.6;

/**
 * Flies an INERTIAL bay fighter home into its carrier (`home`, `homeUuid`)
 * so that it reaches its dock instead of orbiting it.
 *
 * WHY NOT "NOSE ON THE CARRIER, FULL THRUST": that is a central force. A
 * fighter with any velocity across the line home keeps it, and thrusting
 * at the carrier only bends it round: at the speed cap the path settles
 * into a circle of radius speed^2 / acceleration, which for every stock
 * inertial fighter is 330-440 px (Fed Viper 236 px/s, 153 px/s^2: 365 px;
 * Firebird 352; Manta 364), far outside any carrier's hull. A fighter
 * ordered home mid-turn, or sent back after a pass, circled its carrier
 * for good (Matthew's screenshot, 2026-11-28: an Aurora Carrier's wing
 * "orbiting instead"; measured headless: crossing 150 px out at top
 * speed, never closer than 136-149 px in 40 s, carrier still or under
 * way). The original's fighters fly back and vanish into the carrier
 * within about 5-10 s (reference "The escort carrier's `d`", see
 * EscortCommandPropagationSystem).
 *
 * WHAT IT DOES INSTEAD: the velocity it wants is the CARRIER's velocity
 * plus as much speed straight at the carrier as its cap leaves (so it
 * leads a carrier under way rather than chasing where it was), and it
 * burns along the error between that and its own velocity, which cancels
 * the drift across the line home (the arrival's #316 cure, npc_steering's
 * steerArrive). It never slows down: it docks on crossing the carrier's
 * dock reach (BayDockRangeSystem), at any speed. On course the error
 * is a sliver whose direction is noise, so the nose is pulled toward the
 * carrier as well (HOME_PULL_FRACTION); it thrusts only while roughly
 * aligned (HOME_THRUST_ALIGNMENT).
 *
 * Deterministic: reads only synced movement state and effective physics;
 * no PRNG, no clock (MovementSystem integrates).
 */
export function steerHome(movement: MovementState,
    physics: Pick<MovementPhysics, 'maxVelocity'>, home: MovementState,
    homeUuid: string) {
    movement.turnBack = false;
    const toHome = home.position.subtract(movement.position);
    const distance = toHome.length;
    const topSpeed = physics.maxVelocity;
    if (!(distance > 1e-9) || !(topSpeed > 0)) {
        movement.turnTo = homeUuid;
        movement.accelerating = 1;
        return;
    }
    const direction = toHome.normalize();
    const homeVelocity = Vector.fromVectorLike(home.velocity);
    // The closing speed s that puts |homeVelocity + direction * s| on the
    // fighter's cap: the positive root of s^2 + 2 s (v.d) + |v|^2 = top^2.
    // A carrier faster than the fighter leaves none: it matches what it
    // can and the pull still points it home.
    const along = homeVelocity.dot(direction);
    const discriminant = along * along - homeVelocity.lengthSquared
        + topSpeed * topSpeed;
    const closing = discriminant > 0
        ? Math.max(0, Math.sqrt(discriminant) - along) : 0;
    const desired = homeVelocity.add(direction.scale(closing));
    const error = desired.subtract(Vector.fromVectorLike(movement.velocity));
    const pull = HOME_PULL_FRACTION * topSpeed;
    const aim = error.add(direction.scale(pull));
    const heading = aim.length > pull / 2 ? aim.angle : toHome.angle;
    movement.turnTo = heading;
    const misalignment = movement.rotation.distanceTo(heading).angle;
    movement.accelerating =
        Math.abs(misalignment) < HOME_THRUST_ALIGNMENT ? 1 : 0;
}

export const ReturnAI = new System({
    name: 'ReturnToBase',
    args: [OwnerComponent, MovementStateComponent, ReturnComponent,
        Optional(EscortLandingComponent), Optional(MovementPhysicsComponent),
        GetEntity, Entities] as const,
    step(owner, movementState, _return, landing, physics, entity, entities) {
        if (landing) {
            // Landing with the player wins over flying home to the bay
            // (player_escort_plugin steers this ship).
            return;
        }
        // Home is the CARRIER (fighterHome), not the owner: a fighter
        // launched from a fighter's bay is owned by the player (the
        // launching fighter's own owner), and steering at the owner sent
        // both levels of a nested wing at the player's ship on "return
        // to ship" (Matthew's report, 2026-11-27). The owner stays the
        // fallback when no home is in the world, as before.
        const homeUuid = fighterHome(entity, entities) ?? owner.owner;
        const home = entities.get(homeUuid)?.components
            .get(MovementStateComponent);
        if (home && physics
            && physics.movementType !== MovementType.INERTIALESS) {
            steerHome(movementState, physics, home, homeUuid);
            return;
        }
        // An INERTIALESS fighter (or one with nothing to read) holds its
        // nose on the carrier at full thrust: its velocity follows the
        // nose, so the range only closes and it rams home (pinned in
        // inertialess_steering_test's "Inertialess bay fighters").
        movementState.turnBack = false;
        movementState.turnTo = homeUuid;
        movementState.accelerating = 1;
    },
    // #237 pins: after TargetPlugin's index provider (the pair no longer
    // shares state — the provider declares its write with SetComponent
    // now — but the edge carries the transitive order); before
    // ReturnVulnerabilitySystem (shared: *). First of BayPlugin's
    // systems. Reading the entity map for fighterHome shares `*` with
    // BeamPlugin's reset and TargetPlugin's drops, so it is pinned after
    // them, as ReturnVulnerabilitySystem already is (neither touches what
    // fighterHome reads, so the order changes nothing).
    after: [TargetIndexProvider, BeamResetSystem, DropExplodingTargetSystem],
    before: [ReturnVulnerabilitySystem],
});

export const BayPlugin: Plugin = {
    name: 'BayPlugin',
    build(world) {
        const weaponConstructors = world.resources.get(WeaponConstructors);
        if (!weaponConstructors) {
            throw new Error('Expected WeaponConstructors to exist');
        }
        weaponConstructors.set('BayWeaponData', BayWeaponEntry);
        // Escort state is simulation state: unregistered, it is
        // invisible to desync hashes, silently dropped by rollback
        // snapshots (each peer's rollbacks then disagree about which
        // escorts can return), and lost from resync baselines
        // (escorts that can never return home).
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(ReturnComponent, markerType);
        serializer?.addComponent(CollectableEscortComponent, markerType);
        serializer?.addComponent(ReturnWhenTargetRemovedComponent, markerType);
        // The docking notice crosses the bridge to the display (issue
        // #258); it never rides the room wire.
        serializer?.addEvent(FighterDockedEvent, FighterDockedType);

        // Which bay a fighter came from is simulation state (docking
        // refunds ammo to that bay) AND display-world state (the
        // outfitter counts deployed fighters against buy caps). Going
        // through the delta maker registers it with the serializer too,
        // so it survives rollback snapshots, desync hashes, resync
        // baselines, and the display bridge — which drops components
        // the serializer doesn't know (SimulationBridgeHost.snapshot).
        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected delta maker resource to exist');
        }
        world.addComponent(BayFighterComponent);
        deltaMaker.addComponent(BayFighterComponent, {
            componentType: BayFighter,
        });

        registerConditionalDeriver(world, {
            name: 'ReturningFighterHurtboxDeriver',
            apply(entity) {
                if (entity.components.has(HurtboxHullComponent)
                    || !entity.components.has(CollectableEscortComponent)
                    || !entity.components.has(CollisionHitterComponent)) {
                    return false;
                }
                const hitbox = entity.components.get(HitboxHullComponent);
                if (!hitbox) {
                    return false;
                }
                entity.components.set(HurtboxHullComponent, hitbox);
                return true;
            },
        });

        world.addSystem(ReturnAI);
        world.addSystem(ReturnVulnerabilitySystem);
        world.addSystem(CollectableEscortAI);
        world.addSystem(BayDockRangeSystem);
        world.addSystem(OrphanedBayFighterSystem);
        world.addSystem(OrphanedPlayerFighterSystem);
        world.addSystem(BayLaunchBrakeSystem);
    }
}
