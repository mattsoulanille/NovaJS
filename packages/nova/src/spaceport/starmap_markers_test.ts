import 'jasmine';
import * as PIXI from 'pixi.js';
import { getDefaultSystemData, SystemData } from 'novadatainterface/system_data';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import {
    CURRENT_SYSTEM_CENTER_COLOR, ROUTE_SINGLE_COLOR, SELECT_COLOR,
} from './starmap_draw.js';
import {
    allLabelsShown, largeMarks, markTexture, patternCells,
} from './starmap_markers.js';
import { ORIGINAL_MAP_SCALES, scalePos } from './starmap_viewport.js';
import { SystemGraph } from './system_graph.js';

/**
 * The star map's marks at each zoom level, MEASURED on seal (reference "The
 * star map at each zoom level (maprings)"): the same Sol-area map at all
 * seven levels, 16 systems a level.
 */
describe('the star map\'s fixed-size marks (maprings)', () => {
    /** The seven levels, as the original's exact powers of 4/3. */
    const LEVELS = [27 / 64, 9 / 16, 3 / 4, 1, 4 / 3, 16 / 9, 64 / 27];

    it('are 8 x 8 rings of 20 px up to 177.7 % and 12 x 12 of 60 at 237 %',
        () => {
            const small = patternCells('ring', false).filter(c => !c[2]);
            const large = patternCells('ring', true).filter(c => !c[2]);
            expect(small.length).toBe(20);
            expect(large.length).toBe(60);
            const span = (cells: [number, number, boolean][]) => [
                Math.max(...cells.map(c => c[0])) + 1,
                Math.max(...cells.map(c => c[1])) + 1,
            ];
            expect(span(small)).toEqual([8, 8]);
            expect(span(large)).toEqual([12, 12]);
            expect(LEVELS.map(largeMarks))
                .toEqual([false, false, false, false, false, false, true]);
        });

    it('fill the ring black (it hides the lanes under it)', () => {
        // Every pixel inside the line is the opaque interior.
        expect(patternCells('ring', false).filter(c => c[2]).length)
            .toBe(8 * 8 - 20 - 12);
        expect(patternCells('ring', true).filter(c => c[2]).length)
            .toBe(52);
    });

    it('have a 4 px (12) / 6 px (32) centre and 13 / 17 px brackets', () => {
        expect(patternCells('centre', false).length).toBe(12);
        expect(patternCells('centre', true).length).toBe(32);
        // Each bracket: four corners of two 4 px arms (32 px).
        expect(patternCells('bracket', false).length).toBe(32);
        expect(patternCells('bracket', true).length).toBe(32);
    });

    it('name every explored system from 100 % up, none below', () => {
        expect(LEVELS.map(allLabelsShown))
            .toEqual([false, false, false, true, true, true, true]);
    });

    it('match the map\'s own level list', () => {
        ORIGINAL_MAP_SCALES.forEach((scale, i) => {
            expect(Math.abs(scale - LEVELS[i]!) / LEVELS[i]!)
                .toBeLessThan(0.005);
            expect(largeMarks(scale)).toBe(largeMarks(LEVELS[i]!));
            expect(allLabelsShown(scale)).toBe(allLabelsShown(LEVELS[i]!));
        });
    });

    describe('on the map', () => {
        beforeAll(() => installHeadlessPixi());

        function system(id: string, position: [number, number],
            links: string[] = []): SystemData {
            return { ...getDefaultSystemData(), id, name: id, position, links };
        }
        const systems = [
            system('Sol', [0, 0], ['Tau', 'Wolf']),
            system('Tau', [-10, 30], ['Sol', 'Merr']),
            system('Merr', [12, 36], ['Tau']),
            system('Wolf', [40, -10], ['Sol']),
            system('Spica', [0, 70]),
        ];

        interface Layers {
            viewport: { mapContainer: PIXI.Container };
            linkGraphics: PIXI.Graphics;
            routeGraphics: PIXI.Graphics;
        }
        const layers = (g: SystemGraph) => g as unknown as Layers;

        /** Every sprite on the map: its texture and its screen rect. */
        function sprites(graph: SystemGraph) {
            const map = layers(graph).viewport.mapContainer;
            const zoom = map.scale.x;
            return map.children.flatMap(layer =>
                ((layer as PIXI.Container).children ?? [])
                    .filter((s): s is PIXI.Sprite => s instanceof PIXI.Sprite)
                    .map(s => ({
                        texture: s.texture,
                        x: map.position.x + s.x * zoom,
                        y: map.position.y + s.y * zoom,
                        w: s.texture.width * s.scale.x * zoom,
                        h: s.texture.height * s.scale.y * zoom,
                    })));
        }

        it('keep the rings 8 px (12 at 237 %) on screen at every level',
            () => {
                const graph = new SystemGraph(systems, 'Sol');
                for (const scale of LEVELS) {
                    graph.zoomTo(scale / 2);
                    const large = largeMarks(scale);
                    const rings = sprites(graph).filter(s =>
                        s.texture === markTexture('ring', large, 0xc6c6c6));
                    expect(rings.length).withContext(`${scale}`).toBe(5);
                    for (const r of rings) {
                        expect(r.w).toBeCloseTo(large ? 12 : 8, 6);
                        expect(r.h).toBeCloseTo(large ? 12 : 8, 6);
                    }
                }
            });

        it('snap every mark to a whole pixel, panned or not', () => {
            const graph = new SystemGraph(systems, 'Sol');
            graph.zoomTo(16 / 9 / 2);
            graph.pan(0.5, 17.3);
            for (const s of sprites(graph)) {
                expect(Math.abs(s.x - Math.round(s.x))).toBeLessThan(1e-6);
                expect(Math.abs(s.y - Math.round(s.y))).toBeLessThan(1e-6);
            }
            // The ring's middle is the system's point, floored.
            const map = layers(graph).viewport.mapContainer;
            const [sx, sy] = scalePos([0, 0]).map(
                (v, i) => (i ? map.position.y : map.position.x) + v * map.scale.x);
            const sol = sprites(graph).find(s =>
                s.texture === markTexture('ring', false, 0xc6c6c6)
                && Math.abs(s.x + 4 - Math.floor(sx!)) < 1e-6)!;
            expect(sol.y + 4).toBeCloseTo(Math.floor(sy!), 6);
        });

        it('sit a whole negative product a pixel further out, but at '
            + '177.7 %', () => {
            // Sol at the view's middle; Tau 10 units left, 30 down.
            const graph = new SystemGraph(systems, 'Sol');
            const ringAt = (scale: number) => {
                graph.zoomTo(scale / 2);
                graph.centerOn('Sol');
                const map = layers(graph).viewport.mapContainer;
                const rings = sprites(graph).filter(s =>
                    s.texture === markTexture('ring', largeMarks(scale),
                        0xc6c6c6));
                const half = largeMarks(scale) ? 6 : 4;
                return rings.map(r => [Math.round(r.x + half - map.position.x),
                    Math.round(r.y + half - map.position.y)]);
            };
            // 100 %: Tau at (-10, 30) is drawn at (-11, 30) (maprings:
            // Sanddown 20 left at -21, Spica 70 down at +70).
            expect(ringAt(1)).toContain([-11, 30]);
            // 177.7 %: exact, floored: (-17.8, 53.3) -> (-18, 53).
            expect(ringAt(16 / 9)).toContain([-18, 53]);
        });

        it('draw the lanes 1 px wide on screen at every level', () => {
            const graph = new SystemGraph(systems, 'Sol');
            for (const scale of LEVELS) {
                graph.zoomTo(scale / 2);
                const g = layers(graph).linkGraphics;
                (g as unknown as { finishPoly(): void }).finishPoly();
                const widths = g.geometry.graphicsData
                    .map(d => d.lineStyle.width * scale / 2);
                expect(widths.length).toBeGreaterThan(0);
                for (const w of widths) {
                    expect(w).toBeCloseTo(1, 6);
                }
            }
        });

        it('bracket the current system until another is selected, which '
            + 'leaves it only its centre (no dashed ring)', () => {
            const graph = new SystemGraph(systems, 'Sol');
            const bracket = markTexture('bracket', false, SELECT_COLOR);
            const centre = markTexture('centre', false,
                CURRENT_SYSTEM_CENTER_COLOR);
            const of = (t: PIXI.Texture) =>
                sprites(graph).filter(s => s.texture === t);
            const map = layers(graph).viewport.mapContainer;
            const screenX = (x: number) => map.position.x + x * map.scale.x;
            expect(of(bracket).length).toBe(1);
            expect(of(bracket)[0]!.x + 6)
                .toBeCloseTo(Math.floor(screenX(0)), 6);
            graph.clickSystem('Spica');
            expect(of(bracket).length).toBe(1);
            expect(of(bracket)[0]!.x + 6)
                .toBeCloseTo(Math.floor(screenX(0)), 6);
            expect(of(bracket)[0]!.y + 6).toBeGreaterThan(100);
            expect(of(centre).length).toBe(1);
            // Nothing else is drawn round Sol: no Graphics stroke there
            // (the old dashed ring), only the lanes leaving it.
            const g = layers(graph).routeGraphics;
            (g as unknown as { finishPoly(): void }).finishPoly();
            expect(g.geometry.graphicsData.length).toBe(0);
        });

        it('draw the single jump 1 px #009c00', () => {
            const graph = new SystemGraph(systems, 'Sol');
            graph.zoomTo(1 / 2);
            graph.clickSystem('Wolf');
            const g = layers(graph).routeGraphics;
            (g as unknown as { finishPoly(): void }).finishPoly();
            const lines = g.geometry.graphicsData.map(d => d.lineStyle);
            expect(lines.map(l => l.color)).toEqual([ROUTE_SINGLE_COLOR]);
            expect(lines[0]!.width * 1 / 2).toBeCloseTo(1, 6);
            expect(ROUTE_SINGLE_COLOR).toBe(0x009c00);
        });
    });
});
