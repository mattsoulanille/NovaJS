/**
 * ============================================================================
 * Which multiplayer room a system entry joins (bring-your-own data)
 * ============================================================================
 *
 * Every system is a room, named by the system id, and everybody in the
 * same system is in it. A room is pinned to ONE game-data set
 * (rollback_relay.ts data gate): a room the server archives to the
 * server's own files, any other room to its first joiner's files. Players
 * whose Nova Files and plug-ins differ cannot share a simulation, so
 * before a system entry joins the system's room this client asks the
 * server which data the room is pinned to (`/roomData/<room>.json`,
 * `null` while it is not):
 *
 *   not pinned, or pinned to this client's own data  ->  the system's room
 *   pinned to other data  ->  the player is told which files differ, and
 *       flies in `<system id>#<first 12 digits of its own fingerprint>`
 *       instead: the room of everybody else with exactly its files.
 *
 * The relay's join gate stays the hard guarantee (two different players
 * entering an empty room at the same instant both see it unpinned; the
 * second is refused and plays on alone, simulation_bridge_browser_
 * worker_entry.ts). See docs/byo_data.md.
 *
 * Client-local module: nothing here touches simulation state.
 */
import {
    DATA_FINGERPRINT_VERSION, describeDataManifestDiff, diffDataManifests,
    PluginResources, ResourceDigest,
} from 'novaparse/data_manifest';
import { roomDataPath, serverDataContentsPath } from '../common/game_data_paths.js';
import type { DataDeclaration } from '../communication/rollback_protocol.js';

/** How many fingerprint digits a partition room's name carries. */
export const PARTITION_DIGITS = 12;

/** The room of everyone in `systemId` whose data is `declaration`. */
export function partitionRoomName(systemId: string,
    declaration: DataDeclaration): string {
    return `${systemId}#${declaration.fingerprint.slice(0, PARTITION_DIGITS)}`;
}

/** A room's pinned data, as the server's /roomData route reports it. */
export type RoomData = DataDeclaration & { pinnedBy?: 'server' | 'players' };

/**
 * What the player is told when a system's room runs other data: a title
 * line and one line per differing plug-in (by prefix), naming the
 * resources that differ when both sides' per-resource lists are at hand
 * (`detail`), else the resource types.
 */
export function describeRoomDataMismatch(mine: DataDeclaration,
    room: RoomData,
    detail: { mine?: PluginResources, theirs?: PluginResources } = {}): string[] {
    return [
        room.pinnedBy === 'server'
            ? 'This server plays with different game files from yours, so you '
            + 'fly on your own (with anybody who has exactly your files).'
            : 'Other players are in this system with different game files, so '
            + 'you are flying here without them.',
        ...describeDataManifestDiff(diffDataManifests(
            { version: DATA_FINGERPRINT_VERSION, plugins: mine.plugins },
            { version: DATA_FINGERPRINT_VERSION, plugins: room.plugins }, detail)),
    ];
}

/**
 * What the player is told when the relay itself refused the join (`reason`:
 * rollback_relay.ts joinRefused), and the page plays on alone in the system.
 * Of the reason only the plug-ins that differ; the rest is for the console.
 */
export function describeJoinRefusal(reason: string): string[] {
    if (reason.startsWith('wire schema')) {
        return ['The server runs a different version of the game, so you are '
            + 'flying here alone. Reload the page to play with others.'];
    }
    const at = reason.indexOf('): ');
    return [
        'This system is being played with different game files from yours, '
        + 'so you are flying here alone.',
        ...(at >= 0 ? reason.slice(at + 3).split('; ') : []),
    ];
}

/**
 * What the lost-sync dialog says when the relay refused this page as it came
 * BACK to a room it had been in: the server was started again with other
 * files, or as another version (`reason`: as for describeJoinRefusal).
 */
export function describeReturnRefusal(reason: string): string {
    return (reason.startsWith('wire schema')
        ? 'The server now runs a different version of the game.'
        : 'The server now runs different game files.')
        + '\n\nReload the page to continue from your last save.';
}

/** At most this many plug-ins' resource lists are fetched for one notice. */
const MAX_DETAIL_FETCHES = 8;

export class RoomKeys {
    private readonly keys = new Map<string, string>();
    /** Room data sets the player was already told about (once a session). */
    private readonly told = new Set<string>();

    constructor(
        /** This client's game data; undefined = the server's files. */
        private readonly declaration: Promise<DataDeclaration | undefined>,
        private readonly notify: (lines: string[]) => void,
        private readonly fetchImpl: typeof fetch =
            (...args: Parameters<typeof fetch>) => fetch(...args),
        /**
         * This client's own per-plug-in resource lists, when it has them
         * (a mounted folder): with the server's (fetched per plug-in), a
         * notice names the resources that differ, not just their types.
         */
        private readonly localContents?: () => PluginResources | undefined,
    ) { }

    /** The server's resource lists of the plug-ins that differ, if it has them. */
    private async serverContents(mine: DataDeclaration, room: RoomData):
        Promise<PluginResources | undefined> {
        if (room.pinnedBy !== 'server' || !this.localContents?.()) {
            return undefined;
        }
        const theirs = new Map(room.plugins.map(p => [p.prefix, p.digest]));
        const differing = mine.plugins.filter(p =>
            theirs.has(p.prefix) && theirs.get(p.prefix) !== p.digest)
            .slice(0, MAX_DETAIL_FETCHES);
        const lists = new Map<string, readonly ResourceDigest[]>();
        await Promise.all(differing.map(async ({ prefix }) => {
            try {
                const response = await this.fetchImpl(serverDataContentsPath
                    + encodeURIComponent(prefix) + '.json', { cache: 'no-store' });
                const list = response.ok
                    ? await response.json() as ResourceDigest[] | null : null;
                if (list) {
                    lists.set(prefix, list);
                }
            } catch {
                // Type-level detail only.
            }
        }));
        return lists;
    }

    /** The room `systemId` was last resolved to (the system id itself if never). */
    keyFor(systemId: string): string {
        return this.keys.get(systemId) ?? systemId;
    }

    /**
     * Decides which room an entry into `systemId` joins (see the header),
     * telling the player when it is not the system's own room. Never
     * rejects: anything going wrong (no server, an old server) means the
     * system's own room, as before bring-your-own data.
     */
    async resolve(systemId: string): Promise<string> {
        let key = systemId;
        try {
            const mine = await this.declaration;
            if (mine) {
                const response = await this.fetchImpl(
                    roomDataPath + encodeURIComponent(systemId) + '.json',
                    { cache: 'no-store' });
                if (response.ok) {
                    const room = await response.json() as RoomData | null;
                    if (room && room.fingerprint !== mine.fingerprint) {
                        key = partitionRoomName(systemId, mine);
                        // A server's own files are the same in every
                        // system: say so once, not at every jump.
                        const topic = room.pinnedBy === 'server'
                            ? 'server ' + room.fingerprint : 'room ' + systemId;
                        if (!this.told.has(topic)) {
                            this.told.add(topic);
                            this.notify(describeRoomDataMismatch(mine, room, {
                                mine: this.localContents?.(),
                                theirs: await this.serverContents(mine, room),
                            }));
                        }
                    }
                }
            }
        } catch (e) {
            console.warn(`Could not check the game data of ${systemId}'s room:`, e);
        }
        this.keys.set(systemId, key);
        return key;
    }
}
