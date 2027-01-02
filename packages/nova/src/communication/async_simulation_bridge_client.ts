import { Entity } from "nova_ecs/entity";
import { EncodedEntity, Serializer } from "nova_ecs/plugins/serializer_plugin";
import { ControlEvent } from "../nova_plugin/core/index.js";
import { EscortAction, FighterRefund } from "../nova_plugin/escorts/index.js";
import {
    CapturedShip, HailAction, StellarSetString,
} from "../nova_plugin/encounters/index.js";
import {
    AbortedMission, AcceptedMission, MissionSetString, NebulaExplored,
    RefusedMission,
} from "../nova_plugin/missions/index.js";
import { AnalogControlState } from "../nova_plugin/player/index.js";
import { AsyncSimulationBridgeHostApi, StepResult } from "./simulation_bridge_api.js";
import { decodeEntityOrThrow } from "./simulation_bridge_client.js";
import { SimulationFrame } from "./simulation_frame.js";
import { ChangesReceiver } from "./packed_changes.js";

/**
 * Thrown (as a rejection) by every in-flight or later call on an
 * AsyncSimulationBridgeClient once it has been closed. Callers that
 * race a system transition (the frame pump) catch this and bail out.
 */
export class SimulationBridgeClosedError extends Error {
    constructor() {
        super('Simulation bridge closed');
        this.name = 'SimulationBridgeClosedError';
    }
}

/**
 * Client for a host on the far side of a worker boundary (the comlink
 * transports in simulation_bridge_browser_worker.ts and
 * simulation_bridge_worker_threads.ts): every call is a message round
 * trip, and close() settles whatever is in flight.
 */
export class AsyncSimulationBridgeClient {
    // A shared, never-settled Promise.race contender retains a reaction
    // (and the completed frame) for every RPC until the system changes.
    // Keep only calls that can still be stranded by worker termination.
    private readonly pending = new Set<(error: Error) => void>();
    private closed = false;
    private readonly changes = new ChangesReceiver();

    constructor(
        private host: AsyncSimulationBridgeHostApi,
        private serializer: Serializer,
        private closeImpl?: () => void | Promise<void>,
    ) { }

    /**
     * Makes a worker call that close() can always settle: closing a
     * bridge whose worker is terminated mid-call would otherwise leave
     * the caller's promise unsettled FOREVER (a message posted to a
     * terminated worker gets no reply), which wedged the browser's frame
     * pump and froze every transit that raced it (the hypergate black
     * screen / jump white screen hang).
     */
    private async guard<T>(call: () => Promise<T>): Promise<T> {
        if (this.closed) {
            throw new SimulationBridgeClosedError();
        }
        let cancel!: (error: Error) => void;
        try {
            return await new Promise<T>((resolve, reject) => {
                cancel = reject;
                this.pending.add(cancel);
                call().then(resolve, reject);
            });
        } finally {
            this.pending.delete(cancel);
        }
    }

    async snapshot(): Promise<SimulationFrame> {
        return this.received(await this.guard(() => this.host.snapshot()));
    }

    /**
     * The frame, or what stands in for one that cannot be read because one
     * before it did not arrive: every entity in full, as it is now. Without
     * that, each later frame would be refused too.
     */
    private async received(frame: SimulationFrame): Promise<SimulationFrame> {
        if (this.changes.receive(frame)) {
            return frame;
        }
        console.error('A frame of the simulation does not follow on the one '
            + 'before it: it is not shown, and a complete one is asked for');
        const host = this.host as AsyncSimulationBridgeHostApi & {
            completeSnapshot?: () => Promise<SimulationFrame>;
        };
        if (typeof host.completeSnapshot !== 'function') {
            throw new Error('The simulation has no complete frame to give');
        }
        const complete = await this.guard(() => host.completeSnapshot!());
        // (What happened in the one that is refused names its entities in full.)
        return { ...complete, events: [...frame.events, ...complete.events] };
    }

    /**
     * Resolves to the host's own ms for the batch when it reports one
     * (see AsyncSimulationBridgeHostApi.step).
     */
    async step(count = 1): Promise<number | undefined> {
        const hostMs = await this.guard(() => this.host.step(count));
        return typeof hostMs === 'number' ? hostMs : undefined;
    }

    /**
     * Combined step + snapshot in one worker RPC round trip, falling back to
     * separate `step` + `snapshot` calls for mock hosts that only implement
     * the base interface.
     */
    async stepAndSnapshot(count = 1):
        Promise<Partial<StepResult> & Pick<StepResult, 'frame'>> {
        const combinedHost = this.host as AsyncSimulationBridgeHostApi & {
            stepAndSnapshot?: (count?: number) => Promise<Partial<StepResult> & Pick<StepResult, 'frame'>>;
        };
        if (typeof combinedHost.stepAndSnapshot === 'function') {
            const result = await this.guard(() => combinedHost.stepAndSnapshot!(count));
            return {
                hostMs: typeof result.hostMs === 'number' ? result.hostMs : undefined,
                frame: await this.received(result.frame),
                ...(result.leadMs !== undefined ? { leadMs: result.leadMs } : {}),
            };
        }
        const hostMs = await this.step(count);
        const frame = await this.snapshot();
        return { hostMs, frame };
    }

    async catchUpToRoomClock(): Promise<number> {
        return await this.guard(() => this.host.catchUpToRoomClock());
    }

    async controlEvents(events: ControlEvent[]) {
        await this.guard(() => this.host.controlEvents(events));
    }

    async analogControl(control: AnalogControlState) {
        await this.guard(() => this.host.analogControl(control));
    }

    async setTarget(target: string | null) {
        await this.guard(() => this.host.setTarget(target));
    }

    async setPlanetTarget(target: string | null) {
        await this.guard(() => this.host.setPlanetTarget(target));
    }

    async autopilot(target: string | null) {
        await this.guard(() => this.host.autopilot(target));
    }

    async setTurretAim(accurate: boolean) {
        await this.guard(() => this.host.setTurretAim(accurate));
    }

    async jettisonCargo() {
        await this.guard(() => this.host.jettisonCargo());
    }

    async hail(action: HailAction) {
        await this.guard(() => this.host.hail(action));
    }

    async escortAction(action: EscortAction) {
        await this.guard(() => this.host.escortAction(action));
    }

    async refundFighter(refund: FighterRefund) {
        await this.guard(() => this.host.refundFighter(refund));
    }

    async acceptMission(accepted: AcceptedMission) {
        await this.guard(() => this.host.acceptMission(accepted));
    }

    async refuseMission(refused: RefusedMission) {
        await this.guard(() => this.host.refuseMission(refused));
    }

    async abortMission(aborted: AbortedMission) {
        await this.guard(() => this.host.abortMission(aborted));
    }

    async captureShip(capture: CapturedShip) {
        await this.guard(() => this.host.captureShip(capture));
    }

    async stellarSetString(record: StellarSetString) {
        await this.guard(() => this.host.stellarSetString(record));
    }

    async missionSetString(record: MissionSetString) {
        await this.guard(() => this.host.missionSetString(record));
    }

    async nebulaExplored(record: NebulaExplored) {
        await this.guard(() => this.host.nebulaExplored(record));
    }

    async addEntity(uuid: string, entity: Entity) {
        await this.guard(() =>
            this.host.addEntity(uuid, this.serializer.encode(entity)));
    }

    async removeEntity(uuid: string) {
        await this.guard(() => this.host.removeEntity(uuid));
    }

    async setPlayerJumpRoute(route: string[]) {
        await this.guard(() => this.host.setPlayerJumpRoute(route));
    }

    async setSpeedVote(wantFast: boolean, inSpace: boolean) {
        await this.guard(() => this.host.setSpeedVote(wantFast, inSpace));
    }

    async spawnNpc(shipId: string) {
        await this.guard(() => this.host.spawnNpc(shipId));
    }

    async spawnNpcsAcrossSystem(shipIds: readonly string[]) {
        await this.guard(() => this.host.spawnNpcsAcrossSystem(shipIds));
    }

    async rewind(ticks: number) {
        return this.guard(() => this.host.rewind(ticks));
    }

    async resync() {
        return this.guard(() => this.host.resync());
    }

    async status() {
        return this.guard(() => this.host.status());
    }

    async entityHashes() {
        return this.guard(() => this.host.entityHashes());
    }

    async perfCounters() {
        return this.guard(() => this.host.perfCounters());
    }

    getSerializer() {
        return this.serializer;
    }

    decodeEntity(entity: EncodedEntity) {
        return decodeEntityOrThrow(this.serializer, entity);
    }

    async close() {
        // Settle every in-flight (and future) call BEFORE terminating
        // the worker: terminate() silences the worker, so any call
        // still awaiting a reply would never settle.
        this.closed = true;
        const error = new SimulationBridgeClosedError();
        for (const cancel of this.pending) {
            cancel(error);
        }
        this.pending.clear();
        await this.closeImpl?.();
    }
}
