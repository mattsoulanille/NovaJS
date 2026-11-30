import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { MissionsComponent } from '../player/index.js';
import {
    CargoComponent, CloakActiveComponent, DisabledComponent,
    ExplodingComponent, isTargetable, OutfitsStateComponent,
} from '../ship/index.js';
import {
    CONTRABAND_SCAN_SEEK_RANGE, CONTRABAND_SIT_LEASH, ContrabandFindings,
    findContraband,
    isDetection, newContraband,
} from './contraband.js';
import { chooseNearest } from './npc_targeting.js';
import { Random } from 'nova_ecs/plugins/random_plugin';

/**
 * The contraband scan's TARGETING half (see contraband_scan.ts for the
 * scan itself): the scanned-this-visit marker, what a scanner finds
 * aboard a ship, and which ship an interceptor goes to scan. Kept apart
 * from the systems so the decision system can read it without an import
 * cycle through the steering system.
 */
/**
 * The marker a scan leaves on the scanned ship: it has been scanned on
 * this visit, and what that scan found (`found`). It is not scanned
 * again on this visit unless it carries contraband the marker does not
 * name.
 *
 * THE RULE, from two measurements (docs/reference_experiments.md):
 * a ship is scanned again on the same visit only when it carries
 * contraband that its last scan did not find; a new visit (an arrival by
 * jump) starts afresh.
 *  - "Contraband wave 14": the visit is a stay in the system between two
 *    ARRIVALS BY JUMP, not between landings. A pod pilot was fined once in
 *    a 5.5 min visit, not again in 70 s after a landing and takeoff, and
 *    a pilot scanned before landing (who then accepted a ScanMask-0
 *    mission: nothing new that was illegal) was not rescanned on takeoff;
 *    a jump out to the linked system and straight back was fined again
 *    within about 10 s of the arrival.
 *  - "A14 / contraband wave 15", `w15_several`: a pod pilot fined at
 *    Enter Ship landed, bought illegal jünk and took a Flags 0x0020
 *    mission whose cargo was illegal, and WAS scanned again at takeoff
 *    (one line, naming the jünk; one more fine).
 * So the marker survives a landing (the ship leaves the world and comes
 * back with it) and goes only when the ship crosses into a fresh world
 * (pilot/transition_prep.ts clears it on every crossing: a jump, a
 * hypergate or wormhole transit, a mission's system move); and while it
 * stands, needsScan asks whether anything illegal aboard is missing from
 * `found`. GUESSES: contraband gained in space (plunder) counts as new
 * too, not only what a landing brings; and a second scanning govt with a
 * different ScanMask scans for what the first did not find.
 *
 * `hostile` is the second half of the same measurement: after a
 * DETECTION (a fine line: an outfit, jünk or a mission's cargo), the
 * scanning government's ships attacked the player for the rest of that
 * stay in space, whatever their CrimeTol (30000 in the run, with the
 * record at -50), and after a landing they were peaceful again. So it
 * names the scanning govt until the ship lands
 * (encounters/boarding_plugin's BoardingLandingResetSystem calls
 * endContrabandHostility) or leaves; the reputation layer reads it
 * through govt_disposition's `otherDetectedBy`. GUESS: a scan that only
 * failed a Flags 0x0020 mission ("Your ship has been scanned - mission
 * failed.") is not a detection and leaves no hostility (wave 12 did not
 * say whether the cutters turned).
 */
export const ContrabandScannedType = t.intersection([t.type({
    /** Sim time (ms) of the scan. */
    at: t.number,
}), t.partial({
    /** The government whose scan DETECTED contraband aboard, while its
     * ships still attack this pilot (until a landing). */
    hostile: t.string,
    /** What the scan found (contraband.ts's ContrabandFindings.items:
     * sorted "outfit:<id>" / "junk:<id>" / "mission:<id>" keys); absent
     * when it found nothing. */
    found: t.array(t.string),
})]);
export type ContrabandScannedState = t.TypeOf<typeof ContrabandScannedType>;
export const ContrabandScannedComponent =
    new Component<ContrabandScannedState>('ContrabandScanned');

/** Drops a ship's scanned-this-visit marker (a crossing into a fresh
 * world: a new visit). */
export function clearContrabandScan(entity: Entity): void {
    entity.components.delete(ContrabandScannedComponent);
}

/**
 * A LANDING: the detection's hostility ends (the scanning govt's ships
 * were peaceful after the reference pilot took off again), but the
 * scanned marker stays, with what it found, so the pilot is not scanned
 * again until he arrives by jump or takes off with new contraband. Sets
 * a fresh object rather than editing the stored one (the component is
 * synced state).
 */
export function endContrabandHostility(entity: Entity): void {
    const scanned = entity.components.get(ContrabandScannedComponent);
    if (scanned?.hostile !== undefined) {
        entity.components.set(ContrabandScannedComponent, {
            at: scanned.at,
            ...(scanned.found ? { found: scanned.found } : {}),
        });
    }
}

/** The marker a scan with `findings` leaves, at sim time `at`, by
 * `govtId`: a DETECTION names the govt as `hostile`, and whatever was
 * found is remembered as `found`. */
export function scannedMarker(at: number, govtId: string,
    findings: ContrabandFindings): ContrabandScannedState {
    return {
        at,
        ...(isDetection(findings) ? { hostile: govtId } : {}),
        ...(findings.items.length > 0 ? { found: [...findings.items] } : {}),
    };
}

/** The government whose contraband scan has turned its ships on `ship`
 * for the rest of this stay in space, if any. */
export function contrabandDetectedBy(ship: Entity | undefined):
    string | undefined {
    return ship?.components.get(ContrabandScannedComponent)?.hostile;
}

/** What `govtMask` finds aboard `ship`, through the staged caches. */
export function contrabandAboard(ship: Entity, govtMask: number,
    gameData: SimulationGameDataInterface): ContrabandFindings {
    return findContraband(govtMask, {
        outfits: ship.components.get(OutfitsStateComponent),
        cargo: ship.components.get(CargoComponent),
        missions: ship.components.get(MissionsComponent),
    },
        // Staged: a ship's own outfits stage with it (entity_data_loader),
        // in-flight grants through loadOutfitsGameData, and every jünk at
        // world genesis (make_system.ts). So the reads are warm on every
        // peer.
        id => gameData.data.Outfit.getCached(id),
        id => gameData.data.Junk.getCached(id));
}

/**
 * Whether `ship` may be scanned at all right now: present, flying (not
 * disabled, not exploding) and visible. Whether it NEEDS a scan is
 * needsScan's question.
 */
export function scannable(ship: Entity | undefined): ship is Entity {
    return ship !== undefined
        && ship.components.has(MovementStateComponent)
        && !ship.components.has(DisabledComponent)
        && !ship.components.has(ExplodingComponent)
        && isTargetable(ship.components.get(CloakActiveComponent));
}

/**
 * Whether `ship`, on which a scan would find `findings`, is due one: it
 * has not been scanned this visit, CLEAN OR NOT, or it carries contraband
 * its last scan did not find (the marker's `found`; see
 * ContrabandScannedType for the measurements).
 *
 * A clean ship is scanned too, once a visit: reference "A14 / contraband
 * wave 16", `w16_clean_several`, a cutter came up to a pilot carrying
 * nothing illegal and sat on it, and nothing was said (one cutter, one
 * run; the scan of a clean ship says nothing, ContrabandScanSystem). This
 * replaces wave 11's "a clean ship is never approached".
 */
export function needsScan(ship: Entity, findings: ContrabandFindings):
    boolean {
    const scanned = ship.components.get(ContrabandScannedComponent);
    return !scanned || newContraband(findings, scanned.found).length > 0;
}

/**
 * Whether an interceptor may SIT by `ship` (the scanned player ship it
 * buzzed last, when there is no other ship to buzz; chooseScanTarget): the
 * ship has been scanned on this visit (it carries the marker). It sits
 * until the ship lands or jumps out (it leaves the world: the scan sweep
 * and the steering arm then drop it), flies off, another ship turns up to
 * buzz, or it has something better to do (an enemy or an aggressor first;
 * the decision system).
 *
 * MEASURED, reference "Contraband / W1 / C1, wave 18" (pilot
 * `w17_scan_clean`, a clean Kit Lancer among four Kit Customs Big
 * cutters, NOTHING ELSE in the system): the cutters sat 23-51 px from the
 * pilot, not moving at all, from 20 s to the end of an 8.5 min watch.
 * With other ships in the system they never sit: reference "Scanner
 * behaviour after a scan (scanhover)", chooseScanTarget.
 *
 * MEASURED, reference "Contraband / rescue / A14, wave 19" (the same
 * pilot and cutters): a cutter does NOT follow a clean ship that flies
 * off. The pilot flew 2,700 px north; the cutters stayed with the port,
 * one blip on the radar, and none came after him in the next 50 s. So the
 * sit holds the SPOT, not the ship: once an interceptor has come up to the
 * ship (NpcState.scanSatOn) it moves after it no faster than
 * CONTRABAND_SIT_SPEED, and lets go when the ship is CONTRABAND_SIT_LEASH
 * away (chooseScanTarget; the steering arm brakes it there meanwhile).
 *
 * A landing ends the sit (the ship leaves the world); when he takes off
 * again the cutter comes back to sit by him if he is still the one ship
 * there (GUESS for a lone pilot; the marker survives the landing, so he is
 * not scanned again). With others there the scanhover cutters were on the
 * pilot at his take-off and then buzzed on.
 */
export function holdingScan(ship: Entity): boolean {
    return ship.components.has(ContrabandScannedComponent);
}

/**
 * Whether `ship` can be BUZZED: present and flying or adrift (a disabled
 * derelict is buzzed too), visible, and not blowing up.
 */
export function buzzable(ship: Entity | undefined): ship is Entity {
    return ship !== undefined
        && ship.components.has(MovementStateComponent)
        && !ship.components.has(ExplodingComponent)
        && isTargetable(ship.components.get(CloakActiveComponent));
}

/**
 * The ship an interceptor of a scanning govt flies at next (mode 'scan'),
 * or undefined for none. `players` are [uuid, distance²] of the player
 * ships it may consider (the decision system has already dropped its own
 * side, a briber, the disabled, the cloaked and every ship it is about to
 * attack); `others` the same for every OTHER ship it may buzz (NPCs of any
 * govt but its own and its allies', derelicts included). `last` is the
 * ship it buzzed last (NpcState.scanLast), `satOn` the one it has come up
 * to and sits by (NpcState.scanSatOn).
 *
 *  1. A player ship DUE a scan by `govtMask` within
 *     CONTRABAND_SCAN_SEEK_RANGE (needsScan: not scanned this visit, clean
 *     or not, or carrying new contraband since): the one it is already
 *     flying to while it still qualifies (sticky, like the plunder run),
 *     else the nearest (uuid tie-break, chooseNearest).
 *  2. Else, when `mayHold` (it is not a ship passing through, past its
 *     departure time), it BUZZES: the ship it is already flying at, while that is still
 *     there and is not the one it buzzed last; else one of the ships within
 *     the seek range other than `last`, drawn from `random` (in uuid
 *     order, so every peer draws the same ship).
 *  3. Else, when `mayHold`, it SITS by `last`: a player ship scanned this
 *     visit (holdingScan), still scannable and still a candidate, while it
 *     has not flown off (`satOn` names it and it is past
 *     CONTRABAND_SIT_LEASH); once let go, it does not come back to it.
 *
 * A pick in 1 or 2 that is the ONLY ship there to buzz is a sit too
 * (`sit`): the interceptor comes up beside it and stays, rather than
 * flying through and turning back for it forever.
 *
 * MEASURED, reference "Scanner behaviour after a scan (scanhover)" (three
 * kit cutters, a clean pilot, an immobile neutral AI 1, a 0x0800 derelict
 * and AI 1 traders): the cutters never sat on the pilot. Each flew ship to
 * ship at top speed, through each one (closest passes mostly 6-15 px),
 * overshooting 100-150 px before it turned: on the port with the neutral
 * 270 px off they shuttled between the two for 6 minutes, past the pilot
 * every 5 s or so; 330 px off the port they came by the pilot about every
 * 20 s and as often by the derelict 175 px from him. GUESSES: the pick
 * among the other ships (random; "nearest" would have kept them on the
 * pilot and the derelict alone), that its own govt's and its allies' ships
 * are not buzzed (no cutter was seen buzzing another), and the sit with
 * one ship (waves 16-19 had nothing else in the system).
 *
 * Reads synced state and staged caches; one PRNG draw per fresh buzz
 * pick, none otherwise.
 */
export interface ScanChoice {
    /** The ship to fly at (NpcState.scanTarget). */
    target: string;
    /** Whether to SIT by it rather than buzz it: the caller makes it the
     * interceptor's `scanLast` too, which is how the scan sweep and the
     * steering arm tell a sit from a buzz. */
    sit: boolean;
}

export function chooseScanTarget(current: string | undefined,
    last: string | undefined,
    players: ReadonlyArray<readonly [string, number]>,
    others: ReadonlyArray<readonly [string, number]>, govtMask: number,
    getEntity: (uuid: string) => Entity | undefined,
    gameData: SimulationGameDataInterface, random: Random, mayHold = true,
    satOn?: string): ScanChoice | undefined {
    const seek2 = CONTRABAND_SCAN_SEEK_RANGE * CONTRABAND_SCAN_SEEK_RANGE;
    // Every ship it could buzz at all, `last` included.
    const all = [...players, ...others]
        .filter(([uuid, d2]) => d2 <= seek2 && buzzable(getEntity(uuid)))
        .map(([uuid]) => uuid);
    // The one ship there: sit by it rather than fly through it (a buzz
    // would only bring it straight back).
    const alone = (uuid: string) => all.every(u => u === uuid);
    const qualifying = players.filter(([uuid, d2]) => {
        const ship = getEntity(uuid);
        return d2 <= seek2 && scannable(ship)
            && needsScan(ship, contrabandAboard(ship, govtMask, gameData));
    });
    const due = current !== undefined
        && qualifying.some(([u]) => u === current)
        ? current : qualifying.length > 0 ? chooseNearest(qualifying)
            : undefined;
    if (due !== undefined) {
        return { target: due, sit: alone(due) };
    }
    if (!mayHold) {
        return undefined;
    }
    const sittable = (uuid: string) => {
        const ship = getEntity(uuid);
        return players.some(([u]) => u === uuid) && scannable(ship)
            && holdingScan(ship);
    };
    const buzz = all.filter(u => u !== last);
    const next = current !== undefined && current !== last
        && buzz.includes(current) ? current
        : buzz.length > 0 ? buzz.sort()[random.below(buzz.length)]
            : undefined;
    if (next !== undefined) {
        return { target: next, sit: alone(next) && sittable(next) };
    }
    // Nothing else to buzz: sit by the scanned player ship it buzzed last.
    // Still sitting (`current` is it) while it has not flown off; or come
    // back to it after the buzz, but not to one it has let go (`satOn`
    // still names it: the decision step keeps that mark at the release).
    if (last === undefined || !sittable(last)) {
        return undefined;
    }
    const entry = players.find(([u]) => u === last)!;
    if (current === last ? !flownOff(last, satOn, entry[1])
        : current === undefined && satOn !== last) {
        return { target: last, sit: true };
    }
    return undefined;
}

/**
 * Whether the scanned ship `current`, `distanceSquared` from an
 * interceptor that has come up to `satOn`, has FLOWN OFF: the interceptor
 * had settled on it and it is now past CONTRABAND_SIT_LEASH (see
 * chooseScanTarget). An interceptor still closing on the ship never
 * counts it flown off.
 */
export function flownOff(current: string | undefined,
    satOn: string | undefined, distanceSquared: number): boolean {
    return current !== undefined && satOn === current
        && distanceSquared > CONTRABAND_SIT_LEASH * CONTRABAND_SIT_LEASH;
}
