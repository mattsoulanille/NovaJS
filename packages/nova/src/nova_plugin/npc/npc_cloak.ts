import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    ControlledByComponent, EscortCommandComponent, EscortCommandState,
} from '../player/index.js';
import {
    CloakActiveComponent, CloakCapability, CloakComponent, DisabledComponent,
    FuelComponent, isCloaked, ShieldComponent, ShipDataComponent,
} from '../ship/index.js';
import {
    escortCloakSwitchDelay, escortFollowsLeaderCloak, holdsFormation,
    stepEscortCloakSwitch,
} from './escort_cloak.js';
import { NpcState } from './npc_component.js';
import { Formation, offFormationBusiness } from './npc_formation.js';

/**
 * ============================================================================
 * NPC cloaking: "cloak when just flying around" (shïp Flags2 0x0800)
 * ============================================================================
 *
 * EVN Bible, shïp Flags2 0x0100-0x4000: the occasions an AI ship cloaks
 * (on burst reload, when running away, when hyperspacing, when just flying
 * around, stays cloaked until close to its target, when docking, when
 * preemptively attacked). Each needs a cloaking device (oütf ModType 17)
 * aboard; the bits only say when the AI uses it.
 *
 * Reference "W1 / C1 / H1 wave 15" (docs/reference_experiments.md), disc
 * hulls carrying the stock Wraith Cloaking Device, one bit each:
 *  - the AI 1 trader with 0x0800 was on screen only twice in about four
 *    minutes, each time APPEARING beside the port the player sat at (no
 *    entry from the screen edge) and flying off it to the edge, visible
 *    for 4-5 s; every other trader parked beside that port, visibly, for
 *    13-15 s;
 *  - the hostile AI 3 ships with 0x0800 + 0x1000 were VISIBLE the whole
 *    time they attacked, from the moment they came in from the screen
 *    edge: they do not fight cloaked;
 *  - 0x0400, 0x2000 and 0x4000 ships were never seen cloaked.
 * And "J wave 6" (same doc, "Cloaked targets"): an immobile AI 3 hull with
 * the stock Wraith flags (0x5F00, 0x0800 among them) was targetable until
 * the player fired on it, and cloaked within 5 s of that.
 *
 * Here, the one case measured: an AI 1 or AI 2 TRADER of a 0x0800 hull
 * that can cloak flies its planet-to-planet loop cloaked — travelling,
 * parked at a stellar ('dwell', NovaJS's stand-in for a landing) and
 * flying out to jump ('depart') — and is VISIBLE for
 * NPC_CLOAK_REVEAL_AFTER_STAY_MS after each stay ends, as it pulls away
 * from the stellar. In every other mode (fleeing, fighting, mining) and
 * while it has an aggressor it is uncloaked, and so it is while disabled.
 *
 * Warships and interceptors with 0x0800 are left alone (never cloaked by
 * this rule): the hostile ones were visible while attacking, which an
 * uncloaked NovaJS warship already is, and J wave 6's idle one was not
 * cloaked either. The other bits are not implemented. All of it is listed
 * as guesses in docs/npc_behavior_gaps.md (C1).
 *
 * Stock: the only 0x0800 hulls are the Wraith (Adult) and (Youth), shïp
 * 168 and 169, with the Wraith Cloaking Device. They fly as AI 2 in the
 * "Wraith (nice)" düdes 143 and 187, which this cloaks as they travel, and
 * as AI 4 in "Wraith (nasty)" 144, which it leaves alone.
 *
 * A device that drains fuel or shield (oütf ModVal 0x0010-0x0800) is
 * engaged only with that resource above NPC_CLOAK_RESUME_FRACTION of its
 * capacity, so a ship whose drain ran it dry (CloakDrainSystem drops the
 * cloak) does not flicker in and out as it recharges. The stock Wraith
 * device drains nothing.
 *
 * Synced state and the sim clock only; no PRNG. Writes the same
 * CloakActiveComponent the player's toggle does, so the display, targeting
 * and the NPC brains already treat the ship as cloaked.
 */

/** How long a cloaking trader stays visible after a stay at a stellar
 * ends. GUESS fitted to the two reference sightings (4-5 s from the port
 * to the screen edge). */
export const NPC_CLOAK_REVEAL_AFTER_STAY_MS = 4000;
/** A draining cloak is engaged only with its resource above this fraction
 * of capacity. GUESS (no draining device was measured). */
export const NPC_CLOAK_RESUME_FRACTION = 0.5;

/** The trader modes "just flying around" covers. */
const FLYING_AROUND_MODES: ReadonlySet<string> =
    new Set(['travel', 'dwell', 'depart']);

/**
 * Whether a 0x0800 NPC trader (see the module comment) wants its cloak on
 * at sim time `now`. Pure; synced state only.
 */
export function npcCloaksWhileFlying(npc: NpcState, now: number): boolean {
    if (npc.aiType !== 1 && npc.aiType !== 2) {
        return false;
    }
    if (npc.mode === undefined || !FLYING_AROUND_MODES.has(npc.mode)
        || npc.aggressor !== undefined) {
        return false;
    }
    // `until` is when the last stay ended (or will end, while dwelling).
    const stayEnd = npc.until;
    return npc.mode === 'dwell' || stayEnd === undefined
        || now < stayEnd || now >= stayEnd + NPC_CLOAK_REVEAL_AFTER_STAY_MS;
}

interface Drained {
    current: number;
    max: number;
}

/** Whether a cloak can be (re-)engaged without its drain running dry. */
export function cloakSustainable(cloak: CloakCapability,
    shield: Drained | undefined, fuel: Drained | undefined): boolean {
    const above = (stat: Drained | undefined) => stat !== undefined
        && stat.max > 0
        && stat.current > NPC_CLOAK_RESUME_FRACTION * stat.max;
    return (cloak.fuelPerSecond <= 0 || above(fuel))
        && (cloak.shieldPerSecond <= 0 || above(shield));
}

/**
 * Engages or drops an NPC's cloak at sim time `now`. Only ever touches NPCs
 * that carry a working cloak (CloakComponent, derived from outfits); the
 * player's own toggle (CloakControlSystem) never reaches an NPC.
 *
 * - A formation follower (`formation`: the player's escorts and NPC fleet
 *   escorts alike) cloaks with its leader while it holds formation within
 *   ESCORT_CLOAK_RANGE, after the measured delays (escort_cloak.ts). A
 *   0x0800 hull is cloaked as a follower whatever its leader does, unless
 *   it is off on business of its own (fighting, leaving). Reference
 *   "Escort cloaking (escortcloak)".
 * - Any other 0x0800 NPC follows npcCloaksWhileFlying (the module
 *   comment).
 *
 * Called by NpcSteeringSystem at the top of each tick, before any of its
 * early returns, so it runs for every NPC every tick in the steering
 * system's declared place in the order; it reads the entity, and the
 * leader through `getEntity`, as that system does. The one mode change
 * steering itself makes that matters here, travel to 'dwell', is cloaked
 * on both sides, so reading the mode before the arm runs changes nothing.
 */
export function updateNpcCloak(entity: Entity, npc: NpcState, now: number,
    formation?: Formation, escortCommand?: EscortCommandState,
    getEntity?: (uuid: string) => Entity | undefined) {
    const components = entity.components;
    const cloak = components.get(CloakComponent);
    const disabled = components.has(DisabledComponent);
    const leader = formation ? getEntity?.(formation.leader) : undefined;
    let leaderCloaked = false;
    let follows = false;
    if (formation && leader) {
        leaderCloaked = isCloaked(
            leader.components.get(CloakActiveComponent));
        const here = components.get(MovementStateComponent)?.position;
        const there = leader.components.get(MovementStateComponent)?.position;
        const distance = here && there
            ? here.subtract(there).length : Infinity;
        follows = escortFollowsLeaderCloak(leaderCloaked,
            holdsFormation(escortCommand, npc), distance);
    }
    const leaderArea =
        leader?.components.get(CloakComponent)?.areaCloak === true;
    // A player's flock (its leader is a player's ship): hired and captured
    // escorts, and a mission's escort flying in the player's formation
    // (GUESS: not measured, taken as a hired one) whether or not it holds
    // a player's order (mission escorts carry an EscortCommandComponent
    // only while ordered off: escorts/escort_command_plugin.ts standDown).
    const playersFlock = leader?.components.has(ControlledByComponent) === true
        || components.has(EscortCommandComponent);
    if (!cloak?.canCloak && formation && leader && !playersFlock) {
        // An NPC fleet escort with no device: its leader's AREA cloak
        // (oütf ModVal 0x1000) cloaks it outright (reference: the fleet of
        // an area-cloaked lead was neither seen, nor on the radar, nor
        // Tab-able; its control run with a plain cloak showed the escorts).
        delete npc.areaCloak;
        delete npc.leaderWasCloaked;
        const active = components.get(CloakActiveComponent);
        const current = isCloaked(active);
        const next = !disabled && stepEscortCloakSwitch(npc, current,
            follows && leaderArea,
            escortCloakSwitchDelay(follows && leaderArea, leaderCloaked), now);
        if (disabled) {
            delete npc.cloakSwitchAt;
        }
        if (next !== current) {
            if (active) {
                active.active = next;
            } else {
                components.set(CloakActiveComponent, { active: next });
            }
        }
        return;
    }
    if (!cloak?.canCloak) {
        // A player's escort with no device: the leader's AREA cloak only
        // catches it as the display's shimmer (escort_cloak.ts): it stays
        // uncloaked.
        // Caught only at the leader's cloak ONSET (reference: an escort
        // called back while the player stayed cloaked passed within 43 px
        // and never shimmered), and kept while it holds formation.
        const onset = leaderCloaked && npc.leaderWasCloaked !== true;
        const caught = npc.areaCloak === true || onset
            || npc.cloakSwitchAt !== undefined;
        const wantShimmer = !disabled && follows && caught && leaderArea;
        const shimmer = stepEscortCloakSwitch(npc, npc.areaCloak === true,
            wantShimmer, escortCloakSwitchDelay(wantShimmer, leaderCloaked),
            now);
        if (shimmer) {
            npc.areaCloak = true;
        } else {
            delete npc.areaCloak;
        }
        if (leaderCloaked) {
            npc.leaderWasCloaked = true;
        } else {
            delete npc.leaderWasCloaked;
        }
        return;
    }
    delete npc.areaCloak;
    delete npc.leaderWasCloaked;
    const flyingAround = components.get(ShipDataComponent)
        ?.aiFlags.cloak.whenFlyingAround === true;
    const active = components.get(CloakActiveComponent);
    const shield = components.get(ShieldComponent);
    const current = isCloaked(active);
    let next: boolean;
    if (formation && leader) {
        // A 0x0800 hull flies cloaked as an escort, in formation or held
        // (reference: from the start, through the player's decloak and
        // the hold order); never while fighting or leaving (wave 15: such
        // hulls fought uncloaked).
        const ownCloak = flyingAround && !offFormationBusiness(npc.mode)
            && !(escortCommand?.command === 'attack'
                && escortCommand.target !== undefined);
        if (disabled) {
            // ShipDisableSystem has dropped it; nothing pending survives.
            delete npc.cloakSwitchAt;
            next = false;
        } else {
            const want = follows || ownCloak;
            next = stepEscortCloakSwitch(npc, current, want,
                escortCloakSwitchDelay(want, leaderCloaked), now);
        }
    } else {
        delete npc.cloakSwitchAt;
        if (!flyingAround || components.has(EscortCommandComponent)) {
            return;
        }
        next = !disabled
            && npcCloaksWhileFlying(npc, now)
            && (current || cloakSustainable(cloak, shield,
                components.get(FuelComponent)));
    }
    // A follower's cloak is HELD for its leader: its device's drain stops
    // at a floor and never drops it (CloakActiveState `held`).
    const held = next && formation !== undefined && leader !== undefined;
    if (next === current) {
        if (active && (active.held === true) !== held) {
            if (held) {
                active.held = true;
            } else {
                delete active.held;
            }
        }
        return;
    }
    if (active) {
        active.active = next;
        if (held) {
            active.held = true;
        } else {
            delete active.held;
        }
    } else {
        components.set(CloakActiveComponent,
            held ? { active: next, held } : { active: next });
    }
    if (next && cloak.dropsShieldsOnActivate && shield) {
        // As the player's toggle: activation drops shields (0x0004).
        shield.current = shield.min;
    }
}
