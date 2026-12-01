import { Entity } from 'nova_ecs/entity';
import { Resource } from 'nova_ecs/resource';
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
import { CONTRABAND_BUZZ_RADIUS } from './contraband.js';
import { NpcState } from './npc_component.js';
import { Formation, offFormationBusiness } from './npc_formation.js';

/**
 * ============================================================================
 * NPC cloaking: shïp Flags2 0x0800 (flying around), 0x0100 (burst reload),
 * 0x0200 (running away)
 * ============================================================================
 *
 * EVN Bible, shïp Flags2 0x0100-0x4000: the occasions an AI ship cloaks
 * (on burst reload, when running away, when hyperspacing, when just flying
 * around, stays cloaked until close to its target, when docking, when
 * preemptively attacked). Each needs a cloaking device (oütf ModType 17)
 * aboard; the bits only say when the AI uses it.
 *
 * Reference "Wraith and NPC cloaking (wraithcloak)" (docs/
 * reference_experiments.md), stock Wraith and disc hulls with the stock
 * Wraith Cloaking Device, one bit each, beside "W1 / C1 / H1 wave 15":
 *  - 0x0800, any AI type: a ship with nothing to fight flies cloaked. The
 *    AI 1/2 traders and the AI 3 warship only APPEARED beside the port
 *    the player sat at (no entry from the screen edge) and flew off drawn
 *    for 4-7 s; the AI 4 interceptor appeared ON the player it came to
 *    buzz, stayed drawn while there and faded out leaving; the stock nasty
 *    Wraith (AI 4) came cloaked and SAT drawn around the player for
 *    minutes. Hostile 0x0800 (and 0x0800 + 0x1000) warships came in from
 *    the screen edge drawn and fought drawn.
 *  - 0x0100: the AI 3 disc with a 3-shot burst gun faded out and back in
 *    through its attack; its no-bit control stayed drawn. The stock
 *    Wraith beams (BurstCount 1, BurstReload 45 frames) make a Wraith
 *    fight flicker: the player's Tab found "No Target" all through it.
 *  - 0x0200: the AI 1 disc began to fade 0.4 s after the player's beam hit
 *    it, running off; the no-bit trader ran off drawn. (The AI 3 0x0200
 *    disc fought back and never ran, so a warship's run is a GUESS.)
 *  - 0x0400, 0x2000, 0x4000 and 0x1000's reveal distance were not seen
 *    to do anything (waves 15-18 and here): not read.
 *
 * Here:
 *  - 0x0800 (npcCloaksWhileFlying): a TRADER is cloaked travelling, parked
 *    ('dwell', NovaJS's stand-in for a landing), leaving by a gate and
 *    departing, VISIBLE for NPC_CLOAK_REVEAL_AFTER_STAY_MS after each stay;
 *    a WARSHIP or INTERCEPTOR is cloaked patrolling, leaving and on its way
 *    to a ship it buzzes ('scan'), visible within NPC_CLOAK_SCAN_REVEAL of
 *    that ship and while it sits by it. Uncloaked fighting, fleeing,
 *    boarding, mining and while it has an aggressor.
 *  - 0x0100: cloaked while one of its weapons is in its burst reload
 *    (BurstReloadingResource: the synced flag WeaponsSystem keeps).
 *  - 0x0200: cloaked in mode 'flee'.
 *  Never while disabled, nor for a player's escort under orders.
 *
 * Stock: 0x0800 hulls are the Wraith (Adult) and (Youth), shïp 168 and
 * 169, with the Wraith Cloaking Device (both also 0x0100 and 0x0200; the
 * Wraith (Child) 170 has neither a bit nor a device). As AI 2 in the
 * "Wraith (nice)" düdes 143 / 187 they travel cloaked; as AI 4 in
 * "Wraith (nasty)" 144 they now come cloaked and show on the ship they
 * buzz. 45 stock hulls carry cloak bits (Polaris and others, with their
 * Cloaking Organs).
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
    new Set(['travel', 'dwell', 'depart', 'gate']);
/** The warship (AI 3) and interceptor (AI 4) modes it covers: patrolling,
 * leaving, and an interceptor's way to a ship it buzzes ('scan'). */
const WARSHIP_FLYING_AROUND_MODES: ReadonlySet<string> =
    new Set(['patrol', 'depart', 'gate', 'scan']);
/** How close an interceptor comes to the ship it buzzes before it shows.
 * Reference "Wraith and NPC cloaking (wraithcloak)": an AI 4 0x0800 disc
 * began to fade in 15-40 px from the player it came to. GUESS: the buzz
 * radius. */
export const NPC_CLOAK_SCAN_REVEAL = CONTRABAND_BUZZ_RADIUS;

/**
 * Whether a 0x0800 NPC (see the module comment) wants its cloak on at sim
 * time `now`. `scanDistance` is how far an interceptor in mode 'scan' is
 * from the ship it is flying to (undefined: unknown, taken as far). Pure;
 * synced state only.
 */
export function npcCloaksWhileFlying(npc: NpcState, now: number,
    scanDistance?: number): boolean {
    if (npc.mode === undefined || npc.aggressor !== undefined) {
        return false;
    }
    if (npc.aiType === 3 || npc.aiType === 4) {
        if (!WARSHIP_FLYING_AROUND_MODES.has(npc.mode)) {
            return false;
        }
        if (npc.mode === 'scan') {
            // Shows once it is on the ship it came to, and while it sits
            // by it.
            const sitting = npc.scanSatOn !== undefined
                && npc.scanSatOn === npc.scanTarget;
            return !sitting && !(scanDistance !== undefined
                && scanDistance <= NPC_CLOAK_SCAN_REVEAL);
        }
        return true;
    }
    if (npc.aiType !== 1 && npc.aiType !== 2) {
        return false;
    }
    if (!FLYING_AROUND_MODES.has(npc.mode)) {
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
 * Whether one of a ship's weapons is in its BURST reload (wëap BurstCount /
 * BurstReload) at sim time `now`. The weapons' reload state belongs to the
 * combat plugin (combat/weapon_plugin.ts `inBurstReload`, which reads only
 * the synced WeaponLocalState flag, never the weapon data cache), which
 * provides this; npc/ cannot import combat/ (combat imports npc/), hence
 * the resource. Absent (a world without weapons): never.
 */
export type BurstReloading = (entity: Entity, now: number) => boolean;
export const BurstReloadingResource =
    new Resource<BurstReloading>('BurstReloading');

/** How far an interceptor in mode 'scan' is from the ship it is flying
 * to; undefined in any other mode or with that ship gone. */
function scanDistance(entity: Entity, npc: NpcState,
    getEntity?: (uuid: string) => Entity | undefined): number | undefined {
    if (npc.mode !== 'scan' || npc.scanTarget === undefined) {
        return undefined;
    }
    const here = entity.components.get(MovementStateComponent)?.position;
    const there = getEntity?.(npc.scanTarget)?.components
        .get(MovementStateComponent)?.position;
    return here && there ? here.subtract(there).length : undefined;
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
 * - Any other NPC of a 0x0800, 0x0100 or 0x0200 hull follows the module
 *   comment (npcCloaksWhileFlying, `burstReloading`, mode 'flee').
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
    getEntity?: (uuid: string) => Entity | undefined,
    burstReloading?: BurstReloading) {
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
    const aiCloak = components.get(ShipDataComponent)?.aiFlags.cloak;
    const flyingAround = aiCloak?.whenFlyingAround === true;
    const onBurstReload = aiCloak?.onBurstReload === true;
    const whenRunningAway = aiCloak?.whenRunningAway === true;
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
        if (!(flyingAround || onBurstReload || whenRunningAway)
            || components.has(EscortCommandComponent)) {
            return;
        }
        const wants = (flyingAround && npcCloaksWhileFlying(npc, now,
            scanDistance(entity, npc, getEntity)))
            // 0x0100: hidden while its weapon reloads a burst (reference:
            // the AI 3 disc with a 3-shot burst gun faded out and in
            // through its attack; its no-bit control stayed drawn).
            || (onBurstReload && burstReloading?.(entity, now) === true)
            // 0x0200: hidden while it runs (reference: the AI 1 disc
            // began to fade 0.4 s into the player's beam, running off;
            // the no-bit trader ran off drawn).
            || (whenRunningAway && npc.mode === 'flee');
        next = !disabled && wants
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
