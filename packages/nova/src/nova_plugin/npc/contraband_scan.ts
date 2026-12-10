import * as t from 'io-ts';
import { Emit, Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Optional } from 'nova_ecs/optional';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import {
    GovtComponent, SimulationGameDataResource, SystemIdResource,
} from '../core/index.js';
import { CreditsComponent, MissionsComponent } from '../player/index.js';
import { LegalRecordsComponent, localLawIn } from '../reputation/index.js';
import {
    applyContrabandScan, CONTRABAND_BUZZ_RADIUS, CONTRABAND_SCAN_RANGE,
    hasContraband,
} from './contraband.js';
import {
    buzzable, ContrabandScannedComponent, contrabandAboard, needsScan,
    scannable, scannedMarker,
} from './contraband_target.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { NpcFireControlSystem } from './npc_fire_control.js';
import { NpcPlunderBoardSystem } from './npc_plunder_board.js';
import { NpcSteeringSystem } from './npc_steering.js';

/**
 * ============================================================================
 * The AI 4 contraband scan: who is buzzed, the scan itself, the marker
 * ============================================================================
 *
 * The rules (what is illegal, what a scan costs) are contraband.ts; the
 * scanned-this-visit marker and the choice of whom to scan are
 * contraband_target.ts. This is the simulation half:
 *
 *  - NpcDecisionSystem (case 4) picks a ship with chooseScanTarget (a
 *    player ship due a scan, else the next ship to BUZZ, else the scanned
 *    player ship to sit by) and puts the interceptor in mode 'scan';
 *  - NpcSteeringSystem flies it there (a buzz straight through at top
 *    speed, steerBuzz; a sit with a slow, tight arrival);
 *  - ContrabandScanSystem performs the scan of a player ship once it is
 *    within CONTRABAND_SCAN_RANGE, applies the consequences to the scanned
 *    pilot's synced state, marks the ship scanned, and tells that pilot
 *    (ContrabandScanEvent, targeted at the scanned ship: the status line
 *    shows on its owner's client only); and counts a BUZZ once the
 *    interceptor passes within CONTRABAND_BUZZ_RADIUS, so its next think
 *    turns it for another ship.
 *
 * MULTIPLAYER. A scan is per player ship: each pilot's outfits, cargo,
 * missions, credits and records are its own, and the marker lives on the
 * scanned ship, so one pilot's scan never touches another's.
 *
 * Measured (reference S1 / S2, waves 11-12): the scan comes within about
 * 3 s of an arrival, by jump or not, from a cutter that comes up beside
 * the player; one fine only. A CLEAN ship is approached too, saying
 * nothing ("A14 / contraband wave 16", `w16_clean_several`; wave 11 had
 * read "a clean ship is never approached"): see needsScan. After the scan
 * the cutters buzz every other ship there and keep coming back past the
 * player ("Scanner behaviour after a scan (scanhover)"); alone with the
 * player they sit beside him ("Contraband / W1 / C1, wave 18": four
 * cutters, 8+ minutes): see chooseScanTarget and holdingScan. (One
 * scanhover jump-in scan landed about 80 s after the arrival, with a
 * cutter about 100 px off: the "within 3 s" holds for a pilot arriving
 * among idle cutters.)
 */


/**
 * Emitted, targeted at the SCANNED ship, when a scan found something. The
 * display turns it into the status line (status_message_plugin), shown
 * only on that ship's owner's client. Carries what the line needs; the
 * simulation never reads it back.
 */
export interface ContrabandScanEventData {
    /** The scanning ship's uuid, for its name on the line. */
    scanner: string;
    /** The illegal outfit's lower-case name, when one was found. */
    outfit?: string;
    /** The illegal jünk's lower-case name (its LCName), when one was
     * found. */
    junk?: string;
    /** Illegal cargo of a plain mission was found. */
    smuggled: boolean;
    /** A mission with Flags 0x0020 failed. */
    missionFailed: boolean;
    /** The fine the line names: the govt's whole ScanFine (0: none, or a
     * warning), even when the pilot had less cash and lost only that
     * (contraband.ts's statedFine). */
    fine: number;
}
export const ContrabandScanEventType = t.intersection([t.type({
    scanner: t.string,
    smuggled: t.boolean,
    missionFailed: t.boolean,
    fine: t.number,
}), t.partial({
    outfit: t.string,
    junk: t.string,
})]);
export const ContrabandScanEvent =
    new EcsEvent<ContrabandScanEventData>('ContrabandScanEvent');
registerSimulationBridgeEvent({ event: ContrabandScanEvent });


/**
 * THE SCAN. An interceptor in mode 'scan' that has come within
 * CONTRABAND_SCAN_RANGE of its target scans it: the findings are taken
 * NOW (cargo jettisoned on the way no longer counts), applied to the
 * pilot (contraband.ts's applyContrabandScan), the ship is marked
 * scanned, and the pilot is told. A DETECTION (contraband.ts's
 * isDetection: the fine line) also names the scanning govt on the marker
 * (contraband_target.ts's `hostile`), and from the next think every
 * hunter of that govt in the system attacks the pilot until he lands or
 * leaves, whatever its CrimeTol (reference "Contraband wave 14": a
 * CrimeTol-30000 customs govt's cutters fired on a pod pilot for the rest
 * of the visit).
 *
 * The marker remembers what the scan found, so a ship already scanned
 * this visit is scanned again only for contraband that scan did not find
 * (contraband_target.ts's needsScan; reference wave 15, `w15_several`: a
 * pod pilot rescanned at takeoff after buying illegal jünk). A rescan
 * applies everything aboard as one scan: one line, one fine.
 *
 * A scan that finds nothing (a clean ship, or the hold was emptied en
 * route) still marks the ship, and says nothing: MEASURED, "A14 /
 * contraband wave 16" (no status line at all while a cutter sat on a clean
 * pilot; the stock "Have a nice day." line, STR# 2002 #389, was not shown).
 *
 * THE BUZZ. An interceptor flying at a ship it is not sitting by (its
 * target is not NpcState.scanLast) has BUZZED it once it passes within
 * CONTRABAND_BUZZ_RADIUS: the ship becomes its `scanLast`, its target is
 * dropped, and its next think, on the next tick, picks another ship
 * (chooseScanTarget), so it flies on through and turns (reference
 * "Scanner behaviour after a scan (scanhover)": the cutters overshot by
 * 100-150 px). The scan of a player ship due one comes first, at
 * CONTRABAND_SCAN_RANGE on the way in.
 *
 * THE SIT. With no other ship to buzz the interceptor flies back to the
 * scanned player ship it buzzed last and sits by it (its target IS
 * `scanLast`; contraband_target.ts's holdingScan): the reference cutters
 * sat beside a lone clean pilot for 8+ minutes. It lets go when the ship
 * leaves the world (a landing or a jump: the sweep below gives up on a
 * target that is gone), when the ship FLIES OFF (it holds the spot, not
 * the ship: reference wave 19, the sweep marks it `scanSatOn` once in
 * range and chooseScanTarget lets go at CONTRABAND_SIT_LEASH) or when its
 * decision step finds something better to do (an enemy, an aggressor, a
 * ship still due a scan, another ship to buzz). A detection's hostility
 * takes over at the interceptor's next think (the decision step attacks
 * before it scans).
 *
 * Why a once-per-tick sweep in UUID order rather than an arm of the
 * steering system: two interceptors can reach the same ship on the same
 * tick, and the first to scan marks it, so the other must find the mark.
 * Entity-map order differs between a peer that built its map by
 * insertion and one restored from a wire snapshot; sorted order does not
 * (NpcPlunderBoardSystem's reasoning). No PRNG.
 */
const ContrabandScanNpcQuery = new Query(
    [NpcComponent, UUID, GetEntity] as const, 'ContrabandScanNpcQuery');

export const ContrabandScanSystem = new System({
    name: 'ContrabandScanSystem',
    args: [SingletonComponent, Entities, ContrabandScanNpcQuery, Emit,
        TimeResource, SimulationGameDataResource,
        Optional(SystemIdResource)] as const,
    step(_singleton, entities, npcs, emit, time, gameData, systemId) {
        const scanning: Array<[string, NpcState, Entity]> = [];
        for (let i = 0; i < npcs.length; i++) {
            const [npc, uuid, entity] = npcs[i];
            if (npc.mode === 'scan') {
                scanning.push([uuid, npc, entity]);
            }
        }
        if (scanning.length === 0) {
            return;
        }
        if (scanning.length > 1) {
            scanning.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
        }
        const law = localLawIn(gameData, systemId);
        for (const [uuid, npc, scanner] of scanning) {
            const giveUp = () => {
                npc.mode = undefined;
                delete npc.scanTarget;
                delete npc.scanSatOn;
            };
            const target = npc.scanTarget
                ? entities.get(npc.scanTarget) : undefined;
            const govtId = scanner.components.get(GovtComponent)?.id;
            const govt = govtId
                ? gameData.data.Govt.getCached(govtId) : undefined;
            if (!buzzable(target) || !govt) {
                // Gone, cloaked or blowing up.
                giveUp();
                continue;
            }
            const from = scanner.components.get(MovementStateComponent);
            const to = target.components.get(MovementStateComponent)!;
            if (!from) {
                continue;
            }
            const distanceSquared =
                from.position.subtract(to.position).lengthSquared;
            if (distanceSquared
                > CONTRABAND_SCAN_RANGE * CONTRABAND_SCAN_RANGE) {
                continue; // Still on the way; NpcSteeringSystem flies it.
            }
            // THE SCAN of a player ship (one with a legal record), flying,
            // within scan range.
            if (target.components.has(LegalRecordsComponent)
                && scannable(target)) {
                const findings =
                    contrabandAboard(target, govt.scanMask, gameData);
                // Scanned this visit with nothing new aboard (or beaten to
                // it by another interceptor, or the new contraband went
                // overboard en route): nothing to do but buzz or sit.
                if (!target.components.has(ContrabandScannedComponent)
                    || needsScan(target, findings)) {
                    target.components.set(ContrabandScannedComponent,
                        scannedMarker(time.time, govt.id, findings));
                    if (hasContraband(findings)) {
                        const result = applyContrabandScan(findings, govt,
                            law, {
                                credits: target.components.get(CreditsComponent),
                                records:
                                    target.components.get(LegalRecordsComponent),
                                missions:
                                    target.components.get(MissionsComponent),
                            });
                        const { taken: _taken, ...line } = result;
                        emit(ContrabandScanEvent, { scanner: uuid, ...line },
                            [npc.scanTarget!]);
                    }
                }
            }
            if (npc.scanTarget === npc.scanLast) {
                // SITTING by the one ship there is to buzz
                // (chooseScanTarget): from here on it has COME UP TO it and
                // holds the spot (NpcState scanSatOn; the steering arm and
                // chooseScanTarget's leash).
                npc.scanSatOn = npc.scanTarget;
                continue;
            }
            if (distanceSquared
                <= CONTRABAND_BUZZ_RADIUS * CONTRABAND_BUZZ_RADIUS) {
                // BUZZED: it flies on through, and its next think (the very
                // next tick) turns it for another ship.
                npc.scanLast = npc.scanTarget;
                delete npc.scanTarget;
                delete npc.scanSatOn;
                npc.nextDecision = time.time;
            }
        }
    },
    // Pinned into the NPC chain right after the plunder claim, the other
    // once-per-tick uuid-order sweep (#237: both read and write across
    // every entity), and before fire control, so a ship that has just
    // been scanned and turned criminal is fired on from the next think.
    after: [TimeSystem, NpcSteeringSystem, NpcPlunderBoardSystem],
    before: [NpcFireControlSystem],
});
