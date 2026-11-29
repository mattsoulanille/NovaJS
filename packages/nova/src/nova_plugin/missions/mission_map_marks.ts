import { MissionData } from 'novadatainterface/mission_data';
import { ActiveMission } from '../player/index.js';

/**
 * The starmap marks an active mission earns (destination arrows and the
 * ShipSyst arrow), per the mïsn map flags. Split out of mission_logic.ts.
 */

/**
 * A system to mark on the starmap for an active mission.
 *  - 'destination': a travel or return stellar's system (the original's
 *    red destination arrows), suppressed by the mïsn hideDestArrows flag.
 *  - 'shipSyst': the special-ship spawn system, marked only when the
 *    mïsn showArrowForShipSyst flag is set (the additional arrow).
 */
export interface MissionMapMark {
    systemId: string;
    kind: 'destination' | 'shipSyst';
    missionId: string;
}

/**
 * What a mission's marks are read from: an active mission, or a Mission
 * BBS listing (a MissionOffer, whose travel stop is never done yet).
 */
export interface MarkableMission {
    travelPlanet: string | null;
    returnPlanet: string | null;
    /** Absent for a listing: not visited yet. */
    travelDone?: boolean;
    shipObjective?: { systemId?: string | null };
}

/**
 * The systems ONE mission marks, per its mïsn map flags (deduplicated,
 * in order):
 *  - its CURRENT destination: the travel stellar's system until the
 *    travel stop is done, then the return stellar's. MEASURED (reference
 *    "Mission list -> map (missionmap)"): a pickup-at-TravelStel /
 *    deliver-to-ReturnStel job not yet at its pickup marks only the
 *    pickup's system, none on the return's. None under hideDestArrows
 *    (Flags 0x0002).
 *  - the special ships' system, under showArrowForShipSyst (0x0200),
 *    drawn with the same arrow.
 */
export function missionMarksOf(missionId: string, markable: MarkableMission,
    mission: MissionData,
    systemOfStellar: (planetId: string) => string | undefined):
    MissionMapMark[] {
    const marks: MissionMapMark[] = [];
    const add = (systemId: string | undefined,
        kind: MissionMapMark['kind']) => {
        if (systemId && !marks.some(m =>
            m.systemId === systemId && m.kind === kind)) {
            marks.push({ systemId, kind, missionId });
        }
    };
    if (!mission.flags.hideDestArrows) {
        const leg = currentLeg(markable);
        if (leg) {
            add(systemOfStellar(leg), 'destination');
        }
    }
    if (mission.flags.showArrowForShipSyst) {
        add(markable.shipObjective?.systemId ?? undefined, 'shipSyst');
    }
    return marks;
}

/**
 * The systems to mark on the starmap for the player's active missions
 * (the orange arrows): {@link missionMarksOf} for each. Pure:
 * `systemOfStellar` maps a planet id to its system id (undefined =
 * unplaced), `getMission` fetches the static mission data (undefined =
 * not loaded, no marks). Deduplicated per (system, kind, mission).
 */
export function missionMapMarks(missions: Iterable<ActiveMission>,
    getMission: (id: string) => MissionData | undefined,
    systemOfStellar: (planetId: string) => string | undefined):
    MissionMapMark[] {
    const marks: MissionMapMark[] = [];
    const seen = new Set<string>();
    for (const active of missions) {
        const mission = getMission(active.id);
        if (!mission) {
            continue;
        }
        for (const mark of missionMarksOf(active.id, active, mission,
            systemOfStellar)) {
            const key = `${mark.systemId}|${mark.kind}|${mark.missionId}`;
            if (!seen.has(key)) {
                seen.add(key);
                marks.push(mark);
            }
        }
    }
    return marks;
}

/**
 * The current leg's stellar: the travel stellar until the travel stop is
 * done, then the return stellar (null with neither).
 */
function currentLeg(markable: MarkableMission): string | null {
    return markable.travelPlanet && !markable.travelDone
        ? markable.travelPlanet : markable.returnPlanet;
}

/**
 * The GREEN mark of the one mission selected in a list (a Mission BBS
 * listing, or a row of the `i` active-missions dialog) for the map opened
 * over that list. MEASURED (reference "Mission list -> map
 * (missionmap)", two rounds, BBS and `i` alike):
 *  - only a mïsn with Flags 0x0100 ("Show green arrow on map in initial
 *    briefing") gets one; a flagless selection marks nothing;
 *  - it is on the CURRENT leg's system (a pickup job not yet at its
 *    pickup: the pickup's system, not the return's), like the orange;
 *  - Flags 0x0002 does NOT hide it (0x0102 was green on its return's
 *    system), and it never covers the ShipSyst (0x0300 was green on the
 *    return only; the ShipSyst kept its orange).
 */
export function selectedMissionMarks(missionId: string,
    markable: MarkableMission, mission: MissionData | undefined,
    systemOfStellar: (planetId: string) => string | undefined):
    MissionMapMark[] {
    const leg = currentLeg(markable);
    const systemId = mission?.flags.showGreenArrowInBriefing && leg
        ? systemOfStellar(leg) : undefined;
    return systemId ? [{ systemId, kind: 'destination', missionId }] : [];
}
