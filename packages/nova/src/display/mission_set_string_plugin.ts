import { GetEntity, GetWorld, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import {
    DisplayAssetDataResource, SimulationGameDataResource, SystemIdResource,
} from '../nova_plugin/core/index.js';
import { presentSetStringRequests } from './set_string_display.js';
import { emptySetStringRequests } from '../spaceport/set_string_requests.js';
import {
    MissionSetString, owedMissionSetString,
} from '../nova_plugin/missions/index.js';
import {
    MissionsComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import {
    buildInFlightStartedShips, buildMissionSetString,
} from '../spaceport/ship_mission_accept.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';

/**
 * A mission's OnShipDone or in-flight OnFailure on its way to the
 * simulation bridge (game_session.ts -> bridge.missionSetString): the
 * `missionSetString` input record (missions/mission_set_string_record.ts).
 */
export const MissionSetStringEvent = new EcsEvent<{
    record: MissionSetString,
    /** The ShipStart 1 ships of missions the string's `Sxxx` started,
     * encoded into `record.startedMissionShips` (#303). */
    startedShips?: Entity[],
}>('MissionSetStringEvent');

/**
 * How long a sent string may stay owed before it is sent again (ms, wall
 * clock: display bookkeeping, never simulation state). A record normally
 * pays its debt within a round trip; one lost with a closed bridge is
 * sent again, and a duplicate is harmless (the apply pays a debt once).
 * The same rule as STELLAR_SET_STRING_RESEND_MS.
 */
export const MISSION_SET_STRING_RESEND_MS = 3000;

/** The owed string (by kind and mission) this display world last sent,
 * and when. */
export interface MissionSetStringSent {
    key?: string;
    /** The last owed string whose Qxxx / Pxxx were shown / played. */
    presented?: string;
    at: number;
}
export const MissionSetStringSentResource =
    new Resource<MissionSetStringSent>('MissionSetStringSent');

/**
 * Runs the local pilot's mïsn OnShipDone the moment its special ships'
 * goal completes, and its OnFailure the moment the simulation fails it,
 * IN FLIGHT (MEASURED, reference "OnShipDone and an in-flight OnFailure,
 * read by a person's hail (the SD / SF leftover), wave 48"; see
 * missions/mission_set_string_record.ts): the next owed string
 * (owedMissionSetString: OnShipDones first, then failures, each by
 * mission id) is resolved against a detached copy of the pilot's mirror
 * (spaceport/ship_mission_accept.ts buildMissionSetString) and sent as a
 * `missionSetString` record. One at a time, so each string runs against
 * the state the previous one left, as the date advance runs them.
 *
 * Player-local: PlayerShipSelector is this client's own ship, so only the
 * owner sends. The date advance stays the fallback for a string that
 * never went out (the pilot jumped or landed first).
 */
export const MissionSetStringSystem = new System({
    name: 'MissionSetStringSystem',
    args: [MissionSetStringSentResource, SimulationGameDataResource,
        PlayerShipSelector, MissionsComponent, GetEntity, UUID,
        GetWorld] as const,
    step(sent, gameData, _player, missions, entity, uuid, world) {
        const owed = owedMissionSetString(missions);
        if (!owed) {
            sent.key = undefined;
            return;
        }
        const key = `${owed.kind} ${owed.missionId}`;
        const now = performance.now();
        if (sent.key === key && now - sent.at < MISSION_SET_STRING_RESEND_MS) {
            return;
        }
        sent.key = key;
        sent.at = now;
        const systemId = world.resources.get(SystemIdResource);
        const displayAssets = world.resources.get(DisplayAssetDataResource);
        const requests = emptySetStringRequests();
        const universe = MissionUniverse.shared(gameData);
        void buildMissionSetString(entity, owed, gameData, universe,
            { systemId, displayAssets, requests })
            .then(async record => {
                if (record) {
                    // An `Sxxx` in it sends the new mission's jump-in
                    // ships at once (#303, wave 56: the next fleet came
                    // 6-10 s after the kill).
                    // A ship that fails to build must not hold the
                    // record back: it goes without them.
                    let startedShips: Entity[] = [];
                    try {
                        startedShips = await buildInFlightStartedShips(
                            record, uuid, systemId, gameData, universe,
                            entity.components.get(ControlBitsComponent)
                            ?? new Set());
                    } catch (e) {
                        console.warn('Failed to build the ships of missions '
                            + 'an in-flight set string started:', e);
                    }
                    world.emit(MissionSetStringEvent,
                        { record, startedShips });
                    // Its `Qxxx` line (stock: 30-odd OnShipDones and
                    // in-flight OnFailures, e.g. mïsn nova:156's Q25059
                    // "Holographic recording complete.  Return to P'ar
                    // Aed."), its `Pxxx` sound. Once per debt: a resend
                    // (the record was lost) does not say it twice.
                    if (sent.presented !== key) {
                        sent.presented = key;
                        await presentSetStringRequests(world, requests,
                            entity);
                    }
                }
            }).catch(e => {
                console.warn(`The ${owed.kind === 'shipDone'
                    ? 'OnShipDone' : 'OnFailure'} of ${owed.missionId} `
                    + 'could not be resolved:', e);
            });
    },
});

export const MissionSetStringPlugin: Plugin = {
    name: 'MissionSetStringPlugin',
    build(world) {
        world.resources.set(MissionSetStringSentResource, { at: 0 });
        world.addSystem(MissionSetStringSystem);
    },
    remove(world) {
        world.removeSystem(MissionSetStringSystem);
        world.resources.delete(MissionSetStringSentResource);
    },
};
