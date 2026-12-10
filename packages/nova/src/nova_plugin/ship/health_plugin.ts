import * as t from 'io-ts';
import { Component } from "nova_ecs/component";
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { DeltaResource } from "nova_ecs/plugins/delta_plugin";
import { SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import { TimeResource, TimeSystem } from "nova_ecs/plugins/time_plugin";
import { System } from "nova_ecs/system";
import { DisabledComponent } from './disabled_component.js';
import { ExplodingComponent } from './exploding_component.js';
import { applyStatDelta, getStatDelta, HitboxHullProvider, PartialStat, stat, Stat } from "../core/index.js";


export const ShieldComponent = new Component<Stat>('Shield');

/**
 * How far below zero a ship's shield can be driven, as a fraction of its
 * max: a shield collapses to -5% of capacity, so it must regenerate that
 * 5% back before it absorbs damage again (DamageSystem lets a hit through
 * to the armor unless the shield is still above zero after it).
 *
 * DELIBERATE TUNING, not a Bible figure (maintainer ruling #313: "it also
 * behaves like that" in the original; the 5% itself is unmeasured). Dates
 * from the 2022 ionization commit 58a23bf8. Every ship's shield Stat —
 * ShipShieldProvider and the NPC hulk seeding — takes its floor from
 * shieldFloor so the two can never drift apart.
 */
export const SHIELD_FLOOR_FRACTION = 0.05;

/** The shield Stat's `min` for a ship whose shield capacity is `maxShield`. */
export function shieldFloor(maxShield: number): number {
    return -maxShield * SHIELD_FLOOR_FRACTION;
}

export const ArmorComponent = new Component<Stat>('Armor');
export const IonizationComponent = new Component<Stat>('Ionization');
// Fuel isn't health, but it recharges and is serialized exactly like
// the health stats (100 units = 1 hyperspace jump).
export const FuelComponent = new Component<Stat>('Fuel');
export const FUEL_PER_JUMP = 100;

// Shield, armor, and fuel ("energy") recharges are suspended while the
// ship is disabled — a disabled ship regains nothing on its own (EVN
// Bible; see disabled_component.ts). That covers inherent and
// outfit-driven regeneration alike (solar panels etc. fold into the
// Stat's recharge rate). Ionization is NOT suspended: its
// "recharge" is the deionization decay, which keeps draining.
//
// The same three are suspended while the ship is DYING (ExplodingComponent,
// its death sequence): a wreck regains nothing, whether or not it is
// disabled. Most wrecks are disabled anyway (zero armor is under every
// threshold), but a stellar's defence ship never is (#353) and used to
// regenerate through its own explosion.
const disableSuspendedStats = new Set<Component<Stat>>(
    [ShieldComponent, ArmorComponent, FuelComponent]);

// The ion charge is NOT capped at IonizeMax: every hit adds its full
// Ionization and Deionize drains the whole pile. MEASURED (reference
// "Ionization's cap and the afterburner (E6 leftovers), wave 40"): a
// Deionize-50 hull (15 a second, DEIONIZE_FRAME_RATE) was still fully ionized 150 s after
// leaving the ion gun, where a charge capped at IonizeMax 100 drains in
// under 7 s. A hull with no ion capacity (IonizeMax <= 0) is still
// clamped to [0, 0] (see ionization_plugin's ruling).
const uncappedStats = new Set<Component<Stat>>([IonizationComponent]);

function rechargeSystem(statComponent: Component<Stat>, after: System[]) {
    const isDisableSuspended = disableSuspendedStats.has(statComponent);
    const isUncapped = uncappedStats.has(statComponent);
    return new System({
        name: `${statComponent.name}Recharge`,
        args: [statComponent, TimeResource,
            Optional(DisabledComponent), Optional(ExplodingComponent)] as const,
        step(stat, time, disabled, exploding) {
            if (stat.recharge === 0 && stat.current >= stat.min && stat.current <= stat.max) {
                return;
            }
            if (isDisableSuspended && (disabled || exploding !== undefined)) {
                // No recharge, but still clamp to [min, max]: damage
                // subtraction (DamageSystem) is unbounded and normally
                // relies on this step's clamping.
                stat.step(0);
                return;
            }
            if (isUncapped && stat.max > 0) {
                stat.stepUncapped(time.delta_s);
                return;
            }
            stat.step(time.delta_s);
        },
        // Determinism rule 4: this recharge reads time.delta_s, so it must
        // run after TimeSystem has produced this tick's delta. Without the
        // edge the toposort could place it before TimeSystem after a
        // wire-baseline restore, applying the previous tick's delta and
        // diverging late joiners by one tick's worth of recharge.
        after: [TimeSystem, ...after],
    });
}

// The recharges run in this order (#237 pins; shared: DisabledComponent
// and the time resource, both read-only here). Shield's pin after
// core's HitboxHullProvider places the whole group where HealthPlugin
// registers; that pair no longer shares state (the provider declares
// its write with SetComponent now), but the edge carries the
// transitive order.
export const ShieldRechargeSystem = rechargeSystem(ShieldComponent, [HitboxHullProvider]);
export const ArmorRechargeSystem = rechargeSystem(ArmorComponent, [ShieldRechargeSystem]);
/**
 * The ionization stat's per-tick decay (floored at 0, NOT capped at
 * IonizeMax: E6, wave 40), exported so IonizedSystem (ionization_plugin)
 * can order itself BEFORE it and judge "ionized" on the raw post-hit
 * charge, before the tick's Deionize drains it.
 */
export const IonizationRechargeSystem = rechargeSystem(IonizationComponent, []);
export const FuelRechargeSystem = rechargeSystem(FuelComponent, [ArmorRechargeSystem]);

const healthStats = [
    [ShieldComponent, ShieldRechargeSystem],
    [ArmorComponent, ArmorRechargeSystem],
    [IonizationComponent, IonizationRechargeSystem],
    [FuelComponent, FuelRechargeSystem],
] as const;

export const IonizationColorComponent =
    new Component<{ color: number }>('IonizationColorComponent');

export const HealthPlugin: Plugin = {
    name: "HealthPlugin",
    build(world) {
        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected delta maker resource to exist');
        }

        for (const [healthComponent, healthRecharge] of healthStats) {
            deltaMaker.addComponent(healthComponent, {
                componentType: stat,
                deltaType: PartialStat,
                getDelta: getStatDelta,
                applyDelta: applyStatDelta,
            });

            world.addSystem(healthRecharge);
        }
        world.resources.get(SerializerResource)?.addComponent(IonizationColorComponent, t.type({
            color: t.number,
        }));
    }
}
