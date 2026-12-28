import { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import { validate } from 'uuid';
import { EscortIdentityComponent } from '../nova_plugin/player/index.js';
import { TargetComponent } from '../nova_plugin/ship/index.js';

/**
 * ============================================================================
 * The ids of a fleet that re-enters a room that started over (#499)
 * ============================================================================
 *
 * The simulation names what it makes `<system>:<kind>:<n>`, from a count
 * that starts at 0 in every room (core/id_factory.ts), and a captured ship
 * keeps the id it had as an NPC. In a room on another timeline (a restarted
 * server, an emptied room opened again) those ids are the new room's: it has
 * a ship of its own under the prize's id, or makes one when its count gets
 * there. So a fleet put back into such a room has every id of that kind it
 * holds replaced by a fresh one (simulation_bridge_host.ts
 * scheduleReinsertions), as a jump's fleet has: in one pass over all its
 * components, with one old -> fresh table for the whole fleet. An id of a
 * fleet member becomes the id that member goes in under; an id of something
 * in the old room becomes one that nothing has, which every reader already
 * takes for a ship that is gone.
 */

/**
 * Whether a new room of system `systemId` could give `uuid` to something of
 * its own. Not the ids of other systems (their prefix differs), nor a bay
 * fighter's that names the connection that launched it (`<system>:bay:<peer
 * uuid>:<n>`, bay_plugin.ts): a connection's uuid is never used again.
 */
export function roomCouldMint(systemId: string, uuid: string): boolean {
    if (!uuid.startsWith(`${systemId}:`)) {
        return false;
    }
    const kind = /^(.+):\d+$/.exec(uuid.slice(systemId.length + 1))?.[1];
    return kind !== undefined
        && !(kind.startsWith('bay:') && validate(kind.slice('bay:'.length)));
}

/**
 * `entity` with every id `fresh` has a replacement for replaced, wherever a
 * component holds it (map keys too: the wire form of a map is a list of
 * pairs). A copy; the input is not touched.
 *
 * Two components are special:
 *  - EscortIdentity is a name for the escort, not a reference to an entity:
 *    it stays, as it does through a jump, and is what the client knows the
 *    escort by when its uuid changes (client/fleet_ledger.ts).
 *  - A target lock (`TargetComponent`) on something not `inFleet` is
 *    dropped: a lock ends when its ship leaves the world, and one on an id
 *    the world never had would stay.
 */
export function withFreshIds(entity: EncodedEntity,
    fresh: (uuid: string) => string | undefined,
    inFleet: (uuid: string) => boolean): EncodedEntity {
    const replace = (value: unknown): unknown => {
        if (typeof value === 'string') {
            return fresh(value) ?? value;
        }
        if (Array.isArray(value)) {
            return value.map(replace);
        }
        if (typeof value === 'object' && value !== null) {
            return Object.fromEntries(Object.entries(value)
                .map(([key, field]) => [key, replace(field)]));
        }
        return value;
    };
    return {
        ...entity,
        components: entity.components.map((component): typeof component => {
            const [name, data] = component;
            if (name === EscortIdentityComponent.name) {
                return component;
            }
            if (name === TargetComponent.name) {
                const target = (data as { target?: string }).target;
                if (target !== undefined && fresh(target) !== undefined
                    && !inFleet(target)) {
                    return [name, { target: undefined }];
                }
            }
            return [name, replace(data)];
        }),
    };
}
