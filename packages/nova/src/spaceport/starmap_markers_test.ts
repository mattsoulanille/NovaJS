import 'jasmine';
import * as PIXI from 'pixi.js';
import { getDefaultSystemData, SystemData } from 'novadatainterface/system_data';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import {
    CURRENT_SYSTEM_CENTER_COLOR, ROUTE_SINGLE_COLOR, SELECT_COLOR,
} from './starmap_draw.js';
import {
    allLabelsShown, DeviceFrame, devicePxPerMapPx, largeMarks, MapPixelGrid,
    MarkKind, markTexture, patternCells,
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

        /**
         * The map on a scaled or Retina screen (Matthew, 2026-12-05, a
         * devicePixelRatio 2 Mac: every ring a quarter of its size and
         * drawn from the corner it should centre on, so a constant few px
         * up-left of its lanes). Device frames: 1:1 (the original's
         * window); 2:1 (Retina, or a 200 % UI scale), on a whole and on a
         * half device px; 3:1; and the fractional 1.25, 1.5 and 2.5
         * (125 % / 150 % UI scales).
         */
        describe('on any screen', () => {
            const FRAMES: DeviceFrame[] = [
                { scale: 1, x: 126, y: 54 },
                { scale: 2, x: 252, y: 108 },
                { scale: 2, x: 860.5, y: 403.25 },
                { scale: 3, x: 858, y: 372 },
                { scale: 1.25, x: 237.5, y: 90 },
                { scale: 1.5, x: 364.5, y: 127.5 },
                { scale: 2.5, x: 715, y: 280.4 },
            ];

            /** A sprite's rect in DEVICE px. */
            function deviceRect(graph: SystemGraph, frame: DeviceFrame,
                s: { x: number, y: number, w: number, h: number }) {
                return {
                    x: frame.x + s.x * frame.scale,
                    y: frame.y + s.y * frame.scale,
                    w: s.w * frame.scale,
                    h: s.h * frame.scale,
                };
            }

            /** Every lane end in device px: the lane graphics' segments. */
            function laneEnds(graph: SystemGraph, frame: DeviceFrame,
                g: PIXI.Graphics) {
                (g as unknown as { finishPoly(): void }).finishPoly();
                const map = layers(graph).viewport.mapContainer;
                const ends: [number, number][] = [];
                for (const d of g.geometry.graphicsData) {
                    const pts = (d.shape as PIXI.Polygon).points;
                    for (let i = 0; i + 1 < pts.length; i += 2) {
                        ends.push([
                            frame.x + (map.position.x + pts[i]!
                                * map.scale.x) * frame.scale,
                            frame.y + (map.position.y + pts[i + 1]!
                                * map.scale.x) * frame.scale,
                        ]);
                    }
                }
                return ends;
            }

            it('make each map px a whole square of device px', () => {
                expect(FRAMES.map(f => devicePxPerMapPx(f.scale)))
                    .toEqual([1, 2, 2, 3, 1, 2, 3]);
                expect(devicePxPerMapPx(0.5)).toBe(1);
            });

            it('draw the rings 8 (12) map px, on whole device px, '
                + 'centred on their lanes\' ends, at every zoom', () => {
                const graph = new SystemGraph(systems, 'Sol');
                for (const frame of FRAMES) {
                    const n = devicePxPerMapPx(frame.scale);
                    graph.setDeviceFrame(frame);
                    for (const scale of LEVELS) {
                        graph.zoomTo(scale / 2);
                        graph.pan(0.37, -0.81);
                        const what = `x${frame.scale} at (${frame.x}, `
                            + `${frame.y}), ${scale}`;
                        const large = largeMarks(scale);
                        const half = (large ? 6 : 4) * n;
                        const rings = sprites(graph).filter(s =>
                            s.texture === markTexture('ring', large,
                                0xc6c6c6))
                            .map(s => deviceRect(graph, frame, s));
                        expect(rings.length).withContext(what).toBe(5);
                        for (const r of rings) {
                            expect(r.w).withContext(what)
                                .toBeCloseTo(2 * half, 6);
                            expect(r.h).withContext(what)
                                .toBeCloseTo(2 * half, 6);
                            expect(Math.abs(r.x - Math.round(r.x)))
                                .withContext(what).toBeLessThan(1e-6);
                            expect(Math.abs(r.y - Math.round(r.y)))
                                .withContext(what).toBeLessThan(1e-6);
                        }
                        // Each lane ends on a ring's centre corner; an
                        // odd-width (1 device px) pen half a px right /
                        // down of it.
                        const nudge = n % 2 === 1 ? 0.5 : 0;
                        const ends = laneEnds(graph, frame,
                            layers(graph).linkGraphics);
                        // Sol-Tau, Sol-Wolf, Tau-Merr: 6 ends.
                        expect(ends.length).withContext(what).toBe(6);
                        for (const [x, y] of ends) {
                            const ring = rings.find(r =>
                                Math.abs(r.x + half + nudge - x) < 1e-6
                                && Math.abs(r.y + half + nudge - y) < 1e-6);
                            expect(ring).withContext(`${what}: lane end `
                                + `(${x}, ${y})`).toBeDefined();
                        }
                        // The lanes are one map px wide.
                        const g = layers(graph).linkGraphics;
                        for (const d of g.geometry.graphicsData) {
                            expect(d.lineStyle.width * scale / 2
                                * frame.scale).withContext(what)
                                .toBeCloseTo(n, 6);
                        }
                    }
                }
            });

            it('centre the current system\'s centre and the brackets on '
                + 'the ring', () => {
                const graph = new SystemGraph(systems, 'Sol');
                for (const frame of FRAMES) {
                    const n = devicePxPerMapPx(frame.scale);
                    graph.setDeviceFrame(frame);
                    for (const scale of [27 / 64, 16 / 9, 64 / 27]) {
                        graph.zoomTo(scale / 2);
                        graph.centerOn('Sol');
                        const large = largeMarks(scale);
                        const of = (kind: MarkKind, color: number) =>
                            sprites(graph).filter(s => s.texture
                                === markTexture(kind, large, color))
                                .map(s => deviceRect(graph, frame, s))
                                .map(r => [r.x + r.w / 2, r.y + r.h / 2]);
                        const [ring] = of('ring', 0xc6c6c6)
                            .filter(([x, y]) => Math.abs(x! - frame.x
                                - 228 * frame.scale) < 3 * n
                                && Math.abs(y! - frame.y
                                    - 209 * frame.scale) < 3 * n);
                        const what = `x${frame.scale}, ${scale}`;
                        expect(ring).withContext(what).toBeDefined();
                        const centres = of('centre',
                            CURRENT_SYSTEM_CENTER_COLOR);
                        expect(centres.length).withContext(what).toBe(1);
                        expect(centres[0]![0]!).withContext(what)
                            .toBeCloseTo(ring![0]!, 6);
                        expect(centres[0]![1]!).withContext(what)
                            .toBeCloseTo(ring![1]!, 6);
                        // The brackets are an odd size: centred on the
                        // map px right of / below the corner.
                        const [bx, by] = of('bracket', SELECT_COLOR)[0]!;
                        expect(bx! - n / 2).withContext(what)
                            .toBeCloseTo(ring![0]!, 6);
                        expect(by! - n / 2).withContext(what)
                            .toBeCloseTo(ring![1]!, 6);
                    }
                }
            });

            it('keep the original\'s floored place in a 1:1 frame', () => {
                // The 1:1 frame at the pane's own origin is the original's
                // rule: floor(origin + d x k).
                const graph = new SystemGraph(systems, 'Sol');
                graph.setDeviceFrame({ scale: 1, x: 0, y: 0 });
                graph.zoomTo(16 / 9 / 2);
                graph.pan(0.5, 17.3);
                const map = layers(graph).viewport.mapContainer;
                const [sx, sy] = scalePos([-10, 30]).map((v, i) =>
                    (i ? map.position.y : map.position.x) + v * map.scale.x);
                const tau = sprites(graph).filter(s =>
                    s.texture === markTexture('ring', false, 0xc6c6c6))
                    .find(s => Math.abs(s.x + 4 - Math.floor(sx!)) < 1e-6);
                expect(tau).toBeDefined();
                expect(tau!.y + 4).toBeCloseTo(Math.floor(sy!), 6);
            });

            it('follow the pane when it moves on the screen', () => {
                const grid = (frame: DeviceFrame) =>
                    new MapPixelGrid(16 / 9 / 2, { x: 10.3, y: 20.6 }, 0,
                        frame);
                for (const frame of FRAMES) {
                    const n = devicePxPerMapPx(frame.scale);
                    const [cx, cy] = grid(frame).corner(17, -43);
                    // Device px: a whole multiple of the map px from the
                    // pane's (rounded) device origin.
                    const dx = frame.x + cx * frame.scale - Math.round(frame.x);
                    const dy = frame.y + cy * frame.scale - Math.round(frame.y);
                    expect(Math.abs(dx / n - Math.round(dx / n)))
                        .toBeLessThan(1e-9);
                    expect(Math.abs(dy / n - Math.round(dy / n)))
                        .toBeLessThan(1e-9);
                }
            });

            it('are drawn from one texel a map px whatever PIXI\'s default '
                + 'resolution', () => {
                const saved = PIXI.settings.RESOLUTION;
                PIXI.settings.RESOLUTION = 2;
                try {
                    // A colour no other spec has made a texture of.
                    const t = markTexture('ring', false, 0x123457);
                    expect(t.baseTexture.resolution).toBe(1);
                    expect([t.width, t.height]).toEqual([8, 8]);
                } finally {
                    PIXI.settings.RESOLUTION = saved;
                }
            });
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
