import * as t from 'io-ts';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Component } from 'nova_ecs/component';
import { EncodedEntity, SerializerResource, formatIoTsErrors } from 'nova_ecs/plugins/serializer_plugin';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { CargoComponent } from '../ship/index.js';
import { deriveEntityComponents, SimulationGameDataResource } from '../core/index.js';
import { addDays, PlayerNamesComponent, sanitizeShipName } from '../player/index.js';
import { ActiveMission, ActiveMissionType, CreditsComponent, GameDateComponent, MissionsComponent, MAX_ACTIVE_MISSIONS } from '../player/index.js';
import {
    ActiveRanksComponent, AggressionSuppressGovtsComponent,
    ControlBitsComponent,
} from '../ncb/index.js';
import { MissionShipComponent } from '../player/index.js';
import { NpcComponent } from '../npc/index.js';
import { outfitsEdited, OutfitsStateComponent } from '../ship/index.js';
import { addRecordIn, LegalGeographyResource } from '../reputation/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { SystemHoldComponent } from '../npc/index.js';
import { TargetComponent } from '../ship/index.js';
import { findControlledEntity } from '../player/index.js';
import { releaseAbortedMissionShips } from './mission_ship_release.js';
import {
    applyShipChange, MissionSystemMoveRequestEvent, ShipChangeType, SystemMoveType,
} from './mission_ship_change.js';

/**
 * ============================================================================
 * Accepting a mission IN FLIGHT
 * ============================================================================
 *
 * A përs ship can offer a mission when you hail it or when you board it
 * (përs Flags 0x0200, "Offer the LinkMission when boarding instead of
 * when hailing"; mïsn AvailLoc 2, "Offered from ship"). Both happen while
 * the player is FLYING, and that is the whole problem this module exists
 * to solve.
 *
 * WHY IT NEEDS A NEW INPUT KIND. Every other mission acceptance in the
 * game happens while DOCKED, where the player's ship entity is OUT of the
 * simulation and the client owns it outright: `MissionSession` mutates a
 * working copy and `commit()` writes it back, and the whole result
 * re-enters the sim later inside the liftoff `addEntity` record. In
 * flight that entity belongs to the simulation, and the display's copy is
 * a one-way mirror that the next frame overwrites — so committing a
 * session against it would change nothing, on any peer. This is that
 * path, and the in-flight refusal and abort below take it too.
 *
 * ============================================================================
 * WHERE THE TRUST BOUNDARY SITS
 * ============================================================================
 *
 * The codebase has two established and opposite disciplines for input
 * records, and a mission acceptance genuinely straddles them:
 *
 *  - `applyHail`: "the record carries intent only, never a client-chosen
 *    credit figure, so a tampered client can't grant itself a free
 *    repair." Every amount is recomputed sim-side.
 *  - `addEntity` / mission-ship spawning: "the entities are baked into
 *    the record, so the spawn is deterministic for every peer even though
 *    the owner rolled the dude table with plain randomness."
 *
 * Which discipline applies is decided by ONE question: can the simulation
 * reproduce the value? For a hail bribe it can — `shipBribePrice` is a pure
 * function of synced state — so it must. For a mission acceptance it
 * cannot, and not for want of trying: the sim has no access to mission
 * game data AT ALL (a deliberate architectural line — see
 * player_state_plugin's header and stellar_clearance.ts, "the mission
 * data lives in the spaceport's MissionUniverse and is NOT reachable from
 * the simulation"). Resolving an offer means rolling AvailRandom, picking
 * a destination stellar out of a filtered candidate list, evaluating NCB
 * expressions, and running the OnAccept set string, which can grant
 * outfits, set bits, award ranks and pay. None of that is reproducible
 * sim-side, so it is resolved on the owning client — exactly as
 * `buildMissionShipSpawns` resolves its dude rolls — and baked in.
 *
 * WHAT IS BAKED, AND WHAT THE SIM STILL ENFORCES. The record carries the
 * accept's RESULT as DELTAS rather than absolutes, which is the
 * load-bearing choice: a delta composes with whatever else the simulation
 * did between the client computing it and the sim applying it, which
 * matters because rollback can resimulate the intervening ticks with
 * different content. An absolute ("set credits to 4212") would silently
 * undo any concurrent purchase or plunder; a delta ("+2000") survives it.
 *
 * The sim then enforces the invariants it CAN check without mission data,
 * and they are the ones that matter for a hostile client:
 *   - the actor is resolved from `peerId`, never named in the record, so
 *     no peer can accept a mission on somebody else's behalf;
 *   - a mission already active is a no-op, so a replayed or duplicated
 *     record cannot pay twice;
 *   - the 16-mission cap (MAX_ACTIVE_MISSIONS) is re-checked;
 *   - credits and cargo are clamped at zero — a negative delta can empty
 *     a hold or a purse but never produce a debt, and EV Nova has no debt.
 *
 * A tampered client can therefore still hand itself a mission it was not
 * offered. That is not a new hole: the same client can already write any
 * ship it likes into an `addEntity` record. Closing it would mean putting
 * the entire mission universe in the simulation, which is a much larger
 * design change than this one, and it is recorded here rather than
 * implied.
 */

/**
 * The mission payload as it crosses the wire: the ENCODED ActiveMission
 * (what `ActiveMissionType.encode` produces — its `map` fields are
 * already tuple pairs), or null for an `autoAborted` accept.
 *
 * A pass-through codec, not `ActiveMissionType` itself: the record
 * carries the mission in encoded form end to end — the client bakes the
 * encoded value in (ship_mission_accept.ts), the sim decodes it itself
 * at apply (applyAcceptMission) — so this codec validates the encoded
 * shape and hands it back UNCHANGED. Decoding here would hand
 * applyAcceptMission a live ActiveMission (its `map` fields as Maps) to
 * decode a second time, and would put a Map on a record that must stay
 * JSON-safe in memory.
 *
 * The wire schema (io_ts_to_avro) cannot reflect a bare `new t.Type`, so
 * `novaCodecHooks` types this codec by `ActiveMissionType`'s own derived
 * schema — the encoded form, which is what the field holds (#269).
 */
export type EncodedActiveMission = t.OutputOf<typeof ActiveMissionType>;

export const EncodedActiveMissionType = new t.Type<EncodedActiveMission,
    EncodedActiveMission, unknown>(
    'EncodedActiveMission',
    (u): u is EncodedActiveMission =>
        typeof u === 'object' && u !== null && 'id' in u,
    (input, context) => {
        const decoded = ActiveMissionType.decode(input);
        if (isLeft(decoded)) {
            return t.failure(input, context,
                'not an encoded ActiveMission: '
                + formatIoTsErrors(decoded.left).slice(0, 3).join('; '));
        }
        return t.success(input as EncodedActiveMission);
    },
    t.identity,
);

/** One mission ship the accept spawns, baked into the record. */
export const AcceptedMissionShipType = t.type({
    uuid: t.string,
    entity: EncodedEntity,
});
export type AcceptedMissionShip = t.TypeOf<typeof AcceptedMissionShipType>;

/**
 * What a set string run IN FLIGHT did to the player, as DELTAS (see the
 * module note): the fields an in-flight record carries for an accept
 * (AcceptedMissionType) and for a refusal (RefusedMissionType) alike,
 * applied by {@link applySetStringEffects}. Every field is optional and
 * omitted when the string left that part of the player alone, so the
 * records stay small and older ones simply carry fewer of them.
 */
const SET_STRING_EFFECT_PROPS = {
    /** Signed credit change from the accept (PayVal, OnAccept's Pxxx). */
    creditsDelta: t.number,
    /**
     * Days the accept pushed the player's calendar forward: an immediate
     * auto-abort's mïsn DatePostInc, "the number of days by which to
     * increment the date when the mission is completed" — which for an
     * auto-abort mission is the moment it is accepted.
     *
     * A DELTA, like every other field here, so it composes with whatever
     * else moved the clock in between, and applied as a plain `addDays`:
     * the books for those days (ränk salary, escort wages) were settled
     * on the detached copy at accept and ride here as `creditsDelta`,
     * while the crons are NOT stepped on this path — the copy carries no
     * cron state and this record has nowhere to carry one back (see
     * MissionSession.commitState, which does step them for a docked
     * DatePostInc). No deadline is swept on either path. Absent (and
     * omitted from older records) when the accept left the date alone,
     * which is every stock ship-offered mission — mïsn nova:609/610 are
     * the only stock autoAbort missions with a DatePostInc and they are
     * AvailLoc 3, main-spaceport.
     */
    dateDelta: t.number,
    /** Control bits the OnAccept set string set / cleared. */
    bitsSet: t.array(t.number),
    bitsCleared: t.array(t.number),
    /** Ranks the OnAccept set string granted / revoked (Kxxx). */
    ranksGranted: t.array(t.string),
    ranksRevoked: t.array(t.string),
    /**
     * The change those ranks made to the BAKED ränk 0x0100 suppression set
     * (AggressionSuppressGovtsComponent) — the governments whose ships will
     * not attack the player.
     *
     * Carried explicitly rather than re-derived from `ranksGranted` on the
     * far side because the simulation cannot read ränk data at all: its
     * worker's game-data cache is never warmed with Rank, so a `getCached`
     * there would be cold on one peer and warm on another and fork the NPC
     * dispositions that read it (see rank_logic.ts). The client resolving
     * the accept has the ränk table loaded and does the resolving, exactly
     * as it already does for the mission itself.
     */
    suppressGovtsAdded: t.array(t.string),
    suppressGovtsRemoved: t.array(t.string),
    /** Signed per-outfit change (Gxxx/Dxxx grants and removals). */
    outfitsDelta: t.array(t.tuple([t.string, t.number])),
    /** Signed per-commodity change, including the mission cargo loaded at
     * accept time (PickupMode 0). */
    cargoDelta: t.array(t.tuple([t.string, t.number])),
    /**
     * OTHER missions the accept started — an `Sxxx` inside the accepted
     * mission's OnAccept — as `[id, encoded ActiveMission]` pairs, and the
     * missions it ended (`Axxx` / `Fxxx` naming a sibling). The docked path
     * writes back the whole working MissionsComponent; this path diffs it,
     * and used to carry only the one mission being accepted, so a
     * ship-offered mission whose OnAccept starts the next link (arpia's
     * "Pro-death" cascade, arpia:1014 -> 1015) started nothing. Stock has
     * no AvailLoc 2 `Sxxx`, so only plug-ins were hit.
     *
     * Applied under the record's own idempotence keys (the accepted
     * mission / the offering hull) AND per entry: a started mission
     * already on the list is skipped, the 16-mission cap is re-checked for
     * each, and ending a mission that is not there is a no-op. Additive:
     * older records simply carry neither field. Each entry's mission is
     * typed in the same encoded form as `mission` above (#269).
     */
    missionsStarted: t.array(t.tuple([t.string, EncodedActiveMissionType])),
    missionsEnded: t.array(t.string),
    /**
     * The ships of `missionsStarted` that come AT ONCE: a mission an
     * in-flight `Sxxx` starts (an OnShipDone, an in-flight accept's
     * OnAccept) sends its ShipStart 1 ships into the system the player is
     * flying in on the spot, where its stellar-start (ShipStart -1) ships
     * wait for the next system entry like any other mission's (reference
     * "`Sxxx` on a mission that is already active, and when its ships
     * come", Forgejo #303, wave 56). Built and baked by the owning client
     * like an accept's `ships`, and inserted after the missions they
     * belong to, only for a mission the player holds after the apply. Additive:
     * older records carry none.
     */
    startedMissionShips: t.array(AcceptedMissionShipType),
    /**
     * Signed per-system legal-record change (LegalRecordsComponent), keyed
     * by global sÿst id: PayVal's record-cleaning encodings on an
     * `applyPayOnAutoAbort` auto-abort, and a CompGovt change from a
     * sibling mission an `Axxx`/`Fxxx` ended. The detached copy carried
     * the component but the diff never read it. A delta over the record as
     * READ (an absent entry is the system's InitialRec on both sides:
     * ship_mission_accept.ts's diff and the apply below), like credits,
     * and clamped to the pilot file's int16 range on apply.
     */
    recordsDelta: t.array(t.tuple([t.string, t.number])),
    /**
     * `Cxxx` / `Exxx` / `Hxxx`: the shïp class the player ENDED UP in
     * (mission_ship_change.ts). What the change did to the outfits (C keeps
     * them, E adds the class's defaults, H drops the non-persistent ones and
     * adds the defaults) is already in `outfitsDelta` — the client ran the
     * landed path's buildChangedShip on its detached copy — so the sim only
     * swaps the hull, after every delta above has been applied.
     */
    shipChange: ShipChangeType,
    /**
     * `Mxxx` / `Nxxx`: the system the player is moved to. The ship leaves
     * this world on the next step (MissionSystemMoveSystem) — after the
     * change of ship, whichever came first in the string: both act on the
     * pilot's own state, so their order there does not change the result.
     */
    moveToSystem: SystemMoveType,
    /**
     * `Txxx`: the name the player's ship now has ("change the name (title)
     * of the player's ship to a string randomly selected from STR#
     * resource ID xxx") — plug-in arpia's mïsn 1112 OnRefuse `... H445
     * T25091 ...`, "Dark Raider". The STR# is display data, so the owning
     * client picked the line (spaceport/set_string_requests.ts) and only
     * the result crosses the wire. Applied after the change of ship, onto
     * the hull the player ends up in; cleaned as every stored name is
     * (sanitizeShipName), since a record is untrusted input.
     */
    shipName: t.string,
};

/** The effect fields on their own (both records carry them). */
export const SetStringEffectsType = t.partial(SET_STRING_EFFECT_PROPS);
export type SetStringEffects = t.TypeOf<typeof SetStringEffectsType>;

/**
 * The result of an in-flight mission acceptance, as it crosses the wire.
 *
 * JSON-SAFE BY CONSTRUCTION, which is not optional: input records reach
 * other peers through `JSON.stringify` (socket_channel_client), so a Map,
 * a Set or a Position class instance would arrive as `{}`. Every field
 * here is a primitive, an array, or an io-ts ENCODED value — the mission
 * goes through ActiveMissionType.encode, whose `map` codec emits tuple
 * pairs, and the ships through the Serializer, exactly as `addEntity`
 * already does.
 */
export const AcceptedMissionType = t.intersection([t.type({
    /** The mïsn global id being accepted. */
    missionId: t.string,
    /** The fully resolved ActiveMission, encoded (see the module note on
     * why the client resolves it). Null for an `autoAborted` accept,
     * which never produces one. Typed in its ENCODED form — the codec
     * validates the shape without converting it; see
     * EncodedActiveMissionType (#269). */
    mission: t.union([EncodedActiveMissionType, t.null]),
}), t.partial({
    /**
     * mïsn Flags 0x0001 in its IMMEDIATE form: "the mission auto-aborts
     * as soon as it is accepted", used by missions whose only purpose is
     * to fire a set of effects. The mission never becomes active, so
     * `mission` is null and nothing is added to the player's list — but
     * its EFFECTS are real, and for a ship-offered one they are the whole
     * point.
     *
     * The stock case is mïsn 133 "Derelict Decoy": autoAbort +
     * cantRefuse + invisible, PayVal 0, OnAccept empty, ShipCount 4,
     * ShipDude 133 (Pirate), ShipBehav 0 ("always attack the player"),
     * ShipStart 1 ("jump in from hyperspace"). Its entire content is the
     * four pirates in `ships` below — the trap you took the bait for.
     *
     * IDEMPOTENCE for this shape cannot come from the mission list (there
     * is no mission to find there), so it comes from the offering hull:
     * see ShipOfferSpentComponent.
     */
    autoAborted: t.boolean,
    /**
     * The uuid of the ship that offered it (a përs). Carried so the sim
     * can settle the përs's own consequences — Flags 0x0100 "don't spawn
     * again", Flags 0x0040 "replace it with the special ship" — against
     * the right hull, and so a spec can see which ship an offer came
     * from. The offer's VALIDITY is not re-derived from it; see the
     * module note.
     */
    offeredBy: t.string,
    /**
     * What accepting does to the OFFERING hull, decided by the përs
     * flags on the client (shipOfferConsequence) because the simulation
     * cannot read përs data:
     *
     *  'replace'  përs Flags 0x0040, "when its LinkMission (with a
     *             single special ship) is accepted, the special ship
     *             replaces this përs ship in place". The `ships` batch
     *             below IS the replacement — built at the përs's own
     *             position — so the hull is deleted in the SAME apply
     *             and the ship visibly "becomes" the special ship.
     *             (Matthew's ruling: the përs is never pulled out of the
     *             world and put back; one atomic swap.)
     *  'leave'    përs Flags 0x0800, "the person leaves after its
     *             mission is accepted". The hull is NOT deleted — its
     *             own NPC AI is told to depart now, so it flies out
     *             under power the way any other NPC leaves a system.
     *
     * Absent means 'stay' (the derelicts you board keep floating there).
     */
    offeredByFate: t.union([t.literal('replace'), t.literal('leave')]),
    ...SET_STRING_EFFECT_PROPS,
    /**
     * Special/aux ships this acceptance spawns INTO THE CURRENT SYSTEM —
     * the Derelict Decoy's four pirates jumping in the moment you take
     * the bait. They ride this record rather than a follow-up input so
     * the mission and its ambush land on the same tick on every peer:
     * a second record could be reordered against another peer's, or lost
     * if the client died in between, leaving a mission whose ships never
     * came.
     */
    ships: t.array(AcceptedMissionShipType),
})]);
export type AcceptedMission = t.TypeOf<typeof AcceptedMissionType>;

/**
 * A set string's own starts and ends (`Sxxx` / `Axxx` / `Fxxx` naming
 * other missions — see missionsStarted). Each start is guarded the way an
 * accepted mission is — present already: skip; at the cap: skip — so a
 * record replayed against a world that got there by another route cannot
 * double a mission or vault the cap; ending a mission that is not there
 * is a no-op.
 */
function applyMissionListDeltas(missions: Map<string, ActiveMission>,
    effects: SetStringEffects, source: string): void {
    // Ends first: the record was built by running the string in order, so
    // an `Axxx` that freed a slot before an `Sxxx` at 16 missions must free
    // it here too, or the sim skips a start the owner saw happen. The two
    // lists never share a key (they are diffed by key presence).
    for (const id of effects.missionsEnded ?? []) {
        missions.delete(id);
    }
    for (const [id, encoded] of effects.missionsStarted ?? []) {
        if (missions.has(id) || missions.size >= MAX_ACTIVE_MISSIONS) {
            continue;
        }
        const decoded = ActiveMissionType.decode(encoded);
        if (isLeft(decoded)) {
            console.warn(`Dropping mission ${id} started by ${source}: `
                + 'it failed to decode');
            continue;
        }
        missions.set(id, decoded.right);
    }
}

/**
 * EVERYTHING an in-flight set string's deltas do to the player's ship at
 * `uuid`, for a record that is about no mission of its own (a capture's
 * OnCapture / OnRetire, a stellar's OnDominate / OnRelease): the missions
 * its `Sxxx` started and its `Axxx` / `Fxxx` ended (applyMissionListDeltas,
 * which an accept, a refusal and an abort run beside their own mission
 * handling), then {@link applySetStringEffects}. `source` names the string
 * in a dropped mission's warning. Returns the entity the player is in
 * afterwards.
 *
 * Synchronous and free of randomness and wall-clock reads (the rollback
 * driver replays it).
 */
export function applyInFlightSetString(world: World, uuid: string,
    player: Entity, effects: SetStringEffects, source: string): Entity {
    const missions = player.components.get(MissionsComponent);
    if (missions) {
        applyMissionListDeltas(missions, effects, source);
    }
    return applySetStringEffects(world, uuid, player, effects);
}

/**
 * The result of REFUSING a mission in flight (a përs ship's LinkMission,
 * mïsn AvailLoc 2): its OnRefuse set string, resolved on the owning client
 * against a detached copy of the player exactly as an accept's OnAccept is
 * (spaceport/ship_mission_accept.ts buildShipMissionRefusal), and carried
 * as the same deltas.
 *
 * Plug-in arpia's mïsn 1112 "Gather up the Team" is why this exists: its
 * Refuse button is the one that says "I accept gladly.", and its OnRefuse
 * (`A1111 !b20196 M401 H445 T25091 s1113 b20200 b20205`) aborts the
 * previous mission, moves the player to another system in a new ship and
 * starts the next mission. No stock AvailLoc 2 mission has an OnRefuse.
 *
 * NO IDEMPOTENCE KEY, deliberately, unlike an accept. A refusal leaves the
 * offer on the table (the original re-offers a refused mission on the next
 * hail), so every refusal is its own decision by the player and runs its
 * OnRefuse — two records are two refusals. A rollback resimulation is not
 * a second refusal: it restores the world from before the record and
 * applies it once.
 */
export const RefusedMissionType = t.intersection([t.type({
    /** The mïsn global id being refused. */
    missionId: t.string,
}), t.partial({
    /** The uuid of the përs ship that made the offer, for the record. */
    offeredBy: t.string,
    ...SET_STRING_EFFECT_PROPS,
})]);
export type RefusedMission = t.TypeOf<typeof RefusedMissionType>;

/**
 * Applies an in-flight refusal on every peer at the same tick: the actor
 * from `peerId` (never the record), then the OnRefuse's deltas — its
 * mission starts and ends, and everything {@link applySetStringEffects}
 * applies, the change of ship and the move of system included.
 */
export function applyRefuseMission(world: World, peerId: string | undefined,
    refused: RefusedMission): void {
    const controlled = findControlledEntity(world, peerId);
    if (!controlled) {
        return;
    }
    const player = controlled.entity;
    const missions = player.components.get(MissionsComponent);
    if (missions) {
        applyMissionListDeltas(missions, refused,
            `the refusal of ${refused.missionId}`);
    }
    applySetStringEffects(world, controlled.uuid, player, refused);
}

/**
 * The player ABORTING one of their own missions IN FLIGHT: the Abort
 * button of the "Currently active missions" dialog ('i'), which is where
 * the original puts it (the spaceport ignores 'i' — the wave-11 UI key
 * matrix — so in flight is the only place to abort a mission at all).
 *
 * Resolved on the owning client exactly like a refusal
 * (spaceport/ship_mission_accept.ts buildMissionAbort): the same abortMission
 * the docked path ran — the mïsn's OnAbort set string, the 0x0040 "-5x
 * CompReward reversal on abort", the mission cargo unloaded — against a
 * detached copy of the player, carried as the same deltas. What the sim
 * does with the mission's special ships needs no field either. The
 * original keeps them: a ShipBehav-1 escort turns neutral and leaves, a
 * ShipBehav-0 attacker keeps fighting (mission_ship_release.ts), which
 * the apply settles from the mission's own frozen objective; every other
 * one follows the mission out through MissionShipCleanupSystem, which
 * deletes a mission ship whose owner no longer holds its mission — the
 * tether an Axxx ending a mission in flight relies on.
 *
 * IDEMPOTENT, and OWNER-ONLY, through one guard: the mission must be on
 * the list of the ship `peerId` controls (the actor is never named in
 * the record). A duplicated or replayed record finds it gone; a mission
 * that ended some other way between the click and the apply (completed,
 * failed, auto-aborted) is not aborted a second time, so its OnAbort
 * does not run on top of its other ending; and no peer can name a
 * mission that is not on its OWN list.
 *
 * CanAbort is the client's to enforce: the dialog greys Abort for a
 * CanAbort 0 mission and buildMissionAbort refuses one. The simulation
 * cannot read mïsn data to re-check it (mission_accept.ts's module note:
 * a tampered client could equally hand itself a mission).
 */
export const AbortedMissionType = t.intersection([t.type({
    /** The mïsn global id being aborted. */
    missionId: t.string,
}), t.partial({
    ...SET_STRING_EFFECT_PROPS,
})]);
export type AbortedMission = t.TypeOf<typeof AbortedMissionType>;

/**
 * Applies an in-flight abort on every peer at the same tick: the actor
 * from `peerId`, the mission's surviving special ships released
 * ({@link releaseAbortedMissionShips}), the mission off its list (a
 * no-op when it is not there, see AbortedMissionType), then the OnAbort's
 * own starts and ends and everything {@link applySetStringEffects}
 * applies.
 *
 * Synchronous and free of randomness and wall-clock reads (the rollback
 * driver replays it).
 */
export function applyAbortMission(world: World, peerId: string | undefined,
    aborted: AbortedMission): void {
    const controlled = findControlledEntity(world, peerId);
    if (!controlled) {
        return;
    }
    const player = controlled.entity;
    const missions = player.components.get(MissionsComponent);
    const active = missions?.get(aborted.missionId);
    if (!missions || !active) {
        return;
    }
    // Before the mission goes: its ShipBehav lives on its objective. Every
    // special ship stays, released from the mission (reference "Boarding
    // live mission ships, wave 61"); so does a deferred auto-abort's, the
    // boarded one included (autoAbortPending; the owner's
    // buildDeferredAutoAbort sends this same record; reference "The
    // deferred (përs) auto-abort (R16), wave 43").
    releaseAbortedMissionShips(world, controlled.uuid, aborted.missionId,
        active.shipObjective);
    missions.delete(aborted.missionId);
    applyMissionListDeltas(missions, aborted,
        `the abort of ${aborted.missionId}`);
    applySetStringEffects(world, controlled.uuid, player, aborted);
}

/**
 * "This hull's LinkMission offer has been taken." Written onto the
 * OFFERING përs ship the tick an acceptance naming it is applied.
 *
 * WHY THE MARKER LIVES ON THE SHIP. Every other in-flight acceptance is
 * made idempotent by the player's own mission list — a mission already
 * there is a no-op — and that guard is what makes a duplicated or
 * double-clicked record harmless. An `autoAborted` mission never joins
 * that list, so it has no such key, and its effects (four pirates) are
 * exactly the kind you must not get twice. The offering hull is the
 * natural key: an offer belongs to ONE ship, is taken ONCE, and the
 * marker dies with the ship, so nothing accumulates in player state.
 *
 * It also stops the DISPLAY re-offering from a hull whose offer is
 * already spent — the component is serializer-registered, so every peer
 * (and the local dialog code) sees it — which is the in-flight reading
 * of the Bible's "don't offer this again". Refusing does NOT set it:
 * the original re-offers a refused mission on the next hail.
 */
export const ShipOfferSpentType = t.type({
    /** The mïsn that was taken from this hull. */
    missionId: t.string,
});
export type ShipOfferSpent = t.TypeOf<typeof ShipOfferSpentType>;
export const ShipOfferSpentComponent =
    new Component<ShipOfferSpent>('ShipOfferSpentComponent');

/**
 * Applies an in-flight mission acceptance on every peer, at the same
 * tick. Mirrors `applyHail`: the actor comes from `peerId`, never from
 * the record, and everything the simulation can check without mission
 * data is re-checked here before anything is mutated.
 *
 * Synchronous and free of randomness and wall-clock reads, as every
 * input-apply path must be (the rollback driver replays it).
 */
export function applyAcceptMission(world: World, peerId: string | undefined,
    accepted: AcceptedMission): void {
    const controlled = findControlledEntity(world, peerId);
    if (!controlled) {
        return;
    }
    const player = controlled.entity;
    const missions = player.components.get(MissionsComponent);
    if (!missions) {
        return;
    }
    // IDEMPOTENT: a duplicated or replayed record must not pay twice.
    // This is also what makes the record safe to resimulate.
    if (missions.has(accepted.missionId)) {
        return;
    }
    // The SECOND idempotence key, for offers made by a ship: the hull
    // that made the offer. It is the only one an `autoAborted` accept
    // has (see ShipOfferSpentComponent), and it also stops two racing
    // records — a double-clicked Accept — from taking one offer twice.
    const offering = accepted.offeredBy
        ? world.entities.get(accepted.offeredBy) : undefined;
    if (offering?.components.has(ShipOfferSpentComponent)) {
        return;
    }
    if (accepted.autoAborted) {
        // An immediate auto-abort has no mission to add and no hull-less
        // idempotence key, so it is only honoured when it names the hull
        // that offered it — which is the only way one is ever produced.
        if (!offering) {
            return;
        }
    } else {
        if (missions.size >= MAX_ACTIVE_MISSIONS) {
            return;
        }
        const decoded = ActiveMissionType.decode(accepted.mission);
        if (isLeft(decoded)) {
            console.warn('Dropping acceptMission input for '
                + `${accepted.missionId}: the mission failed to decode`);
            return;
        }
        missions.set(accepted.missionId, decoded.right);
    }
    // The OnAccept's own starts and ends (see missionsStarted). Each start
    // is guarded the way the primary is — present already: skip; at the
    // cap: skip — so a record replayed against a world that got there by
    // another route cannot double a mission or vault the cap.
    applyMissionListDeltas(missions, accepted,
        `the accept of ${accepted.missionId}`);
    if (offering) {
        offering.components.set(ShipOfferSpentComponent,
            { missionId: accepted.missionId });
        // The offer is off the table, so the person is free to go: the
        // 'shipOffer' hold that kept a Refuel Trader from warping out
        // mid-radio-call is released here, at the exact moment its
        // business concludes (see system_hold.ts). Usually academic —
        // përs Flags 0x0040 removes the hull from play on this same tick
        // — but the 'stay' përs live on, and they must not be pinned to
        // this system for the rest of the visit.
        offering.components.delete(SystemHoldComponent);
    }

    // Everything the OnAccept did to the pilot, the change of ship last.
    applySetStringEffects(world, controlled.uuid, player, accepted);

    // The ships come last, after the mission they belong to is in place:
    // MissionShipTrackSystem looks its objective up through the owner's
    // MissionsComponent, so a ship inserted first would spend a tick
    // untracked (and, worse, be deleted by MissionShipCleanupSystem,
    // which removes any mission ship whose owner has no such mission).
    const serializer = world.resources.get(SerializerResource);
    for (const ship of accepted.ships ?? []) {
        if (!serializer) {
            break;
        }
        const decodedShip = serializer.decode(ship.entity as EncodedEntity);
        if (isLeft(decodedShip)) {
            console.warn(`Dropping mission ship ${ship.uuid}: `
                + serializer.describeDecodeFailure(
                    ship.entity as EncodedEntity, decodedShip.left));
            continue;
        }
        deriveEntityComponents(world, decodedShip.right);
        if (accepted.autoAborted) {
            // The mission is already over: tether the ship to the owner's
            // presence, not to a mission the owner will never hold (else
            // MissionShipCleanupSystem deletes the ambush on arrival).
            const missionShip = decodedShip.right.components
                .get(MissionShipComponent);
            if (missionShip) {
                missionShip.untethered = true;
            }
        }
        world.entities.set(ship.uuid, decodedShip.right);
    }

    applyOfferingShipFate(world, accepted);
}

/**
 * The DELTAS of an in-flight set string (SET_STRING_EFFECT_PROPS), applied
 * to the player's ship at `uuid` — the shared half of an accept and a
 * refusal. Every write composes with the state as it is NOW (a delta, never
 * an absolute), and the hull swap comes last so the new hull carries the
 * pilot as every other delta left it. Returns the entity the player is in
 * afterwards.
 *
 * Synchronous and free of randomness and wall-clock reads (the rollback
 * driver replays it).
 */
export function applySetStringEffects(world: World, uuid: string,
    player: Entity, effects: SetStringEffects): Entity {
    if (effects.creditsDelta) {
        const credits = player.components.get(CreditsComponent);
        if (credits) {
            // Clamped at zero: a mission may cost more than the player
            // has, but EV Nova has no debt.
            credits.credits =
                Math.max(0, credits.credits + effects.creditsDelta);
        }
    }
    // mïsn DatePostInc on an auto-abort accept. Forward only, and pure
    // arithmetic on a synced component, so it replays identically.
    if (effects.dateDelta && effects.dateDelta > 0) {
        const date = player.components.get(GameDateComponent);
        if (date) {
            player.components.set(GameDateComponent,
                addDays(date, effects.dateDelta));
        }
    }
    const bits = player.components.get(ControlBitsComponent);
    if (bits) {
        for (const bit of effects.bitsSet ?? []) {
            bits.add(bit);
        }
        for (const bit of effects.bitsCleared ?? []) {
            bits.delete(bit);
        }
    }
    const ranks = player.components.get(ActiveRanksComponent);
    if (ranks) {
        for (const rank of effects.ranksGranted ?? []) {
            ranks.add(rank);
        }
        for (const rank of effects.ranksRevoked ?? []) {
            ranks.delete(rank);
        }
    }
    // ... and the baked privileges those ranks carry, applied as the same
    // kind of delta so the two can never disagree about what the player
    // holds. Seeded when absent: an entity from a build before this
    // component existed still gains the rank it was just granted.
    if ((effects.suppressGovtsAdded?.length ?? 0) > 0
        || (effects.suppressGovtsRemoved?.length ?? 0) > 0) {
        const suppressGovts = player.components
            .get(AggressionSuppressGovtsComponent) ?? new Set<string>();
        for (const govt of effects.suppressGovtsAdded ?? []) {
            suppressGovts.add(govt);
        }
        for (const govt of effects.suppressGovtsRemoved ?? []) {
            suppressGovts.delete(govt);
        }
        player.components.set(
            AggressionSuppressGovtsComponent, suppressGovts);
    }
    // Legal records, as deltas over whatever the record is NOW (a kill
    // between the client's diff and this apply composes rather than being
    // erased). Seeded when absent, like the suppression set above.
    if ((effects.recordsDelta?.length ?? 0) > 0) {
        const records = player.components.get(LegalRecordsComponent)
            ?? new Map<string, number>();
        const geography = world.resources.get(LegalGeographyResource);
        for (const [systemId, delta] of effects.recordsDelta ?? []) {
            // Over the record as read, InitialRec included, as the
            // client's diff read it (the staged geography; without one —
            // a world makeSystem did not build — an absent entry is 0).
            addRecordIn(records, systemId, geography?.statusGovt(systemId),
                delta);
        }
        player.components.set(LegalRecordsComponent, records);
    }
    const cargo = player.components.get(CargoComponent);
    if (cargo) {
        for (const [key, delta] of effects.cargoDelta ?? []) {
            const left = (cargo.get(key) ?? 0) + delta;
            if (left > 0) {
                cargo.set(key, left);
            } else {
                cargo.delete(key);
            }
        }
    }
    const outfits = player.components.get(OutfitsStateComponent);
    if (outfits && (effects.outfitsDelta?.length ?? 0) > 0) {
        for (const [id, delta] of effects.outfitsDelta ?? []) {
            const left = (outfits.get(id)?.count ?? 0) + delta;
            if (left > 0) {
                outfits.set(id, { count: left });
            } else {
                outfits.delete(id);
            }
        }
        const gameData = world.resources.get(SimulationGameDataResource);
        if (gameData) {
            outfitsEdited(player, gameData, effects.outfitsDelta ?? []);
        }
    }

    // Cxxx / Exxx / Hxxx: the hull is replaced at the same uuid, carrying
    // the pilot every delta above has just written (mission_ship_change.ts).
    let ship = player;
    if (effects.shipChange) {
        ship = applyShipChange(world, uuid, player, effects.shipChange);
    }
    // Txxx: the name, on the hull the player is now in.
    if (effects.shipName !== undefined) {
        const name = sanitizeShipName(effects.shipName);
        if (name !== undefined) {
            ship.components.set(PlayerNamesComponent, {
                ...ship.components.get(PlayerNamesComponent), ship: name,
            });
        }
    }
    // Mxxx / Nxxx: the ship leaves this system at the head of this tick's
    // step, in the hull it now has (MissionSystemMoveSystem).
    if (effects.moveToSystem) {
        world.emit(MissionSystemMoveRequestEvent,
            { ...effects.moveToSystem }, [uuid]);
    }
    insertStartedMissionShips(world, ship, effects.startedMissionShips);
    return ship;
}

/**
 * The ShipStart 1 ships of the missions an in-flight set string started
 * (SetStringEffects.startedMissionShips), into the world now. Only a ship
 * whose mission the player holds after the apply goes in (a start the cap
 * or a duplicate record skipped has no ships), and a uuid already in the
 * world is left alone, so a replayed record inserts nothing twice.
 */
function insertStartedMissionShips(world: World, player: Entity,
    ships: readonly AcceptedMissionShip[] | undefined): void {
    const serializer = world.resources.get(SerializerResource);
    const missions = player.components.get(MissionsComponent);
    if (!serializer || !missions || !ships?.length) {
        return;
    }
    for (const ship of ships) {
        if (world.entities.has(ship.uuid)) {
            continue;
        }
        const decoded = serializer.decode(ship.entity as EncodedEntity);
        if (isLeft(decoded)) {
            console.warn(`Dropping started mission ship ${ship.uuid}: `
                + serializer.describeDecodeFailure(
                    ship.entity as EncodedEntity, decoded.left));
            continue;
        }
        const missionShip = decoded.right.components.get(MissionShipComponent);
        if (!missionShip || !missions.has(missionShip.mission)) {
            continue;
        }
        deriveEntityComponents(world, decoded.right);
        world.entities.set(ship.uuid, decoded.right);
    }
}

/**
 * The offering përs hull's own fate, applied on the same tick as the
 * acceptance so the swap is never observable half-done.
 *
 * The DECISION was made client-side (përs Flags 0x0040 / 0x0800 —
 * shipOfferConsequence), because the përs record is mission-adjacent
 * game data the simulation deliberately cannot read; only the verb
 * crosses the wire. Both branches are idempotent, which is what makes
 * them safe under rollback resimulation: a missing entity is a no-op,
 * and setting an already-past departAt again changes nothing.
 *
 * Deliberately NOT here: përs Flags 0x0100 ("don't spawn again after
 * its LinkMission is accepted"). Përs spawning is SHARED genesis state
 * driven by the system's përs table (pers_plugin's documented gap: "a
 * killed person can reappear on the next eligible spawn draw"), and one
 * player's accepted mission must not delete a person out of everybody
 * else's galaxy. It waits on per-player përs-alive tracking, exactly as
 * the kill case does.
 */
function applyOfferingShipFate(world: World,
    accepted: AcceptedMission): void {
    const uuid = accepted.offeredBy;
    if (!uuid || !accepted.offeredByFate) {
        return;
    }
    const offering = world.entities.get(uuid);
    if (!offering) {
        return;
    }
    if (accepted.offeredByFate === 'replace') {
        // The replacement is already in `ships` above, spawned at this
        // hull's own position: deleting it here completes the swap. A
        // record whose replacement batch is EMPTY (the client failed to
        // build the ship) must not delete the hull into nothing — the
        // person simply stays.
        const replacement = accepted.ships?.[0]?.uuid;
        if (replacement === undefined
            || !world.entities.has(replacement)) {
            return;
        }
        // Whoever had the person targeted now has the special ship in its
        // place: the original never drops the player's target at the swap
        // (reference "The Refuel Trader rescue", 2026-11-27, and wave 43's
        // r16 runs: the brackets stayed on the hull and the pane went
        // straight from the person's name to the special ship's,
        // "Waiting", with no key pressed). Moved BEFORE the delete, so
        // TargetRemovedSystem finds nobody pointing at the departed hull.
        for (const entity of world.entities.values()) {
            const target = entity.components.get(TargetComponent);
            if (target?.target === uuid) {
                target.target = replacement;
            }
        }
        world.entities.delete(uuid);
        return;
    }
    // 'leave': the person departs under their own power. departAt is the
    // NPC AI's "start heading out" stamp (npc_ai_plugin); 0 is in the
    // past on any clock, so the next AI step begins the departure.
    // `passingThrough` makes every AI type act on it at once: a trader
    // would otherwise finish its stop first, and an AI 4 interceptor of
    // ordinary traffic never leaves on its clock (npc_decision.ts,
    // reference "Stock Sol, wave 16").
    const npc = offering.components.get(NpcComponent);
    if (npc) {
        npc.departAt = 0;
        npc.passingThrough = true;
    }
}
