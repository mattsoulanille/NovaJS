import { Entity } from 'nova_ecs/entity';
import { clearCarriedAggressionForTransition } from '../combat/index.js';
import { clearPlunderRecord } from '../ship/index.js';
import { clearContrabandScan, NpcComponent } from '../npc/index.js';
import {
    endPlanetBribes, PlanetTargetComponent, StellarHaggleComponent,
    SystemVisitComponent,
} from '../travel/index.js';
import {
    TargetComponent, WeaponsState, WeaponsStateComponent,
} from '../ship/index.js';

/**
 * ============================================================================
 * Preparing carried entities for a FRESH WORLD
 * ============================================================================
 *
 * The player and its escorts leave a system as serialized entities and are
 * re-inserted, by the client, into a world that was built from scratch.
 * Every uuid they carry that names something OTHER than themselves was
 * minted in the world they left, and means nothing in the one they are
 * entering — or worse, means something ELSE. Until issue #32 the sim's
 * IdFactory restarted at 0 in every world, so the `npc:7` a player was
 * targeting at departure was, on arrival, whatever the seventh spawn of the
 * destination happened to be: the player dropped out of hyperspace with a
 * reticle already on a random ship. make_system.ts now prefixes every sim-
 * minted id with its system id so aliasing is impossible, and THIS gate
 * clears the references anyway, because a reticle on a ship that no longer
 * exists is still wrong.
 *
 * WHAT THE ORIGINAL DOES. Targeting does not survive a jump: the target
 * display is blank on arrival, exactly as it is on lift-off after a landing
 * (browser.ts's clearTargetsOnLanding is the landing half of the same rule).
 * The stellar selection goes with it — it named a planet of the system left.
 *
 * ON THE ESCORTS: an escort's `TargetComponent.target` and its NPC brain's
 * `aggressor` / `boardTarget` / `pacifiedFrom` are cleared when they name
 * something OUTSIDE the batch that is crossing with it. A reference INTO the
 * batch (a fighter targeting its own carrier's target is unusual, but a
 * carrier and its wing do cross together) is left for prepareCarriedEscorts
 * to remap onto the batch's fresh uuids, as it always has. The plunder
 * record is cleared with the same call the jump sweep uses
 * (clearPlunderRecord): a jump is a life-segment boundary by Matthew's
 * ruling, and a `boarder` naming the pre-save player would otherwise ride a
 * restored prize forever.
 *
 * Runs at the ONE point where the batch is final (browser.ts's enterSystem,
 * where a restored save's escorts have just been pushed onto it), together
 * with the aggression clear that already lived there. A LANDING is not a
 * fresh world and does not come through here.
 */

/** The uuid-bearing NPC-brain fields that name another ship. */
const NPC_REFERENCE_FIELDS =
    ['aggressor', 'boardTarget', 'pacifiedFrom', 'scanTarget', 'scanSatOn'] as const;

/**
 * Drops every reference on `entity` that names an entity outside `live`
 * — the set of uuids that will exist in the destination world alongside
 * it (the player and the rest of its batch, by their PRE-remap uuids).
 */
export function clearStaleReferences(entity: Entity,
    live: ReadonlySet<string>): void {
    const target = entity.components.get(TargetComponent);
    if (target?.target !== undefined && !live.has(target.target)) {
        entity.components.set(TargetComponent, { target: undefined });
    }
    const npc = entity.components.get(NpcComponent);
    if (npc) {
        let changed = false;
        const next = { ...npc };
        for (const field of NPC_REFERENCE_FIELDS) {
            const named = npc[field];
            if (named !== undefined && !live.has(named)) {
                delete next[field];
                changed = true;
            }
        }
        if (changed) {
            entity.components.set(NpcComponent, next);
        }
    }
    clearPlunderRecord(entity);
}

/**
 * The player's own targeting: both reticles go, unconditionally. Nothing
 * a player could be targeting crosses a system boundary with it — its
 * escorts do, but the reticle on one of them is not worth keeping when the
 * original blanks the display on every arrival.
 */
export function clearPlayerTargetsForTransition(player: Entity): void {
    if (player.components.has(TargetComponent)) {
        player.components.set(TargetComponent, { target: undefined });
    }
    if (player.components.has(PlanetTargetComponent)) {
        player.components.set(PlanetTargetComponent, { target: undefined });
    }
}

/**
 * The system-visit ordinal after a crossing: one more, wrapping inside the
 * safe integers (it only ever seeds a hash, so a wrap is harmless).
 */
export function nextSystemVisit(visit: number | undefined): number {
    const current = Number.isSafeInteger(visit) ? visit! : 0;
    return current >= Number.MAX_SAFE_INTEGER ? 0 : current + 1;
}

/**
 * Forgets when each of `entity`'s weapons last fired (WeaponState
 * `lastFired`): that is a time on the CLOCK OF THE WORLD LEFT, and every
 * world keeps its own — a room's simulation clock starts at zero when the
 * room does, so the system entered is usually younger than the one left.
 *
 * The bug it was (Matthew, multiplayer: a player "bought summer bloom
 * point defense, and it seems to be constantly playing the firing sound
 * for them (but not right when they first bought it). Also, when they
 * entered a system I was in, I heard the sound, too"): the Summer Bloom
 * PD beam (Advanced Vell-os Beams wëap 380) loops its sound (snd 233), and
 * the display wants a point-defense weapon's loop while `simTime -
 * lastFired` is inside its loop window (display/looping_sounds.ts). In
 * the headless reproduction its last real shot was stamped 60.4 s on
 * Sol's clock; carried into Tichel, where an observer's room read 21.3 s,
 * that difference was NEGATIVE — "inside the window" — and both clients
 * looped snd 233 with no beam until Tichel's clock passed the stamp. Then
 * the owner jumped on, alone, into an empty system (clock 0.4 s), and it
 * rang again: after every jump into a younger system, until the PD next
 * fired. No shot, no beam, just the loop.
 *
 * Nothing in the simulation reads the field (the reload clock is the
 * per-weapon local state, which is rebuilt in the new world anyway); it
 * says "a shot really left at this time", and no shot has left in a world
 * that has not started yet. Set, never mutated: the map may be shared
 * with a snapshot (snapshot_policies clones it per weapon).
 */
export function forgetShotTimesForTransition(entity: Entity): void {
    const weapons = entity.components.get(WeaponsStateComponent);
    if (!weapons) {
        return;
    }
    let changed = false;
    const next: WeaponsState = new Map();
    for (const [id, state] of weapons) {
        if (state.lastFired === undefined) {
            next.set(id, state);
            continue;
        }
        const { lastFired: _, ...rest } = state;
        next.set(id, rest);
        changed = true;
    }
    if (changed) {
        entity.components.set(WeaponsStateComponent, next);
    }
}

/**
 * THE GATE for everything crossing into a fresh world: the aggression
 * tables (aggression.ts), the player's reticles, the player's
 * scanned-this-visit marker (npc/contraband_target.ts), the player's
 * planet bribe haggles (travel/planet_plugin.ts's StellarHaggle) and
 * system-visit ordinal (its SystemVisit), every carried ship's last-shot
 * times (forgetShotTimesForTransition), and every escort's out-of-batch
 * references.
 */
export function prepareCarriedEntitiesForFreshWorld(player: Entity,
    playerUuid: string,
    escorts: Iterable<{ uuid: string, entity: Entity }>): void {
    const batch = [...escorts];
    clearCarriedAggressionForTransition(player, batch);
    clearPlayerTargetsForTransition(player);
    // A new system is a new visit: the pilot may be scanned for
    // contraband again (npc/contraband_target.ts's marker).
    clearContrabandScan(player);
    // ...and every planet's bribe haggle starts afresh: a withdrawal (or a
    // counter) lasts the system visit, landings included, and ends with the
    // crossing (reference "R7 planet bribe withdrawal, wave 29": a jump out
    // and back ended it; travel/planet_plugin.ts's StellarHaggleComponent).
    player.components.delete(StellarHaggleComponent);
    // ...and a paid planet bribe ends with the visit (reference "How long
    // an accepted planet bribe lasts (R8), wave 41"; a landing ends it
    // too, encounters/boarding_plugin.ts).
    endPlanetBribes(player);
    // ...and it is a new VISIT, by which a planet's fresh bribe refusal is
    // drawn (reference "R7 planet bribe withdrawal, wave 30": a fresh
    // refusal held through re-hails and a landing a day later; GUESS that
    // the crossing ends it like the withdrawal). Set, never mutated.
    player.components.set(SystemVisitComponent,
        nextSystemVisit(player.components.get(SystemVisitComponent)));
    forgetShotTimesForTransition(player);
    const live = new Set<string>([playerUuid, ...batch.map(e => e.uuid)]);
    for (const escort of batch) {
        clearStaleReferences(escort.entity, live);
        forgetShotTimesForTransition(escort.entity);
    }
}
