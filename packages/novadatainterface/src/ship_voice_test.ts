import 'jasmine';
import { shipVoiceSounds } from './ship_data.js';

describe('shipVoiceSounds (EVN Bible gövt VoiceType even / odd rule)', () => {
    const odd7 = ['nova:1000', 'nova:1001', 'nova:1002', 'nova:1003', 'nova:1004', 'nova:1005', 'nova:1006'];
    const even8 = ['nova:1500', 'nova:1501', 'nova:1502', 'nova:1503', 'nova:1504', 'nova:1505', 'nova:1506', 'nova:1507'];

    it('uses a whole set with an odd number of sounds, whatever the parity', () => {
        expect(shipVoiceSounds(odd7, 'ship', true)).toEqual(odd7);
        expect(shipVoiceSounds(odd7, 'even', false)).toEqual(odd7);
    });

    it('splits an even-sized set by the ship\'s own pick', () => {
        expect(shipVoiceSounds(even8, 'ship', true)).toEqual(['nova:1501', 'nova:1503', 'nova:1505', 'nova:1507']);
        expect(shipVoiceSounds(even8, 'ship', false)).toEqual(['nova:1500', 'nova:1502', 'nova:1504', 'nova:1506']);
    });

    it('forces odd (1000-1007) or even (2000-2007) on an even-sized set', () => {
        expect(shipVoiceSounds(even8, 'odd', false)).toEqual(['nova:1501', 'nova:1503', 'nova:1505', 'nova:1507']);
        expect(shipVoiceSounds(even8, 'even', true)).toEqual(['nova:1500', 'nova:1502', 'nova:1504', 'nova:1506']);
    });
});
