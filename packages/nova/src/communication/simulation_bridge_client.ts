import { isLeft } from "fp-ts/lib/Either.js";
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
import { SimulationBridgeHostApi } from "./simulation_bridge_api.js";
import { SimulationFrame } from "./simulation_frame.js";

/** Decodes a wire entity, throwing a described error on failure. */
export function decodeEntityOrThrow(serializer: Serializer, entity: EncodedEntity): Entity {
    const decoded = serializer.decode(entity);
    if (isLeft(decoded)) {
        throw new Error(`Failed to decode entity: ${serializer.describeDecodeFailure(entity, decoded.left)}`);
    }
    return decoded.right;
}

/**
 * In-process client: the same-thread stand-in for the worker
 * transports. Everything crossing to the host is structuredClone'd so
 * callers see the postMessage boundary a real worker would impose
 * (no shared references, no functions, no class instances).
 */
export class SimulationBridgeClient {
    constructor(
        private host: SimulationBridgeHostApi,
        private serializer: Serializer,
    ) { }

    snapshot(): SimulationFrame {
        return structuredClone(this.host.snapshot());
    }

    step(count = 1) {
        this.host.step(count);
    }

    stepAndSnapshot(count = 1): { hostMs: number; frame: SimulationFrame } {
        const combinedHost = this.host as SimulationBridgeHostApi & {
            stepAndSnapshot?: (count?: number) => { hostMs: number; frame: SimulationFrame };
        };
        if (typeof combinedHost.stepAndSnapshot === 'function') {
            const result = combinedHost.stepAndSnapshot(count);
            return {
                hostMs: result.hostMs,
                frame: structuredClone(result.frame),
            };
        }
        const start = globalThis.performance?.now() ?? Date.now();
        this.host.step(count);
        const hostMs = (globalThis.performance?.now() ?? Date.now()) - start;
        return {
            hostMs,
            frame: structuredClone(this.host.snapshot()),
        };
    }

    catchUpToRoomClock() {
        return this.host.catchUpToRoomClock();
    }

    controlEvents(events: ControlEvent[]) {
        this.host.controlEvents(structuredClone(events));
    }

    analogControl(control: AnalogControlState) {
        this.host.analogControl(structuredClone(control));
    }

    setTarget(target: string | null) {
        this.host.setTarget(target);
    }

    setPlanetTarget(target: string | null) {
        this.host.setPlanetTarget(target);
    }

    autopilot(target: string | null) {
        this.host.autopilot(target);
    }

    setTurretAim(accurate: boolean) {
        this.host.setTurretAim(accurate);
    }

    jettisonCargo() {
        this.host.jettisonCargo();
    }

    hail(action: HailAction) {
        this.host.hail(structuredClone(action));
    }

    escortAction(action: EscortAction) {
        return this.host.escortAction(structuredClone(action));
    }

    refundFighter(refund: FighterRefund) {
        return this.host.refundFighter(structuredClone(refund));
    }

    acceptMission(accepted: AcceptedMission) {
        return this.host.acceptMission(structuredClone(accepted));
    }

    refuseMission(refused: RefusedMission) {
        return this.host.refuseMission(structuredClone(refused));
    }

    abortMission(aborted: AbortedMission) {
        return this.host.abortMission(structuredClone(aborted));
    }

    captureShip(capture: CapturedShip) {
        return this.host.captureShip(structuredClone(capture));
    }

    stellarSetString(record: StellarSetString) {
        return this.host.stellarSetString(structuredClone(record));
    }

    missionSetString(record: MissionSetString) {
        return this.host.missionSetString(structuredClone(record));
    }

    nebulaExplored(record: NebulaExplored) {
        return this.host.nebulaExplored(structuredClone(record));
    }

    addEntity(uuid: string, entity: Entity) {
        return this.host.addEntity(uuid, structuredClone(this.serializer.encode(entity)));
    }

    removeEntity(uuid: string) {
        this.host.removeEntity(uuid);
    }

    setPlayerJumpRoute(route: string[]) {
        this.host.setPlayerJumpRoute(structuredClone(route));
    }

    setSpeedVote(wantFast: boolean, inSpace: boolean) {
        this.host.setSpeedVote(wantFast, inSpace);
    }

    rewind(ticks: number) {
        return this.host.rewind(ticks);
    }

    resync() {
        return this.host.resync();
    }

    status() {
        return this.host.status();
    }

    entityHashes() {
        return this.host.entityHashes();
    }

    perfCounters() {
        return this.host.perfCounters();
    }

    spawnNpc(shipId: string) {
        return this.host.spawnNpc(shipId);
    }

    spawnNpcsAcrossSystem(shipIds: readonly string[]) {
        return this.host.spawnNpcsAcrossSystem(shipIds);
    }

    getSerializer() {
        return this.serializer;
    }

    decodeEntity(entity: EncodedEntity) {
        return decodeEntityOrThrow(this.serializer, entity);
    }
}
