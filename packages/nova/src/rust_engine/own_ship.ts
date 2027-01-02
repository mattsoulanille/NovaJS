import type { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import type { EncodedSimulationBridgeEvent } from '../communication/simulation_bridge_events.js';
import type { EntityDelta, EntityFrame } from '../communication/simulation_frame.js';
import { ControlledByComponent, PlayerEscortComponent, PlayerShipSelector } from '../nova_plugin/player/index.js';

const MARK = PlayerShipSelector.name!, CONTROLLED_BY = ControlledByComponent.name!, ESCORT = PlayerEscortComponent.name!;

/** As the codec of a marker gives it. */
const marker = (): [string, unknown] => [MARK, null];

const peerOf = (value: unknown) => (value as { peerId?: string } | null | undefined)?.peerId;
const playerOf = (value: unknown) => (value as { player?: string } | null | undefined)?.player;

/**
 * Which ship is this peer's own (PlayerShipSelector). The display lives by
 * that mark: the camera, the status bar and the end of a jump. It is no part of
 * the room, and the engine does not know who plays on it, so it is put on here,
 * as SetControlledShipSystem does it in each step.
 */
export class OwnShip {
    /** Who the last step was played as; nobody before the first. */
    private peer?: string;
    /** The pilots' ships that the display has, and who steers them. */
    private readonly pilots = new Map<string, string | undefined>();
    /** Those of them with the mark, as the display has it. */
    private readonly marked = new Set<string>();
    /** The escorts that the display has, and whose ship they belong to. */
    private readonly escorts = new Map<string, string | undefined>();

    /** A step was played while the room called this peer `peer`. (While it has
     * no name the marks stay as they are.) */
    stepped(peer: string | undefined) {
        this.peer = peer || this.peer;
    }

    /** Another room is there: no step has marked anybody in it. */
    newRoom() {
        this.peer = undefined;
    }

    /** The display has nothing. */
    clear() {
        this.pilots.clear();
        this.escorts.clear();
        this.marked.clear();
    }

    isMarked(uuid: string) {
        return this.marked.has(uuid);
    }

    /** Whether `uuid` is an escort of the ship with the mark. */
    isEscort(uuid: string) {
        const player = this.escorts.get(uuid);
        return player !== undefined && this.marked.has(player);
    }

    private isOwn(peer: string | undefined) {
        return peer !== undefined && peer === this.peer;
    }

    /** `frame`, the engine's next, with the marks. */
    frame({ added, changed, removed, ...rest }: EntityFrame): EntityFrame {
        for (const uuid of removed) {
            this.pilots.delete(uuid);
            this.escorts.delete(uuid);
            this.marked.delete(uuid);
        }
        for (const [uuid, { components }] of added) {
            const controlled = components.find(([name]) => name === CONTROLLED_BY);
            if (controlled) {
                this.pilots.set(uuid, peerOf(controlled[1]));
            }
            const escort = components.find(([name]) => name === ESCORT);
            if (escort) {
                this.escorts.set(uuid, playerOf(escort[1]));
            }
        }
        for (const [uuid, delta] of changed) {
            const escort = delta.changed.find(([name]) => name === ESCORT);
            if (escort) {
                this.escorts.set(uuid, playerOf(escort[1]));
            } else if (delta.removed.includes(ESCORT)) {
                this.escorts.delete(uuid);
            }
            const controlled = delta.changed.find(([name]) => name === CONTROLLED_BY);
            if (controlled) {
                this.pilots.set(uuid, peerOf(controlled[1]));
            } else if (delta.removed.includes(CONTROLLED_BY)) {
                this.pilots.set(uuid, undefined);
            }
        }
        for (const [uuid, peer] of this.pilots) {
            const own = this.isOwn(peer);
            if (own === this.marked.has(uuid)) {
                continue;
            }
            const entity = added.find(([is]) => is === uuid)?.[1];
            if (entity) {
                entity.components.push(marker());
            } else {
                let delta: EntityDelta | undefined = changed.find(([is]) => is === uuid)?.[1];
                if (!delta) {
                    delta = { changed: [], removed: [] };
                    changed.push([uuid, delta]);
                }
                if (own) {
                    delta.changed.push(marker());
                } else {
                    delta.removed.push(MARK);
                }
            }
            this.marked[own ? 'add' : 'delete'](uuid);
        }
        return { added, changed, removed, ...rest };
    }

    /** `event`, whose ship has the mark if it carries this peer's (it left the
     * room with it: a jump, a gate). */
    event(event: EncodedSimulationBridgeEvent): EncodedSimulationBridgeEvent {
        const entity = (event.data as { entity?: Partial<EncodedEntity> } | null | undefined)?.entity;
        const controlled = entity?.components?.find(([name]) => name === CONTROLLED_BY);
        if (controlled && this.isOwn(peerOf(controlled[1]))) {
            entity!.components!.push(marker());
        }
        return event;
    }
}
