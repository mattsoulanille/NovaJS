import 'jasmine';
import {
    PILOT_FILE_NO_ESCORT, PILOT_FILE_WITH_ESCORT,
} from './fixtures/sample_pilot_files.js';
import { cloneJson, jsonEqual, JsonValue } from './json_patch.js';
import {
    appendCheckpoint, CheckpointKindCodec, checkpointState, decodeHistory,
    decodeHistoryDetailed, encodeHistory, enforceCaps, FIRST_PILOT_HISTORY_VERSION,
    historyKeyFor, historyQuarantineKeyFor, isDepartureAnchor, latestState,
    loadHistory, MAX_CHECKPOINTS, MAX_LOADED_ANYWAY, openAtDepartureDecision,
    PILOT_HISTORY_MIGRATIONS, PILOT_HISTORY_VERSION,
    PilotHistory, PilotHistoryCodec, recordCheckpoint, removeHistory,
    rewindHistory, rewindPilotSave, rewindToLastDeparture, SALVAGED_LABEL,
    saveHistory,
    squashOldest, truncateAfter,
} from './pilot_history.js';

class MemoryStorage {
    private map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
    keys() { return [...this.map.keys()]; }
}

const SAVE_A = (PILOT_FILE_WITH_ESCORT as { save: JsonValue }).save;
const SAVE_B = (PILOT_FILE_NO_ESCORT as { save: JsonValue }).save;

/** A sequence of distinguishable envelopes: SAVE_A with credits = n. */
function envelopeWithCredits(n: number): JsonValue {
    const copy = cloneJson(SAVE_A) as { data: { credits: number } };
    copy.data.credits = n;
    return copy as JsonValue;
}

function build(count: number): PilotHistory {
    let history: PilotHistory | undefined;
    for (let i = 0; i < count; i++) {
        history = appendCheckpoint(history, envelopeWithCredits(i),
            { label: `Checkpoint ${i}`, kind: 'depart', system: `nova:${i}` });
    }
    return history!;
}

describe('pilot history', () => {
    describe('appendCheckpoint / checkpointState', () => {
        it('starts a history whose base is the first envelope', () => {
            const history = appendCheckpoint(undefined, SAVE_A,
                { label: 'Departed Earth', kind: 'depart', system: 'nova:130',
                  stellar: 'nova:128', date: { day: 1, month: 2, year: 1177 } });
            expect(history.checkpoints.length).toBe(1);
            expect(history.checkpoints[0].patch).toEqual([]);
            expect(history.checkpoints[0].label).toBe('Departed Earth');
            expect(history.checkpoints[0].system).toBe('nova:130');
            expect(history.checkpoints[0].stellar).toBe('nova:128');
            expect(history.checkpoints[0].date).toEqual(
                { day: 1, month: 2, year: 1177 });
            expect(jsonEqual(checkpointState(history, 0), SAVE_A)).toBeTrue();
        });

        it('stores each later checkpoint as a patch and folds it back exactly',
            () => {
                let history = appendCheckpoint(undefined, SAVE_A, { label: 'a' });
                history = appendCheckpoint(history, SAVE_B, { label: 'b' });
                history = appendCheckpoint(history, SAVE_A, { label: 'a again' });
                expect(history.checkpoints.map(c => c.id)).toEqual(['1', '2', '3']);
                expect(history.checkpoints[1].patch.length).toBeGreaterThan(0);
                expect(jsonEqual(checkpointState(history, 0), SAVE_A)).toBeTrue();
                expect(jsonEqual(checkpointState(history, 1), SAVE_B)).toBeTrue();
                expect(jsonEqual(checkpointState(history, 2), SAVE_A)).toBeTrue();
                expect(jsonEqual(latestState(history)!, SAVE_A)).toBeTrue();
                // The base is a copy, not an alias of the caller's object.
                expect(history.base).not.toBe(SAVE_A);
            });

        it('does not mutate the history it is given', () => {
            const first = appendCheckpoint(undefined, SAVE_A, { label: 'a' });
            const frozen = JSON.stringify(first);
            appendCheckpoint(first, SAVE_B, { label: 'b' });
            expect(JSON.stringify(first)).toEqual(frozen);
        });

        it('records an empty patch for an unchanged save', () => {
            let history = appendCheckpoint(undefined, SAVE_A, { label: 'a' });
            history = appendCheckpoint(history, SAVE_A, { label: 'same' });
            expect(history.checkpoints[1].patch).toEqual([]);
        });
    });

    describe('caps', () => {
        it('squashes the oldest checkpoints past MAX_CHECKPOINTS, keeping '
            + 'the oldest surviving state reachable', () => {
                const history = build(MAX_CHECKPOINTS + 5);
                expect(history.checkpoints.length).toBe(MAX_CHECKPOINTS);
                // The 5 oldest were folded into the base; the new oldest is
                // checkpoint 5 and its state is intact.
                expect(history.checkpoints[0].label).toBe('Checkpoint 5');
                expect(history.checkpoints[0].patch).toEqual([]);
                const oldest = checkpointState(history, 0) as
                    { data: { credits: number } };
                expect(oldest.data.credits).toBe(5);
                const newest = latestState(history) as { data: { credits: number } };
                expect(newest.data.credits).toBe(MAX_CHECKPOINTS + 4);
                // Ids keep counting up (never reused).
                expect(history.checkpoints[0].id).toBe('6');
            });

        it('squashes by byte size too', () => {
            const history = build(6);
            const bytes = JSON.stringify(history).length;
            const capped = enforceCaps(history, { maxBytes: bytes - 1 });
            expect(capped.checkpoints.length).toBeLessThan(6);
            expect(capped.checkpoints.length).toBeGreaterThanOrEqual(1);
            const newest = latestState(capped) as { data: { credits: number } };
            expect(newest.data.credits).toBe(5);
        });

        /** Each checkpoint's label and credits, oldest first. */
        const rows = (history: PilotHistory) => history.checkpoints.map(
            (c, i) => [c.label, (checkpointState(history, i) as
                { data: { credits: number } }).data.credits]);
        const LOADED = 'Loaded anyway without "gone"';

        it('keeps "Loaded anyway" checkpoints past MAX_CHECKPOINTS, each '
            + 'checkpoint with its own state', () => {
                let history = build(0);
                const anyway = new Set([3, 4, 50]);
                const last = 2 * MAX_CHECKPOINTS;
                for (let i = 0; i <= last; i++) {
                    history = appendCheckpoint(history, envelopeWithCredits(i),
                        { label: anyway.has(i) ? LOADED : `cp${i}` });
                }
                expect(history.checkpoints.length).toBe(MAX_CHECKPOINTS);
                expect(history.checkpoints[0].patch).toEqual([]);
                const first = last - (MAX_CHECKPOINTS - 3) + 1;
                expect(rows(history)).toEqual([
                    [LOADED, 3], [LOADED, 4], [LOADED, 50],
                    ...Array.from({ length: MAX_CHECKPOINTS - 3 },
                        (_, i) => [`cp${first + i}`, first + i]),
                ]);
            });

        it('keeps only the newest MAX_LOADED_ANYWAY of them', () => {
            let history = build(0);
            for (let i = 0; i < MAX_LOADED_ANYWAY + 5; i++) {
                history = appendCheckpoint(history, envelopeWithCredits(i),
                    { label: LOADED });
            }
            for (let i = 0; i < MAX_CHECKPOINTS; i++) {
                history = appendCheckpoint(history, envelopeWithCredits(1000),
                    { label: 'later' });
            }
            expect(rows(history).filter(([label]) => label === LOADED)
                .map(([, credits]) => credits))
                .toEqual(Array.from({ length: MAX_LOADED_ANYWAY },
                    (_, i) => i + 5));
        });

        it('folds everything else first when the size is over, and them only '
            + 'then', () => {
                let history = build(0);
                for (let i = 0; i < 6; i++) {
                    history = appendCheckpoint(history, envelopeWithCredits(i),
                        { label: i === 1 || i === 3 ? LOADED : `cp${i}` });
                }
                expect(rows(squashOldest(history, 1)).map(([l]) => l))
                    .toEqual([LOADED, 'cp2', LOADED, 'cp4', 'cp5']);
                expect(rows(squashOldest(history, 3)))
                    .toEqual([[LOADED, 1], [LOADED, 3], ['cp5', 5]]);
                expect(rows(squashOldest(history, 4)))
                    .toEqual([[LOADED, 3], ['cp5', 5]]);
                expect(rows(enforceCaps(history, { maxBytes: 1 })))
                    .toEqual([['cp5', 5]]);
            });

        it('keeps every kept state whole when what is folded between them '
            + 'changed something else', () => {
                // Each checkpoint changes a field of its own.
                const state = (n: number) => {
                    const envelope = envelopeWithCredits(0) as
                        { data: Record<string, JsonValue> };
                    for (let i = 0; i <= n; i++) {
                        envelope.data[`field${i}`] = i;
                    }
                    return envelope as JsonValue;
                };
                let history: PilotHistory | undefined;
                for (let i = 0; i < 9; i++) {
                    history = appendCheckpoint(history, state(i),
                        { label: i % 3 === 1 ? `${LOADED}${i}` : `cp${i}` });
                }
                for (let count = 1; count < 9; count++) {
                    const squashed = squashOldest(history!, count);
                    expect(squashed.checkpoints.length).toBe(9 - count);
                    squashed.checkpoints.forEach(({ label }, i) =>
                        expect(jsonEqual(checkpointState(squashed, i),
                            state(Number(label.at(-1))))).toBeTrue());
                }
            });

        it('never squashes below one checkpoint', () => {
            const history = build(3);
            expect(enforceCaps(history, { maxBytes: 1 }).checkpoints.length)
                .toBe(1);
            expect(squashOldest(history, 99).checkpoints.length).toBe(1);
        });
    });

    describe('truncateAfter / rewindHistory', () => {
        it('rewinds: truncates, records "Before rewind" and "Rewound to"', () => {
            const history = build(5);
            const current = envelopeWithCredits(1000); // ahead of the newest
            const { history: rewound, envelope } =
                rewindHistory(history, 2, current, 42);
            expect((envelope as { data: { credits: number } }).data.credits)
                .toBe(2);
            const labels = rewound.checkpoints.map(c => c.label);
            expect(labels).toEqual([
                'Checkpoint 0', 'Checkpoint 1', 'Checkpoint 2',
                'Before rewind', 'Rewound to: Checkpoint 2',
            ]);
            expect(rewound.checkpoints[3].kind).toBe('rewind');
            expect(rewound.checkpoints[3].at).toBe(42);
            // The pre-rewind save is still reachable...
            expect((checkpointState(rewound, 3) as
                { data: { credits: number } }).data.credits).toBe(1000);
            // ...and the newest checkpoint is the installed state.
            expect(jsonEqual(latestState(rewound)!, envelope)).toBeTrue();
            // The rewound-to checkpoint inherits the target's location.
            expect(rewound.checkpoints[4].system).toBe('nova:2');
        });

        it('rewinds without a current save (no "Before rewind")', () => {
            const { history: rewound } = rewindHistory(build(3), 0, undefined);
            expect(rewound.checkpoints.map(c => c.label))
                .toEqual(['Checkpoint 0', 'Rewound to: Checkpoint 0']);
        });

        it('truncateAfter drops the later checkpoints only', () => {
            const truncated = truncateAfter(build(4), 1);
            expect(truncated.checkpoints.length).toBe(2);
            expect(() => truncateAfter(build(2), 5)).toThrowError(RangeError);
        });
    });

    describe('storage', () => {
        it('records under <saveKey>:history and reloads', () => {
            const store = new MemoryStorage();
            recordCheckpoint('novajs:save:pilot-x', SAVE_A,
                { label: 'Departed Earth' }, store);
            recordCheckpoint('novajs:save:pilot-x', SAVE_B,
                { label: 'Bought stuff' }, store);
            expect(store.keys()).toEqual(['novajs:save:pilot-x:history']);
            expect(historyKeyFor('novajs:save')).toBe('novajs:save:history');
            const loaded = loadHistory('novajs:save:pilot-x', store)!;
            expect(loaded.checkpoints.map(c => c.label))
                .toEqual(['Departed Earth', 'Bought stuff']);
            expect(jsonEqual(checkpointState(loaded, 1), SAVE_B)).toBeTrue();
        });

        it('changes nothing by reading an unreadable history, and sets it '
            + 'aside when another takes its place', () => {
                const store = new MemoryStorage();
                store.setItem('novajs:save:history', '{not json');
                expect(loadHistory('novajs:save', store)).toBeUndefined();
                expect(store.keys()).toEqual(['novajs:save:history']);
                expect(store.getItem('novajs:save:history')).toBe('{not json');
                recordCheckpoint('novajs:save', SAVE_A, { label: 'x' }, store);
                expect(loadHistory('novajs:save', store)!.checkpoints
                    .map(c => c.label)).toEqual(['x']);
                expect(historyQuarantineKeyFor('novajs:save'))
                    .toBe('novajs:save:history:quarantine');
                expect(store.getItem('novajs:save:history:quarantine'))
                    .toBe('{not json');
            });

        it('leaves an unreadable history where it is when it cannot be set '
            + 'aside', () => {
                const store = new MemoryStorage();
                store.setItem('novajs:save:history', '{not json');
                const set = store.setItem.bind(store);
                store.setItem = (key, value) => {
                    if (key.endsWith(':quarantine')) {
                        throw new Error('full');
                    }
                    set(key, value);
                };
                recordCheckpoint('novajs:save', SAVE_A, { label: 'x' }, store);
                expect(store.getItem('novajs:save:history')).toBe('{not json');
            });

        it('removeHistory takes the quarantined history with it', () => {
            // Nothing else ever cleans the quarantine up, so a deleted
            // pilot would otherwise leave its unreadable bytes behind.
            const store = new MemoryStorage();
            for (const pilot of ['x', 'y']) {
                const key = `novajs:save:pilot-${pilot}`;
                store.setItem(historyKeyFor(key), '{not json');
                recordCheckpoint(key, SAVE_A, { label: 'x' }, store);
            }
            removeHistory('novajs:save:pilot-x', store);
            expect(store.keys().sort()).toEqual([
                historyKeyFor('novajs:save:pilot-y'),
                historyQuarantineKeyFor('novajs:save:pilot-y'),
            ]);
        });

        it('rejects an unknown version or a missing base', () => {
            expect(decodeHistory(JSON.stringify(
                { version: 99, base: {}, checkpoints: [] }))).toBeUndefined();
            expect(decodeHistory(JSON.stringify(
                { version: 1, base: null, checkpoints: [] }))).toBeUndefined();
            expect(decodeHistory(JSON.stringify(
                { version: 1, base: { a: 1 }, checkpoints: [] }))).toBeDefined();
        });

        it('derives its version from a (so far empty) migration list, and '
            + 'names the versions when it refuses a newer build\'s history', () => {
                expect(FIRST_PILOT_HISTORY_VERSION).toBe(1);
                expect(PILOT_HISTORY_MIGRATIONS).toEqual([]);
                expect(PILOT_HISTORY_VERSION).toBe(1);
                expect(decodeHistoryDetailed(
                    { version: 2, base: { a: 1 }, checkpoints: [] }))
                    .toEqual({
                        ok: false,
                        reason: 'The pilot history was written by a newer '
                            + 'build (version 2; this build reads up to 1).',
                    });
                expect(decodeHistoryDetailed({ version: 0, base: {}, checkpoints: [] }))
                    .toEqual({ ok: false, reason: jasmine.stringContaining('older') });
                expect(decodeHistoryDetailed({ version: 1, base: {}, checkpoints: [] }))
                    .toEqual({ ok: true, history: { version: 1, base: {}, checkpoints: [] } });
            });

        it('checkpoint kinds decode as stored and an unknown kind is kept, '
            + 'not rejected (the field is open in storage)', () => {
                const checkpoint = (kind: string) =>
                    ({ id: '1', label: 'x', patch: [], kind });
                for (const kind of CheckpointKindCodec.members) {
                    const history = decodeHistory(JSON.stringify({
                        version: 1, base: { a: 1 },
                        checkpoints: [checkpoint(kind)],
                    }));
                    expect(history?.checkpoints[0].kind).toBe(kind);
                }
                // A history written by a newer build.
                const raw = JSON.stringify({
                    version: 1, base: { a: 1 },
                    checkpoints: [checkpoint('teleport')],
                });
                const history = decodeHistory(raw);
                expect(history?.checkpoints[0].kind as string).toBe('teleport');
                // ...and re-encodes byte-for-byte.
                expect(JSON.stringify(PilotHistoryCodec.encode(history!)))
                    .toBe(raw);
                expect(decodeHistory(JSON.stringify({
                    version: 1, base: { a: 1 },
                    checkpoints: [{ id: '1', label: 'x', patch: [], kind: 7 }],
                }))).toBeUndefined();
            });

        it('rewindPilotSave installs the exact earlier save and keeps '
            + 'the pre-rewind save reachable', async () => {
                const store = new MemoryStorage();
                const key = 'novajs:save:pilot-r';
                let history: PilotHistory | undefined;
                for (let i = 0; i < 4; i++) {
                    history = appendCheckpoint(history, envelopeWithCredits(i),
                        { label: `cp${i}` });
                }
                saveHistory(key, history!, store);
                // The live save has moved on since the last checkpoint.
                store.setItem(key, JSON.stringify(envelopeWithCredits(77)));

                expect(await rewindPilotSave(key, 1, store, 5)).toBeTrue();
                const installed = JSON.parse(store.getItem(key)!);
                expect(jsonEqual(installed, envelopeWithCredits(1))).toBeTrue();
                const after = loadHistory(key, store)!;
                expect(after.checkpoints.map(c => c.label))
                    .toEqual(['cp0', 'cp1', 'Before rewind', 'Rewound to: cp1']);
                expect((checkpointState(after, 2) as
                    { data: { credits: number } }).data.credits).toBe(77);
            });

        it('rewindPilotSave refuses an unknown checkpoint without writing', async () => {
            const store = new MemoryStorage();
            expect(await rewindPilotSave('novajs:save:pilot-none', 0, store)).toBeFalse();
            expect(store.keys()).toEqual([]);
        });
    });

    describe('a damaged history (issue #515)', () => {
        const KEY = 'novajs:save:pilot-d';
        const LOADED = 'Loaded anyway without "gone"';
        /** loaded anyway(0), depart(1), purchase(2), depart(3). */
        function stored(): { store: MemoryStorage, history: PilotHistory } {
            const store = new MemoryStorage();
            let history: PilotHistory | undefined;
            for (const [i, [label, kind]] of ([
                [LOADED, 'other'], ['Departed Earth', 'depart'],
                ['Bought [a "Blaster"]}', 'purchase'],
                ['Departed Mars', 'depart'],
            ] as const).entries()) {
                history = appendCheckpoint(history, envelopeWithCredits(i),
                    { label, kind });
            }
            store.setItem(KEY, JSON.stringify(envelopeWithCredits(9)));
            return { store, history: history! };
        }
        const labels = (store: MemoryStorage) =>
            loadHistory(KEY, store)?.checkpoints.map(c => c.label);

        const damages: [string, (history: PilotHistory) => string][] = [
            ['cut short', history => {
                const text = encodeHistory(history);
                return text.slice(0, text.lastIndexOf('Departed Mars'));
            }],
            ['garbled in the text', history => encodeHistory(history)
                .replace('"label":"Departed Mars"', '"label":"Depa\u0000')],
            ['with a checkpoint of the wrong shape', history =>
                encodeHistory(history).replace('"Departed Mars"', '7')],
            ['with a patch that does not apply', history => {
                const damaged = structuredClone(history);
                damaged.checkpoints[3].patch =
                    [{ op: 'replace', path: '/no/where', value: 1 }];
                return encodeHistory(damaged);
            }],
        ];
        for (const [how, damage] of damages) {
            it(`${how} keeps its readable first part in the new one`,
                async () => {
                    const { store, history } = stored();
                    const text = damage(history);
                    store.setItem(historyKeyFor(KEY), text);
                    recordCheckpoint(KEY, envelopeWithCredits(9),
                        { label: 'Departed Venus', kind: 'depart' }, store);
                    expect(labels(store)).toEqual([LOADED, 'Departed Earth',
                        'Bought [a "Blaster"]}', SALVAGED_LABEL,
                        'Departed Venus']);
                    expect(store.getItem(historyQuarantineKeyFor(KEY)))
                        .toBe(text);
                    const now = loadHistory(KEY, store)!;
                    expect(new Set(now.checkpoints.map(c => c.id)).size)
                        .toBe(5);
                    expect(latestState(now) as object)
                        .toEqual(envelopeWithCredits(9) as object);
                    // The older Load Anyway can be rewound to.
                    expect(await rewindPilotSave(KEY, 0, store)).toBeTrue();
                    expect(JSON.parse(store.getItem(KEY)!))
                        .toEqual(envelopeWithCredits(0));
                });
        }

        it('is not opened at a departure from before the damage', async () => {
            const { store, history } = stored();
            store.setItem(historyKeyFor(KEY), damages[0][1](history));
            const before = store.getItem(KEY);
            expect((await rewindToLastDeparture(KEY, store)).rewind)
                .toBeFalse();
            recordCheckpoint(KEY, envelopeWithCredits(9),
                { label: 'Bought', kind: 'purchase' }, store);
            expect(await rewindToLastDeparture(KEY, store)).toEqual(
                { rewind: false, reason: 'noDeparture', rewound: false });
            expect(store.getItem(KEY)).toBe(before);
        });

        it('is kept as it was when a rewind drops what does not apply',
            async () => {
                const { store, history } = stored();
                const text = damages[3][1](history);
                store.setItem(historyKeyFor(KEY), text);
                expect(await rewindPilotSave(KEY, 1, store)).toBeTrue();
                expect(labels(store)).toEqual([LOADED, 'Departed Earth',
                    'Before rewind', 'Rewound to: Departed Earth']);
                expect(store.getItem(historyQuarantineKeyFor(KEY))).toBe(text);
            });

        it('gives nothing when it is from a newer build', () => {
            const { store, history } = stored();
            const text = JSON.stringify({ ...history, version: 99 });
            store.setItem(historyKeyFor(KEY), text);
            expect(loadHistory(KEY, store)).toBeUndefined();
        });
    });

    describe('a rewind that cannot be stored (issue #515)', () => {
        for (const refused of ['history', 'save'] as const) {
            it(`changes nothing when the ${refused} is refused`, async () => {
                const store = new MemoryStorage();
                const key = 'novajs:save:pilot-r';
                let history: PilotHistory | undefined;
                for (let i = 0; i < 3; i++) {
                    history = appendCheckpoint(history, envelopeWithCredits(i),
                        { label: `cp${i}`, kind: 'depart' });
                }
                saveHistory(key, history!, store);
                store.setItem(key, JSON.stringify(envelopeWithCredits(77)));
                const before = store.keys().map(k => [k, store.getItem(k)]);
                const set = store.setItem.bind(store);
                let refusing = true;
                store.setItem = (k, v) => {
                    if (refusing && v !== store.getItem(k) && k
                        === (refused === 'save' ? key : historyKeyFor(key))) {
                        refusing = false;
                        throw new Error('full');
                    }
                    set(k, v);
                };
                expect(await rewindPilotSave(key, 1, store)).toBeFalse();
                expect(refusing).toBeFalse();
                expect(store.keys().map(k => [k, store.getItem(k)]))
                    .toEqual(before);
            });
        }
    });

    describe('opening at the last departure', () => {
        /** depart(1), mission(2), depart(3), purchase(4): credits = n. */
        function flown(): PilotHistory {
            let history: PilotHistory | undefined;
            for (const [n, label, kind] of [
                [1, 'Departed Earth', 'depart'],
                [2, 'Accepted Cargo Run', 'mission'],
                [3, 'Departed Mars', 'depart'],
                [4, 'Captured Shuttle', 'capture'],
            ] as const) {
                history = appendCheckpoint(history, envelopeWithCredits(n),
                    { label, kind });
            }
            return history!;
        }

        it('rewinds a save that moved on to the LAST departure', () => {
            expect(openAtDepartureDecision(flown(), envelopeWithCredits(9)))
                .toEqual({ rewind: true, index: 2, label: 'Departed Mars' });
        });

        it('rewinds when the newest checkpoint is the departure but the save '
            + 'has moved on since (the in-flight 10 s saves)', () => {
                const history = truncateAfter(flown(), 2);
                expect(openAtDepartureDecision(history,
                    envelopeWithCredits(5)))
                    .toEqual({ rewind: true, index: 2, label: 'Departed Mars' });
            });

        it('opens as-is when the newest checkpoint is the departure and the '
            + 'save has not moved on', () => {
                const history = truncateAfter(flown(), 2);
                expect(openAtDepartureDecision(history,
                    envelopeWithCredits(3)))
                    .toEqual({ rewind: false, reason: 'atDeparture' });
            });

        it('opens as-is with no departure, no history, or no readable save',
            () => {
                let noDepart: PilotHistory | undefined;
                for (const kind of ['import', 'mission'] as const) {
                    noDepart = appendCheckpoint(noDepart,
                        envelopeWithCredits(1), { label: kind, kind });
                }
                expect(openAtDepartureDecision(noDepart,
                    envelopeWithCredits(7)))
                    .toEqual({ rewind: false, reason: 'noDeparture' });
                expect(openAtDepartureDecision(undefined,
                    envelopeWithCredits(7)))
                    .toEqual({ rewind: false, reason: 'noHistory' });
                expect(openAtDepartureDecision(flown(), undefined))
                    .toEqual({ rewind: false, reason: 'noSave' });
            });

        it('takes a checkpoint the player rewound to as the restore point, '
            + 'and never the "Before rewind" snapshot', () => {
                // Rewound in the history view to the mission (index 1).
                const { history } = rewindHistory(flown(), 1,
                    envelopeWithCredits(9));
                expect(history.checkpoints.map(c => c.label)).toEqual([
                    'Departed Earth', 'Accepted Cargo Run', 'Before rewind',
                    'Rewound to: Accepted Cargo Run']);
                expect(isDepartureAnchor(history.checkpoints[2])).toBeFalse();
                expect(isDepartureAnchor(history.checkpoints[3])).toBeTrue();
                // Opened straight after: as-is (the rewind stands).
                expect(openAtDepartureDecision(history, envelopeWithCredits(2)))
                    .toEqual({ rewind: false, reason: 'atDeparture' });
                // Flown on from there: back to it, not past it.
                expect(openAtDepartureDecision(history, envelopeWithCredits(8)))
                    .toEqual({
                        rewind: true, index: 3,
                        label: 'Rewound to: Accepted Cargo Run',
                    });
            });

        it('rewinds in storage the way the history view does, keeps the '
            + 'save it replaced, and a second open adds nothing', async () => {
                const store = new MemoryStorage();
                const key = 'novajs:save:pilot-open';
                saveHistory(key, flown(), store);
                store.setItem(key, JSON.stringify(envelopeWithCredits(9)));

                const first = await rewindToLastDeparture(key, store, 50);
                expect(first).toEqual({
                    rewind: true, index: 2, label: 'Departed Mars',
                    rewound: true,
                });
                expect(jsonEqual(JSON.parse(store.getItem(key)!),
                    envelopeWithCredits(3))).toBeTrue();
                const after = loadHistory(key, store)!;
                expect(after.checkpoints.map(c => c.label)).toEqual([
                    'Departed Earth', 'Accepted Cargo Run', 'Departed Mars',
                    'Before rewind', 'Rewound to: Departed Mars']);
                // The flown-on save is still reachable.
                expect((checkpointState(after, 3) as
                    { data: { credits: number } }).data.credits).toBe(9);

                const historyText = store.getItem(historyKeyFor(key));
                const saveText = store.getItem(key);
                expect(await rewindToLastDeparture(key, store, 60)).toEqual({
                    rewind: false, reason: 'atDeparture', rewound: false,
                });
                expect(store.getItem(historyKeyFor(key))).toBe(historyText);
                expect(store.getItem(key)).toBe(saveText);
            });

        it('leaves an unreadable save alone for the save layer to park', async () => {
            const store = new MemoryStorage();
            const key = 'novajs:save:pilot-broken';
            saveHistory(key, flown(), store);
            store.setItem(key, '{not json');
            expect((await rewindToLastDeparture(key, store)).rewound).toBeFalse();
            expect(store.getItem(key)).toBe('{not json');
        });
    });
});
