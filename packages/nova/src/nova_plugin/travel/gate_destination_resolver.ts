import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { evaluateNCBTest } from '../ncb/index.js';

/** One system that lists a spöb, with that system's Visibility test. */
interface ContainingSystem {
    id: string;
    visibility: string;
}

/** A sÿst Visibility test against the player's bits (blank = visible; a
 * malformed expression fails open, as on the star map). */
function systemVisible(visibility: string, bits: ReadonlySet<number>)
    : boolean {
    if (visibility.trim() === '') {
        return true;
    }
    try {
        return evaluateNCBTest(visibility, { getBit: bit => bits.has(bit) });
    } catch {
        return true;
    }
}

/**
 * Resolves a hypergate/wormhole destination spöb to the system that contains
 * it, and resolves a wormhole's exit — among its HyperLinks, or for a
 * link-less wormhole among every other link-less one — to an exit in a
 * system the traveller can see.
 *
 * This runs on the browser main thread (in the FinishJumpEvent-style transit
 * handler), which — unlike the deterministic sim worker — can freely await the
 * whole game-data catalog. The sim already made the *draw* deterministically
 * (and, for a wormhole with links, a provisional pick over all of them); this
 * maps that draw onto a concrete (system, gate) pair under the travelling
 * ship's control bits. The index is built once and cached.
 *
 * WHY THE BITS DECIDE THE EXIT, NOT ONLY THE SYSTEM. A plug-in that swaps a
 * system for an NCB-stacked copy (EVN Bible, sÿst Visibility) gives each copy
 * its OWN wormhole, and links the far-side wormhole to every copy's, because
 * only one copy exists at a time: ARPIA's NGC-1317 Wormhole (arpia:520) links
 * to arpia:521 in P-153 (arpia:771, "!b983" as the plug-in writes it) and to
 * arpia:532 in "P-153;after Scheall" (arpia:784, "b983"). Drawing over both
 * sent a pilot without b983 into the copy that does not exist for him half
 * the time, whose Arpia-owned hypergate offered no route (every gate it links
 * to is in a b983 system) — playtest 2026-11-28, "can't get to Culuria". A
 * system the player cannot see is not there, so a wormhole exit inside one
 * is not an exit.
 */
export class GateDestinationResolver {
    /** spöb global id -> every system that lists it, in id order. */
    private spobToSystems = new Map<string, ContainingSystem[]>();
    /** Global ids of link-less wormholes (random-wormhole exits). */
    private randomWormholes: string[] = [];
    /** A linked wormhole's spöb global id -> its exits (its HyperLinks, in
     * the order the sim draws over them). */
    private wormholeLinks = new Map<string, readonly string[]>();
    private buildPromise?: Promise<void>;

    constructor(private gameData: SimulationGameDataInterface) { }

    private async build(): Promise<void> {
        const ids = await this.gameData.ids;
        // Map every spöb to its containing systems. A gate is usually in
        // ONE system, but a system replaced by an NCB-swapped copy lists
        // the same gate in every copy: HG-Aurora (nova:1414) is in the
        // pre-coup Aurora nova:315 ("!b323") and the post-coup Aurora
        // nova:603 ("b323"), HG-Heraan (nova:1415) in nova:344 / 540 /
        // 604. systemOf picks among them with the player's bits.
        const systems = await Promise.all(
            ids.System.map(id => this.gameData.data.System.get(id)));
        for (const system of [...systems].sort(
            (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
            for (const spob of system.planets) {
                const all = this.spobToSystems.get(spob) ?? [];
                all.push({
                    id: system.id,
                    visibility: system.visibility ?? '',
                });
                this.spobToSystems.set(spob, all);
            }
        }
        // Collect the link-less wormholes (a random wormhole exits at another
        // link-less wormhole — EVN Bible p. 61). Stable order (id order) so the
        // seeded draw resolves identically wherever it is computed.
        const planets = await Promise.all(
            ids.Planet.map(id => this.gameData.data.Planet.get(id)));
        for (const planet of planets) {
            if (planet.gate?.kind !== 'wormhole') {
                continue;
            }
            if (planet.gate.destinations.length === 0) {
                this.randomWormholes.push(planet.id);
            } else {
                this.wormholeLinks.set(planet.id, planet.gate.destinations);
            }
        }
        this.randomWormholes.sort();
    }

    private ensureBuilt(): Promise<void> {
        if (!this.buildPromise) {
            this.buildPromise = this.build();
        }
        return this.buildPromise;
    }

    /**
     * The system global id that contains the given spöb — THE COPY THE
     * PLAYER CAN SEE under `bits` when the spöb is listed by several
     * NCB-stacked copies of one system — or undefined.
     *
     * EVN Bible, sÿst Visibility: replacing a system with a copy "will work
     * fine as long as they have the exact same coordinates (that's how Nova
     * knows to update the hyper links, etc.)". The copies are not
     * interchangeable: post-coup Aurora (nova:603) holds the Heraan-ruled
     * Aurora (spöb nova:439) where the Auroran string continues, pre-coup
     * Aurora (nova:315) the old one (nova:338). Taking the first copy in id
     * order, as this did, dropped every hypergate traveller into the
     * pre-coup systems for good, where "Speak With Polaris" (mïsn nova:680,
     * AvailStel 439) can never be offered (playtest, 2026-11-27).
     *
     * The rule is MissionUniverse.systemIdOfPlanet's, and `bits` is
     * required for the same reason (#325): the first visible copy in id
     * order; when no copy is visible, the first with a blank Visibility,
     * else the first.
     */
    async systemOf(spob: string, bits: ReadonlySet<number>)
        : Promise<string | undefined> {
        await this.ensureBuilt();
        const all = this.spobToSystems.get(spob);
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

    /** Whether some system listing `spob` is visible under `bits`. */
    private inVisibleSystem(spob: string, bits: ReadonlySet<number>)
        : boolean {
        return (this.spobToSystems.get(spob) ?? []).some(({ visibility }) =>
            systemVisible(visibility, bits));
    }

    /**
     * Where a ship with control bits `bits` comes out of wormhole `from`,
     * given what the sim's GateDepartureSystem drew for the entry: `drawn`
     * (its pick over ALL the wormhole's links, or null for a link-less
     * wormhole) and the replicated [0,1) `randomDraw` behind it.
     *
     * A WORMHOLE WITH LINKS exits at one of the links whose system the ship
     * can see, chosen by the same draw: `open[floor(randomDraw * open.length)]`.
     * When every link is open that IS the sim's pick (the sim computes
     * `links[floor(randomDraw * links.length)]` over the same list), so the
     * stock data and every plug-in that does not stack its wormholes resolve
     * exactly as before, and a follower inside a held WormholeWindow (same
     * draw, same bits) still comes out where the leader did. When NO link is
     * open the sim's pick stands (systemOf then falls back as it always has)
     * rather than stranding the ship.
     *
     * A LINK-LESS wormhole exits at a random other link-less wormhole
     * ({@link randomWormholeExit}).
     */
    async wormholeExit(from: string, drawn: string | null,
        randomDraw: number, bits: ReadonlySet<number>)
        : Promise<string | undefined> {
        await this.ensureBuilt();
        if (drawn === null) {
            return this.randomWormholeExit(from, randomDraw, bits);
        }
        const links = this.wormholeLinks.get(from);
        if (!links || !links.includes(drawn)) {
            return drawn;
        }
        const open = links.filter(spob => this.inVisibleSystem(spob, bits));
        if (open.length === 0) {
            return drawn;
        }
        return open[Math.floor(randomDraw * open.length)];
    }

    /**
     * Picks a random link-less wormhole exit for a random wormhole, using the
     * sim's replicated [0,1) draw so the choice is deterministic. `from` is the
     * departure wormhole, excluded so a random wormhole never dumps the ship
     * back where it started (unless it is the only one). Only wormholes in a
     * system visible under `bits` are candidates (see the class comment),
     * unless none is, when the whole pool is.
     */
    async randomWormholeExit(from: string, randomDraw: number,
        bits: ReadonlySet<number>): Promise<string | undefined> {
        await this.ensureBuilt();
        const visible = this.randomWormholes.filter(w =>
            this.inVisibleSystem(w, bits));
        const all = visible.length > 0 ? visible : this.randomWormholes;
        const candidates = all.filter(w => w !== from);
        const pool = candidates.length > 0 ? candidates : all;
        if (pool.length === 0) {
            return undefined;
        }
        return pool[Math.floor(randomDraw * pool.length)];
    }
}
