import 'jasmine';
import { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import { IdFactory } from '../nova_plugin/core/index.js';
import { EscortIdentityComponent } from '../nova_plugin/player/index.js';
import { TargetComponent } from '../nova_plugin/ship/index.js';
import { roomCouldMint, withFreshIds } from './reentry_ids.js';

const PEER = '0b44538f-95f3-4b28-a229-596b354cc182';

describe('the ids of a fleet that re-enters a room that started over (#499)', () => {
    it('knows what the simulation of a system names', () => {
        const ids = new IdFactory('nova:128');
        for (const kind of ['npc', 'projectile', 'asteroid', 'bay:sim']) {
            expect(roomCouldMint('nova:128', ids.next(kind)))
                .withContext(kind).toBeTrue();
        }
        // A connection's fighters: no other room makes these.
        expect(roomCouldMint('nova:128', ids.next(`bay:${PEER}`))).toBeFalse();
        for (const uuid of [PEER, 'planet nova:128', 'nova:128', 'nova:128:7',
            'nova:1281:npc:7', new IdFactory('nova:129').next('npc')]) {
            expect(roomCouldMint('nova:128', uuid)).withContext(uuid).toBeFalse();
        }
    });

    it('replaces an id wherever it is held, and touches nothing else', () => {
        const entity: EncodedEntity = {
            name: 'ship', components: [
                [EscortIdentityComponent.name, { id: 'old' }],
                [TargetComponent.name, { target: 'gone' }],
                ['Bare', 'old'],
                ['Map', [['old', { at: 1, list: ['old', 'other', null] }]]],
                ['Marker', null],
                ['Nothing', undefined],
            ],
        };
        const before = structuredClone(entity);
        const fresh = new Map([['old', 'new'], ['gone', 'nobody']]);
        const inFleet = (uuid: string) => uuid === 'old';
        expect(withFreshIds(entity, id => fresh.get(id), inFleet)).toEqual({
            name: 'ship', components: [
                [EscortIdentityComponent.name, { id: 'old' }],
                [TargetComponent.name, { target: undefined }],
                ['Bare', 'new'],
                ['Map', [['new', { at: 1, list: ['new', 'other', null] }]]],
                ['Marker', null],
                ['Nothing', undefined],
            ],
        });
        expect(entity).toEqual(before);
    });
});
