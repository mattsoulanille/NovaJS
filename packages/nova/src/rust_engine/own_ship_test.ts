import 'jasmine';
import type { EntityDelta, EntityFrame } from '../communication/simulation_frame.js';
import { OwnShip } from './own_ship.js';

const MARK: [string, unknown] = ['ShipControl', null];
const steered = (peerId: string): [string, unknown] => ['ControlledBy', { peerId }];
const frame = (added: EntityFrame['added'] = [], changed: EntityFrame['changed'] = [],
    removed: string[] = []): EntityFrame => ({ added, changed, removed });
const ship = (uuid: string, ...components: [string, unknown][]): EntityFrame['added'][number] =>
    [uuid, { components }];

describe('the mark of the player\'s own ship', () => {
    let own: OwnShip;
    beforeEach(() => { own = new OwnShip(); });

    it('is on the ship that this peer steers, once', () => {
        own.stepped('me');
        expect(own.frame(frame([ship('a', steered('me')), ship('b', steered('you')), ship('c')])))
            .toEqual(frame([ship('a', steered('me'), MARK), ship('b', steered('you')), ship('c')]));
        expect(own.frame(frame())).toEqual(frame());
    });

    it('comes with the first step in a room, and goes with another id', () => {
        // (A frame of a room that nobody has stepped: nobody is marked yet.)
        expect(own.frame(frame([ship('a', steered('me'))]))).toEqual(frame([ship('a', steered('me'))]));
        own.stepped('me');
        expect(own.frame(frame())).toEqual(frame([], [['a', { changed: [MARK], removed: [] }]]));
        own.stepped('other');
        expect(own.frame(frame())).toEqual(frame([], [['a', { changed: [], removed: ['ShipControl'] }]]));
        // While the connection is lost the peer has no id, and the ship stays its own.
        const back: EntityDelta = { changed: [steered('other')], removed: [] };
        own.stepped(undefined);
        expect(own.frame(frame([], [['a', back]])))
            .toEqual(frame([], [['a', { changed: [steered('other'), MARK], removed: [] }]]));
    });

    it('says whose escort a ship is, as it changes hands or goes', () => {
        const of = (player: string): [string, unknown] => ['PlayerEscort', { player }];
        own.stepped('me');
        own.frame(frame([ship('a', steered('me')), ship('b', steered('you')), ship('x', of('a')), ship('y', of('b')), ship('z')]));
        const mine = () => ['a', 'b', 'x', 'y', 'z'].filter(uuid => own.isEscort(uuid));
        expect(mine()).toEqual(['x']);
        own.frame(frame([], [['y', { changed: [of('a')], removed: [] }], ['x', { changed: [], removed: ['PlayerEscort'] }]]));
        expect(mine()).toEqual(['y']);
        own.frame(frame([], [], ['y']));
        expect(mine()).toEqual([]);
        own.frame(frame([ship('y', of('a'))]));
        expect(mine()).toEqual(['y']);
        own.clear();
        expect(mine()).toEqual([]);
    });

    it('moves with the pilot from one ship to another', () => {
        own.stepped('me');
        own.frame(frame([ship('a', steered('me')), ship('prize')]));
        expect(own.frame(frame([], [
            ['a', { changed: [], removed: ['ControlledBy'] }],
            ['prize', { changed: [steered('me')], removed: [] }]])))
            .toEqual(frame([], [
                ['a', { changed: [], removed: ['ControlledBy', 'ShipControl'] }],
                ['prize', { changed: [steered('me'), MARK], removed: [] }]]));
    });

    it('is there again on a ship that comes back, and for a display that starts over', () => {
        own.stepped('me');
        own.frame(frame([ship('a', steered('me'))]));
        own.frame(frame([], [], ['a']));
        const again = () => frame([ship('a', steered('me'))]), marked = frame([ship('a', steered('me'), MARK)]);
        expect(own.frame(again())).toEqual(marked);
        own.clear();
        expect(own.frame(again())).toEqual(marked);
        own.clear();
        own.newRoom();
        expect(own.frame(again())).toEqual(again());
    });

    it('is on the ship that an event takes along', () => {
        own.stepped('me');
        const jump = (peerId: string) => ({ name: 'FinishJump', entityUuids: ['a'],
            data: { entity: { components: [steered(peerId)] }, to: 'nova:129' } });
        expect(own.event(jump('me')).data).toEqual({ entity: { components: [steered('me'), MARK] }, to: 'nova:129' });
        expect(own.event(jump('you'))).toEqual(jump('you'));
        expect(own.event({ name: 'Death', entityUuids: ['a'], data: null }))
            .toEqual({ name: 'Death', entityUuids: ['a'], data: null });
    });
});
