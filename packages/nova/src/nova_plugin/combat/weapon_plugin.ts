import * as t from 'io-ts';
import { AmmoType, WeaponData } from 'novadatainterface/weapon_data';
import { Emit, EmitFunction, Entities, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { DeltaResource } from 'nova_ecs/plugins/delta_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { Time, TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Provide } from 'nova_ecs/provide';
import { System } from 'nova_ecs/system';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import { mod } from '../../util/mod.js';
import { ControlledByComponent, ShipControlEvent, ShipControlStateComponent } from '../player/index.js';
import { CloakActiveComponent, isCloaked } from '../ship/index.js';
import { ExplodingComponent, ZeroArmorEvent } from '../ship/index.js';
import { IsIonizedComponent } from '../ship/index.js';
import { ShipDataComponent } from '../ship/index.js';
import { TargetComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { FoldStateComponent, foldBlocksFiring } from '../ship/index.js';
import { BurstReloadingResource } from '../npc/index.js';
import { FireResult, WeaponEntries, WeaponLocalState, WeaponsComponent } from './fire_weapon_plugin.js';
import { SimulationGameDataResource } from '../core/index.js';
import { ArmorComponent, FuelComponent } from '../ship/index.js';
import { OutfitsState, OutfitsStateComponent, OutfitWeaponProvider } from '../ship/index.js';
import { outfitsEdited } from '../ship/index.js';
import { BayFighterComponent } from '../ship/index.js';
import { JumpComponent, SelectStellarSystem } from '../travel/index.js';
import { PlatformResource } from '../core/index.js';
import { PlayerShipSelector } from '../player/index.js';
import { Stat } from '../core/index.js';
import { WeaponsState, WeaponsStateComponent, WeaponState } from '../ship/index.js';

/**
 * One frame of the original engine's 30 fps clock, in ms.
 *
 * The original's fire rate is bounded by its frame rate: a wëap is
 * checked once per frame, so Reload 0 ("30 = 1 shot/sec", EVN Bible
 * ~:3072) fires once per FRAME, not continuously. Our simulation ticks
 * at 60 Hz (SIMULATION_STEP_MS), and a reload of 0 ms compared against
 * the tick clock fired on EVERY tick — twice the original's rate for
 * every continuous beam (Polaron Cannon, Ion Cannon, Solar Lance, the
 * Vell-os beams) and the Hail Chaingun. Flooring the effective reload at
 * one frame is what keeps the sim tick rate out of fire rates.
 */
export const ORIGINAL_FRAME_MS = 1000 / 30;

/**
 * Whether a clock that has run `elapsedMs` since some event has reached
 * `intervalMs` — the reload check and the beam-lifetime check share it.
 *
 * "Reached" is judged to the NEAREST tick, not the first tick at or
 * after the interval: the comparison tolerates half a tick
 * (`delta_ms / 2`). time.time is accumulated one 1000/60 step at a time
 * in floating point, so two steps after a shot the elapsed time reads
 * 33.33333333333334 against a one-frame reload of 33.333333333333336 —
 * a strict `>=` would then wait a THIRD tick, and a one-frame weapon
 * would fire at 20 Hz instead of 30. Every real wëap interval is a
 * whole number of frames, i.e. of ticks, so "nearest tick" and "first
 * tick at or after" name the same tick for all of them; the tolerance
 * only decides the rounding-noise case. Deterministic: pure arithmetic
 * on the shared clock and the fixed step.
 *
 * The two do differ for an interval that is NOT a whole number of
 * ticks, which only a plug-in can produce: the per-mount share of a
 * reload (effectiveReload) is Reload * 2 / mounts ticks, so Reload 5 on
 * four mounts is 2.5 ticks. That is reached on tick 2 here (nearest,
 * halves rounding down) where the plain comparison would wait for tick
 * 3 — at most one tick early, and never below one frame, since the
 * share is floored at ORIGINAL_FRAME_MS before it gets here. Pinned by
 * the intervalElapsed specs in weapon_fire_rules_test.
 */
export function intervalElapsed(elapsedMs: number, intervalMs: number,
    delta_ms: number): boolean {
    return elapsedMs >= intervalMs - delta_ms / 2;
}

/**
 * The reload this weapon is currently serving, in ms, and whether it is
 * the BURST reload rather than the per-shot one.
 *
 * Per-shot: the wëap Reload, shared out across the mounts of a weapon
 * that does not fire simultaneously (three Light Blasters cycle three
 * times as fast as one), floored at one original frame (see
 * ORIGINAL_FRAME_MS — the floor is applied AFTER the share-out, since
 * the original fires at most one shot of a weapon type per frame
 * however many mounts there are).
 *
 * Burst (EVN Bible ~:3339-3349): BurstReload "is imposed when the weapon
 * has fired >= BurstCount shots" — `>=`, so a BurstCount of 4 is four
 * shots, not five. "For weapons that do not fire simultaneously, this
 * value will be multiplied by how many of this weapon the firing ship
 * has ... For weapons that fire simultaneously, this value is
 * independent of how many of the weapon the ship has": a simultaneous
 * weapon's burstCount counts VOLLEYS (WeaponsSystem bumps it once per
 * volley), so its threshold is BurstCount alone. "Ignored if BurstCount
 * is 0 or -1" — the parser clamps to 0, and 0 means no burst cycle.
 */
export function effectiveReload(weapon: WeaponData,
    localState: WeaponLocalState, state: WeaponState):
    { reloadTime: number, reloadingBurst: boolean } {
    const perShot = weapon.fireSimultaneously
        ? weapon.reload : weapon.reload / state.count;
    if (weapon.burstCount > 0) {
        const burstShots = weapon.burstCount
            * (weapon.fireSimultaneously ? 1 : state.count);
        if (localState.burstCount >= burstShots) {
            return {
                reloadTime: Math.max(weapon.burstReload, ORIGINAL_FRAME_MS),
                reloadingBurst: true,
            };
        }
    }
    return {
        reloadTime: Math.max(perShot, ORIGINAL_FRAME_MS),
        reloadingBurst: false,
    };
}

/**
 * Whether one of `entity`'s weapons is in its BURST reload: it has fired
 * its BurstCount shots and its BurstReload has not run out. For shïp
 * Flags2 0x0100 ("cloak when the weapon goes into burst reload",
 * npc/npc_cloak.ts). Reads ONLY synced state, the WeaponLocalState
 * `reloadingBurst` flag WeaponsSystem raises on the shot that completes a
 * burst and checkReloaded lowers on the tick that reload ends, so the
 * answer never depends on whether this world's weapon cache is warm (a
 * late joiner or a restored snapshot reads the same flag). Only weapons
 * still mounted (WeaponsStateComponent) count, and the local map is read
 * without creating entries (DefaultMap.get would add one, which is hashed
 * state).
 */
export function inBurstReload(entity: Entity): boolean {
    const states = entity.components.get(WeaponsStateComponent);
    const locals = entity.components.get(WeaponsComponent);
    if (!states || !locals) {
        return false;
    }
    for (const id of states.keys()) {
        if (locals.has(id) && locals.get(id).reloadingBurst) {
            return true;
        }
    }
    return false;
}

function checkReloaded(weapon: WeaponData, localState: WeaponLocalState,
    state: WeaponState, time: Time): boolean {
    const { reloadTime, reloadingBurst } =
        effectiveReload(weapon, localState, state);

    if (!intervalElapsed(time.time - localState.lastFired, reloadTime,
        time.delta_ms)) {
        // Still reloading
        return false;
    }

    if (reloadingBurst) {
        localState.burstCount = 0;
        localState.reloadingBurst = false;
    }

    return true;
}

/**
 * Whether an EXCLUSIVE weapon (wëap Flags3 0x0020) is holding the ship's
 * other weapons silent: "no other weapons on the ship can fire while
 * this weapon is firing or reloading". A weapon is firing-or-reloading
 * from the moment a shot leaves it until its reload (per-shot or burst)
 * has run — the same clock checkReloaded reads, so the lock lifts on
 * exactly the tick the exclusive weapon could fire again. A held
 * trigger that produces nothing (no target, no ammo) is not "firing";
 * nor is a weapon that has never fired (lastFired 0 is the fresh-state
 * sentinel, and time.time is past 0 by the first tick).
 */
function isExclusiveLocking(weapon: WeaponData, localState: WeaponLocalState,
    state: WeaponState, time: Time): boolean {
    if (!weapon.exclusive || localState.lastFired <= 0) {
        return false;
    }
    const { reloadTime } = effectiveReload(weapon, localState, state);
    return !intervalElapsed(time.time - localState.lastFired, reloadTime,
        time.delta_ms);
}

/**
 * The wëap Flags 0x0008 threshold: "don't fire at fast ships (ships with
 * turn rate > 30)". 30 is in shïp TurnRate units, which the parser
 * converts to rad/s at 10 = 30°/s (ShipTurnRateConversionFactor), so
 * the line falls at 90°/s.
 */
export const FAST_SHIP_TURN_RATE = Math.PI / 2;

/**
 * Counts the rounds available for a weapon that draws its ammo from the
 * supply of the weapon with global id `sourceWeapon`. Ammo outfits
 * whose data is not cached yet count as zero rounds; entities enter the
 * simulation with their game data preloaded, so that only affects
 * entities that bypassed staging.
 */
export function countAmmo(sourceWeapon: string, outfits: OutfitsState,
    gameData: SimulationGameDataInterface): number {
    let count = 0;
    for (const [id, state] of outfits) {
        if (gameData.data.Outfit.getCached(id)?.ammoFor === sourceWeapon) {
            count += state.count;
        }
    }
    return count;
}

function hasAmmo(ammoType: AmmoType, outfits: OutfitsState | undefined,
    fuel: Stat | undefined, gameData: SimulationGameDataInterface): boolean {
    if (ammoType === 'unlimited') {
        return true;
    }
    if (ammoType[0] === 'energy') {
        // A weapon with a fuel cost can't fire on insufficient fuel.
        return (fuel?.current ?? 0) >= ammoType[1];
    }
    return outfits ? countAmmo(ammoType[1], outfits, gameData) > 0 : false;
}

/**
 * Spends one round of `ammoType`. Returns the outfit whose count went down
 * (an in-place edit: the caller follows it up with outfitsEdited), or
 * undefined when no outfit count changed.
 */
function consumeAmmo(ammoType: AmmoType, outfits: OutfitsState | undefined,
    fuel: Stat | undefined, gameData: SimulationGameDataInterface)
    : string | undefined {
    if (ammoType === 'unlimited') {
        return undefined;
    }
    if (ammoType[0] === 'energy') {
        if (fuel) {
            fuel.current = Math.max(fuel.min, fuel.current - ammoType[1]);
        }
        return undefined;
    }
    if (!outfits) {
        return undefined;
    }
    // Consume from the lowest outfit id with rounds left so every peer
    // makes the same choice when multiple outfits hold this ammo.
    const id = [...outfits.keys()]
        .filter(id => gameData.data.Outfit.getCached(id)?.ammoFor === ammoType[1]
            && outfits.get(id)!.count > 0)
        .sort()[0];
    if (id !== undefined) {
        outfits.get(id)!.count--;
    }
    return id;
}

/**
 * A spent round of ammo that carries physics (the plug-in Singularity
 * Torpedo: Accel -0.36 a round) changes the ship's derived physics, and
 * consumeAmmo's in-place edit fires nothing that would re-derive them:
 * see outfitsEdited.
 */
function refreshAfterSpend(entities: ReadonlyMap<string, Entity>, uuid: string,
    gameData: SimulationGameDataInterface, spentOutfitId: string | undefined) {
    if (spentOutfitId === undefined) {
        return;
    }
    const ship = entities.get(uuid);
    if (ship) {
        outfitsEdited(ship, gameData, [[spentOutfitId, -1]], { rounds: true });
    }
}

/**
 * A bay fighter just launched for `spentOutfitId`'s round: the fighter
 * records which outfit it came out of (BayFighter.ammoOutfit), so docking
 * can put the round back there even after the carrier's entry for that
 * outfit is gone (bay_plugin's refundFighterToBay). Every peer spends the
 * same outfit (consumeAmmo's sorted choice), so every peer records the
 * same id. The component object is replaced, never edited.
 */
function noteFighterAmmo(shot: Entity, spentOutfitId: string | undefined) {
    const bay = shot.components.get(BayFighterComponent);
    if (bay === undefined || spentOutfitId === undefined) {
        return;
    }
    shot.components.set(BayFighterComponent,
        { ...bay, ammoOutfit: spentOutfitId });
}

/**
 * Kills the ship that just fired a wëap with AmmoType -999 ("Ship is
 * destroyed when weapon is fired", EVN Bible ~:3124).
 *
 * It gets the NORMAL death, not a quiet deletion: armor is driven to its
 * floor and a ZeroArmorEvent is emitted, which is exactly what a killing
 * hit does. ShipZeroArmorSystem then starts the shïp's own death
 * sequence (DeathDelay, the Explode1/Explode2 booms on the display), and
 * the DeathEvent at the end of it runs every consumer that a death
 * normally runs: ShipExplosionBlastSystem drops the hull's blast,
 * DeathAISystem removes an NPC (a bay fighter is one), PlayerDeathSystem
 * respawns a player. The Bible says only "destroyed", and destroyed is
 * what every other destroyed ship does.
 *
 * ARMOR IS ZEROED RATHER THAN ONLY SIGNALLED, and that is load-bearing:
 * ShipZeroArmorSystem ignores a ZeroArmorEvent whose subject is back at
 * full armor (armorFullyRestored — the stale-event guard that stops a
 * respawned player re-entering a death sequence). A ship destroyed by
 * its own trigger is at full armor by definition, so signalling alone
 * would be swallowed by that guard and nothing would happen at all.
 *
 * Emitting rather than attaching ExplodingComponent directly keeps this
 * on the one path deaths already take, so nothing here has to know about
 * DeathDelay, the exploding-already case, or the display.
 *
 * DETERMINISM: a component write and a targeted emit off already-synced
 * state; no PRNG, no clock beyond the shared Time the event carries.
 */
export function destroyFiringShip(emit: EmitFunction, uuid: string,
    time: Time, armor?: Stat) {
    if (armor) {
        armor.current = armor.min;
    }
    emit(ZeroArmorEvent, time, [uuid]);
}

export const WeaponsSystem = new System({
    name: 'WeaponsSystem',
    args: [WeaponsStateComponent, WeaponsComponent, TimeResource, UUID,
        WeaponEntries, Optional(OutfitsStateComponent), Optional(FuelComponent),
        SimulationGameDataResource, Optional(DisabledComponent),
        Optional(FoldStateComponent), Emit, Optional(ArmorComponent),
        Optional(ExplodingComponent), Optional(CloakActiveComponent),
        Optional(IsIonizedComponent), Optional(ControlledByComponent),
        Optional(TargetComponent), Entities, Optional(JumpComponent)] as const,
    step(weaponsState, weaponsLocalState, time, uuid, weaponEntries,
        outfits, fuel, gameData, disabled, foldState, emit, armor,
        exploding, cloakActive, ionized, controlledBy, shipTarget,
        entities, jump) {
        // A disabled ship cannot fire anything — held triggers, NPC fire
        // control, and even automatic point defense are all suspended.
        // (Safe to gate before the localState touch: DisabledComponent
        // is deterministic simulation state, identical on every peer.)
        if (disabled) {
            return;
        }
        // An asteroid miner (folding + unfoldWhenFiring) cannot fire until
        // its claws are fully unfolded. Blocks EVERY weapon slot — primary,
        // secondary (the miner's Mining Blaster is one), and point defense —
        // matching the Bible's unqualified "unfolds when firing weapons".
        // FoldStateComponent is present only on such ships, and it is
        // deterministic sim state, so gating on it is identical on every
        // peer. The firing INTENT stays set on the weapon states, so
        // FoldAdvanceSystem keeps the claws opening.
        if (foldBlocksFiring(foldState)) {
            return;
        }

        // An AI ship is any ship no peer steers: NPC traffic, hired
        // escorts, bay fighters. ControlledByComponent is synced to every
        // peer (ship_control.ts), so this reads the same everywhere —
        // unlike PlayerShipSelector, which marks only the LOCAL player's
        // ship and would call every remote player an AI.
        const isAi = controlledBy === undefined;

        // A PILOT'S WEAPONS ARE LOCKED ONCE A JUMP STARTS (reference "Jump
        // phases and fuel (U8), wave 38", finding 4: the Kit Big Blast
        // pressed 0.47 s and 2.65 s into the sequence did not fire at
        // all). Every peer-steered ship, for the whole sequence: stopping,
        // turning, the hold and the burn. The trigger INTENT is left as
        // it is (a key still held at the arrival fires there), and a
        // disable that collapses the jump drops the JumpComponent, which
        // is the end of the lock. AI ships are untouched: their fire
        // control already holds fire mid-jump (npc_fire_control.ts, the
        // escort command framework). Point defense, an automatic system
        // and not the pilot's trigger, keeps working (GUESS: not tested
        // on the original). JumpComponent is synced sim state, so this
        // reads the same on every peer.
        const jumpLocked = jump !== undefined && !isAi;

        // wëap Flags3 0x0020: an exclusive weapon mid-reload silences
        // every other weapon on the ship. Resolved once, up front, from
        // the reload clocks as they stand at the start of this tick; an
        // exclusive weapon that fires DURING this tick latches the lock
        // below for the weapons iterated after it.
        let exclusiveLock: string | undefined;
        for (const [id, state] of weaponsState) {
            const weapon = weaponEntries.getCached(id);
            if (weapon && isExclusiveLocking(weapon.data,
                weaponsLocalState.get(id), state, time)) {
                exclusiveLock = id;
                break;
            }
        }

        for (const [id, state] of weaponsState) {
            // Touch the local state before any cache-dependent guard:
            // the DefaultMap creates entries on access, entries are
            // hashed simulation state, and getCached succeeding is a
            // property of *this world's* load timing — state creation
            // gated on it diverges peers whose caches warm at
            // different ticks.
            const localState = weaponsLocalState.get(id);
            const weapon = weaponEntries.getCached(id);
            if (!weapon) {
                continue;
            }
            if (!checkReloaded(weapon.data, localState, state, time)) {
                continue;
            }

            const isPointDefense = weapon.data.guidance === 'pointDefense'
                || weapon.data.guidance === 'pointDefenseBeam';
            if (!(state.firing || isPointDefense)) {
                continue;
            }
            if (jumpLocked && !isPointDefense) {
                continue;
            }

            if (exclusiveLock !== undefined && exclusiveLock !== id) {
                continue;
            }

            // A hull that is already coming apart does not throw itself
            // away a second time. The death a self-destruct weapon starts
            // lasts the shïp's DeathDelay, and the trigger that started it
            // is usually still held (a player's key, an AI's latched
            // `firing` flag), so without this the same ship would fire
            // once per reload all the way through its own explosion.
            if (weapon.data.destroyShipWhenFiring && exploding !== undefined) {
                continue;
            }

            // wëap Seeker 0x0020 "Can't fire if ship is ionized".
            // IsIonizedComponent is the sim's own "fully ionized" verdict
            // (ionization_plugin), derived from synced stats.
            if (weapon.data.cantFireWhileIonized && ionized === true) {
                continue;
            }

            // wëap Flags2 0x0100 "AI ships won't use this weapon".
            if (weapon.data.npcCantUse && isAi) {
                continue;
            }

            // wëap Flags 0x0008 "For guided weapons, don't fire at fast
            // ships (ships with turn rate > 30)" — an AI rule per the
            // ResForge template ("AI won't fire at ships with turn rate
            // > 30"). Judged on the ship's selected target, which is
            // what fireFromEntity locks the missile onto. Reads the
            // target's ShipDataComponent, derived from synced game data.
            if (isAi && weapon.data.dontFireAtFastShips
                && weapon.data.guidance === 'guided') {
                const targetShip = shipTarget?.target === undefined ? undefined
                    : entities.get(shipTarget.target)?.components
                        .get(ShipDataComponent);
                if (targetShip
                    && targetShip.physics.turnRate > FAST_SHIP_TURN_RATE) {
                    continue;
                }
            }

            // wëap Flags3 0x0004 "Firing ship can't fire another shot of
            // this type until the previous one expires or hits
            // something": the last shot's entity still existing is the
            // whole test — a projectile is deleted when it expires or
            // hits, a beam when it runs out, a bay's "shot" (its
            // fighter) when it dies or docks. lastShot is part of the
            // snapshotted local state and entity ids are deterministic,
            // so this survives rollback.
            if (weapon.data.cantFireUntilShotExpires
                && localState.lastShot !== undefined
                && entities.has(localState.lastShot)) {
                continue;
            }

            // wëap Flags2 0x4000 "Weapon can be fired while cloaked" —
            // the per-weapon OPT-IN, so by default firing and cloaking
            // do not mix. Maintainer ruling #152, tested in the original
            // game: a weapon without the flag REFUSES to fire while the
            // ship is cloaked, and the cloak stays up — the trigger does
            // not decloak the ship, and nothing (ammo, energy, reload) is
            // spent on the refused shot. The pilot has to drop the cloak
            // first. (Only the pilot: no NPC manages a cloak yet — the AI
            // reads cloaks for targetability alone, and spawning a mïsn
            // ship pre-cloaked is a documented gap in mission_ship_spawn
            // — so a cloaked NPC with unflagged weapons would simply
            // never fire until that lands.) Point defense is the same: an
            // automatic system neither fires through the cloak nor blows
            // it. A flagged weapon fires and keeps the cloak.
            if (isCloaked(cloakActive) && !weapon.data.fireWhileCloaked) {
                continue;
            }

            // 'Only use ammo at end of burst cycle': shots after the
            // first of a burst neither require nor consume ammo.
            const ammoType = weapon.data.ammoType;
            const usesAmmo = !('oneAmmoPerBurst' in weapon.data
                && weapon.data.oneAmmoPerBurst)
                || localState.burstCount === 0;

            // What the AI chose for THIS weapon, aimed at in preference
            // to the ship's own lock (see fireFromEntity) — the lock is
            // empty on a formation escort whose turret
            // picked its own victim. Read only while the trigger is
            // held: every AI that latches `firing` writes the target in
            // the same breath, so it is fresh then, but nothing clears it
            // on cease-fire, and point defense fires with the trigger up
            // (choosing its own prey, but picking a closest-to-target
            // exit point first). A pilot's weapons aim at the ship's lock
            // alone: it is what they selected.
            const weaponTarget = isAi && state.firing
                ? state.target : undefined;

            let fired: FireResult = undefined;
            // Whether this ship's last fire call, if it made one, was
            // refused by the room's engine limits.
            let refused = false;
            if (weapon.data.fireSimultaneously) {
                for (let i = 0; i < state.count; i++) {
                    if (usesAmmo && !hasAmmo(ammoType, outfits, fuel, gameData)) {
                        break;
                    }
                    const shot = weapon.fireFromEntity(uuid, true,
                        weaponTarget);
                    refused = shot === null;
                    // No early break on a refused or targetless shot:
                    // every fireFromEntity call advances the weapon's
                    // exit-point cursor (synced WeaponState.exitIndex)
                    // and, past the aim, draws the inaccuracy roll from
                    // the seeded Random BEFORE fire() checks the shot
                    // cap. Stopping the loop early skips those, which
                    // changes every later draw whenever the cap is full
                    // (the 'original' limits rule's 128 shots, routinely).
                    if (!shot) {
                        continue;
                    }
                    if (usesAmmo) {
                        const spent = consumeAmmo(ammoType, outfits, fuel,
                            gameData);
                        refreshAfterSpend(entities, uuid, gameData, spent);
                        noteFighterAmmo(shot, spent);
                    }
                    fired = shot || fired;
                }
            } else {
                if (usesAmmo && !hasAmmo(ammoType, outfits, fuel, gameData)) {
                    continue;
                }
                fired = weapon.fireFromEntity(uuid, true,
                    weaponTarget);
                refused = fired === null;
                if (fired && usesAmmo) {
                    const spent = consumeAmmo(ammoType, outfits, fuel,
                        gameData);
                    refreshAfterSpend(entities, uuid, gameData, spent);
                    noteFighterAmmo(fired, spent);
                }
            }

            if (fired) {
                if (weapon.data.burstCount) {
                    localState.burstCount++;
                    // Synced: whether this shot began the burst reload
                    // (inBurstReload reads it, not the weapon data).
                    localState.reloadingBurst = effectiveReload(weapon.data,
                        localState, state).reloadingBurst;
                }
                localState.lastFired = time.time;
                // The last shot out of this weapon (the last of a
                // simultaneous volley), for the one-in-flight rule
                // above. Recorded for every weapon, not only flagged
                // ones: the local state's hash must not depend on a
                // getCached-era read of the flag.
                localState.lastShot = fired.uuid;
                // The same instant, in SYNCED state, so the display can
                // tell a shot that actually left the ship from a held
                // trigger that produced nothing (targetless turret, empty
                // point-defense sweep, dry ammo). Only the weapon-glow
                // overlay reads it; the reload clock above stays the
                // local copy. See WeaponState.lastFired.
                state.lastFired = time.time;

                if (weapon.data.exclusive) {
                    exclusiveLock = id;
                }

                // wëap AmmoType -999: the shot left, and it took the ship
                // with it. Returning (rather than continuing the loop)
                // means no LATER weapon of a destroyed ship fires on the
                // same tick; the shot itself is already away, which is
                // the whole point of the field.
                if (weapon.data.destroyShipWhenFiring) {
                    destroyFiringShip(emit, uuid, time, armor);
                    return;
                }
            } else if (refused && weapon.refusalReloads()) {
                // The room's engine limits refused the shot (a full
                // table), and under this rule a refused shot still costs
                // the weapon its reload, though no ammo
                // (core/engine_limits.ts refusalReloads).
                localState.lastFired = time.time;
            }
        }
    },
    // Determinism rule 4: reload/burst timing compares against time.time
    // and time.delta_s, so this must run after TimeSystem.
    after: [TimeSystem],
    // #237 pin (shared: *): WeaponPlugin registers before OutfitPlugin.
    before: [OutfitWeaponProvider],
});

type ActiveSecondary = {
    secondary: string | null /* id */,
};

export const ActiveSecondaryWeapon =
    new Component<ActiveSecondary>('ActiveSecondaryWeapon');

export const ActiveSecondaryProvider = Provide({
    name: "ActiveSecondaryProvider",
    provided: ActiveSecondaryWeapon,
    // Every controlled ship (any peer's), not just the local player:
    // this is shared simulation state.
    args: [ControlledByComponent] as const,
    factory: () => ({ secondary: null }),
});

export const ChangeSecondaryEvent = new EcsEvent<ActiveSecondary>('ChangeSecondaryEvent');
export const ActiveSecondaryType = t.type({
    secondary: t.union([t.string, t.null]),
});

registerSimulationBridgeEvent({ event: ChangeSecondaryEvent });

export const ControlPlayerWeapons = new System({
    name: 'ControlPlayerWeapons',
    events: [ShipControlEvent],
    args: [ShipControlStateComponent, WeaponsStateComponent, WeaponsComponent,
        ActiveSecondaryWeapon, Emit, UUID] as const,
    step(controlState, weaponsState, _weaponsData, activeSecondary, emit, uuid) {
        for (const [, weaponState] of weaponsState) {
            weaponState.firing = false;
        }

        // Selection is a pure function of the synced weapon state:
        // fireGroup rides in WeaponsState (set when it derives), never
        // read from getCached here — a cache-warmth-gated filter at
        // input-application time is per-world state, and cycling on it
        // selects different secondaries on different worlds.
        const secondaryWeapons = [
            undefined, // for when no weapon is selected
            ...[...weaponsState].filter(([, state]) =>
                state.fireGroup === 'secondary').map(([id]) => id)
        ];

        let secondary: WeaponState | undefined;
        let secondaryIndex = 0;
        if (activeSecondary.secondary) {
            // has-guarded: WeaponsState WAS a DefaultMap on a live
            // world, and a bare get() for a STALE active secondary (a
            // saved selection for a weapon this loadout no longer owns)
            // CREATED a phantom hashed entry. Worlds that later
            // restore hold the codec's plain Map, but a world that
            // never restores (the server's archive) kept it forever —
            // the archive-vs-everyone desync class, finally caught by
            // the archive_state instrumentation. The deriver now
            // returns a plain Map (outfit_plugin.ts, after the same
            // class recurred through the plunder ammo lookup); the
            // guard stays as documentation of intent.
            secondary = weaponsState.has(activeSecondary.secondary)
                ? weaponsState.get(activeSecondary.secondary) : undefined;
            secondaryIndex = secondaryWeapons.indexOf(activeSecondary.secondary);
        }

        let changedSecondary = false;

        if (controlState.get('resetSecondary') === 'start') {
            secondaryIndex = 0;
            changedSecondary = true;
        } else if (controlState.get('previousSecondary') === 'start') {
            secondaryIndex--;
            changedSecondary = true;
        } else if (controlState.get('nextSecondary') === 'start') {
            secondaryIndex++;
            changedSecondary = true;
        }

        secondaryIndex = mod(secondaryIndex, secondaryWeapons.length);
        activeSecondary.secondary = secondaryWeapons[secondaryIndex] ?? null;

        if (changedSecondary) {
            // Targeted at this ship: every peer simulates every
            // ship's weapon selection, and an untargeted event would
            // redraw every player's status bar with this ship's
            // choice.
            emit(ChangeSecondaryEvent, activeSecondary, [uuid]);
        }

        if (activeSecondary.secondary) {
            // Same has-guard as above: never create entries here.
            secondary = weaponsState.has(activeSecondary.secondary)
                ? weaponsState.get(activeSecondary.secondary) : undefined;
        }

        if (secondary) {
            secondary.firing = Boolean(controlState.get('fireSecondary'));
        }

        const firing = Boolean(controlState.get('firePrimary'));
        for (const [, weaponState] of weaponsState) {
            if (weaponState.fireGroup === 'primary') {
                weaponState.firing = firing;
            }
        }
    },
    // #237 pin (shared: *): among the ShipControlEvent handlers, after
    // travel's stellar selection.
    after: [SelectStellarSystem],
});

export const WeaponPlugin: Plugin = {
    name: 'WeaponPlugin',
    build(world) {
        const gameData = world.resources.get(SimulationGameDataResource);
        if (!gameData) {
            throw new Error('missing gameData');
        }

        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected delta maker resource to exist');
        }

        world.addComponent(WeaponsStateComponent);
        // shïp Flags2 0x0100 cloaking (npc/npc_cloak.ts) reads the synced
        // burst-reload flag through this.
        world.resources.set(BurstReloadingResource, inBurstReload);
        world.resources.get(SerializerResource)?.addComponent(ActiveSecondaryWeapon, ActiveSecondaryType);
        world.resources.get(SerializerResource)?.addEvent(ChangeSecondaryEvent, ActiveSecondaryType);
        world.addSystem(WeaponsSystem);
        // Every simulation runs the same systems regardless of
        // platform, or simulations of the same ships diverge.
        world.addSystem(ActiveSecondaryProvider);
        world.addSystem(ControlPlayerWeapons);
        deltaMaker.addComponent(WeaponsStateComponent, {
            componentType: WeaponsState
        });
    }
}
