import 'jasmine';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { NovaParse } from 'novaparse';
import { computeDataFingerprint, DataFingerprint } from 'novaparse/data_fingerprint';
import { NodeDataSource, NovaDataSource } from 'novaparse/data_source';
import { parseResourceFork } from 'resource_fork/parse';
import { DataDeclaration, DesyncDump } from '../communication/rollback_protocol.js';
import { SYNTHETIC_DATA_ROOT } from '../communication/simulation_test_fixture.js';
import {
    compareIncidentGameData, DesyncRecorder, fingerprintGameData,
    GAME_DATA_FINGERPRINT_KIND, IncidentGameData,
} from './desync_recorder.js';

/** Every non-directory entry (file or symlink) under `dir`. */
async function entriesUnder(dir: string): Promise<string[]> {
    return (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
        .filter(entry => !entry.isDirectory())
        .map(entry => path.join(entry.parentPath, entry.name))
        .sort();
}

/** Whether nothing exists at `p`. A regular file standing where a
 * directory component should be gives ENOTDIR, not ENOENT; both mean
 * absent, and anything else is a real error. */
async function absent(p: string): Promise<boolean> {
    try {
        await fs.lstat(p);
        return false;
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return true;
        }
        throw e;
    }
}

describe('DesyncRecorder', () => {
    /**
     * This spec's private temp directory; everything it creates lives
     * here and goes with it. The recorder's root sits four levels down,
     * so a write that escapes the root by `..` lands in the sandbox,
     * where the specs see it, and not in the shared system temp dir.
     * (Escape specs once probed `<tmpdir>/escaped.json` directly: on
     * Linux that is `/tmp`, shared by every run on the machine, so one
     * file leaked there by a pre-fix run turned the spec red for every
     * later run on that machine; macOS's per-user temp dir hid this.)
     */
    let sandbox: string;
    let root: string;

    beforeEach(async () => {
        sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'desync-recorder-'));
        root = path.join(sandbox, 'a', 'b', 'c', 'desyncs');
        await fs.mkdir(root, { recursive: true });
    });

    afterEach(async () => {
        await fs.rm(sandbox, { recursive: true, force: true });
    });

    const info = {
        tick: 180,
        hashes: [['a', 'h1'], ['b', 'h2']] as [string, string][],
        canonical: 'h1',
        convicted: ['b'],
        archiveOutvoted: false,
        settledTick: 240,
        peerProtocols: { a: 1, b: 0 },
        roomSystemOrder: '00000000000000aa',
        peerSystemOrders: { a: '00000000000000aa', b: '00000000000000bb' },
    };
    const dump: DesyncDump = {
        tick: 210,
        desyncTick: 180,
        engine: 'test',
        checkpoints: [],
        rollbackLog: [],
    };

    it('writes an incident directory and files the client dump into it',
        async () => {
            const recorder = new DesyncRecorder(root);
            recorder.recordDesync('nova:130', info, {
                baselines: [{
                    tick: 60,
                    snapshot: { entities: [], singleton: [], resources: [] },
                }],
                log: [{ tick: 5, inputs: [] }],
            });
            recorder.recordClientDump('nova:130', 'peer-b', dump);
            await recorder.flush();

            const [incident] = await fs.readdir(root);
            expect(incident).toContain('nova_130_tick180');
            const files = (await fs.readdir(path.join(root, incident!))).sort();
            expect(files).toEqual(['baselines.json',
                'client_peer-b_tick180.json', 'desync.json', 'log.json']);

            const desync = JSON.parse(await fs.readFile(
                path.join(root, incident!, 'desync.json'), 'utf8'));
            expect(desync.roomId).toBe('nova:130');
            expect(desync.tick).toBe(180);
            expect(desync.convicted).toEqual(['b']);
            const written = JSON.parse(await fs.readFile(
                path.join(root, incident!, 'client_peer-b_tick180.json'),
                'utf8'));
            expect(written).toEqual(dump);
        });

    it('records an unsolicited dump in its own directory', async () => {
        const recorder = new DesyncRecorder(root);
        recorder.recordClientDump('nova:130', 'peer-a', dump);
        await recorder.flush();
        const [dir] = await fs.readdir(root);
        expect(dir).toContain('nova_130_dump');
        expect(await fs.readdir(path.join(root, dir!)))
            .toEqual(['client_peer-a_tick180.json']);
    });

    describe('peer-supplied dumps', () => {
        it('never writes outside the incident directory: a path-traversal '
            + 'desyncTick names an "invalid" tick file inside it', async () => {
                const recorder = new DesyncRecorder(root);
                recorder.recordClientDump('nova:130', 'peer-a', {
                    ...dump,
                    desyncTick: '/../../../../escaped' as unknown as number,
                });
                recorder.recordClientDump('nova:130', '../peer', {
                    ...dump,
                    desyncTick: 1.5,
                    tick: '../../x' as unknown as number,
                });
                // Absolute paths, in the peer id and both ticks.
                recorder.recordClientDump('nova:130', '/abs', {
                    ...dump,
                    desyncTick: path.join(sandbox, 'abs_escaped') as unknown as number,
                    tick: '/abs_escaped' as unknown as number,
                });
                // NUL bytes, which fs calls reject outright.
                recorder.recordClientDump('nova:130', 'nul\0peer', {
                    ...dump,
                    desyncTick: 'x\0/../../../nul' as unknown as number,
                });
                // A crafted room id names a directory of its own.
                recorder.recordClientDump('../../../room', 'peer-c', dump);
                await recorder.flush();

                // Nothing anywhere in the sandbox outside the root: an
                // escape of up to four levels would land in here.
                const inside = root + path.sep;
                expect((await entriesUnder(sandbox))
                    .filter(entry => !entry.startsWith(inside)))
                    .toEqual([]);
                const dirs = (await fs.readdir(root)).sort();
                expect(dirs.length).toBe(2);
                const roomDir = dirs.find(dir => dir.endsWith('nova_130_dump'));
                expect(dirs.find(dir => dir !== roomDir))
                    .toMatch(/_{9}room_dump$/);
                // The first falls back to its (valid) capture tick; the
                // second and third have no valid tick at all.
                expect((await fs.readdir(path.join(root, roomDir!))).sort())
                    .toEqual([
                        'client____peer_tickinvalid.json',
                        'client__abs_tickinvalid.json',
                        'client_nul_peer_tick210.json',
                        'client_peer-a_tick210.json',
                    ]);
            });

        it('never writes through a symlinked incident directory', async () => {
            const error = spyOn(console, 'error');
            const outside = path.join(sandbox, 'outside');
            await fs.mkdir(outside);
            const recorder = new DesyncRecorder(root);
            recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
            await recorder.flush();
            // The incident directory is swapped for a link out of the
            // root: the recorder's own name for it still passes a
            // lexical check.
            const [incident] = await fs.readdir(root);
            await fs.rm(path.join(root, incident!), { recursive: true });
            await fs.symlink(outside, path.join(root, incident!));
            recorder.recordClientDump('nova:130', 'peer-b', dump);
            await recorder.flush();
            expect(await fs.readdir(outside)).toEqual([]);
            expect(error).toHaveBeenCalled();
        });

        it('never writes through a symlinked dump file', async () => {
            const error = spyOn(console, 'error');
            const target = path.join(sandbox, 'outside.json');
            const recorder = new DesyncRecorder(root);
            recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
            await recorder.flush();
            const [incident] = await fs.readdir(root);
            await fs.symlink(target, path.join(root, incident!,
                'client_peer-b_tick180.json'));
            recorder.recordClientDump('nova:130', 'peer-b', dump);
            await recorder.flush();
            expect(await absent(target)).toBeTrue();
            expect(error).toHaveBeenCalled();
        });

        it('caps dumps per incident, bytes per dump, and bytes overall',
            async () => {
                const recorder = new DesyncRecorder(root, 50, 30_000,
                    /* maxDumpsPerIncident */ 2,
                    /* maxDumpBytes */ 200,
                    /* maxTotalDumpBytes */ 300);
                const warn = spyOn(console, 'warn');
                // Over the per-dump cap: dropped.
                recorder.recordClientDump('nova:130', 'peer-a', {
                    ...dump, desyncTick: 1, engine: 'x'.repeat(300),
                });
                // Two fit; the third is over the per-incident cap.
                for (const tick of [2, 3, 4]) {
                    recorder.recordClientDump('nova:130', 'peer-a',
                        { ...dump, desyncTick: tick });
                }
                // Another room: its own directory, but the two above
                // (77 bytes each) plus this one's 173 exceed the
                // 300-byte lifetime budget.
                recorder.recordClientDump('nova:131', 'peer-b',
                    { ...dump, desyncTick: 5, engine: 'y'.repeat(100) });
                await recorder.flush();
                const dirs = (await fs.readdir(root)).sort();
                expect(dirs.length).toBe(1);
                expect((await fs.readdir(path.join(root, dirs[0]!))).sort())
                    .toEqual([
                        'client_peer-a_tick2.json',
                        'client_peer-a_tick3.json',
                    ]);
                expect(warn).toHaveBeenCalledTimes(3);
            });
    });

    describe('root layouts', () => {
        it('records under a root whose parent is a symlink', async () => {
            // macOS's /tmp -> /private/tmp, or any symlinked data dir:
            // the containment check must compare resolved paths on
            // both sides, or every legitimate write is refused.
            const real = path.join(sandbox, 'real');
            await fs.mkdir(real);
            await fs.symlink(real, path.join(sandbox, 'link'));
            const recorder = new DesyncRecorder(
                path.join(sandbox, 'link', 'desyncs'));
            recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
            recorder.recordClientDump('nova:130', 'peer-b', dump);
            await recorder.flush();
            const [incident] = await fs.readdir(path.join(real, 'desyncs'));
            expect((await fs.readdir(path.join(real, 'desyncs', incident!)))
                .sort()).toEqual(['baselines.json',
                    'client_peer-b_tick180.json', 'desync.json', 'log.json']);
        });

        it('reports, and writes nothing, when a root component is a file',
            async () => {
                const error = spyOn(console, 'error');
                const file = path.join(sandbox, 'file');
                await fs.writeFile(file, '');
                const recorder = new DesyncRecorder(path.join(file, 'desyncs'));
                recorder.recordDesync('nova:130', info,
                    { baselines: [], log: [] });
                recorder.recordClientDump('nova:131', 'peer-b', dump);
                await recorder.flush();
                expect(error).toHaveBeenCalledTimes(2);
                expect(await absent(path.join(file, 'desyncs'))).toBeTrue();
                expect(await entriesUnder(sandbox)).toEqual([file]);
            });
    });

    describe('game data (#407)', () => {
        const serverData: DataDeclaration = {
            fingerprint: 'server-content-fingerprint',
            plugins: [{ prefix: 'nova', count: 1, digest: 'd1', types: [] }],
        };
        const roomData: DataDeclaration = {
            fingerprint: 'room-content-fingerprint',
            plugins: [{ prefix: 'nova', count: 1, digest: 'd2', types: [] }],
        };
        async function recorded(recorder: DesyncRecorder) {
            await recorder.flush();
            const [incident] = await fs.readdir(root);
            return JSON.parse(await fs.readFile(
                path.join(root, incident!, 'desync.json'), 'utf8'));
        }

        it('records the server\'s content fingerprint, versioned, with the verdict',
            async () => {
                const recorder = new DesyncRecorder(root);
                recorder.gameData = serverData;
                recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
                const desync = await recorded(recorder);
                expect(desync.gameDataFingerprint).toBe('server-content-fingerprint');
                expect(desync.gameDataFingerprintKind).toBe(GAME_DATA_FINGERPRINT_KIND);
                expect(GAME_DATA_FINGERPRINT_KIND).toBe('content-v2');
                expect(desync.gameDataPlugins).toEqual(serverData.plugins);
            });

        it('records the data the room is pinned to over the server\'s', async () => {
            const recorder = new DesyncRecorder(root);
            recorder.gameData = serverData;
            recorder.recordDesync('nova:130', info,
                { baselines: [], log: [], data: roomData });
            expect((await recorded(recorder)).gameDataFingerprint)
                .toBe('room-content-fingerprint');
        });

        it('records no fingerprint when neither is known (a relay-only server)',
            async () => {
                const recorder = new DesyncRecorder(root);
                recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
                const desync = await recorded(recorder);
                expect(desync.gameDataFingerprint).toBeUndefined();
                expect(desync.gameDataFingerprintKind).toBeUndefined();
                expect(compareIncidentGameData(desync, { declaration: serverData }).status)
                    .toBe('unrecorded');
            });
    });

    it('stamps the room\'s and each reporter\'s system-order hash (#155)', async () => {
        const recorder = new DesyncRecorder(root);
        recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
        await recorder.flush();
        const [incident] = await fs.readdir(root);
        const desync = JSON.parse(await fs.readFile(
            path.join(root, incident!, 'desync.json'), 'utf8'));
        // The incident shows the peers did not run the same order.
        expect(desync.roomSystemOrder).toBe('00000000000000aa');
        expect(desync.peerSystemOrders)
            .toEqual({ a: '00000000000000aa', b: '00000000000000bb' });
    });

    it('suppresses repeat incidents for a room within the cooldown', async () => {
        const recorder = new DesyncRecorder(root, 50, 60_000);
        recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
        recorder.recordDesync('nova:130', { ...info, tick: 360 },
            { baselines: [], log: [] });
        await recorder.flush();
        expect((await fs.readdir(root)).length).toBe(1);
    });

    it('prunes the oldest incidents beyond the cap', async () => {
        const recorder = new DesyncRecorder(root, 2);
        for (let i = 0; i < 4; i++) {
            recorder.recordDesync(`room${i}`, { ...info, tick: i },
                { baselines: [], log: [] });
            // Distinct timestamps keep directory names unique and
            // lexicographic order meaningful.
            await recorder.flush();
            await new Promise(resolve => setTimeout(resolve, 2));
        }
        const dirs = (await fs.readdir(root)).sort();
        expect(dirs.length).toBe(2);
        expect(dirs[0]).toContain('room2');
        expect(dirs[1]).toContain('room3');
    });

    it('drops excess dumps without stringifying and survives unserializable payloads', async () => {
        const error = spyOn(console, 'error');
        const warn = spyOn(console, 'warn');
        const recorder = new DesyncRecorder(root, 50, 30_000,
            /* maxDumpsPerIncident */ 1);
        recorder.recordDesync('nova:130', info, { baselines: [], log: [] });
        recorder.recordClientDump('nova:130', 'peer-1', dump);

        // Second dump exceeds maxDumpsPerIncident: its toJSON getter must not
        // even run because the cap is enforced before JSON.stringify.
        let stringified = false;
        const secondDump = {
            ...dump,
            desyncTick: 181,
            toJSON() {
                stringified = true;
                return dump;
            },
        };
        recorder.recordClientDump('nova:130', 'peer-2', secondDump);
        expect(stringified).toBeFalse();
        expect(warn).toHaveBeenCalled();

        // A circular payload in a fresh room never throws synchronously.
        const circular: Record<string, unknown> = { tick: 1, desyncTick: 1 };
        circular.self = circular;
        expect(() => recorder.recordClientDump(
            'nova:131', 'peer-3', circular as unknown as DesyncDump)).not.toThrow();
        await recorder.flush();
        expect(error).toHaveBeenCalled();
    });
});

/**
 * The analyzer's game-data check (analyze_desync.mjs runs
 * compareIncidentGameData) on real content fingerprints of the synthetic
 * set (#407). The fingerprint's own handling of competing override order
 * (a plug-in order change moves it and the diff says "loaded in a
 * different order"; a folder's files merge in load order, the later copy
 * of an id winning) is covered in novaparse's data_fingerprint_test.ts:
 * "tells a folder from a top-level file only when the load order
 * changes" and "merges a plug-in folder's files in load order".
 */
describe('compareIncidentGameData', () => {
    const SYNTHETIC_NDAT = path.join(SYNTHETIC_DATA_ROOT, 'Nova Files', 'Synthetic Data.ndat');
    // A small plug-in (one wëap) from resource_fork's own fixtures.
    const PLUGIN_NDAT = path.join(SYNTHETIC_DATA_ROOT,
        '../../../resource_fork/testdata/test.ndat');
    const subPaths = { novaFiles: 'Nova Files', novaPlugins: 'Plug-ins' };

    let sandbox: string;
    beforeEach(async () => {
        sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'desync-game-data-'));
    });
    afterEach(async () => {
        await fs.rm(sandbox, { recursive: true, force: true });
    });

    /** A Nova_Data-shaped root under the sandbox holding these files. */
    async function makeRoot(name: string, files: Record<string, Uint8Array>) {
        const root = path.join(sandbox, name);
        await fs.mkdir(path.join(root, 'Nova Files'), { recursive: true });
        await fs.mkdir(path.join(root, 'Plug-ins'), { recursive: true });
        for (const [relative, data] of Object.entries(files)) {
            await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
            await fs.writeFile(path.join(root, relative), data);
        }
        return root;
    }

    /** The synthetic set with wëap 128's reload (its first field, an
     * int16) changed by one: the same ids, different simulation data. */
    async function changedReload(): Promise<Uint8Array> {
        const bytes = new Uint8Array(await fs.readFile(SYNTHETIC_NDAT));
        const weap = parseResourceFork(bytes.slice().buffer)['wëap']![128]!;
        bytes[weap.data.byteOffset + 1]! ^= 1;
        return bytes;
    }

    const declarationOf = (fp: DataFingerprint): DataDeclaration => ({
        fingerprint: fp.fingerprint,
        plugins: fp.manifest.plugins.map(p => ({
            prefix: p.prefix, count: p.count, digest: p.digest,
            types: p.types.map(t => ({ ...t })),
        })),
    });
    /** What the recorder writes for a room on this data. */
    const recordOf = (declaration: DataDeclaration): IncidentGameData => ({
        gameDataFingerprint: declaration.fingerprint,
        gameDataFingerprintKind: GAME_DATA_FINGERPRINT_KIND,
        gameDataPlugins: declaration.plugins,
    });
    const parse = (root: string) => new NovaParse(root, false, subPaths);

    it('flags a changed field value under identical ids, which an id-only '
        + 'record would miss', async () => {
        const before = await makeRoot('before',
            { 'Nova Files/Synthetic Data.ndat': await fs.readFile(SYNTHETIC_NDAT) });
        const after = await makeRoot('after',
            { 'Nova Files/Synthetic Data.ndat': await changedReload() });

        // The variant really is the same ids with a changed field.
        const parsedBefore = parse(before);
        const parsedAfter = parse(after);
        const idsBefore = await parsedBefore.ids;
        const idsAfter = await parsedAfter.ids;
        expect(idsAfter).toEqual(idsBefore);
        expect((await parsedAfter.data.Weapon.get('nova:128')).reload)
            .not.toBe((await parsedBefore.data.Weapon.get('nova:128')).reload);

        const recordedUnder = declarationOf(
            await computeDataFingerprint(new NodeDataSource(), before, subPaths));
        const servedNow = declarationOf(
            await computeDataFingerprint(new NodeDataSource(), after, subPaths));
        expect(servedNow.fingerprint).not.toBe(recordedUnder.fingerprint);

        const result = compareIncidentGameData(recordOf(recordedUnder),
            { declaration: servedNow, ids: idsAfter });
        expect(result.status).toBe('mismatch');
        expect(result.lines).toEqual([
            `The incident was recorded under game data ${recordedUnder.fingerprint}, `
            + `but the server now serves ${servedNow.fingerprint}.`,
            'Nova Files: its wëap resources differ',
        ]);

        // An older, id-only record of the same session cannot see it: it
        // is reported as WEAKER, never as a match.
        const legacy = compareIncidentGameData(
            { gameDataFingerprint: fingerprintGameData(idsBefore) },
            { declaration: servedNow, ids: idsAfter });
        expect(legacy.status).toBe('weaker');
        expect(legacy.lines[0]).toContain('id-only, content not compared');
    });

    it('matches the same data under another root and readdir order', async () => {
        const files = {
            'Nova Files/Synthetic Data.ndat': await fs.readFile(SYNTHETIC_NDAT),
            'Plug-ins/Alpha.ndat': await fs.readFile(PLUGIN_NDAT),
            'Plug-ins/Beta/Beta.ndat': await fs.readFile(PLUGIN_NDAT),
        };
        const first = await makeRoot('first install', files);
        const second = await makeRoot(path.join('elsewhere', 'Nova_Data'), files);
        /** The filesystem, listing every directory in reverse. */
        class ReversedSource extends NodeDataSource implements NovaDataSource {
            override async readdir(p: string) {
                return (await super.readdir(p)).reverse();
            }
        }
        const recordedUnder = declarationOf(
            await computeDataFingerprint(new NodeDataSource(), first, subPaths));
        const servedNow = declarationOf(
            await computeDataFingerprint(new ReversedSource(), second, subPaths));
        expect(recordedUnder.plugins.map(p => p.prefix)).toEqual(['nova', 'Alpha', 'Beta']);
        expect(servedNow).toEqual(recordedUnder);

        const result = compareIncidentGameData(recordOf(recordedUnder),
            { declaration: servedNow });
        expect(result.status).toBe('match');
        expect(result.lines).toEqual([`Game data content fingerprint matches the `
            + `incident's (${recordedUnder.fingerprint}).`]);
    });

    it('reads older records: an id-only mismatch is still a mismatch', () => {
        const result = compareIncidentGameData(
            { gameDataFingerprint: fingerprintGameData({ Ship: ['nova:128'] }) },
            { ids: { Ship: ['nova:128', 'nova:129'] } });
        expect(result.status).toBe('mismatch');
        expect(result.lines[0]).toContain('id-only record');
        // The relay-only placeholder an older server wrote names no data.
        expect(compareIncidentGameData(
            { gameDataFingerprint: 'none (relay-only server)' }, { ids: {} }).status)
            .toBe('unrecorded');
    });

    it('does not compare across fingerprint schemes, or without a server '
        + 'fingerprint', () => {
        const declaration: DataDeclaration = { fingerprint: 'f', plugins: [] };
        expect(compareIncidentGameData(
            { gameDataFingerprint: 'f', gameDataFingerprintKind: 'content-v1' },
            { declaration }).status).toBe('weaker');
        expect(compareIncidentGameData(
            { gameDataFingerprint: 'f', gameDataFingerprintKind: GAME_DATA_FINGERPRINT_KIND },
            {}).status).toBe('weaker');
    });
});
