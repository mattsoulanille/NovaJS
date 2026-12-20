import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import type { Cargo } from '../nova_plugin/ship/index.js';

/**
 * Ship ids of escorts hired in the bar this landing, carried on the
 * docked player entity until launch. Display-side bookkeeping only:
 * browser.ts pops this component off the entity before re-adding it
 * to the simulation and spawns each escort through the same
 * input-record addEntity path the relaunched player ship uses, so the
 * spawns are deterministic across peers.
 *
 * This component covers only escorts hired THIS landing. Escorts the
 * player already had are a different mechanism: they follow the player's
 * lifecycle (landing with them, departing with them, jumping with them)
 * through PlayerEscortComponent and the carried-escort roster — see
 * nova_plugin/escorts/player_escort_plugin.ts and landed_escorts.ts.
 *
 * PERSISTENCE. Once spawned, hired escorts are ordinary escorts: they
 * follow the player through jumps and gates (PlayerEscortComponent and
 * the sweep systems in nova_plugin/escorts/player_escort_plugin.ts) and are
 * written into the save as whole serialized entities (`escorts`, added
 * in SAVE_VERSION 2 — see save_game.ts, `SavedEscort`). Until then a hire
 * is only this component's ship id (and its hold, below), and the save
 * carries both as `pendingHires` (issue #341): the fee is out of the
 * saved credits from the moment the bar is left, so the "Departed"
 * checkpoint, and a save written between the bar and the lift-off, must
 * hold the ship it paid for. A restored pilot's hires go in at its first
 * system entry. The component is still never serialized into an insertion
 * record: the lift-off pops it first.
 */
export const PendingEscortsComponent =
    new Component<string[]>('PendingEscorts');

/**
 * THE HOLDS OF THIS LANDING'S HIRES, index-aligned with
 * PendingEscortsComponent: entry `i` is what the trade center has put
 * aboard the pilot hired as `PendingEscortsComponent[i]`. A missing entry
 * (the array is shorter, or absent altogether) is an empty hold.
 *
 * Why it exists (Matthew 2026-11-28, "After hiring an escort, its cargo
 * does not get added to my fleet's available cargo until I depart"): a
 * cargo-carrying hire's hold joins the fleet the moment it is hired, not
 * at lift-off. The hire is still only a ship id until the lift-off builds
 * its entity (client/fleet_insertion.ts), so goods bought into its hold
 * have to wait somewhere; this is where, and buildHiredEscort puts them
 * aboard the escort it builds, inside the same addEntity record.
 *
 * Same lifetime and rules as PendingEscortsComponent: docked-only, never
 * serialized (the lift-off pops both through {@link takePendingHires}
 * before the hull is encoded), carried across a hull swap with it
 * (shipyard_rules' CARRIED_COMPONENTS, mission_session's changeHeldHull),
 * and saved with it (`pendingHires`). Alignment holds because the pending list is only
 * ever APPENDED to (commitPendingEscorts) or moved WHOLE (the pops and
 * their put-backs); nothing removes a single hire. Written copy-on-write
 * ({@link setPendingHireCargo}), so a hull a rollback goes back to keeps
 * the holds it had.
 */
export const PendingEscortCargoComponent =
    new Component<Cargo[]>('PendingEscortCargo');

/** One of this landing's hires: its ship id and what is in its hold. */
export interface PendingHire {
    shipId: string;
    cargo: Cargo;
}

/**
 * This landing's committed hires on `entity`, each with its hold (a
 * fresh empty Map for one with none). Read-only view: the holds are
 * copies, so editing them changes nothing — write through
 * {@link setPendingHireCargo}.
 */
export function pendingHires(entity: Entity): PendingHire[] {
    const ids = entity.components.get(PendingEscortsComponent) ?? [];
    const holds = entity.components.get(PendingEscortCargoComponent) ?? [];
    return ids.map((shipId, index) =>
        ({ shipId, cargo: new Map(holds[index] ?? []) }));
}

/**
 * Pops this landing's hires off `entity` — both components — for the
 * insertion that spawns them (client/docking.ts, client/system_entry.ts).
 * Put back with {@link restorePendingHires} if that insertion fails.
 */
export function takePendingHires(entity: Entity): PendingHire[] {
    const hires = pendingHires(entity);
    entity.components.delete(PendingEscortsComponent);
    entity.components.delete(PendingEscortCargoComponent);
    return hires;
}

/** Puts popped hires back (the insertion that would spawn them failed). */
export function restorePendingHires(entity: Entity,
    hires: readonly PendingHire[]): void {
    if (hires.length === 0) {
        return;
    }
    entity.components.set(PendingEscortsComponent,
        hires.map(hire => hire.shipId));
    entity.components.set(PendingEscortCargoComponent,
        hires.map(hire => new Map(hire.cargo)));
}

/**
 * Writes the hold of the hire at `index` (copy-on-write: a new array, so
 * a hull that shares the old one — the one a shipyard trade left behind —
 * is untouched).
 */
export function setPendingHireCargo(entity: Entity, index: number,
    cargo: Cargo): void {
    const ids = entity.components.get(PendingEscortsComponent) ?? [];
    if (index < 0 || index >= ids.length) {
        // Unreachable while hires are only appended or moved whole (see
        // PendingEscortCargoComponent); refuse loudly rather than grow a
        // hold for a hire that is not there.
        console.warn(`No pending hire at ${index} (${ids.length} hired); `
            + 'its hold was not written.');
        return;
    }
    const holds = [...(entity.components.get(PendingEscortCargoComponent)
        ?? [])];
    while (holds.length < ids.length) {
        holds.push(new Map());
    }
    holds[index] = new Map(cargo);
    entity.components.set(PendingEscortCargoComponent, holds);
}

/**
 * Moves a landing's hires (the transaction's `hired` list, which
 * hire_escort.ts appends to) onto the entity's PendingEscortsComponent,
 * and EMPTIES the list in the same step. Run by the transaction's flush
 * (landed_transaction.ts), so the bar's Leave is what moves them.
 *
 * The emptying is the point, not a tidy-up. The escort cap
 * (hire_escort.ts's `escortsHeld`, feeding escort_cap.ts's
 * cappedEscortCount as its `pending`) counts the component; the hire
 * dialog adds the visit list on top to count the pilots hired since the
 * last commit. That sum is right only while no hire is in both places at once
 * — so the one operation that copies one into the other also clears the
 * source, and there is no way to commit that leaves a hire counted twice.
 * Returns how many were committed.
 */
export function commitPendingEscorts(entity: Entity, hired: string[]): number {
    const count = hired.length;
    if (count === 0) {
        return 0;
    }
    const pending = entity.components.get(PendingEscortsComponent) ?? [];
    entity.components.set(PendingEscortsComponent, [...pending, ...hired]);
    hired.length = 0;
    return count;
}
