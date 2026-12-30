// A display at the far end of the bridge (bench/bridge/decode.mjs), which holds what it was told, as TS's display world does.
import { Decoder } from '../bench/bridge/decode.mjs';
import { componentNames, copyMessage } from '../bench/bridge/worker_side.mjs';

export const hasBridge = wasm => WebAssembly.Module.exports(new WebAssembly.Module(wasm)).some(e => e.name === 'bridge_encode');

/** All that is free in small pieces, and more than that, written over; then given back, `some` of it in another order. */
export function overwrite(x, pieces = 40_000, some = undefined) {
    const held = [];
    for (let k = 0; k < pieces; k++) held.push([x.alloc(1 + k % 160), 1 + k % 160]);
    if (!some) held.push([x.alloc(8 << 20), 8 << 20]);
    for (const [p, n] of held) new Uint8Array(x.memory.buffer, p, n).fill(0x58);
    for (let k = held.length - 1; some && k >= 0; k -= 1 + some(2)) { const [[p, n]] = held.splice(k, 1); x.dealloc(p, n); }
    for (const [p, n] of held) x.dealloc(p, n);
}

/** What the display is not told yet (crates/bridge/src/lib.rs, NOT_BRIDGED_YET; a component is in both or in none. Who reads it: PROGRESS.md, "What the bridge does not send yet"). */
export const LEFT_OUT = new Set([
    'ActiveSecondaryWeapon', 'AggressionComponent', 'Autopilot', 'Boarding', 'BombFuses', 'ControlledBy', 'Credits', 'DominatedStellars', 'FoldState',
    'GateArrival', 'HyperspaceArrival', 'JumpRouteComponent', 'NoRespawn', 'ReinforcementCalls', 'RoomSpeed', 'StellarBribes', 'StrictPlay',
    'TractorShot', 'TurretAim', 'WormholeWindow', 'SentHail', 'StellarHaggle', 'PendingStellarSetStrings', 'SystemVisit', 'GameDate', 'FuelHaggle',
    'MercyHaggle', 'MissionShipComponent', 'Missions', 'PendingMissionJump', 'CarriedClock', 'ActiveRanksComponent', 'AggressionSuppressGovtsComponent',
    'CombatRating', 'ContrabandScanned', 'ControlBitsComponent', 'CronStates', 'PendingAutoAbortShips', 'PendingMissionNotices', 'PlayerNames',
    'ShipOfferSpentComponent', 'ShipPaint', 'StoredShips', 'SystemLegalRecords', 'EscortIdentity', 'EscortLanding', 'EscortOrders', 'EscortPayroll',
    'PlayerEscort',
]);

/** The events that nobody taps in the engine yet (crates/sim/src/outbox.rs has the others). An event that TS registers is here or in `EVENT_NAMES` (decode.mjs), never in both. */
export const NOT_TAPPED = new Set([
    'SoundEvent', 'PlayerSoundEvent', 'AsteroidBreakEvent', 'BombExplodedEvent', 'CargoJettisonedEvent', 'ContrabandScanEvent',
    'BoardingBlockedEvent', 'BoardingRepelledEvent', 'PlunderSelfDestructEvent', 'PlayerPlunderedEvent', 'BoardGrantEvent', 'CaptureAssignedEvent',
    'BayCaptureEvent', 'EscortRepairedEvent', 'ShipDisabledEvent', 'ShipRepairedEvent', 'AssistCompleteEvent', 'RescueBoardedEvent',
    'MissionCargoRetrievedEvent', 'FightersRecalledAtJumpEvent', 'DistressCallEvent', 'StellarDominatedEvent', 'ReinforcementArrivalEvent',
    'LandingRequestEvent', 'LandingClearedEvent', 'LandingBlockedEvent', 'LandEvent', 'FinishJumpEvent', 'GateTransitEvent', 'EscortJumpEvent',
    'EscortLandedEvent', 'MissionSystemMoveEvent', 'FighterDockedEvent', 'FightersAbandonedEvent', 'ControlEvent', 'ChangeSecondaryEvent',
    'ControlState',
]);

/** Of these two lists, what no frame of any scene can have, and why: met.mjs asks for no scene with them. (check.mjs counts what TS's encoder tells, after a step.) */
export const NEVER_TOLD = {
    GateArrival: 'on a ship only from its record to that same step, which takes it off (GateArrivalSystem): scenes player_arrive, travel_gate',
    PendingMissionJump: "TS's encoder leaves out a ship that has it: scene mission_jump_in, plant 594",
    ControlEvent: "the client's own, from its keyboard: no simulation gets one",
    ControlState: 'registered, and nothing emits it',
};

export class Display {
    constructor(engine) {
        this.x = engine.exports;
        this.decoder = new Decoder(componentNames(this.x), id => id);
        /** uuid -> {name, components: Map} */
        this.entities = new Map();
        /** The lane of the last message (packed_render_frame.ts): no entity's, each message has them all. */
        this.shots = undefined;
        this.strings = 0;
    }
    /** Takes the next message. `between`: run when it is written and not yet read. */
    tell(between) {
        const out = this.x.bridge_encode();
        if (out === 0) copyMessage(this.x, out); // (Which throws, with the reason. `between` may bring another.)
        between?.();
        const message = copyMessage(this.x, out);
        this.strings += message.strings?.length ?? 0;
        const { added, changed, removed, packedProjectiles } = this.decoder.decode(message);
        this.shots = packedProjectiles;
        for (const u of removed) if (!this.entities.delete(u)) throw new Error(`${u} is taken from the display, which does not have it`);
        for (const [u, { name, components }] of added) this.entities.set(u, { name, components: new Map(components) });
        for (const [u, c] of changed) {
            const e = this.entities.get(u);
            if (!e) throw new Error(`${u} changes, which the display does not have`);
            if ('name' in c) e.name = c.name;
            for (const [k, v] of c.changed) e.components.set(k, v);
            for (const k of c.removed) if (!e.components.delete(k)) throw new Error(`${k} is taken from ${u} in the display, which does not have it`);
        }
    }
}
