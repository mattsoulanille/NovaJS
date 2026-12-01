import 'jasmine';
import * as PIXI from 'pixi.js';
import { getDefaultSystemData, SystemData } from 'novadatainterface/system_data';
import {
    DISCOVERY_ENTERED, DISCOVERY_UNKNOWN, DiscoveryLevel,
} from '../nova_plugin/player/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { BASE_SCALE, ORIGINAL_ZOOM_LEVELS } from './starmap_viewport.js';
import { territoryReachPx } from './starmap_borders.js';
import { SystemGraph } from './system_graph.js';

/**
 * The border layer is repainted for the view's zoom: the original's fade is
 * in SCREEN px (starmap_borders.ts, reference "Map borders: the fade by
 * zoom (borderfade)"), so a zoomed-out map shows a smaller, dimmer blob
 * than the default one merely shrunk.
 */
describe('the star map\'s border layer across zooms', () => {
    beforeAll(() => installHeadlessPixi());

    const system = (id: string, position: [number, number]): SystemData =>
        ({ ...getDefaultSystemData(), id, name: id, position, links: [] });
    const systems = [system('Here', [0, 0])];
    const entered = (id: string): DiscoveryLevel =>
        id === 'Here' ? DISCOVERY_ENTERED : DISCOVERY_UNKNOWN;

    function graphWithBorders() {
        const graph = new SystemGraph(systems, 'Here', {
            discoveryOf: entered,
            hasInhabitedStellar: () => true,
            territoryOf: () => ({ color: 0xff0000, minor: false }),
        });
        graph.setBordersShown(true);
        return graph;
    }

    /** The border layer's discs, as [screen px radius, colour]. */
    function borderDiscs(graph: SystemGraph): [number, number][] {
        const internals = graph as unknown as {
            borderGraphics: PIXI.Graphics, viewport: { zoom: number },
        };
        return internals.borderGraphics.geometry.graphicsData.map(data => [
            (data.shape as PIXI.Circle).radius * internals.viewport.zoom,
            data.fillStyle.color,
        ]);
    }

    it('repaints the fade in screen px at each of the original\'s zooms',
        () => {
            const graph = graphWithBorders();
            // 237 %, then 42.1 %.
            graph.zoomTo(ORIGINAL_ZOOM_LEVELS[6]);
            const near = borderDiscs(graph);
            graph.zoomTo(ORIGINAL_ZOOM_LEVELS[0]);
            // A zoom right after another waits out the repaint throttle.
            const stale = borderDiscs(graph);
            expect(stale.length).toBe(near.length);
            (graph as unknown as { lastZoomBorderPaint: number })
                .lastZoomBorderPaint = -Infinity;
            graph.zoomTo(ORIGINAL_ZOOM_LEVELS[0] * 1.0000001);
            const far = borderDiscs(graph);
            // The outermost disc ends at the reach in screen px.
            expect(near[0][0]).toBeCloseTo(
                territoryReachPx(ORIGINAL_ZOOM_LEVELS[6] * BASE_SCALE, false)
                - 3, 0);
            expect(far[0][0]).toBeLessThan(
                territoryReachPx(ORIGINAL_ZOOM_LEVELS[0] * BASE_SCALE, false));
            // Zoomed out, the blob never reaches full strength: 15 red
            // levels at 237 %, 4 at 42.1 %.
            expect(near.length).toBe(15);
            expect(far.length).toBe(4);
            expect(Math.max(...far.map(([, c]) => c >> 16))).toBe(0x21);
            graph.destroy();
        });

    it('paints nothing while hidden, and the current zoom when shown', () => {
        const graph = graphWithBorders();
        graph.setBordersShown(false);
        graph.zoomTo(ORIGINAL_ZOOM_LEVELS[0]);
        graph.setBordersShown(true);
        expect(borderDiscs(graph).length).toBe(4);
        graph.destroy();
    });
});
