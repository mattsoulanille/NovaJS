import 'jasmine';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { resetWarnThrottle } from '../common/log_throttle.js';
import { RollbackRelay } from './rollback_relay.js';
import {
    DataDeclaration, RollbackProtocolMessage, unwrapRollbackMessage,
    wrapRollbackMessage,
} from './rollback_protocol.js';
import { liveWireFingerprint } from './wire_schemas.js';

// The relay's data gate (bring-your-own data, docs/byo_data.md): a room
// runs ONE game-data set, so a joiner with different files is refused with
// a reason that names them, and kept out of the room's votes and inputs.

const NOVA = { prefix: 'nova', count: 1, digest: '01', types: [{ type: 'shïp', count: 1, digest: '01' }] };
const STOCK: DataDeclaration = {
    fingerprint: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    plugins: [NOVA],
};
const WITH_PLUGIN: DataDeclaration = {
    fingerprint: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    plugins: [NOVA, { prefix: 'Nuke', count: 3, digest: '02', types: [{ type: 'wëap', count: 3, digest: '02' }] }],
};

describe('RollbackRelay data gate', () => {
    let server: MockCommunicator;
    let peers: Map<string, MockCommunicator>;
    let relay: RollbackRelay | undefined;

    function received(peer: MockCommunicator): RollbackProtocolMessage[] {
        return peer.allMessages
            .map(m => unwrapRollbackMessage((m as { message: unknown }).message))
            .filter((m): m is RollbackProtocolMessage => m !== undefined);
    }

    function join(peer: string, data?: DataDeclaration) {
        peers.get(peer)!.sendMessage(wrapRollbackMessage({
            kind: 'joinRequest', schema: liveWireFingerprint(),
            ...(data ? { data } : {}),
        }) as never, 'server');
    }

    function replyTo(peer: string) {
        const messages = received(peers.get(peer)!);
        return {
            catchUp: messages.some(m => m.kind === 'catchUp'),
            refusal: messages.find(m => m.kind === 'joinRefused'),
        };
    }

    beforeEach(() => {
        resetWarnThrottle();
        server = new MockCommunicator('server');
        peers = new Map(['a', 'b', 'c'].map(id => [id, new MockCommunicator(id)]));
        const all = new Map<string, MockCommunicator>([['server', server], ...peers]);
        for (const peer of all.values()) {
            peer.mockPeers = all;
            peer.peers.current.next(new Set(all.keys()));
        }
    });

    afterEach(() => relay?.close());

    it('pins an unpinned room to its first declaring joiner and refuses '
        + 'different files with the list', () => {
            const warn = spyOn(console, 'warn');
            relay = new RollbackRelay(server, { autoClock: false });
            expect(relay.roomDataDeclaration).toBeUndefined();
            join('a', STOCK);
            expect(replyTo('a').catchUp).toBeTrue();
            expect(relay.roomDataDeclaration).toEqual(STOCK);

            join('b', STOCK);
            expect(replyTo('b').catchUp).toBeTrue();

            join('c', WITH_PLUGIN);
            const c = replyTo('c');
            expect(c.catchUp).toBeFalse();
            expect(c.refusal?.kind === 'joinRefused' && c.refusal.reason).toBe(
                `game data differs from this room's (yours ${WITH_PLUGIN.fingerprint}, `
                + `the room's ${STOCK.fingerprint}): Only you have: Nuke`);
            expect(warn).toHaveBeenCalledWith(jasmine.stringMatching(/Refusing join of c: game data differs/));
        });

    it('keeps a refused peer out of the room: its inputs are not relayed', () => {
        spyOn(console, 'warn');
        relay = new RollbackRelay(server, { autoClock: false });
        join('a', STOCK);
        join('c', WITH_PLUGIN);
        peers.get('a')!.allMessages.length = 0;
        peers.get('c')!.sendMessage(wrapRollbackMessage({
            kind: 'inputs',
            record: { peerId: 'c', tick: 5, inputs: [] },
        }) as never, 'server');
        expect(received(peers.get('a')!).some(m => m.kind === 'inputs')).toBeFalse();
        expect(relay.inputLog.some(r => r.peerId === 'c')).toBeFalse();
    });

    it('holds a room the server archives to the server\'s own files', () => {
        spyOn(console, 'warn');
        relay = new RollbackRelay(server, { autoClock: false, data: WITH_PLUGIN });
        expect(relay.roomDataDeclaration).toEqual(WITH_PLUGIN);
        join('a', STOCK);
        const a = replyTo('a');
        expect(a.catchUp).toBeFalse();
        expect(a.refusal?.kind === 'joinRefused' && a.refusal.reason)
            .toContain('Only the room has: Nuke');
        join('b', WITH_PLUGIN);
        expect(replyTo('b').catchUp).toBeTrue();
        // Declaring nothing means "the server's files" (older clients, the
        // node tools): admitted.
        join('c');
        expect(replyTo('c').catchUp).toBeTrue();
    });

    it('forgets a joiner-pinned room\'s data when it empties', () => {
        relay = new RollbackRelay(server, { autoClock: false });
        join('a', STOCK);
        expect(relay.roomDataDeclaration).toEqual(STOCK);
        for (const id of ['a', 'b', 'c']) {
            const remaining = new Set([...server.peers.current.value].filter(p => p !== id));
            server.peers.current.next(remaining);
            server.peers.leave.next(id);
        }
        expect(relay.roomDataDeclaration).toBeUndefined();
    });
});
