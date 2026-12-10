import "jasmine";
import { installHeadlessPixi } from "../spaceport/headless_pixi_fixture.js";
import {
    applyGraphicFade, backgroundTerm, FadeTarget, fadeChannel, fadedOutColor,
    fadeLevel, murkLevel, murkVisibility, QuantizedFadeFilter,
} from "./quantized_fade.js";

// Reference "Murk and fades (murk)", 2026-12-03: the probes' fade levels
// read off lossless captures of the original (every pixel of each probe
// fits floor(src5 * n / 32) at exactly this n).
const MEASURED: [murk: number, dx: number, dy: number, level: number][] = [
    [50, 60, 0, 30], [50, 0, 70, 30], [50, 110, 0, 25], [50, 90, -90, 23],
    [50, 0, 130, 22], [50, -150, 0, 19], [50, 160, 0, 17], [50, 0, 190, 11],
    [50, 210, 0, 6], [50, 150, -150, 5], [50, 0, 250, 0], [50, 260, 0, 0],
    [100, 60, 0, 28], [100, 0, 70, 27], [100, 110, 0, 18], [100, 90, -90, 13],
    [100, 0, 130, 12], [100, -150, 0, 5], [100, 160, 0, 2], [100, 0, 190, 0],
    [20, 60, 0, 32], [20, 0, 70, 31], [20, 110, 0, 30], [20, 0, 130, 28],
    [20, 160, 0, 26], [20, 0, 190, 24], [20, 210, 0, 22], [20, 0, 250, 17],
    [20, 260, 0, 16], [20, -290, 0, 12],
];

describe("murkLevel", () => {
    it("reproduces every measured probe level", () => {
        for (const [murk, dx, dy, level] of MEASURED) {
            expect(murkLevel(Math.hypot(dx, dy), murk))
                .withContext(`murk ${murk} at ${dx},${dy}`).toBe(level);
        }
    });

    it("leaves the player's spot and a murk-free system untouched", () => {
        expect(murkLevel(0, 100)).toBe(32);
        expect(murkLevel(5000, 0)).toBe(32);
    });

    it("is the 32-step version of murkVisibility", () => {
        for (const murk of [3, 10, 20, 50, 100]) {
            for (let d = 0; d < 1000; d += 7) {
                expect(fadeLevel(murkVisibility(d, murk)))
                    .withContext(`murk ${murk} d ${d}`).toBe(murkLevel(d, murk));
            }
        }
    });
});

describe("fadeLevel", () => {
    it("drops a step for each whole 32nd lost", () => {
        expect(fadeLevel(1)).toBe(32);
        expect(fadeLevel(0.999)).toBe(32);
        expect(fadeLevel(0.96)).toBe(31);
        expect(fadeLevel(0.5)).toBe(16);
        expect(fadeLevel(0.01)).toBe(1);
        expect(fadeLevel(0)).toBe(0);
        expect(fadeLevel(NaN)).toBe(0);
    });
});

describe("fadeChannel", () => {
    it("scales with a floor over black", () => {
        // murk 50, 160 px: level 17 (measured 17 > 9, 15 > 7, 3 > 1).
        expect(fadeChannel(17, 17, 0)).toBe(9);
        expect(fadeChannel(15, 17, 0)).toBe(7);
        expect(fadeChannel(1, 30, 0)).toBe(0);
    });

    it("ORs in the background term (measured, background 0x7b, level 17)", () => {
        for (let s = 0; s < 16; s++) {
            expect(fadeChannel(s, 17, 0x7b)).toBe(7);
        }
        for (let s = 16; s < 29; s++) {
            expect(fadeChannel(s, 17, 0x7b)).toBe(15);
        }
    });

    it("takes nothing from a background channel of 0x80 or more", () => {
        expect(backgroundTerm(0xf8, 12)).toBe(0);
        expect(fadeChannel(20, 0, 0xf8)).toBe(0);
    });

    it("fits the measured terms of background channels 8, 12 and 15", () => {
        // (channel 8-bit, level, term), reference "Murk and fades (murk)".
        const cells: [number, number, number][] = [
            [0x7b, 30, 1], [0x7b, 26, 3], [0x7b, 16, 8], [0x7b, 12, 10],
            [0x60, 30, 0], [0x60, 26, 2], [0x60, 16, 6], [0x60, 12, 8],
            [0x40, 28, 1], [0x40, 22, 2], [0x40, 16, 4], [0x40, 12, 5],
        ];
        for (const [g, n, t] of cells) {
            expect(backgroundTerm(g, n)).withContext(`${g} @ ${n}`).toBe(t);
        }
    });
});

describe("fadedOutColor", () => {
    it("is the background below 0x80 a channel, else black there", () => {
        expect(fadedOutColor(0x000000)).toBe(0x000000);
        expect(fadedOutColor(0x181800)).toBe(0x181800);
        expect(fadedOutColor(0xff0000)).toBe(0x000000);
    });
});

describe("applyGraphicFade", () => {
    beforeAll(() => installHeadlessPixi());
    const target = (): FadeTarget =>
        ({ container: { alpha: 1, filters: null } });

    it("is a plain alpha when smooth", () => {
        const g = target();
        applyGraphicFade(g, 0.8, 0.5, 0, true);
        expect(g.container.alpha).toBeCloseTo(0.4, 9);
        expect(g.container.filters).toBeNull();
    });

    it("draws untouched and fully faded graphics without a filter", () => {
        const g = target();
        applyGraphicFade(g, 1, 1, 0, false);
        expect(g.container.alpha).toBe(1);
        expect(g.container.filters).toBeNull();
        applyGraphicFade(g, 0, 1, 0x191900, false);
        expect(g.container.alpha).toBe(0);
        expect(g.container.filters).toBeNull();
    });

    it("fades a part-faded graphic through its own filter, then drops it", () => {
        const g = target();
        applyGraphicFade(g, 0.5, 1, 0x7b7b7b, false);
        expect(g.container.alpha).toBe(1);
        expect(g.container.filters?.length).toBe(1);
        const filter = g.fadeFilter as QuantizedFadeFilter;
        expect(g.container.filters?.[0]).toBe(filter);
        expect(filter.uniforms.uLevel).toBe(16);
        expect([...filter.uniforms.uBackgroundTerm]).toEqual([8, 8, 8]);
        applyGraphicFade(g, 0.5, 1, 0x7b7b7b, true);
        expect(g.container.filters).toBeNull();
        expect(g.container.alpha).toBe(0.5);
    });

    it("keeps a cloak translucent under the murk filter", () => {
        const g = target();
        applyGraphicFade(g, 0.5, 0.25, 0, false);
        expect(g.container.alpha).toBe(0.25);
        expect(g.fadeFilter?.uniforms.uLevel).toBe(16);
        applyGraphicFade(g, 1, 0.25, 0, false);
        expect(g.container.alpha).toBe(0.25);
        expect(g.container.filters).toBeNull();
    });

    it("draws a faded-out graphic dark over a bright background", () => {
        const g = target();
        applyGraphicFade(g, 0, 1, 0xff0000, false);
        expect(g.container.filters?.length).toBe(1);
        expect(g.fadeFilter?.uniforms.uLevel).toBe(0);
    });
});
