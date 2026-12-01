import 'jasmine';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import { novaDataInstalled, requireNovaData } from '../test_support/nova_data_gate.js';
import {
    MINOR_TERRITORY_SCALE, TERRITORY_FLAT_RADIUS, TERRITORY_OUTER_RADIUS,
    territoryColorAt, territoryDiscs, territoryShade, TerritorySite,
} from './starmap_borders.js';
import { BASE_SCALE } from './starmap_viewport.js';

/** gövt 128 Federation's Color, and what the original shades it to. */
const FEDERATION = 0x2c2caf;
const FEDERATION_FULL = 0x101052;
const AURORAN = 0xcf0c0c;

/** A site at map position (x, y) in map units. */
function site(x: number, y: number, color = FEDERATION,
    minor = false): TerritorySite {
    return { x: x * BASE_SCALE, y: y * BASE_SCALE, color, minor };
}

/** The painted colour at map position (x, y) in map units. */
function colorAt(sites: TerritorySite[], x: number, y: number): number {
    return territoryColorAt(territoryDiscs(sites), x * BASE_SCALE,
        y * BASE_SCALE);
}

const blue = (color: number) => color & 0xff;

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
            [{ x: 0, y: 0, color, minor: false }])
            .map(d => Math.max((d.color >> 16) & 0xff, (d.color >> 8) & 0xff,
                d.color & 0xff) >> 3);
        const each = Array.from({ length: 15 }, (_, i) => i + 1);
        expect(levels(0xff0000)).toEqual(each);
        expect(levels(0x00ff00)).toEqual(each);
        expect(levels(0x0000ff)).toEqual(each);
    });

    it('is flat out to the inner radius and gone at the outer one', () => {
        const fed = [site(0, 0)];
        expect(colorAt(fed, 0, 0)).toBe(FEDERATION_FULL);
        expect(colorAt(fed, TERRITORY_FLAT_RADIUS - 0.1, 0))
            .toBe(FEDERATION_FULL);
        expect(colorAt(fed, 0, TERRITORY_OUTER_RADIUS + 0.1)).toBe(0);
        // In between, the blue channel walks down one 5-bit step at a time.
        let previous = blue(FEDERATION_FULL);
        const seen = new Set<number>();
        for (let d = TERRITORY_FLAT_RADIUS; d <= TERRITORY_OUTER_RADIUS;
            d += 0.25) {
            const value = blue(colorAt(fed, d, 0));
            expect(value).toBeLessThanOrEqual(previous);
            previous = value;
            seen.add(value);
        }
        // #52 #4a #42 #39 #31 #29 #21 #18 #10 #08 #00: every level shows.
        expect([...seen].sort((a, b) => b - a)).toEqual(
            [0x52, 0x4a, 0x42, 0x39, 0x31, 0x29, 0x21, 0x18, 0x10, 0x08, 0]);
    });

    it('fades every channel together: a teal blob stays teal to its edge',
        () => {
            // ARPIA's gövt 196, #33cdcf: green 0xcd is a hair dimmer than
            // blue 0xcf. The original fades it #196363 ... #105a5a ...
            // #000808 (borders_original_residio_1130.png); green used to
            // run one level behind blue in every band (#000008, #000810,
            // ...), a navy rim.
            const teal = [site(0, 0, 0x33cdcf)];
            expect(colorAt(teal, 0, 0)).toBe(0x186363);
            let samples = 0, apart = 0;
            for (let d = TERRITORY_FLAT_RADIUS; d <= TERRITORY_OUTER_RADIUS;
                d += 0.05) {
                const color = colorAt(teal, d, 0);
                // 5-bit levels.
                const green = (color >> 11) & 0x1f, blue = (color >> 3) & 0x1f;
                expect(blue - green).withContext(`${d}`).toBeGreaterThanOrEqual(0);
                expect(blue - green).withContext(`${d}`).toBeLessThanOrEqual(1);
                samples++;
                if (green !== blue) {
                    apart++;
                }
            }
            expect(samples).toBeGreaterThan(600);
            // Blue reaches each level a little before green does (0.02
            // units out at the rim, 0.3 near full strength), so a thin
            // sliver of each band leads in blue — as the original's
            // #104a53 / #105a63 pixels do — and nothing more.
            expect(apart / samples).toBeLessThan(0.1);
            // The faintest band is the original's dark teal.
            expect(colorAt(teal, TERRITORY_OUTER_RADIUS - 3.5, 0))
                .toBe(0x000808);
        });

    it('takes the strongest claim where territory overlaps, not the sum',
        () => {
            // Two systems 90 units apart: midway, each is 45 units off and
            // the channel between them is just that falloff (the dark
            // channel between Journey's End and Archenar).
            const pair = [site(0, 0), site(90, 0)];
            expect(colorAt(pair, 45, 0)).toBe(colorAt([site(0, 0)], 45, 0));
            expect(colorAt(pair, 45, 0)).not.toBe(FEDERATION_FULL);
        });

    it('splits two major governments where their strengths meet', () => {
        const sites = [site(0, 0), site(80, 0, AURORAN)];
        expect(colorAt(sites, 30, 0)).toBe(FEDERATION_FULL);
        expect(colorAt(sites, 50, 0)).toBe(territoryShade(AURORAN, 1));
    });

    it('draws a minor government smaller, and under every major one', () => {
        // Wild Geese (gövt 144, minor, #003300) at Tuatha.
        const geese = 0x003300;
        const alone = [site(0, 0, geese, true)];
        expect(colorAt(alone, 0, 0)).toBe(territoryShade(geese, 1));
        expect(colorAt(alone,
            TERRITORY_OUTER_RADIUS * MINOR_TERRITORY_SCALE + 0.1, 0)).toBe(0);
        // Inside Federation space it does not show at all: the capture has
        // no green anywhere, Tuatha included.
        const beside = [site(0, 0, geese, true), site(40, 0)];
        expect(colorAt(beside, 0, 0)).toBe(colorAt([site(40, 0)], 0, 0));
        // Whatever order the sites come in: every minor disc is painted
        // before the first major one.
        const discs = territoryDiscs([site(40, 0), site(0, 0, geese, true)]);
        const firstMajor = discs.findIndex(d => !d.minor);
        expect(firstMajor).toBeGreaterThan(0);
        expect(discs.slice(firstMajor).every(d => !d.minor)).toBeTrue();
    });

    it('shows no colour for a minor system inside a major\'s territory, as '
        + 'on the test kit\'s map region', () => {
            // reference_experiments M5: the radiating systems of the kit's
            // map region. Red major 379: Hub, South, Lone, Island; blue
            // major 380: NE, SW; green MINOR 381: WSW, 30 units from the
            // red hub. (East, Void and Far radiate nothing: unexplored or
            // Flags2 0x0004.) The original shows no green at all.
            const red = 0xff0000, blue = 0x0000ff, green = 0x00ff00;
            const sites = [
                site(-700, 400, red), site(-700, 460, red),
                site(-640, 470, red), site(-580, 440, red),
                site(-675, 357, blue), site(-750, 450, blue),
                site(-728, 390, green, true),
            ];
            const discs = territoryDiscs(sites);
            // (The faintest level can floor to black; black is not green.)
            const greens = new Set(discs.filter(d => d.minor && d.color !== 0)
                .map(d => d.color));
            expect(greens.size).toBeGreaterThan(0);
            // Every point the WSW blob could reach, on a quarter-unit grid.
            const reach = TERRITORY_OUTER_RADIUS * MINOR_TERRITORY_SCALE;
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
            expect(sampled).toBeGreaterThan(40000);
        });
});

/**
 * The same model against the reference capture itself:
 * ui_screenshots/original_macos_screenshots/map/govt_borders.png, the star
 * map at Sol, 1920x1080, drawn at ~1.778 px per map unit with Sol at
 * (898, 502). The territory comes from the explored, INHABITED systems of
 * that pilot (every blue dot in view) plus the two explored minor-gövt
 * systems; the light-grey HJG-1034 and Procyon are explored but have no
 * port and claim nothing. Each reference pixel below sits where only the
 * shading is drawn (black in borders_off.png).
 */
describe('government territory against govt_borders.png', () => {
    const SCALE = 1.778;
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
        const discs = territoryDiscs(sites);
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
