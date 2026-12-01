import 'jasmine';
import { EscortVoice, getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import {
    EscortCommandComponent, EscortCommandState, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { OwnerComponent, ShipDataComponent } from '../nova_plugin/ship/index.js';
import {
    EscortVoiceCandidate, escortOrderVoice, escortVoiceCandidates, orderChanges,
} from './escort_voice.js';

const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `nova:${from + i}`);
// The stock sets: voice type 0 has 7 acknowledgements (1000-1006), the
// Auroran type 4 has 8 (1400-1407), so each Auroran ship speaks only one half.
const CIV: EscortVoice = { voiceType: 0, acknowledge: range(1000, 1006), target: range(1010, 1014), victory: [], parity: 'ship' };
const AURORAN: EscortVoice = { voiceType: 4, acknowledge: range(1400, 1407), target: [], victory: [], parity: 'ship' };

const escort = (id: string, command: EscortCommandState['command'] | undefined,
    voice: EscortVoice | null = CIV, category: EscortVoiceCandidate['category'] = 'medium'): EscortVoiceCandidate =>
    ({ id, category, state: command ? { command } : undefined, voice });

describe('escortOrderVoice (reference escortsounds)', () => {
    it('an order that changes an escort plays one of its acknowledgements', () => {
        const id = escortOrderVoice([escort('a', 'formation')], 'holdPosition', undefined, undefined, () => 0.5);
        expect(CIV.acknowledge).toContain(id!);
    });

    it('an order that changes nothing plays nothing (c in formation, v repeated)', () => {
        expect(escortOrderVoice([escort('a', 'formation'), escort('b', undefined)],
            'formation', undefined, undefined, () => 0.5)).toBeUndefined();
        expect(escortOrderVoice([escort('a', 'holdPosition')],
            'holdPosition', undefined, undefined, () => 0.5)).toBeUndefined();
    });

    it('only the escorts the order reaches and changes may answer', () => {
        const escorts = [escort('fed', 'formation', AURORAN, 'medium'), escort('viper', 'formation', CIV, 'fighter')];
        for (const r of [0, 0.3, 0.6, 0.99]) {
            expect(CIV.acknowledge).toContain(escortOrderVoice(escorts, 'attack', 'fighter', undefined, () => r)!);
        }
        expect(escortOrderVoice(escorts, 'attack', 'warship', undefined, () => 0)).toBeUndefined();
    });

    it('an Auroran ship keeps to one half of its even-sized set', () => {
        const heard = new Set<string>();
        for (let i = 0; i < 40; i++) {
            heard.add(escortOrderVoice([escort('phoenix-1', 'formation', AURORAN)], 'defend', undefined,
                undefined, () => (i + 0.5) / 40)!);
        }
        const ids = [...heard].map(s => Number(s.split(':')[1]));
        expect(ids.length).toBe(4);
        expect(new Set(ids.map(n => n % 2)).size).toBe(1);
    });

    it('a hull with no voice never answers; a voiced one does instead', () => {
        expect(escortOrderVoice([escort('mute', 'formation', null)], 'attack', undefined, undefined, () => 0))
            .toBeUndefined();
        expect(CIV.acknowledge).toContain(escortOrderVoice([escort('mute', 'formation', null),
            escort('civ', 'formation')], 'attack', undefined, undefined, () => 0)!);
    });

    it('attack on a new victim counts as a change (not measured)', () => {
        expect(orderChanges({ command: 'attack', target: 'x' }, 'attack', 'y')).toBeTrue();
        expect(orderChanges({ command: 'attack', target: 'x' }, 'attack', 'x')).toBeFalse();
        expect(orderChanges(undefined, 'formation', undefined)).toBeFalse();
        // `f` with nothing targeted leaves an attacking escort alone
        // (reference fnotarget).
        expect(orderChanges({ command: 'attack', target: 'x' }, 'attack', undefined)).toBeFalse();
        expect(orderChanges(undefined, 'attack', undefined)).toBeTrue();
    });

    it('`f` again on the disabled victim the attack named is silent '
        + '(reference "Repeated targeted f, refsound")', () => {
        const handedOver = { command: 'attack' as const, target: 'yellow',
            untargeted: true as const, named: 'red' };
        expect(orderChanges(handedOver, 'attack', 'red')).toBeFalse();
        expect(orderChanges({ ...handedOver, target: 'red' }, 'attack', 'red'))
            .toBeFalse();
        expect(escortOrderVoice([{ id: 'e', category: 'medium',
            state: handedOver, voice: CIV }], 'attack', undefined, 'red',
        () => 0)).toBeUndefined();
        expect(escortOrderVoice([{ id: 'e', category: 'medium',
            state: handedOver, voice: CIV }], 'attack', undefined, 'yellow',
        () => 0)).toBeDefined();
    });
});

describe('escortVoiceCandidates', () => {
    it('lists the player\'s direct escorts with category, order and voice', () => {
        const world = new World('escort voice test');
        const player = new Entity('player');
        player.components.set(PlayerShipSelector, undefined);
        world.entities.set('player', player);
        const add = (uuid: string, owner: string, command: EscortCommandState['command'], escortType: number) => {
            const e = new Entity(uuid);
            e.components.set(OwnerComponent, { owner });
            e.components.set(EscortCommandComponent, { command });
            e.components.set(ShipDataComponent, { ...getDefaultShipData(), escortType, escortVoice: CIV });
            world.entities.set(uuid, e);
        };
        add('medium-1', 'player', 'formation', 1);
        add('fighter-1', 'player', 'holdPosition', 0);
        add('someone-elses', 'npc', 'formation', 1);
        const found = escortVoiceCandidates(world);
        expect(found.map(e => [e.id, e.category, e.state?.command])).toEqual(
            [['medium-1', 'medium', 'formation'], ['fighter-1', 'fighter', 'holdPosition']]);
        expect(found[0].voice).toBe(CIV);
        // The fighter already holds: an order to the Fighters row is silent,
        // to every category it is answered (by the medium ship).
        expect(escortOrderVoice(found, 'holdPosition', 'fighter', undefined, () => 0)).toBeUndefined();
        expect(CIV.acknowledge).toContain(escortOrderVoice(found, 'holdPosition', undefined, undefined, () => 0)!);
    });
});
