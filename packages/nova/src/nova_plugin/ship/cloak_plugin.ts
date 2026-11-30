import * as t from 'io-ts';
import { CloakData, getDefaultCloakData } from 'novadatainterface/cloak_data';
import { CloakScannerData, getDefaultCloakScannerData } from 'novadatainterface/cloak_scanner_data';
import { Emit, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { DeltaResource } from 'nova_ecs/plugins/delta_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { registerEntityDeriver } from '../core/index.js';
import { SimulationGameDataResource } from '../core/index.js';
import { DamagedEvent } from './death_plugin.js';
import { DisabledComponent } from './disabled_component.js';
import { FuelComponent, FuelRechargeSystem, ShieldComponent } from './health_plugin.js';
import { OutfitsState, OutfitsStateComponent } from './outfit_plugin.js';
import { ProvideFromCache } from '../core/index.js';
import { ShipControlEvent, ShipControlStateComponent } from '../player/index.js';
import { PlayerSoundEvent } from '../core/index.js';

// The stock Nova cloak sounds (snd resources in the Nova Files id space).
// Emitted on the PlayerSoundEvent channel targeted at the cloaking ship,
// so only that ship's own pilot hears them (same rule as the warp
// sounds); the display's PlayerSoundSystem does the local-player filter.
export const CLOAK_ON_SOUND = 'nova:381';  // snd 381 "Cloak On"
export const CLOAK_OFF_SOUND = 'nova:380'; // snd 380 "Cloak Off"

/**
 * A ship's cloaking capability, derived from its owned cloaking-device
 * outfits (oütf ModType 17). This is derived state, re-computed whenever
 * OutfitsStateComponent changes, exactly like WeaponsStateComponent — so
 * it is NOT snapshotted (the restore path re-derives it). See
 * novadatainterface/cloak_data.ts for the ModVal bitfield semantics.
 *
 * When a ship owns several cloaking devices we merge them conservatively:
 * boolean qualities OR together, and drain rates take the MINIMUM nonzero
 * rate (the cheapest device to run). `canCloak` is true iff at least one
 * cloak outfit is present.
 */
export interface CloakCapability extends CloakData {
    canCloak: boolean;
}

export const CloakComponent = new Component<CloakCapability>('CloakComponent');

/**
 * A ship's cloak-SCANNER capability, derived from owned cloak-scanner
 * outfits (oütf ModType 30). Like CloakComponent it is derived from
 * outfits and re-derived at restore, so it is skipped from snapshots.
 * `hasScanner` is true iff at least one scanner outfit is present.
 */
export interface CloakScannerCapability extends CloakScannerData {
    hasScanner: boolean;
}

export const CloakScannerComponent =
    new Component<CloakScannerCapability>('CloakScannerComponent');

/**
 * The live cloak toggle. This IS deterministic simulation state: it is
 * flipped by the 'cloak' control input (so every peer agrees) and must
 * survive rollback snapshots. Registered with the serializer/delta layer
 * and given an explicit snapshot policy in snapshot_policies.ts.
 */
export const CloakActiveType = t.intersection([t.type({
    active: t.boolean,
}), t.partial({
    /** Held on for a formation leader (nova npc/escort_cloak.ts): its
     * device's drain stops at ESCORT_CLOAK_DRAIN_FLOOR of the resource and
     * never drops the cloak. Reference "Escort cloaking (escortcloak)": an
     * escort draining 8 shield a second went from 100 % to 7 % in about
     * 12 s and sat there, cloaked, for 35 s more. */
    held: t.boolean,
    /** Sim time (ms) of the pilot's last toggle (CloakControlSystem, and
     * the drops by drain, hit and jump), which cloakBlocksPilot times the
     * device's engage and disengage by. Absent on NPC and escort cloaks,
     * which never need it. */
    since: t.number,
})]);
export type CloakActiveState = t.TypeOf<typeof CloakActiveType>;
/** Where a held cloak's drain stops, as a fraction of the resource's
 * maximum (one reference reading: 7 of a 100-shield hull). */
export const ESCORT_CLOAK_DRAIN_FLOOR = 0.07;
export const CloakActiveComponent =
    new Component<CloakActiveState>('CloakActiveComponent');

/**
 * Whether a ship is currently cloaked (its CloakActiveComponent, if any,
 * is active). Undefined means the ship has no cloak state and so is not
 * cloaked.
 */
export function isCloaked(active: CloakActiveState | undefined): boolean {
    return active?.active === true;
}

/**
 * How long after the pilot's `u` the cloak starts to refuse a landing, a
 * board and a hail, and how long after the decloaking `u` it still does
 * (ms). The original's device fades out over about 1.4 s and back in over
 * about 1.25 s, and those actions answer by how far the fade has gone:
 * `l` 0.30 s after cloaking LANDED (and the ship took off cloaked), 1.06
 * and 1.16 s after it said "Disengage cloaking device first."; 0.30,
 * 0.50, 0.75 and 0.85 s after decloaking it still said so, 1.24 and 1.65 s
 * after it was cleared (reference "What a cloaked player can do
 * (cloakland)", finding 2). GUESS inside those brackets: one threshold on
 * the fade, about 40 % cloaked, fits both directions (0.65 s in, 1.0 s
 * out). Weapons do not wait for it (weapon_plugin.ts, ruling #152).
 *
 * Checked against the fade itself (reference "How a cloak fades
 * (cloakfade)": 1.32 s either way, starting about 0.12 s after the key):
 * the brackets allow any single threshold between 15 % and 45 % cloaked,
 * and these two sit at 40 % (in) and 33 % (out), so they stay. The
 * display's fade is display/cloak_fade.ts.
 */
export const CLOAK_ENGAGE_MS = 650;
export const CLOAK_DISENGAGE_MS = 1000;

/**
 * How long after an accepted `u` press another one is accepted (ms), timed
 * from the press that started the fade (`CloakActiveState.since`).
 * MEASURED (reference "Cloak fade `u` cutoff...", 2026-11-30), as delays
 * from the previous press: into a cloak 0.712 s was ignored and 0.750 s
 * accepted (the press just after the fade's visible half-way step), into a
 * decloak 1.425 s ignored and 1.490 s accepted (just after the fade
 * visibly finished); the cloakfade section's 0.65 s / 0.4 s / 1.17 s
 * ignored and 1.13 s accepted agree. Both presses pass through the same
 * key latency, so it cancels and the press-to-press brackets ARE the
 * cutoffs; these are their midpoints. (The write-up's 660 / 1320 ms, half
 * and all of CLOAK_FADE_MS, came from subtracting the ~0.12 s latency
 * once; 660 lies outside either reading of the cloak bracket.)
 */
export const CLOAK_TOGGLE_CLOAKING_LOCK_MS = 730;
export const CLOAK_TOGGLE_DECLOAKING_LOCK_MS = 1460;

/**
 * Whether a pilot's `u` press at sim time `now` is ignored because the
 * previous cloak or decloak fade has not yet passed its cutoff. A ship with
 * no prior toggle (`active` or `active.since` absent) or no sim clock is
 * never locked.
 */
export function cloakToggleLocked(active: CloakActiveState | undefined,
    now: number | undefined): boolean {
    if (!active || active.since === undefined || now === undefined) {
        return false;
    }
    const age = now - active.since;
    if (age < 0) {
        return false;
    }
    const lockMs = active.active
        ? CLOAK_TOGGLE_CLOAKING_LOCK_MS
        : CLOAK_TOGGLE_DECLOAKING_LOCK_MS;
    return age < lockMs;
}

/**
 * Whether the pilot's cloak stops a landing, a board or a hail at sim time
 * `now`: from CLOAK_ENGAGE_MS after it went on until CLOAK_DISENGAGE_MS
 * after it went off. A cloak with no `since` (an NPC's, an escort's, or
 * one set before the stamp existed) blocks exactly while it is on.
 */
export function cloakBlocksPilot(active: CloakActiveState | undefined,
    now: number): boolean {
    if (!active) {
        return false;
    }
    if (active.since === undefined) {
        return active.active;
    }
    const age = now - active.since;
    return active.active ? age >= CLOAK_ENGAGE_MS
        : age < CLOAK_DISENGAGE_MS;
}

/** Turns a pilot's cloak off at sim time `now` (the stamp
 * cloakBlocksPilot reads). */
export function dropCloak(active: CloakActiveState, now: number): void {
    active.active = false;
    active.since = now;
}

/**
 * Whether a target ship can be seen / targeted by an observer. Per the
 * EVN Bible a cloaked ship is untargetable unless the observer has a
 * cloak scanner with the "allow targeting of cloaked ships" bit (ModVal
 * 0x0008). Pass the observer's scanner capability (undefined = none).
 */
export function isTargetable(targetActive: CloakActiveState | undefined,
    observerScanner?: CloakScannerCapability | undefined): boolean {
    if (!isCloaked(targetActive)) {
        return true;
    }
    return observerScanner?.targetsCloaked === true;
}

/**
 * Merges every owned cloak scanner into one capability. Boolean reveal /
 * targeting bits OR together. Returns undefined only when outfit game
 * data is not yet cached (retry next step).
 */
export function deriveCloakScanner(outfits: OutfitsState,
    gameData: SimulationGameDataInterface): CloakScannerCapability | undefined {
    let merged: CloakScannerCapability = {
        ...getDefaultCloakScannerData(),
        hasScanner: false,
    };

    for (const [id, state] of outfits) {
        if (state.count <= 0) {
            continue;
        }
        const outfit = gameData.data.Outfit.getCached(id);
        if (!outfit) {
            return undefined;
        }
        const scanner = outfit.cloakScanner;
        if (!scanner.isCloakScanner) {
            continue;
        }
        merged = {
            isCloakScanner: true,
            hasScanner: true,
            revealsOnRadar: merged.revealsOnRadar || scanner.revealsOnRadar,
            revealsOnScreen: merged.revealsOnScreen || scanner.revealsOnScreen,
            targetsUntargetable:
                merged.targetsUntargetable || scanner.targetsUntargetable,
            targetsCloaked: merged.targetsCloaked || scanner.targetsCloaked,
            rawModVal: merged.rawModVal | scanner.rawModVal,
        };
    }
    return merged;
}

/**
 * Merges every owned cloaking device into a single capability. Returns a
 * non-cloak capability (canCloak: false) when the ship owns no cloak
 * outfits. Returns undefined only when outfit game data is not yet
 * cached (retry next step), matching the ProvideFromCache contract.
 */
export function deriveCloak(outfits: OutfitsState,
    gameData: SimulationGameDataInterface): CloakCapability | undefined {
    let merged: CloakCapability = {
        ...getDefaultCloakData(),
        canCloak: false,
    };

    for (const [id, state] of outfits) {
        if (state.count <= 0) {
            continue;
        }
        const outfit = gameData.data.Outfit.getCached(id);
        if (!outfit) {
            // Not loaded yet; retry next step.
            return undefined;
        }
        const cloak = outfit.cloak;
        if (!cloak.isCloak) {
            continue;
        }

        merged = {
            isCloak: true,
            canCloak: true,
            // Boolean qualities OR across devices.
            fasterFading: merged.fasterFading || cloak.fasterFading,
            hidesFromRadar: merged.hidesFromRadar || cloak.hidesFromRadar,
            dropsShieldsOnActivate:
                merged.dropsShieldsOnActivate || cloak.dropsShieldsOnActivate,
            deactivatesWhenHit:
                merged.deactivatesWhenHit || cloak.deactivatesWhenHit,
            areaCloak: merged.areaCloak || cloak.areaCloak,
            // Cheapest device wins: minimum nonzero drain.
            fuelPerSecond: minNonzero(merged.fuelPerSecond, cloak.fuelPerSecond),
            shieldPerSecond:
                minNonzero(merged.shieldPerSecond, cloak.shieldPerSecond),
            rawModVal: merged.rawModVal | cloak.rawModVal,
        };
    }

    return merged;
}

function minNonzero(a: number, b: number): number {
    if (a === 0) return b;
    if (b === 0) return a;
    return Math.min(a, b);
}

const CloakProvider = ProvideFromCache({
    name: 'CloakProvider',
    provided: CloakComponent,
    update: [OutfitsStateComponent],
    args: [OutfitsStateComponent, SimulationGameDataResource] as const,
    factory: deriveCloak,
    // #237 pin: the pair no longer shares state (the provider declares
    // its write with SetComponent now), but the edge carries the
    // transitive order — CloakPlugin registers after HealthPlugin's
    // recharges.
    after: [FuelRechargeSystem],
});

const CloakScannerProvider = ProvideFromCache({
    name: 'CloakScannerProvider',
    provided: CloakScannerComponent,
    update: [OutfitsStateComponent],
    args: [OutfitsStateComponent, SimulationGameDataResource] as const,
    factory: deriveCloakScanner,
    // #237 pin (shared: OutfitsStateComponent, SimulationGameData).
    after: [CloakProvider],
});

/** A minimal Stat-like value the pure transition helpers operate on. */
export interface StatLike {
    current: number;
    min: number;
}
/** @deprecated Use StatLike. Kept as an alias for existing call sites. */
export type ShieldLike = StatLike;

/**
 * Pure toggle transition. Given the current active flag and capability,
 * returns the next active flag and whether shields should be dropped to
 * their floor on this transition. Returns `next === current` (no-op) when
 * the ship cannot cloak. Extracted from CloakControlSystem so the state
 * machine is unit-testable without a world.
 */
export function applyCloakToggle(current: boolean, cloak: CloakCapability): {
    next: boolean;
    dropShields: boolean;
} {
    if (!cloak.canCloak) {
        return { next: current, dropShields: false };
    }
    const next = !current;
    return {
        next,
        dropShields: next && cloak.dropsShieldsOnActivate,
    };
}

/**
 * Pure per-tick drain transition. Mutates the given shield and/or fuel
 * stats (if present) and returns the next active flag. Per the ModVal
 * bitfield, a cloak can drain shields (bits 0x0100-0x0800) and/or fuel
 * (bits 0x0010-0x0080) per second. Running either resource to its floor
 * forces a decloak. Extracted from CloakDrainSystem for testing.
 *
 * A cloak whose ModVal requests fuel drain but whose ship carries no fuel
 * stat (fuel === undefined) is treated as unable to sustain the cloak and
 * decloaks immediately — draining a resource the ship lacks fails.
 *
 * A HELD cloak (an escort's, held on for its leader: CloakActiveState
 * `held`) drains each resource only down to ESCORT_CLOAK_DRAIN_FLOOR of
 * its maximum and stays on.
 */
export function applyCloakDrain(active: boolean, cloak: CloakCapability,
    delta_s: number, shield?: StatLike & { max?: number },
    fuel?: StatLike & { max?: number }, held = false): boolean {
    if (!active) {
        return false;
    }

    if (held) {
        const drainTo = (stat: StatLike & { max?: number } | undefined,
            perSecond: number) => {
            if (!stat || perSecond <= 0) {
                return;
            }
            const floor = Math.max(stat.min,
                ESCORT_CLOAK_DRAIN_FLOOR * (stat.max ?? 0));
            if (stat.current > floor) {
                stat.current = Math.max(floor,
                    stat.current - perSecond * delta_s);
            }
        };
        drainTo(shield, cloak.shieldPerSecond);
        drainTo(fuel, cloak.fuelPerSecond);
        return active;
    }

    if (cloak.shieldPerSecond > 0 && shield) {
        shield.current -= cloak.shieldPerSecond * delta_s;
        if (shield.current <= shield.min) {
            shield.current = shield.min;
            return false;
        }
    }

    if (cloak.fuelPerSecond > 0) {
        if (!fuel) {
            // The cloak needs fuel but the ship has no fuel stat.
            return false;
        }
        fuel.current -= cloak.fuelPerSecond * delta_s;
        if (fuel.current <= fuel.min) {
            fuel.current = fuel.min;
            return false;
        }
    }

    return active;
}

/**
 * Pure decloak-on-hit transition: returns the next active flag when the
 * ship takes damage. Only cloaks with the deactivates-when-hit bit drop.
 */
export function applyDecloakOnHit(active: boolean, cloak: CloakCapability): boolean {
    if (active && cloak.deactivatesWhenHit) {
        return false;
    }
    return active;
}

/**
 * Toggles the cloak on the 'cloak' control edge. Runs on every peer's
 * ship from its own input record, so the toggle is deterministic. The
 * CloakActiveComponent is created lazily on first toggle: a ship that
 * never cloaks never carries one, and drain/decloak systems only run
 * once it exists.
 */
export const CloakControlSystem = new System({
    name: 'CloakControlSystem',
    events: [ShipControlEvent],
    args: [ShipControlStateComponent, CloakComponent,
        Optional(CloakActiveComponent), Optional(ShieldComponent),
        Optional(DisabledComponent), GetEntity, UUID, Emit,
        Optional(TimeResource)] as const,
    step(controlState, cloak, active, shield, disabled, entity, uuid, emit,
        time) {
        if (controlState.get('cloak') !== 'start') {
            return;
        }
        if (!cloak.canCloak) {
            return;
        }
        // A disabled ship's cloaking device is offline: disabling
        // force-decloaks (ShipDisableSystem), and the cloak cannot be
        // re-engaged until the ship is repaired.
        if (disabled) {
            return;
        }
        if (cloakToggleLocked(active, time?.time)) {
            return;
        }
        const current = active?.active ?? false;
        const { next, dropShields } = applyCloakToggle(current, cloak);
        const since = time?.time ?? 0;
        if (active) {
            active.active = next;
            active.since = since;
        } else {
            entity.components.set(CloakActiveComponent,
                { active: next, since });
        }
        if (dropShields && shield) {
            // Activation immediately drops shields (bit 0x0004).
            shield.current = shield.min;
        }
        if (next !== current) {
            emit(PlayerSoundEvent, {
                id: next ? CLOAK_ON_SOUND : CLOAK_OFF_SOUND,
            }, [uuid]);
        }
    },
});

/**
 * Per-tick cloak drain and resource-exhaustion decloak. While cloaked,
 * shields and/or fuel drain per the ModVal bitfield; running either to
 * its floor drops the cloak. Fuel is the FuelComponent Stat (100 units =
 * one jump) added by the fuel system.
 */
export const CloakDrainSystem = new System({
    name: 'CloakDrainSystem',
    args: [CloakActiveComponent, CloakComponent, TimeResource,
        Optional(ShieldComponent), Optional(FuelComponent),
        UUID, Emit] as const,
    step(active, cloak, time, shield, fuel, uuid, emit) {
        const was = active.active;
        active.active = applyCloakDrain(
            active.active, cloak, time.delta_s, shield, fuel,
            active.held === true);
        if (was && !active.active) {
            // Resource exhaustion dropped the cloak.
            active.since = time.time;
            emit(PlayerSoundEvent, { id: CLOAK_OFF_SOUND }, [uuid]);
        }
    },
    // Determinism rule 4: reads time.delta_s to drain the cloak's
    // resource cost, so it must run after TimeSystem produces this
    // tick's delta. CloakScannerProvider is a #237 pin: the pair no
    // longer shares state (the provider declares its write with
    // SetComponent now), but the edge carries the transitive order.
    after: [TimeSystem, CloakScannerProvider],
});

/**
 * Decloaks a ship the moment it takes damage, for cloaking devices whose
 * ModVal sets bit 0x0008 ("Cloak deactivates when ship takes damage").
 */
export const CloakDecloakOnHitSystem = new System({
    name: 'CloakDecloakOnHitSystem',
    events: [DamagedEvent],
    args: [CloakActiveComponent, CloakComponent, UUID, Emit,
        Optional(TimeResource)] as const,
    step(active, cloak, uuid, emit, time) {
        const was = active.active;
        active.active = applyDecloakOnHit(active.active, cloak);
        if (was && !active.active) {
            active.since = time?.time ?? 0;
            emit(PlayerSoundEvent, { id: CLOAK_OFF_SOUND }, [uuid]);
        }
    },
});

export const CloakPlugin: Plugin = {
    name: 'CloakPlugin',
    build(world) {
        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected delta maker resource to exist');
        }

        world.addComponent(CloakComponent);
        world.addComponent(CloakScannerComponent);
        world.addComponent(CloakActiveComponent);

        // The active toggle is deterministic sim state: sync it as a
        // delta so a peer that missed the toggle input still converges,
        // and so late joiners see cloaked ships as cloaked.
        deltaMaker.addComponent(CloakActiveComponent, {
            componentType: CloakActiveType,
        });

        // Re-derive the capabilities wherever a full entity is built
        // (staged insertion, snapshot restore) so they are available on
        // the same tick, like weapons.
        registerEntityDeriver(world, {
            name: 'CloakDeriver',
            provided: CloakComponent,
            requires: [OutfitsStateComponent],
            derive: (entity, gameData) => deriveCloak(
                entity.components.get(OutfitsStateComponent)!, gameData),
        });
        registerEntityDeriver(world, {
            name: 'CloakScannerDeriver',
            provided: CloakScannerComponent,
            requires: [OutfitsStateComponent],
            derive: (entity, gameData) => deriveCloakScanner(
                entity.components.get(OutfitsStateComponent)!, gameData),
        });

        world.addSystem(CloakProvider);
        world.addSystem(CloakScannerProvider);
        world.addSystem(CloakControlSystem);
        world.addSystem(CloakDrainSystem);
        world.addSystem(CloakDecloakOnHitSystem);
    },
};
