import 'jasmine';
import type { DataDeclaration } from '../communication/rollback_protocol.js';
import {
    describeRoomDataMismatch, partitionRoomName, RoomKeys,
} from './room_keys.js';

const mine: DataDeclaration = {
    fingerprint: '0123456789abcdef0123456789abcdef',
    files: [
        { path: 'Nova Files/Nova Data 1.ndat', size: 10, sha256: 'aa' },
        { path: 'Plug-ins/Nuke.rez', size: 3, sha256: 'bb' },
    ],
};
const theirs: DataDeclaration = {
    fingerprint: 'fedcba9876543210fedcba9876543210',
    files: [
        { path: 'Nova Files/Nova Data 1.ndat', size: 10, sha256: 'aa' },
        { path: 'Plug-ins/arpia/ARPIA2 - Data 1.rez', size: 3, sha256: 'cc' },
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
                'Only you have: Plug-ins/Nuke.rez',
                'Only the room has: Plug-ins/arpia/ARPIA2 - Data 1.rez',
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

    it('names partition rooms by the fingerprint prefix', () => {
        expect(partitionRoomName('Planet Rico:500', mine))
            .toBe('Planet Rico:500#0123456789ab');
        expect(describeRoomDataMismatch(mine, mine).length).toBe(1);
    });
});
