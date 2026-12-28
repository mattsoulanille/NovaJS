import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';

/**
 * ============================================================================
 * Durable player-escort ownership
 * ============================================================================
 *
 * A ship's membership in the player's flock is normally read off the
 * live parent chain (FormationComponent.leader -> OwnerComponent.owner
 * -> FiringGroupComponent.group; see flock.ts). That chain is fine while
 * the player is IN the system, but it evaporates the moment the player's
 * ship entity leaves it: landing removes the player entity from the
 * simulation, jumping deletes it, and FormationSystem then drops each
 * follower's FormationComponent because the leader is gone.
 *
 * PlayerEscortComponent is the durable marker that survives that
 * absence. It is stamped by MarkPlayerEscortsSystem (player_escort_plugin)
 * whenever a ship's escort chain tops out at a player-controlled ship,
 * and it is NEVER cleared just because the player went missing — that is
 * the whole point: ownership is not lost by the player landing, taking
 * off, or jumping.
 *
 * This module holds only the component declarations so that the systems
 * that must YIELD to a landing escort (FormationSystem, the escort
 * command behavior, the bay return AI) can import them without pulling
 * in the plugin (and without an import cycle).
 */

/**
 * ============================================================================
 * The queued DEAL, as its own state
 * ============================================================================
 *
 * What the player has decided to do with an escort at the next spaceport
 * departure (spaceport/escort_deals.ts settles it as they lift off from ANY
 * spaceport, behind the pre-departure report dialog — rulings #249/#253):
 * nothing, an upgrade to a resolved class, or a sale. ONE of the three,
 * never two — Upgrade and Sell are mutually exclusive toggles (ruling
 * #249), and this codec is what makes that structural: there is no
 * encoding of "both".
 *
 *   { kind: 'none' }             nothing queued
 *   { kind: 'upgrade', toShip }  a QUEUED UPGRADE to the global ship id
 *                                `toShip`, funds permitting
 *   { kind: 'sale' }             a QUEUED SALE: the escort is sold off and
 *                                does NOT lift off with the player.
 *                                CAPTURED escorts only — a hired pilot's
 *                                hull was never the player's to sell — and
 *                                the settlement re-checks that rather than
 *                                trusting the deal.
 *
 * An upgrade's TARGET IS RESOLVED AT QUEUE TIME — it is the class's own
 * shïp UpgradeTo as of the press, stored rather than re-derived — so the
 * settlement can tell a deal that is still the deal it was struck for from
 * one whose escort has changed class some other way since. A stored target
 * that no longer matches the escort's current UpgradeTo is dropped rather
 * than honoured (see settleEscortDeals). It is NOT a price: EscUpgrdCost is
 * re-read from the escort's class when the deal settles, exactly as every
 * other escort figure is (escort_fees.ts).
 *
 * THIS IS THE ENCODED FORM, not a view over one. PlayerEscortComponent is
 * serializer-registered, so the marker's codec is what crosses the wire,
 * is hashed for desync detection, and is written into the pilot save
 * inside each escort's entity blob (save_game.ts). The deal rides it as
 * this discriminated union, which the wire's schema reflection types as an
 * Avro `kindUnion` (communication/io_ts_to_avro.ts): one branch index, plus
 * the target id for an upgrade — not an opaque blob. It replaced the
 * `pendingUpgrade` / `pendingSale` flag pair (protocol 8, save version 4 —
 * nova_plugin/pilot/save_migrations.ts rewrites an older save's markers).
 *
 * A CLOSED union, not common/open_enum.ts: the kind is not data-driven,
 * every reader switches over it exhaustively, and a deal of a kind this
 * build does not know could not be settled, so refusing it at the codec is
 * the right outcome.
 */
export const EscortDealType = t.union([
    t.type({ kind: t.literal('none') }),
    t.type({ kind: t.literal('upgrade'), toShip: t.string }),
    t.type({ kind: t.literal('sale') }),
], 'EscortDeal');
export type EscortDeal = t.TypeOf<typeof EscortDealType>;

export const PlayerEscort = t.intersection([t.type({
    /** The player ship this escort ultimately belongs to. Stable across
     * the player landing, departing, and jumping (the player's ship keeps
     * its uuid across all three). */
    player: t.string,
    /**
     * What is queued against this escort for the next spaceport
     * departure. REQUIRED, so 'none' has exactly one encoding — every
     * marker states its deal. See {@link EscortDealType}; written only
     * through `withEscortDeal` (and carried across a re-stamp by
     * `durableEscortFields`).
     */
    deal: EscortDealType,
}), t.partial({
    /**
     * The escort's IMMEDIATE leader when it was last seen attached: the
     * player for a direct escort, or a carrier escort for a fighter
     * launched from that escort's bays. Re-attachment prefers this (so a
     * carrier's wing goes back to its carrier rather than being promoted
     * to a direct escort of the player) and falls back to `player` when
     * the recorded parent is gone.
     */
    parent: t.string,
    /**
     * Whether the player's ship has been out of the world since this
     * escort was last attached — set the moment the player lands or jumps
     * away and cleared when the escort is re-attached.
     *
     * This is the lifecycle-boundary signal, and it deliberately does NOT
     * infer detachment from a missing FormationComponent: FormationSystem
     * yields (so never runs its leader-gone rule) for an escort under a
     * non-formation command, so a holdPosition escort keeps a formation
     * link pointing at a player who is not there. Without this flag such
     * an escort would silently skip the command reset on departure.
     */
    detached: t.boolean,
    /**
     * HOW this escort came to be the player's — the one thing the comm
     * dialog's management functions differ on (hail/hail_escort.png vs
     * hail/hail_captured_escort.png):
     *
     *   'hired'    a pilot engaged at the bar (spawnHiredEscorts). Draws a
     *              daily wage (escort_fees.ts's escortDailyFee) and CANNOT
     *              be sold — the player never owned the hull, so there is
     *              nothing to sell; they can only RELEASE the pilot. The
     *              original greys "Sell Escort" for exactly this reason.
     *   'captured' a hull taken by boarding (boarding_plugin's
     *              convertToEscort). Draws no wage — it is property, not an
     *              employee — and CAN be sold for its shïp EscSellValue.
     *
     * Both kinds can be UPGRADED and RELEASED.
     *
     * OPTIONAL, AND MISSING MEANS 'hired'. The field is additive on a
     * component that is already written into saves as part of a serialized
     * escort entity (save_game.ts), so every escort in an existing save
     * arrives without it. 'hired' is the conservative reading of an unknown
     * escort: it is the one that cannot be turned into cash, so a save
     * predating this field can never be mined for credits by selling a
     * fleet the game has no provenance record for. See `escortProvenance`.
     */
    provenance: t.union([t.literal('hired'), t.literal('captured')]),
    /**
     * An OWNED escort's RESTOCK TARGET: `[outfit id, count]` for every ammo
     * outfit (anything with an `ammoFor`, bay fighters included) the hull
     * had aboard the moment it became an escort, sorted by id, zero counts
     * left out. Matthew's ruling (2026-11-24): an owned escort that lands
     * with the player is rearmed back UP to what the player left aboard,
     * not to capacity (spaceport/escort_restock.ts). See
     * {@link OWNED ESCORT AMMO} below for who writes it and when it goes.
     *
     * Only 'captured' escorts carry one; a hired escort restocks to its
     * hull class's stock loadout (Matthew, 2026-11-27) and never has it.
     * OPTIONAL, AND MISSING ON A CAPTURED ESCORT
     * MEANS "NOT YET TAKEN" (a save from before the field): the first
     * restock writes the escort's current counts as its target and adds
     * nothing (escort_restock.ts), so such an escort never fills past
     * what it has. No save-version bump: the field is additive.
     */
    ammoStock: t.array(t.tuple([t.string, t.number])),
})]);
export type PlayerEscort = t.TypeOf<typeof PlayerEscort>;

/**
 * ============================================================================
 * The escort's LIFECYCLE, explicitly
 * ============================================================================
 *
 * Two durable facts about the player's relationship with an escort ride
 * the marker:
 *
 *   provenance   how the escort became the player's (escortProvenance;
 *                absent = 'hired', the reading that cannot be turned into
 *                cash);
 *   deal         what the player has decided to do with it at the next
 *                spaceport departure — {@link EscortDealType}, stored as
 *                itself.
 *
 * Every reader (escort_action.ts, the settlement in
 * spaceport/escort_deals.ts, the hail dialog's view) goes through
 * `escortDeal`, and every writer through `withEscortDeal`.
 */
export const NO_DEAL: EscortDeal = { kind: 'none' };

/**
 * The queued deal on a marker — NO_DEAL when there is no marker at all
 * (the ship is not the player's, so nothing can be queued against it).
 */
export function escortDeal(marker: PlayerEscort | undefined): EscortDeal {
    return marker?.deal ?? NO_DEAL;
}

/**
 * `marker` with its queued deal replaced by `deal` — the ONE way a deal
 * is written. Every other field is kept, and the old deal is replaced
 * whole, which is what keeps the two deal kinds exclusive: queueing either
 * one cancels the other.
 */
export function withEscortDeal(marker: PlayerEscort, deal: EscortDeal):
    PlayerEscort {
    return { ...marker, deal };
}

/** How an escort came to be the player's. See PlayerEscort.provenance. */
export type EscortProvenance = 'hired' | 'captured';

/**
 * Durable "belongs to this player" marker. Serializer-registered, so it
 * is hashed for desync detection, rides rollback snapshots, crosses the
 * wire, and — crucially — travels with the entity when a landing or a
 * jump serializes it out of the simulation and back in later.
 */
export const PlayerEscortComponent =
    new Component<PlayerEscort>('PlayerEscort');

/**
 * ============================================================================
 * ESCORT IDENTITY: one escort, at most one live copy
 * ============================================================================
 *
 * An escort's uuid is NOT its identity. Every time the client puts a
 * carried escort back into a world — a lift-off, a system entry, a flush
 * of a held or failed batch, the retry of a LOST escort (client/
 * fleet_ledger.ts) — it mints a fresh uuid (fleet_insertion.ts). So two
 * live entities with different uuids can be the same escort, and nothing
 * keyed by uuid can see it: the playtest double of 2026-11-27 (an escort
 * appeared twice; no repro).
 *
 * This is the key that can. `id` is made from the uuid the escort had the
 * first tick the simulation saw it as a player escort (newEscortIdentity),
 * stamped by EscortIdentitySystem (escorts/player_escort_plugin.ts) and
 * never rewritten after: the component is serializer-registered, so it rides
 * the entity through every carry event, roster, re-insertion record and
 * save exactly as the marker does, and the copy that comes back under a
 * fresh uuid still carries it. The same system enforces the invariant: a
 * second live copy of one identity in a world, under the same owning peer
 * (escortCopyKey), is DROPPED, on every peer on the same tick (a pure
 * function of the synced escort set).
 *
 * A separate component rather than a PlayerEscort field: the marker is
 * rebuilt at every re-parenting (MarkPlayerEscortsSystem, the carry
 * sweeps, the re-stamps in spaceport/), and the identity must survive all
 * of them untouched. Player ships are never stamped (they are not
 * escorts, even when they still wear an old marker after a hull swap).
 */
export const EscortIdentityType = t.type({ id: t.string });
export type EscortIdentity = t.TypeOf<typeof EscortIdentityType>;
export const EscortIdentityComponent =
    new Component<EscortIdentity>('EscortIdentity');

/** The escort identity `entity` carries, if it has been stamped. */
export function escortIdentityOf(entity: Entity): string | undefined {
    return entity.components.get(EscortIdentityComponent)?.id;
}

/**
 * The identity an escort first seen as `uuid` gets, at simulation frame
 * `frame` with the room's generator in state `random`.
 *
 * A v4 uuid is its own identity. An id the simulation minted
 * (core/id_factory.ts; it has a ':', which no v4 has) is not: every room of
 * a system counts from 0, so a prize of an earlier visit was once called
 * what this room calls another ship, and the two were taken for copies of
 * one (#500). Such an id gets the frame and the generator's whole state
 * behind it: `<uuid>@<frame, decimal>.<a><b><c><d>`, the four 32-bit words
 * of the state in 8 lowercase hex digits each. Both are state every peer,
 * the archive and a late joiner's baseline hold alike, and rollback
 * restores. The state comes from the room's seed, applied on tick 1, before
 * any player's ship is in. It is READ, never drawn from: a draw here would
 * move every later one.
 *
 * Rooms WITHOUT a seed of their own (NOVA_ROOM_SEED off or fixed, a world
 * with no relay) start from one state: there two visits agree only if the
 * same-numbered ship is captured on the same frame after the same draws.
 *
 * An identity stamped before this rule is the bare minted id: it is kept,
 * and no new one can equal it.
 */
export function newEscortIdentity(uuid: string, frame: number,
    random: readonly number[]): string {
    return uuid.includes(':')
        ? `${uuid}@${frame}.${random.map(word =>
            (word >>> 0).toString(16).padStart(8, '0')).join('')}`
        : uuid;
}

/** Whether `uuid` is the one the escort of `identity` was first stamped
 * under (newEscortIdentity, or a bare minted id from before it). */
export function isOriginalOf(identity: string, uuid: string): boolean {
    return identity === uuid || identity.startsWith(`${uuid}@`);
}

/**
 * What makes two live entities COPIES of one escort: the same identity
 * under the same owning peer (MultiplayerData.owner). The owner is part of
 * the key because a departed connection's fleet lingers in a room until
 * the relay's removePeer lands (seconds, for a page reload; a keepalive
 * for a half-open socket), and the next session — a new peer id — puts the
 * same escorts back from its save meanwhile. Those are not duplicates to
 * drop: the old copy is about to go with its peer, and dropping the new
 * one in its favour would lose the escort outright. Copies inserted by
 * one connection always agree (every insertion path stamps the current
 * id; a reconnect re-stamps what the client holds, client/identity.ts).
 * Undefined for an escort not yet stamped.
 */
export function escortCopyKey(entity: Entity): string | undefined {
    const identity = escortIdentityOf(entity);
    return identity === undefined ? undefined
        : `${entity.components.get(MultiplayerData)?.owner ?? ''} ${identity}`;
}

/**
 * An escort's provenance, with the documented default for escorts that
 * carry none (pre-existing saves, and any future spawn path that forgets to
 * stamp one): 'hired', the reading that cannot be sold for cash.
 *
 * Reads the durable marker rather than any live link, so the answer survives
 * a landing, a jump, and every command that drops the formation chain — the
 * same durability the rest of PlayerEscortComponent has.
 */
export function escortProvenance(escort: Entity): EscortProvenance {
    return escort.components.get(PlayerEscortComponent)?.provenance ?? 'hired';
}

/** The deal queued against this escort (NO_DEAL for an unmarked ship). */
export function escortDealOf(escort: Entity): EscortDeal {
    return escortDeal(escort.components.get(PlayerEscortComponent));
}

/**
 * The class a QUEUED upgrade would swap this escort to, or undefined when
 * none is queued. See EscortDeal — the value is the target resolved when
 * the player pressed the button, not a live re-derivation.
 */
export function pendingEscortUpgrade(escort: Entity): string | undefined {
    const deal = escortDealOf(escort);
    return deal.kind === 'upgrade' ? deal.toShip : undefined;
}

/** Whether a sale is queued for this escort. See EscortDeal. */
export function escortSaleQueued(escort: Entity): boolean {
    return escortDealOf(escort).kind === 'sale';
}

/**
 * The DURABLE FACTS on an existing ownership marker — the ones that say
 * something the live escort chain cannot, and so must survive every
 * rebuild of that marker:
 *
 *   `provenance`   how the escort was acquired (hired / captured);
 *   `deal`         what is queued for the next departure (EscortDeal);
 *   `ammoStock`    an owned escort's restock target (what the player left
 *                  aboard when it became an escort).
 *
 * All are facts about the PLAYER'S RELATIONSHIP with this ship — how
 * they got it, and what they have decided to do with it at the next
 * departure — not about which ship it is currently keeping formation on.
 * Every site that rebuilds the marker goes through this or through
 * {@link carriedEscortFields}, so none of them can quietly drop one.
 *
 * `detached` is deliberately NOT here: it is a fact about the live
 * lifecycle (the player is currently out of the world), so it belongs only
 * to the re-stamps that are not themselves a re-attachment.
 *
 * Returns a partial that is spread over the new link, so an absent field
 * stays absent rather than being written as undefined (which would change
 * the component's encoded shape, and with it the desync hash).
 */
export function durableEscortFields(existing: PlayerEscort | undefined):
    DurableEscortFields {
    return {
        ...(existing?.provenance !== undefined
            ? { provenance: existing.provenance } : {}),
        ...(existing?.ammoStock !== undefined
            ? { ammoStock: existing.ammoStock } : {}),
        deal: escortDeal(existing),
    };
}

/**
 * ============================================================================
 * OWNED ESCORT AMMO
 * ============================================================================
 *
 * An OWNED escort is one whose provenance is 'captured': a prize kept at
 * boarding ("Use As Escort", boarding_plugin's convertToEscort), a stored
 * ship sent along from the hangar (ship_storage's storedToEscort), or the
 * pilot's own hull left behind as an escort in a hangar swap
 * (swapWithEscort) or for a prize ("Use As My Ship", boarding_plugin's
 * tradePlacesWithCaptain). It is the player's ship, so when it lands with them it
 * is rearmed back up to what it had aboard when it BECAME an escort — the
 * `ammoStock` snapshot — rather than to its hull class's stock loadout, as
 * a hired pilot's ship is (Matthew's rulings, 2026-11-24 and 2026-11-27:
 * a custom escort refills to the ammo and bay quantities the player left
 * it with). The refill happens at the same lift-offs
 * as a hired escort's (escort_restock.ts), under the same free-mass gate —
 * min(snapshot, what fits) — and fuel and hull repair are the same for
 * both.
 *
 * THE SNAPSHOT'S LIFETIME. Written where the hull becomes an escort (the
 * three paths above). It rides the marker, so it is saved with the escort
 * and survives landings, jumps and the carried rosters, and every re-stamp
 * of the marker keeps it (durableEscortFields). It goes away with the
 * escort: putting it into storage or swapping into it keeps only the stored
 * record (which has no marker), so a later re-escort takes a fresh one. An
 * escort UPGRADE replaces the whole loadout with the new class's stock
 * outfits, so the settlement drops it and the next restock takes the new
 * hull's counts (spaceport/escort_deals.ts).
 */

/** Whether `escort` is the player's own hull (provenance 'captured'). */
export function isOwnedEscort(escort: Entity): boolean {
    return escortProvenance(escort) === 'captured';
}

/**
 * The ammoStock snapshot of `outfits`: every outfit `isAmmo` accepts with a
 * count above zero, as `[id, count]` sorted by id. `isAmmo` is the caller's
 * game-data lookup ("this outfit has an `ammoFor`"), synchronous so the
 * simulation (boarding) can use its staged cache.
 */
export function ammoStockOf(outfits: Iterable<[string, number]>,
    isAmmo: (id: string) => boolean): [string, number][] {
    return [...outfits]
        .filter(([id, count]) => count > 0 && isAmmo(id))
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** `marker` without its ammoStock snapshot (every other field kept). */
export function withoutAmmoStock(marker: PlayerEscort): PlayerEscort {
    const { ammoStock: _dropped, ...rest } = marker;
    return rest;
}

/**
 * What {@link durableEscortFields} returns: the deal always (it is a
 * required field — a marker with nothing queued states NO_DEAL), the rest
 * only when set.
 */
export type DurableEscortFields =
    Pick<PlayerEscort, 'deal'> & Partial<PlayerEscort>;

/**
 * {@link durableEscortFields} plus `detached` — everything an IN-PLACE
 * re-stamp of the marker must carry over.
 *
 * Used where the marker is rebuilt from a freshly walked chain while the
 * escort stays exactly where it is: MarkPlayerEscortsSystem, and the
 * pre-departure back-fill in sweepableEscorts. Such a re-stamp says
 * nothing about whether the player is present, so a `detached` flag set by
 * the player's departure has to ride through it — otherwise the escort's
 * command reset on the next re-attachment would be skipped.
 *
 * The re-insertion of a CARRIED escort (spaceport/landed_escorts) uses
 * {@link durableEscortFields} instead, because that re-stamp IS the
 * re-attachment: the flag has just served its purpose and must clear.
 */
export function carriedEscortFields(existing: PlayerEscort | undefined):
    DurableEscortFields {
    const carried = durableEscortFields(existing);
    if (existing?.detached) {
        carried.detached = true;
    }
    return carried;
}

/**
 * The player's PAYROLL: the ship-class ids of the escorts drawing a daily
 * wage from them, sorted, kept on the PLAYER's own entity.
 *
 * WHY IT LIVES ON THE PLAYER AND NOT ON THE ESCORTS. The daily wage is
 * debited by `advanceEntityDate` (spaceport/mission_session.ts), which runs
 * on the player's entity while that entity is OUT of the simulation — docked
 * at a spaceport, or mid-jump between two systems. The escorts are not
 * reachable from there: they have been serialized out to the owning client's
 * carried roster (spaceport/landed_escorts.ts) or, at a landing, are still
 * flying down to the rock. So the roster is mirrored onto the player while
 * they ARE in the world together (EscortPayrollSystem), and the mirror rides
 * the player's entity out of the world with everything else.
 *
 * A CACHE, recomputed from the live flock every step: an escort that dies,
 * is released, or is upgraded to another hull needs no bookkeeping of its own
 * — the next step's sweep simply reports a different list. That also means a
 * stale value (a save restored before the player has been stepped once) fixes
 * itself as soon as the player is in a world with their escorts.
 *
 * BAY FIGHTERS ARE NOT ON IT. A fighter launched from the player's own bays
 * is a player escort in every other sense, but it is the player's OWN outfit
 * flying — there is no pilot to pay — and charging for it would make the
 * expense flicker every time a wing launched or docked. See
 * `escortsOnPayroll` in player_escort_plugin.ts, which is the one place that
 * rule lives.
 *
 * The fee itself is spaceport/escort_fees.ts's `escortDailyFee`, taken on
 * each escort's CURRENT ship class — which is why this stores ship ids and
 * not a precomputed total.
 */
export const EscortPayrollComponent =
    new Component<string[]>('EscortPayroll');

export const EscortLanding = t.type({
    /** Entity uuid of the stellar the escort is landing on. */
    planet: t.string,
});
export type EscortLanding = t.TypeOf<typeof EscortLanding>;

/**
 * Set on a player-owned escort whose player has just landed: the escort
 * flies to the same stellar and lands too (EscortLandingSystem). While
 * this is present the escort's other brains stand down — formation
 * keeping, escort commands, the NPC steering fallback, and the bay
 * return-home AI all yield — so the approach is not fought over.
 *
 * Cleared if the escort is re-attached before it gets there (the player
 * lifted off first), which is exactly the "escort mid-flight to the
 * planet at liftoff" case: it just goes back into formation.
 */
export const EscortLandingComponent =
    new Component<EscortLanding>('EscortLanding');
