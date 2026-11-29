import 'jasmine';
import { MissionMapMark } from '../nova_plugin/missions/index.js';
import { orangeMarksBeside } from './starmap_marks.js';

/**
 * Which orange arrows the map draws beside a green one (reference
 * "Mission list -> map (missionmap)"): over the `i` dialog the selected
 * (active) mission's system is drawn green INSTEAD of orange, whoever's
 * orange it was; a Mission BBS listing's green sits beside the orange.
 */
describe('orangeMarksBeside', () => {
    const mark = (systemId: string, missionId: string,
        kind: MissionMapMark['kind'] = 'destination'): MissionMapMark =>
        ({ systemId, kind, missionId });
    const orange = [
        mark('nova:400', 'nova:200'),
        // The selected mission's ShipSyst arrow: it stays orange.
        mark('nova:401', 'nova:200', 'shipSyst'),
        // Another mission to the same system: drawn green over `i` too.
        mark('nova:400', 'nova:201'),
        mark('nova:402', 'nova:202'),
    ];
    const green = [mark('nova:400', 'nova:200')];

    it('draws the active selection\'s system green instead of orange',
        () => {
            expect(orangeMarksBeside(orange, green, true)).toEqual([
                mark('nova:401', 'nova:200', 'shipSyst'),
                mark('nova:402', 'nova:202'),
            ]);
        });

    it('keeps every orange beside a BBS listing\'s green', () => {
        expect(orangeMarksBeside(orange, green, false)).toEqual(orange);
    });

    it('keeps every orange with no green', () => {
        expect(orangeMarksBeside(orange, [], true)).toEqual(orange);
    });
});
