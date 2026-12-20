import { CronData } from 'novadatainterface/cron_data';
import { GovtData } from 'novadatainterface/govt_data';
import { MissionData } from 'novadatainterface/mission_data';
import { PlanetData } from 'novadatainterface/planet_data';
import { RankData } from 'novadatainterface/rank_data';
import { SystemData } from 'novadatainterface/system_data';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { displayName, isInhabited } from '../nova_plugin/core/index.js';
import { evaluateNCBTest } from '../nova_plugin/ncb/index.js';
import { StellarInfo, stellarInfoOf, SystemInfo } from '../nova_plugin/missions/index.js';
import { LegalGeography, lawSystemOf } from '../nova_plugin/reputation/index.js';
import { missionDataId } from '../nova_plugin/player/index.js';
import { loadOrSkip } from './skip_failed_loads.js';

/** A system's Visibility test against the player's bits (blank = visible;
 * a malformed expression fails open, like stellarVisible). */
function systemVisible(visibility: string, bits: ReadonlySet<number>): boolean {
    if (visibility.trim() === '') {
        return true;
    }
    try {
        return evaluateNCBTest(visibility, { getBit: bit => bits.has(bit) });
    } catch {
        return true;
    }
}

/** Maps over `items` with at most `concurrency` calls in flight. */
export async function pooledMap<T, R>(items: readonly T[],
    map: (item: T) => Promise<R>, concurrency = 12): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const index = next++;
            results[index] = await map(items[index]);
        }
    }
    await Promise.all(Array.from(
        { length: Math.min(concurrency, items.length) }, worker));
    return results;
}

/**
 * The stellars a story change can remove (#302): those that some stacked
 * copy of their system does not hold. EVN Bible, mïsn: "if you have
 * multiple systems that occupy the same coordinates at different times in
 * the game and not all of them contain stellar object X, no missions will
 * use stellar object X as their random destination."
 *
 * Stacked copies are the sÿsts at one map position, whatever their names
 * and Visibility (the Bible's own test is the coordinates; every stock
 * stack also shares a display name).
 *
 * GUESS (unmeasured on the original): a copy "contains stellar object X"
 * when it lists X itself OR a stellar of the same displayed name, X's
 * duplicate, where a landing completes a mission frozen to X (sameStellar;
 * the Bible's TravelStel "duplicate stellar" rule). Read by resource id
 * alone, the rule would bar 111 of the 411 placed stock stellars, among
 * them every stellar of a system whose copies each hold their own spöb
 * ids; read this way it bars 26, the ones a story really removes or
 * renames (Nirvana and UHP-1002 in the Procyon copies; Brass, which
 * becomes Nova).
 *
 * A stellar no loaded sÿst lists is not in the result.
 */
export function transientStellars(
    systems: readonly Pick<SystemData, 'position' | 'planets'>[],
    planetName: (planetId: string) => string | undefined): Set<string> {
    const stacks = new Map<string, string[][]>();
    for (const system of systems) {
        const key = `${system.position[0]}|${system.position[1]}`;
        const stack = stacks.get(key) ?? [];
        stack.push(system.planets);
        stacks.set(key, stack);
    }
    const nameOf = (planetId: string) => {
        const name = planetName(planetId);
        return name === undefined ? undefined : displayName(name);
    };
    const transient = new Set<string>();
    for (const stack of stacks.values()) {
        if (stack.length < 2) {
            continue;
        }
        const names = stack.map(planets => new Set(
            planets.map(nameOf).filter(name => name !== undefined)));
        for (const [index, planets] of stack.entries()) {
            for (const planetId of planets) {
                const name = nameOf(planetId);
                const everywhere = stack.every((others, other) =>
                    other === index || others.includes(planetId)
                    || (name !== undefined && names[other].has(name)));
                if (!everywhere) {
                    transient.add(planetId);
                }
            }
        }
    }
    return transient;
}

/**
 * The static data the mission system needs, loaded once per session
 * and shared by the mission computer, the bar, and landing
 * processing: every mission (for offers and for Sxxx lookups), every
 * planet (for random/govt-ranged destinations and name expansion),
 * every system (for planet -> system mapping), and every govt (for
 * stellar matching).
 *
 * Player-local display-side data; the simulation never reads this.
 */
export class MissionUniverse {
    missions: MissionData[] = [];
    crons: CronData[] = [];
    /** Standard cargo display names (STR# 4000), parsed from any chär. */
    cargoNames: string[] = [];
    /** Their lowercase running-text variants (STR# 4001), for <CT>. */
    cargoNamesLower: string[] = [];
    stellarCandidates: StellarInfo[] = [];
    /** Systems, for special/aux ship spawn-system resolution. */
    systemInfos: SystemInfo[] = [];
    private systemInfosById = new Map<string, SystemInfo>();
    private missionsById = new Map<string, MissionData>();
    private planetsById = new Map<string, PlanetData>();
    private govtsById = new Map<string, GovtData>();
    private ranksById = new Map<string, RankData>();
    private systemsById = new Map<string, SystemData>();
    /**
     * Every oütf id (ids only, not the data), so a set string's bare
     * number can be resolved stock-first — `G135` in an Extra Outfits crön
     * is the stock IR Missile, `G464` in the next one is the plug-in's own
     * Siege Mine. See mission_logic's resolveNumberedResource.
     */
    private outfitIds = new Set<string>();
    /** The FIRST (id-sorted) system listing each placed planet. */
    private planetSystem = new Map<string, string>();
    /** EVERY system listing each placed planet, id-sorted, with its
     * Visibility expression — stacked duplicate systems (e.g. SPC-1421 as
     * nova:308 "!b995" and nova:765 "b995") share their stellars. */
    private planetSystems = new Map<string, { id: string, visibility: string }[]>();
    /** The Visibility expressions of every system a placed planet sits in. */
    private planetVisibilities = new Map<string, string[]>();
    /** Canonical "same stellar" key (name + map coords) per placed planet. */
    private stellarKeyById = new Map<string, string>();
    private geography?: LegalGeography;
    private loadPromise?: Promise<void>;

    private static instances =
        new WeakMap<SimulationGameDataInterface, MissionUniverse>();

    constructor(private gameData: SimulationGameDataInterface) { }

    /** One shared universe per game-data instance. */
    static shared(gameData: SimulationGameDataInterface): MissionUniverse {
        let universe = MissionUniverse.instances.get(gameData);
        if (!universe) {
            universe = new MissionUniverse(gameData);
            MissionUniverse.instances.set(gameData, universe);
        }
        return universe;
    }

    /**
     * How long a FAILED load stays cached before the next load() tries
     * again. Doubles per consecutive failure up to RETRY_BACKOFF_MAX_MS and
     * resets on success. Public so a spec can drive the retry without
     * waiting; the game never changes it.
     */
    retryBackoffMs = 1000;
    private static readonly RETRY_BACKOFF_MAX_MS = 30_000;
    private consecutiveFailures = 0;

    /**
     * Idempotent; concurrent callers share one load, and once it has
     * succeeded every later call returns the same resolved promise.
     *
     * A FAILED load is not cached forever. doLoad fetches every mïsn /
     * spöb / sÿst / gövt / crön / ränk, so one rejected resource (a 502, a
     * timeout, Chrome's ERR_INSUFFICIENT_RESOURCES under the first
     * landing's fetch storm) rejects the whole load — and with the
     * rejection cached, every later landing, jump-day, BBS, bar, mission
     * info and starmap open failed with the same stale error until the
     * page was reloaded (review finding #66). The underlying Gettable
     * already drops a failed id from ITS cache, so a retry is cheap and
     * only re-fetches what failed. The rejection is kept for a short,
     * growing backoff so a burst of callers during an outage doesn't
     * restart the fetch storm on every frame; after it, the next call
     * loads again. Callers must still cope with a load that has not
     * succeeded yet (they all catch and warn — the universe is simply not
     * there for that landing/open, and it will be for the next).
     *
     * ONE resource failing is not a failed load, though (#130): doLoad
     * skips (and logs) each id that rejects, and the load resolves with
     * everything else, so a plug-in's single unparseable mïsn cannot keep
     * the mission computer, the bar and the landing shut for the whole
     * session. Such a PARTIAL load is kept only for the same backoff, so a
     * transient per-id failure is still retried (the next load() after it
     * re-runs doLoad, which re-fetches just the ids the Gettable dropped).
     */
    load(): Promise<void> {
        if (!this.loadPromise) {
            const attempt: Promise<void> = this.doLoad().then(skipped => {
                if (skipped === 0) {
                    this.consecutiveFailures = 0;
                    return;
                }
                const backoff = this.scheduleRetry(attempt);
                console.warn(`Mission universe loaded without ${skipped} `
                    + `resource(s) that failed (see above); retrying them `
                    + `after ${backoff}ms.`);
            }, e => {
                const backoff = this.scheduleRetry(attempt);
                console.warn(`Mission universe load failed (attempt `
                    + `${this.consecutiveFailures}); retrying after `
                    + `${backoff}ms:`, e);
                throw e;
            });
            this.loadPromise = attempt;
        }
        return this.loadPromise;
    }

    /**
     * Counts a failed (or partial) attempt and lets the next load() re-run
     * doLoad once its backoff has passed. Returns the backoff.
     */
    private scheduleRetry(attempt: Promise<void>): number {
        this.consecutiveFailures++;
        const backoff = Math.min(
            this.retryBackoffMs * 2 ** (this.consecutiveFailures - 1),
            MissionUniverse.RETRY_BACKOFF_MAX_MS);
        const timer = setTimeout(() => {
            if (this.loadPromise === attempt) {
                this.loadPromise = undefined;
            }
        }, backoff);
        // Don't keep a node process (a spec) alive for the retry.
        (timer as { unref?: () => void }).unref?.();
        return backoff;
    }

    /**
     * Loads the whole universe, skipping (and logging) each resource that
     * fails to load, and answers how many were skipped. Only the id lists
     * themselves failing rejects it.
     *
     * Every field is assigned after the last await, so a re-run (see
     * load) swaps the universe over in one step rather than exposing a
     * half-updated one to a reader between awaits.
     */
    private async doLoad(): Promise<number> {
        const ids = await this.gameData.ids;
        const data = this.gameData.data;

        // Every id at once (#368). This used to be a 12-wide pool,
        // because firing thousands of parallel fetches made Chrome throw
        // ERR_INSUFFICIENT_RESOURCES — but the client's gets now coalesce
        // in BatchDataFetcher (everything issued in one tick is ONE
        // POST), so the pool no longer guarded anything and instead made
        // the universe cost ~ids/12 sequential round trips: about a
        // hundred on stock data, and the system entry awaits it
        // (prepareMissionShips).
        let skipped = 0;
        const each = async <T>(kind: string, list: readonly string[],
            load: (id: string) => Promise<T>): Promise<T[]> => {
            const loaded = await Promise.all(list.map(id =>
                loadOrSkip('Mission universe', kind, id, load)));
            const kept = loaded.filter((item): item is Awaited<T> =>
                item !== undefined);
            skipped += loaded.length - kept.length;
            return kept;
        };
        const [missions, planets, systems, govts, crons, ranks] =
            await Promise.all([
            each('mission', ids.Mission, async id =>
                [id, await data.Mission.get(id)] as const),
            each('planet', ids.Planet, async id =>
                [id, await data.Planet.get(id)] as const),
            each('system', ids.System, async id =>
                [id, await data.System.get(id)] as const),
            each('govt', ids.Govt, async id =>
                [id, await data.Govt.get(id)] as const),
            each('cron', ids.Cron, id => data.Cron.get(id)),
            each('rank', ids.Rank, async id =>
                [id, await data.Rank.get(id)] as const),
        ]);

        // Standard cargo names (STR# 4000) ride on every chär; read the
        // first available one, falling back to the built-in names.
        let cargoNames: string[] = [];
        let cargoNamesLower: string[] = [];
        try {
            const playerStartId = ids.PlayerStart[0];
            if (playerStartId) {
                const start = await data.PlayerStart.get(playerStartId);
                cargoNames = [...start.cargoNames];
                cargoNamesLower = [...start.cargoNamesLower];
            }
        } catch (e) {
            console.warn('Failed to load standard cargo names:', e);
        }

        this.missionsById = new Map(missions);
        this.planetsById = new Map(planets);
        this.systemsById = new Map(systems);
        this.govtsById = new Map(govts);
        this.ranksById = new Map(ranks);
        this.crons = crons;
        this.outfitIds = new Set(ids.Outfit);

        this.missions = [...this.missionsById.values()];
        this.cargoNames = cargoNames;
        this.cargoNamesLower = cargoNamesLower;

        // Only planets that appear in some system are candidate
        // destinations (spöbs can exist without being placed). Track every
        // containing system's Visibility expression (a stellar can be listed
        // by several stacked systems) so hidden duplicates stay out of
        // random destination sampling, and a canonical name+coords key so a
        // frozen duplicate id still completes on landing at its visible copy.
        this.planetSystem.clear();
        this.planetSystems.clear();
        this.planetVisibilities.clear();
        this.stellarKeyById.clear();
        for (const [systemId, system] of [...this.systemsById]
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
            for (const planetId of system.planets) {
                if (!this.planetSystem.has(planetId)) {
                    this.planetSystem.set(planetId, systemId);
                }
                const all = this.planetSystems.get(planetId) ?? [];
                all.push({ id: systemId, visibility: system.visibility });
                this.planetSystems.set(planetId, all);
                const vis = this.planetVisibilities.get(planetId) ?? [];
                vis.push(system.visibility);
                this.planetVisibilities.set(planetId, vis);
                const planet = this.planetsById.get(planetId);
                if (planet && !this.stellarKeyById.has(planetId)) {
                    const [x, y] = system.position;
                    this.stellarKeyById.set(planetId,
                        `${displayName(planet.name)}|${x}|${y}`);
                }
            }
        }
        const transient = transientStellars(
            [...this.systemsById.values()],
            id => this.planetsById.get(id)?.name);
        this.stellarCandidates = [...this.planetsById.values()]
            .filter(planet => this.planetSystem.has(planet.id))
            .map(planet => ({
                ...stellarInfoOf(planet),
                systemVisibilities:
                    this.planetVisibilities.get(planet.id) ?? [],
                ...(transient.has(planet.id) ? { transient: true } : {}),
            }));

        this.systemInfos = [...this.systemsById.values()].map(system => ({
            id: system.id,
            govt: system.govt,
            links: [...system.links],
        }));
        this.systemInfosById = new Map(
            this.systemInfos.map(info => [info.id, info]));
        this.geography = undefined;
        return skipped;
    }

    /**
     * Every loaded sÿst and gövt as the per-system legal records see them
     * (reputation/system_records.ts): the record changes the spaceport
     * makes past one system — a CompReward, a PayVal record cleaning, an
     * oütf ModType 21 — and the reads of a system's InitialRec. Built on
     * first use after each load; empty before the universe has loaded.
     */
    legalGeography(): LegalGeography {
        if (!this.geography) {
            this.geography = new LegalGeography(
                [...this.systemsById.values()].map(lawSystemOf),
                this.govtsById);
        }
        return this.geography;
    }

    getSystemInfo(systemId: string): SystemInfo | undefined {
        return this.systemInfosById.get(systemId);
    }

    /** Whether a loaded sÿst passes its Visibility test for these control
     * bits (blank = visible). An unknown id is not visible. */
    systemVisibleTo(systemId: string, bits: ReadonlySet<number>): boolean {
        const system = this.systemsById.get(systemId);
        return system !== undefined
            && systemVisible(system.visibility ?? '', bits);
    }

    /** A system's display name ("; note" suffix stripped), or undefined
     * for an unknown id. */
    systemName(systemId: string): string | undefined {
        const name = this.systemsById.get(systemId)?.name;
        return name === undefined ? undefined : displayName(name);
    }

    /** Whether two system ids are stacked duplicates of one system: same
     * name and map coordinates (see systemIdOfPlanet). The name is the
     * DISPLAYED one, "; note" suffix stripped (see sameStellar). */
    sameSystem(a: string, b: string): boolean {
        if (a === b) {
            return true;
        }
        const sa = this.systemsById.get(a);
        const sb = this.systemsById.get(b);
        return sa !== undefined && sb !== undefined
            && displayName(sa.name) === displayName(sb.name)
            && sa.position[0] === sb.position[0]
            && sa.position[1] === sb.position[1];
    }

    getMission(id: string): MissionData | undefined {
        // A mission slot key names its mission's data too: the copies an
        // `Sxxx` adds are keyed `<id>/<n>` (missionDataId, #437).
        return this.missionsById.get(missionDataId(id));
    }

    /** Whether an oütf with this global id exists (see outfitIds). */
    hasOutfit(id: string): boolean {
        return this.outfitIds.has(id);
    }

    /**
     * Whether {@link hasOutfit} can answer at all — false until `load()`
     * has populated the id list. The counterpart of {@link systemsLoaded},
     * and read for the same reason: a caller resolving a bare oütf number
     * must pass NO lookup rather than one that answers "nothing exists"
     * while the universe is unloaded, or every plug-in `Oxxx` naming a
     * stock outfit resolves to a phantom id under the plug-in's prefix.
     */
    get outfitsLoaded(): boolean {
        return this.outfitIds.size > 0;
    }

    /**
     * Whether a sÿst with this global id exists, so the `Exxx` / `Xxxx`
     * discovery operators can resolve their bare numbers stock-first and
     * ignore a number no loaded data set defines (mission_logic's
     * resolveExistingNumberedResource).
     */
    hasSystem(id: string): boolean {
        return this.systemsById.has(id);
    }

    /**
     * Whether {@link hasSystem} can answer at all — false until `load()`
     * has populated the systems.
     *
     * A caller resolving a bare sÿst number must pass NO lookup rather
     * than one that answers "nothing exists" while the universe is still
     * (or permanently) unloaded: no-lookup falls back to the writing
     * plug-in's own id, which is right for every stock `Xxxx` there is,
     * whereas "nothing exists" drops the operator entirely and the pilot
     * never gets the piece of map the mission promised. See
     * mission_logic's resolveExistingNumberedResource.
     */
    get systemsLoaded(): boolean {
        return this.systemsById.size > 0;
    }

    /**
     * The display name of a shïp type (its resource name, "; comment"
     * suffix hidden), for the <PST>/<PSN> identity wildcards. Undefined
     * when the ship can't be loaded — the wildcard falls back to its
     * generic default rather than breaking the dialog.
     */
    async shipTypeName(shipId: string): Promise<string | undefined> {
        try {
            return displayName((await this.gameData.data.Ship.get(shipId)).name);
        } catch {
            return undefined;
        }
    }

    getPlanet(id: string): PlanetData | undefined {
        return this.planetsById.get(id);
    }

    /**
     * A stellar to stand for `systemId` in a mission context that has no
     * landing of its own — the IN-FLIGHT offer a përs ship makes (mïsn
     * AvailLoc 2). The offer happens in open space, but the mission
     * machinery is written around "where is this being offered": AvailStel
     * is judged against it, ShipSyst -1 ("the system the mission was
     * offered in") is resolved through it, and the ActiveMission records
     * it as `acceptedAt`. Answering "somewhere in this system" is both
     * true and enough for all three.
     *
     * INHABITED FIRST, because AvailStel -1 — which every stock AvailLoc 2
     * mission uses — means "any inhabited stellar", and a system whose
     * first spöb happens to be a gas giant would silence the lot. Falls
     * back to any stellar, then to undefined for a system with none (the
     * caller then uses the neutral '<in-flight>' sentinel).
     *
     * IT MUST ROUND-TRIP, which is the subtle part: ShipSyst -1 is
     * resolved as systemIdOfStellar(the borrowed stellar), and spöbs are
     * shared between systems (the same rock listed by several sÿsts under
     * mutually-exclusive Visibility bits), so `planetSystem` — a
     * many-to-one map that keeps the FIRST system, in id order, to claim
     * a spöb (see load) — can map one straight back out to a different
     * system. A stellar that does not lead home is no use for standing in
     * for home, so those are skipped. The stock case: spöb 173 is listed
     * by all four Procyon copies (sÿst 1124, 1125, 1126 and 147, under
     * mutually exclusive bits) and planetSystem attributes it to 1124,
     * the id-sorted first, so the other three skip it.
     *
     * Deterministic: the first match in the system's own spöb order, not
     * a random pick, so two evaluations of the same offer agree.
     */
    stellarInSystem(systemId: string): string | undefined {
        const planets = this.systemsById.get(systemId)?.planets ?? [];
        let fallback: string | undefined;
        for (const planetId of planets) {
            const planet = this.planetsById.get(planetId);
            if (!planet || this.planetSystem.get(planetId) !== systemId) {
                continue;
            }
            fallback ??= planetId;
            if (isInhabited(stellarInfoOf(planet))) {
                return planetId;
            }
        }
        return fallback;
    }

    /** A system's spöb ids in resource order (empty for an unknown id). */
    systemPlanets(systemId: string): readonly string[] {
        return this.systemsById.get(systemId)?.planets ?? [];
    }

    getGovt(id: string): GovtData | undefined {
        return this.govtsById.get(id);
    }

    /** Every govt, sorted by id, for reputation ally/classmate scopes. */
    /** A rank's data by global id, for the Kxxx/Lxxx cascades. */
    getRank(id: string): RankData | undefined {
        return this.ranksById.get(id);
    }

    /** A crön's data by global id, for the active crons' Contribute
     * (player_contribute.ts). A scan of `crons`, which is short and which
     * callers may replace or extend. */
    getCron(id: string): CronData | undefined {
        return this.crons.find(cron => cron.id === id);
    }

    /** Every rank, for the player-info Honors page. */
    ranks(): Iterable<readonly [string, RankData]> {
        return this.ranksById;
    }

    govts(): Iterable<readonly [string, GovtData]> {
        return [...this.govtsById].sort(([a], [b]) => a < b ? -1 : 1);
    }

    planetName(id: string | null): string {
        if (!id) {
            return 'nowhere';
        }
        const name = this.planetsById.get(id)?.name;
        return name === undefined ? id : displayName(name);
    }

    /**
     * The system a stellar is in — the VISIBLE one, when the player's
     * control bits are known. Duplicate stellars are stacked in duplicate
     * systems under mutually exclusive Visibility expressions (mïsn 737's
     * return stellar Auroran LP I sits in both nova:308 "!b995" and
     * nova:765 "b995"); resolving ShipSyst -3/-4 or a map mark to the
     * copy the player cannot enter put the Moash fleet in a system the
     * player never sees. When no copy is visible, the id-sorted first
     * system with a blank Visibility, else the first.
     *
     * `bits` is REQUIRED (#325): the answer is the player's, and a caller
     * that forgot them silently got the pre-story copy (#65). A caller
     * that wants the no-bits pick passes an empty set.
     */
    systemIdOfPlanet(planetId: string,
        bits: ReadonlySet<number>): string | undefined {
        const all = this.planetSystems.get(planetId);
        if (!all || all.length === 0) {
            return undefined;
        }
        if (all.length === 1) {
            return all[0].id;
        }
        const visible = all.find(({ visibility }) =>
            systemVisible(visibility, bits));
        if (visible) {
            return visible.id;
        }
        return (all.find(({ visibility }) => visibility.trim() === '')
            ?? all[0]).id;
    }

    /**
     * Whether two stellar ids are the "same stellar" — identical name and
     * map coordinates — so landing on one fulfils a mission objective set
     * to the other (EVN Bible, TravelStel/ReturnStel duplicate rule).
     * Duplicate stellars are stacked at one system position under
     * mutually-exclusive Visibility bits, so name + containing-system
     * coordinates uniquely identifies a stellar across its copies.
     *
     * "Identical name" is the name the player SEES: the text before a
     * "; note" authoring suffix (displayName), which the original never
     * shows. Plug-ins tell their copies apart with it: ARPIA stacks six
     * Residios ("Residio", "Residio;b" ... "Residio;f", one per riddle
     * variant bit) holding "Culuria", "Culuria;b" ... "Culuria;f", and
     * its "Silent Mission - Find Residio" (mïsn arpia:925) names only the
     * first — ReturnStel "Culuria" (arpia:518), ShipSyst "Residio"
     * (arpia:769). Comparing raw names left five of the six variants
     * unwinnable: the observed ship never spawned and the landing never
     * completed (playtest 2026-11-28). Inferred from that data, not
     * measured on the original.
     */
    sameStellar(a: string, b: string): boolean {
        if (a === b) {
            return true;
        }
        const keyA = this.stellarKeyById.get(a);
        const keyB = this.stellarKeyById.get(b);
        return keyA !== undefined && keyA === keyB;
    }

    /**
     * The display name of the system a stellar is in — <DSY>/<RSY> and
     * every other "which system is that" a player reads. The PLAYER'S
     * system (#325): resolved through {@link systemIdOfPlanet} with their
     * bits, so a stellar stacked in NCB-duplicate systems is named by the
     * copy active for them — a plug-in that renames a story copy prints
     * the post-story name once the story has moved on.
     */
    systemNameOfPlanet(planetId: string | null,
        bits: ReadonlySet<number>): string {
        if (!planetId) {
            return 'nowhere';
        }
        const systemId = this.systemIdOfPlanet(planetId, bits);
        if (!systemId) {
            return 'deep space';
        }
        const name = this.systemsById.get(systemId)?.name;
        return name === undefined ? systemId : displayName(name);
    }
}
