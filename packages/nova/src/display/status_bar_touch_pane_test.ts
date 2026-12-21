import 'jasmine';
import { getDefaultStatusBarDataAreas } from 'novadatainterface/status_bar_data';
import { MIN_TOUCH_PANE_HEIGHT, touchPaneAt } from './status_bar_layout.js';

/**
 * The status-bar panes a finger can tap or hold (touch gestures), over
 * the civilian ïntf's data areas (radar 8..184, navigation 254..286,
 * weapons 300..315, targeting 330..442, cargo 458..552; 194 px wide).
 */
describe('touchPaneAt', () => {
    const areas = getDefaultStatusBarDataAreas();
    const at = (x: number, y: number) => touchPaneAt(areas, 194, x, y);

    it('answers the radar over its whole area, edge to edge of the bar',
        () => {
        expect(at(96, 96)).toBe('radar');
        expect(at(1, 8)).toBe('radar');
        expect(at(193, 183)).toBe('radar');
        expect(at(96, 184)).toBeUndefined();
    });

    it('grows the 15 px weapon line to a finger\'s height, but never into '
        + 'the navigation or target panes', () => {
        expect(at(96, 307)).toBe('weapons');
        expect(at(96, 286)).toBe('weapons');
        expect(at(96, 329)).toBe('weapons');
        expect(at(96, 285)).toBeUndefined();
        expect(at(96, 330)).toBe('targeting');
        // A full finger's worth (the gap to targeting is the limit).
        expect(330 - 286).toBe(MIN_TOUCH_PANE_HEIGHT);
    });

    it('answers the target display over its area', () => {
        expect(at(96, 386)).toBe('targeting');
        expect(at(96, 441)).toBe('targeting');
        expect(at(96, 442)).toBeUndefined();
    });

    it('answers nothing over the gauges, the navigation, the cargo, or '
        + 'off the bar', () => {
        expect(at(96, 215)).toBeUndefined();
        expect(at(96, 270)).toBeUndefined();
        expect(at(96, 500)).toBeUndefined();
        expect(at(-1, 96)).toBeUndefined();
        expect(at(194, 96)).toBeUndefined();
    });

    it('keeps a short pane between close neighbours to the space it has',
        () => {
        const tight = getDefaultStatusBarDataAreas();
        tight.navigation = { position: [8, 290], size: [176, 8] };
        tight.targeting = { position: [8, 318], size: [176, 100] };
        const tightAt = (y: number) => touchPaneAt(tight, 194, 96, y);
        expect(tightAt(298)).toBe('weapons');
        expect(tightAt(317)).toBe('weapons');
        expect(tightAt(297)).toBeUndefined();
        expect(tightAt(318)).toBe('targeting');
    });
});
