import { Entity } from 'nova_ecs/entity';
import { Optional } from 'nova_ecs/optional';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Query } from 'nova_ecs/query';
import { resultRevision } from 'nova_ecs/query_cache';
import { QueryResults, UUID } from 'nova_ecs/arg_types';
import { GovtComponent } from '../core/index.js';
import {
    ControlledByComponent, EscortCommandComponent, PlayerEscortComponent,
} from '../player/index.js';
import {
    DisabledComponent, FiringGroupComponent, OwnerComponent, ShipDataComponent,
} from '../ship/index.js';
import {
    flockParent, flockPlayer, flockRoot, MAX_FLOCK_DEPTH,
} from './allegiance.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';

/**
 * ============================================================================
 * Whose side every NPC is on, worked out once for many hits
 * ============================================================================
 *
 * In a big fight dozens of hits land each tick, and every one asks all NPCs
 * whether they defend the victim (allied_defenders.ts, piracy_police.ts),
 * who flies with those that do, and what strength each side has
 * (spawn/reinforcements.ts). All of that follows from a few components that
 * hardly ever change: governments, escort commands, the disabled marker and
 * the flock links (allegiance.ts's flockParent).
 *
 * NpcSides holds the answers for as long as those components stay as they
 * were. NpcSidesQuery and PlayerSidesQuery name every one of them, so that
 * adding, replacing or removing one, a ship coming or going, and every
 * snapshot restore change the queries' lists (resultRevision) and the answers
 * are worked out again: a hit that disables a ship is seen by the next one.
 * What this relies on: these components are REPLACED, never written into
 * (their `leader`, `owner`, `group`, `player`, `id`), and an NPC's aiType is
 * for life. All else in NpcState changes in place all the time and is read
 * from `npc` when asked.
 *
 * It is a cache and no simulation state: the same answers come out whether it
 * was kept or not.
 */
export const NpcSidesQuery = new Query([NpcComponent, UUID,
    Optional(GovtComponent), Optional(EscortCommandComponent),
    Optional(DisabledComponent), Optional(ShipDataComponent),
    Optional(FormationComponent), Optional(OwnerComponent),
    Optional(FiringGroupComponent), Optional(PlayerEscortComponent),
    Optional(ControlledByComponent)] as const);

/** The players' ships, with the flock links they may have themselves. */
export const PlayerSidesQuery = new Query([ControlledByComponent, UUID,
    Optional(FormationComponent), Optional(OwnerComponent),
    Optional(FiringGroupComponent), Optional(PlayerEscortComponent)] as const);

type GetEntity = (uuid: string) => Entity | undefined;

/** One NPC. */
export class NpcSide {
    /** The end of its flock chain, if `rootKnown` (else ask flockRoot). */
    private root: string | undefined;
    private rootKnown = true;
    /** The player whose flock it flies in, if `playerKnown`. */
    private player: string | undefined;
    private playerKnown = true;

    constructor(readonly npc: NpcState, readonly uuid: string,
        readonly govt: string | undefined, readonly commanded: boolean,
        readonly disabled: boolean, readonly strength: number | undefined) {
    }

    /**
     * Walks the flock chain, flockRoot and flockPlayer in one. An answer that
     * hangs on a ship outside the two queries (`listed`: a fleet's dead
     * leader, a planet) is not known for longer than a moment.
     */
    follow(getEntity: GetEntity, listed: (uuid: string) => boolean) {
        let current = this.uuid;
        for (let depth = 0; depth < MAX_FLOCK_DEPTH; depth++) {
            const entity = listed(current) ? getEntity(current) : undefined;
            if (!entity) {
                this.rootKnown = false;
                this.playerKnown = this.player !== undefined;
                return;
            }
            const parent = flockParent(entity);
            if (parent === undefined || parent === current) {
                this.root = current;
                return;
            }
            if (this.player === undefined
                && getEntity(parent)?.components.has(ControlledByComponent)) {
                this.player = parent;
            }
            current = parent;
        }
    }

    /**
     * Whether it is in the system at all: a mission ship still in hyperspace
     * (PendingMissionJump) has no MovementState yet, and sees no fight and
     * joins none. Asked anew each time, as MovementState is no part of
     * NpcSidesQuery (it would be worked out again whenever a ship moves).
     */
    isHere(getEntity: GetEntity): boolean {
        return getEntity(this.uuid)?.components
            .has(MovementStateComponent) ?? false;
    }

    /** Whether flockPlayerOf's answer lasts. */
    get lasting() {
        return this.playerKnown;
    }

    flockRootOf(getEntity: GetEntity): string | undefined {
        return this.rootKnown ? this.root : flockRoot(this.uuid, getEntity);
    }

    flockPlayerOf(getEntity: GetEntity): string | undefined {
        return this.playerKnown ? this.player
            : flockPlayer(this.uuid, getEntity);
    }
}

const NOBODY: readonly NpcSide[] = [];

export class NpcSides {
    /** Every NPC, in the world's order. */
    readonly all: readonly NpcSide[];
    private readonly followers = new Map<string, NpcSide[]>();
    private readonly lists = new Map<string, unknown>();
    private uuidOrder: readonly NpcSide[] | undefined;

    constructor(npcs: QueryResults<typeof NpcSidesQuery>,
        players: QueryResults<typeof PlayerSidesQuery>, getEntity: GetEntity) {
        const listed = new Set<string>();
        for (const [, uuid] of players) {
            listed.add(uuid);
        }
        for (const [, uuid] of npcs) {
            listed.add(uuid);
        }
        const isListed = (uuid: string) => listed.has(uuid);
        this.all = npcs.map(([npc, uuid, govt, command, disabled, shipData,
            formation]) => {
            const side = new NpcSide(npc, uuid, govt?.id,
                command !== undefined, disabled !== undefined,
                shipData?.strength);
            side.follow(getEntity, isListed);
            if (formation && !side.commanded) {
                const wing = this.followers.get(formation.leader);
                if (wing) {
                    wing.push(side);
                } else {
                    this.followers.set(formation.leader, [side]);
                }
            }
            return side;
        });
    }

    /** The NPCs holding a formation slot on `leader`, its fleet escorts:
     * none under an escort command (a player's). */
    followersOf(leader: string): readonly NpcSide[] {
        return this.followers.get(leader) ?? NOBODY;
    }

    /** `make`'s answer, kept under `key` with the rest, if it says that it
     * lasts (depends on nothing but the sides and the game data). */
    keep<T>(key: string, make: () => { value: T, lasts: boolean }): T {
        const kept = this.lists.get(key);
        if (kept !== undefined) {
            return kept as T;
        }
        const { value, lasts } = make();
        if (lasts) {
            this.lists.set(key, value);
        }
        return value;
    }

    /**
     * The summed plain Strength of the NPCs of the governments `has` picks
     * that are neither disabled nor in a player's flock. Kept under `key`.
     * Added up in uuid order: the sum of fractions depends on it.
     */
    strength(key: string, has: (govt: string | undefined) => boolean,
        getEntity: GetEntity): number {
        return this.keep(`strength ${key}`, () => {
            this.uuidOrder ??= [...this.all].sort((a, b) =>
                a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0);
            let value = 0;
            let lasts = true;
            for (const side of this.uuidOrder) {
                if (side.disabled || side.strength === undefined
                    || !has(side.govt)) {
                    continue;
                }
                lasts &&= side.lasting;
                if (side.flockPlayerOf(getEntity) === undefined) {
                    value += side.strength;
                }
            }
            return { value, lasts };
        });
    }
}

const kept = new WeakMap<object, {
    npcs: number | undefined, players: object,
    playerRevision: number | undefined, sides: NpcSides,
}>();

/** The sides as NpcSidesQuery and PlayerSidesQuery now have them. */
export function npcSides(npcs: QueryResults<typeof NpcSidesQuery>,
    players: QueryResults<typeof PlayerSidesQuery>,
    getEntity: GetEntity): NpcSides {
    const revision = resultRevision(npcs);
    const playerRevision = resultRevision(players);
    const before = kept.get(npcs);
    if (before && before.npcs === revision && before.players === players
        && before.playerRevision === playerRevision) {
        return before.sides;
    }
    const sides = new NpcSides(npcs, players, getEntity);
    if (revision !== undefined && playerRevision !== undefined) {
        kept.set(npcs, { npcs: revision, players, playerRevision, sides });
    }
    return sides;
}
