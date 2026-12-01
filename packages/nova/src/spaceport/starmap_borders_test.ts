import 'jasmine';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import { novaDataInstalled, requireNovaData } from '../test_support/nova_data_gate.js';
import {
    MINOR_TERRITORY_SCALE, territoryColorAt, territoryDiscs,
    territoryReachPx, territoryShade, territoryStrength, TerritorySite,
} from './starmap_borders.js';
import { BASE_SCALE } from './starmap_viewport.js';

/** gövt 128 Federation's Color, and what the original shades it to. */
const FEDERATION = 0x2c2caf;
const FEDERATION_FULL = 0x101052;
const AURORAN = 0xcf0c0c;
/** The reference rig's colours (scripts/novaref/kits/br_fade.mjs). */
const TEAL = 0x33cdcf, LIME = 0x00ff00, RED = 0xff0000;

/**
 * The original's seven map scales, screen px per map unit: powers of 4/3
 * (the Bible's 42.1 ... 237 %). The fade's fit needs the exact values: at
 * 1.77 instead of 16/9 its radii drift by ~0.5 px.
 */
const ZOOMS: [string, number][] = [
    ['237', 64 / 27], ['178', 16 / 9], ['133', 4 / 3], ['100', 1],
    ['075', 3 / 4], ['056', 9 / 16], ['042', 27 / 64],
];
/** The scales, largest first. (Not an object: '237' and the like are
 * integer keys, which an object would list in ascending order.) */
const SCALE_LIST = ZOOMS.map(([, scale]) => scale);
const SCALES: Record<string, number> = Object.fromEntries(ZOOMS);
/** The default zoom. */
const DEFAULT = SCALES['178'];

/** A site at map position (x, y) in map units. */
function site(x: number, y: number, color = FEDERATION,
    minor = false): TerritorySite {
    return { x: x * BASE_SCALE, y: y * BASE_SCALE, color, minor };
}

/** The painted colour at SCREEN px (x, y) from map (0, 0), on a map drawn
 * at `scale` screen px per unit. */
function colorAtPx(sites: TerritorySite[], x: number, y: number,
    scale = DEFAULT): number {
    return territoryColorAt(territoryDiscs(sites, scale),
        x / scale * BASE_SCALE, y / scale * BASE_SCALE);
}

/** The painted colour at map position (x, y) in map units. */
function colorAt(sites: TerritorySite[], x: number, y: number,
    scale = DEFAULT): number {
    return colorAtPx(sites, x * scale, y * scale, scale);
}

const blue = (color: number) => color & 0xff;
const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

describe('government territory (Show Borders)', () => {
    it('shades a gövt Color to half strength on a 5-bit screen', () => {
        // govt_borders.png: the Federation's #2c2caf fills as #101052.
        expect(territoryShade(FEDERATION, 1)).toBe(FEDERATION_FULL);
        expect(territoryShade(FEDERATION, 0)).toBe(0);
    });

    it('fades a full-intensity Color through every 5-bit level', () => {
        // 0xff at half strength climbs 15.5 levels: one disc per level,
        // none lost to floating-point flooring (1/15.5 x 15.5 came out a
        // hair under 1, painting the faintest ring black and skipping
        // levels 2 and 8).
        const levels = (color: number) => territoryDiscs(
            [{ x: 0, y: 0, color, minor: false }], DEFAULT)
            .map(d => Math.max((d.color >> 16) & 0xff, (d.color >> 8) & 0xff,
                d.color & 0xff) >> 3);
        const each = Array.from({ length: 15 }, (_, i) => i + 1);
        expect(levels(0xff0000)).toEqual(each);
        expect(levels(0x00ff00)).toEqual(each);
        expect(levels(0x0000ff)).toEqual(each);
    });

    it('reaches as far on screen as the original at each of its zooms', () => {
        // Reference "Map borders: the fade by zoom (borderfade)": the
        // reach, in whole 2 px blocks, of a major and a minor system.
        const major = SCALE_LIST.map(s => territoryReachPx(s, false));
        const minor = SCALE_LIST.map(s => territoryReachPx(s, true));
        expect(major).toEqual([144, 108, 80, 60, 46, 34, 24]);
        expect(minor).toEqual([72, 54, 40, 30, 22, 16, 12]);
    });

    it('steps through the levels where the original does, at every zoom',
        () => {
            // The seal shots of isolated systems (br_fade2): for each zoom
            // and 5-bit level, the farthest pixel showing at least that
            // level, from the system's Find position (355, 264): red
            // (#ff0000, major) and lime (#00ff00, MINOR). The original
            // works on 2 x 2 px blocks, so that farthest pixel lies ~2 px
            // beyond where the strength crosses the level (the same 2 px
            // for every level of every zoom, to within half a pixel bar
            // red's innermost level at 42 %, 6.7 px out beside the dot:
            // the shape and the scale are the model's, the offset is the
            // measurement's).
            const red: Record<string, number[]> = {
                '237': [143.4, 140.6, 137.8, 135.0, 132.0, 129.2, 126.2,
                    123.1, 119.9, 116.6, 113.3, 109.8, 106.2, 102.6, 98.5],
                '178': [107.3, 104.6, 101.8, 98.9, 95.9, 92.8, 89.6, 86.4,
                    82.9, 79.2, 75.5, 71.3, 67.2, 62.7, 57.8],
                '133': [79.2, 76.5, 73.4, 70.5, 67.2, 64.0, 60.4, 56.4,
                    52.4, 47.9, 43.0, 37.5, 30.9, 21.9],
                '100': [59.1, 56.2, 53.3, 49.9, 46.6, 42.7, 38.6, 33.8,
                    28.4, 21.2, 9.4],
                '075': [45.3, 42.5, 39.1, 35.7, 32.2, 27.8, 22.6, 15.7],
                '056': [33.2, 30.1, 26.6, 22.8, 17.8, 10.0],
                '042': [22.8, 19.4, 14.9, 6.7],
            };
            const lime: Record<string, number[]> = {
                '237': [71.3, 68.5, 65.5, 62.4, 59.1, 55.9, 52.2, 48.3,
                    44.0, 39.1, 33.5, 26.6, 16.8],
                '178': [53.3, 50.3, 47.3, 44.0, 40.4, 36.6, 32.2, 26.9,
                    20.2, 9.4],
                '133': [39.1, 36.2, 32.8, 29.1, 24.8, 19.4, 11.2],
                '100': [29.1, 25.6, 22.2, 17.8, 11.2],
                '075': [21.1, 17.5, 13.0],
                '056': [14.9, 10.4],
                '042': [10.6],
            };
            for (const [color, minor, table] of [
                [RED, false, red], [LIME, true, lime],
            ] as const) {
                for (const [zoom, radii] of Object.entries(table)) {
                    const scale = SCALES[zoom];
                    const discs = territoryDiscs(
                        [{ x: 0, y: 0, color, minor }], scale);
                    radii.forEach((measured, i) => {
                        // The disc whose colour first shows level i + 1.
                        const disc = discs.find(d =>
                            Math.max(d.color >> 16, (d.color >> 8) & 0xff)
                            >> 3 === i + 1)!;
                        const px = disc.radius / BASE_SCALE * scale;
                        expect(Math.abs(measured - 2 - px))
                            .withContext(`${hex(color)} ${zoom} level ${i + 1}: `
                                + `${px.toFixed(1)} px vs ${measured}`)
                            .toBeLessThan(1);
                    });
                    // ... and not one level more (a minor's top level can
                    // hide under the system's dot: lime 075 / 042 reach 4
                    // and 2 within 3 px of it).
                    const top = Math.max(...discs.map(d =>
                        Math.max(d.color >> 16, (d.color >> 8) & 0xff) >> 3));
                    expect(top - radii.length).withContext(`${zoom} top`)
                        .toBeLessThanOrEqual(minor ? 1 : 0);
                    expect(top - radii.length).toBeGreaterThanOrEqual(0);
                }
            }
        });

    it('peaks dimmer the further the map is zoomed out', () => {
        // The original's teal (#33cdcf) 7 px from an isolated system, at
        // each zoom (seal, br_fade2): full strength down to the default
        // zoom, then #105a5a, #104242, ... — the fade is in screen px.
        const expected: Record<string, number> = {
            '237': 0x186363, '178': 0x186363, '133': 0x105a5a,
            '100': 0x104242, '075': 0x083131, '056': 0x082121,
            '042': 0x001818,
        };
        for (const [zoom, color] of Object.entries(expected)) {
            expect(hex(colorAtPx([site(0, 0, TEAL)], -7, 0, SCALES[zoom])))
                .withContext(zoom).toBe(hex(color));
        }
        // Six px out at 1.333 the blue leads (the original's #105a63).
        expect(hex(colorAtPx([site(0, 0, TEAL)], 0, 6, SCALES['133'])))
            .toBe('#105a63');
    });

    it('keeps the fade the same width in screen px at every zoom', () => {
        // Near the edge the strength climbs 2R / (K s): ~0.025 per px at
        // every zoom, so red's outer levels are ~2.6-2.9 px apart whether
        // the blob is 144 px or 34 px across.
        for (const scale of SCALE_LIST.slice(0, 6)) {
            const reach = territoryReachPx(scale, false);
            const slope = territoryStrength(reach - 4, scale)
                - territoryStrength(reach - 3, scale);
            expect(slope).withContext(`${scale}`).toBeGreaterThan(0.021);
            expect(slope).withContext(`${scale}`).toBeLessThan(0.03);
        }
    });

    it('fades every channel together: a teal blob stays teal to its edge',
        () => {
            // ARPIA's gövt 196, #33cdcf: green 0xcd is a hair dimmer than
            // blue 0xcf. The original fades it #196363 ... #105a5a ...
            // #000808 (borders_original_residio_1130.png); green used to
            // run one level behind blue in every band (#000008, #000810,
            // ...), a navy rim.
            const teal = [site(0, 0, TEAL)];
            expect(colorAt(teal, 0, 0)).toBe(0x186363);
            let samples = 0, apart = 0;
            const reach = territoryReachPx(DEFAULT, false);
            for (let d = 50; d <= reach; d += 0.1) {
                const color = colorAtPx(teal, d, 0);
                // 5-bit levels.
                const green = (color >> 11) & 0x1f, blue = (color >> 3) & 0x1f;
                expect(blue - green).withContext(`${d}`).toBeGreaterThanOrEqual(0);
                expect(blue - green).withContext(`${d}`).toBeLessThanOrEqual(1);
                samples++;
                if (green !== blue) {
                    apart++;
                }
            }
            expect(samples).toBeGreaterThan(500);
            // Blue reaches each level a little before green does, so a
            // thin sliver of each band leads in blue — as the original's
            // #104a53 / #105a63 pixels do — and nothing more.
            expect(apart / samples).toBeLessThan(0.1);
            // The faintest band is the original's dark teal (it starts
            // ~3.4 px inside the reach, where the strength makes 1/12.5).
            expect(colorAtPx(teal, reach - 4, 0)).toBe(0x000808);
            expect(colorAtPx(teal, reach - 3, 0)).toBe(0);
        });

    it('takes the strongest claim where territory overlaps, not the sum',
        () => {
            // Two teal systems 90 units apart (br_fade2 zqfarl / zqfarr):
            // midway the channel is each one's own falloff.
            const pair = [site(0, 0, TEAL), site(90, 0, TEAL)];
            for (const scale of SCALE_LIST) {
                expect(colorAt(pair, 45, 0, scale)).withContext(`${scale}`)
                    .toBe(colorAt([site(0, 0, TEAL)], 45, 0, scale));
            }
            expect(colorAt(pair, 45, 0)).not.toBe(0x186363);
        });

    it('gives a pixel to one government whole, not a channel-wise mix', () => {
        // Teal and red systems 70 units apart (br_fade2 zqtrl / zqtrr):
        // every pixel is a teal level or a red one, never red from one
        // and green / blue from the other.
        for (const scale of SCALE_LIST) {
            const sites = [site(0, 0, TEAL), site(70, 0, RED)];
            const discs = territoryDiscs(sites, scale);
            for (let x = -10; x <= 80; x += 0.5) {
                const color = territoryColorAt(discs, x * BASE_SCALE, 0);
                const mixed = (color >> 16) > 0x18 && (color & 0xffff) !== 0;
                expect(mixed).withContext(`${scale} ${x}: ${hex(color)}`)
                    .toBeFalse();
            }
            // Where each is the stronger, its own colour.
            expect(colorAt(sites, 5, 0, scale) & 0xffff).toBeGreaterThan(0);
            expect(colorAt(sites, 65, 0, scale) >> 16).toBeGreaterThan(0);
        }
    });

    it('splits two majors on their bisector, at full strength too', () => {
        // Seal br_fade2 zqtrl: teal and red 70 units apart part in a
        // straight line midway at every zoom (237 %: x = 437, 83 px from
        // teal, both at full strength there), not in scallops where
        // their bands happen to start.
        for (const [zoom, scale] of ZOOMS.slice(0, 4)) {
            const discs = territoryDiscs([site(0, 0, TEAL), site(70, 0, RED)],
                scale);
            const reach = territoryReachPx(scale, false) / scale;
            for (let y = -0.8 * Math.sqrt(reach ** 2 - 35 ** 2);
                y <= 0.8 * Math.sqrt(reach ** 2 - 35 ** 2); y += 2) {
                let edge = NaN;
                for (let x = 0; x <= 70; x += 0.05) {
                    const color = territoryColorAt(discs, x * BASE_SCALE,
                        y * BASE_SCALE);
                    if ((color & 0xffff) === 0 && color !== 0) {
                        edge = x;
                        break;
                    }
                }
                expect(Math.abs(edge - 35) * scale)
                    .withContext(`${zoom} y ${y.toFixed(1)}: ${edge}`)
                    .toBeLessThan(1.5);
            }
        }
    });

    it('splits two major governments where their strengths meet', () => {
        const sites = [site(0, 0), site(80, 0, AURORAN)];
        expect(colorAt(sites, 25, 0)).toBe(FEDERATION_FULL);
        expect(colorAt(sites, 55, 0)).toBe(territoryShade(AURORAN, 1));
    });

    it('draws a minor government smaller and weaker, but lets it win where '
        + 'it is the stronger', () => {
            const minorReach = territoryReachPx(DEFAULT, true);
            const alone = [site(0, 0, LIME, true)];
            // Half the reach, and half the peak: level 10 of 15 at the
            // default zoom (the original's #005200).
            expect(minorReach).toBe(territoryReachPx(DEFAULT, false) / 2);
            expect(colorAtPx(alone, 0, 0)).toBe(0x005200);
            expect(colorAtPx(alone, minorReach + 0.5, 0)).toBe(0);
            // br_fade2 zqtgl: a lime minor 50 units from a teal major
            // shows lime around itself at 237 % and the default zoom ...
            for (const scale of [SCALES['237'], DEFAULT]) {
                const pair = [site(0, 0, TEAL), site(50, 0, LIME, true)];
                expect(hex(colorAt(pair, 50, 4 / scale, scale)))
                    .withContext(`${scale}`).toBe(
                        hex(colorAt([site(50, 0, LIME, true)], 50, 4 / scale,
                            scale)));
                // ... and teal on its near side, where teal is stronger.
                expect(colorAt(pair, 40, 0, scale) & 0xff)
                    .withContext(`${scale}`).toBeGreaterThan(0);
            }
            // Inside a major's full-strength territory it never shows:
            // govt_borders.png has no green anywhere.
            const geese = 0x003300;
            const beside = [site(0, 0, geese, true), site(20, 0)];
            expect(colorAt(beside, 0, 0)).toBe(colorAt([site(20, 0)], 0, 0));
        });

    it('shows no colour for a minor system inside a major\'s territory, as '
        + 'on the test kit\'s map region', () => {
            // reference_experiments M5: the radiating systems of the kit's
            // map region at the default zoom. Red major 379: Hub, South,
            // Lone, Island; blue major 380: NE, SW; green MINOR 381: WSW,
            // 30 units from the red hub. (East, Void and Far radiate
            // nothing: unexplored or Flags2 0x0004.) The original shows no
            // green at all.
            const red = 0xff0000, blue = 0x0000ff, green = 0x00ff00;
            const sites = [
                site(-700, 400, red), site(-700, 460, red),
                site(-640, 470, red), site(-580, 440, red),
                site(-675, 357, blue), site(-750, 450, blue),
                site(-728, 390, green, true),
            ];
            const discs = territoryDiscs(sites, DEFAULT);
            const greens = new Set(discs.filter(d => d.minor && d.color !== 0)
                .map(d => d.color));
            expect(greens.size).toBeGreaterThan(0);
            // Every point the WSW blob could reach, on a quarter-unit grid.
            const reach = territoryReachPx(DEFAULT, true) / DEFAULT;
            let sampled = 0;
            for (let dx = -reach; dx <= reach; dx += 0.25) {
                for (let dy = -reach; dy <= reach; dy += 0.25) {
                    if (Math.hypot(dx, dy) > reach) {
                        continue;
                    }
                    sampled++;
                    const color = territoryColorAt(discs,
                        (-728 + dx) * BASE_SCALE, (390 + dy) * BASE_SCALE);
                    if (greens.has(color)) {
                        fail(`green at (${-728 + dx}, ${390 + dy})`);
                        return;
                    }
                }
            }
            expect(sampled).toBeGreaterThan(10000);
            expect(MINOR_TERRITORY_SCALE).toBe(0.5);
        });
});

/**
 * The same model against the reference capture itself:
 * ui_screenshots/original_macos_screenshots/map/govt_borders.png, the star
 * map at Sol, 1920x1080, at the default zoom (16/9 px per map unit) with
 * Sol at (898, 502). The territory comes from the explored, INHABITED
 * systems of that pilot (every blue dot in view) plus the two explored
 * minor-gövt systems; the light-grey HJG-1034 and Procyon are explored but
 * have no port and claim nothing. Each reference pixel below sits where
 * only the shading is drawn (black in borders_off.png). (Over the whole
 * map pane the model matches 88% of the shaded pixels exactly and 98.8%
 * within one 5-bit level.)
 */
describe('government territory against govt_borders.png', () => {
    const SCALE = DEFAULT;
    const SOL_PX = { x: 898, y: 502 };
    // Stock sÿst ids. The stacked NCB copies at Sol / Nesre Secundus /
    // Tuatha share their position with these.
    const MAJOR = [
        'nova:134' /* Kerella */, 'nova:187' /* Journey's End */,
        'nova:142' /* Archenar */, 'nova:177' /* Hannaford */,
        'nova:130' /* Sol */, 'nova:170' /* Porto Rillia */,
        'nova:132' /* Nesre Primus */, 'nova:138' /* Arcturus */,
        'nova:151' /* Galvan */, 'nova:184' /* Moonrise */,
        'nova:143' /* Tau Ceti */, 'nova:179' /* Merrynne */,
        'nova:129' /* Tichel */,
    ];
    const MINOR = ['nova:133' /* Nesre Secundus */, 'nova:185' /* Tuatha */];
    // [x, y, reference RGB]
    const REFERENCE: [number, number, number][] = [
        [898, 520, 0x101052], // between Sol and Tau Ceti: full strength
        [797, 486, 0x000018], // the channel by unexplored HJG-0637
        [715, 538, 0x080829], // west of Nesre Secundus (minor: no claim)
        [740, 538, 0x10104a],
        [898, 621, 0x10104a], // the fade south of Merrynne
        [898, 657, 0x000018],
        [898, 690, 0x000000], // beyond every system's reach
        [1000, 480, 0x101052],
        [690, 560, 0x000010], // where uninhabited HJG-1034 would reach
        [774, 655, 0x080839], // just south of Tuatha (minor): no green
        [760, 330, 0x000010],
        [1040, 600, 0x10104a],
    ];
    let sites: TerritorySite[];

    beforeEach(requireNovaData);
    beforeAll(async () => {
        if (!novaDataInstalled()) return; // each spec pends instead
        const gameData = await getIntegrationGameData();
        const load = async (id: string, minor: boolean) => {
            const system = await gameData.data.System.get(id);
            const govt = await gameData.data.Govt.get(system.govt!);
            // The capture's assumption, checked against the data.
            expect(govt.flags2.minorMapBoundaries).withContext(id).toBe(minor);
            return {
                x: system.position[0] * BASE_SCALE,
                y: system.position[1] * BASE_SCALE,
                color: govt.color & 0xffffff,
                minor,
            };
        };
        sites = await Promise.all([
            ...MAJOR.map(id => load(id, false)),
            ...MINOR.map(id => load(id, true)),
        ]);
    });

    it('matches every sampled pixel to within one 5-bit step', () => {
        const discs = territoryDiscs(sites, SCALE);
        for (const [px, py, expected] of REFERENCE) {
            const x = (px - SOL_PX.x) / SCALE * BASE_SCALE;
            const y = (py - SOL_PX.y) / SCALE * BASE_SCALE;
            const actual = territoryColorAt(discs, x, y);
            for (const shift of [16, 8, 0]) {
                expect(Math.abs(((actual >> shift) & 0xff)
                    - ((expected >> shift) & 0xff)))
                    .withContext(`(${px},${py}) channel ${shift}: `
                        + `${actual.toString(16)} vs ${expected.toString(16)}`)
                    .toBeLessThanOrEqual(9);
            }
        }
    });
});
