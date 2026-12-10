import * as PIXI from 'pixi.js';

/**
 * How the original draws a partly faded space object: murk and the other
 * whole-sprite fades, at the 16-bit colour EV Nova renders in.
 *
 * MEASURED (reference "Murk and fades (murk)", 2026-12-03,
 * docs/reference_experiments.md): the same moons and stations at 16
 * known distances from the player in a no-traffic system, murk 0 / 20 /
 * 50 / 100 and six background colours, lossless window captures compared
 * pixel by pixel with the murk-0 capture (which is the rlëD source to the
 * pixel):
 *  - The screen is RGB555: every channel is a 5-bit level (an 8-bit
 *    capture value v8 = (v5 << 3) | (v5 >> 2)).
 *  - A faded object has ONE level n out of 32 (0..32), the same for every
 *    pixel and channel, steady from frame to frame: no dither, no stipple,
 *    no temporal pattern.
 *  - Each channel is scaled with a FLOOR: out5 = floor(src5 * n / 32).
 *    At low n the dark parts of a sprite (src5 < 32 / n) drop to 0 first,
 *    which is the "removing colour bit depth" look.
 *  - The background is not blended in; a small per-channel term from the
 *    system's background colour is OR-ed into the result
 *    ({@link backgroundTerm}). A background channel of 0x80 or more
 *    contributes nothing, so a fully faded object over a bright background
 *    is drawn black (a pure red background showed black silhouettes).
 * Murk sets n from the distance to the player ({@link murkLevel}).
 */

/** The fade has 32 steps (5 bits); level 32 is drawn untouched. */
export const FADE_LEVELS = 32;

/**
 * Murk's distance unit, squared: the level falls one step per
 * murk * d^2 / MURK_DISTANCE_UNIT_SQ (d in pixels). 288^2; MEASURED
 * between 82,581 and 83,333 (every probe of murk 50 and 100 at 60-297 px).
 */
export const MURK_DISTANCE_UNIT_SQ = 82944;

/**
 * The fade level murk leaves an object at `distance` px from the player's
 * ship, 0 (gone) to 32 (untouched): 32 - floor(murk * d^2 / 82944). So
 * objects start fading at once (no clear zone) and are gone at
 * d = 1629 / sqrt(murk) px: 163 px at murk 100, 230 at 50, 515 at 10.
 */
export function murkLevel(distance: number, murk: number): number {
    if (murk <= 0) {
        return FADE_LEVELS;
    }
    const lost = Math.floor(murk * distance * distance / MURK_DISTANCE_UNIT_SQ);
    return Math.max(0, FADE_LEVELS - lost);
}

/**
 * The same falloff without the 32 steps, as an alpha in [0, 1]:
 * 1 - murk * d^2 / (32 * 82944). {@link fadeLevel} of it is
 * {@link murkLevel}.
 */
export function murkVisibility(distance: number, murk: number): number {
    if (murk <= 0) {
        return 1;
    }
    const lost = murk * distance * distance
        / (MURK_DISTANCE_UNIT_SQ * FADE_LEVELS);
    return Math.max(0, Math.min(1, 1 - lost));
}

/**
 * The 32-step level of a smooth alpha: 32 - floor(32 * (1 - alpha)), so a
 * step goes once a whole 32nd is lost, as the original's murk does
 * (anything still visible keeps at least level 1).
 */
export function fadeLevel(alpha: number): number {
    if (!(alpha > 0)) {
        return 0;
    }
    if (alpha >= 1) {
        return FADE_LEVELS;
    }
    const lost = Math.floor(FADE_LEVELS * (1 - alpha) + 1e-9);
    return Math.max(0, Math.min(FADE_LEVELS, FADE_LEVELS - lost));
}

/**
 * The background's contribution to one 5-bit channel of a faded pixel,
 * OR-ed into the scaled sprite: min(g5, floor(g5 * (32 - n) / 30)) for a
 * background channel g8 below 0x80 (g5 = g8 >> 3), else 0. FITTED: exact
 * for background channels 8, 12 and 15 at every level measured; off by one
 * step for 3 of 16 (channel, level) cells with channels 3 and 4 (the
 * original rounds those up). Over all the background runs, 88-100 % of
 * the probe pixels come out exact, mean error under 0.05 of a 5-bit step.
 */
export function backgroundTerm(channel8: number, level: number): number {
    if (channel8 >= 0x80) {
        return 0;
    }
    const g = channel8 >> 3;
    const lost = FADE_LEVELS - Math.max(0, Math.min(FADE_LEVELS, level));
    return Math.min(g, Math.floor(g * lost / 30));
}

/** One 5-bit channel of a pixel faded to `level` over a background
 * channel `background8` (the reference for the shader below). */
export function fadeChannel(src5: number, level: number,
    background8: number): number {
    const n = Math.max(0, Math.min(FADE_LEVELS, level));
    return Math.floor(src5 * n / FADE_LEVELS) | backgroundTerm(background8, n);
}

/** `color` (0xRRGGBB) as the original's RGB555 screen shows it: each
 * channel to 5 bits and back ((c >> 3) << 3 | c >> 5). */
export function screenColor(color: number): number {
    let out = 0;
    for (const shift of [16, 8, 0]) {
        const c5 = ((color >> shift) & 0xff) >> 3;
        out |= ((c5 << 3) | (c5 >> 2)) << shift;
    }
    return out;
}

/** The colour a fully faded (level 0) object is drawn in, as 0xRRGGBB:
 * the background (as the screen shows it, {@link screenColor}) where every
 * channel is below 0x80. */
export function fadedOutColor(background: number): number {
    let color = 0;
    for (const shift of [16, 8, 0]) {
        const t = backgroundTerm((background >> shift) & 0xff, 0);
        color |= ((t << 3) | (t >> 2)) << shift;
    }
    return color;
}

const FRAGMENT = `
varying vec2 vTextureCoord;
uniform sampler2D uSampler;
uniform float uLevel;
uniform vec3 uBackgroundTerm;

// a | b for whole numbers 0..31.
float or5(float a, float b) {
    float result = 0.0;
    float bit = 1.0;
    for (int i = 0; i < 5; i++) {
        float hasA = mod(floor(a / bit), 2.0);
        float hasB = mod(floor(b / bit), 2.0);
        result += bit * max(hasA, hasB);
        bit *= 2.0;
    }
    return result;
}

void main(void) {
    vec4 color = texture2D(uSampler, vTextureCoord);
    if (color.a <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }
    // Sprite art is RGB555 (rlëD): back to 5-bit levels, scale with a
    // floor, OR in the background term, back to 8 bits the way the
    // original's 16-bit screen shows it.
    vec3 src = floor(color.rgb / color.a * 31.0 + 0.5);
    vec3 scaled = floor(src * uLevel / 32.0 + 0.0001);
    vec3 out5 = vec3(or5(scaled.r, uBackgroundTerm.r),
        or5(scaled.g, uBackgroundTerm.g), or5(scaled.b, uBackgroundTerm.b));
    vec3 rgb = (out5 * 8.0 + floor(out5 / 4.0)) / 255.0;
    gl_FragColor = vec4(rgb * color.a, color.a);
}
`;

/**
 * Draws a container at one of the original's 32 fade levels (see the
 * module comment). One per faded graphic; the container's own alpha must
 * stay 1 while it is attached.
 */
export class QuantizedFadeFilter extends PIXI.Filter {
    private shownLevel = -1;
    private shownBackground = -1;

    constructor() {
        super(undefined, FRAGMENT, {
            uLevel: FADE_LEVELS,
            uBackgroundTerm: new Float32Array(3),
        });
        // The render target's resolution (crisp on HiDPI), no padding.
        this.resolution = null;
        this.padding = 0;
    }

    /** Sets the fade level (0..32) and the system's background colour. */
    set(level: number, background: number) {
        if (level === this.shownLevel && background === this.shownBackground) {
            return;
        }
        this.shownLevel = level;
        this.shownBackground = background;
        this.uniforms.uLevel = level;
        const term = this.uniforms.uBackgroundTerm as Float32Array;
        term[0] = backgroundTerm((background >> 16) & 0xff, level);
        term[1] = backgroundTerm((background >> 8) & 0xff, level);
        term[2] = backgroundTerm(background & 0xff, level);
    }
}

/** What {@link applyGraphicFade} needs of a graphic (an AnimationGraphic). */
export interface FadeTarget {
    readonly container: {
        alpha: number;
        filters: PIXI.Filter[] | null;
    };
    readonly addContainer?: {
        alpha: number;
        filters: PIXI.Filter[] | null;
    };
    fadeFilter?: QuantizedFadeFilter;
}

/**
 * Shows `graphic` faded by murk (`murkAlpha`) and a cloak (`cloakAlpha`).
 * Smooth: one plain container alpha, their product (the NovaJS look).
 * Otherwise the murk takes the original's 32 steps through a
 * {@link QuantizedFadeFilter}, attached only while the graphic is part
 * faded: untouched graphics (level 32) draw as they are, and a fully faded
 * one is hidden when it would be drawn in the background colour anyway
 * (every stock system; over a background channel of 0x80 or more the
 * original draws it as a dark silhouette, and so does this). The cloak
 * stays a translucent container alpha either way: the original's cloak is
 * a different mechanism, a blend with whatever is behind the ship (the
 * reference's cloak finding), which a filter on the ship cannot see; the
 * filter keeps the alpha it is handed, so the two compose.
 */
export function applyGraphicFade(graphic: FadeTarget, murkAlpha: number,
    cloakAlpha: number, background: number, smooth: boolean) {
    const container = graphic.container;
    const addContainer = graphic.addContainer;
    if (smooth) {
        detachFade(graphic);
        const alpha = murkAlpha * cloakAlpha;
        container.alpha = alpha;
        if (addContainer) {
            addContainer.alpha = alpha;
        }
        return;
    }
    const level = fadeLevel(murkAlpha);
    if (level >= FADE_LEVELS) {
        detachFade(graphic);
        container.alpha = cloakAlpha;
        if (addContainer) {
            addContainer.alpha = cloakAlpha;
        }
        return;
    }
    if (level <= 0 && fadedOutColor(background) === screenColor(background)) {
        detachFade(graphic);
        container.alpha = 0;
        if (addContainer) {
            addContainer.alpha = 0;
        }
        return;
    }
    const filter = graphic.fadeFilter ??= new QuantizedFadeFilter();
    filter.set(level, background);
    if (container.filters?.length !== 1 || container.filters[0] !== filter) {
        container.filters = [filter];
    }
    container.alpha = cloakAlpha;
    if (addContainer) {
        if (addContainer.filters?.length !== 1 || addContainer.filters[0] !== filter) {
            addContainer.filters = [filter];
        }
        addContainer.alpha = cloakAlpha;
    }
}

/** Takes a graphic's fade filter off (a pooled graphic's reset, smooth
 * fades turned on). */
export function detachFade(graphic: FadeTarget) {
    const filter = graphic.fadeFilter;
    if (!filter) {
        return;
    }
    if (graphic.container.filters?.includes(filter)) {
        const rest = graphic.container.filters.filter(f => f !== filter);
        graphic.container.filters = rest.length ? rest : null;
    }
    if (graphic.addContainer?.filters?.includes(filter)) {
        const rest = graphic.addContainer.filters.filter(f => f !== filter);
        graphic.addContainer.filters = rest.length ? rest : null;
    }
}
