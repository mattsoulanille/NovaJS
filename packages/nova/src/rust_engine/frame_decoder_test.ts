import 'jasmine';
import { FrameDecoder, stringsRunOut } from './frame_decoder.js';
import { componentNames, copyMessage, FrameMessage, HEAD_BYTES } from './frame_message.js';

const NONE = 0xffffffff;

/** A message as the engine writes one (rust/crates/bridge/src/lib.rs), from
 * the counts and operations given here by hand. */
function message({ records = 0, removed = 0, events = 0, shots = [] as number[], weapons = [] as number[],
    first = false, ops = [] as number[], nums = [] as number[], strings = undefined as string[] | undefined }): FrameMessage {
    const all = [records, removed, events, shots.length / 8, 0, weapons.length, first ? 1 : 0, ...weapons, ...ops];
    const numbers = [1000, 1 / 60, 1000 / 60, 60, ...nums];
    const buffer = new ArrayBuffer(HEAD_BYTES + numbers.length * 8 + (all.length + shots.length) * 4);
    new Uint32Array(buffer, 0, 3).set([numbers.length, all.length, shots.length]);
    new Float64Array(buffer, HEAD_BYTES, numbers.length).set(numbers);
    new Uint32Array(buffer, HEAD_BYTES + numbers.length * 8, all.length).set(all);
    new Float32Array(buffer, HEAD_BYTES + numbers.length * 8 + all.length * 4).set(shots);
    return { buffer, strings };
}

const token = (kind: number, more = 0) => (more << 4 | kind) >>> 0;
const key = (id: number) => token(2, id), text = (id: number) => token(4, id);
const OBJECT = token(0), END = token(1), NUMBER = token(3);
/** The head of a record. */
const added = (slot: number) => slot << 2 | 1, changed = (slot: number) => slot << 2;

describe('FrameDecoder', () => {
    let decoder: FrameDecoder;
    /** Two entities: 'ann' in slot 0, 'room:entity:7' in slot 1. */
    const start = () => message({
        first: true, records: 2, strings: ['ann', 'room:entity:', 'hull', 'x'],
        ops: [
            added(0), 1, 0, 0, 0, OBJECT, key(2), text(3), END,
            added(1), 0, 2, 7,
        ],
    });

    beforeEach(() => {
        decoder = new FrameDecoder(['Ship', 'Cargo'], id => ({ id, of: 'the display' }));
    });

    it('tells what is new with all it has, in order', () => {
        const frame = decoder.decode(start());
        expect(frame.added).toEqual([
            ['ann', { name: undefined, components: [['Ship', { hull: 'x' }]] }],
            ['room:entity:7', { name: undefined, components: [] }],
        ]);
        expect(frame.changed).toEqual([]);
        expect(frame.removed).toEqual([]);
        expect(frame.time).toEqual({ time: 1000, delta_s: 1 / 60, delta_ms: 1000 / 60, frame: 60 });
    });

    it('tells of a known one what changed, what it lost, and that it is gone', () => {
        decoder.decode(start());
        const frame = decoder.decode(message({
            records: 1, removed: 1, nums: [5],
            ops: [changed(1), 1 << 8 | 1, 0, OBJECT, key(2), NUMBER, END, 1, 0],
        }));
        expect(frame.changed).toEqual([['room:entity:7', { changed: [['Ship', { hull: 5 }]], removed: ['Cargo'] }]]);
        expect(frame.removed).toEqual(['ann']);
        expect(decoder.decode(message({})).removed).toEqual([]);
    });

    it('reads every kind of value', () => {
        decoder.decode(start());
        const frame = decoder.decode(message({
            records: 1, nums: [-0, NaN],
            ops: [changed(0), 1, 1, token(10, 8), NUMBER, NUMBER, token(5, 2), 9, token(6), token(7), token(8), token(9), token(10, 0)],
        }));
        const [, list] = frame.changed[0][1].changed[0];
        expect(list).toEqual([-0, NaN, 'room:entity:9', true, false, null, undefined, []]);
    });

    it('refuses what no engine writes', () => {
        decoder.decode(start());
        expect(() => decoder.decode(message({ records: 1, ops: [changed(0), 1, 0, token(15)] }))).toThrowError(/token 15/);
    });

    it('gives an event its tick, or none if it was emitted between two', () => {
        const event = (tick: number) => message({ first: true, events: 1, strings: ['LandEvent', 'id'],
            ops: [4, tick, 0, OBJECT, key(1), text(0), END] });
        expect(decoder.decode(event(61)).events).toEqual([{ name: 'LandEvent', data: { id: 'LandEvent' }, tick: 61 }]);
        const [between] = decoder.decode(event(NONE)).events;
        expect('tick' in between).toBeFalse();
        expect('entityUuids' in between).toBeFalse();
    });

    it('says whom an event is for, nobody among them', () => {
        decoder.decode(start());
        const { events } = decoder.decode(message({
            events: 2, strings: ['PlayerSoundEvent'],
            ops: [4 | 1 << 8, 61, 4, 2, 0, 0, 2, 7, OBJECT, END, 4 | 1 << 8, 61, 4, 0, OBJECT, END],
        }));
        expect(events.map(e => e.entityUuids)).toEqual([['ann', 'room:entity:7'], []]);
    });

    it("gives a shot's event the weapon data of the display", () => {
        decoder.decode(start());
        const { events } = decoder.decode(message({
            events: 2, strings: ['nova:128'], nums: [3, 4, 5, 6],
            ops: [3 | 1 << 8, 61, 4, 0, 0, 2, 61, 4],
        }));
        const projectileData = { id: 'nova:128', of: 'the display' } as unknown;
        expect(events as unknown).toEqual([
            { name: 'ProjectileCollision', data: { position: { x: 3, y: 4 }, projectileData, otherUuid: 'ann' }, tick: 61 },
            { name: 'ProjectileExplodeEvent', data: { position: { x: 5, y: 6 }, projectileData }, tick: 61 },
        ]);
    });

    it('hands on the lane of shots', () => {
        const lane = [1, 2, 3, 4, 5, 6, 0, 8];
        const { packedProjectiles } = decoder.decode(message({ first: true, shots: lane, weapons: [0], strings: ['nova:128'] }));
        expect(packedProjectiles).toEqual({ count: 1, simTimeMs: 1000, data: new Float32Array(lane), weaponIds: ['nova:128'], missileCount: 0 });
    });

    it('replaces what the display has when the engine starts over', () => {
        decoder.decode(start());
        const frame = decoder.decode(message({ first: true, records: 1, strings: ['room:entity:', 'new'], ops: [added(0), 0, 1, 7] }));
        expect(frame.added.map(([uuid]) => uuid)).toEqual(['room:entity:7']);
        expect(frame.removed).toEqual(['ann']);
        // (Its slots and strings are the new ones.)
        expect(decoder.decode(message({ removed: 1, ops: [0] })).removed).toEqual(['room:entity:7']);
    });

    it('says when to start over, and no more once it has', () => {
        const many = (n: number) => Array.from({ length: n }, (_, k) => `${k}`);
        decoder.decode(start());
        decoder.decode(message({ strings: many(99_000) }));
        expect(decoder.stringsRunOut).toBeFalse();
        decoder.decode(message({ strings: many(2_000) }));
        expect(decoder.stringsRunOut).toBeTrue();
        decoder.decode(start());
        expect(decoder.stringsRunOut).toBeFalse();
    });

    it('lets a room that needs many strings have them, up to what the engine can tell', () => {
        expect(stringsRunOut(150_000, 60_000)).toBeFalse();
        expect(stringsRunOut(250_000, 60_000)).toBeTrue();
        expect(stringsRunOut(999_999, 600_000)).toBeFalse();
        expect(stringsRunOut(1_000_001, 600_000)).toBeTrue();
    });
});

describe('copyMessage', () => {
    /** An engine whose memory has a message at 64 and `said` at 8. */
    function engine(said: string) {
        const memory = new WebAssembly.Memory({ initial: 1 }), bytes = new TextEncoder().encode(said);
        new Uint8Array(memory.buffer, 8).set(bytes);
        return { memory, bridge_components: () => 8, last_str: () => 8, last_len: () => bytes.length };
    }

    it('takes everything out of the memory, which may be written over then', () => {
        const from = engine('ann,béa');
        new Uint32Array(from.memory.buffer, 64, 8).set([128, 7, 256, 4, 384, 0, 512, 2]);
        new Uint32Array(from.memory.buffer, 128, 7).set([0, 0, 0, 0, 0, 0, 1]);
        new Float64Array(from.memory.buffer, 256, 4).set([1000, 0.5, 500, 2]);
        new Uint32Array(from.memory.buffer, 512, 4).set([8, 3, 12, 4]);
        const copy = copyMessage(from, 64);
        new Uint8Array(from.memory.buffer).fill(0x58);
        expect(copy.strings).toEqual(['ann', 'béa']);
        expect(new FrameDecoder([], id => id).decode(copy).time).toEqual({ time: 1000, delta_s: 0.5, delta_ms: 500, frame: 2 });
    });

    it('says why there is none', () => {
        expect(() => copyMessage(engine('no room'), 0)).toThrowError('bridge_encode: no room');
    });

    it('names the components in their order', () => {
        expect(componentNames(engine('Ship,Cargo'))).toEqual(['Ship', 'Cargo']);
    });
});
