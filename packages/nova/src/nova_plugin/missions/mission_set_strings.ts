import { resolveNumberedResource, systemDiscoveryOperators } from './mission_ids.js';
import { MissionMachineryContext } from './mission_machinery.js';
import { missionCopyKeys } from '../player/index.js';
import {
    makeControlBitHooks, NCBParseError, NCBSetHooks, runNCBSet,
} from '../ncb/index.js';

/**
 * Running a mission's set strings (OnAccept, OnSuccess, ...): the NCB set
 * hooks wired to the real machinery — outfits, ranks, discovery, ship
 * changes and the Sxxx/Axxx/Fxxx mission operators. Split out of
 * mission_logic.ts. The mission operators are INJECTED through the
 * machinery (MissionMachineryContext.missionOperators) rather than
 * imported from mission_accept_offer / mission_transitions: importing
 * them here made the missions modules import each other in a cycle
 * (#266), and nothing evaluates at module load to justify one.
 */

/**
 * Builds the NCB set hooks for running mission set strings: bit
 * mutation plus the mission operators Sxxx/Axxx/Fxxx wired to the
 * real machinery. `runningMissionPrefix` scopes numeric ids to the
 * plug-in that defined the running expression.
 *
 * Outfit granting (Gxxx/Dxxx) is only wired when the caller supplies
 * an outfits map (the mission board does; landing processing does), and
 * system exploration (Xxxx) only when it supplies a discovery record.
 */
export function makeMissionSetHooks(machinery: MissionMachineryContext,
    runningMissionPrefix: string,
    outfits?: Map<string, number>, depth = 0): NCBSetHooks {
    const { state } = machinery;
    // Kxxx/Lxxx resolve their ränk number stock-first, exactly like every
    // sibling operator (resolveNumberedResource, keyed on the WRITING
    // plug-in's prefix): stock's rank n when stock defines it, else the
    // writer's own — which is also the id recorded when NEITHER defines n
    // (activateRank keeps unknown ids so a not-loaded plug-in's rank
    // survives a save; the writer's id is the one it would come back to).
    const rankExists = machinery.getRank
        && ((globalId: string) => machinery.getRank!(globalId) !== undefined);
    const hooks = makeControlBitHooks(state.bits, outfits ? {
        outfits,
        resolveId: id => resolveNumberedResource(
            id, runningMissionPrefix, machinery.outfitExists),
    } : undefined, state.ranks ? {
        active: state.ranks,
        resolveId: id => resolveNumberedResource(
            id, runningMissionPrefix, rankExists),
        getRank: id => machinery.getRank?.(id),
    } : undefined, systemDiscoveryOperators(machinery.discovery,
        runningMissionPrefix, machinery.systemExists));

    // Cxxx/Exxx/Hxxx, when the caller can swap the player's hull (see
    // MissionMachineryContext.changeShip for who can). The shïp number
    // resolves stock-first like every sibling operator.
    const { changeShip, moveToSystem } = machinery;
    if (changeShip) {
        hooks.changeShip = (id, mode) => changeShip(resolveNumberedResource(
            id, runningMissionPrefix, machinery.shipExists), mode);
    }
    // Mxxx/Nxxx, likewise only where the caller can move the player (the
    // in-flight accept / refusal, the landing's transaction). The sÿst
    // number resolves stock-first.
    if (moveToSystem) {
        hooks.moveToSystem = (id, keepCoordinates) => moveToSystem(
            resolveNumberedResource(id, runningMissionPrefix,
                machinery.systemExists), keepCoordinates);
    }
    // Qxxx, only where the caller can act on it (the in-flight accept's
    // status line, the landing's departure); see
    // MissionMachineryContext.leaveStellar.
    const { leaveStellar } = machinery;
    if (leaveStellar) {
        hooks.leaveStellar = id => leaveStellar(id, runningMissionPrefix);
    }
    // Txxx / Pxxx, recorded for the caller to resolve against display data
    // (spaceport/set_string_requests.ts).
    const { renameShip, playSound } = machinery;
    if (renameShip) {
        hooks.renameShip = id => renameShip(id, runningMissionPrefix);
    }
    if (playSound) {
        hooks.playSound = id => playSound(id, runningMissionPrefix);
    }

    if (depth > 4) {
        // Guard against Sxxx/Axxx/Fxxx cycles in scripting.
        return hooks;
    }

    // Sxxx/Axxx/Fxxx resolve their mïsn number the same stock-first way
    // (getMission doubles as the missions-exists lookup; MissionUniverse
    // keeps missionsById). A plug-in's S<stock-n> starts nova:n rather
    // than warning about a phantom id under the plug-in's own prefix.
    // The operators themselves are injected (see missionOperators):
    // without them the hooks stay unset and runNCBSet reports each
    // operation unimplemented, like any other unwired NCB hook.
    const operators = machinery.missionOperators;
    if (!operators) {
        return hooks;
    }
    const resolveMissionId = (id: number) => resolveNumberedResource(
        id, runningMissionPrefix,
        globalId => machinery.getMission(globalId) !== undefined);
    hooks.startMission = id => {
        operators.startMission(machinery, resolveMissionId(id), outfits,
            depth + 1);
    };
    // `Axxx` / `Fxxx` end EVERY active copy of the mission (an `Sxxx` on
    // an active mission adds a copy, #437), in key order. UNMEASURED: the
    // reference run that was to tell whether `A891` removes one copy or
    // all of them never got its offer (wave 56, run `abort`). All is the
    // less surprising reading: a string that names a mission means that
    // mission, and stock 889's OnSuccess `A891 A892` is there to stop the
    // ping-pong, which one copy at a time would not.
    hooks.abortMission = id => {
        for (const key of missionCopyKeys(state.missions,
            resolveMissionId(id))) {
            if (state.missions.has(key)) {
                operators.abortMission(machinery, key, outfits, depth + 1);
            }
        }
    };
    hooks.failMission = id => {
        for (const key of missionCopyKeys(state.missions,
            resolveMissionId(id))) {
            if (state.missions.has(key)) {
                operators.failMission(machinery, key, outfits, depth + 1);
            }
        }
    };
    return hooks;
}

export function runMissionSetString(machinery: MissionMachineryContext,
    expression: string, missionPrefix: string,
    outfits?: Map<string, number>, depth = 0): void {
    if (!expression) {
        return;
    }
    try {
        runNCBSet(expression,
            makeMissionSetHooks(machinery, missionPrefix, outfits, depth),
            () => machinery.fate ? machinery.fate() : machinery.random());
    } catch (e) {
        if (e instanceof NCBParseError) {
            console.warn('Bad mission set string:', e.message);
            return;
        }
        throw e;
    }
}
