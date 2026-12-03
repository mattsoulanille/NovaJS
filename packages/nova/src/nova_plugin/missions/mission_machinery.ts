import { RankData } from 'novadatainterface/rank_data';
import { MissionData } from 'novadatainterface/mission_data';
import { Cargo } from '../ship/index.js';
import { DiscoveryAccess } from '../player/index.js';
import { MissionContext } from './mission_context.js';
import { MissionEventType } from '../player/index.js';
import { ShipChangeMode } from '../ncb/index.js';
import { ActiveRanks } from '../ncb/index.js';
import { Missions, PendingAutoAbortShip } from '../player/index.js';
import { LegalGeography, LegalRecords } from '../reputation/index.js';

/**
 * The shapes mission processing operates on: the UI-facing MissionEvent,
 * the player-local MissionWorkingState (the spaceport commit pattern's
 * working copies) and the MissionMachineryContext that wires the working
 * state to the loaded universe. Split out of mission_logic.ts.
 */

/** An observable consequence of mission processing, for the UI. */
export interface MissionEvent {
    missionId: string;
    missionName: string;
    type: MissionEventType;
    /** The mission's dësc text for this event ('' if none). */
    text: string;
    /**
     * The global PICT id of the dësc Graphic paired with `text`, shown
     * beside it in the result popup (completion/fail/shipDone), or absent
     * when that dësc has no graphic. Already a resolved global id from the
     * misn parser (misn_parse.ts descGraphic), so it needs no prefixing.
     */
    pict?: string | null;
    /** Credits paid (positive) with this event, if any. */
    payment?: number;
    /**
     * The mission's special-ship name (ActiveMission.shipName), so the
     * landing popups can expand <SN> in completion/failure/ShipDone/
     * cargo texts — stock missions do use it there (e.g. mïsn nova:158
     * and nova:159, the Polaris "Watch Wraith Talks" pair). The event
     * is the only mission shape those popups get; absent when the
     * mission has no ShipNameID list.
     */
    specialShipName?: string;
    /**
     * For cargo events: which stop the transfer happened at. 'return' is
     * the DropOffMode 1 drop at the mission's end, where "here" is the
     * RETURN stellar (the mission is already gone from the player's state
     * when the popup is shown, so the popup can't look it up).
     */
    stop?: 'travel' | 'return';
}

/**
 * The player-local mutable state mission processing operates on.
 * These are working copies (the spaceport commit pattern): the caller
 * builds them from the entity's components and commits them back.
 */
export interface MissionWorkingState {
    missions: Missions;
    cargo: Cargo;
    credits: { credits: number };
    bits: Set<number>;
    /** Total cargo capacity in tons (not free space). */
    cargoCapacity: number;
    /** Days the game date should be advanced (DatePostInc), summed. */
    dateAdvance: number;
    events: MissionEvent[];
    /**
     * The player's legal records, for CompReward and the PayVal
     * record-cleaning encodings. Optional so bare test states keep
     * working; reputation effects are skipped when absent.
     */
    records?: LegalRecords;
    /**
     * The player's active ranks, for the Kxxx/Lxxx set operators
     * (rank_logic.ts). Optional so bare test states keep working; rank
     * activation is then reported as an unimplemented hook, exactly as it
     * was before ranks existed.
     */
    ranks?: ActiveRanks;
    /**
     * Special-ship batches of missions that auto-aborted at accept while
     * docked, waiting for lift-off (PendingAutoAbortShipsComponent).
     * acceptOffer appends; MissionSession seeds and commits it. Optional so
     * bare test states keep working — without it an auto-abort's ships are
     * simply not recorded, as before.
     */
    autoAbortShips?: PendingAutoAbortShip[];
}

export interface MissionMachineryContext {
    state: MissionWorkingState;
    /**
     * Cached mission data lookup (warm the cache first). Doubles as the
     * missions-exists lookup the Sxxx/Axxx/Fxxx operators resolve their
     * bare numbers through (resolveNumberedResource, stock-first), so it
     * must answer for every loaded mission — MissionUniverse's
     * missionsById does.
     */
    getMission(id: string): MissionData | undefined;
    /** Context for resolving Sxxx-started missions' destinations. */
    offerContext(): MissionContext;
    random(): number;
    /**
     * What a set string's R(a b) picks with (ncb.ts: `a` below 0.5, `b`
     * otherwise); {@link random} when absent. The spaceport hands in the
     * debug "Fate" chooser (spaceport/debug_odds_setting.ts), so the rest
     * of `random`'s uses (special ship names) stay random.
     */
    fate?(): number;
    /**
     * Every system and govt (deterministic order) as the per-system legal
     * records see them (reputation/system_records.ts): a CompReward or a
     * PayVal record cleaning changes the systems of a govt (and of its
     * allies, enemies or classmates). Optional; without it neither
     * changes any record.
     */
    legalGeography?(): LegalGeography;
    /**
     * Whether two stellar ids denote the "same stellar" — identical name
     * and map coordinates — so landing on one fulfils a travel/return
     * objective set to the other (EVN Bible, TravelStel/ReturnStel: "the
     * mission travel objectives will also be fulfilled when landing on a
     * duplicate stellar that has the idendical name and coordinates to the
     * stellar you specify here"). Optional; without it only exact-id
     * matches complete a landing.
     */
    sameStellar?(a: string, b: string): boolean;
    /**
     * Resolves a global rank id to its data, so the Kxxx/Lxxx operators can
     * run the Bible's deactivation cascades. Doubles as the ranks-exists
     * lookup those operators resolve their bare numbers through
     * (resolveNumberedResource, stock-first), so it must answer for every
     * loaded rank — MissionUniverse's ranksById does. Optional; without it
     * a rank is still activated/deactivated under the writer's own prefix,
     * just with no cascade (rank_logic.ts records unresolvable ranks
     * rather than dropping player state).
     */
    getRank?(id: string): RankData | undefined;
    /**
     * Whether an oütf with this global id exists, so `Gxxx` / `Dxxx` can
     * resolve their bare numbers stock-first like every other numeric
     * reference (resolveNumberedResource). Optional; without it a plug-in's
     * number always means that plug-in's own outfit.
     */
    outfitExists?(globalId: string): boolean;
    /**
     * `Xxxx` ("make system ID xxx be explored"): the player's per-system
     * discovery record. Player-local display/save state, threaded in like
     * the outfits map rather than imported (see discovery.ts's
     * DiscoveryAccess). Optional; without it `Xxxx` is reported as an
     * unimplemented hook, as it was before this existed.
     */
    discovery?: DiscoveryAccess;
    /**
     * Whether a sÿst with this global id exists, so `Xxxx` resolves its
     * bare number stock-first and ignores a number no data set defines.
     */
    systemExists?(globalId: string): boolean;
    /**
     * `Cxxx` / `Exxx` / `Hxxx` (change the player's ship to type xxx; the
     * three outfit treatments are ncb.ts's ShipChangeMode).
     * The ship is an ENTITY swap, so whoever owns the entity the machinery
     * runs over supplies it: the landing's transaction for every landed
     * venue (spaceport/landed_transaction.ts — an oütf OnPurchase like
     * stock 314's `H165`, a mïsn OnAccept like stock 197's `H381`), the
     * date advance for the crons and in-flight mission upkeep it runs on a
     * held entity (spaceport/mission_session.ts advanceEntityDate), and the
     * detached copy an in-flight accept or refusal is resolved against
     * (spaceport/ship_mission_accept.ts), whose result the simulation then
     * applies (nova_plugin/missions/mission_ship_change.ts). A machinery
     * without it reports the operator unimplemented. `globalShipId` is
     * already resolved stock-first through `shipExists`.
     */
    changeShip?(globalShipId: string, mode: ShipChangeMode): void;
    /**
     * `Mxxx` / `Nxxx` (move the player to system xxx: on top of its first
     * stellar, or keeping the x/y coordinates). Supplied by the in-flight
     * accept / refusal (spaceport/ship_mission_accept.ts), which records it
     * on the record the simulation applies (MissionSystemMoveSystem), and
     * by the landing's transaction (spaceport/landed_transaction.ts
     * wireDeparture), where it names the system the departure goes to
     * (spaceport/landed_departure.ts); everywhere else it is reported as
     * an unimplemented hook. `globalSystemId` is already resolved
     * stock-first through `systemExists`.
     */
    moveToSystem?(globalSystemId: string, keepCoordinates: boolean): void;
    /**
     * `Qxxx` (leave the stellar the player is landed on, with a message at
     * the bottom of the screen picked from STR# xxx). Supplied by the
     * in-flight accept (spaceport/ship_mission_accept.ts), where there is
     * no stellar to leave and only the message is shown: the stock Refuel
     * Trader's OnAccept "Q25057", "<OSN>: Ready for docking, <PSN>."
     * (reference "The Refuel Trader rescue", 2026-11-27); and by the
     * landing's transaction (spaceport/landed_transaction.ts
     * wireDeparture), where the spaceport leaves after the current dialog
     * and the message is shown once the ship is in space
     * (spaceport/landed_departure.ts). Everywhere else it is reported as
     * an unimplemented hook. `prefix` is the running
     * expression's plug-in, for resolving the bare STR# number.
     */
    leaveStellar?(stringId: number, prefix: string): void;
    /**
     * `Txxx` (rename the player's ship to a line of STR# xxx) and `Pxxx`
     * (play snd xxx). Both name display data the simulation never loads,
     * so the caller only records them (spaceport/set_string_requests.ts):
     * the in-flight records, the date advance and the landing's
     * transaction each wire them. Absent, each is reported as an
     * unimplemented hook. `prefix` is the running expression's plug-in,
     * for resolving the bare number stock-first.
     */
    renameShip?(stringId: number, prefix: string): void;
    playSound?(soundId: number, prefix: string): void;
    /**
     * Whether a shïp with this global id exists, so the change-ship
     * operators resolve their bare number stock-first like every other
     * numeric reference.
     */
    shipExists?(globalId: string): boolean;
    /**
     * The Sxxx / Axxx / Fxxx mission operators, INJECTED rather than
     * imported: mission_set_strings wires them onto the NCB hooks, and
     * importing their implementations (mission_accept_offer /
     * mission_transitions) from there would make the missions modules
     * import each other in a cycle (#266). The venue that owns the
     * machinery supplies them — MissionSession does; a machinery
     * without them reports the operators unimplemented, like any other
     * unwired NCB hook.
     *
     * Each handler receives the machinery it was injected on (the same
     * object) and the mission's ALREADY-RESOLVED global id (the bare
     * mïsn number is resolved stock-first by makeMissionSetHooks before
     * the handler runs), so the bare module functions inject verbatim:
     * `{ startMission: startMissionById, abortMission, failMission }`.
     * `outfits` and `depth` are the running set string's grant map and
     * recursion depth: the handlers re-enter the machinery with them, so
     * a started mission's OnAccept sees the same outfits and a scripted
     * cycle still terminates at the depth guard.
     */
    missionOperators?: {
        startMission(machinery: MissionMachineryContext, missionId: string,
            outfits?: Map<string, number>, depth?: number): void;
        abortMission(machinery: MissionMachineryContext, missionId: string,
            outfits?: Map<string, number>, depth?: number): void;
        failMission(machinery: MissionMachineryContext, missionId: string,
            outfits?: Map<string, number>, depth?: number): void;
    };
}
