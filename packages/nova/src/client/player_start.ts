/**
 * ============================================================================
 * Building the player at session start
 * ============================================================================
 *
 * The ship the session starts with and the system it starts in, from
 * (in priority order) the URL's ?ship / ?system / ?char overrides, the
 * saved game, and the scenario's chär "player start". A fresh pilot
 * gets the chär's credits, date, OnStart control bits, legal statuses
 * and combat rating; a saved pilot gets its state restored
 * (nova_plugin/pilot/save_game.ts's restorePlayerState).
 *
 * Also stashes what the save carries that no component holds until a
 * world exists: the escorts (as encoded blobs, decoded at the first
 * system entry — see FleetLedger.restoredSave) and the control-bit
 * namespace context the save is written back through.
 */
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import {
    ControlBitResolver, makeControlBitHooks, NCBParseError, runNCBSet, commitActiveRanks,
    ControlBitsComponent,
} from '../nova_plugin/ncb/index.js';
import {
    playerDiscovery, PlayerShipSelector, CreditsComponent, GameDateComponent,
    ControlledByComponent, StrictPlayComponent, PlayerNamesComponent,
    PlayerNames, derivedShipName, sanitizePlayerName, sanitizeShipName,
    alwaysDominatedStellars, DominatedComponent, newPilotKnownSystems,
} from '../nova_plugin/player/index.js';
import { displayName } from '../nova_plugin/core/index.js';
import { makeShip, OutfitsStateComponent } from '../nova_plugin/ship/index.js';
import {
    resolveNumberedResource, setStringPrefix, systemDiscoveryOperators,
} from '../nova_plugin/missions/index.js';
import {
    initialRecordsFromGovtStatuses, CombatRatingComponent, LegalGeography,
    LegalRecordsComponent, lawSystemOf,
} from '../nova_plugin/reputation/index.js';
import {
    getActiveSaveKey, loadSave, missingSaveContent, MissingSaveContentError,
    normaliseBuiltInAmmo,
    resetSave, restoreClientSaveState, restorePlayerState, savedFleetArmament,
    savedLoadout, withoutStaleEscortWeapons,
} from '../nova_plugin/pilot/index.js';
import { ensurePlayerStateComponents } from '../spaceport/mission_session.js';
import { systemVisible } from '../spaceport/system_graph_data.js';
import { fateChooser } from '../spaceport/debug_odds_setting.js';
import { clearPilotProfile, loadPilotProfile } from '../title/client_prefs.js';
import { chooseChar } from '../title/char_choice.js';
import { getActivePilot, touchPilotBySaveKey } from '../title/pilot_registry.js';
import {
    recordLoadAnyway, withoutMissingContent,
} from '../title/pilot_quarantine.js';
import { dateAffixesOf, setCurrentDateAffixes } from './date_affixes.js';
import type { ClientRuntime } from './runtime.js';

export interface PlayerStart {
    /** The player's ship, fully built, ready for its first system entry. */
    readonly ship: Entity;
    /** The system to enter first. */
    readonly systemId: string;
}

/** How the title asked for this entry. */
export interface PlayerStartOptions {
    /**
     * The player chose LOAD ANYWAY on the missing-content notice (#131):
     * a save naming content the served data does not define is flown
     * without it instead of being refused, and the load is recorded in
     * the pilot's history first (title/pilot_quarantine.ts).
     */
    readonly loadAnyway?: boolean;
    /**
     * The pauses before each retry of the systems-and-governments load an
     * older save's legal records need (see {@link LegalRecordsUnavailableError});
     * defaults to {@link GEOGRAPHY_RETRY_DELAYS_MS}. For tests.
     */
    readonly geographyRetryDelaysMs?: readonly number[];
}

/**
 * The pauses, in ms, before each retry of the systems-and-governments
 * load (loadGeography in preparePlayerStart). A transport failure is not
 * cached, so a retry can succeed where the first try did not.
 */
export const GEOGRAPHY_RETRY_DELAYS_MS: readonly number[] = [250, 1000];

/**
 * The start was refused: the save holds per-government legal records from
 * before records were kept per system (save v5 or older, parked as
 * `govtRecords` by the v6 migration), and the systems and governments
 * needed to place them could not be loaded even after retries. Going on
 * without them would start the pilot with every record at its default,
 * and the first save would make that permanent (issue #463), so nothing
 * is restored and nothing is written: the stored save stays exactly as it
 * is, and Enter Ship can be tried again.
 */
export class LegalRecordsUnavailableError extends Error {
    constructor(cause: unknown) {
        super('The star systems and governments this pilot\'s legal records '
            + 'need could not be loaded.');
        this.name = 'LegalRecordsUnavailableError';
        this.cause = cause;
    }
}

/** Whether `e` is a {@link LegalRecordsUnavailableError}. */
export function isLegalRecordsUnavailableError(e: unknown):
    e is LegalRecordsUnavailableError {
    return e instanceof LegalRecordsUnavailableError;
}

/** What the title tells the player when the start was refused that way. */
export const LEGAL_RECORDS_UNAVAILABLE_NOTICE = 'The game could not load the '
    + 'star systems your pilot\'s legal record needs, so the pilot was not '
    + 'entered. Nothing has been changed. Try Enter Ship again in a moment.';

/**
 * Builds the player for a new session. Side effects, all of them
 * deliberate: `?reset` wipes the save and profile first; the save's
 * client-local state (the discovery record) is restored; the checkpoint
 * baseline is loaded and the recorder installed; the save's escorts and
 * control-bit context are stashed on the runtime for the session.
 */
export async function preparePlayerStart(runtime: ClientRuntime,
    query: URLSearchParams, ownerUuid: () => string | undefined,
    options: PlayerStartOptions = {}): Promise<PlayerStart> {
    const { gameData, fleet, saves } = runtime;
    const ids = await gameData.ids;
    // How this server namespaced the plug-ins' control bits: needed to
    // read a save's (namespace, bit) pairs and to write them.
    const controlBitResolver = new ControlBitResolver(
        await gameData.controlBitNamespaces);
    saves.controlBits = { resolver: controlBitResolver, parked: [] };

    // ?reset wipes the save before we read it, so a bad session can be
    // recovered by adding &reset to the URL.
    if (query.has('reset')) {
        resetSave();
        clearPilotProfile();
        console.info('Cleared the saved game (?reset).');
    }

    // The saved game (if any) provides defaults; explicit URL params
    // override it. A corrupt or old-version save is quarantined by
    // loadSave and we fall back to defaults.
    let save = loadSave();
    let loadedAnyway = false;
    if (save) {
        // A save naming a ship or outfit (its own, a hire's or an
        // escort's) the served game data does not
        // define — a plug-in that was installed when it was written and
        // is not now — is refused HERE, before any of it is applied. The
        // fallbacks below would otherwise put the pilot in the chär's
        // ship and the first save trigger would write that substitute
        // over the pilot's own. The title flow quarantines the pilot
        // (title/pilot_quarantine.ts); the save stays exactly as it is.
        const missing = missingSaveContent(save, ids);
        if (missing.length > 0) {
            if (!options.loadAnyway) {
                throw new MissingSaveContentError(missing);
            }
            // ...unless the player chose Load Anyway on that notice. The
            // save as it was goes into the pilot's history first (the
            // ruling's history event, and the way back once the plug-in
            // is reinstalled); then a missing ship falls back to the
            // chär's below, exactly as before #131, missing outfits are
            // left off, and hires and escorts with no hull are let go. A
            // history that cannot be written refuses the load instead
            // (LoadAnywayNotRecordedError), with nothing changed.
            console.warn('Loading anyway without missing content:',
                missing.map(m => m.id).join(', '));
            await recordLoadAnyway(getActiveSaveKey(), save, missing);
            save = withoutMissingContent(save, missing);
            loadedAnyway = true;
        }
        save = {
            ...save,
            escorts: withoutStaleEscortWeapons(save.escorts,
                new Set(ids.Weapon)),
        };
        // A built-in weapon's stock ammo written as an implicit magazine
        // when its supply has a real ammo oütf (a parser bug: the Raven
        // Turret's rounds as nova:139:builtInAmmo rather than oütf 143)
        // becomes that oütf, on the flown ship and every stored one
        // (save_built_in_ammo.ts). A no-op for any other save.
        save = await normaliseBuiltInAmmo(save, {
            outfitIds: ids.Outfit,
            getOutfit: id => gameData.data.Outfit.get(id)
                .catch(() => undefined),
            getWeapon: id => gameData.data.Weapon.get(id)
                .catch(() => undefined),
            getShip: id => gameData.data.Ship.get(id)
                .catch(() => undefined),
        });
        // Client-local state the save carries but no component holds:
        // the star-system discovery record (discovery_store.ts).
        restoreClientSaveState(save);
    }
    // The pilot is being flown: stamp it, so the Open Pilot list (sorted
    // by recency) puts it first. After the missing-content refusal above,
    // so a pilot that could not be loaded keeps its place.
    touchPilotBySaveKey(getActiveSaveKey());
    // The pilot's checkpoint history: baseline for the in-flight change
    // detector, and the recorder for the landed venues' requests.
    saves.loadCheckpointBaseline();
    saves.installCheckpointRecorder();
    // Hand the saved escorts to the first system entry, which is the
    // only place with a serializer to decode them. Deliberately NOT
    // gated on `usingSavedShip`: escorts are ships of their own and
    // belong to the pilot, not to the hull they were flying beside, so a
    // ?ship= override keeps them. What bays this pilot actually owns is
    // resolved once here (the escorts themselves decode at a system
    // entry later, where there is no chance to await game data), from
    // the SAVE's outfits rather than from the hull we are about to build,
    // because the question is what the pilot had when the fighters were
    // written down — a ?ship= override must not change the answer.
    fleet.restoredSave = save
        ? {
            escorts: save.escorts,
            playerUuid: save.playerUuid,
            armament: save.escorts.length > 0
                ? await savedFleetArmament(save.outfits,
                    id => gameData.data.Outfit.get(id))
                : undefined,
        }
        : undefined;

    // The pilot's profile: its chär (below), strict play and names.
    const profile = getActivePilot()?.profile ?? loadPilotProfile();
    // A fresh pilot starts from a chär "player start": ship, credits,
    // date, systems, and its OnStart control bits. ?char=nova:129 picks
    // one; otherwise the one chosen in the New Pilot dialog (stored on
    // the profile), otherwise the scenario's default (title/char_choice).
    let playerStart;
    try {
        if (ids.PlayerStart.length > 0) {
            const starts = await Promise.all(ids.PlayerStart.map(
                id => gameData.data.PlayerStart.get(id)));
            playerStart = chooseChar(starts, query.get('char'),
                profile?.char);
        }
    } catch (e) {
        console.warn('Failed to load player starts:', e);
    }
    // Every date the session shows wears the chär's prefix and suffix.
    setCurrentDateAffixes(dateAffixesOf(playerStart));

    // ?ship=nova:164 picks the player's ship; otherwise the saved ship,
    // otherwise the chär's starting ship, otherwise a random one.
    const requestedShip = query.get('ship');
    const savedShipValid = save && ids.Ship.includes(save.ship);
    const startShipValid = playerStart && ids.Ship.includes(playerStart.ship);
    let shipId = savedShipValid
        ? save!.ship
        : startShipValid
            ? playerStart!.ship
            : ids.Ship[Math.floor(Math.random() * ids.Ship.length)];
    // Only restore outfits when we actually use the saved ship: outfits
    // belong to a specific ship type.
    let usingSavedShip = savedShipValid;
    if (requestedShip) {
        if (ids.Ship.includes(requestedShip)) {
            shipId = requestedShip;
            usingSavedShip = save?.ship === requestedShip;
        } else {
            console.warn(`Unknown ship id '${requestedShip}'. Using ${shipId}.`);
        }
    }
    if (loadedAnyway) {
        // The history's newest checkpoint is the save as it was; the
        // in-flight change detector must compare against this hull.
        saves.rebaseCheckpointShip(shipId);
    }
    const shipData = await gameData.data.Ship.get(shipId);
    const ship = makeShip(shipData);
    // Restore owned outfits onto the ship. The staging derivers skip a
    // component that is already present, so setting OutfitsStateComponent
    // here preserves the saved loadout instead of the ship's stock one.
    // An EMPTY saved list is a loadout too: a pilot who sold everything
    // reopens with nothing, not with the stock outfits (issue #419). Only
    // a save that holds no list at all leaves the hull its stock ones
    // (savedLoadout).
    const loadout = usingSavedShip && save ? savedLoadout(save) : undefined;
    if (loadout) {
        ship.components.set(OutfitsStateComponent, loadout);
    }
    // The CURRENT connection's uuid, read now (all the awaits above can
    // outlive a reconnect, #354). The startup insertion re-stamps it again
    // with whatever is current then (fleet_insertion.ts), and the held
    // fleet follows any later change (client/identity.ts).
    const owner = ownerUuid();
    if (owner !== undefined) {
        ship.components.set(MultiplayerData, { owner });
    }
    ship.components.set(PlayerShipSelector, undefined);
    if (owner !== undefined) {
        ship.components.set(ControlledByComponent, { peerId: owner });
    }

    // Player state: restore it from the save, or start a fresh pilot
    // from the chär (credits, date, OnStart control bits, starting legal
    // statuses and combat rating).
    // THE RÄNK TABLE, warmed before either branch. Both of them resolve
    // ränk data synchronously through `getCached` — the chär OnStart's
    // Kxxx cascades, and the 0x0100 suppression facts baked into synced
    // state for the simulation (rank_logic.ts) — and a cold read there
    // would silently skip a cascade or bake an empty privilege set. The
    // table is tiny (a few dozen resources, batched into one POST), and
    // this is the one place in a session that can afford to wait for it.
    try {
        await Promise.all(ids.Rank.map(id => gameData.data.Rank.get(id)));
    } catch (e) {
        console.warn('Failed to load the rank table:', e);
    }
    const getRank = (id: string) => gameData.data.Rank.getCached(id);
    // Every sÿst and gövt, for the per-system legal records (ruling #380):
    // an older save's per-govt records seed the systems each govt owns,
    // and a chär's starting statuses land in the systems of its govts.
    // Only needed for those two, so loaded only then (the browser has the
    // systems warm from the preload bundle anyway).
    // Tried again after the pauses of GEOGRAPHY_RETRY_DELAYS_MS: one
    // failed request (a server restart, a dropped connection) must not
    // decide what a pilot's records are.
    const loadGeographyOnce = async () => {
        const [systems, govts] = await Promise.all([
            Promise.all([...ids.System].sort().map(
                id => gameData.data.System.get(id))),
            Promise.all([...ids.Govt].sort().map(async id =>
                [id, await gameData.data.Govt.get(id)] as const)),
        ]);
        return new LegalGeography(systems.map(lawSystemOf), govts);
    };
    let geographyError: unknown;
    const loadGeography = async () => {
        const delays = options.geographyRetryDelaysMs
            ?? GEOGRAPHY_RETRY_DELAYS_MS;
        for (let attempt = 0; ; attempt++) {
            try {
                return await loadGeographyOnce();
            } catch (e) {
                geographyError = e;
                if (attempt >= delays.length) {
                    console.warn('Failed to load the systems for legal '
                        + 'records:', e);
                    return undefined;
                }
                await new Promise(resolve =>
                    setTimeout(resolve, delays[attempt]));
            }
        }
    };
    if (save) {
        const parkedRecords = (save.govtRecords?.length ?? 0) > 0;
        const geography = parkedRecords ? await loadGeography() : undefined;
        if (parkedRecords && !geography) {
            // Refused before anything is restored or written (issue #463):
            // see LegalRecordsUnavailableError.
            throw new LegalRecordsUnavailableError(geographyError);
        }
        saves.controlBits.parked = restorePlayerState(ship, save,
            controlBitResolver, getRank, geography).parkedControlBits;
    } else if (playerStart) {
        // chär Govt1-4/Status1-4: the status applies in the systems of the
        // govt and its allies, negated in its enemies' (system_records.ts).
        // The pilot-file importer extracts the same shape, so a future
        // pilot import lands here too.
        const geography = await loadGeography();
        if (geography) {
            ship.components.set(LegalRecordsComponent,
                initialRecordsFromGovtStatuses(
                    playerStart.govtStatuses, geography));
        }
        ship.components.set(CombatRatingComponent,
            { kills: Math.max(0, playerStart.combatRating) });
        ship.components.set(GameDateComponent, { ...playerStart.date });
        ship.components.set(CreditsComponent,
            { credits: playerStart.credits });
        // spöb Flags2 0x0020, "Stellar is always dominated": a new pilot
        // starts dominating each one (alwaysDominatedStellars, a GUESS). No
        // stock stellar sets it; the scan only costs a brand-new pilot.
        try {
            const always = alwaysDominatedStellars(await Promise.all(
                [...ids.Planet].sort().map(id => gameData.data.Planet.get(id))));
            if (always.length > 0) {
                ship.components.set(DominatedComponent, always);
            }
        } catch (e) {
            console.warn('Failed to load the stellars for domination:', e);
        }
        const bits = new Set<number>();
        const startRanks = new Set<string>();
        try {
            // New-pilot setup is player-local; plain randomness is fine
            // for R(a b) here (see the outfitter's runSetString). A chär
            // OnStart may grant a rank (Kxxx); the cascades need rank
            // data, which is fetched on demand from the cache. It may
            // also hand the pilot a piece of the map (Xxxx). This branch
            // only runs when there is no save to restore — a BRAND NEW
            // pilot — and the store is already pointed at that pilot's
            // own key (discovery_store's setDiscoveryStorageKey, which
            // save_game drives), so writing straight through is the
            // whole of the effect and it lands on the right pilot.
            const startSystemIds = new Set(ids.System);
            const startRankIds = new Set(ids.Rank);
            // Bare numbers in the OnStart string are scoped to the
            // plug-in that WROTE the chär (setStringPrefix — its
            // writerPrefix, not its id's prefix) and resolve stock-first
            // like every other numeric reference
            // (resolveNumberedResource). The id lists stand in as the
            // exists lookups so the resolution cannot depend on cache
            // warmth.
            const charPrefix = setStringPrefix(playerStart);
            runNCBSet(playerStart.onStart,
                makeControlBitHooks(bits, undefined, {
                    active: startRanks,
                    resolveId: id => resolveNumberedResource(id, charPrefix,
                        globalId => startRankIds.has(globalId)),
                    getRank,
                }, systemDiscoveryOperators(playerDiscovery,
                    charPrefix, id => startSystemIds.has(id))),
                // R(a b) follows the debug "Fate"
                // (spaceport/debug_odds_setting.ts).
                fateChooser(Math.random));
        } catch (e) {
            if (e instanceof NCBParseError) {
                console.warn('Bad chär OnStart string:', e);
            } else {
                throw e;
            }
        }
        ship.components.set(ControlBitsComponent, bits);
        commitActiveRanks(ship, startRanks, getRank);
    }
    ensurePlayerStateComponents(ship);
    // Strict play, from the pilot's profile (the New Pilot dialog's box,
    // or an imported original pilot's flag). It goes on the entity, not
    // into a client-side branch, so the top-speed cut it brings rides the
    // player's insertion record and every peer simulates it alike
    // (StrictPlayComponent).
    if (profile?.strict) {
        ship.components.set(StrictPlayComponent, {});
    } else {
        ship.components.delete(StrictPlayComponent);
    }
    // The pilot's and the ship's names (player_names.ts), on the entity
    // for the same reason: every peer reads the same names. The pilot's
    // is the profile's; the ship's is the save's (restorePlayerState put
    // it there), else the derived "<type> <ship number>" a pilot has
    // before naming a ship (a new pilot, or a save from before names),
    // which the next save then keeps.
    ship.components.set(PlayerNamesComponent, startingPlayerNames(
        ship.components.get(PlayerNamesComponent), profile?.name,
        displayName(shipData.name || shipId), profile?.shipNumber));

    // ?system=nova:131 picks the starting system; otherwise the saved
    // system, otherwise the chär's start system, otherwise the default.
    const requestedSystem = query.get('system');
    const startSystems = playerStart?.systems.filter(
        id => ids.System.includes(id)) ?? [];
    let systemId = (save && ids.System.includes(save.system))
        ? save.system
        : startSystems.length > 0
            ? startSystems[Math.floor(Math.random() * startSystems.length)]
            : 'nova:130';
    if (requestedSystem) {
        if (ids.System.includes(requestedSystem)) {
            systemId = requestedSystem;
        } else {
            console.warn(`Unknown system id '${requestedSystem}'. `
                + `Using ${systemId}.`);
        }
    }
    if (!save) {
        // A brand-new pilot already knows its start system and every
        // system linked to it that it can see, as the original's New
        // Pilot writes them (discovery.ts newPilotKnownSystems), judged
        // by the bits the chär's OnStart left. The store is pointed at
        // this pilot's own key already (see the OnStart note above).
        try {
            const start = await gameData.data.System.get(systemId);
            const links = start.links.filter(link => ids.System.includes(link));
            const linked = new Map(await Promise.all(links.map(async link =>
                [link, await gameData.data.System.get(link)] as const)));
            const bits = ship.components.get(ControlBitsComponent) ?? new Set();
            for (const id of newPilotKnownSystems(systemId, links,
                link => systemVisible(linked.get(link)!, bits))) {
                playerDiscovery.markVisited(id);
            }
        } catch (e) {
            console.warn('Failed to load the start system\'s links:', e);
        }
    }
    return { ship, systemId };
}

/**
 * The names a player's ship starts a session with: the profile's pilot
 * name, and the stored ship name or else the derived one. Pure, for specs.
 */
export function startingPlayerNames(stored: PlayerNames | undefined,
    pilotName: string | undefined, shipType: string,
    shipNumber: number | undefined): PlayerNames {
    const names: PlayerNames = {
        ship: sanitizeShipName(stored?.ship)
            ?? derivedShipName(shipType, shipNumber),
    };
    const pilot = sanitizePlayerName(pilotName);
    if (pilot !== undefined) {
        names.pilot = pilot;
    }
    return names;
}
