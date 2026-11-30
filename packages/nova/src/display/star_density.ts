/**
 * The space starfield's density, in stars per megapixel (a million square
 * world pixels) of the view: the numbers behind Preferences > Display
 * "Star density" (display/star_density_setting.ts) and the Starfield
 * (display/starfield_plugin.ts). Pure numbers, no PIXI, so the prefs
 * code can import them.
 *
 * The original holds a FIXED ~20 stars whatever the size of its view
 * (docs/reference_experiments.md, "Starfield (starfield)"): 19.0 a frame
 * on the 637x604 play area of its 832x604 window, 19.6 on the 1726x1080
 * one fullscreen. Matthew 2026-11-30: "Let's use the same density as
 * windowed nova has rather than spreading out just 20 stars across the
 * screen. We can also have a slider for this in options."
 */

/**
 * The default: the WINDOWED original's density. `sf_sol_win` (Earth, 1,138
 * recorded frames) found a mean of 19.0 stars on the 637x604 play area,
 * 19.0 / (637 * 604 / 1e6) = 49.4 per megapixel; its rest shots 19 / 19
 * (49.4), Rigel's 17-20 and Holpa's 18-20 agree.
 */
export const DEFAULT_STAR_DENSITY_PER_MP = 49.4;

/**
 * The slider's low end: the FULLSCREEN original's spread, 19.6 stars on
 * 1726x1080 = 10.5 per megapixel (Matthew's 1920x1080 shots: 9.7-10.7).
 */
export const MIN_STAR_DENSITY_PER_MP = 10;

/** The slider's high end: three times the default. */
export const MAX_STAR_DENSITY_PER_MP = 150;

/** The slider's step. */
export const STAR_DENSITY_STEP = 1;

/**
 * A stored or typed density made safe: a finite number clamped to the
 * slider's range, anything else the default.
 */
export function clampStarDensity(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return DEFAULT_STAR_DENSITY_PER_MP;
    }
    return Math.min(MAX_STAR_DENSITY_PER_MP,
        Math.max(MIN_STAR_DENSITY_PER_MP, value));
}

/** Stars per megapixel -> stars per square world pixel. */
export function starDensityPerPixel(perMp: number): number {
    return perMp / 1e6;
}

/** The slider's readout, e.g. "49 / MP". */
export function formatStarDensity(perMp: number): string {
    return `${Math.round(perMp)} / MP`;
}
