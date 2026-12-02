import 'jasmine';
import type { ResourceDigest } from 'novaparse/data_manifest';
import type { DataDeclaration } from '../communication/rollback_protocol.js';
import {
    describeRoomDataMismatch, partitionRoomName, RoomKeys,
} from './room_keys.js';

function plugin(prefix: string, digest: string, types: [string, string][]) {
    return {
        prefix, count: types.length, digest,
        types: types.map(([type, d]) => ({ type, count: 1, digest: d })),
    };
}

const mine: DataDeclaration = {
    fingerprint: '0123456789abcdef0123456789abcdef',
    plugins: [
        plugin('nova', 'n1', [['shïp', 'a']]),
        plugin('Nuke', 'k1', [['wëap', 'b'], ['oütf', 'c']]),
        plugin('Star Wars Mod', 's1', [['shïp', 'd']]),
    ],
};
const theirs: DataDeclaration = {
    fingerprint: 'fedcba9876543210fedcba9876543210',
    plugins: [
        plugin('nova', 'n1', [['shïp', 'a']]),
        plugin('Nuke', 'k2', [['wëap', 'B'], ['oütf', 'c']]),
        plugin('arpia', 'a1', [['shïp', 'e']]),
    ],
};

function fakeFetch(answers: { [url: string]: unknown }): typeof fetch {
    return (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!(url in answers)) {
            return new Response('null', { status: 200 });
        }
        return new Response(JSON.stringify(answers[url]), { status: 200 });
    }) as typeof fetch;
}

describe('RoomKeys (bring-your-own data room choice)', () => {
    it('joins the system room when it is not pinned', async () => {
        const told: string[][] = [];
        const keys = new RoomKeys(Promise.resolve(mine), l => told.push(l),
            fakeFetch({}));
        expect(await keys.resolve('nova:128')).toBe('nova:128');
        expect(keys.keyFor('nova:128')).toBe('nova:128');
        expect(told).toEqual([]);
    });

    it('joins the system room when it runs the same files', async () => {
        const keys = new RoomKeys(Promise.resolve(mine), () => { },
            fakeFetch({ '/roomData/nova%3A128.json': mine }));
        expect(await keys.resolve('nova:128')).toBe('nova:128');
    });

    it('flies in its own data\'s room, and says why, when the room runs '
        + 'other files', async () => {
            const told: string[][] = [];
            const keys = new RoomKeys(Promise.resolve(mine), l => told.push(l),
                fakeFetch({ '/roomData/nova%3A128.json': theirs }));
            expect(await keys.resolve('nova:128')).toBe('nova:128#0123456789ab');
            expect(keys.keyFor('nova:128')).toBe('nova:128#0123456789ab');
            expect(told).toEqual([[
                'Other players are in this system with different game files, '
                + 'so you are flying here without them.',
                'Nuke: its wëap resources differ',
                'Only you have: Star Wars Mod',
                'Only the room has: arpia',
            ]]);
        });

    it('keeps the system room when it cannot check', async () => {
        const failing = (async () => { throw new Error('offline'); }) as typeof fetch;
        const keys = new RoomKeys(Promise.resolve(mine), () => { }, failing);
        spyOn(console, 'warn');
        expect(await keys.resolve('nova:130')).toBe('nova:130');
        const noData = new RoomKeys(Promise.resolve(undefined), () => { },
            fakeFetch({ '/roomData/nova%3A130.json': theirs }));
        expect(await noData.resolve('nova:130')).toBe('nova:130');
    });

    it('says once that a server runs other files, and names the server', async () => {
        const told: string[][] = [];
        const keys = new RoomKeys(Promise.resolve(mine), l => told.push(l), fakeFetch({
            '/roomData/nova%3A128.json': { ...theirs, pinnedBy: 'server' },
            '/roomData/nova%3A129.json': { ...theirs, pinnedBy: 'server' },
        }));
        expect(await keys.resolve('nova:128')).toBe('nova:128#0123456789ab');
        expect(await keys.resolve('nova:129')).toBe('nova:129#0123456789ab');
        expect(told.length).toBe(1);
        expect(told[0][0]).toContain('This server plays with different game files');
    });

    it('names the resources that differ when the server has its lists', async () => {
        const told: string[][] = [];
        const local = new Map([['Nuke', [['wëap', 128, 'Nuke', 'aaaa'],
            ['oütf', 128, 'Nuke Launcher', 'cccc']] as ResourceDigest[]]]);
        const keys = new RoomKeys(Promise.resolve(mine), l => told.push(l), fakeFetch({
            '/roomData/nova%3A128.json': { ...theirs, pinnedBy: 'server' },
            '/serverDataContents/Nuke.json': [['wëap', 128, 'Nuke', 'bbbb'],
                ['oütf', 128, 'Nuke Launcher', 'cccc']],
        }), () => local);
        await keys.resolve('nova:128');
        expect(told[0][1]).toBe('Nuke: 1 resource differs (wëap 128)');
    });

    it('names partition rooms by the fingerprint prefix', () => {
        expect(partitionRoomName('Planet Rico:500', mine))
            .toBe('Planet Rico:500#0123456789ab');
        expect(describeRoomDataMismatch(mine, mine).length).toBe(1);
    });
});
