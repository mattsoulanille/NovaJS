import 'jasmine';
import { MissionMapMark } from '../nova_plugin/missions/index.js';
import { orangeMarksBeside } from './starmap_marks.js';

/**
 * The map opened over a mission list draws the selected mission green
 * INSTEAD of orange (reference "Mission list -> map (missionmap)"), and
 * every other active mission orange as before, on a shared system too.
 */
describe('orangeMarksBeside', () => {
    const mark = (systemId: string, missionId: string,
        kind: MissionMapMark['kind'] = 'destination'): MissionMapMark =>
        ({ systemId, kind, missionId });

    it('drops the green missions\' own orange marks, ship systems included',
        () => {
            const orange = [mark('nova:400', 'nova:200'),
                mark('nova:401', 'nova:200', 'shipSyst'),
                mark('nova:400', 'nova:201'), mark('nova:402', 'nova:202')];
            expect(orangeMarksBeside(orange, [mark('nova:400', 'nova:200')]))
                .toEqual([mark('nova:400', 'nova:201'),
                    mark('nova:402', 'nova:202')]);
        });

    it('keeps every orange mark with no green one', () => {
        const orange = [mark('nova:400', 'nova:200')];
        expect(orangeMarksBeside(orange, [])).toEqual(orange);
    });
});
