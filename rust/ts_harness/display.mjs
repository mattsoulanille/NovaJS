// A display at the far end of the bridge (packages/nova/src/rust_engine/frame_decoder.ts), which holds what it was told, as TS's display world does.
import './own_checkout.mjs';
import fs from 'node:fs';
import { FrameDecoder } from 'nova/dist/src/rust_engine/frame_decoder.js';
import { componentNames, copyMessage } from 'nova/dist/src/rust_engine/frame_message.js';

export const hasBridge = wasm => WebAssembly.Module.exports(new WebAssembly.Module(wasm)).some(e => e.name === 'bridge_encode');

/** For a run that checks what the display is told of each room: with a wasm that has no bridge every one of them fails, and only once it has been played. So it stops here. */
export function needsBridge(file, otherwise = '') {
    if (hasBridge(fs.readFileSync(file))) return;
    console.error(`${file} was built without \`--features bridge\`, which packages/nova/scripts/build_rust.mjs turns on: what the display is told cannot be checked with it${otherwise}`);
    process.exit(2);
}

/** All that is free in small pieces, and more than that, written over; then given back, `some` of it in another order. */
export function overwrite(x, pieces = 40_000, some = undefined) {
    const held = [];
    for (let k = 0; k < pieces; k++) held.push([x.alloc(1 + k % 160), 1 + k % 160]);
    if (!some) held.push([x.alloc(8 << 20), 8 << 20]);
    for (const [p, n] of held) new Uint8Array(x.memory.buffer, p, n).fill(0x58);
    for (let k = held.length - 1; some && k >= 0; k -= 1 + some(2)) { const [[p, n]] = held.splice(k, 1); x.dealloc(p, n); }
    for (const [p, n] of held) x.dealloc(p, n);
}

/** What no frame of any scene can have, and why: met.mjs asks for no scene with them. (check.mjs counts what both encoders tell.) */
export const NEVER_TOLD = {
    GateArrival: 'on a ship only from its record to that same step, which takes it off (GateArrivalSystem): scenes player_arrive, travel_gate. A GateTransitEvent has it',
    PendingMissionJump: "TS's encoder leaves out a ship that has it: scene mission_jump_in, plant 594",
    Projectile: 'on shots alone, and every shot goes as numbers in the packed lane (check.mjs compares that one too): TS packs whatever has ProjectileData and a place',
    ProjectileData: 'as Projectile: the lane has its id',
    JamDecisionComponent: 'as Projectile',
    ControlEvent: "the client's own, from its keyboard: no simulation gets one",
    ControlState: 'registered, and nothing emits it',
};

export class Display {
    constructor(engine) {
        this.x = engine.exports;
        this.decoder = new FrameDecoder(componentNames(this.x), id => id);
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
